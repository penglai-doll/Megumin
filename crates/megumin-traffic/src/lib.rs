//! Embedded loopback proxy for developer-configured Android test clients.
mod authority;
mod capture;
#[cfg(test)]
mod integration;
mod proxy;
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
    port: u16,
    cancel: CancellationToken,
    task: tokio::task::JoinHandle<()>,
    binding: Option<ProxyBinding>,
    session: Arc<RwLock<String>>,
}
#[derive(Clone)]
pub struct Traffic {
    dir: PathBuf,
    flows: Arc<RwLock<VecDeque<Captured>>>,
    run: Arc<Mutex<Option<Running>>>,
    link: SynergyCoordinator,
}
impl Traffic {
    pub fn new(dir: PathBuf, link: SynergyCoordinator) -> Self {
        Self {
            dir,
            flows: Default::default(),
            run: Default::default(),
            link,
        }
    }
    pub async fn bind_session(&self, id: &str) -> Result<()> {
        let state = self.run.lock().await;
        let run = state.as_ref().context("capture stopped")?;
        *run.session.write() = id.into();
        Ok(())
    }
    async fn start(&self, a: &Value, c: &ToolContext) -> Result<Value> {
        let mut guard = self.run.lock().await;
        ensure!(guard.is_none(), "proxy already running");
        let port = u16::try_from(
            a["port"]
                .as_u64()
                .unwrap_or(c.settings.runtime.proxy_port as u64),
        )?;
        let listener = TcpListener::bind(("127.0.0.1", port)).await?;
        let port = listener.local_addr()?.port();
        let ca = Authority::load(&self.dir)?;
        let lock = self.profile_lock()?;
        self.recover().await?;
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
        let proxy = proxy::prepare(
            listener,
            ca,
            config,
            &a["testHosts"],
            Capture::new(self, c, session.clone(), cancel.clone()),
            cancel.clone(),
        )?;
        let binding = if a["autoConfigureAdbProxy"] == true {
            let adb = AdbClient::default();
            let b = adb.plan_proxy(string_arg(a, "deviceId")?, port).await?;
            let mut journal = tempfile::NamedTempFile::new_in(&self.dir)?;
            serde_json::to_writer(journal.as_file_mut(), &b)?;
            journal.as_file().sync_all()?;
            journal.persist(self.dir.join("proxy-restore.json"))?;
            adb.apply_proxy(&b).await?;
            Some(b)
        } else {
            None
        };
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
                    _ = closed.cancelled() => { let _ = traffic.stop_matching(None,Some(&owner)).await; }
                }
            });
        }
        *guard = Some(Running {
            _lock: lock,
            port,
            cancel,
            task,
            binding,
            session,
        });
        Ok(json!({"port":port,"address":"127.0.0.1","active":true}))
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
    async fn recover(&self) -> Result<()> {
        let path = self.dir.join("proxy-restore.json");
        match std::fs::read(&path) {
            Ok(bytes) => {
                let binding = serde_json::from_slice(&bytes)?;
                AdbClient::default().restore_proxy(&binding).await?;
                std::fs::remove_file(path)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        Ok(())
    }
    pub async fn stop(&self) -> Result<Value> {
        self.stop_owned(None).await
    }
    async fn stop_owned(&self, expected_session: Option<&str>) -> Result<Value> {
        self.stop_matching(expected_session, None).await
    }
    async fn stop_matching(
        &self,
        expected_session: Option<&str>,
        owner: Option<&Arc<RwLock<String>>>,
    ) -> Result<Value> {
        let mut state = self.run.lock().await;
        let Some(run) = state.as_mut() else {
            if owner.is_none()
                && expected_session.is_none()
                && self.dir.join("proxy-restore.json").exists()
            {
                let _lock = self.profile_lock()?;
                self.recover().await?;
            }
            return Ok(json!({"active":false}));
        };
        if owner.is_some_and(|capture| !Arc::ptr_eq(capture, &run.session))
            || expected_session.is_some_and(|expected| *run.session.read() != expected)
        {
            return Ok(json!({"active":true,"stopped":false}));
        }
        run.cancel.cancel();
        if !run.task.is_finished()
            && tokio::time::timeout(std::time::Duration::from_secs(2), &mut run.task)
                .await
                .is_err()
        {
            run.task.abort();
            let _ = (&mut run.task).await;
        }
        if run.binding.is_some() {
            self.recover()
                .await
                .context("抓包已停止，设备代理尚未恢复，请重新连接后再点停止")?;
        }
        state.take();
        Ok(json!({"active":false}))
    }
    fn get(&self, id: &str, ws: &str) -> Result<Value> {
        let mut result = self
            .flows
            .read()
            .iter()
            .find(|v| v.meta["id"] == id && v.meta["workspaceId"] == ws)
            .map(Captured::detail)
            .context("unknown flow")?;
        let links = self.link.lookup(Some(id), ws);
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
        let id = json!({"id":s});
        [("start_proxy","Start loopback capture","DynamicInstrument",json!({"port":n,"sessionId":s,"deviceId":s,"autoConfigureAdbProxy":{"type":"boolean"},"upstreamCaPem":s,"testHosts":{"type":"array","items":{"type":"string"}}}),vec![]),
    ("stop_proxy","Stop capture and restore the device","DynamicInstrument",json!({"sessionId":s}),vec![]),("status","Read proxy status","DynamicObserve",json!({}),vec![]),
    ("list_flows","Captured requests and WebSocket frames","DynamicObserve",json!({"host":s,"method":s,"status":n,"mime":s,"limit":n}),vec![]),
    ("get_flow","Read headers and bounded body previews","DynamicObserve",id.clone(),vec!["id"]),("export_ca","Export public test CA","DynamicObserve",json!({}),vec![]),
    ("install_ca_device","将公开 CA 复制到设备并打开证书设置","DynamicInstrument",json!({"deviceId":s}),vec!["deviceId"]),
    ("export_har","Export captured request metadata and body previews","DynamicObserve",json!({}),vec![]),
    ("export_curl","Export a quoted request command","DynamicObserve",id.clone(),vec!["id"]),("replay_flow","Repeat a captured read-only test request","DynamicInstrument",id,vec!["id"])]
    .into_iter().map(|(i,d,p,arg,r)|tool(ID,&format!("traffic.{i}"),d,"dynamic",p,arg,&r)).collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let ws = workspace_id(c);
        match id {
            "traffic.start_proxy" => self.start(&a, c).await,
            "traffic.stop_proxy" => self.stop_owned(a["sessionId"].as_str()).await,
            "traffic.status" => Ok(self.run.lock().await.as_ref().map_or(
                json!({"active":false}),
                |r| json!({"active":!r.task.is_finished(),"port":r.port}),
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
                    .filter(|f| f.meta["workspaceId"] == ws
                        && ["host", "method", "status", "mime"]
                            .iter()
                            .all(|k| a.get(k).is_none_or(|v| v == &f.meta[k])))
                    .take(limit(&a, 512))
                    .map(|f| &f.meta)
                    .collect::<Vec<_>>()
            )),
            "traffic.get_flow" => self.get(string_arg(&a, "id")?, &ws),
            "traffic.export_har" => {
                let rows=self.flows.read().iter().filter(|r|r.meta["workspaceId"]==ws&&r.meta["protocol"]!="websocket").map(|f|{let v=f.detail();json!({"startedDateTime":v["timestamp"],"time":v["durationMs"],"request":{"method":v["method"],"url":v["url"],"httpVersion":"HTTP/1.1","headers":v["requestHeaders"],"queryString":[],"cookies":[],"headersSize":-1,"bodySize":v["requestBody"]["bytes"]},"response":{"status":v["status"],"statusText":"","httpVersion":"HTTP/1.1","headers":v["responseHeaders"],"cookies":[],"redirectURL":"","headersSize":-1,"bodySize":v["responseBody"]["bytes"],"content":{"size":v["responseBody"]["bytes"],"mimeType":v["mime"],"text":v["responseBody"]["base64"],"encoding":"base64"}},"cache":{},"timings":{"send":0,"wait":v["waitMs"],"receive":v["durationMs"].as_f64().unwrap_or(0.0)-v["waitMs"].as_f64().unwrap_or(0.0)}})}).collect::<Vec<_>>();
                Ok(
                    json!({"log":{"version":"1.2","creator":{"name":"MEGUMIN","version":env!("CARGO_PKG_VERSION")},"entries":rows}}),
                )
            }
            "traffic.export_curl" => {
                let v = self.get(string_arg(&a, "id")?, &ws)?;
                let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
                Ok(
                    json!({"command":format!("curl -X {} -- {}",quote(v["method"].as_str().unwrap_or("GET")),quote(v["url"].as_str().unwrap_or("")))}),
                )
            }
            "traffic.replay_flow" => {
                let v = self.get(string_arg(&a, "id")?, &ws)?;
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
