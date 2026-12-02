use super::*;
use std::collections::HashMap;
fn query(s: &App, id: &str, q: HashMap<String, String>) -> Result<Value> {
    let tool = s
        .kernel
        .tools()
        .into_iter()
        .find(|t| t.id == id)
        .context("unknown tool")?;
    let mut args = json!({});
    for (k, v) in q {
        args[&k] = match tool.input_schema["properties"][&k]["type"].as_str() {
            Some("boolean") => json!(v.parse::<bool>()?),
            Some("integer") => json!(v.parse::<i64>()?),
            Some("array") => json!(v.split(',').filter(|s| !s.is_empty()).collect::<Vec<_>>()),
            _ => json!(v),
        }
    }
    Ok(args)
}
pub(super) fn routes(mut app: Router<App>) -> Router<App> {
    for (path, id) in [
        ("/api/emulator/profiles", "emulator.detect"),
        ("/api/emulator/sandbox-status", "emulator.sandbox_status"),
        ("/api/static/search", "static.search"),
        ("/api/static/resources", "static.resources"),
        ("/api/static/usages", "static.usages"),
        ("/api/traffic/flows", "traffic.list_flows"),
        ("/api/traffic/diagnose", "traffic.diagnose"),
        ("/api/traffic/status", "traffic.status"),
        ("/api/traffic/har", "traffic.export_har"),
        ("/api/sysmon/files", "sysmon.list_sandbox_files"),
        ("/api/sysmon/prefs", "sysmon.read_shared_prefs"),
        ("/api/synergy/correlations", "synergy.correlate_flow"),
    ] {
        app = app.route(
            path,
            get(
                move |State(s): State<App>, Query(q): Query<HashMap<String, String>>| async move {
                    let a = query(&s, id, q)?;
                    data(&s, id, a).await
                },
            ),
        );
    }
    for (path, id) in [
        ("/api/emulator/setup-sandbox", "emulator.setup_sandbox"),
        ("/api/traffic/install-ca", "traffic.install_ca_device"),
        ("/api/emulator/launch", "emulator.launch"),
        ("/api/emulator/snapshot", "emulator.snapshot"),
        ("/api/emulator/stop", "emulator.stop"),
        ("/api/traffic/start", "traffic.start_proxy"),
        ("/api/traffic/stop", "traffic.stop_proxy"),
        ("/api/sysmon/sqlite", "sysmon.query_sqlite"),
        (
            "/api/synergy/attach-with-traffic",
            "synergy.attach_with_traffic",
        ),
    ] {
        app = app.route(
            path,
            post(
                move |State(s): State<App>, v: Option<Json<Value>>| async move {
                    data(&s, id, v.map(|v| v.0).unwrap_or_else(|| json!({}))).await
                },
            ),
        );
    }
    app = app
        .route(
            "/api/traffic/ca",
            get(|State(s): State<App>| async move {
                let v = data(&s, "traffic.export_ca", json!({})).await?;
                Ok::<_, ApiError>((
                    [(header::CONTENT_TYPE, "application/x-pem-file")],
                    v.0["pem"].as_str().unwrap_or("").to_owned(),
                ))
            }),
        )
        .route(
            "/api/traffic/flows/{id}",
            get(|State(s): State<App>, Path(id): Path<String>, Query(q): Query<HashMap<String,String>>| async move {
                let mut args = query(&s,"traffic.get_flow",q)?;
                args["id"]=json!(id);
                data(&s, "traffic.get_flow", args).await
            }),
        )
        .route(
            "/api/traffic/flows/{id}/replay",
            post(|State(s): State<App>, Path(id): Path<String>| async move {
                data(&s, "traffic.replay_flow", json!({"id":id})).await
            }),
        );
    app.route(
        "/api/static/hierarchy/{symbol}",
        get(
            |State(s): State<App>,
             Path(symbol): Path<String>,
             Query(q): Query<HashMap<String, String>>| async move {
                let mut a = query(&s, "static.call_hierarchy", q)?;
                a["symbol"] = json!(symbol);
                data(&s, "static.call_hierarchy", a).await
            },
        ),
    )
    .route(
        "/api/static/annotations",
        get(|State(s): State<App>| async move { data(&s, "static.annotations", json!({})).await })
            .post(|State(s): State<App>, Json(v): Json<Value>| async move {
                data(&s, "static.annotate", v).await
            })
            .delete(
                |State(s): State<App>, Json(mut v): Json<Value>| async move {
                    v["remove"] = json!(true);
                    data(&s, "static.annotate", v).await
                },
            ),
    )
}
