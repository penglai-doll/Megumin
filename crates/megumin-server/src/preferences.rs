use super::*;
use megumin_core::settings::SettingsStore;
pub(super) fn plugin_dirs(s: &AppSettings) -> Vec<PathBuf> {
    let mut dirs = megumin_wasm_host::directories();
    if let Ok(path) = s
        .storage
        .resolve("pluginsDir", &megumin_core::settings::data_dir())
    {
        if !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    for p in &s.plugins.directories {
        let p = PathBuf::from(p);
        if !dirs.contains(&p) {
            dirs.push(p)
        }
    }
    dirs
}
fn ai_input(s: &AppSettings, key: Option<&str>) -> Value {
    let mut value = json!(s.ai);
    value["maxToolRounds"] = json!(s.agent.max_tool_rounds);
    if let Some(key) = key {
        value["apiKey"] = json!(key)
    }
    value
}
pub(super) fn initialize(k: &MeguminKernel, ai: &Harness, dir: Option<PathBuf>) -> Result<()> {
    let current = ai.config();
    let mut defaults = AppSettings::default();
    defaults.ai.provider = current.provider;
    defaults.ai.base_url = current.base_url;
    defaults.ai.model = current.model;
    defaults.agent.max_tool_rounds = current.max_tool_rounds.clamp(1, 16);
    let store = match dir {
        Some(path) => SettingsStore::open(path, defaults)?,
        None => SettingsStore::temporary(defaults)?,
    };
    let prefs = store.get();
    ai.update(&ai_input(&prefs, store.secret()?.as_deref()))?;
    k.set_mode(prefs.agent.permission_mode);
    k.settings
        .set(store)
        .map_err(|_| anyhow!("settings already initialized"))
}
pub(super) fn apply_plugins(k: &MeguminKernel, s: &AppSettings) {
    for p in k.plugins() {
        let enabled = !s.plugins.disabled.iter().any(|id| {
            id == &p.id
                || (id == "plugin.crimson-resonance" && p.id == "plugin.dynamic-instrumentation")
        });
        if p.enabled != enabled {
            let _ = k.toggle(&p.id, enabled);
        }
    }
}
pub(super) fn change(
    s: &App,
    edit: impl FnOnce(&mut AppSettings) -> Result<()>,
    key: Option<&str>,
) -> Result<AppSettings> {
    let _lock = s
        .settings_write
        .lock()
        .map_err(|_| anyhow!("settings lock unavailable"))?;
    let store = s.kernel.settings.get().context("settings unavailable")?;
    let mut next = store.get();
    edit(&mut next)?;
    next.validate()?;
    let ai = s.ai.validate(&ai_input(&next, key))?;
    store.save(next.clone(), key)?;
    s.ai.apply(ai);
    s.kernel.set_mode(next.agent.permission_mode);
    apply_plugins(&s.kernel, &next);
    Ok(next)
}
pub(super) async fn get_settings(State(s): State<App>) -> Api {
    Ok(Json(
        json!({"settings":s.kernel.preferences(),"hasApiKey":s.ai.config().has_api_key}),
    ))
}
pub(super) async fn put_settings(State(s): State<App>, Json(v): Json<Value>) -> Api {
    let mut next: AppSettings =
        serde_json::from_value(v["settings"].clone()).map_err(|e| anyhow!(e))?;
    let next = change(
        &s,
        |p| {
            // Dock snapshots are updated independently of the settings form.
            for (key, value) in p.layout.iter().filter(|(k, _)| k.starts_with("dock/")) {
                next.layout.insert(key.clone(), value.clone());
            }
            *p = next;
            Ok(())
        },
        v.get("apiKey").and_then(Value::as_str),
    )?;
    Ok(Json(
        json!({"settings":next,"hasApiKey":s.ai.config().has_api_key}),
    ))
}
pub(super) async fn test_ai(State(s): State<App>, Json(v): Json<Value>) -> Api {
    Ok(Json(s.ai.test_endpoint(&v).await?))
}

fn directory_size(root: &std::path::Path) -> (u64, usize) {
    let mut pending = vec![root.to_owned()];
    let (mut bytes, mut unreadable) = (0u64, 0);
    while let Some(dir) = pending.pop() {
        let entries = match std::fs::read_dir(dir) {
            Ok(rows) => rows,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => {
                unreadable += 1;
                continue;
            }
        };
        for entry in entries {
            let Ok(entry) = entry else {
                unreadable += 1;
                continue;
            };
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                unreadable += 1;
                continue;
            };
            if meta.is_symlink() {
                continue;
            }
            #[cfg(windows)]
            if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
                continue;
            }
            if meta.is_file() {
                bytes = bytes.saturating_add(meta.len())
            } else if meta.is_dir() {
                pending.push(entry.path())
            }
        }
    }
    (bytes, unreadable)
}
pub(super) async fn storage_stats(State(s): State<App>) -> Api {
    let storage = s.kernel.preferences().storage;
    let base = megumin_core::settings::data_dir();
    let rows = tokio::task::spawn_blocking(move || -> Result<Vec<Value>> {
        [
            "baseDir",
            "workspacesDir",
            "exportsDir",
            "scriptsDir",
            "pluginsDir",
            "sandboxDir",
        ]
        .iter()
        .map(|key| {
            let path = storage.resolve(key, &base)?;
            let (bytes, unreadable) = directory_size(&path);
            Ok(json!({"key":key,"path":path,"bytes":bytes,"unreadable":unreadable}))
        })
        .collect()
    })
    .await
    .map_err(|e| anyhow!(e))??;
    Ok(Json(json!(rows)))
}
pub(super) async fn open_storage(State(s): State<App>, Json(v): Json<Value>) -> Api {
    let path = s.kernel.preferences().storage.resolve(
        v["key"].as_str().unwrap_or("baseDir"),
        &megumin_core::settings::data_dir(),
    )?;
    std::fs::create_dir_all(&path).map_err(anyhow::Error::from)?;
    let path = std::fs::canonicalize(path).map_err(anyhow::Error::from)?;
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(not(any(windows, target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program)
        .arg(path)
        .spawn()
        .map_err(anyhow::Error::from)?;
    Ok(Json(json!({"opened":true})))
}

fn layout_key(area: &str, hash: &str) -> Result<String> {
    ensure!(
        matches!(area, "static" | "dynamic")
            && (hash == "empty"
                || (hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))),
        "无效的布局索引"
    );
    Ok(format!("dock/{area}/{hash}"))
}
pub(super) async fn get_layout(
    State(s): State<App>,
    Path((area, hash)): Path<(String, String)>,
) -> Api {
    Ok(Json(
        s.kernel
            .preferences()
            .layout
            .get(&layout_key(&area, &hash)?)
            .cloned()
            .unwrap_or(Value::Null),
    ))
}
pub(super) async fn put_layout(
    State(s): State<App>,
    Path((area, hash)): Path<(String, String)>,
    Json(layout): Json<Value>,
) -> Api {
    let key = layout_key(&area, &hash)?;
    change(
        &s,
        |p| {
            p.layout.insert(key, layout);
            Ok(())
        },
        None,
    )?;
    Ok(Json(json!({"saved":true})))
}

/// Persist a desktop-initiated report without replacing an existing export.
pub fn save_desktop_export(kernel: &MeguminKernel, name: &str, data: &[u8]) -> Result<PathBuf> {
    use std::io::{ErrorKind, Write};
    ensure!(
        name.len() <= 160
            && name.starts_with(|c: char| c.is_ascii_alphanumeric())
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "无效导出文件名"
    );
    let (stem, ext) = name.rsplit_once('.').context("导出文件缺少扩展名")?;
    ensure!(
        matches!(ext, "json" | "csv" | "har" | "pem" | "log" | "png"),
        "不支持此导出格式"
    );
    let prefix = stem.split('.').next().unwrap_or("").to_ascii_uppercase();
    ensure!(
        !matches!(prefix.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            && !(prefix.len() == 4
                && (prefix.starts_with("COM") || prefix.starts_with("LPT"))
                && prefix.as_bytes()[3].is_ascii_digit()),
        "系统保留文件名"
    );
    ensure!(data.len() <= 32 * 1024 * 1024, "单个导出文件上限为 32 MiB");
    let dir = kernel
        .preferences()
        .storage
        .resolve("exportsDir", &megumin_core::settings::data_dir())?;
    std::fs::create_dir_all(&dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    for counter in 0..10000 {
        let path = dir.join(if counter == 0 {
            name.to_owned()
        } else {
            format!("{stem}-{counter}.{ext}")
        });
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => tmp = err.file,
            Err(err) => return Err(err.error.into()),
        }
    }
    bail!("导出目录中的同名文件过多")
}
