//! Single contact on the authenticated Android Emulator console of an owned preset.
//! adb handles console authentication. No additional listener or guest software.
use super::*;
use megumin_dynamic::screen::{Phase, Touch};
use tokio::sync::OwnedMutexGuard;
use tokio::time::{Duration, timeout};

pub struct Pointer {
    emulator: Arc<Emulator>,
    serial: String,
    generation: String,
    pressed: Option<Touch>,
    contact: Arc<tokio::sync::Mutex<()>>,
    lease: Option<OwnedMutexGuard<()>>,
}

fn sample(event: Touch, last: Option<Touch>) -> Result<(u16, u16, bool)> {
    event.validate(last.is_some())?;
    // The console has no ACTION_CANCEL. Lift where the guest last saw contact.
    // A queued (and subsequently discarded) move must never change this position.
    let point = if event.phase == Phase::Cancel {
        last.context("当前未按下")?
    } else {
        event
    };
    Ok((
        point.x,
        point.y,
        matches!(event.phase, Phase::Down | Phase::Move),
    ))
}

impl Emulator {
    pub async fn open_pointer(
        self: &Arc<Self>,
        context: &ToolContext,
        serial: &str,
        generation: &str,
    ) -> Result<Option<Pointer>> {
        ensure!(
            megumin_dynamic::screen::local_emulator(serial),
            "需要本机专属模拟器"
        );
        self.verify_instance(context, serial, generation).await?;
        let (base, contact) = {
            let mut map = self.owned.lock().await;
            let guest = map
                .get_mut(serial)
                .filter(|g| g.instance_id == generation)
                .context("专属沙箱已更换")?;
            ensure!(guest.child.try_wait()?.is_none(), "专属沙箱已退出");
            (
                guest.preset.clone().context("需要随包模拟器")?,
                guest.contact.clone(),
            )
        };
        let pinned = preflight::context(context, &base);
        let help = timeout(
            Duration::from_secs(2),
            adbcmd(&pinned, Some(serial), &["emu", "help", "event", "mouse"]),
        )
        .await??;
        ensure!(
            self.instance_alive(serial, generation).await,
            "专属沙箱已更换"
        );
        if !help.contains("event mouse")
            || !help.contains("buttonstate")
            || !help.contains("touch screen")
        {
            return Ok(None);
        }
        Ok(Some(Pointer {
            emulator: self.clone(),
            serial: serial.to_owned(),
            generation: generation.to_owned(),
            pressed: None,
            contact,
            lease: None,
        }))
    }
}

impl Pointer {
    pub fn pressed(&self) -> bool {
        self.pressed.is_some()
    }

    pub async fn apply(&mut self, event: Touch) -> Result<()> {
        let (x, y, down) = sample(event, self.pressed)?;
        if event.phase == Phase::Down {
            self.lease = Some(
                self.contact
                    .clone()
                    .try_lock_owned()
                    .context("另一画面正在拖动")?,
            );
        }
        // Serialize against stop/restart. Never release a previous gesture on a
        // replacement guest even if Android reuses the same emulator serial.
        // All mutations also take change before owned. Let the renderer inspect
        // the child while the console acknowledges this event.
        // Do not replay a delayed press after an install or restart.
        let _lifecycle = if event.phase == Phase::Down {
            self.emulator
                .change
                .try_lock()
                .context("专属沙箱正在处理其他操作")?
        } else {
            self.emulator.change.lock().await
        };
        let mut map = self.emulator.owned.lock().await;
        let guest = map
            .get_mut(&self.serial)
            .filter(|g| g.instance_id == self.generation && g.endpoint == instance::endpoint())
            .context("专属沙箱已更换")?;
        ensure!(
            guest.endpoint.ip().is_loopback() && guest.child.try_wait()?.is_none(),
            "专属沙箱已退出"
        );
        let base = guest.preset.as_ref().context("需要随包模拟器")?;
        let adb = base.join("sdk/platform-tools").join(executable("adb"));
        let port = guest.endpoint.port().to_string();
        drop(map);
        let mut cmd = command(&adb);
        cmd.env_remove("ADB_SERVER_SOCKET")
            .env_remove("ANDROID_ADB_SERVER_ADDRESS")
            .env_remove("ANDROID_SERIAL")
            .args([
                "-H",
                "127.0.0.1",
                "-P",
                &port,
                "-s",
                &self.serial,
                "emu",
                "event",
                "mouse",
                &x.to_string(),
                &y.to_string(),
                "0",
                if down { "1" } else { "0" },
            ]);
        if down {
            self.pressed = Some(event);
        }
        let reply = output_with_timeout(cmd, 2, "emu event mouse").await?;
        ensure!(reply.trim() == "OK", "控制台未确认触控");
        if !down {
            self.pressed = None;
            self.lease = None;
        }
        Ok(())
    }

    pub async fn cancel(&mut self) -> Result<()> {
        if let Some(last) = self.pressed {
            self.apply(Touch {
                phase: Phase::Cancel,
                ..last
            })
            .await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn console_contact_has_one_owner_and_cancel_lifts_at_last_sent_position() {
        let down = Touch {
            phase: Phase::Down,
            x: 100,
            y: 200,
        };
        let drag = Touch {
            phase: Phase::Move,
            x: 300,
            y: 450,
        };
        let up = Touch {
            phase: Phase::Up,
            ..drag
        };
        assert_eq!(sample(down, None).unwrap(), (100, 200, true));
        assert_eq!(sample(drag, Some(down)).unwrap(), (300, 450, true));
        assert_eq!(sample(up, Some(drag)).unwrap(), (300, 450, false));
        assert_eq!(
            sample(
                Touch {
                    phase: Phase::Cancel,
                    ..down
                },
                Some(drag)
            )
            .unwrap(),
            (300, 450, false)
        );
        assert!(sample(up, None).is_err());
        assert!(sample(down, Some(drag)).is_err());
        assert!(sample(Touch { x: 16384, ..drag }, Some(down)).is_err());
    }
}
