mod readonly;
use super::{adb::AdbClient, screen::local_device};
use megumin_plugin_api::*;
const ID: &str = "plugin.dynamic-frameworks";
pub struct Frameworks;

pub(crate) const FRIDA_PID_QUERY: &str = "shell:pidof frida-server megumin-frida-server";

pub async fn host_frida() -> (Option<std::path::PathBuf>, Option<String>) {
    let binary = if cfg!(windows) { "frida.exe" } else { "frida" };
    let path = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(binary))
        .find(|p| p.is_file());
    let Some(bin) = &path else {
        return (None, None);
    };
    let mut cli = tokio::process::Command::new(bin);
    #[cfg(windows)]
    cli.creation_flags(0x08000000);
    let version = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        cli.arg("--version").kill_on_drop(true).output(),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .filter(|o| o.status.success())
    .and_then(|o| String::from_utf8(o.stdout).ok())
    .map(|v| v.trim().chars().take(80).collect::<String>())
    .filter(|v| !v.is_empty());
    (path, version)
}
pub const FRIDA_STAGED_QUERY: &str = "if test -f /data/local/tmp/megumin-frida-server || test -f /data/local/tmp/frida-server || command -v frida-server >/dev/null; then echo yes; else echo no; fi";

pub async fn locate_frida_binary(adb: &AdbClient, device: &str) -> Result<Option<String>> {
    let out = adb
        .shell(
            device,
            "shell:for p in /data/local/tmp/megumin-frida-server /data/local/tmp/frida-server /data/adb/frida-server; do if test -f \"$p\"; then echo \"$p\"; exit 0; fi; done; command -v frida-server 2>/dev/null || true",
        )
        .await?;
    Ok(out.lines().next().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
}

pub async fn start_frida_server(adb: &AdbClient, device: &str) -> Result<(String, bool)> {
    let mut pid = adb.shell(device, FRIDA_PID_QUERY).await.unwrap_or_default();
    if !pid.trim().is_empty() {
        let forwarded = adb.forward_tcp(device, 27042, 27042).await.is_ok();
        return Ok((pid.trim().to_owned(), forwarded));
    }
    let _ = adb.root_device(device).await;
    let bin = locate_frida_binary(adb, device)
        .await?
        .context("设备未找到 frida-server 二进制，请先点击“一键准备分析环境”自动部署随包 frida-server")?;
    ensure!(
        bin.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)),
        "无效 frida-server 路径"
    );
    let start_cmd = format!(
        "chmod 0755 {bin} && (setsid {bin} -l 0.0.0.0:27042 </dev/null >/dev/null 2>&1 &); sleep 0.3"
    );
    admin(adb, device, &start_cmd).await?;
    for _ in 0..16 {
        pid = adb.shell(device, FRIDA_PID_QUERY).await.unwrap_or_default();
        if !pid.trim().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    ensure!(
        !pid.trim().is_empty(),
        "frida-server 启动后未检测到存活进程，请确认二进制 ABI 与设备架构一致"
    );
    let forwarded = adb.forward_tcp(device, 27042, 27042).await.is_ok();
    Ok((pid.trim().to_owned(), forwarded))
}
#[allow(dead_code)]
pub(crate) async fn script_warning(adb: &AdbClient, device: &str) -> &'static str {
    let Ok(output) = adb.shell(device, FRIDA_PID_QUERY).await else {
        return "无法读取设备 Frida 服务状态。当前会话仅启用选中的遥测探针，自定义脚本未执行。";
    };
    if !output
        .split_whitespace()
        .any(|pid| pid.parse::<u32>().is_ok_and(|n| n > 0))
    {
        return "设备未报告正在运行的 Frida 服务。当前会话仅启用选中的遥测探针，自定义脚本未执行。";
    }
    match host_frida().await {
        (_, Some(_)) => {
            "已检测到设备 Frida 服务和本机命令行。当前会话仅启用选中的遥测探针，自定义脚本未执行。"
        }
        (None, None) => {
            "设备 Frida 服务已运行，本机未找到 frida-tools。当前会话仅启用选中的遥测探针，自定义脚本未执行。"
        }
        _ => {
            "设备 Frida 服务已运行，本机 Frida 版本检查失败。当前会话仅启用选中的遥测探针，自定义脚本未执行。"
        }
    }
}

// Only fixed management operations and validated module identifiers reach this helper.
async fn admin(adb: &AdbClient, device: &str, command: &str) -> Result<String> {
    if adb.shell(device, "shell:id -u").await?.trim() == "0" {
        return adb.shell(device, &format!("shell:{command}")).await;
    }
    ensure!(
        adb.shell(device, "shell:su -c 'id -u'").await?.trim() == "0",
        "当前 ADB shell 没有设备管理员权限"
    );
    let quoted = command.replace('\'', "'\"'\"'");
    adb.shell(device, &format!("shell:su -c '{quoted}'")).await
}
#[async_trait]
impl MeguminPlugin for Frameworks {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "沙箱框架",
            "Magisk、Zygisk、LSPosed 与 frida-server 的可见状态及日志",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let mut tools: Vec<_> = ["status", "modules", "logs"]
            .into_iter()
            .map(|name| {
                tool(
                    ID,
                    &format!("frameworks.{name}"),
                    "读取当前模拟器的框架诊断信息",
                    "dynamic",
                    "DynamicObserve",
                    json!({"deviceId":{"type":"string"},"instanceId":{"type":"string"}}),
                    &["deviceId"],
                )
            })
            .collect();
        let s = json!({"type":"string"});
        tools.extend([
            tool(
                ID,
                "framework.toggle_magisk_module",
                "启用或禁用已安装的 Magisk 模块",
                "dynamic",
                "DynamicInstrument",
                json!({"deviceId":s,"moduleId":s,"enabled":{"type":"boolean"}}),
                &["deviceId", "moduleId", "enabled"],
            ),
            tool(
                ID,
                "framework.set_lsposed_scope",
                "查看指定模块和应用的手动作用域设置步骤",
                "dynamic",
                "DynamicObserve",
                json!({"deviceId":s,"moduleId":s,"packageName":s}),
                &["deviceId", "moduleId", "packageName"],
            ),
            tool(
                ID,
                "framework.manage_frida_server",
                "启动、查询或停止设备上的 frida-server 并配置 27042 转发",
                "dynamic",
                "DynamicInstrument",
                json!({"deviceId":s,"action":{"type":"string","enum":["status","start","stop"]}}),
                &["deviceId", "action"],
            ),
        ]);
        tools
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let device = string_arg(&a, "deviceId")?;
        ensure!(local_device(device), "无效设备序列号");
        if let Some(generation) = a["instanceId"].as_str() {
            ensure!(id.starts_with("frameworks."), "专属沙箱只允许只读诊断");
            return readonly::inspect(c,device,id,generation).await;
        }
        let adb = AdbClient::default();
        match id {
            "framework.toggle_magisk_module" => {
                let module = string_arg(&a, "moduleId")?;
                ensure!(
                    module.len() <= 100
                        && module
                            .as_bytes()
                            .first()
                            .is_some_and(u8::is_ascii_alphabetic)
                        && module
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
                    "无效模块 ID"
                );
                let enable = a["enabled"].as_bool().context("需要 enabled 参数")?;
                let operation = if enable {
                    "rm -f disable"
                } else {
                    "touch disable"
                };
                let command = format!(
                    "cd /data/adb/modules/{module} && test -f module.prop && test ! -L disable && {operation} && echo OK"
                );
                let result = admin(&adb, device, &command).await?;
                ensure!(result.trim() == "OK", "模块未找到或更新失败：{result}");
                return Ok(json!({"moduleId":module,"enabled":enable,"rebootRequired":true}));
            }
            "framework.set_lsposed_scope" => {
                let package = string_arg(&a, "packageName")?;
                let module = string_arg(&a, "moduleId")?;
                ensure!(
                    super::valid_package(package) && !module.is_empty(),
                    "请输入模块与目标应用"
                );
                let installed = adb
                    .shell(device, &format!("shell:pm path {package}"))
                    .await?;
                ensure!(installed.starts_with("package:"), "目标应用尚未安装");
                return Ok(
                    json!({"status":"manual","applied":false,"moduleId":module,"packageName":package,"instructions":format!("打开 LSPosed 管理器，在模块列表选择 {module}，在作用域页勾选 {package}，然后重启目标应用。")}),
                );
            }
            "framework.manage_frida_server" => {
                let action = string_arg(&a, "action")?;
                ensure!(
                    matches!(action, "status" | "start" | "stop"),
                    "支持 start、status 与 stop 操作"
                );
                if action == "start" {
                    let (pid, forwarded) = start_frida_server(&adb, device).await?;
                    return Ok(json!({"running":true,"pid":pid,"forwarded":forwarded}));
                }
                let status = || adb.shell(device, FRIDA_PID_QUERY);
                let mut pid = status().await?;
                if action == "stop" && !pid.trim().is_empty() {
                    let result =
                        admin(&adb, device, "for p in $(pidof frida-server megumin-frida-server); do kill -TERM \"$p\" || exit 1; done; echo OK").await?;
                    ensure!(result.trim() == "OK", "停止服务失败：{result}");
                    for _ in 0..10 {
                        pid = status().await?;
                        if pid.trim().is_empty() {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                    ensure!(pid.trim().is_empty(), "服务仍在运行");
                }
                let forwarded = adb.forward_27042(device).await.unwrap_or(false);
                return Ok(json!({"running":!pid.trim().is_empty(),"pid":pid.trim(),"forwarded":forwarded}));
            }
            _ => {}
        }
        if id == "frameworks.status" {
            let (magisk, zygisk, lsposed, frida) = tokio::try_join!(
                adb.shell(device, "shell:command -v magisk && magisk -v"),
                adb.shell(device, "shell:getprop ro.dalvik.vm.native.bridge"),
                adb.shell(device, "shell:pidof lspd"),
                adb.shell(device, FRIDA_PID_QUERY)
            )?;
            let staged_cmd = format!("shell:{FRIDA_STAGED_QUERY}");
            let ((path,version), py_frida, staged, forward) = tokio::join!(
                host_frida(),
                crate::frida_runner::find_frida_python(),
                adb.shell(device,&staged_cmd),
                adb.forward_27042(device)
            );
            let effective_ver = version.or_else(|| py_frida.as_ref().map(|(_, v)| v.clone()));
            return Ok(
                json!({"hostFridaPath":path.or_else(|| py_frida.as_ref().map(|(p, _)| p.clone())),"hostFridaVersion":effective_ver,"fridaBinaryStaged":staged.ok().map(|s|s.trim()=="yes"),"adbForward27042":forward.ok(),"customJsExecution":py_frida.is_some(),"magisk":magisk.trim(),"nativeBridge":zygisk.trim(),"lsposedPid":lsposed.trim(),"fridaPid":frida.trim()}),
            );
        }
        if id == "frameworks.logs" {
            return Ok(
                readonly::logs(&adb.shell(device,"shell:logcat -d -t 120 -s LSPosed:I Magisk:I LSPManager:I").await?,false),
            );
        }
        ensure!(id == "frameworks.modules", "未知框架诊断");
        let raw=match adb.shell(device,"shell:if test -r /data/adb/modules && test -x /data/adb/modules; then echo ACCESSIBLE; for d in /data/adb/modules/*; do if test -r \"$d/module.prop\"; then echo MODULE; grep -E '^(id|name|version|author|description)=' \"$d/module.prop\"; if test -e \"$d/disable\"; then echo enabled=false; else echo enabled=true; fi; fi; done; fi").await {
            Ok(raw) => raw,
            Err(e) => return Ok(json!({"readable":false,"modules":[],"note":e.to_string()})),
        };
        let mut modules = vec![];
        for block in raw.split("MODULE").skip(1) {
            let mut obj = serde_json::Map::new();
            for line in block.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    obj.insert(k.into(), json!(v.trim()));
                }
            }
            modules.push(obj)
        }
        Ok(json!({"readable":raw.starts_with("ACCESSIBLE"),"modules":modules,"state":if raw.starts_with("ACCESSIBLE"){"readable"}else{"unavailable"}}))
    }
}
