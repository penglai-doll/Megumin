#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::watch;
type Startup = Option<Result<String, String>>;
struct Engine(watch::Receiver<Startup>);
struct Kernel(std::sync::Arc<std::sync::OnceLock<std::sync::Arc<megumin_server::MeguminKernel>>>);
#[tauri::command]
fn bundled_demo() -> Result<Vec<u8>, String> {
    let err = || "请检查完整便携目录中的 TouchLab.apk".to_owned();
    let path = std::env::current_exe().map_err(|_| err())?.parent().ok_or_else(err)?.join("TouchLab.apk");
    let meta = path.symlink_metadata().map_err(|_| err())?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return Err(err());
    }
    std::fs::read(path).map_err(|_| err())
}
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
async fn pick_executable_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (send, recv) = tokio::sync::oneshot::channel();
    let dialog = app.dialog().file();
    #[cfg(target_os = "windows")]
    let dialog = dialog
        .add_filter("可执行文件", &["exe", "bat", "cmd"])
        .add_filter("所有文件", &["*"]);
    dialog.pick_file(move |file| {
        let result = file
            .map(|file| file.into_path().map(|p| p.to_string_lossy().into_owned()))
            .transpose()
            .map_err(|e| e.to_string());
        let _ = send.send(result);
    });
    recv.await.map_err(|e| e.to_string())?
}
fn external_url(input: &str) -> Result<tauri::Url, String> {
    let invalid = || "需要完整的 HTTP 或 HTTPS 地址".to_owned();
    let (scheme, rest) = input.split_once("://").ok_or_else(invalid)?;
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || rest.is_empty()
        || rest.starts_with(['/', '?', '#'])
        || input.contains('\\')
        || input.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid());
    }
    let url = tauri::Url::parse(input).map_err(|_| invalid())?;
    url.host().ok_or_else(invalid)?;
    Ok(url)
}
#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let url = external_url(&url)?;
    #[cfg(target_os = "windows")]
    let mut browser = {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("rundll32.exe");
        cmd.creation_flags(0x08000000)
            .arg("url.dll,FileProtocolHandler");
        cmd
    };
    #[cfg(target_os = "macos")]
    let mut browser = std::process::Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut browser = std::process::Command::new("xdg-open");
    let status = tauri::async_runtime::spawn_blocking(move || browser.arg(url.as_str()).status())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("系统浏览器启动程序返回 {status}"));
    }
    Ok(())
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
            bundled_demo,
            pick_apk_file,
            pick_executable_file,
            open_external_url,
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

#[cfg(test)]
mod tests {
    use super::external_url;

    #[test]
    fn accepts_web_links_and_rejects_invalid_external_targets() {
        for valid in [
            "https://example.com/releases?a=1&b=2",
            "HTTP://localhost:8080",
        ] {
            assert!(external_url(valid).is_ok());
        }
        for invalid in [
            "file:///tmp/example",
            "javascript:alert(1)",
            "https:example.com",
            "https:///example.com",
            "https://",
            "https://bad:port",
            "https://a/ b",
            "https://a/\r\nb",
            "https://a/\u{0000}",
            "https://example.com\\foo",
        ] {
            assert!(external_url(invalid).is_err());
        }
    }
}
