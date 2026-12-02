use super::*;
use megumin_core::synergy::SynergyCoordinator;
use megumin_traffic::Traffic;
use std::sync::Weak;
pub struct SynergyPlugin {
    pub kernel: Weak<MeguminKernel>,
    pub traffic: Arc<Traffic>,
    pub link: SynergyCoordinator,
}
#[async_trait]
impl MeguminPlugin for SynergyPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(
            "plugin.synergy",
            "分析联动",
            "Session-scoped correlation of network events and observed HTTP flows",
        )
    }
    fn hook_points(&self) -> Vec<HookPoint> {
        vec![HookPoint::OnDynamicEvent]
    }
    fn on_hook(&self, _: HookPoint, v: &mut Value, c: &ToolContext) -> Result<()> {
        if v["payload"]["host"].is_string() && v["payload"]["source"] == "adb_logcat" {
            let app_line = v["payload"]["line"].take();
            let location = (|| {
                let w = c.active.as_ref()?;
                let dex = w.get::<megumin_dex::DexIndex>().ok()?;
                let archive = w.get::<megumin_apk::Archive>().ok()?;
                dex.runtime_location(
                    &archive,
                    v["className"].as_str()?,
                    v["methodName"].as_str()?,
                    v["payload"]["signature"].as_str(),
                    v["payload"]["dexPc"]
                        .as_u64()
                        .and_then(|pc| u32::try_from(pc).ok()),
                )
            })();
            if !app_line.is_null() {
                v["payload"]["reportedLine"] = app_line;
            }
            if let Some((line, kind)) = location {
                v["payload"]["line"] = json!(line);
                v["payload"]["locationKind"] = json!(kind);
            }
        }
        self.link.record_event(v.clone(), &c.events);
        Ok(())
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        [
  ("synergy.correlate_flow","Read event and source links","DynamicObserve",json!({"id":s}),vec![]),
  ("synergy.attach_with_traffic","Start a debug observation and its capture","DynamicInstrument",json!({"deviceId":s,"packageName":s,"testHosts":{"type":"array","items":{"type":"string"}},"port":{"type":"integer"},"autoConfigureAdbProxy":{"type":"boolean"}}),vec!["deviceId","packageName"]),
  ("synergy.stop","Detach and restore device networking","DynamicInstrument",json!({"sessionId":s}),vec!["sessionId"])]
  .into_iter().map(|(id,d,p,args,r)|tool("plugin.synergy",id,d,"dynamic",p,args,&r)).collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let k = self.kernel.upgrade().context("kernel stopped")?;
        if id == "synergy.correlate_flow" {
            let ws = c
                .active
                .as_ref()
                .map(|w| w.snapshot.read().id.clone())
                .unwrap_or_default();
            return Ok(json!(self.link.lookup(a["id"].as_str(), &ws)));
        }
        let invoke = |id: &'static str, args: Value| {
            let k = &k;
            async move {
                let rec = k.invoke_with(c, ToolCallSource::Ui, id, args).await;
                ensure!(rec.ok, "{}", rec.summary);
                Ok::<_, anyhow::Error>(rec.data.unwrap_or_default())
            }
        };
        if id == "synergy.stop" {
            let detached = invoke("dynamic.detach", json!({"sessionId":a["sessionId"]})).await;
            self.traffic.stop().await?;
            detached?;
            return Ok(json!({"stopped":true}));
        }
        let opts = json!({"testHosts":a["testHosts"].as_array().cloned().unwrap_or_default(),"deviceId":a["deviceId"],"autoConfigureAdbProxy":a["autoConfigureAdbProxy"].as_bool().unwrap_or(false),"port":a["port"].as_u64().unwrap_or(c.settings.runtime.proxy_port as u64)});
        let proxy = invoke("traffic.start_proxy", opts).await?;
        let result = invoke(
            "dynamic.attach",
            json!({"deviceId":a["deviceId"],"packageName":a["packageName"]}),
        )
        .await;
        let session = match result {
            Ok(s) => s,
            Err(e) => {
                self.traffic.stop().await?;
                return Err(e);
            }
        };
        let sid = string_arg(&session, "sessionId")?;
        let result = async {
            self.traffic.bind_session(sid).await?;
            invoke(
                "dynamic.deploy_probe",
                json!({"sessionId":sid,"probeId":"probe.network"}),
            )
            .await?;
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(e) = result {
            let _ = invoke("dynamic.detach", json!({"sessionId":sid})).await;
            self.traffic.stop().await?;
            return Err(e);
        }
        Ok(json!({"session":session,"proxy":proxy}))
    }
}
