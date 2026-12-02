//! Local Android development devices and portable, independently verified sandbox profiles.
mod assets;
mod discover;
use discover::*;
use megumin_plugin_api::*;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
};
const ID: &str = "plugin.emulator";
pub struct Emulator {
    state: PathBuf,
    change: tokio::sync::Mutex<()>,
    last_lab_headless: std::sync::atomic::AtomicBool,
}
impl Emulator {
    pub fn new(state: PathBuf) -> Self {
        Self {
            state,
            change: Default::default(),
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
    atomic(
        &home.join("Megumin-Lab.ini"),
        format!(
            "avd.ini.encoding=UTF-8\npath={}\ntarget=android-30\n",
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

/// Stages the public PEM for Android's user-confirmed certificate installation.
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
    let store = if sdk.is_some_and(|n| n >= 34) {
        "/apex/com.android.conscrypt/cacerts"
    } else {
        "/system/etc/security/cacerts"
    };
    let system_path = format!("{store}/{hash}.0");
    if let Ok(existing) = adbcmd(c, Some(device), &["shell", "cat", &system_path]).await
        && same_certificate(&existing, pem)
    {
        return Ok(
            json!({"installedSystem":true,"hash":hash,"path":system_path,"androidSdk":sdk,"message":"已核对系统证书内容"}),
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
        "已打开安全设置，请选择安装 CA 证书并选取下载目录中的 megumin-debug-ca.crt"
    } else {
        "证书已复制到下载目录，请手动打开安全设置并安装 CA 证书"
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
async fn status(c: &ToolContext, serial: Option<&str>) -> Result<Value> {
    let base = bundle(c);
    let catalog = base.as_ref().map(|p| assets::manifest(p)).transpose();
    let catalog_error = catalog.as_ref().err().map(ToString::to_string);
    let mut out = json!({"bundle":base,"profile":"Megumin-Lab","components":catalog.ok().flatten().map(|m|m.components).unwrap_or_default(),"catalogError":catalog_error,"device":null});
    if let Some(serial) = serial {
        ensure!(
            megumin_dynamic::screen::local_device(serial),
            "无效设备序列号"
        );
        let uid = adbcmd(c, Some(serial), &["shell", "id", "-u"]).await?;
        let qemu = adbcmd(c, Some(serial), &["shell", "getprop", "ro.kernel.qemu"]).await?;
        ensure!(
            uid == "0"
                || qemu == "1"
                || serial
                    .strip_prefix("emulator-")
                    .and_then(|s| s.parse::<u16>().ok())
                    .is_some(),
            "请选择已连接的本地模拟器或具有 Root 权限的设备"
        );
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
        out["device"] = json!({"serial":serial,"booted":boot=="1","abi":abi,"debuggable":debug=="1","adbRoot":uid=="0","magiskVersion":magisk,"lsposedDirectoryVisible":lsposed=="present","fridaPid":frida,"userCertificateFiles":cert.lines().collect::<Vec<_>>()})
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
async fn setup_sandbox(c: &ToolContext, device: &str) -> Result<Value> {
    let checks = status(c, Some(device)).await?;
    let guest = &checks["device"];
    let root = guest["adbRoot"] == true;
    let mut steps = vec![json!({
        "id":"adbRoot", "label":"检查设备权限", "ok":root, "skipped":false,
        "detail":if root {"ADB 当前具有 Root 权限"} else {"当前使用普通 ADB shell"}
    })];
    let (trusted, user_action, detail) = match prepare_ca(c, device).await {
        Ok(v) => (
            v["installedSystem"] == true,
            v["copied"].is_string(),
            v["message"].clone(),
        ),
        Err(e) => (false, false, json!(e.to_string())),
    };
    steps.push(json!({"id":"ca","label":"核对证书并准备用户导入","ok":trusted,"skipped":false,"detail":detail}));
    let frida = guest["fridaPid"].as_str().is_some_and(|s| !s.is_empty());
    for (id, label, present) in [
        ("frida", "检查 Frida 服务", frida),
        (
            "magisk",
            "检查 Magisk",
            guest["magiskVersion"]
                .as_str()
                .is_some_and(|s| !s.is_empty()),
        ),
        (
            "lsposed",
            "检查 LSPosed",
            guest["lsposedDirectoryVisible"] == true,
        ),
    ] {
        steps.push(json!({"id":id,"label":label,"ok":present,"skipped":!present,"detail":if present {"已检测到"} else {"当前未检测到"}}));
    }
    Ok(
        json!({"deviceId":device,"ready":trusted && frida && root,"userActionRequired":user_action,"steps":steps}),
    )
}
async fn install_workspace(c: &ToolContext, id: &str) -> Result<()> {
    let w=c.workspace()?;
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
impl Emulator {
    async fn launch(&self, c: &ToolContext, a: &Value, snapshot: Option<&str>) -> Result<Value> {
        let name = string_arg(a, "profile")?;
        ensure!(valid_name(name), "invalid profile");
        let full = name == "Megumin-Lab" && bundle(c).is_some();
        let home = if full {
            profile_home(&self.state, &bundle(c).unwrap())?
        } else {
            avd_dirs()
                .into_iter()
                .find(|d| names(d).iter().any(|n| n == name))
                .context("AVD profile unavailable")?
        };
        let runtime = &c.settings.runtime;
        let gpu = a.get("gpu").map(|v| v.as_str().context("GPU 模式须为字符串")).transpose()?.unwrap_or(&runtime.emulator_gpu);
        ensure!(RuntimeSettings::valid_gpu(gpu), "未知 GPU 模式");
        if name == "Megumin-Lab" {
            let ini = home.join("Megumin-Lab.ini");
            let config = fs::read_to_string(ini)?.lines()
                .find_map(|line| line.trim().strip_prefix("path=")).map(PathBuf::from)
                .unwrap_or_else(|| home.join("Megumin-Lab.avd")).join("config.ini");
            sync_hardware(&config, runtime)?;
        }
        let root = sdk(c, full).context("Android emulator runtime unavailable")?;
        let bin = root.join("emulator").join(executable("emulator"));
        let mut cmd = command(&bin);
        cmd.kill_on_drop(false)
            .args(["-avd", name, "-no-metrics", "-no-boot-anim"])
            .args(["-gpu", gpu, "-cores", &runtime.emulator_cores.to_string(), "-memory", &runtime.emulator_memory_mb.to_string()])
            .env("ANDROID_AVD_HOME", home)
            .env("ANDROID_HOME", &root)
            .env("ANDROID_SDK_ROOT", &root);
        if full || a["headless"] == true {
            cmd.args(["-no-snapshot-save", "-no-audio"]);
        }
        if let Some(name) = snapshot {
            cmd.args(["-snapshot", name]);
        }
        if a["headless"] == true {
            cmd.arg("-no-window");
        }
        if let Some(port) = a["port"].as_u64() {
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
        let mut proc = cmd.spawn()?;
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        ensure!(
            proc.try_wait()?.is_none(),
            "emulator exited; see emulator.log"
        );
        if full {
            self.last_lab_headless
                .store(a["headless"] == true, std::sync::atomic::Ordering::Relaxed);
        }
        let pid = proc.id();
        tokio::spawn(async move {
            let _ = proc.wait().await;
        });
        Ok(json!({"profile":name,"pid":pid,"status":"starting"}))
    }
    async fn quick_launch(&self,c:&ToolContext,a:&Value)->Result<Value>{
        let (serial,started)=if let Some(s)=a["deviceId"].as_str().filter(|s|!s.is_empty()){
            ensure!(megumin_dynamic::screen::local_device(s),"无效设备序列号");(s.to_string(),false)
        }else{
            let profile=string_arg(a,"profile")?;
            let _=adbcmd(c,None,&["start-server"]).await?;
            let devices=megumin_dynamic::adb::AdbClient::default().devices().await?;
            let mut existing=None;
            for d in devices.iter().filter(|d|d.id.starts_with("emulator-")){
                if avd_name(c,&d.id).await.is_ok_and(|s|s==profile){existing=Some(d.id.clone());break}
            }
            if let Some(serial)=existing{(serial,false)}else{
                let port=(5554u16..5682).step_by(2).find(|p|std::net::TcpListener::bind(("127.0.0.1",*p)).is_ok() && std::net::TcpListener::bind(("127.0.0.1",*p+1)).is_ok()).context("没有空闲的模拟器端口")?;
                self.launch(c,&json!({"profile":profile,"port":port,"headless":true}),None).await?;
                (format!("emulator-{port}"),true)
            }
        };
        let mut booted=false;
        for _ in 0..180{
            if adbcmd(c,Some(&serial),&["shell","getprop","sys.boot_completed"]).await.is_ok_and(|s|s=="1"){booted=true;break}
            if started && let Some(port)=serial.strip_prefix("emulator-").and_then(|v|v.parse().ok()){let _=megumin_dynamic::adb::AdbClient::default().register_emulator(port).await;}
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        }
        ensure!(booted,"等待模拟器启动超时");
        if c.active.is_none(){return Ok(json!({"deviceId":serial,"started":started,"installed":false}))}
        let w=c.workspace()?;
        if let Some(expected)=a["workspaceId"].as_str(){ensure!(w.snapshot.read().id==expected,"活动样本已切换")}
        install_workspace(c,&serial).await?;
        let launched=app_action(c,&serial,&json!({"action":"restart"})).await;
        Ok(json!({"deviceId":serial,"started":started,"installed":true,"launched":launched.is_ok(),"launchError":launched.err().map(|e|e.to_string())}))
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
        let name = args["name"].as_str().unwrap_or("Clean-Lab");
        ensure!(valid_name(name), "invalid snapshot name");
        let mut cmd = vec!["emu", "avd", "snapshot", action];
        if action != "list" {
            cmd.push(name);
        }
        let managed = profile == "Megumin-Lab" && bundle(c).is_some();
        let markers = self.state.join("sandbox/snapshot-markers");
        let marker_file = markers.join(format!("{name}.txt"));
        if action == "save" && managed {
            fs::create_dir_all(&markers)?;
            let marker = format!("/data/local/tmp/{}", id("megumin_snapshot"));
            adbcmd(c, Some(serial), &["shell", "touch", &marker]).await?;
            let saved = adbcmd(c, Some(serial), &cmd).await;
            let removed = adbcmd(c, Some(serial), &["shell", "rm", "-f", &marker]).await;
            let result = saved?;
            ensure!(
                result.lines().any(|l| l.trim() == "OK"),
                "snapshot save unconfirmed: {result}"
            );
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

        let saved = self
            .state
            .join("sandbox/avd/Megumin-Lab.avd/snapshots")
            .join(name);
        ensure!(
            saved.join("snapshot.pb").is_file(),
            "saved snapshot not found"
        );
        let port: u16 = serial
            .strip_prefix("emulator-")
            .context("expected emulator serial")?
            .parse()?;
        let marker = match fs::read_to_string(&marker_file) {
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
        };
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
            let headless = self
                .last_lab_headless
                .load(std::sync::atomic::Ordering::Relaxed);
            self.launch(
                c,
                &json!({"profile":profile,"port":port,"headless":headless}),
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
                .context("guest did not restore the saved snapshot marker")?;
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
        Ok(json!({"profile":profile,"action":action,"result":"OK","restarted":restarted}))
    }

    async fn provision(&self, c: &ToolContext, a: &Value) -> Result<Value> {
        let serial = string_arg(a, "deviceId")?;
        let component = string_arg(a, "component")?;
        if component == "ca" {
            return prepare_ca(c,serial).await;
        }
        verified_guest(c, serial).await?;
        let base = bundle(c).context("select an offline sandbox directory")?;
        match component {
            "adbRoot" => {
                let debuggable =
                    adbcmd(c, Some(serial), &["shell", "getprop", "ro.debuggable"]).await?;
                ensure!(debuggable == "1", "requires userdebug image");
                let attempt = adbcmd(c, Some(serial), &["root"]).await;
                let msg = attempt.unwrap_or_else(|e| e.to_string());
                let mut ready = false;
                for _ in 0..30 {
                    if adbcmd(c, Some(serial), &["shell", "id", "-u"])
                        .await
                        .is_ok_and(|uid| uid == "0")
                    {
                        ready = true;
                        break;
                    }
                    if let Some(port) = serial.strip_prefix("emulator-").and_then(|s| s.parse::<u16>().ok()) {
                        let _ = megumin_dynamic::adb::AdbClient::default()
                            .register_emulator(port)
                            .await;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                }
                ensure!(ready, "debug adbd root unavailable: {msg}");
                Ok(json!({"component":component,"active":true,"message":msg}))
            }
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
                Ok(
                    json!({"installedManager":true,"source":"https://github.com/topjohnwu/Magisk","message":"管理应用已安装，可在设备中检查 Magisk 内核状态。"}),
                )
            }
            "frida" => {
                let abi =
                    adbcmd(c, Some(serial), &["shell", "getprop", "ro.product.cpu.abi"]).await?;
                ensure!(abi == "x86_64", "sandbox ABI mismatch");
                let path =
                    assets::verified_file(&base, "modules/frida-server-17.9.5-android-x86_64")?;
                let dst = "/data/local/tmp/megumin-frida-server";
                adbcmd(
                    c,
                    Some(serial),
                    &["push", path.to_str().context("invalid path")?, dst],
                )
                .await?;
                adbcmd(c, Some(serial), &["shell", "chmod", "0755", dst]).await?;
                let version = adbcmd(c, Some(serial), &["shell", dst, "--version"]).await?;
                ensure!(
                    version == "17.9.5",
                    "unexpected Frida Server version: {version}"
                );
                Ok(
                    json!({"component":component,"binary":dst,"version":version,"message":"已在沙箱内执行版本自检。"}),
                )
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
                Ok(
                    json!({"component":component,"copied":dst,"message":"已校验并复制模块包到测试设备下载目录。"}),
                )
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
        let d = json!({"deviceId":s});
        [
            ("setup_sandbox","检查模拟器并准备用户证书导入","DynamicInstrument",d.clone(),vec!["deviceId"]),
            ("quick_launch","启动模拟器并安装当前 APK","DynamicInstrument",json!({"deviceId":s,"profile":s,"workspaceId":s}),vec![]),
            ("app_action","管理设备应用","DynamicInstrument",json!({"deviceId":s,"action":s,"workspaceId":s,"packageName":s}),vec!["deviceId","action"]),
            (
                "detect",
                "Discover local emulator profiles and devices",
                "DynamicObserve",
                json!({}),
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
                json!({"profile":s,"port":{"type":"integer"},"gpu":{"type":"string","enum":["auto","host","angle_indirect","swiftshader_indirect"]},"headless":{"type":"boolean"}}),
                vec!["profile"],
            ),
            (
                "stop",
                "Shut down a selected AVD",
                "DynamicInstrument",
                d.clone(),
                vec!["deviceId"],
            ),
            (
                "snapshot",
                "List, save or restore an AVD snapshot",
                "DynamicInstrument",
                json!({"deviceId":s,"action":s,"name":s}),
                vec!["deviceId", "action"],
            ),
            (
                "check_env",
                "Check host virtualization, free disk space and tool availability",
                "DynamicObserve",
                json!({}),
                vec![],
            ),
            (
                "sandbox_status",
                "Inspect offline inventory and live sandbox modules",
                "DynamicObserve",
                d.clone(),
                vec![],
            ),
            (
                "verify",
                "Verify offline files against the release manifest",
                "DynamicObserve",
                json!({}),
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
                "Resume and verify a pinned release component",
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
        match id {
            "emulator.detect" => return Ok(detect(c).await),
            "emulator.sandbox_status" => return status(c, a["deviceId"].as_str()).await,
            "emulator.verify" => {
                return assets::verify(
                    bundle(c).context("offline sandbox unavailable")?,
                    c.events.clone(),
                )
                .await;
            }
            "emulator.check_env" => {
                let sdk = sdk(c, true);
                let accel = if let Some(dir) = &sdk {
                    let mut cmd = command(&dir.join("emulator").join(executable("emulator")));
                    cmd.arg("-accel-check");
                    output(cmd).await.unwrap_or_else(|e| e.to_string())
                } else {
                    "Android Emulator unavailable".into()
                };
                return Ok(
                    json!({"arch":std::env::consts::ARCH,"os":std::env::consts::OS,"sdk":sdk,"adb":adb(c).ok(),"freeBytes":available(&self.state),"acceleration":accel}),
                );
            }
            _ => {}
        }
        let _lock = self.change.lock().await;
        let result = match id {
            "emulator.setup_sandbox" => setup_sandbox(c, string_arg(&a, "deviceId")?).await?,
            "emulator.bind" => {
                let addr = local_addr(string_arg(&a, "address")?)?.to_string();
                let out = adbcmd(c, None, &["connect", &addr]).await?;
                ensure!(out.contains("connected to"), "{out}");
                json!({"address":addr,"result":out})
            }
            "emulator.quick_launch"=>self.quick_launch(c,&a).await?,
            "emulator.app_action"=>app_action(c,string_arg(&a,"deviceId")?,&a).await?,
            "emulator.launch" => self.launch(c, &a, None).await?,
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
            "emulator.stop" | "emulator.snapshot" => {
                let serial = string_arg(&a, "deviceId")?;
                let profile = avd_name(c, serial).await?;
                if id == "emulator.stop" {
                    json!({"profile":profile,"result":adbcmd(c,Some(serial),&["emu","kill"]).await?})
                } else {
                    self.snapshot(c, serial, &profile, &a).await?
                }
            }
            _ => bail!("unknown emulator operation"),
        };
        emit(
            &c.events,
            "emulator.progress",
            json!({"step":id,"status":"complete"}),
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
