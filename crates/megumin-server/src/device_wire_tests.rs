use super::*;
use megumin_dynamic::adb::AdbClient;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message as ClientMessage;

async fn request(s: &mut TcpStream) -> String {
    let mut size = [0; 4];
    s.read_exact(&mut size).await.unwrap();
    let n = usize::from_str_radix(std::str::from_utf8(&size).unwrap(), 16).unwrap();
    let mut bytes = vec![0; n];
    s.read_exact(&mut bytes).await.unwrap();
    String::from_utf8(bytes).unwrap()
}
async fn transport(listener: &TcpListener, service: &str) -> TcpStream {
    device_transport(listener, "USB42", service).await
}
async fn device_transport(listener: &TcpListener, device: &str, service: &str) -> TcpStream {
    let (mut s, _) = listener.accept().await.unwrap();
    assert_eq!(request(&mut s).await, format!("host:transport:{device}"));
    s.write_all(b"OKAY").await.unwrap();
    assert_eq!(request(&mut s).await, service);
    s.write_all(b"OKAY").await.unwrap();
    s
}
async fn route(listener:&TcpListener)->String { route_with_kernel(listener).await.0 }
async fn route_with_kernel(listener: &TcpListener) -> (String, Arc<MeguminKernel>) {
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = http.local_addr().unwrap();
    let ai = Arc::new(Harness::new().unwrap());
    let kernel = new_kernel_with_harness(ai.clone()).unwrap();
    kernel.set_mode(PermissionMode::Interactive);
    let state = App {
        kernel: kernel.clone(),
        ai,
        addr,
        adb: AdbClient {
            address: listener.local_addr().unwrap(),
        },
        settings_write: Default::default(),
    };
    let app = Router::new()
        .route("/ws/terminal", get(terminal))
        .route("/ws/screen/{device}", get(display))
        .route("/ws/touch/{device}", get(touch))
        .with_state(state);
    tokio::spawn(async move { axum::serve(http, app).await.unwrap() });
    (format!("ws://{addr}"), kernel)
}

#[tokio::test]
async fn screen_and_input_reject_a_missing_preset_before_contacting_adb() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = route(&listener).await;
    for channel in ["touch", "screen"] {
        for device in ["emulator-5580", "USB42"] {
            let url = format!("{base}/ws/{channel}/{device}?instanceId=stale");
            assert!(tokio_tungstenite::connect_async(url).await.is_err());
        }
    }
    assert!(tokio::time::timeout(std::time::Duration::from_millis(80), listener.accept()).await.is_err());
}

#[tokio::test]
async fn motion_is_serial_and_cancels_held_touch_on_disconnect_or_revocation() {
    const SERIAL: &str = "emulator-5554";
    for revoke in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (base, kernel) = route_with_kernel(&listener).await;
        let peer = tokio::spawn(async move {
            device_transport(&listener, SERIAL, "shell:cmd input help")
                .await
                .write_all(b"    motionevent <DOWN|UP|MOVE|CANCEL> <x> <y>\n")
                .await
                .unwrap();
            for event in ["DOWN 10 20", "MOVE 30 40", "UP 50 60", "DOWN 20 30", "CANCEL 20 30"] {
                let service = format!("shell:cmd input motionevent {event}");
                drop(device_transport(&listener, SERIAL, &service).await);
            }
        });
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let (mut ws, _) = tokio_tungstenite::connect_async(format!("{base}/ws/touch/{SERIAL}"))
                .await.unwrap();
            assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "ready");
            for (phase, x, y) in [("down", 10, 20), ("move", 30, 40), ("up", 50, 60), ("down", 20, 30)] {
                let packet = json!({"phase":phase,"x":x,"y":y});
                ws.send(ClientMessage::text(packet.to_string())).await.unwrap();
                assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "ok");
            }
            if revoke {
                kernel.set_mode(PermissionMode::SafeAudit);
                kernel.set_mode(PermissionMode::Interactive);
            } else {
                ws.close(None).await.unwrap();
            }
            peer.await.unwrap();
        }).await.unwrap();
    }
}

#[tokio::test]
async fn motion_skips_external_and_safe_mode_and_declines_missing_cancel() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (base, kernel) = route_with_kernel(&listener).await;
    let url = format!("{base}/ws/touch/emulator-5554");
    assert!(tokio_tungstenite::connect_async(format!("{base}/ws/touch/USB42")).await.is_err());
    kernel.set_mode(PermissionMode::SafeAudit);
    assert!(tokio_tungstenite::connect_async(&url).await.is_err());
    kernel.set_mode(PermissionMode::Interactive);
    let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        device_transport(&listener, "emulator-5554", "shell:cmd input help")
            .await.write_all(b"motionevent <DOWN|UP|MOVE> <x> <y>").await.unwrap();
        assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "unsupported");
    }).await.unwrap();
}

#[tokio::test]
async fn interactive_shell_forwards_bytes_over_one_adb_transport() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = route(&listener).await;
    let peer = tokio::spawn(async move {
        let mut s = transport(&listener, "shell:").await;
        for expected in [b"cd /tmp\n".as_slice(), b"pwd\n", b"\x03"] {
            let mut input = vec![0; expected.len()];
            s.read_exact(&mut input).await.unwrap();
            assert_eq!(input, expected);
        }
        for part in [
            "输出".as_bytes().split_at(2).0,
            "输出".as_bytes().split_at(2).1,
        ] {
            s.write_all(part).await.unwrap();
        }
    });
    let (mut ws, _) =
        tokio_tungstenite::connect_async(format!("{base}/ws/terminal?deviceId=USB42"))
            .await
            .unwrap();
    for text in [
        "cd /tmp",
        r#"{"type":"input","data":"pwd\n"}"#,
        r#"{"type":"input","data":"\u0003"}"#,
    ] {
        ws.send(ClientMessage::text(text)).await.unwrap();
    }
    let mut output = String::new();
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        while output != "输出" {
            let msg = ws.next().await.unwrap().unwrap();
            let v: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            assert_eq!(v["type"], "output");
            output.push_str(v["data"].as_str().unwrap());
        }
        peer.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn screen_switches_metadata_before_each_fallback_frame() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = route(&listener).await;
    let peer = tokio::spawn(async move {
        transport(&listener, "shell:wm size")
            .await
            .write_all(b"Physical size: 1440x3200\nOverride size: 1080x2400\n")
            .await
            .unwrap();
        drop(transport(&listener,"exec:screenrecord --size 320x720 --bit-rate 4000000 --time-limit 175 --output-format=h264 -").await);
        let mut s = transport(
            &listener,
            "exec:screenrecord --bit-rate 4000000 --time-limit 175 --output-format=h264 -",
        )
        .await;
        s.write_all(&[
            0, 0, 1, 0x67, 42, 0, 0, 1, 0x68, 9, 0, 0, 1, 0x65, 128, 0, 0, 1, 0x41, 128,
        ])
        .await
        .unwrap();
        drop(s);
        let mut s = transport(&listener, "exec:screencap").await;
        s.write_all(&[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 255, 0, 0, 255])
            .await
            .unwrap();
        drop(s);
        drop(transport(&listener, "exec:screencap").await);
        let mut s = transport(&listener, "exec:screencap -p").await;
        s.write_all(include_bytes!("../../../src-tauri/icons/icon.png"))
            .await
            .unwrap();
        drop(s);
        // Keep the source transport available while the viewer drains the PNG packet.
        let _s = transport(&listener, "exec:screencap -p").await;
        std::future::pending::<()>().await;
    });
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("{base}/ws/screen/USB42"))
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        for (mode, tags) in [
            ("h264", &[1u8, 2][..]),
            ("mjpeg", &[3][..]),
            ("png", &[4][..]),
        ] {
            let text = ws.next().await.unwrap().unwrap().into_text().unwrap();
            let meta: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(meta["type"], "meta");
            assert_eq!(meta["mode"], mode);
            if mode == "h264" {
                assert_eq!(
                    (meta["deviceWidth"].as_u64(), meta["deviceHeight"].as_u64()),
                    (Some(1080), Some(2400))
                );
            } else {
                assert_eq!(meta["deviceWidth"], meta["width"]);
                assert_eq!(meta["deviceHeight"], meta["height"]);
            }
            for tag in tags {
                let msg = ws.next().await.unwrap().unwrap();
                assert!(msg.is_binary());
                assert_eq!(msg.into_data()[0], *tag);
            }
        }
    })
    .await
    .unwrap();
    peer.abort();
}

#[tokio::test]
async fn static_first_picture_keeps_the_h264_recorder_alive() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = route(&listener).await;
    let peer = tokio::spawn(async move {
        transport(&listener, "shell:wm size")
            .await
            .write_all(b"Physical size: 1080x2400")
            .await
            .unwrap();
        let mut recorder = transport(&listener,"exec:screenrecord --size 320x720 --bit-rate 4000000 --time-limit 175 --output-format=h264 -").await;
        recorder
            .write_all(&[0, 0, 1, 0x67, 42, 0, 0, 1, 0x68, 9, 0, 0, 1, 0x65, 128])
            .await
            .unwrap();
        let mut still = transport(&listener, "exec:screencap").await;
        still
            .write_all(&[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 255])
            .await
            .unwrap();
        drop(still);
        recorder
            .write_all(&[0, 0, 1, 0x41, 128, 0, 0, 1, 0x41, 128])
            .await
            .unwrap();
        std::future::pending::<()>().await;
    });
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        let (mut viewer, _) = tokio_tungstenite::connect_async(format!("{base}/ws/screen/USB42"))
            .await
            .unwrap();
        for (mode, tag) in [("mjpeg", 3), ("h264", 1)] {
            let msg = viewer.next().await.unwrap().unwrap();
            let meta: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            assert_eq!(meta["mode"], mode);
            assert_eq!(viewer.next().await.unwrap().unwrap().into_data()[0], tag);
        }
        viewer.close(None).await.unwrap();
    })
    .await
    .unwrap();
    peer.abort();
}

#[tokio::test]
async fn revoking_an_idle_terminal_closes_its_adb_transport() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (base, kernel) = route_with_kernel(&listener).await;
    let _client = tokio_tungstenite::connect_async(format!("{base}/ws/terminal?deviceId=USB42"))
        .await
        .unwrap();
    let mut shell = transport(&listener, "shell:").await;
    kernel.set_mode(PermissionMode::SafeAudit);
    kernel.set_mode(PermissionMode::Interactive);
    let mut byte = [0u8; 1];
    let n = tokio::time::timeout(std::time::Duration::from_secs(2), shell.read(&mut byte))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(n, 0);
}
