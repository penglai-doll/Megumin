use super::*;
use std::collections::HashMap;

const REPO: &str = "https://github.com/penglai-doll/Megumin";
const RELEASES: &str = "https://github.com/penglai-doll/Megumin/releases";
const UPDATE_API: &str = "https://api.github.com/repos/penglai-doll/Megumin/releases/latest";

#[derive(serde::Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
    name: Option<String>,
    published_at: Option<String>,
    body: Option<String>,
}

fn release_version(tag: &str) -> Result<semver::Version> {
    Ok(semver::Version::parse(
        tag.strip_prefix('v').unwrap_or(tag),
    )?)
}

async fn update_from(endpoint: &str, current: &str, client: reqwest::ClientBuilder) -> Json<Value> {
    let fetch = async {
        let release = client
            .user_agent(format!("MEGUMIN/{current}"))
            .timeout(std::time::Duration::from_secs(10))
            .build()?
            .get(endpoint)
            .send()
            .await?
            .error_for_status()?
            .json::<GithubRelease>()
            .await?;
        let latest = release_version(&release.tag_name)?;
        Ok::<_, anyhow::Error>(json!({
            "currentVersion": current,
            "latestVersion": latest.to_string(),
            "hasUpdate": latest.cmp_precedence(&release_version(current)?).is_gt(),
            "releaseName": release.name.unwrap_or(release.tag_name),
            "releaseUrl": release.html_url,
            "publishedAt": release.published_at,
            "notes": release.body.unwrap_or_default(),
            "repoUrl": REPO, "releasesUrl": RELEASES,
        }))
    };
    Json(fetch.await.unwrap_or_else(|e| {
        json!({
            "currentVersion": current, "hasUpdate": false,
            "error": format!("无法连接 GitHub 检查更新：{e:#}"),
            "repoUrl": REPO, "releasesUrl": RELEASES,
        })
    }))
}

async fn check_update() -> Json<Value> {
    let url = std::env::var("MEGUMIN_UPDATE_URL").unwrap_or_else(|_| UPDATE_API.into());
    update_from(&url, env!("CARGO_PKG_VERSION"), reqwest::Client::builder()).await
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn compares_release_precedence_numerically() -> Result<()> {
        for (latest, current, newer) in [
            ("v0.1.2", "0.1.1", true),
            ("0.9.0", "0.10.0", false),
            ("v1.0.0-rc.10", "1.0.0-rc.2", true),
            ("1.0.0-rc.1", "1.0.0", false),
            ("1.0.0+other", "1.0.0+build", false),
        ] {
            assert_eq!(
                release_version(latest)?
                    .cmp_precedence(&release_version(current)?)
                    .is_gt(),
                newer
            );
        }
        assert!(release_version("latest").is_err());
        Ok(())
    }

    #[tokio::test]
    async fn checks_mock_release_and_reports_http_failures() -> Result<()> {
        let _harness = Harness::with_config(
            AiConfig {
                provider: "custom".into(),
                base_url: String::new(),
                model: String::new(),
                max_tool_rounds: 1,
                has_api_key: false,
            },
            None,
        )?;
        let mock = Router::new()
            .route("/latest", get(|headers: axum::http::HeaderMap| async move {
                assert_eq!(headers["user-agent"], "MEGUMIN/0.1.1");
                Json(json!({"tag_name":"v0.1.2","name":"MEGUMIN v0.1.2","html_url":"https://example.com/r",
                    "published_at":"2026-12-01T00:00:00Z","body":"notes"}))
            }))
            .route("/unavailable", get(|| async { StatusCode::SERVICE_UNAVAILABLE }));
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let server = tokio::spawn(axum::serve(listener, mock).into_future());
        let endpoint = format!("http://{addr}/latest");
        let direct = || reqwest::Client::builder().no_proxy();
        let result = update_from(&endpoint, "0.1.1", direct()).await.0;
        assert_eq!(
            result,
            json!({
                "currentVersion":"0.1.1","latestVersion":"0.1.2","hasUpdate":true,
                "releaseName":"MEGUMIN v0.1.2","releaseUrl":"https://example.com/r",
                "publishedAt":"2026-12-01T00:00:00Z","notes":"notes","repoUrl":REPO,"releasesUrl":RELEASES,
            })
        );
        let offline = update_from(&format!("http://{addr}/unavailable"), "0.1.1", direct())
            .await
            .0;
        assert_eq!(offline["currentVersion"], "0.1.1");
        assert_eq!(offline["hasUpdate"], false);
        assert!(offline["error"].as_str().unwrap().contains("503"));
        server.abort();
        Ok(())
    }
}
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
        .route("/api/system/check-update", get(check_update))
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
