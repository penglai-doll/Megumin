mod preferences;
mod device_ui;
mod synergy;
mod transport;
mod workbench_api;
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{DefaultBodyLimit, FromRequest, Multipart, Path, Query, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use megumin_ai::{AiPlugin, Harness};
pub use megumin_core::MeguminKernel;
pub use preferences::save_desktop_export;
use megumin_plugin_api::*;
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path as FsPath, PathBuf},
    sync::Arc,
};
use tokio::net::TcpListener;
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::ServeDir,
};

pub fn new_kernel() -> Result<Arc<MeguminKernel>> {
    build_kernel(
        Arc::new(Harness::new()?),
        Some(megumin_core::settings::config_dir()?),
    )
}
pub fn new_kernel_with_harness(ai: Arc<Harness>) -> Result<Arc<MeguminKernel>> {
    build_kernel(ai, None)
}
pub fn build_kernel(ai: Arc<Harness>, settings_dir: Option<PathBuf>) -> Result<Arc<MeguminKernel>> {
    let k = Arc::new(MeguminKernel::default());
    preferences::initialize(&k, &ai, settings_dir)?;
    let dynamic = Arc::new(megumin_dynamic::HybridDynamicEngine::default());
    let coordinator = megumin_core::synergy::SynergyCoordinator::default();
    let traffic = Arc::new(megumin_traffic::Traffic::new(
        k.settings.get().unwrap().directory().into(),
        coordinator.clone(),
    ).with_kernel(&k));
    for p in [
        Arc::new(megumin_apk::ApkPlugin) as Arc<dyn MeguminPlugin>,
        Arc::new(megumin_apk::dossier::DossierPlugin),
        Arc::new(megumin_dex::DexPlugin),
        Arc::new(megumin_elf::ElfPlugin),
        Arc::new(megumin_rules::RulesPlugin),
        dynamic.clone(),
        Arc::new(megumin_dynamic::frameworks::Frameworks),
        Arc::new(megumin_dynamic::monitors::Monitor {
            engine: dynamic.clone(),
            inspector: false,
        }),
        Arc::new(megumin_dynamic::monitors::Monitor {
            engine: dynamic,
            inspector: true,
        }),
        traffic.clone(),
        Arc::new(megumin_emulator::Emulator::new(
            k.settings.get().unwrap().directory().into(),
        )),
        Arc::new(synergy::SynergyPlugin {
            kernel: Arc::downgrade(&k),
            traffic,
            link: coordinator,
        }),
        Arc::new(AiPlugin::new(&k, ai)),
    ] {
        k.register(p)?;
    }
    k.replace_external(megumin_wasm_host::reload_external_plugins(
        &preferences::plugin_dirs(&k.preferences()),
    )?)?;
    preferences::apply_plugins(&k, &k.preferences());
    Ok(k)
}
pub async fn shutdown_dynamic(kernel: &MeguminKernel) -> Result<()> {
    kernel.close_device_streams();
    if let Some(engine) =
        kernel.plugin::<megumin_dynamic::HybridDynamicEngine>("plugin.dynamic-instrumentation")
    {
        engine.on_disable();
    }
    let restored = if let Some(traffic) =
        kernel.plugin::<megumin_traffic::Traffic>("plugin.dynamic-traffic")
    {
        traffic.stop().await.map(|_| ())
    } else {
        Ok(())
    };
    if let Some(emulator) = kernel.plugin::<megumin_emulator::Emulator>("plugin.emulator") {
        emulator.shutdown_owned(&kernel.context()).await?;
    }
    restored
}
#[derive(Clone)]
pub(crate) struct App {
    adb: megumin_dynamic::adb::AdbClient,
    kernel: Arc<MeguminKernel>,
    ai: Arc<Harness>,
    addr: SocketAddr,
    settings_write: Arc<std::sync::Mutex<()>>,
}
struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        let s = format!("{e:#}");
        let status = if s.contains("permission denied") {
            StatusCode::FORBIDDEN
        } else if s.contains("unknown class")
            || s.contains("unknown plugin")
            || s.contains("unknown tool")
        {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::BAD_REQUEST
        };
        Self(status, s)
    }
}
type Api = std::result::Result<Json<Value>, ApiError>;
pub async fn load_path(k: &MeguminKernel, p: &FsPath) -> Result<WorkspaceSnapshot> {
    ensure!(
        p.extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("apk") || s.eq_ignore_ascii_case("dex")),
        "请选择 APK 或标准 DEX 文件"
    );
    let limit=if p.extension().is_some_and(|s|s.eq_ignore_ascii_case("dex")) {64*1024*1024} else {megumin_apk::MAX_APK_BYTES};
    let file = tokio::fs::File::open(p).await?;
    let meta = file.metadata().await?;
    ensure!(
        meta.is_file() && meta.len() <= limit as u64,
        "文件不完整或过大，DEX 上限 64 MiB，APK 上限 512 MiB"
    );
    use tokio::io::AsyncReadExt;
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .await?;
    ensure!(
        data.len() <= limit,
        "APK exceeds size limit"
    );
    k.load(
        p.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("sample.apk"),
        data,
    )
    .await
}
async fn upload(State(s): State<App>, req: Request) -> Api {
    let kind = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if kind.starts_with("application/json") {
        let body = to_bytes(req.into_body(), 32768)
            .await
            .map_err(|e| anyhow!(e))?;
        let v: Value = serde_json::from_slice(&body).map_err(|e| anyhow!(e))?;
        return Ok(Json(json!(
            load_path(&s.kernel, FsPath::new(string_arg(&v, "path")?)).await?
        )));
    }
    let mut form = Multipart::from_request(req, &s)
        .await
        .map_err(|e| anyhow!(e))?;
    while let Some(field) = form.next_field().await.map_err(|e| anyhow!(e))? {
        if field.name() == Some("file") {
            let name = field
                .file_name()
                .unwrap_or("sample.apk")
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or("sample.apk")
                .to_string();
            let data = field.bytes().await.map_err(|e| anyhow!(e))?;
            if data.len() > megumin_apk::MAX_APK_BYTES {
                return Err(ApiError(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "APK exceeds limit".into(),
                ));
            }
            return Ok(Json(json!(s.kernel.load(&name, data.to_vec()).await?)));
        }
    }
    Err(anyhow!("missing multipart field file").into())
}
async fn health(State(s): State<App>) -> Json<EngineHealth> {
    let k = &s.kernel;
    Json(EngineHealth {
        status: "ok".into(),
        engine: "megumin-rust".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        active_workspace_id: k.active().map(|w| w.snapshot.read().id.clone()),
        mcp_endpoint: format!("http://{}/mcp", s.addr),
        loaded_plugins: k.plugins().iter().filter(|p| p.enabled).count(),
        exposed_tools: k.tools().len(),
        permission_mode: k.mode(),
    })
}
async fn workspace_icon(State(s):State<App>,Path(id):Path<String>) -> Response {
    let Some(w)=s.kernel.workspace(&id) else {return StatusCode::NOT_FOUND.into_response()};
    let path=w.snapshot.read().summary.icon_path.clone();
    let Some(path)=path else {return StatusCode::NOT_FOUND.into_response()};
    match w.get::<megumin_apk::Archive>().and_then(|a|a.read(&path)) {
        Ok(icon)=> ([(header::CONTENT_TYPE,mime_guess::from_path(path).first_or_octet_stream().to_string()),(header::CACHE_CONTROL,"private, max-age=3600".into())],icon).into_response(),
        Err(_)=>StatusCode::NOT_FOUND.into_response(),
    }
}
async fn current(State(s): State<App>) -> Json<Value> {
    Json(
        s.kernel
            .active()
            .map_or_else(|| json!({"workspace":null}), |w| json!(&*w.snapshot.read())),
    )
}
async fn run(State(s): State<App>, v: Option<Json<Value>>) -> Api {
    Ok(Json(json!(
        s.kernel
            .explosion(
                v.and_then(|r| r["includeAiSynthesis"].as_bool())
                    .unwrap_or(true)
            )
            .await?
    )))
}
async fn plugins(State(s): State<App>) -> Json<Vec<PluginInfo>> {
    Json(s.kernel.plugins())
}
async fn reload(State(s): State<App>) -> Api {
    s.kernel
        .replace_external(megumin_wasm_host::reload_external_plugins(
            &preferences::plugin_dirs(&s.kernel.preferences()),
        )?)?;
    preferences::apply_plugins(&s.kernel, &s.kernel.preferences());
    emit(&s.kernel.events, "plugins.updated", json!({}));
    Ok(Json(json!(s.kernel.plugins())))
}
async fn toggle(State(s): State<App>, Path(id): Path<String>, Json(a): Json<Value>) -> Api {
    let enabled = a["enabled"].as_bool().context("missing enabled")?;
    let id = if id == "plugin.crimson-resonance" {
        "plugin.dynamic-instrumentation".to_owned()
    } else {
        id
    };
    s.kernel
        .plugins()
        .into_iter()
        .find(|p| p.id == id)
        .context("unknown plugin")?;
    preferences::change(
        &s,
        |v| {
            v.plugins.disabled.retain(|old| old != &id);
            if !enabled {
                v.plugins.disabled.push(id.clone())
            }
            Ok(())
        },
        None,
    )?;
    let p = s
        .kernel
        .plugins()
        .into_iter()
        .find(|p| p.id == id)
        .context("plugin reloaded")?;
    emit(&s.kernel.events, "plugins.updated", json!({"id":id}));
    Ok(Json(json!(p)))
}
async fn tools(State(s): State<App>) -> Json<Vec<ToolDescriptor>> {
    Json(s.kernel.tools())
}
async fn invoke(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(a): Json<Value>,
) -> Json<ToolInvocationRecord> {
    Json(
        s.kernel
            .invoke(
                ToolCallSource::Ui,
                &id,
                a.get("args").cloned().unwrap_or_else(|| json!({})),
            )
            .await,
    )
}
async fn log(
    State(s): State<App>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Json<Vec<ToolInvocationRecord>> {
    Json(
        s.kernel
            .invocations(q.get("limit").and_then(|n| n.parse().ok()).unwrap_or(50)),
    )
}
async fn mode(State(s): State<App>, Json(v): Json<Value>) -> Api {
    let m = serde_json::from_value(v["mode"].clone()).map_err(|e| anyhow!(e))?;
    preferences::change(
        &s,
        |prefs| {
            prefs.agent.permission_mode = m;
            Ok(())
        },
        None,
    )?;
    Ok(Json(json!({"permissionMode":m})))
}
async fn data(s: &App, id: &str, args: Value) -> Api {
    let r = s.kernel.invoke(ToolCallSource::Ui, id, args).await;
    if !r.ok {
        return Err(anyhow!(r.summary).into());
    }
    Ok(Json(r.data.unwrap_or_default()))
}
#[derive(serde::Deserialize, Default)]
struct Search {
    q: Option<String>,
    pkg: Option<String>,
    limit: Option<usize>,
}
async fn classes(State(s): State<App>, Query(q): Query<Search>) -> Api {
    data(&s,"dex.list_classes",json!({"q":q.q.unwrap_or_default(),"pkg":q.pkg.unwrap_or_default(),"limit":q.limit.unwrap_or(200)})).await
}
async fn strings(State(s): State<App>, Query(q): Query<Search>) -> Api {
    data(
        &s,
        "dex.search_strings",
        json!({"q":q.q.unwrap_or_default(),"limit":q.limit.unwrap_or(200)}),
    )
    .await
}
async fn class(State(s): State<App>, Path(n): Path<String>) -> Api {
    data(&s, "dex.decompile_class", json!({"className":n})).await
}
async fn elf(State(s): State<App>, Path(n): Path<String>) -> Api {
    data(&s, "elf.inspect_library", json!({"path":n})).await
}
async fn processes(State(s): State<App>, Path(n): Path<String>) -> Api {
    data(&s, "dynamic.list_processes", json!({"deviceId":n})).await
}
async fn config(State(s): State<App>) -> Json<AiConfig> {
    Json(s.ai.config())
}
async fn set_config(State(s): State<App>, Json(v): Json<Value>) -> Api {
    preferences::change(
        &s,
        |prefs| {
            let mut ai = json!(prefs.ai);
            if let Some(fields) = v.as_object() {
                for (k, val) in fields {
                    ai[k] = val.clone();
                }
            }
            prefs.ai = serde_json::from_value(ai)?;
            if let Some(n) = v["maxToolRounds"].as_u64() {
                prefs.agent.max_tool_rounds = n as usize
            }
            Ok(())
        },
        v.get("apiKey").and_then(Value::as_str),
    )?;
    Ok(Json(json!(s.ai.config())))
}
async fn chat(State(s): State<App>, Json(v): Json<megumin_ai::Chat>) -> Api {
    if !s
        .kernel
        .plugins()
        .iter()
        .any(|p| p.id == "plugin.chomusuke-ai" && p.enabled)
    {
        return Err(anyhow!("AI plugin disabled").into());
    }
    Ok(Json(json!(s.ai.chat(&s.kernel, v).await?)))
}
pub fn router(
    k: Arc<MeguminKernel>,
    addr: SocketAddr,
    static_dir: Option<PathBuf>,
) -> Result<Router> {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |o, _| {
            transport::trusted_origin(o, addr)
        }))
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PUT,
            axum::http::Method::DELETE,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::ACCEPT,
            axum::http::HeaderName::from_static("mcp-protocol-version"),
        ]);
    let ai = match k.plugin::<AiPlugin>(megumin_ai::ID) {
        Some(p) => p.harness.clone(),
        None => Arc::new(Harness::new()?),
    };
    let s = App {
        adb:Default::default(),
        settings_write: Default::default(),
        kernel: k,
        addr,
        ai,
    };
    let mut app = Router::new()
        .route(
            "/api/settings",
            get(preferences::get_settings).put(preferences::put_settings),
        )
        .route("/api/storage/stats", get(preferences::storage_stats))
        .route("/api/storage/open", post(preferences::open_storage))
        .route("/api/ai/test", post(preferences::test_ai))
        .route("/api/health", get(health))
        .route("/api/workspace/upload", post(upload))
        .route("/api/workspace/current", get(current))
        .route("/api/workspaces",get(async |State(s):State<App>|Json(s.kernel.open_workspaces())))
        .route("/api/workspaces/{id}/activate",post(async |State(s):State<App>,Path(id):Path<String>| -> Api {Ok(Json(json!(s.kernel.activate_workspace(&id).await?)))}))
        .route("/api/workspaces/{id}",axum::routing::delete(async |State(s):State<App>,Path(id):Path<String>| -> Api {Ok(Json(json!({"workspace":s.kernel.close_workspace(&id).await?})))}))
        .route("/api/workspaces/{id}/icon",get(workspace_icon))
        .route("/api/layout/{area}/{hash}",get(preferences::get_layout).put(preferences::put_layout))
        .route("/api/explosion/run", post(run))
        .route("/api/plugins", get(plugins))
        .route("/api/plugins/reload", post(reload))
        .route("/api/plugins/{id}/toggle", post(toggle))
        .route("/api/tools", get(tools))
        .route("/api/tools/invocations", get(log))
        .route("/api/tools/{id}/invoke", post(invoke))
        .route("/api/settings/permission-mode", post(mode))
        .route("/api/static/classes", get(classes))
        .route("/api/static/strings", get(strings))
        .route("/api/static/class/{name}", get(class))
        .route("/api/static/elf/{*path}", get(elf))
        .route("/api/dynamic/devices/{id}/processes", get(processes))
        .route("/api/ai/config", get(config).post(set_config))
        .route("/api/ai/chat", post(chat))
        .route("/mcp", post(transport::rpc).get(transport::sse))
        .route("/mcp/sse", get(transport::sse))
        .route("/ws/screen/{device}",get(device_ui::display))
        .route("/ws/touch/{device}",get(device_ui::touch))
        .route("/ws/terminal",get(device_ui::terminal))
        .route("/api/dynamic/scripts",get(device_ui::load_scripts).put(device_ui::save_script))
        .route("/api/dynamic/input",post(device_ui::input))
        .route("/ws", get(transport::ws));
    app = workbench_api::routes(app);
    for (path, id) in [
        ("/api/static/manifest", "apk.get_manifest"),
        ("/api/dynamic/devices", "dynamic.list_devices"),
        ("/api/dynamic/probes", "dynamic.list_probes"),
    ] {
        app = app.route(
            path,
            get(move |State(s): State<App>| async move { data(&s, id, json!({})).await }),
        );
    }
    for (path, id) in [
        ("/api/dynamic/attach", "dynamic.attach"),
        ("/api/dynamic/quick-launch","emulator.quick_launch"),
        ("/api/dynamic/app-action","emulator.app_action"),
        ("/api/ai/generate-native-probe", "ai.generate_native_probe"),
        ("/api/ai/generate-probe", "ai.generate_trace_probe"),
        ("/api/dynamic/run-script","dynamic.run_script"),
        ("/api/dynamic/probe", "dynamic.deploy_probe"),
        ("/api/dynamic/detach", "dynamic.detach"),
    ] {
        app =
            app.route(
                path,
                post(
                    move |State(s): State<App>, Json(a): Json<Value>| async move {
                        data(&s, id, a).await
                    },
                ),
            );
    }
    if let Some(p) = static_dir {
        app = app.fallback_service(ServeDir::new(p))
    } else {
        app = app.fallback(transport::assets)
    }
    Ok(app
        .layer(DefaultBodyLimit::max(megumin_apk::MAX_APK_BYTES + 65536))
        .layer(cors)
        .layer(axum::middleware::from_fn_with_state(
            s.clone(),
            transport::origin_guard,
        ))
        .with_state(s))
}
pub async fn serve(
    k: Arc<MeguminKernel>,
    listener: TcpListener,
    dir: Option<PathBuf>,
) -> Result<()> {
    let addr = listener.local_addr()?;
    axum::serve(listener, router(k, addr, dir)?).await?;
    Ok(())
}
pub async fn start_embedded_server(
    k: Arc<MeguminKernel>,
    preferred_port: u16,
) -> Result<SocketAddr> {
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let listener = match TcpListener::bind((ip, preferred_port)).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => TcpListener::bind((ip, 0)).await?,
        Err(e) => return Err(e.into()),
    };
    let addr = listener.local_addr()?;
    let app = router(k, addr, None)?;
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("engine stopped: {e}")
        }
    });
    Ok(addr)
}
