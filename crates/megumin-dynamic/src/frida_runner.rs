//! Live Frida JS script runner backed by the host Python `frida` runtime.
use crate::adb::AdbClient;
use megumin_plugin_api::*;
use std::{
    path::PathBuf,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

const RUNNER_PY: &str = r#"
import json, pathlib, sys, threading, time
import frida

def emit(obj):
    try:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
        sys.stdout.flush()
    except Exception:
        pass

def with_java_bridge(source):
    try:
        import frida_tools
        java_bridge = pathlib.Path(frida_tools.__file__).parent / "bridges" / "java.js"
        if java_bridge.is_file():
            bridge_src = java_bridge.read_text(encoding="utf-8")
            shim = (
                "if (typeof globalThis.Java === 'undefined') {\n"
                "  globalThis.Java = (function () {\n"
                + bridge_src
                + "\n    return bridge;\n"
                "  })();\n"
                "}\n"
            )
            return shim + source
    except Exception:
        pass
    return source

def pick_device(serial):
    mgr = frida.get_device_manager()
    try:
        return frida.get_device(serial, timeout=4)
    except Exception:
        pass
    try:
        for d in mgr.enumerate_devices():
            if d.id == serial:
                return d
    except Exception:
        pass
    try:
        return mgr.add_remote_device("127.0.0.1:27042")
    except Exception as e:
        raise RuntimeError(f"无法连接设备 Frida 服务 ({serial} / 127.0.0.1:27042): {e}")

def main():
    serial, pkg, mode, pid_arg, script_path = sys.argv[1:6]
    with open(script_path, "r", encoding="utf-8") as fh:
        source = with_java_bridge(fh.read())
    device = pick_device(serial)
    target_pid = int(pid_arg) if pid_arg.isdigit() else 0
    spawned = False
    if mode == "spawn":
        target_pid = device.spawn([pkg])
        spawned = True
    elif target_pid <= 0:
        try:
            proc = device.get_process(pkg)
            target_pid = proc.pid
        except Exception:
            target_pid = device.spawn([pkg])
            spawned = True

    session = device.attach(target_pid)
    done = threading.Event()
    ready_lock = threading.Lock()
    ready = False
    pending = []

    def emit_or_queue(obj):
        with ready_lock:
            if ready:
                emit(obj)
            else:
                pending.append(obj)

    def on_detached(reason, crash):
        emit_or_queue({"type": "detached", "reason": str(reason), "crash": str(crash) if crash else None})
        done.set()

    session.on("detached", on_detached)
    script = session.create_script(source)

    def on_message(message, data):
        if message.get("type") == "send":
            emit_or_queue({"type": "send", "payload": message.get("payload")})
        elif message.get("type") == "error":
            emit_or_queue({
                "type": "error",
                "description": message.get("description") or "Frida 脚本异常",
                "stack": message.get("stack"),
                "lineNumber": message.get("lineNumber"),
            })
        else:
            emit_or_queue({"type": "message", "payload": message})

    def on_log(level, text):
        emit_or_queue({"type": "log", "level": str(level), "text": str(text)})

    script.on("message", on_message)
    try:
        script.set_log_handler(on_log)
    except Exception:
        pass
    script.load()
    if spawned:
        device.resume(target_pid)
    with ready_lock:
        emit({"type": "attached", "pid": target_pid, "mode": "spawn" if spawned else "attach", "fridaVersion": getattr(frida, "__version__", "")})
        ready = True
        for item in pending:
            emit(item)
        pending.clear()

    def watch_stdin():
        try:
            sys.stdin.read()
        except Exception:
            pass
        done.set()

    t = threading.Thread(target=watch_stdin, daemon=True)
    t.start()
    while not done.is_set():
        done.wait(0.25)
    try:
        script.unload()
    except Exception:
        pass
    try:
        session.detach()
    except Exception:
        pass

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        emit({"type": "fatal", "error": str(e)})
        sys.exit(1)
"#;

pub async fn find_frida_python() -> Option<(PathBuf, String)> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let (Some(frida_cli), _) = crate::frameworks::host_frida().await {
        if let Some(scripts_dir) = frida_cli.parent() {
            if let Some(py_root) = scripts_dir.parent() {
                for name in ["python.exe", "python3", "python"] {
                    let p = py_root.join(name);
                    if p.is_file() {
                        candidates.push(p);
                    }
                }
            }
            for name in ["python.exe", "python3", "python"] {
                let p = scripts_dir.join(name);
                if p.is_file() {
                    candidates.push(p);
                }
            }
        }
    }
    for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        for name in if cfg!(windows) {
            &["python.exe", "python3.exe"][..]
        } else {
            &["python3", "python"][..]
        } {
            let p = dir.join(name);
            if p.is_file() && !candidates.contains(&p) {
                candidates.push(p);
            }
        }
    }
    for py in candidates {
        let mut cmd = Command::new(&py);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let out = tokio::time::timeout(
            Duration::from_secs(4),
            cmd.args(["-c", "import frida; print(frida.__version__)"])
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await;
        if let Ok(Ok(res)) = out
            && res.status.success()
        {
            let ver = String::from_utf8_lossy(&res.stdout).trim().to_owned();
            if !ver.is_empty() {
                return Some((py, ver));
            }
        }
    }
    None
}

pub struct LiveFridaRun {
    pub pid: usize,
    pub frida_version: String,
    pub cancel: CancellationToken,
}

pub async fn start_live_script(
    adb: &AdbClient,
    device: &str,
    pkg: &str,
    mode: &str,
    pid_hint: usize,
    script_source: &str,
    session_info: DynamicSessionInfo,
    ctx: ToolContext,
    parent_cancel: CancellationToken,
) -> Result<LiveFridaRun> {
    let (py_path, _ver) = find_frida_python()
        .await
        .context("本机未检测到可用 Python frida 模块，请先执行 pip install frida-tools")?;

    // Best-effort ensure 27042 port forward so remote fallback always works cleanly.
    let _ = adb.forward_tcp(device, 27042, 27042).await;

    let mut script_file = tempfile::Builder::new()
        .prefix("megumin-frida-")
        .suffix(".js")
        .tempfile()?;
    {
        use std::io::Write;
        script_file.write_all(script_source.as_bytes())?;
        script_file.flush()?;
    }
    let script_path = script_file.path().to_string_lossy().into_owned();

    let mut cmd = Command::new(&py_path);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        "-u",
        "-c",
        RUNNER_PY,
        device,
        pkg,
        mode,
        &pid_hint.to_string(),
        &script_path,
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let mut child = cmd.spawn().context("启动本机 Frida 脚本执行器失败")?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().context("无法读取 Frida 输出流")?;
    let mut reader = BufReader::new(stdout).lines();

    let first = tokio::time::timeout(Duration::from_secs(14), reader.next_line())
        .await
        .context("等待 Frida 注入超时（14s），请确认设备端 frida-server 正在运行且目标应用已安装")??
        .context("Frida 执行器意外提前退出")?;

    let first_json: Value =
        serde_json::from_str(&first).with_context(|| format!("Frida 返回异常输出：{first}"))?;
    if first_json["type"] == "fatal" {
        bail!(
            "{}",
            first_json["error"]
                .as_str()
                .unwrap_or("Frida 脚本加载失败")
        );
    }
    ensure!(
        first_json["type"] == "attached",
        "Frida 启动未就绪：{}",
        first_json
    );
    let actual_pid = first_json["pid"]
        .as_u64()
        .map(|n| n as usize)
        .unwrap_or(pid_hint);
    let frida_version = first_json["fridaVersion"]
        .as_str()
        .unwrap_or("")
        .to_owned();

    let run_cancel = parent_cancel.child_token();
    let task_cancel = run_cancel.clone();
    let mut active_info = session_info;
    active_info.pid = actual_pid;
    active_info.engine = "frida".into();

    let emit_frida_event = |ctx: &ToolContext,
                            info: &DynamicSessionInfo,
                            category: &str,
                            severity: &str,
                            title: &str,
                            mut payload: Value| {
        if !payload.is_object() {
            payload = json!({ "data": payload });
        }
        payload["sessionId"] = json!(info.session_id);
        payload["workspaceId"] =
            json!(ctx.active.as_ref().map(|w| w.snapshot.read().id.clone()));
        payload["pid"] = json!(info.pid);
        payload["source"] = json!("frida");
        let mut ev = json!(DynamicEvent {
            id: id("evt"),
            timestamp: now(),
            category: category.into(),
            severity: severity.into(),
            probe_id: "probe.frida_script".into(),
            title: title.into(),
            payload,
            ..Default::default()
        });
        if let Some(cls) = ev["payload"]["className"].as_str() {
            ev["className"] = json!(cls);
        }
        if let Some(mth) = ev["payload"]["methodName"].as_str() {
            ev["methodName"] = json!(mth);
        }
        if ctx.hook(HookPoint::OnDynamicEvent, &mut ev).is_ok() {
            emit(&ctx.events, "dynamic.event", ev);
        }
    };

    emit_frida_event(
        &ctx,
        &active_info,
        "lifecycle",
        "info",
        "Frida 脚本已注入运行",
        json!({
            "mode": first_json["mode"],
            "fridaVersion": frida_version,
            "packageName": pkg,
        }),
    );

    tokio::spawn(async move {
        let _keep_script = script_file;
        let _keep_stdin = stdin;
        loop {
            tokio::select! {
                _ = task_cancel.cancelled() => {
                    let _ = child.kill().await;
                    break;
                }
                line = reader.next_line() => {
                    let Ok(Some(raw)) = line else { break; };
                    let Ok(msg) = serde_json::from_str::<Value>(&raw) else {
                        emit_frida_event(&ctx, &active_info, "trace", "info", "Frida stdout", json!({ "text": raw }));
                        continue;
                    };
                    match msg["type"].as_str().unwrap_or("") {
                        "send" => {
                            let p = msg["payload"].clone();
                            let cat = p
                                .get("category")
                                .and_then(Value::as_str)
                                .unwrap_or("trace")
                                .to_owned();
                            let title = p
                                .get("title")
                                .and_then(Value::as_str)
                                .or_else(|| p.get("event").and_then(Value::as_str))
                                .unwrap_or("Frida send()")
                                .to_owned();
                            emit_frida_event(&ctx, &active_info, &cat, "info", &title, p);
                        }
                        "log" => {
                            let level = msg["level"].as_str().unwrap_or("info");
                            let sev = match level {
                                "error" => "error",
                                "warning" => "warn",
                                _ => "info",
                            };
                            let text = msg["text"].as_str().unwrap_or("");
                            emit_frida_event(&ctx, &active_info, "trace", sev, &format!("console.{level}"), json!({ "message": text, "level": level }));
                        }
                        "error" => {
                            let desc = msg["description"].as_str().unwrap_or("Frida 脚本错误");
                            emit_frida_event(&ctx, &active_info, "trace", "error", desc, msg.clone());
                        }
                        "detached" => {
                            let reason = msg["reason"].as_str().unwrap_or("detached");
                            emit_frida_event(&ctx, &active_info, "lifecycle", "warn", &format!("Frida 已分离 ({reason})"), msg.clone());
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }
        let _ = child.wait().await;
    });

    Ok(LiveFridaRun {
        pid: actual_pid,
        frida_version,
        cancel: run_cancel,
    })
}
