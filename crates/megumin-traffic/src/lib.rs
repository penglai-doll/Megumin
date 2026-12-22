//! Embedded loopback proxy for developer-configured Android test clients.
mod authority;
mod capture;
#[cfg(test)]
mod integration;
mod proxy;
mod tunnel;
use authority::Authority;
use capture::{Capture, Captured};
use megumin_core::synergy::SynergyCoordinator;
use megumin_dynamic::adb::{AdbClient, ProxyBinding};
use megumin_plugin_api::*;
use tokio_rustls::rustls::{
    ClientConfig, RootCertStore,
    pki_types::{CertificateDer, pem::PemObject},
};

use std::{collections::VecDeque, path::PathBuf, sync::Arc};
use tokio::{net::TcpListener, sync::Mutex};
const ID: &str = "plugin.dynamic-traffic";
fn workspace_id(ctx: &ToolContext) -> String {
    ctx.active
        .as_ref()
        .map(|w| w.snapshot.read().id.clone())
        .unwrap_or_default()
}
struct Running {
    _lock: std::fs::File,
    id: String,
    port: u16,
    tunnel_port: u16,
    tunnel_mitm: bool,
    cancel: CancellationToken,
    task: tokio::task::JoinHandle<()>,
    binding: Option<ProxyBinding>,
    session: Arc<RwLock<String>>,
    preserve_on_detach: bool,
}
#[derive(Clone)]
pub struct Traffic {
    dir: PathBuf,
    flows: Arc<RwLock<VecDeque<Captured>>>,
    run: Arc<Mutex<Option<Running>>>,
    link: SynergyCoordinator,
    kernel: std::sync::Weak<megumin_core::MeguminKernel>,
    adb: AdbClient,
    last_tunnel_port: Arc<std::sync::atomic::AtomicU16>,
}
impl Traffic {
    pub fn new(dir: PathBuf, link: SynergyCoordinator) -> Self {
        Self {
            dir,
            flows: Default::default(),
            run: Default::default(),
            link,
            kernel: Default::default(),
            adb: AdbClient::default(),
            last_tunnel_port: Default::default(),
        }
    }
    pub fn with_kernel(mut self, kernel: &Arc<megumin_core::MeguminKernel>) -> Self {
        self.kernel = Arc::downgrade(kernel);
        self
    }
    pub async fn bind_session(&self, id: &str, capture: &str, borrowed: bool) -> Result<()> {
        let mut state = self.run.lock().await;
        let run = state.as_mut().context("capture stopped")?;
        ensure!(run.id == capture && run.session.read().is_empty(), "已有会话或监听已更换，未重新绑定");
        run.preserve_on_detach = borrowed;
        *run.session.write() = id.into();
        Ok(())
    }

    pub async fn rollback_capture(&self, capture: &str) -> Result<Value> {
        self.stop_matching(None, Some(capture), None).await
    }
    async fn start(&self, a: &Value, c: &ToolContext) -> Result<Value> {
        let requested_mitm = a
            .get("tunnelMitm")
            .map(|value| value.as_bool().context("tunnelMitm 必须为布尔值"))
            .transpose()?;
        let mut guard = self.run.lock().await;
        let auto = a["autoConfigureAdbProxy"] == true;
        let device = a["deviceId"]
            .as_str()
            .filter(|s| !s.is_empty() && !s.starts_with("sim-"));
        if let Some(run) = guard.as_mut() {
            ensure!(
                a["reuse"] == true && !run.task.is_finished(),
                "proxy already running"
            );
            let mut restore_warning = None;
            ensure!(
                requested_mitm.is_none_or(|v| v == run.tunnel_mitm),
                "请先停止当前代理再更改 tunnelMitm"
            );
            if let (true, Some(device)) = (auto, device) {
                if let Some(binding) = &run.binding {
                    ensure!(binding.device == device, "代理已绑定到另一台设备");
                } else {
                    restore_warning = self.recover().await?;
                    run.binding = Some(self.configure_device(device, run.port).await?);
                }
            }
            return Ok(
                json!({"active":true,"started":false,"captureId":run.id,"port":run.port,"tunnelPort":run.tunnel_port,"tunnelMitm":run.tunnel_mitm,
                "adbProxyConfigured":device.is_some_and(|d| run.binding.as_ref().is_some_and(|b| b.device==d)),
                "restoreWarning":restore_warning,"warning":(auto && device.is_none()).then_some("本机代理已启动，请选择在线 ADB 设备")}),
            );
        }
        let port = u16::try_from(
            a["port"]
                .as_u64()
                .unwrap_or(c.settings.runtime.proxy_port as u64),
        )?;
        let explicit_listener = if port == 0 {
            None
        } else {
            Some(TcpListener::bind(("127.0.0.1", port)).await?)
        };
        // Claim the previous tunnel first when the HTTP listener can use any free port.
        let preferred = self
            .last_tunnel_port
            .load(std::sync::atomic::Ordering::Relaxed);
        let tunnels = match TcpListener::bind(("127.0.0.1", preferred)).await {
            Ok(listener) => listener,
            Err(e) if preferred != 0 && e.kind() == std::io::ErrorKind::AddrInUse => {
                TcpListener::bind(("127.0.0.1", 0)).await?
            }
            Err(e) => return Err(e.into()),
        };
        let listener = match explicit_listener {
            Some(l) => l,
            None => TcpListener::bind(("127.0.0.1", 0)).await?,
        };
        let port = listener.local_addr()?.port();
        let ca = Authority::load(&self.dir)?;
        let lock = self.profile_lock()?;
        let restore_warning = self.recover().await?;
        let tunnel_port = tunnels.local_addr()?.port();
        let mut roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if let Some(pem) = a["upstreamCaPem"].as_str() {
            roots.add(CertificateDer::from_pem_slice(pem.as_bytes())?)?;
        }
        let config = ClientConfig::builder_with_provider(Arc::new(rustls_rustcrypto::provider()))
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let session = Arc::new(RwLock::new(
            a["sessionId"].as_str().unwrap_or("").to_owned(),
        ));
        let cancel = CancellationToken::new();
        let tunnel_mitm = requested_mitm.unwrap_or(true);
        let proxy = proxy::prepare(
            listener,
            tunnels,
            a["upstreamProxy"].as_str(),
            ca,
            config,
            &a["testHosts"],
            tunnel_mitm,
            Capture::new(self, c, session.clone(), cancel.clone()),
            cancel.clone(),
        )?;
        let binding = if let (true, Some(device)) = (auto, device) {
            Some(self.configure_device(device, port).await?)
        } else {
            None
        };
        let configured = binding.is_some();
        let warning = (auto && !configured)
            .then_some("本机代理已启动。选择在线 ADB 设备后可配置 Android 系统代理。");
        self.flows.write().clear();
        let task = tokio::spawn(proxy);
        if let Some(workspace) = &c.active {
            let closed = workspace.lifetime.clone();
            let stopped = cancel.clone();
            let traffic = self.clone();
            let owner = session.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = stopped.cancelled() => {}
                    _ = closed.cancelled() => {
                        let follow_active = owner.read().is_empty() && traffic.kernel.upgrade().is_some_and(|k|k.active().is_some());
                        if !follow_active { let _ = traffic.stop_matching(None,None,Some(&owner)).await; }
                    }
                }
            });
        }
        self.last_tunnel_port
            .store(tunnel_port, std::sync::atomic::Ordering::Relaxed);
        let capture_id = id("capture");
        *guard = Some(Running {
            id: capture_id.clone(),
            _lock: lock,
            tunnel_port,
            tunnel_mitm,
            port,
            cancel,
            task,
            binding,
            session,
            preserve_on_detach: false,
        });
        Ok(
            json!({"port":port,"tunnelPort":tunnel_port,"tunnelMitm":tunnel_mitm,"address":"127.0.0.1","active":true,"started":true,"captureId":capture_id,"adbProxyConfigured":configured,"warning":warning,"restoreWarning":restore_warning}),
        )
    }
    async fn diagnose(&self, a: &Value, c: &ToolContext) -> Result<Value> {
        let (port, tunnel, tunnel_mitm, bound) = self
            .run
            .lock()
            .await
            .as_ref()
            .filter(|r| !r.task.is_finished())
            .map(|r| {
                (
                    Some(r.port),
                    Some(r.tunnel_port),
                    r.tunnel_mitm,
                    r.binding.as_ref().map(|b| b.device.clone()),
                )
            })
            .unwrap_or_default();
        let ws = workspace_id(c);
        let recorded = self.flows.read().iter().filter(|f| f.meta["workspaceId"]==ws).count();
        let mut issues: Vec<String> = Vec::new();
        let mut advice = Vec::new();
        let mut reverse = None;
        let mut setting = None;
        let mut trust = (None, None);
        if port.is_none() {
            issues.push("本机抓包代理尚未启动".into());
            advice.push("先启动抓包，再在设备上发起测试请求");
        }
        let device=a["deviceId"].as_str().or(bound.as_deref()).filter(|s|!s.is_empty() && !s.starts_with("sim-"));
        let kernel=self.kernel.upgrade();
        let emu=kernel.as_ref().and_then(|k|k.plugin::<megumin_emulator::Emulator>("plugin.emulator"));
        let instance=a["instanceId"].as_str();
        let mut owned=None;
        let mut connection="unselected";
        let mut hash=None;
        if let Some(id)=device {
            ensure!(megumin_dynamic::screen::local_device(id),"设备序列号无效");
            if let Some(e)=emu.as_ref() {
                if let Some(generation)=instance {
                    e.verify_instance(c,id,generation).await?;
                }
                owned=e.owned_endpoint(Some(id)).await;
            } else {
                ensure!(instance.is_none(),"无法核验专属实例");
            }
            let preset=if let Some(e)=emu.as_ref(){e.is_preset(id).await}else{false};
            if preset && instance.is_none() {
                connection="unverified";
                issues.push("未核验专属实例，已跳过设备检查".into());
                advice.push("从专属沙箱面板重新选择当前实例".into());
            } else {
                connection=match self.adb.online(id).await {
                    Ok(true)=>"online",Ok(false)=>"offline",Err(_)=>"unreachable"
                };
                if connection!="online"{
                    issues.push(if connection=="offline"{"所选设备已断开"}else{"本地 ADB 服务不可达"}.into());
                    advice.push("重新检查连接，当前仍可阅读已记录的请求".into());
                } else if !preset && port.is_some(){
                    match self.adb.proxy_state(id,port).await {
                        Ok((actual,rev))=>{
                            reverse=rev;
                            let expected=format!("127.0.0.1:{}",port.unwrap_or_default());
                            let same=actual.trim()==expected;
                            setting=Some(match actual.trim(){
                                ""|"null"|":0"=>"未设置".to_string(),_ if same=>expected,_=>"其他地址（已隐藏）".to_string()
                            });
                            if !same || rev==Some(false) {
                                issues.push("设备网络设置与监听端口不一致".into());
                                advice.push("此处只显示状态，不修改设备设置".into());
                            }
                            // Diagnostics may inspect an existing identity but must never create one.
                            if let Ok(bytes)=std::fs::read(self.dir.join("traffic-ca.json"))
                                && let Ok(ca)=serde_json::from_slice::<Authority>(&bytes)
                                && let Ok(h)=ca.subject_hash_old(){
                                trust=megumin_emulator::certificate_trust(c,id,&ca.pem,&h).await;
                                hash=Some(h);
                            }
                        }
                        Err(_)=>{issues.push("设备状态读取失败".into());advice.push("检查当前连接".into());}
                    }
                }
                if let (Some(e),Some(generation))=(emu.as_ref(),instance){
                    e.verify_instance(c,id,generation).await?;
                }
            }
        } else {
            ensure!(instance.is_none(),"缺少对应的专属实例");
            issues.push("未选择在线 ADB 设备".into());
            advice.push("本机记录可独立查看，无需连接设备".into());
        }
        let tunnel_active=owned.as_ref().and_then(|(_,v)|v.as_ref())
            .is_some_and(|v|tunnel.is_some_and(|p|v==&format!("http://127.0.0.1:{p}")));
        let summary=match (port,recorded){
            (None,0)=>"本机未监听，当前工作区没有请求记录。离线应用可能不发送请求。".to_string(),
            (None,n)=>format!("本机已停止监听，仍可阅读当前工作区的 {n} 条记录。"),
            (Some(_),0)=>"本机正在监听，当前工作区尚无记录。应用运行不代表请求到达。".to_string(),
            (Some(_),n)=>format!("本机正在监听，当前工作区有 {n} 条记录。请按时间核对来源。"),
        };
        let native: Vec<_> = c
            .active
            .as_ref()
            .map(|w| {
                w.snapshot
                    .read()
                    .files
                    .iter()
                    .map(|f| f.path.as_str())
                    .filter(|p| p.ends_with("/libapp_lib.so") || p.ends_with("/libflutter.so"))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        if !native.is_empty() {
            issues.push("APK 含已知原生运行库，部分请求可能忽略 Android 系统代理".into());
            advice.push("可用 Megumin-Lab 启动参数 -http-proxy 观察 TCP 连接。HTTPS 内容可见性取决于应用与代理配置");
        }
        Ok(
            json!({"summary":summary,"connection":connection,"recorded":recorded,"proxyActive":port.is_some(),"proxyPort":port,"adbReverseActive":reverse,"deviceHttpProxy":setting,
            "deviceId":device,"caHash":hash,"caSystemTrusted":trust.0,"caUserTrusted":trust.1,
            "emulatorHttpProxyActive":tunnel_active,"tunnelMitm":tunnel_mitm,"emulatorHttpProxyHint":tunnel.map(|p|format!("-http-proxy http://127.0.0.1:{p}")),"nativeLibraries":native,
            "issues":issues,"recommendations":advice}),
        )
    }
    async fn configure_device(&self, device: &str, port: u16) -> Result<ProxyBinding> {
        let binding = self.adb.plan_proxy(device, port).await?;
        let mut journal = tempfile::NamedTempFile::new_in(&self.dir)?;
        serde_json::to_writer(journal.as_file_mut(), &binding)?;
        journal.as_file().sync_all()?;
        journal.persist(self.dir.join("proxy-restore.json"))?;
        self.adb.apply_proxy(&binding).await?;
        Ok(binding)
    }
    fn profile_lock(&self) -> Result<std::fs::File> {
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.dir.join("traffic.lock"))?;
        lock.try_lock()
            .context("another capture owns this profile")?;
        Ok(lock)
    }
    async fn recover(&self) -> Result<Option<String>> {
        let path = self.dir.join("proxy-restore.json");
        match std::fs::read(&path) {
            Ok(bytes) => {
                let binding: ProxyBinding = serde_json::from_slice(&bytes)?;
                if let Err(err) = self.adb.restore_proxy(&binding).await {
                    let offline = self.adb.online(&binding.device).await;
                    if matches!(offline, Ok(false))
                        || offline.is_err()
                            && err.chain().any(|e| {
                                e.downcast_ref::<std::io::Error>().is_some_and(|e| {
                                    e.kind() == std::io::ErrorKind::ConnectionRefused
                                })
                            })
                    {
                        std::fs::remove_file(path)?;
                        return Ok(Some(format!(
                            "设备 {} 已离线，未能恢复代理。重新连接后请核对原值 {}，并检查 reverse 端口 {}。",
                            binding.device, binding.previous, binding.port
                        )));
                    }
                    return Err(err);
                }
                std::fs::remove_file(path)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        Ok(None)
    }
    pub async fn stop_for_session(&self, session:&str)->Result<Value> {
        ensure!(!session.is_empty(), "缺少会话编号");
        self.stop_matching(Some(session),None,None).await
    }
    pub async fn stop(&self) -> Result<Value> {
        self.stop_matching(None, None, None).await
    }
    async fn stop_matching(
        &self,
        expected_session: Option<&str>,
        capture_id: Option<&str>,
        owner: Option<&Arc<RwLock<String>>>,
    ) -> Result<Value> {
        let mut state = self.run.lock().await;
        let Some(run) = state.as_mut() else {
            if owner.is_none()
                && capture_id.is_none()
                && expected_session.is_none()
                && self.dir.join("proxy-restore.json").exists()
            {
                let _lock = self.profile_lock()?;
                return Ok(json!({"active":false,"restoreWarning":self.recover().await?}));
            }
            return Ok(json!({"active":false,"stopped":false,"reason":"idle"}));
        };
        if capture_id.is_some_and(|id| id != run.id)
            || owner.is_some_and(|capture| !Arc::ptr_eq(capture, &run.session))
            || expected_session.is_some_and(|expected| *run.session.read() != expected)
        {
            return Ok(json!({"active":true,"stopped":false}));
        }
        if expected_session.is_some() && run.preserve_on_detach {
            run.session.write().clear();
            run.preserve_on_detach = false;
            return Ok(json!({"active":true,"stopped":false,"released":true}));
        }
        let mut run = state.take().unwrap();
        run.cancel.cancel();
        if !run.task.is_finished()
            && tokio::time::timeout(std::time::Duration::from_secs(2), &mut run.task)
                .await
                .is_err()
        {
            run.task.abort();
            let _ = (&mut run.task).await;
        }
        let warning = if run.binding.is_some() || self.dir.join("proxy-restore.json").is_file() {
            self.recover()
                .await
                .unwrap_or_else(|e| Some(format!("设备代理恢复失败：{e:#}")))
        } else {
            None
        };
        Ok(json!({"active":false,"stopped":true,"restoreWarning":warning}))
    }
    fn get(&self, id: &str, ws: &str, all: bool) -> Result<Value> {
        let mut result = self
            .flows
            .read()
            .iter()
            .find(|v| v.meta["id"] == id && (all || v.meta["workspaceId"] == ws))
            .map(Captured::detail)
            .context("unknown flow")?;
        let links = self
            .link
            .lookup(Some(id), result["workspaceId"].as_str().unwrap_or(ws));
        result["correlationIds"] = json!(
            links
                .iter()
                .map(|l| &l["correlationId"])
                .collect::<Vec<_>>()
        );
        result["correlations"] = json!(links);
        Ok(result)
    }
}
#[async_trait]
impl MeguminPlugin for Traffic {
    fn on_disable(&self) {
        let proxy = self.clone();
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                let _ = proxy.stop().await;
            });
        }
    }
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "网络流量",
            "Embedded HTTP, HTTPS and WebSocket test proxy",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        let n = json!({"type":"integer"});
        let id = json!({"id":s,"allWorkspaces":{"type":"boolean"}});
        [("start_proxy","Start loopback capture","DynamicInstrument",json!({"port":n,"sessionId":s,"deviceId":s,"autoConfigureAdbProxy":{"type":"boolean"},"tunnelMitm":{"type":"boolean","default":true},"upstreamCaPem":s,"upstreamProxy":s,"reuse":{"type":"boolean"},"testHosts":{"type":"array","items":{"type":"string"}}}),vec![]),
    ("stop_proxy","Stop capture and restore the device","DynamicInstrument",json!({"sessionId":s,"captureId":s}),vec![]),("status","Read proxy status","DynamicObserve",json!({}),vec![]),
    ("diagnose","只读检查本机监听、设备连接及当前工作区记录","DynamicObserve",json!({"deviceId":s,"instanceId":s}),vec![]),
    ("list_flows","Captured requests and WebSocket frames","DynamicObserve",json!({"host":s,"method":s,"status":n,"mime":s,"limit":n,"allWorkspaces":{"type":"boolean"}}),vec![]),
    ("get_flow","Read headers and bounded body previews","DynamicObserve",id.clone(),vec!["id"]),("export_ca","Export public test CA","DynamicObserve",json!({}),vec![]),
    ("install_ca_device","将公开 CA 复制到设备并打开证书设置","DynamicInstrument",json!({"deviceId":s}),vec!["deviceId"]),
    ("export_har","Export captured request metadata and body previews","DynamicObserve",json!({"allWorkspaces":{"type":"boolean"}}),vec![]),
    ("export_curl","Export a quoted request command","DynamicObserve",id.clone(),vec!["id"]),("replay_flow","Repeat a captured read-only test request","DynamicInstrument",json!({"id":s}),vec!["id"])]
    .into_iter().map(|(i,d,p,arg,r)|tool(ID,&format!("traffic.{i}"),d,"dynamic",p,arg,&r)).collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let ws = workspace_id(c);
        let all = a["allWorkspaces"] == true;
        match id {
            "traffic.start_proxy" => self.start(&a, c).await,
            "traffic.stop_proxy" => self.stop_matching(a["sessionId"].as_str(),a["captureId"].as_str(),None).await,
            "traffic.diagnose" => self.diagnose(&a, c).await,
            "traffic.status" => Ok(self.run.lock().await.as_ref().map_or(
                json!({"active":false,"tunnelMitm":false}),
                |r| json!({"active":!r.task.is_finished(),"port":r.port,"tunnelPort":r.tunnel_port,"tunnelMitm":r.tunnel_mitm,"deviceId":r.binding.as_ref().map(|b|&b.device)}),
            )),
            "traffic.install_ca_device" => {
                let ca = Authority::load(&self.dir)?;
                let hash = ca.subject_hash_old()?;
                megumin_emulator::stage_user_ca(c, string_arg(&a, "deviceId")?, &ca.pem, &hash)
                    .await
            }
            "traffic.export_ca" => Ok(json!({"pem":Authority::load(&self.dir)?.pem})),
            "traffic.list_flows" => Ok(json!(
                self.flows
                    .read()
                    .iter()
                    .filter(|f| (all || f.meta["workspaceId"] == ws)
                        && ["host", "method", "status", "mime"]
                            .iter()
                            .all(|k| a.get(k).is_none_or(|v| v == &f.meta[k])))
                    .take(limit(&a, 512))
                    .map(|f| &f.meta)
                    .collect::<Vec<_>>()
            )),
            "traffic.get_flow" => self.get(string_arg(&a, "id")?, &ws, all),
            "traffic.export_har" => {
                let rows=self.flows.read().iter().filter(|r|(all || r.meta["workspaceId"]==ws)&&r.meta["protocol"]!="websocket").map(|f|{let v=f.detail();json!({"startedDateTime":v["timestamp"],"time":v["durationMs"],"request":{"method":v["method"],"url":v["url"],"httpVersion":"HTTP/1.1","headers":v["requestHeaders"],"queryString":[],"cookies":[],"headersSize":-1,"bodySize":v["requestBody"]["bytes"]},"response":{"status":v["status"],"statusText":"","httpVersion":"HTTP/1.1","headers":v["responseHeaders"],"cookies":[],"redirectURL":"","headersSize":-1,"bodySize":v["responseBody"]["bytes"],"content":{"size":v["responseBody"]["bytes"],"mimeType":v["mime"],"text":v["responseBody"]["base64"],"encoding":"base64"}},"cache":{},"timings":{"send":0,"wait":v["waitMs"],"receive":v["durationMs"].as_f64().unwrap_or(0.0)-v["waitMs"].as_f64().unwrap_or(0.0)}})}).collect::<Vec<_>>();
                Ok(
                    json!({"log":{"version":"1.2","creator":{"name":"MEGUMIN","version":env!("CARGO_PKG_VERSION")},"entries":rows}}),
                )
            }
            "traffic.export_curl" => {
                let v = self.get(string_arg(&a, "id")?, &ws, all)?;
                let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
                Ok(
                    json!({"command":format!("curl -X {} -- {}",quote(v["method"].as_str().unwrap_or("GET")),quote(v["url"].as_str().unwrap_or("")))}),
                )
            }
            "traffic.replay_flow" => {
                let v = self.get(string_arg(&a, "id")?, &ws, false)?;
                let method = v["method"].as_str().unwrap_or("");
                ensure!(
                    matches!(method, "GET" | "HEAD"),
                    "only read-only requests support replay"
                );
                let port = self
                    .run
                    .lock()
                    .await
                    .as_ref()
                    .context("start proxy first")?
                    .port;
                let ca = Authority::load(&self.dir)?;
                let client = reqwest::Client::builder()
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .timeout(std::time::Duration::from_secs(10))
                    .add_root_certificate(reqwest::Certificate::from_pem(ca.pem.as_bytes())?)
                    .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))?)
                    .build()?;
                let r = client
                    .request(method.parse()?, string_arg(&v, "url")?)
                    .send()
                    .await?;
                Ok(json!({"status":r.status().as_u16()}))
            }
            _ => bail!("unknown traffic operation"),
        }
    }
}

#[cfg(test)]
mod ownership_tests {
    use super::*;

    // No network or Android resources. A pending task represents the listener.
    #[tokio::test]
    async fn cleanup_respects_prior_and_replaced_owners() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let traffic = Traffic::new(temp.path().to_owned(), Default::default());
        let cancel = CancellationToken::new();
        *traffic.run.lock().await = Some(Running {
            _lock: tempfile::tempfile()?, id: "first".into(), port: 0, tunnel_port: 0,
            tunnel_mitm: false, binding: None, cancel: cancel.clone(),
            task: tokio::spawn(cancel.clone().cancelled_owned()),
            session: Default::default(), preserve_on_detach: false,
        });
        assert!(traffic.bind_session("a", "stale", true).await.is_err());
        traffic.bind_session("a", "first", true).await?;
        assert!(traffic.bind_session("b", "first", true).await.is_err());
        assert_eq!(traffic.stop_for_session("b").await?["stopped"], false);
        assert_eq!(traffic.stop_for_session("a").await?["released"], true);
        assert_eq!(traffic.rollback_capture("stale").await?["stopped"], false);
        assert!(!cancel.is_cancelled());
        traffic.bind_session("c", "first", false).await?;
        assert_eq!(traffic.stop_for_session("c").await?["stopped"], true);
        assert!(cancel.is_cancelled());
        assert_eq!(traffic.stop_for_session("c").await?["reason"], "idle");
        Ok(())
    }
}
