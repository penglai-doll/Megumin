use aes_gcm::{
    AeadCore, Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, OsRng},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use megumin_plugin_api::*;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

// The opt-in local trial build keeps its settings and caches beside the executable.
// Installed builds continue to use the platform directories.
fn portable_profile() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("MEGUMIN_CONFIG_DIR") {
        return Some(dir.into());
    }
    if option_env!("MEGUMIN_PORTABLE").is_some() {
        return Some(std::env::current_exe().ok()?.parent()?.join("Megumin-Data"));
    }
    option_env!("MEGUMIN_LOCAL_TRIAL")?;
    Some(std::env::current_exe().ok()?.parent()?.join("trial-profile"))
}

pub fn data_dir() -> PathBuf {
    if let Some(dir) = portable_profile() {
        return dir.join("data");
    }
    directories::BaseDirs::new().map(|d| d.data_local_dir().join("Megumin/data")).unwrap_or_else(|| std::env::temp_dir().join("Megumin/data"))
}
pub fn config_dir() -> Result<PathBuf> {
    if let Some(p) = portable_profile() {
        return Ok(p);
    }
    let dirs = directories::BaseDirs::new().context("no user configuration directory")?;
    #[cfg(windows)]
    {
        Ok(dirs.config_dir().join("Megumin"))
    }
    #[cfg(not(windows))]
    {
        Ok(std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| dirs.home_dir().join(".config"))
            .join("megumin"))
    }
}
pub fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let parent = path.parent().context("missing parent directory")?;
    fs::create_dir_all(parent)?;
    let mut f = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer_pretty(f.as_file_mut(), value)?;
    f.as_file_mut().write_all(b"\n")?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
struct Document {
    #[serde(flatten)]
    settings: AppSettings,
    #[serde(
        default,
        rename = "protectedApiKey",
        skip_serializing_if = "Option::is_none"
    )]
    secret: Option<String>,
}
pub struct SettingsStore {
    temporary: Option<tempfile::TempDir>,
    dir: PathBuf,
    state: RwLock<Document>,
}
impl SettingsStore {
    pub fn temporary(defaults: AppSettings) -> Result<Self> {
        let dir = tempfile::tempdir()?;
        let mut store = Self::open(dir.path().to_owned(), defaults)?;
        store.temporary = Some(dir);
        Ok(store)
    }
    pub fn open(dir: PathBuf, defaults: AppSettings) -> Result<Self> {
        let path = dir.join("settings.json");
        let state = match fs::read(path) {
            Ok(bytes) => {
                let mut base = json!(defaults);
                fn merge(a: &mut Value, b: Value) {
                    if let (Some(a), Some(b)) = (a.as_object_mut(), b.as_object()) {
                        for (k, v) in b {
                            merge(a.entry(k).or_insert(Value::Null), v.clone())
                        }
                    } else {
                        *a = b;
                    }
                }
                merge(&mut base, serde_json::from_slice(&bytes)?);
                serde_json::from_value::<Document>(base)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Document {
                settings: defaults,
                secret: None,
            },
            Err(e) => return Err(e.into()),
        };
        state.settings.validate()?;
        Ok(Self {
            temporary: None,
            dir,
            state: RwLock::new(state),
        })
    }
    pub fn directory(&self) -> &Path {
        &self.dir
    }
    pub fn get(&self) -> AppSettings {
        self.state.read().settings.clone()
    }
    fn cipher(&self, create: bool) -> Result<Aes256Gcm> {
        let path = self.dir.join(".credential-key");
        if create && !path.exists() {
            fs::create_dir_all(&self.dir)?;
            let mut f = tempfile::NamedTempFile::new_in(&self.dir)?;
            f.write_all(&Aes256Gcm::generate_key(OsRng))?;
            f.as_file().sync_all()?;
            if let Err(e) = f.persist_noclobber(&path)
                && e.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.error.into());
            }
        }
        Aes256Gcm::new_from_slice(&fs::read(path)?)
            .map_err(|_| anyhow!("invalid local credential key"))
    }
    pub fn secret(&self) -> Result<Option<String>> {
        let Some(value) = self.state.read().secret.clone() else {
            return Ok(None);
        };
        let bytes = STANDARD.decode(value)?;
        ensure!(bytes.len() >= 28, "invalid sealed credential");
        let data = self
            .cipher(false)?
            .decrypt(Nonce::from_slice(&bytes[..12]), &bytes[12..])
            .map_err(|_| anyhow!("could not unlock API credential"))?;
        Ok(Some(String::from_utf8(data)?))
    }
    pub fn save(&self, settings: AppSettings, key: Option<&str>) -> Result<()> {
        settings.validate()?;
        let mut guard = self.state.write();
        let secret = match key {
            Some("") => None,
            Some(k) => {
                let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
                let mut bytes = nonce.to_vec();
                bytes.extend(
                    self.cipher(true)?
                        .encrypt(&nonce, k.as_bytes())
                        .map_err(|_| anyhow!("credential encryption failed"))?,
                );
                Some(STANDARD.encode(bytes))
            }
            None if guard.settings.ai.base_url == settings.ai.base_url
                && guard.settings.ai.provider == settings.ai.provider =>
            {
                guard.secret.clone()
            }
            None => None,
        };
        let next = Document { settings, secret };
        atomic_json(&self.dir.join("settings.json"), &next)?;
        *guard = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_migration_and_secret_scope() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("settings.json"),
            br#"{"appearance":{"theme":"light"}}"#,
        )
        .unwrap();
        let open = || SettingsStore::open(dir.path().into(), AppSettings::default()).unwrap();
        let store = open();
        let mut s = store.get();
        assert_eq!(s.appearance.theme, "light");
        s.editor.scale = 115;
        store.save(s.clone(), Some("fixture-mock-key")).unwrap();
        assert!(
            !fs::read_to_string(dir.path().join("settings.json"))
                .unwrap()
                .contains("fixture-mock-key")
        );
        let restarted = open();
        assert_eq!(restarted.get().editor.scale, 115);
        assert_eq!(
            restarted.secret().unwrap().as_deref(),
            Some("fixture-mock-key")
        );
        s.ai.base_url = "http://localhost:9876/v1".into();
        restarted.save(s, None).unwrap();
        assert!(open().secret().unwrap().is_none());
    }
}
