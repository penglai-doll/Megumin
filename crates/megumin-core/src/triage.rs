use super::*;
use std::time::Duration;
async fn invoke(k: &MeguminKernel, c: &ToolContext, id: &str, args: Value) -> Result<Value> {
    let record = k
        .invoke_with(c, ToolCallSource::ExplosionDag, id, args)
        .await;
    ensure!(record.ok, "{}", record.summary);
    record.data.context("工具没有返回结果")
}
pub async fn collect(k: &MeguminKernel, c: &ToolContext) -> Value {
    let opts = &c.settings.analysis;
    let mut notes = vec![];
    let mut devices = vec![];
    match invoke(k, c, "dynamic.list_devices", json!({})).await {
        Ok(v) => {
            for d in v.as_array().into_iter().flatten() {
                let id = d["id"].as_str().unwrap_or("");
                if d["status"] == "online"
                    && (id.starts_with("emulator-")
                        || id.starts_with("127.0.0.1:")
                        || id.starts_with("[::1]:"))
                {
                    devices.push(id.to_owned())
                }
            }
        }
        Err(e) => notes.push(e.to_string()),
    }
    let skip = |msg: &str| json!({"status":"skipped","summary":msg,"notes":notes});
    let device = match devices.as_slice() {
        [] => return skip("未检测到在线模拟器，已跳过快速动态采样"),
        [d] => d,
        _ => return skip("检测到多个模拟器，请保留一个用于快速动态采样"),
    };
    if k.mode() == PermissionMode::SafeAudit {
        return skip("当前权限为静态安全审计，已跳过设备操作");
    }
    let Ok(w) = c.workspace() else {
        return skip("缺少活动样本");
    };
    let package = w.snapshot.read().summary.package_name.clone();
    let ws = w.snapshot.read().id.clone();
    let capture_id = id("quick");
    let mut session = None::<String>;
    let mut proxy = false;
    let mut events = Vec::<Value>::new();
    let mut rx = c.events.subscribe();
    let result:Result<()>=async{
        if opts.dynamic_capture_traffic{
            match invoke(k,c,"traffic.start_proxy",json!({"port":0,"deviceId":device,"testHosts":[],"sessionId":capture_id,"autoConfigureAdbProxy":true})).await{
                Ok(_)=>proxy=true,Err(e)=>notes.push(format!("抓包未启动：{e}"))
            }
        }
        if opts.dynamic_auto_install{
            let started=invoke(k,c,"emulator.quick_launch",json!({"deviceId":device,"workspaceId":ws})).await?;
            ensure!(started["launched"]==true,"{}",started["launchError"].as_str().unwrap_or("目标应用没有启动"));
        }else{invoke(k,c,"emulator.app_action",json!({"deviceId":device,"action":"restart"})).await?;}
        let attached=invoke(k,c,"dynamic.attach",json!({"deviceId":device,"packageName":package})).await?;
        let sid=string_arg(&attached,"sessionId")?.to_owned();session=Some(sid.clone());
        for probe in &opts.dynamic_default_probes{
            if let Err(e)=invoke(k,c,"dynamic.deploy_probe",json!({"sessionId":sid,"probeId":probe})).await{notes.push(format!("{probe}：{e}"))}
        }
        let end=tokio::time::Instant::now()+Duration::from_secs(opts.dynamic_timeout_sec);
        while let Ok(item)=tokio::time::timeout_at(end,rx.recv()).await{match item{
            Ok(ev) if ev.kind=="dynamic.event" && ev.payload["payload"]["sessionId"]==sid && events.len()<2048=>events.push(ev.payload),
            Ok(_)=>{},Err(broadcast::error::RecvError::Lagged(n))=>notes.push(format!("事件队列超出容量，略过 {n} 项")),Err(_)=>break,
        }}
        Ok(())
    }.await;
    if let Some(sid) = &session
        && let Err(e) = invoke(k, c, "dynamic.detach", json!({"sessionId":sid})).await
    {
        notes.push(format!("结束会话：{e}"))
    }
    let mut flows = vec![];
    if proxy {
        if let Ok(v) = invoke(k, c, "traffic.list_flows", json!({})).await {
            flows.extend(
                v.as_array()
                    .into_iter()
                    .flatten()
                    .filter(|r| r["sessionId"] == capture_id)
                    .cloned(),
            );
        }
        if let Err(e) = invoke(k, c, "traffic.stop_proxy", json!({"sessionId":capture_id})).await {
            notes.push(format!("恢复调试代理：{e}"))
        }
    }
    if let Err(e) = result {
        notes.push(e.to_string());
    }
    let hosts: BTreeSet<_> = flows
        .iter()
        .filter_map(|v| v["host"].as_str())
        .chain(events.iter().filter_map(|v| v["payload"]["host"].as_str()))
        .collect();
    let algorithms: BTreeSet<_> = events
        .iter()
        .filter_map(|v| v["payload"]["algorithm"].as_str())
        .collect();
    // A public HTTP request observed at the device proxy can belong to another app.
    // Only PID-scoped telemetry is eligible to change this APK's risk score.
    if let Some(v) = events
        .iter()
        .find(|v| v["payload"]["scheme"] == "http" && v["payload"]["host"].is_string())
    {
        let evidence = v["payload"]["host"].as_str().unwrap_or_default();
        w.snapshot.write().findings.push(SecurityFinding {
            id: id("dyn"),
            rule_id: "RUNTIME-HTTP".into(),
            title: "应用遥测记录了明文 HTTP 地址".into(),
            severity: "low".into(),
            category: "Network".into(),
            description: "当前调试进程在采样窗口内记录了 HTTP 地址。".into(),
            remediation: "核实传输内容并使用 TLS。".into(),
            evidence: format!("{} · {}", v["id"], evidence),
            location: FindingLocation {
                file: format!("logcat/{package}"),
                ..Default::default()
            },
        });
    }
    let status = if notes.is_empty() {
        "completed"
    } else {
        "partial"
    };
    let summary = format!(
        "{} 条应用遥测，{} 条设备代理流量，{} 个主机",
        events.len(),
        flows.len(),
        hosts.len()
    );
    json!({"status":status,"summary":summary,"deviceId":device,"packageName":package,"seconds":opts.dynamic_timeout_sec,"sessionId":session,
      "eventCount":events.len(),"flowCount":flows.len(),"hosts":hosts,"algorithms":algorithms,"notes":notes,
      "eventIds":events.iter().map(|v|&v["id"]).collect::<Vec<_>>(),"flowIds":flows.iter().map(|v|&v["id"]).collect::<Vec<_>>()})
}
