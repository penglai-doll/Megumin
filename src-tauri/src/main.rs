#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::watch;
type Startup = Option<Result<String, String>>;
struct Engine(watch::Receiver<Startup>);
struct Kernel(std::sync::Arc<std::sync::OnceLock<std::sync::Arc<megumin_server::MeguminKernel>>>);
#[tauri::command]
async fn get_engine_url(engine: tauri::State<'_, Engine>) -> Result<String, String> {
    let mut ready = engine.0.clone();
    let result = ready
        .wait_for(Option::is_some)
        .await
        .map_err(|e| e.to_string())?;
    result.as_ref().expect("wait predicate").clone()
}
#[tauri::command]
async fn pick_apk_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (send, recv) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Android package", &["apk"])
        .pick_file(move |f| {
            let _ = send.send(f.map(|p| p.to_string()));
        });
    recv.await.map_err(|e| e.to_string())
}
#[tauri::command]
async fn pick_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (send, recv) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = send.send(
            folder
                .and_then(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().into_owned()),
        );
    });
    recv.await.map_err(|e| e.to_string())
}
#[tauri::command]
async fn save_export(
    kernel: tauri::State<'_, Kernel>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let kernel = kernel.0.get().cloned().ok_or("分析引擎正在启动")?;
    let name = request
        .headers()
        .get("x-megumin-filename")
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少导出文件名")?
        .to_owned();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("导出内容需要二进制传输".into());
    };
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("单个导出文件上限为 32 MiB".into());
    }
    let data = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        megumin_server::save_desktop_export(&kernel, &name, &data)
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let (send, rx) = watch::channel(None);
            app.manage(Engine(rx));
            let live = std::sync::Arc::new(std::sync::OnceLock::new());
            app.manage(Kernel(live.clone()));
            tauri::async_runtime::spawn(async move {
                let result = async {
                    let kernel = megumin_server::new_kernel()?;
                    let _ = live.set(kernel.clone());
                    let port = kernel.preferences().agent.mcp_port;
                    megumin_server::start_embedded_server(kernel, port).await
                }
                .await
                .map(|a| format!("http://{a}"))
                .map_err(|e| format!("{e:#}"));
                send.send_replace(Some(result));
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_url,
            pick_apk_file,
            pick_directory,
            save_export
        ])
        .build(tauri::generate_context!())
        .expect("MEGUMIN desktop failed")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit)
                && let Some(k) = app.state::<Kernel>().0.get()
            {
                let _ = tauri::async_runtime::block_on(megumin_server::shutdown_dynamic(k));
            }
        });
}
