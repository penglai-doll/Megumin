use super::*;
use std::{
    collections::BTreeSet,
    env,
    net::{IpAddr, SocketAddr},
    process::Stdio,
};
use tokio::{
    net::TcpStream,
    process::Command,
    time::{Duration, timeout},
};
pub fn executable(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    }
}
fn release_bundles(root: &Path) -> Vec<PathBuf> {
    let mut candidates = fs::read_dir(root.join("dist/windows"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|v| v.path().join("verified/full/portable/sandbox"))
        .filter_map(|p| {
            Some((
                p.join("sandbox-manifest.json")
                    .metadata()
                    .ok()?
                    .modified()
                    .ok()?,
                p,
            ))
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|a, b| b.cmp(a));
    candidates.into_iter().map(|(_, p)| p).collect()
}
pub fn bundle(c: &ToolContext) -> Option<PathBuf> {
    let mut list = Vec::new();
    if let Some(base) = directories::BaseDirs::new()
        && let Ok(dir) = c
            .settings
            .storage
            .resolve("sandboxDir", &base.data_local_dir().join("Megumin/data"))
    {
        list.push(dir);
    }
    if !c.settings.runtime.sandbox_dir.is_empty() {
        list.push(PathBuf::from(&c.settings.runtime.sandbox_dir))
    }
    if let Some(p) = env::var_os("MEGUMIN_SANDBOX_DIR") {
        list.push(p.into())
    }
    if let Ok(exe) = env::current_exe() {
        list.extend(exe.ancestors().skip(1).take(3).map(|p| p.join("sandbox")))
    }
    if let Some(appdata) = env::var_os("LOCALAPPDATA") {
        let app = PathBuf::from(appdata).join("Megumin");
        list.extend([app.join("sandbox"), app.join("data/sandbox")]);
    }
    if let Some(p) = list.into_iter().find(|p| assets::manifest(p).is_ok()) {
        return Some(p);
    }
    let mut roots = BTreeSet::new();
    if let Ok(exe) = env::current_exe() {
        roots.extend(exe.ancestors().skip(1).map(Path::to_owned));
    }
    if let Ok(cwd) = env::current_dir() {
        roots.extend(cwd.ancestors().map(Path::to_owned));
    }
    roots
        .into_iter()
        .filter(|p| p.join("crates/megumin-emulator/Cargo.toml").is_file())
        .flat_map(|root| release_bundles(&root))
        .find(|p| assets::manifest(p).is_ok())
}
pub fn sdk(c: &ToolContext, full: bool) -> Option<PathBuf> {
    let mut list = vec![];
    if full && let Some(b) = bundle(c) {
        list.push(b.join("sdk"))
    }
    if !c.settings.runtime.sdk_path.is_empty() {
        list.push(PathBuf::from(&c.settings.runtime.sdk_path))
    }
    for var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(p) = env::var_os(var) {
            list.push(p.into())
        }
    }
    if let Some(p) = env::var_os("LOCALAPPDATA") {
        list.push(PathBuf::from(p).join("Android/Sdk"))
    }
    if let Some(home) = directories::BaseDirs::new() {
        list.extend(["Android/Sdk", "Library/Android/sdk"].map(|p| home.home_dir().join(p)))
    }
    if let Some(b) = bundle(c) {
        list.push(b.join("sdk"))
    }
    list.into_iter()
        .find(|p| p.join("emulator").join(executable("emulator")).is_file())
}
pub fn adb(c: &ToolContext) -> Result<PathBuf> {
    let named = &c.settings.runtime.adb_path;
    if !named.is_empty() {
        let p = PathBuf::from(named);
        ensure!(p.is_file(), "configured adb unavailable");
        return Ok(p);
    }
    if let Some(p) = sdk(c, false)
        .map(|p| p.join("platform-tools").join(executable("adb")))
        .filter(|p| p.is_file())
    {
        return Ok(p);
    }
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .map(|p| p.join(executable("adb")))
        .find(|p| p.is_file())
        .context("configure Android SDK or ADB in settings")
}
pub fn avd_dirs() -> Vec<PathBuf> {
    let mut v = vec![];
    if let Some(p) = env::var_os("ANDROID_AVD_HOME") {
        v.push(p.into())
    }
    if let Some(p) = env::var_os("ANDROID_USER_HOME") {
        v.push(PathBuf::from(p).join("avd"))
    }
    if let Some(p) = directories::BaseDirs::new() {
        v.push(p.home_dir().join(".android/avd"))
    }
    v
}
pub fn names(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            (p.extension()?.to_str()? == "ini")
                .then(|| p.file_stem()?.to_str().map(str::to_owned))
                .flatten()
        })
        .collect()
}
pub fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|x| x.is_ascii_alphanumeric() || b"_-.".contains(&x))
        && !s.starts_with(['-', '.'])
}
pub fn local_addr(s: &str) -> Result<SocketAddr> {
    let a = s.parse::<SocketAddr>()?;
    ensure!(
        a.ip().is_loopback() && a.port() != 0,
        "a loopback emulator address is required"
    );
    Ok(a)
}
fn candidates(c: &ToolContext) -> Vec<(String, SocketAddr)> {
    let mut addresses = vec![];
    for (kind, ports) in [
        ("AVD / 雷电", &[5555, 5557, 5559, 5561][..]),
        ("MuMu", &[16384, 16416, 7555][..]),
        ("夜神", &[62001, 62025][..]),
        ("Genymotion", &[5556][..]),
    ] {
        for &port in ports {
            addresses.push((
                kind.into(),
                SocketAddr::new(IpAddr::from([127, 0, 0, 1]), port),
            ))
        }
    }
    for s in &c.settings.runtime.devices {
        if let Ok(addr) = local_addr(s)
            && !addresses.iter().any(|(_, a)| *a == addr)
        {
            addresses.push(("配置的设备".into(), addr))
        }
    }
    addresses
}
pub async fn detect(c: &ToolContext) -> Value {
    let mut profiles = BTreeSet::new();
    for dir in avd_dirs() {
        profiles.extend(names(&dir))
    }
    if let Some(b) = bundle(c)
        && b.join("profiles/Megumin-Lab.avd/config.ini").is_file()
    {
        profiles.insert("Megumin-Lab".into());
    }
    let ports =
        futures_util::future::join_all(candidates(c).into_iter().map(|(kind, addr)| async move {
            timeout(Duration::from_millis(180), TcpStream::connect(addr))
                .await
                .ok()?
                .ok()?;
            Some(json!({"family":kind,"address":addr,"state":"listening"}))
        }))
        .await
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let (devices, adb_error) = match megumin_dynamic::adb::AdbClient::default().devices().await {
        Ok(v) => (v, None),
        Err(e) => (vec![], Some(e.to_string())),
    };
    let detected_sdk = sdk(c, false);
    let detected_adb = adb(c).ok();
    let detected_sandbox = bundle(c);
    json!({
        "profiles": profiles,
        "endpoints": ports,
        "devices": devices,
        "adbError": adb_error,
        "sdk": detected_sdk,
        "sdkPath": detected_sdk,
        "adbPath": detected_adb,
        "sandboxDir": detected_sandbox,
        "avdHomes": avd_dirs(),
        "bundled": detected_sandbox.is_some()
    })
}
pub fn command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}
pub(super) async fn output_with_timeout(mut cmd: Command, seconds: u64, operation: &str) -> Result<String> {
    use tokio::io::{AsyncRead, AsyncReadExt};
    async fn bounded(pipe: impl AsyncRead + Unpin) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        pipe.take((4 << 20) + 1).read_to_end(&mut bytes).await?;
        ensure!(bytes.len() <= 4 << 20, "Android 工具输出超过 4 MiB");
        Ok(bytes)
    }
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("无法启动 Android 工具 {operation}，请检查 SDK 路径"))?;
    let stdout = child.stdout.take().context("无法读取 Android 工具输出")?;
    let stderr = child
        .stderr
        .take()
        .context("无法读取 Android 工具错误信息")?;
    let collect = async {
        let (data, err) = tokio::try_join!(bounded(stdout), bounded(stderr))?;
        Ok::<_, anyhow::Error>((child.wait().await?, data, err))
    };
    let result = timeout(Duration::from_secs(seconds), collect)
        .await
        .with_context(|| format!("Android 工具 {operation} 等待 {seconds} 秒后超时"))
        .and_then(|r| r);
    let (status, stdout, stderr) = match result {
        Ok(v) => v,
        Err(e) => {
            let _ = child.kill().await;
            return Err(e);
        }
    };
    let data = String::from_utf8_lossy(&stdout).trim().to_owned();
    let err = String::from_utf8_lossy(&stderr);
    ensure!(
        status.success()
            && !data
                .lines()
                .any(|l| l.starts_with("KO:") || l.starts_with("error:")),
        "Android 工具 {operation} 执行失败：{} {}",
        data.chars().take(400).collect::<String>(),
        err.trim().chars().take(400).collect::<String>()
    );
    Ok(data)
}
pub async fn adbcmd(c: &ToolContext, serial: Option<&str>, args: &[&str]) -> Result<String> {
    let mut cmd = command(&adb(c)?);
    if preflight::is_pinned(c) {
        // Use the same loopback endpoint as the server's AdbClient, even if
        // an unrelated Android tool configured an ADB_SERVER_SOCKET override.
        cmd.env_remove("ADB_SERVER_SOCKET")
            .env_remove("ANDROID_ADB_SERVER_ADDRESS")
            .env_remove("ANDROID_SERIAL")
            .args(["-P", &instance::endpoint().port().to_string()]);
    }
    if let Some(serial) = serial {
        ensure!(
            megumin_dynamic::screen::local_device(serial),
            "invalid ADB device serial"
        );
        cmd.args(["-s", serial]);
    }
    cmd.args(args);
    let operation = args.first().copied().unwrap_or("adb");
    let seconds = match operation {
        "install" | "push" => 120,
        "emu" if args.get(2) == Some(&"snapshot") => 90,
        _ => 30,
    };
    output_with_timeout(cmd, seconds, operation).await
}

#[test]
fn finds_versioned_portable_sandbox_and_ignores_unverified_tree() -> Result<()> {
    let root = tempfile::tempdir()?;
    let portable = root
        .path()
        .join("dist/windows/test-release/verified/full/portable/sandbox");
    fs::create_dir_all(&portable)?;
    fs::write(
        portable.join("sandbox-manifest.json"),
        br#"{"schemaVersion":1,"components":[],"files":[]}"#,
    )?;
    fs::create_dir_all(
        root.path()
            .join("dist/windows/staging/full/portable/sandbox"),
    )?;
    assert_eq!(release_bundles(root.path()), vec![portable.clone()]);
    assert!(assets::manifest(&portable).is_ok());
    assert!((5580..=5680).contains(&free_console(true)?) && free_console(true)? % 2 == 0);
    fs::create_dir_all(portable.join("profiles/Megumin-Lab.avd"))?;
    fs::create_dir_all(portable.join("sdk/image"))?;
    fs::write(
        portable.join("profiles/Megumin-Lab.avd/config.ini"),
        "abi.type=x86_64\nimage.sysdir.1=image",
    )?;
    fs::write(
        portable.join("sdk/image/build.prop"),
        "ro.product.cpu.abilist=x86_64,arm64-v8a",
    )?;
    let (abi, abis) = image_abis(&portable);
    assert_eq!(abi.as_deref(), Some("x86_64"));
    assert_eq!(abis, ["x86_64", "arm64-v8a"]);
    Ok(())
}
