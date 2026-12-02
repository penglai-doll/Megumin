use megumin_plugin_api::*;
use std::{collections::VecDeque, sync::Arc};
#[derive(Default)]
struct History {
    events: VecDeque<Value>,
    flows: VecDeque<Value>,
}
#[derive(Default, Clone)]
pub struct SynergyCoordinator(Arc<RwLock<History>>);
fn millis(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?)
        .ok()
        .map(|v| v.timestamp_millis())
}
fn correspond(f: &Value, e: &Value) -> bool {
    let p = &e["payload"];
    f["sessionId"]
        .as_str()
        .is_some_and(|s| !s.is_empty() && p["sessionId"] == s)
        && f["workspaceId"].is_string()
        && f["workspaceId"] == p["workspaceId"]
        && f["host"].is_string()
        && f["host"] == p["host"]
        && f["path"].is_string()
        && f["path"] == p["path"]
        && f["protocol"] != "websocket"
        && (p["threadId"].is_null() || f["threadId"].is_null() || p["threadId"] == f["threadId"])
        && millis(e)
            .zip(millis(f))
            .is_some_and(|(a, b)| a.abs_diff(b) <= 300)
}
fn pairs(h: &History, id: Option<&str>, ws: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    for f in h
        .flows
        .iter()
        .filter(|f| ws.is_none_or(|ws| f["workspaceId"] == ws))
    {
        let mut events = h.events.iter().filter(|e| correspond(f, e));
        let Some(e) = events.next() else { continue };
        if events.next().is_some()
            || id.is_some_and(|id| f["id"] != id && e["id"] != id)
            || h.flows
                .iter()
                .any(|other| other["id"] != f["id"] && correspond(other, e))
        {
            continue;
        }
        out.push(json!({"correlationId":format!("{}:{}",f["id"].as_str().unwrap_or(""),e["id"].as_str().unwrap_or("")),"flowId":f["id"],"eventId":e["id"],"className":e["className"],"line":e["payload"]["line"],"reportedLine":e["payload"]["reportedLine"],"locationKind":e["payload"]["locationKind"],"methodName":e["methodName"]}));
    }
    out
}
impl SynergyCoordinator {
    pub fn record_flow(&self, flow: Value, events: &Events) {
        let mut h = self.0.write();
        let id = flow["id"].as_str().unwrap_or("").to_owned();
        h.flows.push_front(flow);
        h.flows.truncate(512);
        let links = pairs(&h, Some(&id), None);
        drop(h);
        for link in links {
            emit(events, "synergy.correlated", link)
        }
    }
    pub fn lookup(&self, id: Option<&str>, workspace: &str) -> Vec<Value> {
        pairs(&self.0.read(), id, Some(workspace))
    }
    pub fn record_event(&self, event: Value, events: &Events) {
        if event["payload"]["host"].is_null() {
            return;
        }
        let mut h = self.0.write();
        let id = event["id"].as_str().unwrap_or("").to_owned();
        h.events.push_front(event);
        h.events.truncate(512);
        let links = pairs(&h, Some(&id), None);
        drop(h);
        for link in links {
            emit(events, "synergy.correlated", link)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unique_within_session_window_in_either_order() {
        let f = json!({"id":"f","timestamp":"2026-01-01T12:00:00Z","sessionId":"S","workspaceId":"W","host":"localhost","path":"/audit"});
        let e = json!({"id":"e","timestamp":"2026-01-01T12:00:00.250Z","className":"dev.A","payload":{"sessionId":"S","workspaceId":"W","host":"localhost","path":"/audit","line":7}});
        for reverse in [false, true] {
            let mut h = History::default();
            if reverse {
                h.events.push_front(e.clone());
                h.flows.push_front(f.clone())
            } else {
                h.flows.push_front(f.clone());
                h.events.push_front(e.clone())
            }
            assert_eq!(pairs(&h, Some("e"), Some("W"))[0]["line"], 7);
            assert!(pairs(&h, None, Some("other")).is_empty());
            let mut other = f.clone();
            other["id"] = json!("f2");
            h.flows.push_back(other);
            assert!(pairs(&h, None, None).is_empty());
        }
        let mut late = e.clone();
        late["timestamp"] = json!("2026-01-01T12:00:00.301Z");
        assert!(!correspond(&f, &late));
        let mut wrong = e.clone();
        wrong["payload"]["sessionId"] = json!("other");
        assert!(!correspond(&f, &wrong));
    }
}
