pub mod adb;
pub mod screen;
pub mod video;
pub mod frameworks;
pub mod frida_runner;
#[cfg(feature = "frida-native")]
pub mod frida_native;
mod jdwp;
pub mod monitors;
use adb::AdbClient;
use megumin_plugin_api::*;
use parking_lot::Mutex;
use std::{collections::BTreeMap, sync::Arc};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    time::{Duration, sleep},
};
const ID: &str = "plugin.dynamic-instrumentation";
pub const REPLAY: &str = "sim-pixel-9-pro";
pub fn valid_package(name:&str)->bool {
    name.len()<=255 && name.contains('.') && name.split('.').all(|part|
        part.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && part.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'_'))
}
fn process_for<'a>(list:&'a [ProcessInfo], name:&str, pid:Option<usize>)->Option<&'a ProcessInfo>{
    list.iter().find(|p| p.name==name && pid.is_none_or(|id|id==p.pid))
}
const SAMPLE: &str = "io.megumin.replay";
struct Session {
    preferences: BTreeMap<String, Value>,
    info: DynamicSessionInfo,
    cancel: CancellationToken,
    frida_cancel: Option<CancellationToken>,
}
#[async_trait]
pub trait DynamicProbeEngine: Send + Sync {
    async fn list_devices(&self) -> Result<Vec<DynamicDevice>>;
    async fn list_processes(&self, device: &str) -> Result<Vec<ProcessInfo>>;
    async fn attach(&self, req: &Value, ctx: &ToolContext) -> Result<DynamicSessionInfo>;
    async fn deploy_probe(&self, session: &str, probe: &ProbeTemplate) -> Result<String>;
    async fn detach(&self, session: &str) -> Result<()>;
}
#[derive(Default)]
pub struct HybridDynamicEngine {
    pub adb: AdbClient,
    sessions: Arc<Mutex<BTreeMap<String, Session>>>,
}
const TAG_PROBES:&[(&str,&str,&str,&str)]=&[
 ("tls","TLS 提供程序","network","conscrypt"),("http","HTTP 请求状态","network","okhttp"),
 ("dns","DNS 解析事件","network","dns"),("socket","套接字连接事件","network","socket"),
 ("sqlite","SQLite 操作","storage","sqlite"),("prefs","偏好读写事件","storage","sharedpreferences"),
 ("file_io","文件 I/O 事件","storage","fileio"),("digest","摘要算法标识","crypto","digest"),
 ("cipher","加密算法标识","crypto","cipher"),("class_load","类加载事件","trace","classloader"),
 ("native_register","JNI 注册事件","trace","jni"),("serialization","序列化事件","trace","protobuf"),
 ("webview","WebView 导航事件","network","webview"),("intent","Intent 生命周期","lifecycle","intent")
];
fn preview(id:&str)->String {
    let (class,method)=match id {
        "lifecycle"=>("android.app.Activity","onResume"),
        "network"|"socket"=>("java.net.Socket","connect"),
        "http"=>("java.net.URL","openConnection"),
        "tls"=>("javax.net.ssl.SSLContext","init"),
        "dns"=>("java.net.InetAddress","getAllByName"),
        "crypto"|"cipher"=>("javax.crypto.Cipher","getInstance"),
        "digest"=>("java.security.MessageDigest","getInstance"),
        "storage"|"sqlite"=>("android.database.sqlite.SQLiteDatabase","rawQuery"),
        "prefs"=>("android.app.SharedPreferencesImpl","edit"),
        "file_io"=>("java.io.FileInputStream","read"),
        "class_load"=>("java.lang.ClassLoader","loadClass"),
        "serialization"=>("java.io.ObjectInputStream","readObject"),
        "webview"=>("android.webkit.WebView","loadUrl"),
        "intent"=>("android.app.Activity","startActivity"),
        "method_trace"=>("android.app.Activity","onStart"),
        "native_register"=>return "/* ART 模块可见性快照。注册事件由应用 JNI 日志提供。 */\nfor (const m of Process.enumerateModules()) {\n    if (m.name === 'libart.so') send({ event: 'art-module', name: m.name, size: m.size });\n}".into(),
        _=>return String::new(),
    };
    let target=json!({"class":class,"method":method,"event":id});
    format!("// 仅记录调用次数与耗时。\nJava.perform(function () {{\n    const target = {target};\n    const methods = Java.use(target.class)[target.method].overloads;\n    for (const method of methods) {{\n        let count = 0;\n        method.implementation = function (...args) {{\n            const start = Date.now();\n            try {{ return method.call(this, ...args); }}\n            finally {{ try {{ send({{ event: target.event, count: ++count, elapsedMs: Date.now() - start }}); }} catch (_) {{}} }}\n        }};\n    }}\n}});")
}
pub fn presets() -> Vec<ProbeTemplate> {
    let mut list:Vec<ProbeTemplate>=[
        (
            "lifecycle",
            "应用生命周期",
            "lifecycle",
            "Activity and application lifecycle messages",
        ),
        (
            "network",
            "网络连接",
            "network",
            "Network connection and TLS metadata",
        ),
        (
            "crypto",
            "密码算法",
            "crypto",
            "Cipher and digest algorithm metadata",
        ),
        (
            "storage",
            "文件与数据库",
            "storage",
            "Database and file operation metadata",
        ),
        (
            "method_trace",
            "方法耗时",
            "trace",
            "App-emitted method timing metadata",
        ),
    ]
    .into_iter()
    .map(|(id, name, cat, desc)| ProbeTemplate {
        id: format!("probe.{id}"),
        name: name.into(),
        category: cat.into(),
        description: desc.into(),
        plugin_id: ID.into(),
        default_enabled: false,
        script_preview: preview(id),
    })
    .collect();
    list.extend(TAG_PROBES.iter().map(|(id,name,cat,tag)| ProbeTemplate{id:format!("probe.{id}"),name:(*name).into(),category:(*cat).into(),
        description:format!("观察当前应用日志中的 {tag} 标签"),plugin_id:ID.into(),default_enabled:false,
        script_preview:preview(id)}));
    list.push(ProbeTemplate{id:"probe.process".into(),name:"进程内存".into(),category:"process".into(),description:"ADB 定时读取目标进程的 RSS（KiB）".into(),plugin_id:ID.into(),default_enabled:false,script_preview:"send({ event: 'process', pid: Process.id, arch: Process.arch });".into()});
    list
}
#[cfg(test)]
mod process_tests {
    use super::*;
    #[test]
    fn production_process_identity_does_not_depend_on_jdwp(){
        let production=ProcessInfo{pid:41,name:"app.release".into(),user:"u0_a12".into(),debuggable:false};
        let list=[production];
        assert!(process_for(&list,"app.release",Some(41)).is_some());
        assert!(process_for(&list,"app.release",Some(42)).is_none());
        assert!(process_for(&list,"other.app",None).is_none());
    }
}
fn category(tag: &str, line: &str) -> Option<&'static str> {
    let t = tag.to_ascii_lowercase();
    let l = line.to_ascii_lowercase();
    if let Some((_,_,cat,_))=TAG_PROBES.iter().find(|(_,_,_,needle)|t.contains(needle)){return Some(cat)}
    if t.contains("activity") || t.contains("lifecycle") {
        Some("lifecycle")
    } else if t.contains("okhttp") || t.contains("conscrypt") || t.contains("network") {
        Some("network")
    } else if t.contains("cipher") || t.contains("crypto") {
        Some("crypto")
    } else if t.contains("sqlite") || t.contains("storage") {
        Some("storage")
    } else if t.contains("trace") {
        Some("trace")
    } else if t == "megumin" {
        ["lifecycle", "network", "crypto", "storage", "trace"]
            .into_iter()
            .find(|c| l.starts_with(c))
    } else {
        None
    }
}
fn event(ctx: &ToolContext, s: &DynamicSessionInfo, p: &ProbeTemplate, payload: Value) {
    let mut ev = json!(DynamicEvent {
        id: id("evt"),
        timestamp: now(),
        category: p.category.clone(),
        severity: "info".into(),
        probe_id: p.id.clone(),
        title: p.name.clone(),
        payload,
        ..Default::default()
    });
    ev["payload"]["sessionId"] = json!(s.session_id);
    ev["payload"]["workspaceId"] = json!(ctx.active.as_ref().map(|w| w.snapshot.read().id.clone()));
    if let Some(class) = ev["payload"]["className"].as_str() {
        ev["className"] = json!(class)
    }
    if let Some(method) = ev["payload"]["methodName"].as_str() {
        ev["methodName"] = json!(method)
    }
    ev["payload"]["pid"] = json!(s.pid);
    if ev["payload"]["source"].is_null() {
        ev["payload"]["source"] = json!(s.engine);
    }
    if ctx.hook(HookPoint::OnDynamicEvent, &mut ev).is_ok() {
        emit(&ctx.events, "dynamic.event", ev);
    }
}
async fn next_log_line<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<String>> {
    use tokio::io::AsyncReadExt;
    const LIMIT: u64 = 64 * 1024;
    let mut bytes = Vec::new();
    let mut oversized = false;
    loop {
        bytes.clear();
        let count = (&mut *reader)
            .take(LIMIT)
            .read_until(b'\n', &mut bytes)
            .await?;
        if count == 0 {
            return Ok(None);
        }
        if bytes.ends_with(b"\n") || count < LIMIT as usize {
            if !oversized {
                return Ok(Some(String::from_utf8_lossy(&bytes).into_owned()));
            }
            oversized = false;
        } else {
            oversized = true;
        }
    }
}
fn live_metadata(line: &str) -> Option<(&str, Value)> {
    let mut it = line.split_whitespace();
    let (_date, _time, pid, tid, _prio, tag) = (
        it.next()?,
        it.next()?,
        it.next()?,
        it.next()?,
        it.next()?,
        it.next()?,
    );
    let tag = tag.trim_end_matches(':');
    let message = it.collect::<Vec<_>>().join(" ");
    let cat = category(tag, message.trim_start_matches(':').trim())?;
    let mut p = json!({"tag":tag,"logPid":pid,"threadId":tid,"source":"adb_logcat"});
    for word in message.split_whitespace() {
        if cat == "network" {
            if let Ok(u) = url::Url::parse(word) {
                if let Some(h) = u.host_str() {
                    p["host"] = json!(h);
                    p["scheme"] = json!(u.scheme());
                    p["path"] = json!(u.path());
                }
            }
        }
        if let Some((k, v)) = word.split_once('=')
            && v.len() <= 250
        {
            match k {
                "class" | "method"
                    if v.chars()
                        .all(|c| c.is_alphanumeric() || "._$<>".contains(c)) =>
                {
                    p[if k == "class" {
                        "className"
                    } else {
                        "methodName"
                    }] = json!(v)
                }
                "signature" if v.starts_with('(') && v.contains(')') => p["signature"] = json!(v),
                "dexPc" => {
                    if let Ok(pc) = v.parse::<u32>() {
                        p["dexPc"] = json!(pc);
                    }
                }
                "line" => {
                    if let Ok(n) = v.parse::<usize>() {
                        p["line"] = json!(n)
                    }
                }
                _ => {}
            }
        }
        if cat == "crypto"
            && ["AES/", "SHA-", "MD5", "TLSv"]
                .iter()
                .any(|k| word.starts_with(k))
            && word.len() < 64
        {
            p["algorithm"] = json!(word);
        }
        if cat == "trace" {
            if let Some(ms) = word
                .strip_prefix("durationMs=")
                .and_then(|x| x.parse::<u64>().ok())
            {
                p["durationMs"] = json!(ms);
            }
        }
    }
    Some((cat, p))
}
impl HybridDynamicEngine {
    fn current(&self, id: &str) -> Result<DynamicSessionInfo> {
        self.sessions
            .lock()
            .get(id)
            .map(|s| s.info.clone())
            .context("会话已结束，请重新选择当前应用并附加")
    }
}
#[async_trait]
impl DynamicProbeEngine for HybridDynamicEngine {
    async fn list_devices(&self) -> Result<Vec<DynamicDevice>> {
        let mut d = self.adb.devices().await.unwrap_or_default();
        d.push(DynamicDevice {
            id: REPLAY.into(),
            name: "Pixel 9 Pro · recorded telemetry".into(),
            android_version: "15 (replay)".into(),
            abi: "arm64-v8a".into(),
            transport: "replay_sandbox".into(),
            engine: "replay_sandbox".into(),
            status: "online".into(),
        });
        Ok(d)
    }
    async fn list_processes(&self, device: &str) -> Result<Vec<ProcessInfo>> {
        if device == REPLAY {
            Ok(vec![ProcessInfo {
                pid: 4101,
                name: SAMPLE.into(),
                user: "replay".into(),
                debuggable: true,
            }])
        } else {
            self.adb.processes(device).await
        }
    }
    async fn attach(&self, req: &Value, ctx: &ToolContext) -> Result<DynamicSessionInfo> {
        let device = string_arg(req, "deviceId")?;
        let workspace_name = ctx.active.as_ref().map(|w| w.snapshot.read().summary.package_name.clone());
        let name = req["packageName"].as_str().or(workspace_name.as_deref()).context("请选择工作区 APK 或指定应用包名")?;
        let mode=req["mode"].as_str().unwrap_or("attach");
        ensure!(matches!(mode,"attach"|"spawn"),"未知进程模式");
        let replay = device == REPLAY;
        ensure!(valid_package(name), "无效包名");
        let mut list=self.list_processes(device).await?;
        if (mode=="spawn" || req["autoSpawn"] == true) && !replay && process_for(&list,name,None).is_none() {
            let launch=self.adb.shell(device,&format!("shell:monkey -p {name} -c android.intent.category.LAUNCHER 1")).await?;
            ensure!(launch.contains("Events injected: 1"),"应用未安装或无法启动：{launch}");
            for _ in 0..8 {
                list=self.list_processes(device).await?;
                if process_for(&list,name,None).is_some(){break}
                sleep(Duration::from_millis(200)).await;
            }
        }
        let p=process_for(&list,name,None).context("未发现运行中的应用主进程，请启动已安装的应用或选择 spawn")?;
        let stream = if replay {
            None
        } else {
            Some(self.adb.logcat(device, p.pid).await?)
        };
        let info = DynamicSessionInfo {
            session_id: id("session"),
            device_id: device.into(),
            package_name: name.into(),
            pid: p.pid,
            engine: if req["engine"] == "frida_embedded" {
                "frida_embedded"
            } else if replay {
                "replay_sandbox"
            } else {
                "adb_telemetry"
            }
            .into(),
            active_probes: vec![],
            started_at: now(),
        };
        if req["engine"] == "frida_embedded" {
            #[cfg(feature = "frida-native")]
            {
                ensure!(
                    !replay && p.debuggable,
                    "native observations require a JDWP-debuggable app"
                );
                let d = device.to_owned();
                let pid = u32::try_from(p.pid)?;
                let facts =
                    tokio::task::spawn_blocking(move || frida_native::observe(&d, pid)).await??;
                event(ctx, &info, &presets()[0], facts);
            }
            #[cfg(not(feature = "frida-native"))]
            {
                bail!("frida-native feature is disabled")
            }
        }
        let sid = info.session_id.clone();
        let members = self.sessions.clone();
        let cancel = ctx.cancel.child_token();
        {
            let mut sessions = members.lock();
            ensure!(sessions.len() < 32, "too many sessions");
            sessions.insert(
                sid.clone(),
                Session {
                    preferences: BTreeMap::new(),
                    info: info.clone(),
                    cancel: cancel.clone(),
                    frida_cancel: None,
                },
            );
        }
        let ctx = ctx.clone();
        let adb=self.adb.clone();
        let watched=info.clone();
        let mut probes = presets();
        probes.extend(ctx.extensions.probes.clone());
        tokio::spawn(async move {
            let mut reader = stream.map(BufReader::new);
            let mut seq = 0usize;
            let monitor=async {
                if replay { std::future::pending::<()>().await; }
                let probe=presets().into_iter().find(|p|p.id=="probe.process").unwrap();
                loop {
                    sleep(Duration::from_secs(2)).await;
                    if !members.lock().get(&sid).is_some_and(|s| s.info.active_probes.contains(&probe.id)) { continue; }
                    let Ok(report)=adb.shell(&watched.device_id,"shell:ps -A -o PID,NAME,RSS").await else {continue};
                    if !report.lines().next().is_some_and(|h| h.split_whitespace().eq(["PID","NAME","RSS"])) { continue; }
                    let mut rows=report.lines().skip(1).map(str::split_whitespace);
                    let record=rows.find_map(|mut row|{
                        if row.next()?.parse::<usize>().ok()?!=watched.pid || row.next()?!=watched.package_name {return None;}
                        Some(row.next().and_then(|s|s.parse::<u64>().ok()))
                    });
                    let Some(rss)=record else {break};
                    if let Some(rss)=rss && members.lock().get(&sid).is_some_and(|s|s.info.active_probes.contains(&probe.id)){
                        event(&ctx,&watched,&probe,json!({"source":"adb_ps","rssKiB":rss}));
                    }
                }
            };
            tokio::pin!(monitor);
            loop {
                let observation = tokio::select! {_ = cancel.cancelled()=>break,_=&mut monitor=>break, v=async{
                    if let Some(r)=reader.as_mut(){
                        let line=next_log_line(r).await.ok()??;
                        Some(live_metadata(&line).map(|(k,p)|(k.to_owned(),p)))}
                    else{sleep(Duration::from_millis(250)).await;let cats=["lifecycle","network","crypto","storage","trace"];let k=cats[seq%cats.len()];seq+=1;
                        let value=match k{"lifecycle"=>json!({"transition":"onResume"}),"network"=>json!({"host":"example.invalid","scheme":"https"}),"crypto"=>json!({"algorithm":"AES/GCM/NoPadding"}),"storage"=>json!({"operation":"read","kind":"preferences"}),_=>json!({"method":"render","durationMs":3})};
                        Some(Some((k.to_owned(),value)))}
                }=>v};
                let Some(observation) = observation else {
                    break;
                };
                let Some((cat, payload)) = observation else {
                    continue;
                };
                let Some(s) = members.lock().get(&sid).map(|s| s.info.clone()) else {
                    break;
                };
                for probe in probes
                    .iter()
                    .filter(|p| p.category == cat && s.active_probes.contains(&p.id) && TAG_PROBES.iter().find(|(id,_,_,_)|p.id.strip_prefix("probe.")==Some(*id)).is_none_or(|(_,_,_,tag)|payload["tag"].as_str().is_some_and(|t|t.to_ascii_lowercase().contains(tag))))
                {
                    event(&ctx, &s, probe, payload.clone());
                }
            }
            if !cancel.is_cancelled() {
                emit(&ctx.events,"dynamic.session_ended",json!({"sessionId":sid,"deviceId":watched.device_id,"pid":watched.pid,
                    "packageName":watched.package_name,"reason":"原进程退出或日志连接已断开，请重新附加到当前 PID"}));
            }
            cancel.cancel();
            members.lock().remove(&sid);
        });
        Ok(info)
    }
    async fn deploy_probe(&self, sid: &str, p: &ProbeTemplate) -> Result<String> {
        let mut sessions = self.sessions.lock();
        let s = sessions.get_mut(sid).context("session ended")?;
        if !s.info.active_probes.contains(&p.id) {
            s.info.active_probes.push(p.id.clone());
        }
        Ok(format!("{sid}/{}", p.id))
    }
    async fn detach(&self, sid: &str) -> Result<()> {
        let s = self
            .sessions
            .lock()
            .remove(sid)
            .context("unknown session")?;
        s.cancel.cancel();
        Ok(())
    }
}
#[async_trait]
impl MeguminPlugin for HybridDynamicEngine {
    fn on_disable(&self) {
        let mut sessions = self.sessions.lock();
        for s in sessions.values() {
            s.cancel.cancel();
        }
        sessions.clear();
    }
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "CrimsonResonance",
            "ADB logcat and reproducible telemetry replay",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        [
            ("run_script","运行 Frida JS 脚本或启用遥测预设",true,json!({"deviceId":s,"packageName":s,"mode":s,"sessionId":s,"presetIds":{"type":"array","items":{"type":"string"}},"customScript":s,"autoStartFrida":{"type":"boolean"}}),vec!["deviceId","packageName"]),
            ("trace_method","Observe entry to one exact debug method overload",true,json!({"sessionId":s,"symbol":s,"line":{"type":"integer"},"sampleEvery":{"type":"integer"}}),vec!["sessionId","symbol"]),
            ("list_devices", "Discover devices", false, json!({}), vec![]),
            (
                "list_processes",
                "List running processes",
                false,
                json!({"deviceId":s}),
                vec!["deviceId"],
            ),
            (
                "attach",
                "Observe a running app",
                true,
                json!({"deviceId":s,"packageName":s,"mode":s,"engine":s,"autoSpawn":{"type":"boolean"}}),
                vec!["deviceId"],
            ),
            (
                "deploy_probe",
                "Enable a telemetry filter",
                true,
                json!({"sessionId":s,"probeId":s,"customScript":{"type":["string","null"]}}),
                vec!["sessionId", "probeId"],
            ),
            (
                "detach",
                "End telemetry capture",
                true,
                json!({"sessionId":s}),
                vec!["sessionId"],
            ),
            (
                "list_probes",
                "List telemetry filters",
                false,
                json!({}),
                vec![],
            ),
        ]
        .into_iter()
        .map(|(i, d, write, p, r)| {
            tool(
                ID,
                &format!("dynamic.{i}"),
                d,
                "dynamic",
                if write {
                    "DynamicInstrument"
                } else {
                    "DynamicObserve"
                },
                p,
                &r,
            )
        })
        .collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let probes = || {
            let mut v = presets();
            v.extend(c.extensions.probes.clone());
            v
        };
        match id {
            "dynamic.run_script" => {
                let device=string_arg(&a,"deviceId")?;
                let pkg=a["packageName"].as_str().filter(|s|!s.is_empty()).map(str::to_owned).or_else(|| c.active.as_ref().map(|w| w.snapshot.read().summary.package_name.clone())).context("缺少目标应用包名")?;
                let mode = a["mode"].as_str().unwrap_or("attach");
                let available=probes();
                let requested=match a.get("presetIds") {
                    Some(ids)=>serde_json::from_value::<Vec<String>>(ids.clone())?,
                    None=>c.settings.analysis.dynamic_default_probes.clone(),
                };
                ensure!(requested.iter().all(|id|available.iter().any(|p|p.id==*id)),"未知遥测预设");
                let existing=a["sessionId"].as_str();
                let mut attach_req = a.clone();
                attach_req["packageName"] = json!(pkg);
                if attach_req.get("autoSpawn").is_none() {
                    attach_req["autoSpawn"] = json!(true);
                }
                let info=if let Some(sid)=existing{
                    let info=self.current(sid)?;
                    ensure!(info.device_id==device && info.package_name==pkg,"会话与目标不符");
                    if device!=REPLAY { self.checked_app(sid,c).await?; } info
                } else {self.attach(&attach_req,c).await?};

                let custom_script = a["customScript"].as_str().map(str::trim).filter(|s| !s.is_empty());
                let mut custom_executed = false;
                let mut warning: Option<String> = None;
                let mut frida_version: Option<String> = None;

                if let Some(script_src) = custom_script {
                    if device == REPLAY {
                        warning = Some("回放会话仅启用选中的遥测探针，自定义脚本未在虚拟回放设备中执行。".into());
                    } else {
                        let running_pid = self
                            .adb
                            .shell(device, frameworks::FRIDA_PID_QUERY)
                            .await
                            .unwrap_or_default();
                        let mut frida_ready = running_pid
                            .split_whitespace()
                            .any(|p| p.parse::<u32>().is_ok_and(|n| n > 0));
                        let mut start_err: Option<String> = None;
                        if !frida_ready && a["autoStartFrida"].as_bool().unwrap_or(false) {
                            match frameworks::start_frida_server(&self.adb, device).await {
                                Ok(_) => frida_ready = true,
                                Err(e) => start_err = Some(e.to_string()),
                            }
                        }
                        if frida_ready {
                            let parent_cancel = self
                                .sessions
                                .lock()
                                .get(&info.session_id)
                                .map(|s| s.cancel.clone())
                                .context("会话已结束")?;
                            match frida_runner::start_live_script(
                                &self.adb,
                                device,
                                &pkg,
                                mode,
                                info.pid,
                                script_src,
                                info.clone(),
                                c.clone(),
                                parent_cancel,
                            )
                            .await
                            {
                                Ok(live) => {
                                    custom_executed = true;
                                    frida_version = Some(live.frida_version);
                                    let mut sessions = self.sessions.lock();
                                    if let Some(s) = sessions.get_mut(&info.session_id) {
                                        if let Some(old) = s.frida_cancel.replace(live.cancel) {
                                            old.cancel();
                                        }
                                        s.info.pid = live.pid;
                                        s.info.engine = "frida".into();
                                    }
                                }
                                Err(err) => {
                                    warning = Some(format!(
                                        "Frida 注入失败（{err}）；当前已回退启用内置遥测探针。"
                                    ));
                                }
                            }
                        } else if let Some(err) = start_err {
                            warning = Some(format!(
                                "设备未报告正在运行的 Frida 服务（自动启动失败：{err}）；当前已启用内置遥测探针。"
                            ));
                        } else {
                            warning = Some(
                                "设备未报告正在运行的 Frida 服务。请先启动 frida-server，当前已启用内置遥测探针。"
                                    .into(),
                            );
                        }
                    }
                }
                let mut sessions=self.sessions.lock();
                let session=sessions.get_mut(&info.session_id).context("会话已结束")?;
                for id in requested {if !session.info.active_probes.contains(&id){session.info.active_probes.push(id);}}
                let mut out=json_value(&session.info)?;
                out["customScriptExecuted"]=json!(custom_executed);
                if let Some(v) = frida_version { out["fridaVersion"] = json!(v); }
                if let Some(message) = warning { out["warning"] = json!(message); }
                Ok(out)
            }
            "dynamic.list_devices" => json_value(self.list_devices().await?),
            "dynamic.list_processes" => {
                json_value(self.list_processes(string_arg(&a, "deviceId")?).await?)
            }
            "dynamic.trace_method" => self.trace_method(a, c).await,
            "dynamic.list_probes" => json_value(probes()),
            "dynamic.attach" => json_value(self.attach(&a, c).await?),
            "dynamic.detach" => {
                self.detach(string_arg(&a, "sessionId")?).await?;
                Ok(json!({"ok":true}))
            }
            "dynamic.deploy_probe" => {
                let sid = string_arg(&a, "sessionId")?;
                self.current(sid)?;
                let id = string_arg(&a, "probeId")?;
                let p = probes()
                    .into_iter()
                    .find(|p| p.id == id)
                    .context("unknown probe")?;
                ensure!(
                    a["customScript"].is_null()
                        || a["customScript"].as_str() == Some(&p.script_preview),
                    "use a registered declarative telemetry filter"
                );
                Ok(json!({"deploymentId":self.deploy_probe(sid,&p).await?,"status":"active"}))
            }
            _ => bail!("unknown dynamic tool"),
        }
    }
}

#[tokio::test]
async fn logcat_skips_overlong_records_and_keeps_lossy_text() {
    let mut bytes = vec![b'x'; 90000];
    bytes.extend_from_slice(b"\nvalid\xff\n");
    let mut reader = BufReader::new(bytes.as_slice());
    assert_eq!(
        next_log_line(&mut reader).await.unwrap().unwrap(),
        "valid�\n"
    );
}
