use megumin_plugin_api::*;
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};
pub(super) struct RizinBackend(Option<PathBuf>);
fn command(va: u64, explicit: bool) -> String {
    if explicit {
        format!("af @ 0x{va:x}; pdgj @ 0x{va:x}")
    } else {
        format!("s 0x{va:x}; af; pdgj")
    }
}
impl RizinBackend {
    pub fn find(settings: &AppSettings) -> Self {
        let base = directories::BaseDirs::new()
            .map(|d| d.data_local_dir().join("Megumin/data"))
            .unwrap_or_default();
        let plugins = settings
            .storage
            .resolve("pluginsDir", &base)
            .unwrap_or_else(|_| base.join("plugins"));
        let mut roots = vec![];
        if let Ok(exe) = std::env::current_exe() {
            for dir in exe.ancestors().skip(1).take(3) {
                roots.push(dir.join("sandbox/engines/rizin"));
                roots.push(dir.join("engines/rizin"));
            }
        }
        if !settings.runtime.sandbox_dir.is_empty() {
            roots.push(PathBuf::from(&settings.runtime.sandbox_dir).join("engines/rizin"));
        }
        if !settings.storage.sandbox_dir.is_empty() {
            roots.push(PathBuf::from(&settings.storage.sandbox_dir).join("engines/rizin"));
        }
        roots.push(plugins.join("engines/rizin"));
        #[cfg(all(debug_assertions, windows))]
        roots.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../dist/windows/v0.3.0/verified/full/portable/sandbox/engines/rizin"),
        );
        type Discovery = (Vec<PathBuf>, std::time::Instant, Option<PathBuf>);
        static LAST: std::sync::Mutex<Option<Discovery>> = std::sync::Mutex::new(None);
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((paths, stamp, path)) = last.as_ref()
            && paths == &roots
            && stamp.elapsed() < Duration::from_secs(3)
        {
            return Self(path.clone());
        }
        let engine = Self::from_roots(roots.clone());
        *last = Some((roots, std::time::Instant::now(), engine.0.clone()));
        engine
    }
    fn from_roots(roots: Vec<PathBuf>) -> Self {
        Self(
            roots
                .into_iter()
                .map(|r| r.join(if cfg!(windows) { "rizin.exe" } else { "rizin" }))
                .find(|p| p.is_file()),
        )
    }
    pub fn available(&self) -> bool {
        self.0.is_some()
    }
    pub async fn function(&self, lib: &crate::cache::Library, va: u64) -> Result<Value> {
        let exe = self
            .0
            .as_ref()
            .context("未安装 Rizin 增强引擎，已显示汇编和骨架伪 C")?;
        if let Some((_, v)) = lib.code.read().iter().find(|(address, _)| *address == va) {
            return Ok(v.clone());
        }
        static WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let _slot = WORKERS
            .try_acquire()
            .context("增强引擎正在处理其他函数，请稍后重试")?;
        let file = lib.file().await?;
        let value = tokio::time::timeout(Duration::from_secs(30), async {
            match Self::query(exe, file, command(va, false)).await {
                Ok(v) => Ok(v),
                Err(_) => Self::query(exe, file, command(va, true)).await,
            }
        })
        .await
        .context("增强引擎超过 30 秒，已保留汇编和骨架伪 C")??;
        if value.to_string().len() <= 256 * 1024 {
            let mut cache = lib.code.write();
            cache.push_front((va, value.clone()));
            cache.truncate(64);
        }
        Ok(value)
    }
    fn process(exe: &std::path::Path, file: &std::path::Path, command: &str) -> Result<Command> {
        let root = exe.parent().context("无效的引擎目录")?;
        let mut process = Command::new(exe);
        #[cfg(windows)]
        process.creation_flags(0x08000000);
        process
            .current_dir(root)
            .env(
                "SLEIGHHOME",
                root.join("lib/rizin/plugins/rz_ghidra_sleigh"),
            )
            .env(
                "GHIDRA_SLEIGHHOME",
                root.join("lib/rizin/plugins/rz_ghidra_sleigh"),
            )
            .args([
                "-N",
                "-q",
                "-e",
                "scr.color=0",
                "-e",
                "bin.relocs.apply=true",
                "-e",
                "anal.vars=true",
                "-c",
                command,
            ])
            .arg(file)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        Ok(process)
    }
    async fn query(
        exe: &std::path::Path,
        file: &std::path::Path,
        command: String,
    ) -> Result<Value> {
        let mut child = Self::process(exe, file, &command)?
            .spawn()
            .context("无法启动 Rizin，请检查引擎目录")?;
        let stdout = child.stdout.take().context("无法读取引擎输出")?;

        let mut buf = Vec::new();
        stdout
            .take(16 * 1024 * 1024 + 1)
            .read_to_end(&mut buf)
            .await?;
        ensure!(buf.len() <= 16 * 1024 * 1024, "引擎响应超过 16 MiB");
        ensure!(child.wait().await?.success(), "增强引擎退出异常");
        let json = buf
            .iter()
            .position(|b| matches!(b, b'[' | b'{'))
            .context("引擎没有返回 JSON")?;
        let value: Value = serde_json::from_slice(&buf[json..]).context("Rizin 未返回有效伪 C")?;
        ensure!(
            value["code"].as_str().is_some_and(|s| !s.trim().is_empty()),
            "Rizin 未能恢复此函数的伪 C"
        );
        Ok(value)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_requested_function_is_analyzed() {
        for (explicit, expected) in [
            (false, "s 0x1234; af; pdgj"),
            (true, "af @ 0x1234; pdgj @ 0x1234"),
        ] {
            let cmd = command(0x1234, explicit);
            let proc =
                RizinBackend::process("bin/rizin".as_ref(), "sample.so".as_ref(), &cmd).unwrap();
            let args: Vec<_> = proc
                .as_std()
                .get_args()
                .map(|v| v.to_str().unwrap())
                .collect();
            assert_eq!(
                args,
                [
                    "-N",
                    "-q",
                    "-e",
                    "scr.color=0",
                    "-e",
                    "bin.relocs.apply=true",
                    "-e",
                    "anal.vars=true",
                    "-c",
                    expected,
                    "sample.so"
                ]
            );
        }
    }
    #[test]
    fn discovers_engine_in_order() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("engines/rizin");
        std::fs::create_dir_all(&root).unwrap();
        let exe = root.join(if cfg!(windows) { "rizin.exe" } else { "rizin" });
        std::fs::write(&exe, []).unwrap();
        assert_eq!(
            RizinBackend::from_roots(vec![tmp.path().join("missing"), root]).0,
            Some(exe)
        );
    }
}
