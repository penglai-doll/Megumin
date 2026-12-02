//! Stateless JSON-RPC dispatcher shared by streamable HTTP and newline-delimited stdio.
use megumin_core::MeguminKernel;
use megumin_plugin_api::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
pub const VERSION: &str = "2025-11-25";
pub fn supported_version(s: &str) -> bool {
    matches!(s, "2025-03-26" | "2025-06-18" | VERSION)
}
const ROOT: &str = "megumin://workspace/current/";
pub fn error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
pub async fn dispatch(k: &MeguminKernel, req: Value) -> Option<Value> {
    let id = req.get("id").cloned();
    let Some(method) = req["method"].as_str() else {
        return Some(error(Value::Null, -32600, "invalid request"));
    };
    if req["jsonrpc"] != "2.0"
        || id
            .as_ref()
            .is_some_and(|id| !(id.is_string() || id.is_number() || id.is_null()))
    {
        return Some(error(Value::Null, -32600, "invalid JSON-RPC envelope"));
    }
    let id = id?;
    let p = &req["params"];
    if !p.is_null() && !p.is_object() {
        return Some(error(id, -32602, "params must be an object"));
    }
    let result = handle(k, method, p).await;
    Some(match result {
        Ok(r) => json!({"jsonrpc":"2.0","id":id,"result":r}),
        Err(e) => {
            let msg = e.to_string();
            let code = if msg == "method not found" {
                -32601
            } else if msg == "unknown resource" {
                -32002
            } else {
                -32602
            };
            error(id, code, &msg)
        }
    })
}
async fn handle(k: &MeguminKernel, method: &str, params: &Value) -> Result<Value> {
    match method {
        "initialize" => {
            let requested = params["protocolVersion"].as_str().unwrap_or(VERSION);
            let version = if supported_version(requested) {
                requested
            } else {
                VERSION
            };
            Ok(json!({
                "protocolVersion": version,
                "serverInfo": {"name": "megumin", "version": env!("CARGO_PKG_VERSION")},
                "capabilities": {"tools": {"listChanged": true}, "resources": {}, "prompts": {"listChanged": true}}
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => {
            let tools = k
                .tools()
                .into_iter()
                .map(|t| {
                    json!({
                        "name": t.id,
                        "description": t.description,
                        "inputSchema": t.input_schema,
                        "annotations": {"readOnlyHint": t.read_only}
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({"tools": tools}))
        }
        "tools/call" => {
            let name = string_arg(params, "name")?;
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = k.invoke(ToolCallSource::McpClient, name, args).await;
            ensure!(
                result.ok || !matches!(result.summary.as_str(), "unknown tool" | "plugin disabled"),
                "unknown tool"
            );
            let text = result
                .data
                .map_or_else(|| result.summary, |v| v.to_string());
            Ok(json!({"isError": !result.ok, "content": [{"type": "text", "text": text}]}))
        }
        "resources/list" => {
            let resources = ["summary", "manifest", "findings"].map(|name| {
                json!({
                    "uri": format!("{ROOT}{name}"), "name": name, "mimeType": "application/json"
                })
            });
            Ok(json!({"resources": resources}))
        }
        "resources/templates/list" => Ok(json!({"resourceTemplates": [{
            "uriTemplate": format!("{ROOT}class/{{name}}"), "name": "Class detail", "mimeType": "application/json"
        }]})),
        "resources/read" => {
            let uri = string_arg(params, "uri")?;
            let suffix = uri.strip_prefix(ROOT).context("unknown resource")?;
            let (tool, args) = match suffix {
                "summary" => ("apk.get_summary", json!({})),
                "manifest" => ("apk.get_manifest", json!({})),
                "findings" => ("rules.list_findings", json!({})),
                other => (
                    "dex.decompile_class",
                    json!({"className": other.strip_prefix("class/").context("unknown resource")?}),
                ),
            };
            let result = k.invoke(ToolCallSource::McpClient, tool, args).await;
            ensure!(result.ok, "{}", result.summary);
            Ok(
                json!({"contents": [{"uri": uri, "mimeType": "application/json", "text": result.data.unwrap_or_default().to_string()}]}),
            )
        }
        "prompts/list" => {
            let ctx = k.context();
            let prompts = ctx
                .extensions
                .skills
                .iter()
                .map(|s| {
                    json!({
                        "name": s.name, "description": s.description
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({"prompts": prompts}))
        }
        "prompts/get" => {
            let name = string_arg(params, "name")?;
            let ctx = k.context();
            let skill = ctx
                .extensions
                .skills
                .iter()
                .find(|s| s.name == name)
                .context("unknown prompt")?;
            Ok(json!({"description": skill.description, "messages": [{
                "role": "user", "content": {"type": "text", "text": skill.text}
            }]}))
        }
        _ => bail!("method not found"),
    }
}

pub async fn stdio(k: &MeguminKernel) -> Result<()> {
    ensure!(
        k.preferences().agent.mcp_enabled,
        "MCP is disabled in settings"
    );
    let mut reader = BufReader::new(tokio::io::stdin());
    let mut out = tokio::io::stdout();
    loop {
        let mut line = Vec::new();
        let n = (&mut reader)
            .take(2 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 {
            break;
        }
        ensure!(n < 2 * 1024 * 1024, "MCP request exceeds limit");
        let response = match serde_json::from_slice(&line) {
            Ok(v) => dispatch(k, v).await,
            Err(_) => Some(error(Value::Null, -32700, "parse error")),
        };
        if let Some(r) = response {
            out.write_all(&serde_json::to_vec(&r)?).await?;
            out.write_all(b"\n").await?;
            out.flush().await?;
        }
    }
    Ok(())
}
