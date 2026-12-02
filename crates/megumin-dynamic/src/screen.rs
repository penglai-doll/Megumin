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
