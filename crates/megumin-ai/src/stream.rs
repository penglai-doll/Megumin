use futures_util::StreamExt;
use megumin_plugin_api::*;
use std::collections::BTreeMap;
pub(super) async fn message(response: reqwest::Response, events: &Events) -> Result<Value> {
    let sse = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .starts_with("text/event-stream");
    let mut stream = response.bytes_stream();
    let mut buf = Vec::new();
    let mut total = 0usize;
    let mut content = String::new();
    let mut calls: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut finished = false;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        total += chunk.len();
        ensure!(total <= 8 * 1024 * 1024, "provider response exceeds limit");
        buf.extend_from_slice(&chunk);
        if !sse {
            continue;
        }
        let mut used = 0;
        while let Some(pos) = buf[used..].iter().position(|&b| b == b'\n') {
            let line = std::str::from_utf8(&buf[used..used + pos])?.trim();
            used += pos + 1;
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data == "[DONE]" {
                finished = true;
                break;
            }
            let v: Value = serde_json::from_str(data)?;
            ensure!(v.get("error").is_none(), "upstream stream error");
            let delta = &v["choices"][0]["delta"];
            if let Some(text) = delta["content"].as_str() {
                content.push_str(text);
                emit(events, "ai.delta", json!({"text":text}));
            }
            if let Some(a) = delta["tool_calls"].as_array() {
                for call in a {
                    let index = call["index"]
                        .as_u64()
                        .context("missing streaming tool index")?
                        as usize;
                    let entry = calls.entry(index).or_default();
                    entry.0.push_str(call["id"].as_str().unwrap_or(""));
                    entry
                        .1
                        .push_str(call["function"]["name"].as_str().unwrap_or(""));
                    entry
                        .2
                        .push_str(call["function"]["arguments"].as_str().unwrap_or(""));
                }
            }
            if v["choices"][0]["finish_reason"].is_string() {
                finished = true;
            }
        }
        buf.drain(..used);
        if finished {
            break;
        }
    }
    if !sse {
        let v: Value = serde_json::from_slice(&buf)?;
        let msg = v["choices"][0]["message"].clone();
        ensure!(msg.is_object(), "missing assistant message");
        if let Some(text) = msg["content"].as_str() {
            emit(events, "ai.delta", json!({"text":text}));
        }
        return Ok(msg);
    }
    ensure!(finished, "incomplete provider event stream");
    let mut result = json!({"role":"assistant","content":content});
    if !calls.is_empty() {
        result["tool_calls"]=json!(calls.into_values().map(|(id,name,args)|json!({"id":id,"type":"function","function":{"name":name,"arguments":args}})).collect::<Vec<_>>());
    }
    Ok(result)
}
