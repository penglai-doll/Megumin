use super::*;
#[cfg(test)]
#[path = "device_wire_tests.rs"]
mod device_wire_tests;
use axum::extract::ws::{Message, WebSocketUpgrade};
use futures_util::{SinkExt, StreamExt};
use megumin_dynamic::screen;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
fn enabled(s: &App) -> Result<()> {
    ensure!(
        s.kernel
            .context()
            .hooks
            .iter()
            .any(|p| p.manifest().id == "plugin.dynamic-instrumentation"),
        "动态插件已停用"
    );
    Ok(())
}
fn ensure_local_input(s: &App) -> Result<()> {
    ensure!(s.addr.ip().is_loopback() && s.kernel.mode() != PermissionMode::SafeAudit, "设备输入需要本机交互调试权限");
    Ok(())
}
pub(super) async fn input(State(s): State<App>, Json(a): Json<Value>) -> Api {
    enabled(&s)?;
    ensure_local_input(&s)?;
    Ok(Json(screen::input_with(&s.adb, string_arg(&a, "deviceId")?, &a).await?))
}
#[derive(serde::Deserialize)]
pub(super) struct DisplayQuery {
    mode: Option<String>,
}

pub(super) async fn display(
    State(s): State<App>,
    Path(device): Path<String>,
    Query(q): Query<DisplayQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let revoked=s.kernel.device_stream_lifetime(false);
    let mode = q
        .mode
        .unwrap_or_else(|| s.kernel.preferences().runtime.screen_mode.clone());
    if enabled(&s).is_err()
        || !screen::local_device(&device)
        || !matches!(mode.as_str(), "h264" | "mjpeg" | "png")
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    ws.on_upgrade(move |socket| async move {
        use megumin_dynamic::video::{self,Packet};
        let (mut writer,mut reader)=socket.split();
        let (tx,mut rx)=tokio::sync::mpsc::channel(2);
        let runtime = &s.kernel.preferences().runtime;
        let settings = video::StreamSettings { max_size: runtime.screen_max_size, bitrate_mbps: runtime.screen_bitrate_mbps };
        let produce=video::stream(&s.adb,&device,&mode,settings,tx);
        let consume=async {
            while let Some(packet)=rx.recv().await {
                let msg=match packet {
                    Packet::Meta{mode,width,height,device_width,device_height}=>Message::Text(json!({"type":"meta","mode":mode,"width":width,"height":height,"deviceWidth":device_width,"deviceHeight":device_height}).to_string().into()),
                    Packet::Frame(data)=>Message::Binary(data.into()),
                };
                writer.send(msg).await?;
            }
            Ok::<_,axum::Error>(())
        };
        tokio::select!{
            biased;
            _=revoked.cancelled()=>{},
            result=async { tokio::try_join!(produce,async {consume.await.map_err(anyhow::Error::from)}) }=>{
                if let Err(e)=result { let _=writer.send(Message::Text(json!({"type":"error","error":e.to_string()}).to_string().into())).await; }
            },
            _=async { while let Some(Ok(msg))=reader.next().await { if matches!(msg,Message::Close(_)){break} } }=>{}
        }
    })
}

#[derive(serde::Deserialize)]
pub(super) struct TerminalQuery {
    #[serde(rename = "deviceId")]
    device: String,
}

fn terminal_input(line: &str) -> Result<String> {
    if line.trim_start().starts_with('{')
        && let Ok(v) = serde_json::from_str::<Value>(line)
    {
        ensure!(v["type"] == "input", "未知终端消息");
        return Ok(v["data"].as_str().context("缺少终端输入")?.into());
    }
    let normalized = line.replace("\r\n", "\n").replace('\r', "\n");
    let line = match normalized.as_str() {
        "size" => "wm size",
        "activity" => "dumpsys activity activities",
        "packages" => "pm list packages -3",
        "network" => "ss -tn",
        "abi" => "getprop ro.product.cpu.abi",
        "version" => "getprop ro.build.version.release",
        other => other,
    };
    Ok(if line.ends_with(['\n', '\r']) || line == "\x03" {
        line.into()
    } else {
        format!("{line}\n")
    })
}

// Keep partial UTF-8 sequences across socket reads.
fn output_text(bytes: &mut Vec<u8>, eof: bool) -> String {
    let mut text = String::new();
    let mut used = 0;
    while used < bytes.len() {
        match std::str::from_utf8(&bytes[used..]) {
            Ok(s) => {
                text.push_str(s);
                used = bytes.len();
            }
            Err(e) => {
                let end = used + e.valid_up_to();
                text.push_str(std::str::from_utf8(&bytes[used..end]).unwrap());
                used = end;
                if let Some(n) = e.error_len() {
                    text.push('�');
                    used += n;
                } else {
                    if eof {
                        text.push('�');
                        used = bytes.len();
                    }
                    break;
                }
            }
        }
    }
    bytes.drain(..used);
    text
}
pub(super) async fn terminal(
    State(s): State<App>,
    Query(q): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let revoked=s.kernel.device_stream_lifetime(true);
    if !s.addr.ip().is_loopback() || s.kernel.mode() == PermissionMode::SafeAudit {
        return (StatusCode::FORBIDDEN, "交互终端需要本机交互调试权限").into_response();
    }
    if enabled(&s).is_err() || !screen::local_device(&q.device) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    ws.max_message_size(65536)
        .on_upgrade(move |mut socket| async move {
            let stream = match screen::terminal(&s.adb, &q.device).await {
                Ok(stream) => stream,
                Err(e) => {
                    let _ = socket
                        .send(Message::Text(
                            json!({"type":"error","error":e.to_string()})
                                .to_string()
                                .into(),
                        ))
                        .await;
                    return;
                }
            };
            let (mut device_out, mut device_in) = stream.into_split();
            let (mut writer, mut reader) = socket.split();
            let input = async {
                while let Some(msg) = reader.next().await {
                    ensure!(
                        enabled(&s).is_ok() && s.kernel.mode() != PermissionMode::SafeAudit,
                        "交互终端权限已关闭"
                    );
                    match msg? {
                        Message::Text(line) => {
                            device_in
                                .write_all(terminal_input(&line)?.as_bytes())
                                .await?
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
                Ok::<(), anyhow::Error>(())
            };
            let output = async {
                let mut buf = [0; 8192];
                let mut pending = vec![];
                loop {
                    let n = device_out.read(&mut buf).await?;
                    pending.extend_from_slice(&buf[..n]);
                    let text = output_text(&mut pending, n == 0);
                    if !text.is_empty() {
                        writer
                            .send(Message::Text(
                                json!({"type":"output","data":text,"output":text})
                                    .to_string()
                                    .into(),
                            ))
                            .await?;
                    }
                    if n == 0 {
                        break;
                    }
                }
                Ok::<(), anyhow::Error>(())
            };
            let result = tokio::select! { biased; _=revoked.cancelled()=>Ok(()),r=input=>r,r=output=>r };
            if let Err(e) = result {
                let _ = writer
                    .send(Message::Text(
                        json!({"type":"error","error":e.to_string()})
                            .to_string()
                            .into(),
                    ))
                    .await;
            }
        })
}
#[cfg(test)]
mod terminal_tests {
    use super::*;
    #[test]
    fn sends_raw_input_and_preserves_multibyte_output() {
        assert_eq!(
            terminal_input(r#"{"type":"input","data":"\u0003"}"#).unwrap(),
            "\x03"
        );
        assert_eq!(terminal_input("pwd").unwrap(), "pwd\n");
        assert_eq!(terminal_input("pwd\r\n").unwrap(), "pwd\n");
        assert_eq!(terminal_input("pwd\r").unwrap(), "pwd\n");
        assert_eq!(terminal_input(r#"{"type":"input","data":"\r"}"#).unwrap(), "\r");
        let mut bytes = vec![0xe6, 0xb5];
        assert_eq!(output_text(&mut bytes, false), "");
        bytes.push(0x8b);
        assert_eq!(output_text(&mut bytes, false), "测");
    }
}

pub(super) async fn load_scripts(State(s): State<App>) -> Api {
    let root = s
        .kernel
        .preferences()
        .storage
        .resolve("scriptsDir", &megumin_core::settings::data_dir())?;
    let mut saved = vec![];
    if root.is_dir() {
        for entry in std::fs::read_dir(root)
            .map_err(anyhow::Error::from)?
            .flatten()
        {
            let path = entry.path();
            if entry.file_type().is_ok_and(|t| t.is_file())
                && path.extension().is_some_and(|v| v == "json")
                && entry.metadata().is_ok_and(|v| v.len() < 65536)
            {
                if let Ok(bytes) = std::fs::read(path)
                    && let Ok(v) = serde_json::from_slice::<Value>(&bytes)
                    && v["format"] == "megumin.telemetry.v1"
                {
                    saved.push(v)
                }
            }
        }
    }
    Ok(Json(
        json!({"presets":megumin_dynamic::presets(),"saved":saved}),
    ))
}
pub(super) async fn save_script(State(s): State<App>, Json(v): Json<Value>) -> Api {
    let name = string_arg(&v, "name")?;
    if name.len() > 64
        || name.starts_with('.')
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    {
        return Err(anyhow!("无效的组合名称").into());
    }
    let builtins = megumin_dynamic::presets();
    let ids = v["probes"].as_array().context("请选择探针")?;
    if ids.is_empty()
        || ids.len() > 64
        || !ids
            .iter()
            .all(|id| builtins.iter().any(|p| Some(p.id.as_str()) == id.as_str()))
    {
        return Err(anyhow!("探针列表无效").into());
    }
    let root = s
        .kernel
        .preferences()
        .storage
        .resolve("scriptsDir", &megumin_core::settings::data_dir())?;
    std::fs::create_dir_all(&root).map_err(anyhow::Error::from)?;
    let value = json!({"format":"megumin.telemetry.v1","name":name,"probes":ids});
    let mut temp = tempfile::NamedTempFile::new_in(&root).map_err(anyhow::Error::from)?;
    serde_json::to_writer_pretty(&mut temp, &value).map_err(anyhow::Error::from)?;
    temp.as_file().sync_all().map_err(anyhow::Error::from)?;
    temp.persist(root.join(format!("{name}.json")))
        .map_err(anyhow::Error::from)?;
    Ok(Json(value))
}
