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
            let session=string_arg(&a,"sessionId")?;
            ensure!(!session.trim().is_empty(),"缺少有效会话");
            let detached=invoke("dynamic.detach",json!({"sessionId":session})).await;
            let traffic=self.traffic.stop_for_session(session).await?;
            if detached.is_err() && traffic["stopped"]!=true {
                bail!("未找到可断开的会话，其他监听保持原状");
            }
            return Ok(cleanup_result(detached.is_ok(),&traffic));
        }
        let opts = json!({"testHosts":a["testHosts"].as_array().cloned().unwrap_or_default(),"deviceId":a["deviceId"],"autoConfigureAdbProxy":a["autoConfigureAdbProxy"].as_bool().unwrap_or(false),"port":a["port"].as_u64().unwrap_or(c.settings.runtime.proxy_port as u64)});
        let proxy = invoke("traffic.start_proxy", opts).await?;
        let capture=string_arg(&proxy,"captureId")?;
        let started=proxy["started"]==true;
        let result = invoke(
            "dynamic.attach",
            json!({"deviceId":a["deviceId"],"packageName":a["packageName"]}),
        )
        .await;
        let session = match result {
            Ok(s) => s,
            Err(e) => {
                if started { self.traffic.rollback_capture(capture).await?; }
                return Err(e);
            }
        };
        let sid = string_arg(&session, "sessionId")?;
        let result = async {
            self.traffic.bind_session(sid,capture,!started).await?;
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
            if started { self.traffic.rollback_capture(capture).await?; }
            else { self.traffic.stop_for_session(sid).await?; }
            return Err(e);
        }
        Ok(json!({"session":session,"proxy":proxy}))
    }
}

fn cleanup_result(detached: bool, traffic:&Value)->Value {
    let unrelated=traffic["active"]==true;
    let stopped=traffic["stopped"]==true;
    let warning=traffic["restoreWarning"].is_string();
    let capture=if traffic["released"]==true {"preserved"}else if unrelated {"unrelated"}else if stopped {"stopped"}else{"idle"};
    let message=if warning {"监听已停止，设备状态恢复未确认"}
        else if !detached {"关联监听已停止，应用会话断开未确认"}
        else if traffic["released"]==true {"会话已断开，保留原有监听"}
        else if unrelated {"会话已断开，其他监听未受影响"}
        else if stopped {"会话和关联监听均已停止"}
        else {"会话已断开，没有关联监听"};
    json!({"stopped":detached&&!warning,"detached":detached,"capture":capture,
        "restorePending":warning,"partial":warning||!detached,"message":message})
}
#[cfg(test)]
mod cleanup_tests{
    use super::*;
    #[test]
    fn partial_is_not_complete(){
        assert_eq!(cleanup_result(false,&json!({"stopped":true}))["partial"],true);
        assert_eq!(cleanup_result(true,&json!({"stopped":true,"restoreWarning":"test"}))["stopped"],false);
        assert_eq!(cleanup_result(true,&json!({"active":true}))["capture"],"unrelated");
    }
}
