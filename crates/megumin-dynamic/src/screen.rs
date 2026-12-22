//! Manual input and interactive terminal for transports already selected by the local ADB server.
use super::adb::AdbClient;
use megumin_plugin_api::*;

pub fn local_device(id: &str) -> bool {
    !id.is_empty() && id.len() < 256 && !id.chars().any(|ch| ch.is_control() || ch.is_whitespace())
}
pub async fn terminal(adb: &AdbClient, id: &str) -> Result<tokio::net::TcpStream> {
    ensure!(local_device(id), "无效设备序列号");
    adb.service(Some(id), "shell:").await
}

/// The continuous path is restricted to Android Emulator serials and the local ADB server.
/// Other transports retain the existing tap/swipe interface.
pub fn local_emulator(id: &str) -> bool {
    id.strip_prefix("emulator-")
        .filter(|port| port.len() == 4 && port.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| (5554..=5682).contains(&port) && port.is_multiple_of(2))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Down,
    Move,
    Up,
    Cancel,
}

#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Touch {
    pub phase: Phase,
    pub x: u16,
    pub y: u16,
}

impl Touch {
    pub fn validate(self, pressed: bool) -> Result<()> {
        ensure!(self.x < 16384 && self.y < 16384, "触控坐标越界");
        ensure!(pressed != (self.phase == Phase::Down), "触控顺序异常");
        Ok(())
    }
    fn command(self, pressed: bool) -> Result<String> {
        self.validate(pressed)?;
        let action = match self.phase {
            Phase::Down => "DOWN",
            Phase::Move => "MOVE",
            Phase::Up => "UP",
            Phase::Cancel => "CANCEL",
        };
        Ok(format!("shell:cmd input motionevent {action} {} {}", self.x, self.y))
    }
}

pub struct Gesture<'a> {
    adb: &'a AdbClient,
    device: &'a str,
    pressed: Option<Touch>,
}

impl<'a> Gesture<'a> {
    pub async fn open(adb: &'a AdbClient, device: &'a str) -> Result<Option<Self>> {
        ensure!(adb.address.ip().is_loopback() && local_emulator(device), "仅支持本机模拟器");
        let help = adb.shell(device, "shell:cmd input help").await?;
        let supported = help.lines().any(|line| {
            line.contains("motionevent")
                && ["DOWN", "MOVE", "UP", "CANCEL"].iter().all(|phase| line.contains(phase))
        });
        Ok(supported.then_some(Self { adb, device, pressed: None }))
    }

    pub fn pressed(&self) -> bool {
        self.pressed.is_some()
    }

    pub async fn apply(&mut self, event: Touch) -> Result<()> {
        let command = event.command(self.pressed())?;
        // Keep the last coordinate until Android confirms release, even if transport fails.
        self.pressed = Some(event);
        let reply = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            self.adb.shell(self.device, &command),
        ).await??;
        ensure!(reply.trim().is_empty(), "模拟器未接受连续触控");
        if matches!(event.phase, Phase::Up | Phase::Cancel) {
            self.pressed = None;
        }
        Ok(())
    }

    pub async fn cancel(&mut self) -> Result<()> {
        if let Some(last) = self.pressed {
            self.apply(Touch { phase: Phase::Cancel, ..last }).await?;
        }
        Ok(())
    }
}

fn input_command(a: &Value) -> Result<String> {
    let coord = |k: &str| {
        a[k].as_u64()
            .filter(|v| *v < 16384)
            .context("触控坐标超出允许范围")
    };
    Ok(match a["action"].as_str() {
        Some("tap") => format!("input tap {} {}", coord("x")?, coord("y")?),
        Some("swipe") => format!("input swipe {} {} {} {} {}", coord("x")?,coord("y")?,coord("endX")?,coord("endY")?,a["duration"].as_u64().unwrap_or(280).clamp(60,2000)),
        Some("key") => match a["key"].as_str() {
            Some("notifications") => "cmd statusbar expand-notifications".into(),
            Some("rotate") => "case $(settings get system user_rotation) in 1|3) r=0;; *) r=1;; esac; settings put system accelerometer_rotation 0 && settings put system user_rotation $r".into(),
            key => format!("input keyevent {}",match key {
                Some("back")=>4, Some("home")=>3, Some("recent")=>187, Some("enter")=>66,
                Some("volume_up")=>24, Some("volume_down")=>25, Some("power")=>26, Some("menu")=>82,
                Some("del") => 67,
                Some("forward_del") => 112,
                Some("tab") => 61,
                Some("escape") => 111,
                Some("space") => 62,
                Some("up") => 19,
                Some("down") => 20,
                Some("left") => 21,
                Some("right") => 22,
                Some("page_up") => 92,
                Some("page_down") => 93,
                Some("move_home") => 122,
                Some("move_end") => 123,
                _ => bail!("未知设备按键"),
            })
        },
        Some("text") => {
            let text = a["text"].as_str().context("缺少输入文本")?;
            ensure!(text.len()<=4096 && !text.chars().any(char::is_control), "无效输入文本");
            // input text encodes spaces as %s. Separate literal % into its own invocation.
            text.split_inclusive('%').map(|s| format!("input text '{}'",s.replace('\'',"'\"'\"'").replace(' ',"%s"))).collect::<Vec<_>>().join(" && ")
        }
        _ => bail!("未知输入动作"),
    })
}
pub async fn input(id: &str, a: &Value) -> Result<Value> {
    input_with(&AdbClient::default(),id,a).await
}
pub async fn input_with(adb: &AdbClient, id: &str, a: &Value) -> Result<Value> {
    ensure!(local_device(id), "无效设备序列号");
    let command = input_command(a)?;
    ensure!(!command.is_empty(), "输入文本为空");
    let result = adb
        .shell(id, &format!("shell:{command}"))
        .await?;
    ensure!(result.trim().is_empty(), "设备输入失败：{result}");
    Ok(json!({"delivered":true}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn continuous_input_is_limited_to_valid_emulator_gestures() {
        assert!(local_emulator("emulator-5554"));
        for id in ["USB42", "localhost:5555", "emulator-5555", "emulator-5554\n", "emulator-0000"] {
            assert!(!local_emulator(id));
        }
        let event = Touch { phase: Phase::Down, x: 40, y: 95 };
        assert_eq!(event.command(false).unwrap(), "shell:cmd input motionevent DOWN 40 95");
        assert!(event.command(true).is_err());
        for phase in [Phase::Up, Phase::Move, Phase::Cancel] {
            let event = Touch { phase, ..event };
            assert!(event.command(false).is_err());
            assert!(event.command(true).is_ok());
        }
        assert!(Touch { x: 16384, ..event }.command(false).is_err());
        for bad in [
            json!({"phase":"up","x":0,"y":0,"deviceId":"USB42"}),
            json!({"phase":"down","x":-1,"y":0}),
            json!({"phase":"tap","x":3,"y":1}),
        ] {
            assert!(serde_json::from_value::<Touch>(bad).is_err());
        }
    }
    #[test]
    fn keyboard_events() {
        for (key, code) in [("del",67), ("forward_del",112), ("tab",61), ("escape",111), ("space",62), ("up",19), ("down",20), ("left",21), ("right",22), ("page_up",92), ("page_down",93), ("move_home",122), ("move_end",123)] {
            assert_eq!(input_command(&json!({"action":"key","key":key})).unwrap(),format!("input keyevent {code}"));
        }
    }
    #[test]
    fn serial_and_input_types() {
        assert!(local_device("ABC123"));
        assert!(local_device("10.3.4.5:5555"));
        assert!(!local_device("bad\nserial"));
        assert_eq!(
            input_command(&json!({"action":"key","key":"power"})).unwrap(),
            "input keyevent 26"
        );
        assert_eq!(
            input_command(&json!({"action":"text","text":"a'b %s;$"})).unwrap(),
            "input text 'a'\"'\"'b%s%' && input text 's;$'"
        );
        assert!(input_command(&json!({"action":"tap","x":"130","y":3})).is_err());
    }
}
