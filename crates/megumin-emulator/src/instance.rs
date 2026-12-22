//! Bind a client-visible generation to a live, verified preset guest. The
//! generation is never the Android owner nonce and cannot replace its check.
use super::*;
use std::{net::SocketAddr, time::Duration};

pub(super) fn endpoint() -> SocketAddr {
    megumin_dynamic::adb::AdbClient::default().address
}

pub(super) fn requested(args: &Value) -> Result<Option<&str>> {
    args.get("instanceId")
        .map(|_| string_arg(args, "instanceId"))
        .transpose()
}

pub(super) fn workspace_package(c: &ToolContext, a: &Value) -> Result<Option<String>> {
    if a.get("workspaceId").is_none() {
        return Ok(None);
    }
    let ws = c.workspace()?;
    let snap = ws.snapshot.read();
    ensure!(snap.id == string_arg(a, "workspaceId")?, "活动样本已切换");
    let name = snap.summary.package_name.clone();
    ensure!(
        megumin_dynamic::valid_package(&name),
        "当前样本没有有效的应用包名"
    );
    Ok(Some(name))
}

impl Emulator {
    /// Keep an exited but still tracked guest classified as a preset. A failed
    /// check must never turn a stale selection into a custom device.
    pub async fn is_preset(&self, serial: &str) -> bool {
        self.owned
            .lock()
            .await
            .get(serial)
            .is_some_and(|g| g.preset.is_some())
    }

    pub(super) async fn preset_generation(&self, serial: &str) -> Result<String> {
        self.owned
            .lock()
            .await
            .get(serial)
            .filter(|g| g.preset.is_some())
            .map(|g| g.instance_id.clone())
            .context("当前设备不属于本次专属沙箱")
    }

    /// Cheap guard for open streams. No commands or network connections.
    pub async fn instance_alive(&self, serial: &str, instance: &str) -> bool {
        self.owned.lock().await.get_mut(serial).is_some_and(|g| {
            g.preset.is_some()
                && g.instance_id == instance
                && g.endpoint == endpoint()
                && matches!(g.child.try_wait(), Ok(None))
        })
    }

    pub async fn verify_instance(
        &self,
        c: &ToolContext,
        serial: &str,
        instance: &str,
    ) -> Result<()> {
        let (base, token) = {
            let mut owned = self.owned.lock().await;
            let g = owned
                .get_mut(serial)
                .filter(|g| g.instance_id == instance)
                .context("专属沙箱实例已失效，请重新选择")?;
            let base = g.preset.as_ref().context("此设备不是专属沙箱")?;
            ensure!(g.child.try_wait()?.is_none(), "专属沙箱已退出，请重新启动");
            ensure!(
                g.endpoint.ip().is_loopback() && g.endpoint == endpoint(),
                "本地 ADB 端点已变更"
            );
            (base.clone(), g.token.clone())
        };
        let pinned = preflight::context(c, &base);
        ensure!(preflight::is_pinned(&pinned), "专属 SDK 路径无效");
        let check = async {
            let owner = adbcmd(
                &pinned,
                Some(serial),
                &["shell", "getprop", "qemu.megumin.owner"],
            )
            .await?;
            ensure!(owner == token, "专属沙箱归属未通过验证，请重新启动");
            verified_guest(&pinned, serial).await?;
            let booted = adbcmd(
                &pinned,
                Some(serial),
                &["shell", "getprop", "sys.boot_completed"],
            )
            .await?;
            ensure!(booted == "1", "专属沙箱尚未完成启动");
            Ok::<_, anyhow::Error>(())
        };
        tokio::time::timeout(Duration::from_secs(8), check)
            .await
            .context("验证专属沙箱超时")??;
        ensure!(
            self.instance_alive(serial, instance).await,
            "验证期间专属沙箱已退出或更换"
        );
        Ok(())
    }

    pub(super) async fn verify_owner(&self, c: &ToolContext, serial: &str) -> Result<()> {
        let generation = self.preset_generation(serial).await?;
        self.verify_instance(c, serial, &generation).await
    }
}

fn parse_installed(output: &str, package: &str) -> Option<bool> {
    let mut seen = false;
    for line in output.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let name = line.strip_prefix("package:")?;
        seen |= name == package;
    }
    Some(seen)
}

pub(super) async fn installed(c: &ToolContext, serial: &str, package: &str) -> Option<bool> {
    if !megumin_dynamic::valid_package(package) {
        return None;
    }
    let output = tokio::time::timeout(
        Duration::from_secs(3),
        adbcmd(
            c,
            Some(serial),
            &["shell", "pm", "list", "packages", package],
        ),
    )
    .await
    .ok()?
    .ok()?;
    parse_installed(&output, package)
}

fn parse_pid(output: &str) -> Option<u32> {
    let mut pids = output.split_whitespace();
    let first = pids.next()?.parse::<u32>().ok()?;
    (first != 0 && pids.next().is_none()).then_some(first)
}

/// A launcher acknowledgement alone does not prove the app is running.
/// A missing/ambiguous main process stays unconfirmed.
pub(super) async fn process(
    c: &ToolContext,
    serial: &str,
    package: &str,
    launched: bool,
) -> Option<u32> {
    if !megumin_dynamic::valid_package(package) {
        return None;
    }
    tokio::time::timeout(Duration::from_secs(3), async {
        let attempts = if launched { 4 } else { 1 };
        for attempt in 0..attempts {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(180)).await;
            }
            if let Ok(output) = adbcmd(c, Some(serial), &["shell", "pidof", package]).await
                && let Some(pid) = parse_pid(&output)
            {
                return Some(pid);
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_requires_the_exact_package_and_a_valid_response() {
        assert_eq!(parse_installed("", "org.qa"), Some(false));
        assert_eq!(
            parse_installed("package:org.qa.demo", "org.qa"),
            Some(false)
        );
        assert_eq!(
            parse_installed("package:org.qa.demo\r\npackage:org.qa\r\n", "org.qa"),
            Some(true)
        );
        assert_eq!(parse_installed("package:org.qa\nFailure", "org.qa"), None);
        assert_eq!(
            parse_installed("Error: package manager unavailable", "org.qa"),
            None
        );
    }

    #[test]
    fn a_pid_is_only_confirmed_for_one_positive_process() {
        assert_eq!(parse_pid(" 1234\r\n"), Some(1234));
        for output in [
            "",
            " ",
            "0",
            "-1",
            "1234 5678",
            "Error",
            "345\r\nno process",
        ] {
            assert_eq!(parse_pid(output), None, "{output:?}");
        }
    }

    #[test]
    fn invalid_instance_ids_never_fall_back_to_legacy_mode() {
        assert!(requested(&json!({})).unwrap().is_none());
        for id in [json!(""), json!(null), json!(false), json!(42)] {
            assert!(requested(&json!({"instanceId":id})).is_err());
        }
    }
}
