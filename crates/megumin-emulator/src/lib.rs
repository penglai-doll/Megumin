//! Local Android development devices and portable, independently verified sandbox profiles.
mod assets;
mod discover;
mod instance;
pub mod pointer;
mod preflight;
#[cfg(windows)]
mod job;
use discover::*;
use megumin_plugin_api::*;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
};
const ID: &str = "plugin.emulator";
pub struct Emulator {
    state: PathBuf,
    change: tokio::sync::Mutex<()>,
    owned: tokio::sync::Mutex<std::collections::BTreeMap<String, OwnedGuest>>,
    last_lab_headless: std::sync::atomic::AtomicBool,
}
struct OwnedGuest {
    child: tokio::process::Child,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
    proxy: Option<String>,
    token: String,
    instance_id: String,
    contact: Arc<tokio::sync::Mutex<()>>,
    endpoint: std::net::SocketAddr,
    preset: Option<PathBuf>,
}
impl Emulator {
    pub fn new(state: PathBuf) -> Self {
        Self {
            state,
            change: Default::default(),
            owned: Default::default(),
            last_lab_headless: Default::default(),
        }
    }
}
#[cfg(windows)]
fn available(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut bytes = 0;
    // The buffer is zero-terminated and the output belongs to this call.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut bytes,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(bytes)
}
#[cfg(unix)]
fn available(path: &Path) -> Option<u64> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let s = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat = std::mem::MaybeUninit::uninit();
    // POSIX initializes statvfs only on successful return.
    if unsafe { libc::statvfs(s.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return None;
    }
    let r = unsafe { stat.assume_init() };
    Some((r.f_bavail as u64).saturating_mul(r.f_frsize as u64))
}
fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("missing parent")?)?;
    f.write_all(data)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
fn profile_home(state: &Path, base: &Path) -> Result<PathBuf> {
    let home = state.join("sandbox/avd");
    let dir = home.join("Megumin-Lab.avd");
    fs::create_dir_all(&dir)?;
    let template = assets::verified_file(base, "profiles/Megumin-Lab.avd/config.ini")?;
    if !dir.join("config.ini").exists() {
        atomic(&dir.join("config.ini"), &fs::read(template)?)?
    }
    let target = preflight::android_target(base).unwrap_or_else(|_| "android-30".to_owned());
    atomic(
        &home.join("Megumin-Lab.ini"),
        format!(
            "avd.ini.encoding=UTF-8\npath={}\ntarget={target}\n",
            dir.display()
        )
        .as_bytes(),
    )?;
    Ok(home)
}
fn sync_hardware(path: &Path, runtime: &RuntimeSettings) -> Result<()> {
    let old = fs::read_to_string(path).context("无法读取模拟器硬件配置")?;
    let mut lines: Vec<_> = old
        .lines()
        .filter(|line| {
            !line
                .split_once('=')
                .is_some_and(|(k, _)| matches!(k.trim(), "hw.cpu.ncore" | "hw.ramSize"))
        })
        .map(str::to_owned)
        .collect();
    lines.push(format!("hw.cpu.ncore={}", runtime.emulator_cores));
    lines.push(format!("hw.ramSize={}", runtime.emulator_memory_mb));
    let new = lines.join("\n") + "\n";
    if new != old {
        atomic(path, new.as_bytes())?;
    }
    Ok(())
}
fn same_certificate(copy: &str, expected: &str) -> bool {
    fn body(pem: &str) -> Option<String> {
        let mut lines = pem.lines().map(str::trim);
        lines.find(|line| *line == "-----BEGIN CERTIFICATE-----")?;
        let mut b64 = String::new();
        for line in lines {
            if line == "-----END CERTIFICATE-----" {
                return (!b64.is_empty()).then_some(b64);
            }
            if !line.bytes().all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c)) {
                return None;
            }
            b64.push_str(line);
        }
        None
    }
    body(expected).is_some_and(|reference| body(copy).as_ref() == Some(&reference))
}

/// Reports visible matching certificates. Unreadable stores stay unknown.
pub async fn certificate_trust(
    c: &ToolContext,
    device: &str,
    pem: &str,
    hash: &str,
) -> (Option<bool>, Option<bool>) {
    if hash.len() != 8 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return (None, None);
    }
    async fn contains(
        c: &ToolContext,
        device: &str,
        dir: &str,
        pem: &str,
        hash: &str,
    ) -> Option<bool> {
        let parent = dir.rsplit_once('/')?.0;
        let ls = format!(
            "if test -d {dir}; then ls -1 {dir}; elif test -x {parent} && ! test -e {dir}; then exit 0; else exit 1; fi"
        );
        let output = adbcmd(c, Some(device), &["shell", &ls]).await.ok()?;
        for entry in output.lines().map(str::trim).filter(|s| {
            s.split_once('.').is_some_and(|(h, n)| {
                h == hash && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())
            })
        }) {
            let path = format!("{dir}/{entry}");
            let contents = adbcmd(c, Some(device), &["shell", "cat", &path])
                .await
                .ok()?;
            if same_certificate(&contents, pem) {
                return Some(true);
            }
        }
        Some(false)
    }
    let sdk = adbcmd(
        c,
        Some(device),
        &["shell", "getprop", "ro.build.version.sdk"],
    )
    .await
    .ok()
    .and_then(|v| v.parse::<u32>().ok());
    let sys = async {
        let dir = if sdk? >= 34 {
            "/apex/com.android.conscrypt/cacerts"
        } else {
            "/system/etc/security/cacerts"
        };
        contains(c, device, dir, pem, hash).await
    };
    let user = async {
        let id = adbcmd(c, Some(device), &["shell", "am", "get-current-user"])
            .await
            .ok()?
            .parse::<u32>()
            .ok()?;
        let added = format!("/data/misc/user/{id}/cacerts-added");
        let removed = format!("/data/misc/user/{id}/cacerts-removed");
        Some(tokio::join!(
            contains(c, device, &added, pem, hash),
            contains(c, device, &removed, pem, hash)
        ))
    };
    let (system, overrides) = tokio::join!(sys, user);
    let (added, removed) = overrides.unwrap_or_default();
    let effective = match system {
        Some(true) => removed.map(|v| !v),
        other => other,
    };
    (effective, added)
}

async fn ensure_root_shell(c: &ToolContext, device: &str) -> Option<bool> {
    if adbcmd(c, Some(device), &["shell", "id", "-u"])
        .await
        .is_ok_and(|u| u.trim() == "0")
    {
        return Some(true);
    }
    let debuggable = adbcmd(c, Some(device), &["shell", "getprop", "ro.debuggable"])
        .await
        .ok()
        .is_some_and(|v| v.trim() == "1");
    if debuggable {
        let _ = adbcmd(c, Some(device), &["root"]).await;
        for _ in 0..20 {
            if adbcmd(c, Some(device), &["shell", "id", "-u"])
                .await
                .is_ok_and(|u| u.trim() == "0")
            {
                return Some(true);
            }
            if let Some(port) = device
                .strip_prefix("emulator-")
                .and_then(|s| s.parse::<u16>().ok())
            {
                let _ = megumin_dynamic::adb::AdbClient::default()
                    .register_emulator(port)
                    .await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
    }
    if adbcmd(c, Some(device), &["shell", "su", "-c", "id -u"])
        .await
        .is_ok_and(|u| u.trim() == "0")
    {
        return Some(false);
    }
    None
}

async fn run_root_shell(
    c: &ToolContext,
    device: &str,
    adbd_is_root: bool,
    script: &str,
) -> Result<String> {
    if adbd_is_root {
        adbcmd(c, Some(device), &["shell", script]).await
    } else {
        let quoted = script.replace('\'', "'\"'\"'");
        adbcmd(c, Some(device), &["shell", &format!("su -c '{quoted}'")]).await
    }
}

/// Automatically installs the Megumin CA into the Android System CA store via in-memory tmpfs
/// whenever Root/userdebug is available, falling back smoothly to user-confirmed CA import on
/// non-rooted devices.
pub async fn stage_user_ca(c: &ToolContext, device: &str, pem: &str, hash: &str) -> Result<Value> {
    let sdk = adbcmd(
        c,
        Some(device),
        &["shell", "getprop", "ro.build.version.sdk"],
    )
    .await
    .ok()
    .and_then(|s| s.trim().parse::<u32>().ok());
    ensure!(
        hash.len() == 8 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效证书摘要"
    );
    let is_apex = sdk.is_some_and(|n| n >= 34);
    let store = if is_apex {
        "/apex/com.android.conscrypt/cacerts"
    } else {
        "/system/etc/security/cacerts"
    };
    let (system, user) = certificate_trust(c, device, pem, hash).await;
    if system == Some(true) {
        let first = format!("{store}/{hash}.0");
        let path = adbcmd(c, Some(device), &["shell", "cat", &first])
            .await
            .ok()
            .filter(|v| same_certificate(v, pem))
            .map(|_| first);
        return Ok(
            json!({"installedSystem":true,"path":path,"hash":hash,"store":store,"androidSdk":sdk,"message":"系统级 CA 证书已就绪，HTTPS 抓包可直接解密"}),
        );
    }

    // Attempt zero-click in-memory tmpfs System CA installation when root/userdebug is available.
    if let Some(adbd_is_root) = ensure_root_shell(c, device).await {
        let staged = format!("/data/local/tmp/megumin-ca-{hash}.0");
        let mut cert = tempfile::Builder::new().suffix(".0").tempfile()?;
        cert.write_all(pem.as_bytes())?;
        cert.flush()?;
        if adbcmd(
            c,
            Some(device),
            &[
                "push",
                cert.path().to_str().context("证书路径编码无效")?,
                &staged,
            ],
        )
        .await
        .is_ok()
        {
            let apex_propagate = if is_apex {
                format!(
                    "; if command -v nsenter >/dev/null 2>&1; then \
                    for p in $(pidof zygote zygote64 system_server 2>/dev/null); do \
                    nsenter --mount=/proc/$p/ns/mnt -- mount --bind {store} {store} 2>/dev/null || true; \
                    done; fi"
                )
            } else {
                String::new()
            };
            let mount_script = format!(
                "set -e; \
                TMP=/data/local/tmp/megumin-cacerts-stage; \
                rm -rf \"$TMP\" && mkdir -p \"$TMP\"; \
                cp -a {store}/. \"$TMP/\"; \
                cp {staged} \"$TMP/{hash}.0\"; \
                chmod 644 \"$TMP/{hash}.0\"; \
                mount -t tmpfs tmpfs {store}; \
                cp -a \"$TMP/.\" {store}/; \
                chown -R root:root {store} 2>/dev/null || chown -R 0:0 {store} 2>/dev/null || true; \
                chmod 755 {store}; \
                chmod 644 {store}/* 2>/dev/null || true; \
                chcon -R u:object_r:system_file:s0 {store} 2>/dev/null || true; \
                rm -f /data/misc/user/0/cacerts-removed/{hash}.0 2>/dev/null || true; \
                rm -rf \"$TMP\" {staged}{apex_propagate}"
            );
            if run_root_shell(c, device, adbd_is_root, &mount_script)
                .await
                .is_ok()
            {
                let installed_path = format!("{store}/{hash}.0");
                let verified = adbcmd(c, Some(device), &["shell", "cat", &installed_path])
                    .await
                    .ok()
                    .is_some_and(|v| same_certificate(&v, pem));
                if verified {
                    return Ok(json!({
                        "installedSystem": true,
                        "path": installed_path,
                        "hash": hash,
                        "store": store,
                        "androidSdk": sdk,
                        "method": "tmpfs_system_ca",
                        "message": "已自动安装为系统级 CA 证书（无需手动操作，所有应用 HTTPS 抓包即刻生效）"
                    }));
                }
            }
        }
    }

    if user == Some(true) {
        return Ok(
            json!({"installedSystem":false,"installedUser":true,"hash":hash,"message":"已检测到当前用户信任库中的 Megumin CA 证书"}),
        );
    }
    let path = "/sdcard/Download/megumin-debug-ca.crt";
    let mut cert = tempfile::Builder::new().suffix(".crt").tempfile()?;
    cert.write_all(pem.as_bytes())?;
    cert.flush()?;
    adbcmd(
        c,
        Some(device),
        &[
            "push",
            cert.path().to_str().context("证书路径编码无效")?,
            path,
        ],
    )
    .await?;
    let copy = adbcmd(c, Some(device), &["shell", "cat", path]).await?;
    ensure!(same_certificate(&copy, pem), "设备上的证书内容校验失败");
    let open = adbcmd(
        c,
        Some(device),
        &[
            "shell",
            "am",
            "start",
            "-a",
            "android.settings.SECURITY_SETTINGS",
        ],
    )
    .await;
    let opened = open.is_ok_and(|out| !out.contains("Error") && !out.contains("Exception"));
    let message = if opened {
        "当前设备未获 Root，已自动打开安全设置，请选择安装 CA 证书并选取 Download/megumin-debug-ca.crt"
    } else {
        "当前设备未获 Root，证书已复制到 Download/megumin-debug-ca.crt，请前往系统安全设置安装 CA 证书"
    };
    Ok(
        json!({"installedSystem":false,"hash":hash,"copied":path,"androidSdk":sdk,"settingsOpened":opened,"message":message}),
    )
}
async fn avd_name(c: &ToolContext, serial: &str) -> Result<String> {
    let name = adbcmd(c, Some(serial), &["emu", "avd", "name"]).await?;
    let first = name.lines().next().unwrap_or("").trim();
    ensure!(valid_name(first), "unrecognized AVD");
    Ok(first.into())
}
async fn guest_ready(c: &ToolContext, serial: &str, port: u16, attempts: usize) -> bool {
    let wait = async {
        for _ in 0..attempts {
            if adbcmd(c, Some(serial), &["shell", "getprop", "sys.boot_completed"])
                .await
                .is_ok_and(|v| v == "1")
            {
                return true;
            }
            let _ = megumin_dynamic::adb::AdbClient::default()
                .register_emulator(port)
                .await;
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        }
        false
    };
    tokio::time::timeout(
        std::time::Duration::from_secs((attempts as u64).max(5)),
        wait,
    )
    .await
    .unwrap_or(false)
}
async fn verified_guest(c: &ToolContext, serial: &str) -> Result<()> {
    ensure!(
        avd_name(c, serial).await? == "Megumin-Lab",
        "this operation requires the MEGUMIN sandbox"
    );
    let props = adbcmd(c, Some(serial), &["shell", "getprop", "ro.kernel.qemu"]).await?;
    ensure!(props == "1", "not an Android Emulator");
    Ok(())
}
fn image_abis(base: &Path) -> (Option<String>, Vec<String>) {
    let config =
        fs::read_to_string(base.join("profiles/Megumin-Lab.avd/config.ini")).unwrap_or_default();
    let prop = |s: &str, key: &str| {
        s.lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim().to_owned())
    };
    let abi = prop(&config, "abi.type");
    let sdk = base.join("sdk");
    let properties = prop(&config, "image.sysdir.1")
        .and_then(|s| {
            let path = PathBuf::from(s);
            if !path
                .components()
                .all(|p| matches!(p, std::path::Component::Normal(_)))
            {
                return None;
            }
            fs::read_to_string(sdk.join(path).join("build.prop")).ok()
        })
        .unwrap_or_default();
    let abis = prop(&properties, "ro.product.cpu.abilist")
        .or_else(|| prop(&properties, "ro.system.product.cpu.abilist"))
        .map(|s| s.split(',').map(str::to_owned).collect())
        .unwrap_or_default();
    (abi, abis)
}
fn snapshot_marker(path: &Path) -> Result<Option<String>> {
    Ok(match fs::read_to_string(path) {
        Ok(value) => {
            let token = value
                .strip_prefix("/data/local/tmp/megumin_snapshot_")
                .context("invalid snapshot marker")?;
            ensure!(
                token.len() == 32 && token.bytes().all(|c| c.is_ascii_hexdigit()),
                "invalid snapshot marker"
            );
            Some(value)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    })
}
fn ready_snapshot(state: &Path) -> bool {
    state
        .join("sandbox/avd/Megumin-Lab.avd/snapshots/Megumin-Ready/snapshot.pb")
        .is_file()
}
async fn status(state: &Path, c: &ToolContext, serial: Option<&str>) -> Result<Value> {
    let base = bundle(c);
    let catalog = base.as_ref().map(|p| assets::manifest(p)).transpose();
    let catalog_error = catalog.as_ref().err().map(ToString::to_string);
    let (abi, abis) = base.as_deref().map(image_abis).unwrap_or_default();
    let mut out = json!({"bundle":base,"bundled":base.is_some(),"sandboxDir":base,"readySnapshot":ready_snapshot(state),"abi":abi,"abilist":abis,"profile":"Megumin-Lab","components":catalog.ok().flatten().map(|m|m.components).unwrap_or_default(),"catalogError":catalog_error,"device":null});
    if let Some(serial) = serial {
        ensure!(
            megumin_dynamic::screen::local_device(serial),
            "无效设备序列号"
        );
        let uid = match adbcmd(c, Some(serial), &["shell", "id", "-u"]).await {
            Ok(uid) => uid,
            Err(e) => {
                out["device"] = json!({"serial":serial,"booted":null,"abi":null,"abilist":null,"debuggable":null,
                    "adbRoot":null,"caSystemTrusted":null,"caUserTrusted":null,"fridaPid":null,"fridaBinaryStaged":null,
                    "hostFridaVersion":megumin_dynamic::frameworks::host_frida().await.1,"magiskVersion":null,"lsposedRunning":null,
                    "lsposedDirectoryVisible":null,"httpProxy":null,"adbForward27042":null,"error":format!("{e:#}")});
                return Ok(out);
            }
        };
        out["profile"] = if serial.starts_with("emulator-") {
            json!(avd_name(c, serial).await.ok())
        } else {
            Value::Null
        };
        let read = |cmd: &'static str| async move {
            adbcmd(c, Some(serial), &["shell", cmd])
                .await
                .ok()
                .unwrap_or_default()
        };
        let (boot, abi, debug, magisk, lsposed, frida, cert) = tokio::join!(
            read("getprop sys.boot_completed"),
            read("getprop ro.product.cpu.abi"),
            read("getprop ro.debuggable"),
            read("magisk -v 2>/dev/null"),
            read("test -d /data/adb/modules/zygisk_lsposed && echo present"),
            read("pidof frida-server megumin-frida-server"),
            read("ls /data/misc/user/0/cacerts-added 2>/dev/null")
        );
        let (abis, proxy, staged, lspd, (_, host_version), forward) = tokio::join!(
            read("getprop ro.product.cpu.abilist"),
            read("settings get global http_proxy"),
            read(megumin_dynamic::frameworks::FRIDA_STAGED_QUERY),
            read("pidof lspd"),
            megumin_dynamic::frameworks::host_frida(),
            async {
                megumin_dynamic::adb::AdbClient::default()
                    .forward_27042(serial)
                    .await
                    .ok()
            }
        );
        let trust = if let Some(plugin) = c
            .hooks
            .iter()
            .find(|p| p.manifest().id == "plugin.dynamic-traffic")
        {
            plugin
                .invoke_tool("traffic.diagnose", json!({"deviceId":serial}), c)
                .await
                .unwrap_or_default()
        } else {
            Value::Null
        };
        out["device"] = json!({"serial":serial,"abilist":abis.split(',').filter(|s|!s.is_empty()).collect::<Vec<_>>(),
            "caSystemTrusted":trust["caSystemTrusted"],"caUserTrusted":trust["caUserTrusted"],"fridaBinaryStaged":match staged.as_str() {"yes"=>Some(true),"no"=>Some(false),_=>None},
            "httpProxy":proxy,"adbForward27042":forward,"hostFridaVersion":host_version,"lsposedRunning":lspd.split_whitespace().any(|s|s.parse::<u32>().is_ok()),"booted":boot=="1","abi":abi,"debuggable":debug=="1","adbRoot":uid=="0","magiskVersion":magisk,"lsposedDirectoryVisible":lsposed=="present","fridaPid":frida,"userCertificateFiles":cert.lines().collect::<Vec<_>>()})
    }
    Ok(out)
}
async fn prepare_ca(c: &ToolContext, device: &str) -> Result<Value> {
    let traffic = c
        .hooks
        .iter()
        .find(|p| p.manifest().id == "plugin.dynamic-traffic")
        .context("请先启用流量插件")?;
    traffic
        .invoke_tool("traffic.install_ca_device", json!({"deviceId":device}), c)
        .await
}
async fn setup_sandbox(emulator: &Emulator, c: &ToolContext, device: &str) -> Result<Value> {
    let token = emulator
        .owned
        .lock()
        .await
        .get_mut(device)
        .and_then(|g| matches!(g.child.try_wait(), Ok(None)).then(|| g.token.clone()));
    let owned = if let Some(t) = token {
        adbcmd(c, Some(device), &["shell", "getprop", "qemu.megumin.owner"])
            .await
            .is_ok_and(|value| value == t)
            && verified_guest(c, device).await.is_ok()
    } else {
        false
    };
    let mut checks = status(&emulator.state, c, Some(device)).await?;
    if let Some(e) = checks["device"]["error"].as_str() {
        bail!("{e}");
    }
    let mut steps = Vec::new();
    let mut root = checks["device"]["adbRoot"] == true;
    if !root && checks["device"]["debuggable"] == true {
        let result = emulator
            .provision(c, &json!({"deviceId":device,"component":"adbRoot"}))
            .await;
        root = result.as_ref().is_ok_and(|v| v["active"] == true);
        steps.push(json!({
            "id": "adbRoot",
            "label": "自动启用 ADB Root 权限",
            "ok": root,
            "detail": result.as_ref().ok().and_then(|v| v["message"].as_str()).map(str::to_owned).or_else(|| result.err().map(|e| e.to_string()))
        }));
        if root {
            checks = status(&emulator.state, c, Some(device)).await?;
        }
    } else {
        steps.push(json!({
            "id": "adbRoot",
            "label": "检查设备 Root 权限",
            "ok": root,
            "skipped": !root,
            "detail": if root { "ADB 已具有 Root 权限" } else { "当前设备为非 Root 模式" }
        }));
    }

    let guest = checks["device"].clone();
    let sys_trusted = guest["caSystemTrusted"] == true;
    let (trusted, installed_system, user_action, detail) = if sys_trusted {
        (true, true, false, json!("系统级 CA 证书已就绪"))
    } else {
        match prepare_ca(c, device).await {
            Ok(v) => {
                let sys = v["installedSystem"] == true;
                let usr = v["installedUser"] == true;
                (sys || usr, sys, !sys && v["copied"].is_string(), v["message"].clone())
            }
            Err(e) => (false, false, false, json!(e.to_string())),
        }
    };
    steps.push(json!({
        "id": "ca",
        "label": if installed_system { "自动安装系统级 CA 证书" } else { "安装调试 CA 证书" },
        "ok": trusted,
        "skipped": false,
        "detail": detail
    }));

    let adb_client = megumin_dynamic::adb::AdbClient::default();
    let mut frida_running = guest["fridaPid"].as_str().is_some_and(|s| !s.is_empty());
    let mut frida_detail: Value = if frida_running {
        json!(format!("Frida Server 运行中 (PID {})", guest["fridaPid"].as_str().unwrap_or("")))
    } else {
        Value::Null
    };
    if !frida_running {
        let can_stage = guest["fridaBinaryStaged"] != true
            && bundle(c).is_some()
            && guest["abi"].as_str() == Some("x86_64");
        if can_stage {
            match emulator
                .provision(c, &json!({"deviceId":device,"component":"frida"}))
                .await
            {
                Ok(v) => {
                    frida_running = v["running"] == true;
                    frida_detail = v["message"].clone();
                    steps.push(json!({
                        "id": "stageFrida",
                        "label": "部署并启动 Frida Server",
                        "ok": frida_running,
                        "detail": v["message"]
                    }));
                }
                Err(e) => {
                    frida_detail = json!(e.to_string());
                    steps.push(json!({
                        "id": "stageFrida",
                        "label": "部署并启动 Frida Server",
                        "ok": false,
                        "detail": e.to_string()
                    }));
                }
            }
        } else if guest["fridaBinaryStaged"] == true {
            match megumin_dynamic::frameworks::start_frida_server(&adb_client, device).await {
                Ok((pid, _)) => {
                    frida_running = true;
                    frida_detail = json!(format!("已自动启动 Frida Server (PID {pid})"));
                }
                Err(e) => {
                    frida_detail = json!(e.to_string());
                }
            }
        }
    }
    steps.push(json!({
        "id": "frida",
        "label": "Frida Server 状态",
        "ok": frida_running,
        "skipped": false,
        "detail": if frida_detail.is_null() { json!("未检测到已部署的 frida-server") } else { frida_detail }
    }));

    let mut forward_ok = guest["adbForward27042"] == true;
    if !forward_ok && frida_running {
        forward_ok = adb_client.forward_tcp(device, 27042, 27042).await.is_ok();
    }
    steps.push(json!({
        "id": "adbForward27042",
        "label": "Frida 27042 端口转发",
        "ok": forward_ok,
        "skipped": false,
        "detail": if forward_ok { "tcp:27042 已转发" } else { "等待 Frida 服务就绪" }
    }));

    let magisk_ok = guest["magiskVersion"].as_str().is_some_and(|s| !s.is_empty());
    let lsposed_ok = guest["lsposedRunning"] == true;
    steps.push(json!({
        "id": "magisk",
        "label": "检查 Magisk",
        "ok": magisk_ok,
        "skipped": !magisk_ok,
        "detail": if magisk_ok { "已检测到" } else { "可选组件（当前未安装）" }
    }));
    steps.push(json!({
        "id": "lsposed",
        "label": "检查 LSPosed",
        "ok": lsposed_ok,
        "skipped": !lsposed_ok,
        "detail": if lsposed_ok { "已检测到运行进程" } else { "未确认运行状态" }
    }));

    let base = emulator.guest_preset(device).await;
    let saved = ready_snapshot(&emulator.profile_state(base.as_deref())?);
    if owned && !saved && trusted && guest["booted"] == true {
        let result = emulator
            .snapshot(
                c,
                device,
                "Megumin-Lab",
                &json!({"action":"save","name":"Megumin-Ready"}),
            )
            .await;
        steps.push(json!({
            "id": "readySnapshot",
            "label": "保存 Megumin-Ready 快速启动快照",
            "ok": result.is_ok(),
            "detail": result.err().map(|e| e.to_string())
        }));
    } else {
        steps.push(json!({
            "id": "readySnapshot",
            "label": "Megumin-Ready 快速启动快照",
            "ok": saved,
            "skipped": true,
            "detail": if saved { "已有就绪快照" } else { "仅在 Megumin-Lab 首次就绪时自动保存" }
        }));
    }

    let mut manual = Vec::<&str>::new();
    if !trusted {
        manual.push("在设备安全设置中导入 Download/megumin-debug-ca.crt");
    }
    if !frida_running {
        manual.push("为当前设备架构推送或启动 frida-server");
    }

    Ok(json!({
        "deviceId": device,
        "ready": installed_system && frida_running && root && forward_ok && !user_action
            && steps.iter().all(step_passed),
        "caSystemTrusted": installed_system,
        "fridaRunning": frida_running,
        "adbForward27042": forward_ok,
        "userActionRequired": user_action,
        "owned": owned,
        "manual": manual,
        "steps": steps
    }))
}
fn step_passed(step: &Value) -> bool {
    step["ok"] == true && step["skipped"] != true && step["error"].is_null()
}

fn launch_results(steps: &[Value], owned: bool) -> Value {
    let failed: Vec<_> = steps.iter()
        .filter(|s| !step_passed(s))
        .map(|s| &s["id"])
        .collect();
    let booted = steps.iter().any(|s| s["id"] == "boot" && step_passed(s));
    let ready = booted && failed.is_empty();
    json!({"booted":booted,"owned":owned,"ready":ready,
           "failedSteps":failed,"sandboxReady":owned && ready})
}

async fn install_workspace(c: &ToolContext, id: &str) -> Result<()> {
    let w=c.workspace()?;
    ensure!(!w.snapshot.read().standalone_dex(),"独立 DEX 不能安装");
    let mut temp=tempfile::Builder::new().suffix(".apk").tempfile()?;
    temp.write_all(&w.bytes)?;
    temp.flush()?;
    let result=adbcmd(c,Some(id),&["install","-r",temp.path().to_str().context("无效安装路径")?]).await?;
    ensure!(result.lines().any(|s|s.trim()=="Success"),"安装失败：{result}");
    Ok(())
}
async fn app_action(c:&ToolContext,id:&str,a:&Value)->Result<Value>{
    let action=string_arg(a,"action")?;
    let workspace=c.active.as_ref().map(|w| {
        let snap=w.snapshot.read(); (snap.id.clone(),snap.summary.package_name.clone())
    });
    if let Some(expected)=a["workspaceId"].as_str(){
        ensure!(workspace.as_ref().is_some_and(|(id,_)|id==expected),"活动样本已切换");
    }
    let loaded=workspace.as_ref().map(|(_,pkg)|pkg.as_str());
    let package=a["packageName"].as_str().or(loaded).context("请选择应用包名或工作区 APK")?;
    ensure!(megumin_dynamic::valid_package(package),"无效应用包名");
    ensure!(megumin_dynamic::screen::local_device(id),"无效设备序列号");
    match action {
        "install"=>{ensure!(loaded==Some(package),"安装包与工作区不符"); install_workspace(c,id).await?;},
        "force_stop"|"stop"|"restart"=>{
            let result=adbcmd(c,Some(id),&["shell","am","force-stop",package]).await?;
            if action!="restart"{return Ok(json!({"result":result,"packageName":package}))}
        }
        "clear_data"=>{
            let result=adbcmd(c,Some(id),&["shell","pm","clear",package]).await?;
            ensure!(result.trim()=="Success","清除应用数据失败：{result}");
            return Ok(json!({"result":result,"packageName":package}));
        }
        "launch"=>{},
        _=>bail!("未知应用操作"),
    }
    let result=adbcmd(c,Some(id),&["shell","monkey","-p",package,"-c","android.intent.category.LAUNCHER","1"]).await?;
    ensure!(result.contains("Events injected: 1"),"启动失败：{result}");
    Ok(json!({"result":result,"packageName":package,"installed":action=="install","launched":true}))
}
fn free_console(lab: bool) -> Result<u16> {
    let range = if lab { 5580..=5680 } else { 5554..=5682 };
    range
        .step_by(2)
        .find(|p| {
            let Ok(_console) = std::net::TcpListener::bind(("127.0.0.1", *p)) else {
                return false;
            };
            std::net::TcpListener::bind(("127.0.0.1", *p + 1)).is_ok()
        })
        .context("没有空闲的模拟器端口对")
}
fn proxy_url(raw: &str) -> Result<&str> {
    let u = reqwest::Url::parse(raw).context("无效的 HTTP 代理地址")?;
    ensure!(
        u.scheme() == "http"
            && u.host().is_some()
            && u.path() == "/"
            && u.query().is_none()
            && u.fragment().is_none()
            && u.username().is_empty()
            && u.password().is_none(),
        "请输入不含凭证和路径的 HTTP 代理地址"
    );
    Ok(raw)
}
impl Emulator {
    fn profile_state(&self, base: Option<&Path>) -> Result<PathBuf> {
        match base {
            Some(dir) => Ok(self.state.join("preset").join(preflight::android_target(dir)?)),
            None => Ok(self.state.clone()),
        }
    }
    pub async fn owned_endpoint(&self, serial: Option<&str>) -> Option<(String, Option<String>)> {
        self.owned.lock().await.iter_mut().find_map(|(id, g)| {
            (serial.is_none_or(|s| s == id) && matches!(g.child.try_wait(), Ok(None)))
                .then(|| (id.clone(), g.proxy.clone()))
        })
    }
    async fn lab_endpoint(&self, preset: Option<&Path>) -> Option<String> {
        self.owned.lock().await.iter_mut().find_map(|(id, guest)| {
            (guest.preset.as_deref() == preset && matches!(guest.child.try_wait(), Ok(None)))
                .then(|| id.clone())
        })
    }
    async fn guest_preset(&self, serial: &str) -> Option<PathBuf> {
        self.owned.lock().await.get(serial).and_then(|guest| guest.preset.clone())
    }
    async fn preset_status(&self, c: &ToolContext, args: &Value) -> Result<Value> {
        let expected = instance::requested(args)?;
        let package = instance::workspace_package(c, args)?;
        ensure!(package.is_none() || expected.is_some(), "请先选择专属沙箱实例");
        let base = preflight::preset();
        let catalog = base.as_deref().map(assets::manifest).transpose();
        let mut out = json!({
            "target":"preset","profile":"Megumin-Lab","sandboxDir":base,"bundle":base,
            "bundled":matches!(catalog, Ok(Some(_))),"owned":false,"device":null,
            "catalogError":catalog.as_ref().err().map(ToString::to_string),
            "components":catalog.ok().flatten().map(|m|m.components).unwrap_or_default(),
            "readySnapshot":base.as_deref().is_some_and(|b| self.profile_state(Some(b)).is_ok_and(|s| ready_snapshot(&s))),
        });
        if args["inventory"] == true {
            out["optionalComponents"] = json!(assets::optional_inventory(base.as_deref()));
        }
        if let Some(base) = base && let Some(serial) = self.lab_endpoint(Some(&base)).await {
            let instance = self.preset_generation(&serial).await?;
            ensure!(expected.is_none_or(|id| id == instance), "专属沙箱已更换，请重新选择");
            self.verify_instance(c, &serial, &instance).await?;
            out["device"] = json!({"serial":serial,"booted":true});
            out["instanceId"] = json!(instance);
            out["owned"] = json!(true);
            if let Some(pkg) = package {
                let pinned = preflight::context(c, &base);
                let installed = instance::installed(&pinned, &serial, &pkg).await;
                let process = instance::process(&pinned, &serial, &pkg, false).await;
                ensure!(self.instance_alive(&serial, &instance).await, "专属沙箱已更换，请重新选择");
                out["installed"] = json!(installed);
                out["processId"] = json!(process);
                out["packageName"] = json!(pkg);
            }
        } else {
            ensure!(expected.is_none(), "专属沙箱已退出，请重新启动");
        }
        Ok(out)
    }
    async fn close_guest(c: &ToolContext, serial: &str, guest: &mut OwnedGuest) -> Result<()> {
        use tokio::time::{Duration, timeout};
        if guest.child.try_wait()?.is_some() {
            return Ok(());
        }
        let pinned = guest.preset.as_deref().map(|base| preflight::context(c, base));
        let c = pinned.as_ref().unwrap_or(c);
        // The serial can be reused after unplugging ADB. Confirm the launch nonce before addressing a device.
        if timeout(
            Duration::from_secs(2),
            adbcmd(c, Some(serial), &["shell", "getprop", "qemu.megumin.owner"]),
        )
        .await
        .is_ok_and(|r| r.is_ok_and(|v| v == guest.token))
        {
            let _ = timeout(
                Duration::from_secs(3),
                adbcmd(c, Some(serial), &["emu", "kill"]),
            )
            .await;
            if timeout(Duration::from_secs(6), guest.child.wait())
                .await
                .is_ok_and(|r| r.is_ok())
            {
                return Ok(());
            }
        }
        guest.child.kill().await?;
        Ok(())
    }
    pub async fn shutdown_owned(&self, c: &ToolContext) -> Result<()> {
        let _lock = self.change.lock().await;
        let mut owned = self.owned.lock().await;
        let mut errors = Vec::new();
        for serial in owned.keys().cloned().collect::<Vec<_>>() {
            if let Some(guest) = owned.get_mut(&serial) {
                match Self::close_guest(c, &serial, guest).await {
                    Ok(()) => {
                        owned.remove(&serial);
                    }
                    Err(e) => errors.push(format!("{serial}: {e}")),
                }
            }
        }
        ensure!(errors.is_empty(), "{}", errors.join(", "));
        Ok(())
    }
    async fn launch(&self, c: &ToolContext, a: &Value, snapshot: Option<&str>) -> Result<Value> {
        let name = string_arg(a, "profile")?;
        ensure!(valid_name(name), "invalid profile");
        let preset = a["target"] == "preset";
        let bundled = if preset {
            let base = PathBuf::from(&c.settings.runtime.sandbox_dir);
            ensure!(name == "Megumin-Lab" && base.is_absolute(), "专属沙箱目录无效");
            Some(base)
        } else {
            (name == "Megumin-Lab").then(|| bundle(c)).flatten()
        };
        let state = self.profile_state(bundled.as_deref().filter(|_| preset))?;
        let full = bundled.is_some();
        let headless = a["headless"].as_bool().unwrap_or(full);
        let home = if let Some(base) = &bundled {
            profile_home(&state, base)?
        } else {
            avd_dirs()
                .into_iter()
                .find(|d| names(d).iter().any(|n| n == name))
                .context("AVD profile unavailable")?
        };
        let runtime = &c.settings.runtime;
        let requested_gpu = a
            .get("gpu")
            .map(|v| v.as_str().context("GPU 模式须为字符串"))
            .transpose()?
            .unwrap_or(&runtime.emulator_gpu);
        ensure!(RuntimeSettings::valid_gpu(requested_gpu), "未知 GPU 模式");
        // Under Windows -no-window, Android Emulator's `-gpu auto` forces 100% CPU SwiftShader/Lavapipe
        // even when a discrete GPU is available. Prefer `-gpu host` first for smooth 60 FPS rendering,
        // automatically falling back to `-gpu auto` if the host has no usable GPU driver.
        let try_host_gpu =
            cfg!(windows) && headless && requested_gpu == "auto" && a["_gpuFallback"] != true;
        let gpu = if try_host_gpu { "host" } else { requested_gpu };
        if full {
            let ini = home.join("Megumin-Lab.ini");
            let avd_dir = fs::read_to_string(ini)?
                .lines()
                .find_map(|line| line.trim().strip_prefix("path="))
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join("Megumin-Lab.avd"));
            sync_hardware(&avd_dir.join("config.ini"), runtime)?;
            // An offline device can still own its AVD. Leave lock handling to QEMU.
        }
        let root = if preset {
            PathBuf::from(&c.settings.runtime.sdk_path)
        } else {
            sdk(c, full).context("Android emulator runtime unavailable")?
        };
        let bin = root.join("emulator").join(executable("emulator"));
        let mut cmd = command(&bin);
        cmd.kill_on_drop(false)
            .args(["-avd", name, "-no-metrics", "-no-boot-anim"])
            .args([
                "-gpu",
                gpu,
                "-cores",
                &runtime.emulator_cores.to_string(),
                "-memory",
                &runtime.emulator_memory_mb.to_string(),
            ])
            .env("ANDROID_AVD_HOME", home)
            .env("ANDROID_HOME", &root)
            .env("ANDROID_SDK_ROOT", &root);
        if full && a["httpProxy"].is_null() {
            cmd.env_remove("http_proxy").env_remove("HTTP_PROXY");
        }
        if preset {
            cmd.env_remove("ADB_SERVER_SOCKET")
                .env_remove("ANDROID_ADB_SERVER_ADDRESS")
                .env_remove("ANDROID_SERIAL")
                .env("ANDROID_ADB_SERVER_PORT", instance::endpoint().port().to_string());
        }
        if full || headless {
            cmd.args(["-no-snapshot-save", "-no-audio"]);
        }
        let ready = full && !preset && snapshot.is_none() && a["coldBoot"] != true
            && ready_snapshot(&state);
        let selected = snapshot.or(ready.then_some("Megumin-Ready"));
        if let Some(name) = selected {
            cmd.args(["-snapshot", name]);
        } else if full {
            cmd.arg("-no-snapshot-load");
        }
        if let Some(proxy) = a["httpProxy"].as_str() {
            cmd.args(["-http-proxy", proxy_url(proxy)?]);
        }
        if headless {
            cmd.arg("-no-window");
        }
        let port = match a["port"].as_u64() {
            Some(p) => Some(u16::try_from(p)?),
            None if full => Some(free_console(true)?),
            None => None,
        };
        if let Some(port) = port {
            ensure!(
                (5554..=5682).contains(&port) && port % 2 == 0,
                "invalid console port"
            );
            cmd.args(["-port", &port.to_string()]);
        }
        fs::create_dir_all(&self.state)?;
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.state.join("emulator.log"))?;
        cmd.stderr(Stdio::from(log.try_clone()?))
            .stdout(Stdio::from(log));
        let token = id("lab");
        if full {
            let serial = format!("emulator-{}", port.unwrap());
            if let Some(guest) = self.owned.lock().await.get_mut(&serial) {
                ensure!(
                    guest.child.try_wait()?.is_some(),
                    "专属模拟器已经在此端口运行"
                );
            }
            cmd.args(["-prop", &format!("qemu.megumin.owner={token}")]);
        }
        // These options apply to this child only. Keep the process path
        // absolute, preserve the owner nonce and put QEMU options last.
        if let Some(base) = &bundled
            && let Some(relative) = preflight::relative_image(base)?
        {
            cmd.current_dir(base)
                .args(["-sysdir", &relative, "-qemu", "-L", "sdk/emulator/lib/pc-bios"]);
        }
        let log_offset = fs::metadata(self.state.join("emulator.log"))?.len();
        #[cfg(windows)]
        let job = if full { Some(job::create()?) } else { None };
        cmd.kill_on_drop(full);
        #[cfg(windows)]
        let mut proc = match job.as_ref() {
            Some(job) => job::start(&mut cmd, job)?,
            None => cmd.spawn()?,
        };
        #[cfg(not(windows))]
        let mut proc = cmd.spawn()?;
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        if proc.try_wait()?.is_some() {
            #[cfg(windows)]
            drop(job);
            if try_host_gpu {
                let mut fallback = a.clone();
                fallback["_gpuFallback"] = json!(true);
                return Box::pin(self.launch(c, &fallback, snapshot)).await;
            }
            if ready {
                let mut cold = a.clone();
                cold["coldBoot"] = json!(true);
                let mut result = Box::pin(self.launch(c, &cold, None)).await?;
                result["snapshotFallback"] = json!(true);
                return Ok(result);
            }
            bail!("模拟器进程提前退出，请检查 emulator.log");
        }
        if full {
            self.last_lab_headless
                .store(headless, std::sync::atomic::Ordering::Relaxed);
        }
        let pid = proc.id();
        let serial = port.map(|p| format!("emulator-{p}"));
        if full {
            let mut owned = self.owned.lock().await;
            owned.retain(|_, v| !matches!(v.child.try_wait(), Ok(Some(_))));
            owned.insert(
                serial.clone().unwrap(),
                OwnedGuest {
                    child: proc,
                    #[cfg(windows)]
                    _job: job.unwrap(),
                    proxy: a["httpProxy"].as_str().map(str::to_owned),
                    token,
                    instance_id: id("instance"),
                    contact: Default::default(),
                    endpoint: instance::endpoint(),
                    preset: bundled.filter(|_| preset),
                },
            );
        } else {
            tokio::spawn(async move {
                let _ = proc.wait().await;
            });
        }
        if ready {
            let serial = serial.as_deref().unwrap();
            let port = port.unwrap();
            let ready = guest_ready(c, serial, port, 60).await;
            if !ready {
                let mut owned = self.owned.lock().await;
                if let Some(g) = owned.get_mut(serial) {
                    Self::close_guest(c, serial, g).await?;
                }
                owned.remove(serial);
                drop(owned);
                let mut cold = a.clone();
                cold["coldBoot"] = json!(true);
                cold["port"] = json!(port);
                let mut result = Box::pin(self.launch(c, &cold, None)).await?;
                result["snapshotFallback"] = json!(true);
                return Ok(result);
            }
            use std::io::{Read, Seek, SeekFrom};
            let mut file = fs::File::open(self.state.join("emulator.log"))?;
            file.seek(SeekFrom::Start(log_offset))?;
            let mut bytes = Vec::new();
            file.take(1024 * 1024).read_to_end(&mut bytes)?;
            let reported =
                String::from_utf8_lossy(&bytes).contains("Snapshot 'Megumin-Ready' loaded");
            let marker = snapshot_marker(
                &self
                    .state
                    .join("sandbox/snapshot-markers/Megumin-Ready.txt"),
            )?;
            let restored = if let Some(path) = marker {
                let found = adbcmd(c, Some(serial), &["shell", "test", "-f", &path])
                    .await
                    .is_ok();
                if found {
                    adbcmd(c, Some(serial), &["shell", "rm", "-f", &path]).await?;
                    // Android may restore boot properties from the saved guest state.
                    let actual =
                        adbcmd(c, Some(serial), &["shell", "getprop", "qemu.megumin.owner"])
                            .await?;
                    if actual.starts_with("lab_")
                        && let Some(g) = self.owned.lock().await.get_mut(serial)
                    {
                        g.token = actual;
                    }
                }
                found
            } else {
                reported
            };
            return Ok(
                json!({"profile":name,"deviceId":serial,"pid":pid,"status":"booted","snapshot":selected,
                "snapshotLoaded":restored,"snapshotFallback":!restored}),
            );
        }
        Ok(
            json!({"profile":name,"deviceId":serial,"pid":pid,"status":"starting","snapshot":selected}),
        )
    }
    async fn quick_launch(&self, c: &ToolContext, a: &Value) -> Result<Value> {
        let preset = preflight::use_preset(a)?;
        if a["bundledDemo"] == true {
            ensure!(preset && a["target"] == "preset" && a["instanceId"].is_string()
                && a["workspaceId"].is_string() && a.get("deviceId").is_none()
                && a.get("startProxy").is_none() && a.get("autoSetup").is_none()
                && a.get("httpProxy").is_none() && a.get("profile").is_none(),
                "随包示例仅允许在已核验的专属沙箱中安装");
            let snap=c.workspace()?.snapshot.read();
            ensure!(snap.id==string_arg(a, "workspaceId")? && snap.summary.package_name=="dev.megumin.localnotes"
                && snap.sha256.eq_ignore_ascii_case("bebbf3c6800449e57b7fa10c94b344f63aa9df0213d685247f58a2d0cbdf35d1"),
                "随包示例身份未核实，安装已取消");
        }
        let pinned = if let Some(expected) = instance::requested(a)? {
            let base = preflight::preset().context("未找到专属沙箱")?;
            let serial = self.lab_endpoint(Some(&base)).await.context("专属沙箱已退出，请重新启动")?;
            ensure!(self.instance_alive(&serial, expected).await, "专属沙箱实例已失效，请重新选择");
            Some(preflight::context(c, &base))
        } else if preset {
            let report = preflight::check(&self.state, c, &json!({"target":"preset"})).await?;
            if let Some(row) = report["checks"].as_array().and_then(|checks| {
                checks.iter().find(|r| r["status"] == "failed")
            }) {
                bail!("{}：{}。请在沙箱自检中重试", row["label"].as_str().unwrap_or_default(),
                    row["detail"].as_str().unwrap_or_default());
            }
            let path = Path::new(string_arg(&report, "sandboxDir")?);
            Some(preflight::context(c, path))
        } else {
            None
        };
        let c = pinned.as_ref().unwrap_or(c);
        let mut acquired = None;
        let result = self.launch_workspace(c, a, preset, &mut acquired).await;
        if result.is_err()
            && let Some((traffic, capture)) = acquired
        {
            let stopped = traffic
                .invoke_tool("traffic.stop_proxy", json!({"captureId":capture}), c)
                .await;
            if let Some(warning) = stopped?.get("restoreWarning").and_then(Value::as_str) {
                return result.context(warning.to_owned());
            }
        }
        result
    }
    async fn launch_workspace(
        &self,
        c: &ToolContext,
        a: &Value,
        preset: bool,
        acquired: &mut Option<(Arc<dyn MeguminPlugin>, String)>,
    ) -> Result<Value> {
        let expected_generation = instance::requested(a)?;
        let package = if preset {
            instance::workspace_package(c, a)?
        } else {
            c.active.as_ref().map(|w| w.snapshot.read().summary.package_name.clone())
        };
        if let Some(expected) = a["workspaceId"].as_str() {
            ensure!(
                c.workspace()?.snapshot.read().id == expected,
                "活动样本已切换"
            );
        }
        let mut steps = Vec::new();
        let requested = a["deviceId"].as_str().filter(|s| !s.is_empty());
        let mut existing = requested.map(str::to_owned);
        let profile = if let Some(serial) = requested {
            ensure!(
                megumin_dynamic::screen::local_device(serial) && !serial.starts_with("sim-"),
                "请选择在线 ADB 设备"
            );
            if serial.starts_with("emulator-") {
                Some(avd_name(c, serial).await?)
            } else {
                None
            }
        } else {
            let name = a["profile"].as_str().filter(|s| !s.is_empty())
                .unwrap_or("Megumin-Lab").to_owned();
            ensure!(valid_name(&name), "无效 AVD 名称");
            if name == "Megumin-Lab" {
                ensure!(preset || bundle(c).is_some(), "找不到离线沙箱，请检查高级路径");
                let base = preset.then(|| Path::new(&c.settings.runtime.sandbox_dir));
                existing = self.lab_endpoint(base).await;
                if let Some(expected) = expected_generation {
                    let serial = existing.as_deref().context("专属沙箱已退出，请重新启动")?;
                    ensure!(self.instance_alive(serial, expected).await, "专属沙箱实例已失效，请重新选择");
                }
            } else {
                adbcmd(c, None, &["start-server"]).await?;
                let devices = megumin_dynamic::adb::AdbClient::default().devices().await?;
                for d in devices.iter().filter(|d| d.status == "online" && d.id.starts_with("emulator-")) {
                    if avd_name(c, &d.id).await.as_deref().is_ok_and(|n| n == name) {
                        existing = Some(d.id.clone());
                        break;
                    }
                }
            }
            if a["coldBoot"] == true
                && let Some(stale) = existing.take()
            {
                if let Some(mut guest) = self.owned.lock().await.remove(&stale) {
                    Self::close_guest(c, &stale, &mut guest).await?;
                } else {
                    bail!("此 AVD 由其他程序启动，请先手动关闭再冷启动");
                }
                if let Some(port) = stale
                    .strip_prefix("emulator-")
                    .and_then(|s| s.parse::<u16>().ok())
                {
                    for _ in 0..40 {
                        if tokio::net::TcpStream::connect(("127.0.0.1", port))
                            .await
                            .is_err()
                        {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    }
                }
            }
            Some(name)
        };
        let mut http_proxy = a["httpProxy"]
            .as_str()
            .map(proxy_url)
            .transpose()?
            .map(str::to_owned);
        let mut proxy_port = http_proxy
            .as_deref()
            .and_then(|v| reqwest::Url::parse(v).ok()?.port_or_known_default());
        let owned_proxy = if let Some(serial) = existing.as_deref() {
            let mut owned = self.owned.lock().await;
            owned.get_mut(serial).and_then(|g| {
                if matches!(g.child.try_wait(), Ok(None)) {
                    g.proxy.clone()
                } else {
                    None
                }
            })
        } else {
            None
        };
        ensure!(
            existing.is_none() || http_proxy.is_none() || http_proxy == owned_proxy,
            "已有模拟器须在启动时设置 httpProxy"
        );
        if a["startProxy"] == true {
            ensure!(
                http_proxy.is_none(),
                "startProxy 与显式 httpProxy 请选择一项"
            );
            let traffic = c
                .hooks
                .iter()
                .find(|p| p.manifest().id == "plugin.dynamic-traffic")
                .context("请启用流量插件")?;
            let tunnel = existing.is_none() || owned_proxy.is_some();
            let proxy = traffic
                .invoke_tool(
                    "traffic.start_proxy",
                    json!({"reuse":true,"autoConfigureAdbProxy":!tunnel,"deviceId":existing}),
                    c,
                )
                .await?;
            if proxy["started"] == true {
                *acquired = Some((traffic.clone(), string_arg(&proxy, "captureId")?.to_owned()));
            }
            let port = proxy[if tunnel { "tunnelPort" } else { "port" }]
                .as_u64()
                .context("代理未返回端口")?;
            proxy_port = Some(u16::try_from(port)?);
            http_proxy = Some(format!("http://127.0.0.1:{port}"));
            ensure!(
                owned_proxy.is_none() || http_proxy == owned_proxy,
                "模拟器绑定的隧道端口已变更，请重新启动此模拟器"
            );
            steps.push(json!({"id":"proxy","ok":true,"mode":if tunnel {"tcpTunnel"} else {"androidSystem"},"port":port,"restoreWarning":proxy["restoreWarning"]}));
        }
        let started = existing.is_none();
        let serial = if let Some(id) = existing {
            let wait = async {
                loop {
                    if adbcmd(c, Some(&id), &["shell", "getprop", "sys.boot_completed"]).await?
                        == "1"
                    {
                        return Ok::<_, anyhow::Error>(());
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(120), wait)
                .await
                .context("所选设备尚未完成启动")??;
            id
        } else {
            let lab = profile.as_deref() == Some("Megumin-Lab");
            let port = free_console(lab)?;
            let serial = format!("emulator-{port}");
            let opts = json!({
                "profile": profile,
                "target": if preset { "preset" } else { "custom" },
                "port": port,
                "headless": true,
                "httpProxy": http_proxy,
                "coldBoot": a["coldBoot"] == true
            });
            let boot = self.launch(c, &opts, None).await?;
            if boot["snapshotFallback"] == true {
                steps.push(json!({"id":"coldBootFallback","ok":true}));
            }
            if boot["status"] != "booted" && !guest_ready(c, &serial, port, 180).await {
                if preset {
                    // Dropping this launch's job terminates only its own process tree.
                    self.owned.lock().await.remove(&serial);
                }
                if preset && cfg!(windows) && !c.settings.runtime.sandbox_dir.is_ascii() {
                    bail!("专属沙箱启动超时。当前安装路径含非 ASCII 字符，已尝试相对镜像路径。请关闭工作台后将整个便携目录移至短英文路径，或查看 emulator.log");
                }
                bail!("等待模拟器启动超时，请检查 emulator.log 后重试");
            }
            serial
        };
        let generation = if preset {
            let generation = self.preset_generation(&serial).await?;
            ensure!(expected_generation.is_none_or(|v| v == generation), "专属沙箱实例已更换");
            if let Err(err) = self.verify_instance(c, &serial, &generation).await {
                if started {
                    self.owned.lock().await.remove(&serial);
                }
                return Err(err);
            }
            Some(generation)
        } else {
            None
        };
        steps.push(json!({"id":"boot","ok":true,"started":started}));
        let mut setup_summary = Value::Null;
        if !preset && a["autoSetup"] == true {
            match setup_sandbox(self, c, &serial).await {
                Ok(v) => {
                    steps.push(json!({
                        "id": "autoSetup",
                        "ok": v["ready"] == true,
                        "caSystemTrusted": v["caSystemTrusted"],
                        "fridaRunning": v["fridaRunning"]
                    }));
                    setup_summary = v;
                }
                Err(e) => {
                    steps.push(json!({"id":"autoSetup","ok":false,"error":e.to_string()}));
                }
            }
        }
        let mut launched = false;
        let mut launch_error = None;
        // The preset's "start sandbox" action should never install a sample just
        // because a workspace happened to become active in another window.
        let install = c.active.is_some() && (!preset || a["workspaceId"].is_string());
        let mut installed = false;
        if install {
            if a["bundledDemo"] == true {
                ensure!(instance::installed(c, &serial, "dev.megumin.localnotes").await==Some(false),
                    "同名应用已安装或状态未知，未覆盖");
                self.verify_instance(c,&serial,string_arg(a,"instanceId")?).await?;
            }
            match install_workspace(c, &serial).await {
                Ok(()) => installed = true,
                Err(e) if preset => launch_error = Some(e.to_string()),
                Err(e) => return Err(e),
            }
            steps.push(json!({"id":"install","ok":installed,"error":launch_error}));
        }
        if installed {
            if let Some(instance) = &generation {
                self.verify_instance(c, &serial, instance).await?;
            }
            match app_action(c, &serial, &json!({"action":"launch"})).await {
                Ok(_) => launched = true,
                Err(e) => launch_error = Some(e.to_string()),
            }
            steps.push(json!({"id":"launch","ok":launched,"error":launch_error}));
        }
        let process_id = if preset && launched && let Some(package) = package.as_deref() {
            instance::process(c, &serial, package, true).await
        } else {
            None
        };
        if let Some(instance) = &generation {
            ensure!(self.instance_alive(&serial, instance).await, "专属沙箱已退出或更换");
            if launched {
                steps.push(json!({"id":"process","ok":process_id.is_some(),"processId":process_id}));
            }
        }
        let owned = self.owned_endpoint(Some(&serial)).await.is_some();
        if preset && !owned {
            bail!("沙箱已退出，请检查 emulator.log 后重试");
        }
        let summary = launch_results(&steps, owned);
        Ok(json!({
            "ready": summary["ready"],
            "owned": summary["owned"],
            "booted": summary["booted"],
            "failedSteps": summary["failedSteps"],
            "sandboxReady": summary["sandboxReady"],
            "target": if preset {"preset"} else {"custom"},
            "deviceId": serial,
            "instanceId": generation,
            "profile": profile,
            "started": started,
            "installed": installed,
            "launched": launched,
            "packageName": package,
            "processId": process_id,
            "warning": (preset && launched && process_id.is_none()).then_some("启动请求已发出，尚未确认应用进程"),
            "launchError": launch_error,
            "proxyPort": proxy_port,
            "setup": setup_summary,
            "steps": steps
        }))
    }
    async fn snapshot(
        &self,
        c: &ToolContext,
        serial: &str,
        profile: &str,
        args: &Value,
    ) -> Result<Value> {
        let action = string_arg(args, "action")?;
        ensure!(
            matches!(action, "list" | "save" | "load"),
            "unknown snapshot action"
        );
        let name = args["name"].as_str().unwrap_or("Megumin-Ready");
        ensure!(valid_name(name), "invalid snapshot name");
        let mut cmd = vec!["emu", "avd", "snapshot", action];
        if action != "list" {
            cmd.push(name);
        }
        let preset = self.guest_preset(serial).await;
        let state = self.profile_state(preset.as_deref())?;
        let managed = profile == "Megumin-Lab" && (preset.is_some() || bundle(c).is_some());
        let markers = state.join("sandbox/snapshot-markers");
        let marker_file = markers.join(format!("{name}.txt"));
        if action == "save" && managed {
            fs::create_dir_all(&markers)?;
            let marker = format!("/data/local/tmp/{}", id("megumin_snapshot"));
            let fingerprint = if preset.is_some() {
                use sha2::{Sha256,Digest};
                let guard=self.owned.lock().await;
                let guest=guard.get(serial).context("专属实例已退出")?;
                Some(format!("{:x}",Sha256::digest(guest.token.as_bytes())))
            } else { None };
            adbcmd(c, Some(serial), &["shell", "touch", &marker]).await?;
            let saved = adbcmd(c, Some(serial), &cmd).await;
            let removed = adbcmd(c, Some(serial), &["shell", "rm", "-f", &marker]).await;
            let result = saved?;
            ensure!(
                result.lines().any(|l| l.trim() == "OK"),
                "snapshot save unconfirmed: {result}"
            );
            ensure!(state.join("sandbox/avd/Megumin-Lab.avd/snapshots").join(name).join("snapshot.pb").is_file(), "模拟器未生成快照文件");
            if let Some(hash)=fingerprint {
                atomic(&marker_file.with_extension("owner"),hash.as_bytes())?;
            }
            atomic(&marker_file, marker.as_bytes())?;
            removed?;
            return Ok(json!({"profile":profile,"action":action,"result":result}));
        }
        if action != "load" || !managed {
            let result = adbcmd(c, Some(serial), &cmd).await?;
            ensure!(
                action == "list" || result.lines().any(|l| l.trim() == "OK"),
                "snapshot {action} unconfirmed: {result}"
            );
            return Ok(json!({"profile":profile,"action":action,"result":result}));
        }

        let saved = state
            .join("sandbox/avd/Megumin-Lab.avd/snapshots")
            .join(name);
        ensure!(
            saved.join("snapshot.pb").is_file(),
            "未找到保存的快照文件，当前实例未关闭，请先保存快照"
        );
        let port: u16 = serial
            .strip_prefix("emulator-")
            .context("expected emulator serial")?
            .parse()?;
        let marker=snapshot_marker(&marker_file)?;
        let expected_owner=if preset.is_some(){
            ensure!(marker.is_some(),"快照缺少归属标记，已取消恢复，请重新保存");
            Some(fs::read_to_string(marker_file.with_extension("owner")).context("快照缺少归属凭据，已取消恢复，请重新保存")?)
        } else {None};
        let mut restarted = true;
        // On Windows, WHPX can terminate the emulator process during a live restore.
        // Its named-snapshot startup path also supports snapshots from previous releases.
        if cfg!(windows) {
            adbcmd(c, Some(serial), &["emu", "kill"]).await?;
        } else if adbcmd(c, Some(serial), &cmd)
            .await
            .is_ok_and(|s| s.lines().any(|l| l.trim() == "OK"))
            && guest_ready(c, serial, port, 15).await
        {
            restarted = false;
        }
        let log = self.state.join("emulator.log");
        let offset = fs::metadata(&log).map(|s| s.len()).unwrap_or(0);
        if restarted {
            let console = ("127.0.0.1", port);
            for _ in 0..50 {
                if tokio::net::TcpStream::connect(console).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
            ensure!(
                tokio::net::TcpStream::connect(console).await.is_err(),
                "original emulator is still active"
            );
            let proxy = {
                let mut owned = self.owned.lock().await;
                if let Some(guest)=owned.get_mut(serial) {
                    Self::close_guest(c,serial,guest).await?;
                }
                owned.remove(serial).and_then(|g|g.proxy.clone())
            };
            let headless = self
                .last_lab_headless
                .load(std::sync::atomic::Ordering::Relaxed);
            self.launch(
                c,
                &json!({"profile":profile,"port":port,"headless":headless,"httpProxy":proxy,
                    "target": if preset.is_some() {"preset"} else {"custom"}}),
                Some(name),
            )
            .await?;
            ensure!(
                guest_ready(c, serial, port, 85).await,
                "emulator did not reconnect after snapshot restart"
            );
        }
        if let Some(marker) = marker {
            adbcmd(c, Some(serial), &["shell", "test", "-f", &marker])
                .await
                .context("未找到保存时的快照标记，恢复未确认")?;
            if let Some(hash)=expected_owner {
                use sha2::{Sha256,Digest};
                let actual=adbcmd(c,Some(serial),&["shell","getprop","qemu.megumin.owner"]).await?;
                let generation=self.preset_generation(serial).await?;
                {
                    let mut map=self.owned.lock().await;
                    let g=map.get_mut(serial).context("专属实例已退出")?;
                    ensure!(g.instance_id==generation && g.child.try_wait()?.is_none() &&
                            g.endpoint==instance::endpoint() && g.preset==preset, "恢复时实例已更换");
                    ensure!(actual==g.token || format!("{:x}",Sha256::digest(actual.as_bytes()))==hash,
                            "恢复后的归属验证失败，已停止后续操作");
                    g.token=actual;
                }
                self.verify_instance(c,serial,&generation).await?;
            }
            adbcmd(c, Some(serial), &["shell", "rm", "-f", &marker]).await?;
        } else if restarted {
            use std::io::{Read, Seek, SeekFrom};
            let mut reopened = fs::File::open(log)?;
            reopened.seek(SeekFrom::Start(offset))?;
            let mut output = String::new();
            reopened.take(1024 * 1024).read_to_string(&mut output)?;
            ensure!(
                output
                    .lines()
                    .any(|line| line.contains(&format!("Snapshot '{name}' loaded"))),
                "emulator reconnected but did not confirm loading the named snapshot"
            );
        }
        let generation=if preset.is_some(){Some(self.preset_generation(serial).await?)}else{None};
        Ok(json!({"profile":profile,"action":action,"result":"OK","restarted":restarted,"instanceId":generation,"deviceId":serial}))
    }

    async fn provision(&self, c: &ToolContext, a: &Value) -> Result<Value> {
        let serial = string_arg(a, "deviceId")?;
        let component = string_arg(a, "component")?;
        if component == "ca" {
            return prepare_ca(c, serial).await;
        }
        ensure!(
            megumin_dynamic::screen::local_device(serial),
            "请选择本地在线 ADB 设备"
        );
        if component == "adbRoot" {
            let debuggable =
                adbcmd(c, Some(serial), &["shell", "getprop", "ro.debuggable"]).await?;
            ensure!(debuggable.trim() == "1", "当前系统镜像不支持 adb root（需要 userdebug / eng 镜像）");
            let attempt = adbcmd(c, Some(serial), &["root"]).await;
            let msg = attempt.unwrap_or_else(|e| e.to_string());
            let mut ready = false;
            for _ in 0..30 {
                if adbcmd(c, Some(serial), &["shell", "id", "-u"])
                    .await
                    .is_ok_and(|uid| uid.trim() == "0")
                {
                    ready = true;
                    break;
                }
                if let Some(port) = serial
                    .strip_prefix("emulator-")
                    .and_then(|s| s.parse::<u16>().ok())
                {
                    let _ = megumin_dynamic::adb::AdbClient::default()
                        .register_emulator(port)
                        .await;
                }
                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            }
            ensure!(ready, "ADB Root 启用失败：{msg}");
            return Ok(json!({"component":component,"active":true,"message":"ADB 已切换为 Root 模式"}));
        }
        let base = bundle(c).context("未发现离线沙箱目录，请在设置中选择离线沙箱目录")?;
        match component {
            "magisk" => {
                let path = assets::verified_file(&base, "modules/Magisk-v31.1.apk")?;
                let r = adbcmd(
                    c,
                    Some(serial),
                    &[
                        "install",
                        "--no-streaming",
                        "-r",
                        path.to_str().context("invalid path")?,
                    ],
                )
                .await?;
                ensure!(r.contains("Success"), "package manager: {r}");
                Ok(json!({
                    "component": component,
                    "installedManager": true,
                    "source": "https://github.com/topjohnwu/Magisk",
                    "message": "Magisk 管理应用已安装到当前设备"
                }))
            }
            "frida" => {
                let abi =
                    adbcmd(c, Some(serial), &["shell", "getprop", "ro.product.cpu.abi"]).await?;
                ensure!(
                    abi.trim() == "x86_64",
                    "离线内置 frida-server 仅支持 x86_64 模拟器（当前设备 ABI：{}）",
                    abi.trim()
                );
                let path =
                    assets::verified_file(&base, "modules/frida-server-17.9.5-android-x86_64")?;
                let dst = "/data/local/tmp/megumin-frida-server";
                adbcmd(
                    c,
                    Some(serial),
                    &["push", path.to_str().context("invalid path")?, dst],
                )
                .await?;
                let manifest = assets::manifest(&base)?;
                let expected = &manifest
                    .files
                    .iter()
                    .find(|e| e.path == "modules/frida-server-17.9.5-android-x86_64")
                    .context("缺少组件摘要")?
                    .sha256;
                let checksum = adbcmd(c, Some(serial), &["shell", "sha256sum", dst]).await?;
                ensure!(
                    checksum
                        .split_whitespace()
                        .next()
                        .is_some_and(|v| v.eq_ignore_ascii_case(expected)),
                    "设备组件 SHA-256 校验失败"
                );
                adbcmd(c, Some(serial), &["shell", "chmod", "0755", dst]).await?;
                let version = adbcmd(c, Some(serial), &["shell", dst, "--version"]).await?;
                ensure!(
                    version.trim() == "17.9.5",
                    "Frida Server 版本异常：{version}"
                );
                let adb_client = megumin_dynamic::adb::AdbClient::default();
                let (running, pid, forwarded, start_msg) =
                    match megumin_dynamic::frameworks::start_frida_server(&adb_client, serial).await
                    {
                        Ok((p, fwd)) => (
                            true,
                            Some(p.clone()),
                            fwd,
                            format!(
                                "Frida Server 17.9.5 已部署并启动 (PID {p}，27042 端口{})",
                                if fwd { "已转发" } else { "待转发" }
                            ),
                        ),
                        Err(e) => (
                            false,
                            None,
                            false,
                            format!("Frida Server 17.9.5 已推送并通过校验，但启动失败：{e}"),
                        ),
                    };
                Ok(json!({
                    "component": component,
                    "binary": dst,
                    "version": version.trim(),
                    "running": running,
                    "pid": pid,
                    "forwarded": forwarded,
                    "message": start_msg
                }))
            }
            "lsposed" => {
                let file = "LSPosed-v1.9.2-7024-zygisk-release.zip";
                let path = assets::verified_file(&base, &format!("modules/{file}"))?;
                let dst = format!("/sdcard/Download/{file}");
                adbcmd(
                    c,
                    Some(serial),
                    &["push", path.to_str().context("invalid path")?, &dst],
                )
                .await?;
                let mut installed = false;
                if let Some(adbd_is_root) = ensure_root_shell(c, serial).await {
                    let has_magisk = adbcmd(c, Some(serial), &["shell", "command -v magisk"])
                        .await
                        .ok()
                        .is_some_and(|s| !s.trim().is_empty());
                    if has_magisk
                        && run_root_shell(
                            c,
                            serial,
                            adbd_is_root,
                            &format!("magisk --install-module {dst}"),
                        )
                        .await
                        .is_ok()
                    {
                        installed = true;
                    }
                }
                let message = if installed {
                    "已自动通过 Magisk 安装 LSPosed 模块，重启模拟器后生效"
                } else {
                    "已推送 LSPosed 模块包到 /sdcard/Download/，激活 Magisk 后可一键安装"
                };
                Ok(json!({
                    "component": component,
                    "copied": dst,
                    "installed": installed,
                    "message": message
                }))
            }
            _ => bail!("unknown sandbox component"),
        }
    }
}
#[async_trait]
impl MeguminPlugin for Emulator {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "模拟器与沙箱",
            "Local Android emulators, snapshots and verified offline assets",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        let target = json!({"type":"string","enum":["preset","custom"]});
        let d = json!({"deviceId":s});
        [
            ("diagnostic","专属模拟器只读自检","DynamicObserve",json!({"deviceId":s,"instanceId":s,"check":{"type":"string","enum":["system","display","battery","space","memory","uptime","app"]},"workspaceId":s}),vec!["deviceId","instanceId","check"]),
            ("setup_sandbox","一键配置沙箱环境（Root、系统 CA、Frida 与端口转发）","DynamicInstrument",d.clone(),vec!["deviceId"]),
            ("quick_launch","启动专属沙箱，指定实例和工作区可安装并启动 APK。高级入口可自选设备。","DynamicInstrument",json!({"target":target,"instanceId":s,"deviceId":s,"profile":s,"workspaceId":s,"httpProxy":s,"startProxy":{"type":"boolean"},"autoSetup":{"type":"boolean"},"coldBoot":{"type":"boolean"},"bundledDemo":{"type":"boolean"}}),vec![]),
            ("app_action","管理设备应用","DynamicInstrument",json!({"deviceId":s,"instanceId":s,"action":s,"workspaceId":s,"packageName":s}),vec!["deviceId","action"]),
            (
                "detect",
                "默认参数仅检测专属沙箱及其受管实例。自选模式另行检测本机环境。",
                "DynamicObserve",
                json!({"target":target,"instanceId":s}),
                vec![],
            ),
            (
                "bind",
                "Connect a listening loopback emulator",
                "DynamicInstrument",
                json!({"address":s}),
                vec!["address"],
            ),
            (
                "launch",
                "Launch selected AVD",
                "DynamicInstrument",
                json!({"profile":s,"httpProxy":s,"port":{"type":"integer"},"gpu":{"type":"string","enum":["auto","host","angle_indirect","swiftshader_indirect"]},"headless":{"type":"boolean"}}),
                vec!["profile"],
            ),
            (
                "stop",
                "Shut down a selected AVD",
                "DynamicInstrument",
                json!({"deviceId":s,"instanceId":s}),
                vec!["deviceId"],
            ),
            (
                "snapshot",
                "List, save or restore an AVD snapshot",
                "DynamicInstrument",
                json!({"deviceId":s,"instanceId":s,"action":s,"name":s}),
                vec!["deviceId", "action"],
            ),
            (
                "check_env",
                "检查本机沙箱文件、SDK、硬件加速和空间，可单项重试",
                "DynamicObserve",
                json!({"target":target,"check":{"type":"string","enum":preflight::CHECKS}}),
                vec![],
            ),
            (
                "sandbox_status",
                "Inspect offline inventory and live sandbox modules",
                "DynamicObserve",
                json!({"deviceId":s,"target":target,"instanceId":s,"workspaceId":s,"inventory":{"type":"boolean"}}),
                vec![],
            ),
            (
                "verify",
                "Verify offline files against the release manifest",
                "DynamicObserve",
                json!({"target":target}),
                vec![],
            ),
            (
                "provision",
                "Prepare a verified component on the selected lab AVD",
                "DynamicInstrument",
                json!({"deviceId":s,"component":s}),
                vec!["deviceId", "component"],
            ),
            (
                "download",
                "默认只校验随包平台工具，报告已核验文件数量，不联网。自选组件另需确认来源。",
                "DynamicInstrument",
                json!({"component":s,"mirror":s}),
                vec!["component"],
            ),
        ]
        .into_iter()
        .map(|(id, d, p, a, r)| tool(ID, &format!("emulator.{id}"), d, "emulator", p, a, &r))
        .collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        if id == "emulator.quick_launch" {
            preflight::use_preset(&a)?;
        }
        // Keep lifecycle checks and mutations in the same critical section.
        // No transition may swap the selected generation during installation.
        let _lifecycle = match id {
            "emulator.detect" | "emulator.verify" | "emulator.check_env" => None,
            "emulator.sandbox_status" if a.get("workspaceId").is_none() => None,
            _ => Some(self.change.lock().await),
        };
        let expected = instance::requested(&a)?;
        ensure!(expected.is_none() || matches!(id, "emulator.app_action" | "emulator.stop" |
            "emulator.quick_launch" | "emulator.snapshot" | "emulator.diagnostic" | "emulator.sandbox_status" | "emulator.detect"), "此操作不接受专属实例参数");
        if let Some(instance) = expected && matches!(id, "emulator.app_action" | "emulator.snapshot" | "emulator.stop") {
            self.verify_instance(c, string_arg(&a, "deviceId")?, instance).await?;
        }
        if matches!(id, "emulator.setup_sandbox" | "emulator.provision")
            && self.is_preset(string_arg(&a,"deviceId")?).await {
            bail!("普通专属沙箱未提供高级组件，已取消配置。可独立使用投屏、调试和快照");
        }
        let pinned = if matches!(id,"emulator.app_action"|"emulator.snapshot"|"emulator.quick_launch"|"emulator.stop")
            && let Some(serial) = a["deviceId"].as_str()
            && let Some(base) = self.guest_preset(serial).await
        {
            if id == "emulator.quick_launch" {
                ensure!(a["autoSetup"] != true && a["startProxy"] != true && a["httpProxy"].is_null(),
                    "专属沙箱不接受自动高级准备或代理选项");
            }
            let context = preflight::context(c, &base);
            if id != "emulator.stop" && expected.is_none() {
                self.verify_owner(&context, serial).await?;
            }
            Some(context)
        } else {
            None
        };
        let c = pinned.as_ref().unwrap_or(c);
        match id {
            "emulator.detect" if a["target"] == "preset" => {
                let mut options = a.clone();
                options["inventory"] = json!(true);
                let info = self.preset_status(c, &options).await?;
                let profiles=if info["bundled"] == true {vec!["Megumin-Lab"]}else{vec![]};
                let devices=if info["owned"] == true {vec![info["device"].clone()]}else{vec![]};
                return Ok(json!({"target":"preset","profiles":profiles,"devices":devices,"endpoints":[],
                    "owned":info["owned"],"instanceId":info["instanceId"],"optionalComponents":info["optionalComponents"],
                    "message":if info["owned"]==true {"已核验运行中的专属实例。未扫描其他设备。"}
                        else if info["bundled"]==true {"已找到随包清单。当前没有运行中的专属实例。"}
                        else {"未找到有效的随包清单。未扫描其他设备。"},
                    "bundled":info["bundled"],"catalogError":info["catalogError"],"scannedHost":false}));
            }
            "emulator.detect" => {
                ensure!(expected.is_none(),"专属实例需要选择预置模式");
                return Ok(detect(c).await)
            },
            "emulator.diagnostic" => {
                let serial = string_arg(&a,"deviceId")?;
                let generation = expected.context("请选择本次启动的专属沙箱")?;
                self.verify_instance(c,serial,generation).await?;
                let base = self.guest_preset(serial).await.context("专属沙箱已退出")?;
                let pinned=preflight::context(c,&base);
                let key=string_arg(&a,"check")?;
                let command = match key {
                    "system"=>"echo Android $(getprop ro.build.version.release); echo API $(getprop ro.build.version.sdk); echo ABI $(getprop ro.product.cpu.abi)",
                    "display"=>"wm size && wm density",
                    "battery"=>"dumpsys battery",
                    "space"=>"df -h /data",
                    "memory"=>"cat /proc/meminfo",
                    "uptime"=>"uptime",
                    "app"=>{
                        let status=self.preset_status(c,&json!({"target":"preset","instanceId":generation,"workspaceId":string_arg(&a,"workspaceId")?})).await?;
                        ensure!(status["packageName"].is_string(),"请先选择当前应用");
                        return Ok(json!({"check":key,"text":format!("应用 {}\n安装 {}\n进程 {}",status["packageName"].as_str().unwrap_or("—"),
                        match status["installed"].as_bool(){Some(true)=>"已安装",Some(false)=>"未安装",None=>"未确认"},
                        status["processId"].as_u64().map(|pid|format!("运行中 · PID {pid}")).unwrap_or_else(||"未检测到主进程".into()))}));
                    },
                    _=>bail!("未知自检项目"),
                };
                let text=tokio::time::timeout(std::time::Duration::from_secs(6),adbcmd(&pinned,Some(serial),&["shell",command])).await.context("设备自检超时")??;
                ensure!(self.instance_alive(serial,generation).await,"自检时实例已更换");
                ensure!(!text.is_empty(),"设备没有返回自检结果");
                return Ok(json!({"check":key,"text":text}));
            }
            "emulator.sandbox_status" => {
                if a["target"] == "preset" {
                    ensure!(a["deviceId"].is_null(), "预置状态只检查专属沙箱");
                    return self.preset_status(c, &a).await;
                }
                ensure!(expected.is_none() && a.get("workspaceId").is_none(),
                    "工作区状态必须使用专属沙箱实例");
                let owned=self.owned_endpoint(a["deviceId"].as_str()).await;
                let serial=a["deviceId"].as_str().or_else(||owned.as_ref().map(|(id,_)|id.as_str()));
                if let Some(serial) = serial && let Some(base) = self.guest_preset(serial).await {
                    let context = preflight::context(c, &base);
                    self.verify_owner(&context, serial).await?;
                    return status(&self.profile_state(Some(&base))?, &context, Some(serial)).await;
                }
                return status(&self.state,c,serial).await;
            }
            "emulator.verify" => {
                return assets::verify(
                    if a["target"] == "preset" { preflight::preset() } else { bundle(c) }
                        .context("offline sandbox unavailable")?,
                    c.events.clone(),
                )
                .await;
            }
            "emulator.check_env" => return preflight::check(&self.state, c, &a).await,
            "emulator.app_action" => {
                let serial = string_arg(&a, "deviceId")?;
                let mut result = app_action(c, serial, &a).await?;
                if pinned.is_some() && result["launched"] == true && let Some(package) = result["packageName"].as_str() {
                    let pid = instance::process(c, serial, package, true).await;
                    result["processId"] = json!(pid);
                }
                if let Some(instance) = expected {
                    ensure!(self.instance_alive(serial, instance).await, "专属沙箱已退出或更换");
                    result["instanceId"] = json!(instance);
                }
                emit(&c.events, "emulator.progress", json!({"step":id,"status":"complete"}));
                return Ok(result);
            }
            "emulator.stop" => {
                let serial = string_arg(&a, "deviceId")?;
                let profile = avd_name(c, serial).await.unwrap_or_else(|_| serial.into());
                let result = if let Some(mut guest) = self.owned.lock().await.remove(serial) {
                    Self::close_guest(c, serial, &mut guest).await?;
                    "OK".to_owned()
                } else {
                    ensure!(expected.is_none(), "专属沙箱已退出，请重新启动");
                    adbcmd(c, Some(serial), &["emu", "kill"]).await?
                };
                emit(&c.events, "emulator.progress", json!({"step":id,"status":"complete"}));
                return Ok(json!({"profile":profile,"result":result}));
            }
            _ => {}
        }
        let result = match id {
            "emulator.setup_sandbox" => setup_sandbox(self,c, string_arg(&a, "deviceId")?).await?,
            "emulator.bind" => {
                let addr = local_addr(string_arg(&a, "address")?)?.to_string();
                let out = adbcmd(c, None, &["connect", &addr]).await?;
                ensure!(out.contains("connected to"), "{out}");
                json!({"address":addr,"result":out})
            }
            "emulator.quick_launch"=>self.quick_launch(c,&a).await?,
            "emulator.launch" => {
                ensure!(a["target"] != "preset", "请通过专属沙箱入口启动");
                self.launch(c, &a, None).await?
            }
            "emulator.download" if a["component"]=="platform-tools" => {
                ensure!(a["mirror"].is_null(),"普通平台工具只检查随包缓存，不连接镜像站");
                let base=preflight::preset().context("找不到本地平台工具")?;
                return tokio::task::spawn_blocking(move || assets::platform_cache(&base)).await?;
            }
            "emulator.download" => {
                assets::download(
                    &self.state,
                    string_arg(&a, "component")?,
                    a["mirror"].as_str(),
                    &c.events,
                )
                .await?
            }
            "emulator.provision" => self.provision(c, &a).await?,
            "emulator.snapshot" => {
                let serial = string_arg(&a, "deviceId")?;
                let profile = avd_name(c, serial).await?;
                self.snapshot(c, serial, &profile, &a).await?
            }
            _ => bail!("unknown emulator operation"),
        };
        emit(
            &c.events,
            "emulator.progress",
            json!({"step":id,"status":if result["ready"] == false {"partial"} else {"complete"}}),
        );
        Ok(result)
    }
}

#[test]
fn device_pem_verification_handles_adb_line_endings() {
    let pem = "-----BEGIN CERTIFICATE-----\nQUJDRA==\n-----END CERTIFICATE-----\n";
    let windows = pem.replace("QUJDRA==", "QUJD\nRA==").replace('\n', "\r\n");
    assert!(same_certificate(&format!("Certificate info\n{windows}"), pem));
    assert!(!same_certificate(&pem.replace("QUJD", "QUJE"), pem));
    assert!(!same_certificate(&pem.replace("-----END CERTIFICATE-----", ""), pem));
    assert!(!same_certificate("", ""));
}

#[test]
fn sync_profile_replaces_only_cpu_and_memory_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.ini");
    fs::write(
        &path,
        "# preserved\nhw.cpu.ncore = 1\nhw.ramSize=2048\nhw.cpu.ncore=2\nhw.keyboard=yes\n",
    )
    .unwrap();
    let mut runtime = AppSettings::default().runtime;
    runtime.emulator_cores = 8;
    runtime.emulator_memory_mb = 6144;
    sync_hardware(&path, &runtime).unwrap();
    sync_hardware(&path, &runtime).unwrap();
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        "# preserved\nhw.keyboard=yes\nhw.cpu.ncore=8\nhw.ramSize=6144\n"
    );
}
