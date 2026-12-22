//! Host-only diagnostics. This path must never enumerate devices or start an ADB server.
use super::*;

pub const CHECKS: [&str; 7] = [
    "manifest",
    "profile",
    "image",
    "emulator",
    "adb",
    "acceleration",
    "storage",
];
const PROFILE: &str = "profiles/Megumin-Lab.avd/config.ini";
const LABELS: [&str; 7] = [
    "预置清单",
    "沙箱配置",
    "系统镜像文件",
    "模拟器版本",
    "ADB 版本",
    "硬件加速",
    "数据盘空间",
];

/// Only the installed preset or an explicit deployment override can be a default.
/// In particular an SDK in PATH, the user's AVD directory and old release trees
/// are never candidates. Keep a broken preset visible for diagnosis.
pub fn preset() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("MEGUMIN_PRESET_DIR") {
        let dir = PathBuf::from(path);
        return dir.is_absolute().then_some(dir);
    }
    let exe = std::env::current_exe().ok()?;
    installed_preset(exe.parent()?)
}

fn installed_preset(parent: &Path) -> Option<PathBuf> {
    let dir = parent.join("sandbox");
    if !dir.is_dir() && parent.file_name().is_some_and(|n| n == "cli") {
        let root = parent.parent()?;
        return [root.join("sandbox"), root.join("desktop/sandbox")]
            .into_iter()
            .find(|p| p.is_dir());
    }
    dir.is_dir().then_some(dir)
}

/// The settings copy lives for a single call. Do not save detected paths into
/// the user's custom runtime or reuse that runtime to run the bundled SDK.
pub fn context(c: &ToolContext, base: &Path) -> ToolContext {
    let mut pinned = c.clone();
    let settings = Arc::make_mut(&mut pinned.settings);
    let sdk = base.join("sdk");
    let adb = sdk.join("platform-tools").join(executable("adb"));
    settings.storage.sandbox_dir = base.to_string_lossy().into_owned();
    settings.runtime.sandbox_dir = settings.storage.sandbox_dir.clone();
    settings.runtime.sdk_path = sdk.to_string_lossy().into_owned();
    settings.runtime.adb_path = adb.to_string_lossy().into_owned();
    pinned
}

pub fn is_pinned(c: &ToolContext) -> bool {
    let runtime = &c.settings.runtime;
    let sdk = Path::new(&runtime.sandbox_dir).join("sdk");
    !runtime.sandbox_dir.is_empty()
        && c.settings.storage.sandbox_dir == runtime.sandbox_dir
        && Path::new(&runtime.sdk_path) == sdk
        && Path::new(&runtime.adb_path) == sdk.join("platform-tools").join(executable("adb"))
}

pub fn use_preset(args: &Value) -> Result<bool> {
    let instance = instance::requested(args)?;
    if instance.is_some() {
        ensure!(
            args["target"] == "preset" && args["coldBoot"] != true,
            "已有实例不能用于其他启动目标或冷启动"
        );
    }
    let advanced = args["deviceId"].as_str().is_some_and(|v| !v.is_empty())
        || args["profile"].as_str().is_some_and(|v| !v.is_empty())
        || args["autoSetup"] == true
        || args["startProxy"] == true
        || !args["httpProxy"].is_null();
    match args["target"].as_str() {
        Some("preset") => {
            ensure!(
                args.get("workspaceId").is_none() || instance.is_some(),
                "请先启动并选择专属沙箱，再安装当前 APK"
            );
            ensure!(
                !advanced,
                "专属沙箱不接受其他设备、配置或代理选项，请使用高级入口"
            );
            Ok(true)
        }
        Some("custom") => {
            ensure!(
                ["deviceId", "profile"]
                    .iter()
                    .any(|k| args[*k].as_str().is_some_and(|v| !v.is_empty())),
                "请明确指定自选设备或 AVD"
            );
            Ok(false)
        }
        // Preserve callers that explicitly requested an advanced operation.
        None => Ok(!advanced),
        _ => bail!("未知启动目标"),
    }
}

fn profile(base: &Path) -> Result<String> {
    let path = assets::verified_file(base, PROFILE).context("请恢复沙箱的 config.ini")?;
    let ini = fs::read_to_string(path)?;
    let value = |key| {
        ini.lines()
            .filter_map(|l| l.split_once('='))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim())
    };
    ensure!(
        value("AvdId") == Some("Megumin-Lab"),
        "配置名称与专属沙箱不一致"
    );
    let image = value("image.sysdir.1")
        .context("沙箱配置缺少系统镜像目录")?
        .replace('\\', "/");
    ensure!(
        !image.is_empty()
            && Path::new(&image)
                .components()
                .all(|p| matches!(p, std::path::Component::Normal(_))),
        "镜像目录必须位于 SDK 内"
    );
    Ok(format!("sdk/{}", image.trim_end_matches('/')))
}

// Some Windows emulator internals open image and firmware paths through
// narrow-character APIs. Keep the validated SDK and AVD where they are.
pub(super) fn relative_image(base: &Path) -> Result<Option<String>> {
    if !cfg!(windows) || base.to_string_lossy().is_ascii() {
        return Ok(None);
    }
    let image = profile(base)?;
    ensure!(image.is_ascii(), "预置镜像在 SDK 内的相对路径应只含英文字符和数字");
    assets::verified_file(base, "sdk/emulator/lib/pc-bios/bios-256k.bin")
        .context("模拟器固件缺失或校验失败，请恢复完整的随包 SDK")?;
    Ok(Some(format!("{image}/")))
}

pub fn android_target(base: &Path) -> Result<String> {
    let image = profile(base)?;
    let target = image
        .strip_prefix("sdk/system-images/")
        .and_then(|p| p.split('/').next())
        .context("未识别 Android 镜像版本")?;
    let version = target
        .strip_prefix("android-")
        .context("未识别 Android 镜像版本")?;
    ensure!(
        version
            .split('.')
            .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())),
        "无效的 Android 镜像版本"
    );
    Ok(target.to_owned())
}

fn image(base: &Path) -> Result<String> {
    let dir = profile(base)?;
    let manifest = assets::manifest(base)?;
    let mut bytes = 0;
    // New Play images ship an explicit empty data disk marker instead of userdata.img.
    let data = if manifest
        .files
        .iter()
        .any(|e| e.path == format!("{dir}/data/empty_data_disk"))
    {
        "data/empty_data_disk"
    } else {
        "userdata.img"
    };
    for file in [
        "kernel-ranchu",
        "ramdisk.img",
        "system.img",
        "vendor.img",
        data,
        "build.prop",
    ] {
        let name = format!("{dir}/{file}");
        let entry = manifest
            .files
            .iter()
            .find(|item| item.path == name)
            .with_context(|| format!("镜像清单缺少 {file}"))?;
        let meta = assets::confined(base, &name)?.metadata()?;
        ensure!(
            meta.is_file() && meta.len() > 0 && meta.len() == entry.bytes,
            "镜像大小异常，请恢复 {file}"
        );
        bytes += entry.bytes;
    }
    Ok(format!(
        "关键文件大小与清单一致（{} MiB），启动待验证",
        bytes >> 20
    ))
}

fn acceleration_code(raw: &str) -> Option<u32> {
    let mut lines = raw.lines().map(str::trim);
    lines.find(|l| *l == "accel:")?;
    lines.next()?.parse().ok()
}

async fn probe(binary: &Path, arg: &str) -> Result<String> {
    let mut cmd = command(binary);
    cmd.arg(arg);
    output_with_timeout(cmd, 8, arg).await
}

fn version(raw: &str, prefix: &str) -> Result<String> {
    let line = raw
        .lines()
        .find(|s| s.starts_with(prefix))
        .context("版本命令没有返回可识别的版本号")?;
    Ok(line.chars().take(120).collect())
}

pub async fn check(state: &Path, c: &ToolContext, args: &Value) -> Result<Value> {
    // Legacy check_env callers may have configured an SDK without a bundled AVD.
    let target = args["target"].as_str().unwrap_or_else(|| {
        if preset().is_some() {
            "preset"
        } else {
            "custom"
        }
    });
    ensure!(matches!(target, "preset" | "custom"), "未知检查目标");
    let selected = args["check"].as_str();
    ensure!(selected.is_none_or(|id| CHECKS.contains(&id)), "未知检查项");
    let is_preset = target == "preset";
    let base = if is_preset {
        preset()
    } else if !c.settings.runtime.sandbox_dir.is_empty() {
        Some(PathBuf::from(&c.settings.runtime.sandbox_dir))
    } else {
        bundle(c)
    };
    let sdk = if is_preset {
        base.as_ref().map(|b| b.join("sdk"))
    } else if !c.settings.runtime.sdk_path.is_empty() {
        Some(PathBuf::from(&c.settings.runtime.sdk_path))
    } else {
        sdk(c, false)
    };
    let adb = if is_preset {
        sdk.as_ref()
            .map(|s| s.join("platform-tools").join(executable("adb")))
    } else if !c.settings.runtime.adb_path.is_empty() {
        Some(PathBuf::from(&c.settings.runtime.adb_path))
    } else {
        adb(c).ok()
    };
    let free = state.ancestors().find(|p| p.is_dir()).and_then(available);
    let mut checks = Vec::new();
    let mut acceleration = None;
    let bundle_dir = || {
        base.as_deref()
            .context("未找到离线沙箱，请恢复应用旁的 sandbox 文件夹")
    };
    let emulator = || -> Result<PathBuf> {
        if is_preset {
            assets::verified_file(
                bundle_dir()?,
                &format!("sdk/emulator/{}", executable("emulator")),
            )
            .context("请恢复预置模拟器程序")
        } else {
            Ok(sdk
                .as_ref()
                .context("未发现 Android SDK")?
                .join("emulator")
                .join(executable("emulator")))
        }
    };
    for (id, label) in CHECKS.into_iter().zip(LABELS) {
        if selected.is_some_and(|value| value != id) {
            continue;
        }
        let mut status = "passed";
        let result: Result<String> = async {
            match id {
                "manifest" => {
                    let m =
                        assets::manifest(bundle_dir()?).context("请检查 sandbox-manifest.json")?;
                    ensure!(!m.files.is_empty(), "离线清单为空");
                    Ok(format!("清单可读，共 {} 项，未做全量校验", m.files.len()))
                }
                "profile" => android_target(bundle_dir()?)
                    .map(|target| format!("Megumin-Lab · {target} 配置校验通过")),
                "image" => image(bundle_dir()?),
                "emulator" => {
                    let mut info = version(
                        &probe(&emulator()?, "-version").await?,
                        "Android emulator version ",
                    )?;
                    if is_preset && relative_image(bundle_dir()?)?.is_some() {
                        info.push_str(" · 已核对固件，将使用相对镜像路径。如启动超时，请将完整目录移至较短的英文路径。");
                    }
                    Ok(info)
                },
                "adb" => {
                    let bin = if is_preset {
                        assets::verified_file(
                            bundle_dir()?,
                            &format!("sdk/platform-tools/{}", executable("adb")),
                        )
                        .context("请恢复预置 ADB 程序")?
                    } else {
                        adb.clone().context("请检查 ADB 路径")?
                    };
                    version(
                        &probe(&bin, "version").await?,
                        "Android Debug Bridge version ",
                    )
                }
                "acceleration" => {
                    let raw = probe(&emulator()?, "-accel-check").await?;
                    match acceleration_code(&raw) {
                        Some(0) => (),
                        Some(_) => status = "failed",
                        None => status = "unverified",
                    }
                    Ok(raw.chars().take(320).collect())
                }
                "storage" => match free {
                    Some(n) => {
                        ensure!(n >= 2 << 30, "不足 2 GiB，请先腾出沙箱数据分区所需的空间");
                        Ok(format!("{:.1} GiB 可用", n as f64 / 1073741824.0))
                    }
                    None => {
                        status = "unverified";
                        Ok("无法读取磁盘剩余空间".into())
                    }
                },
                _ => unreachable!(),
            }
        }
        .await;
        let detail = result.unwrap_or_else(|e| {
            status = "failed";
            format!("{e:#}")
        });
        if id == "acceleration" {
            acceleration = Some(detail.clone());
        }
        checks.push(json!({"id":id, "label":label, "status":status, "detail":detail}));
    }
    // A single retry cannot attest to the other checks. No host check certifies a running guest.
    let can_launch = selected
        .is_none()
        .then(|| checks.iter().all(|row| row["status"] == "passed"));
    Ok(json!({
        "arch":std::env::consts::ARCH,"os":std::env::consts::OS,"sdk":sdk,"adb":adb,
        "freeBytes":free,"acceleration":acceleration,"sandboxDir":base,"target":target,
        "checks":checks,"canLaunch":can_launch,"booted":null,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn fixture(base: &Path, version: &str, empty: bool) -> Result<()> {
        let image = format!("system-images/android-{version}/google_apis/x86_64");
        let data = if empty {
            "data/empty_data_disk"
        } else {
            "userdata.img"
        };
        let mut files = vec![];
        let mut put = |name: &str, text: &str| -> Result<()> {
            let dest = base.join(name);
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::write(dest, text)?;
            files.push(json!({"path":name,"bytes":text.len(),"sha256":format!("{:x}",Sha256::digest(text))}));
            Ok(())
        };
        put(
            PROFILE,
            &format!("AvdId=Megumin-Lab\nimage.sysdir.1={image}/\n"),
        )?;
        for file in [
            "kernel-ranchu",
            "ramdisk.img",
            "system.img",
            "vendor.img",
            data,
            "build.prop",
        ] {
            put(&format!("sdk/{image}/{file}"), "fixture")?;
        }
        fs::write(
            base.join("sandbox-manifest.json"),
            json!({"schemaVersion":1,"files":files,"components":[]}).to_string(),
        )?;
        Ok(())
    }

    fn test_context() -> ToolContext {
        let mut settings = AppSettings::default();
        settings.runtime.adb_path = "advanced-ADB".into();
        settings.runtime.sandbox_dir = "advanced-image".into();
        ToolContext {
            settings: Arc::new(settings),
            active: None,
            events: tokio::sync::broadcast::channel(8).0,
            cancel: CancellationToken::new(),
            hooks: vec![],
            extensions: Default::default(),
        }
    }

    #[test]
    fn rejects_mixed_launch_targets_before_device_access() {
        assert!(use_preset(&json!({})).unwrap());
        assert!(
            use_preset(&json!({"target":"preset","workspaceId":"qa","instanceId":"test"})).unwrap()
        );
        assert!(use_preset(&json!({"target":"preset","workspaceId":"qa"})).is_err());
        assert!(
            use_preset(&json!({"target":"preset","instanceId":"test","coldBoot":true})).is_err()
        );
        assert!(
            use_preset(&json!({"target":"custom","instanceId":"test","deviceId":"external"}))
                .is_err()
        );
        assert!(use_preset(&json!({"instanceId":"test"})).is_err());
        assert!(use_preset(&json!({"target":"custom"})).is_err());
        assert!(!use_preset(&json!({"target":"custom","profile":"Lab"})).unwrap());
        assert!(!use_preset(&json!({"deviceId":"legacy"})).unwrap());
        for (key, value) in [
            ("deviceId", json!("emulator-5554")),
            ("profile", json!("personal")),
            ("startProxy", json!(true)),
            ("autoSetup", json!(true)),
            ("httpProxy", json!("set")),
        ] {
            let mut mixed = json!({"target":"preset"});
            mixed[key] = value;
            assert!(use_preset(&mixed).is_err(), "{key}");
        }
    }

    #[test]
    fn pinned_paths_are_ephemeral_and_guest_storage_is_versioned() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let emu = Emulator::new(dir.path().join("settings"));
        let original = test_context();
        let mut states = vec![];
        for (ver, empty) in [("30", false), ("37.0", true)] {
            let base = dir.path().join(ver);
            fixture(&base, ver, empty)?;
            let pinned = context(&original, &base);
            assert!(is_pinned(&pinned));
            assert!(!is_pinned(&original));
            assert_eq!(
                PathBuf::from(&pinned.settings.runtime.adb_path),
                base.join("sdk/platform-tools").join(executable("adb"))
            );
            assert_eq!(original.settings.runtime.adb_path, "advanced-ADB");
            assert_eq!(original.settings.runtime.sandbox_dir, "advanced-image");
            assert!(image(&base).is_ok());
            let state = emu.profile_state(Some(&base))?;
            let home = profile_home(&state, &base)?;
            let ini = fs::read_to_string(home.join("Megumin-Lab.ini"))?;
            assert!(ini.contains(&format!("target=android-{ver}")));
            states.push(state);
            fs::write(
                base.join(format!(
                    "sdk/system-images/android-{ver}/google_apis/x86_64/system.img"
                )),
                "bad",
            )?;
            assert!(image(&base).is_err());
            fs::write(base.join(PROFILE), "broken")?;
            assert!(profile(&base).is_err());
        }
        assert_ne!(states[0], states[1]);
        assert_ne!(states[0], emu.profile_state(None)?);
        Ok(())
    }

    #[test]
    fn standalone_and_cli_bundles_resolve_without_searching_user_folders() -> Result<()> {
        let root = tempfile::tempdir()?;
        let cli = root.path().join("cli");
        let desktop = root.path().join("desktop");
        assert_eq!(installed_preset(&cli), None);
        fs::create_dir_all(desktop.join("sandbox"))?;
        assert_eq!(installed_preset(&cli), Some(desktop.join("sandbox")));
        assert_eq!(installed_preset(&desktop), Some(desktop.join("sandbox")));
        fs::create_dir_all(root.path().join("sandbox"))?;
        assert_eq!(installed_preset(&cli), Some(root.path().join("sandbox")));
        assert_eq!(installed_preset(&root.path().join("unrelated")), None);
        Ok(())
    }

    #[test]
    fn acceleration_needs_a_positive_result_not_a_brand_name() {
        assert_eq!(acceleration_code("accel:\r\n0\r\nWHPX usable"), Some(0));
        assert_eq!(acceleration_code("accel:\n3\nWHPX unavailable"), Some(3));
        assert_eq!(acceleration_code("WHPX unavailable"), None);
    }

    #[tokio::test]
    async fn stale_instances_cannot_start_a_guest_or_target_an_unowned_device() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let c = test_context();
        let emu = Emulator::new(dir.path().to_owned());
        let serial = "emulator-5580";
        let stale = "instance_stale";
        assert!(!emu.is_preset(serial).await);
        assert!(!emu.instance_alive(serial, stale).await);
        assert!(emu.verify_instance(&c, serial, stale).await.is_err());
        let direct = json!({"target":"preset","profile":"Megumin-Lab"});
        let err = emu
            .invoke_tool("emulator.launch", direct, &c)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("专属沙箱入口"), "{err}");
        let args = json!({"instanceId":stale,"target":"preset"});
        for tool in ["emulator.quick_launch", "emulator.sandbox_status"] {
            assert!(
                emu.invoke_tool(tool, args.clone(), &c).await.is_err(),
                "{tool}"
            );
        }
        for tool in ["emulator.stop", "emulator.app_action"] {
            let args = json!({"deviceId":serial, "instanceId":stale, "action":"launch"});
            let err = emu.invoke_tool(tool, args, &c).await.unwrap_err();
            assert!(err.to_string().contains("实例已失效"), "{tool}: {err}");
        }
        assert!(emu.owned.lock().await.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn retry_is_scoped_and_does_not_certify_boot() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let c = test_context();
        let emu = Emulator::new(dir.path().to_owned());
        let row = emu
            .invoke_tool(
                "emulator.check_env",
                json!({"target":"preset","check":"storage"}),
                &c,
            )
            .await?;
        assert_eq!(row["checks"].as_array().unwrap().len(), 1);
        assert_eq!(row["checks"][0]["id"], "storage");
        assert!(row["canLaunch"].is_null() && row["booted"].is_null());
        assert!(
            emu.invoke_tool("emulator.check_env", json!({"check":"unknown"}), &c)
                .await
                .is_err()
        );
        assert!(
            emu.invoke_tool(
                "emulator.quick_launch",
                json!({"target":"preset","deviceId":"external"}),
                &c
            )
            .await
            .is_err()
        );
        assert!(
            emu.invoke_tool(
                "emulator.sandbox_status",
                json!({"target":"preset","deviceId":"external"}),
                &c
            )
            .await
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn partial_or_skipped_results_never_claim_readiness() {
        let boot = json!({"id":"boot","ok":true});
        assert_eq!(launch_results(&[], true)["ready"], false);
        assert_eq!(
            launch_results(std::slice::from_ref(&boot), false)["sandboxReady"],
            false
        );
        assert_eq!(
            launch_results(std::slice::from_ref(&boot), true)["sandboxReady"],
            true
        );
        for step in [
            json!({"id":"autoSetup","ok":false}),
            json!({"id":"autoSetup","ok":true,"skipped":true}),
            json!({"id":"autoSetup","ok":true,"error":"incomplete"}),
            json!({"id":"autoSetup"}),
        ] {
            let summary = launch_results(&[boot.clone(), step], true);
            assert_eq!(summary["booted"], true);
            assert_eq!(summary["ready"], false);
            assert_eq!(summary["sandboxReady"], false);
            assert_eq!(summary["failedSteps"], json!(["autoSetup"]));
        }
    }
}
