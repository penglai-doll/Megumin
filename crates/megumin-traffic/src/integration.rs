use super::*;
use axum::{
    Router,
    extract::ws::{Message as AxMessage, WebSocketUpgrade},
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use megumin_core::MeguminKernel;
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};

const NATIVE_HOST: &str = "api.test.local";

async fn read_head(io: &mut (impl tokio::io::AsyncRead + Unpin)) -> Result<Vec<u8>> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        ensure!(head.len() < 16_384, "oversize test header");
        head.push(io.read_u8().await?);
    }
    Ok(head)
}

async fn qemu_connect(port: u16, dst: SocketAddr) -> Result<TcpStream> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await?;
    stream
        .write_all(format!("CONNECT {dst} HTTP/1.1\r\nHost: {dst}\r\n\r\n").as_bytes())
        .await?;
    ensure!(
        read_head(&mut stream).await?.starts_with(b"HTTP/1.1 200"),
        "CONNECT failed"
    );
    Ok(stream)
}

fn trust(pem: &str) -> Result<tokio_rustls::TlsConnector> {
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from_pem_slice(pem.as_bytes())?)?;
    tls_client(roots)
}

fn tls_client(roots: RootCertStore) -> Result<tokio_rustls::TlsConnector> {
    let cfg = ClientConfig::builder_with_provider(Arc::new(rustls_rustcrypto::provider()))
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tokio_rustls::TlsConnector::from(Arc::new(cfg)))
}

#[tokio::test]
async fn fragmented_client_hello_preserves_bytes_with_and_without_sni() -> Result<()> {
    use tokio_rustls::rustls::ClientConnection;
    let tls = tls_client(RootCertStore::empty())?;
    for (name, sni) in [(NATIVE_HOST, Some(NATIVE_HOST)), ("127.0.0.1", None)] {
        let mut client = ClientConnection::new(tls.config().clone(), name.try_into()?)?;
        let mut hello = Vec::new();
        client.write_tls(&mut hello)?;
        assert_eq!(
            hello.len(),
            5 + u16::from_be_bytes([hello[3], hello[4]]) as usize
        );
        let mut wire = Vec::new();
        for fragment in hello[5..].chunks(37) {
            wire.extend_from_slice(&hello[..3]);
            wire.extend_from_slice(&(fragment.len() as u16).to_be_bytes());
            wire.extend_from_slice(fragment);
        }
        wire.extend_from_slice(b"following bytes");
        let (reader, mut writer) = tokio::io::duplex(11);
        let expected = wire.clone();
        let send = tokio::spawn(async move { writer.write_all(&wire).await });
        let (proto, mut stream) = tunnel::inspect(reader).await;
        assert!(matches!(proto, tunnel::Protocol::Tls(found) if found.as_deref() == sni));
        let mut replay = Vec::new();
        stream.read_to_end(&mut replay).await?;
        assert_eq!(replay, expected);
        send.await??;
    }
    Ok(())
}

#[tokio::test]
async fn qemu_ip_connect_uses_sni_for_leaf_upstream_and_flows() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(12), async {
        let cfg = tempfile::tempdir()?;
        let origin_cfg = tempfile::tempdir()?;
        let origin_ca = Authority::load(origin_cfg.path())?;
        let app_ca = Authority::load(cfg.path())?;
        let ctx = MeguminKernel::default().context();
        let p = Traffic::new(cfg.path().into(), Default::default());
        let origin = TcpListener::bind("127.0.0.1:0").await?;
        let dst = origin.local_addr()?;
        let accept = TlsAcceptor::from(origin_ca.tls(NATIVE_HOST)?);
        let server = tokio::spawn(async move {
            let mut tls = accept.accept(origin.accept().await?.0).await?;
            assert_eq!(tls.get_ref().1.server_name(), Some(NATIVE_HOST));
            let head = String::from_utf8(read_head(&mut tls).await?)?;
            assert!(head.starts_with("POST /native HTTP/1.1\r\n"));
            assert!(head.to_lowercase().contains(&format!("host: {NATIVE_HOST}:{}", dst.port())));
            let mut body = [0; 4];
            tls.read_exact(&mut body).await?;
            assert_eq!(&body, b"ping");
            tls.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\npong").await?;
            tls.shutdown().await?;
            let tls = accept.accept(origin.accept().await?.0).await?;
            let mut ws = tokio_tungstenite::accept_async(tls).await?;
            let frame = ws.next().await.context("missing WS frame")??;
            ws.send(frame).await?;
            Ok::<_, anyhow::Error>(())
        });
        let run = p.start(&json!({"port":0,"testHosts":[NATIVE_HOST],"upstreamCaPem":origin_ca.pem}), &ctx).await?;
        let port = run["tunnelPort"].as_u64().unwrap() as u16;
        assert_eq!(p.invoke_tool("traffic.status", json!({}), &ctx).await?["tunnelMitm"], true);
        let client = trust(&app_ca.pem)?;
        let name = tokio_rustls::rustls::pki_types::ServerName::try_from(NATIVE_HOST)?;
        let mut tls = client.connect(name.clone(), qemu_connect(port, dst).await?).await?;
        tls.write_all(format!("POST /native HTTP/1.1\r\nHost: {NATIVE_HOST}:{}\r\nContent-Length: 4\r\nConnection: close\r\n\r\nping", dst.port()).as_bytes()).await?;
        assert!(read_head(&mut tls).await?.starts_with(b"HTTP/1.1 200"));
        let mut reply = [0; 4];
        tls.read_exact(&mut reply).await?;
        assert_eq!(&reply, b"pong");
        let tls = client.connect(name, qemu_connect(port, dst).await?).await?;
        let (mut socket, _) = tokio_tungstenite::client_async(format!("wss://{NATIVE_HOST}:{}/ws", dst.port()), tls).await?;
        socket.send(Message::text("native frame")).await?;
        assert_eq!(socket.next().await.context("no echo")??.to_text()?, "native frame");
        server.await??;
        let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
        let rows = rows.as_array().unwrap();
        let http = rows.iter().find(|v| v["protocol"] == "https").unwrap();
        assert_eq!(http["url"], format!("https://{NATIVE_HOST}:{}/native", dst.port()));
        assert_eq!(http["status"], 200);
        let detail = p.get(http["id"].as_str().unwrap(), "", false)?;
        assert_eq!(detail["requestBody"]["text"], "ping");
        assert_eq!(detail["responseBody"]["text"], "pong");
        for direction in ["send", "receive"] {
            assert!(rows.iter().any(|v| v["protocol"] == "websocket" && v["direction"] == direction && v["host"] == NATIVE_HOST));
        }
        p.stop().await?;
        Ok::<_, anyhow::Error>(())
    }).await?
}

#[tokio::test]
async fn qemu_tls_rejection_reports_sni_before_connecting_upstream() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(8), async {
        let cfg = tempfile::tempdir()?;
        let ctx = MeguminKernel::default().context();
        let mut events = ctx.events.subscribe();
        let p = Traffic::new(cfg.path().into(), Default::default());
        let run = p
            .start(&json!({"port":0, "testHosts":[NATIVE_HOST]}), &ctx)
            .await?;
        let tcp = qemu_connect(
            run["tunnelPort"].as_u64().unwrap() as u16,
            "127.0.0.1:443".parse()?,
        )
        .await?;
        assert!(
            tls_client(RootCertStore::from_iter(
                webpki_roots::TLS_SERVER_ROOTS.iter().cloned()
            ))?
            .connect(NATIVE_HOST.try_into()?, tcp)
            .await
            .is_err()
        );
        let flow = loop {
            let event = events.recv().await?;
            if event.kind == "traffic.flow" {
                break event.payload;
            }
        };
        assert_eq!(flow["url"], format!("https://{NATIVE_HOST}:443/"));
        assert_eq!(flow["host"], NATIVE_HOST);
        assert_eq!(flow["protocol"], "https-tls-error");
        assert!(
            flow["note"].as_str().unwrap().contains("UnknownCA"),
            "{}",
            flow["note"]
        );
        p.stop().await?;
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn qemu_tls_passthrough_keeps_origin_certificate_and_records_only_sni() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(12), async {
        let cfg = tempfile::tempdir()?;
        let origin_cfg = tempfile::tempdir()?;
        let origin_ca = Authority::load(origin_cfg.path())?;
        let accept = TlsAcceptor::from(origin_ca.tls(NATIVE_HOST)?);
        let ctx = MeguminKernel::default().context();
        let p = Traffic::new(cfg.path().into(), Default::default());
        for (mitm, host) in [(false, NATIVE_HOST), (true, "different.test.local")] {
            let origin = TcpListener::bind("127.0.0.1:0").await?;
            let dst = origin.local_addr()?;
            let accept = accept.clone();
            let server = tokio::spawn(async move {
                let mut io = accept.accept(origin.accept().await?.0).await?;
                let value = io.read_u32().await?;
                io.write_u32(value).await?;
                io.shutdown().await
            });
            let run = p
                .start(
                    &json!({"port":0, "tunnelMitm":mitm, "testHosts":[host]}),
                    &ctx,
                )
                .await?;
            assert_eq!(
                p.invoke_tool("traffic.status", json!({}), &ctx).await?["tunnelMitm"],
                mitm
            );
            let tcp = qemu_connect(run["tunnelPort"].as_u64().unwrap() as u16, dst).await?;
            let mut io = trust(&origin_ca.pem)?
                .connect(NATIVE_HOST.try_into()?, tcp)
                .await?;
            io.write_u32(0x12ff_3456).await?;
            assert_eq!(io.read_u32().await?, 0x12ff_3456);
            server.await??;
            let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
            assert_eq!(rows.as_array().unwrap().len(), 1);
            assert_eq!(rows[0]["protocol"], "tcp-tunnel");
            assert_eq!(rows[0]["host"], NATIVE_HOST);
            p.stop().await?;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn qemu_plain_http_preserves_pipelined_prefix_and_guest_host() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(8), async {
        let cfg = tempfile::tempdir()?;
        let ctx = MeguminKernel::default().context();
        let p = Traffic::new(cfg.path().into(), Default::default());
        let origin = TcpListener::bind("127.0.0.1:0").await?;
        let dst = origin.local_addr()?;
        let server = tokio::spawn(async move {
            let (mut stream, _) = origin.accept().await?;
            let head = String::from_utf8(read_head(&mut stream).await?)?;
            assert!(head.starts_with("GET /plain HTTP/1.1\r\n"));
            assert!(head.to_ascii_lowercase().contains("host: api.test.local\r\n"));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nplain").await?;
            Ok::<_, anyhow::Error>(())
        });
        let run = p.start(&json!({"port":0, "testHosts":[NATIVE_HOST]}), &ctx).await?;
        let mut io = TcpStream::connect(("127.0.0.1", run["tunnelPort"].as_u64().unwrap() as u16)).await?;
        io.write_all(format!("CONNECT {dst} HTTP/1.1\r\nHost: {dst}\r\n\r\nGET /plain HTTP/1.1\r\nHost: {NATIVE_HOST}\r\nConnection: close\r\n\r\n").as_bytes()).await?;
        assert!(read_head(&mut io).await?.starts_with(b"HTTP/1.1 200"));
        assert!(read_head(&mut io).await?.starts_with(b"HTTP/1.1 200"));
        let mut body = Vec::new();
        io.read_to_end(&mut body).await?;
        assert_eq!(body, b"plain");
        server.await??;
        let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
        assert_eq!(rows[0]["url"], format!("http://{NATIVE_HOST}/plain"));
        assert_eq!(rows[0]["status"], 200);
        p.stop().await?;
        Ok::<_, anyhow::Error>(())
    }).await?
}

#[tokio::test]
async fn qemu_unknown_and_server_first_protocols_preserve_bytes_in_both_directions() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(12), async {
        let cfg = tempfile::tempdir()?;
        let ctx = MeguminKernel::default().context();
        let p = Traffic::new(cfg.path().into(), Default::default());
        let run = p.start(&json!({"port":0}), &ctx).await?;
        for prefix in [
            &b""[..],
            b"G",
            b"\x16\x03\x03\xff\xff",
            b"GET raw\r\n",
            b"\0\xff",
        ] {
            let origin = TcpListener::bind("127.0.0.1:0").await?;
            let dst = origin.local_addr()?;
            let peer = tokio::spawn(async move {
                let (mut io, _) = origin.accept().await?;
                io.write_all(b"HELLO").await?;
                let mut buf = Vec::new();
                io.read_to_end(&mut buf).await?;
                io.write_all(&buf).await?;
                Ok::<_, anyhow::Error>(())
            });
            let mut io = qemu_connect(run["tunnelPort"].as_u64().unwrap() as u16, dst).await?;
            io.write_all(prefix).await?;
            let mut greeting = [0; 5];
            io.read_exact(&mut greeting).await?;
            assert_eq!(&greeting, b"HELLO");
            io.write_all(b"\x01\x00\xff").await?;
            io.shutdown().await?;
            let mut echo = Vec::new();
            io.read_to_end(&mut echo).await?;
            assert_eq!(echo, [prefix, b"\x01\x00\xff"].concat());
            peer.await??;
        }
        p.stop().await?;
        Ok::<_, anyhow::Error>(())
    })
    .await?
}
#[tokio::test]
async fn loopback_http_tls_ws_redaction_replay_and_shutdown() -> Result<()> {
    let _ = rustls_rustcrypto::provider().install_default();
    let cfg = tempfile::tempdir()?;
    let origin_ca = tempfile::tempdir()?;
    let ca = Authority::load(origin_ca.path())?;
    let tls = TlsAcceptor::from(ca.tls("127.0.0.1")?);
    let kernel = MeguminKernel::default();
    let c = kernel.context();
    let p = Traffic::new(cfg.path().into(), Default::default());
    let mut ws_events = c.events.subscribe();
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let origin = listener.local_addr()?;
    let app = Router::new()
        .route("/audit", get(|| async { "observed" }))
        .route(
            "/socket",
            get(|ws: WebSocketUpgrade| async move {
                ws.on_upgrade(|mut ws| async move {
                    if let Some(Ok(AxMessage::Text(s))) = ws.recv().await {
                        let _ = ws.send(AxMessage::Text(s)).await;
                    }
                })
            }),
        );
    let http = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let secure = listener.local_addr()?;
    let https = tokio::spawn(async move {
        let (s, _) = listener.accept().await?;
        let mut io = tls.accept(s).await?;
        let mut buf = [0; 8192];
        let n = io.read(&mut buf).await?;
        ensure!(
            buf[..n].starts_with(b"GET /secure "),
            "wrong TLS origin request"
        );
        io.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nencrypted")
            .await?;
        io.shutdown().await?;
        Ok::<_, anyhow::Error>(())
    });
    let running = p
        .start(
            &json!({"port":0,"upstreamCaPem":ca.pem,"sessionId":"test"}),
            &c,
        )
        .await?;
    let retained = p
        .invoke_tool("traffic.stop_proxy", json!({"sessionId":"other"}), &c)
        .await?;
    assert_eq!(retained["active"], true);
    assert_eq!(retained["stopped"], false);
    let port = running["port"].as_u64().unwrap() as u16;
    let local = Authority::load(cfg.path())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .no_proxy()
        .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))?)
        .add_root_certificate(reqwest::Certificate::from_pem(local.pem.as_bytes())?)
        .build()?;
    assert_eq!(
        client
            .get(format!("http://{origin}/audit"))
            .header("Authorization", "test-token")
            .send()
            .await?
            .text()
            .await?,
        "observed"
    );
    assert_eq!(
        client
            .get(format!("https://{secure}/secure"))
            .send()
            .await?
            .text()
            .await?,
        "encrypted"
    );
    https.await??;
    let ws_url = format!("ws://{origin}/socket");
    let mut req = ws_url.clone().into_client_request()?;
    *req.uri_mut() = ws_url.parse()?;
    // tungstenite normally sends origin form. Establish the HTTP proxy tunnel before its handshake.
    let mut socket = TcpStream::connect(("127.0.0.1", port)).await?;
    let handshake = format!(
        "GET {ws_url} HTTP/1.1\r\nHost: {origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {}\r\n\r\n",
        req.headers()["sec-websocket-key"].to_str()?
    );
    socket.write_all(handshake.as_bytes()).await?;
    let mut head = vec![];
    while !head.ends_with(b"\r\n\r\n") && head.len() < 8192 {
        head.push(socket.read_u8().await?);
    }
    assert!(
        head.starts_with(b"HTTP/1.1 101"),
        "{}",
        String::from_utf8_lossy(&head)
    );
    let mut ws = tokio_tungstenite::WebSocketStream::from_raw_socket(
        socket,
        tokio_tungstenite::tungstenite::protocol::Role::Client,
        None,
    )
    .await;
    ws.send(Message::text("fixture frame")).await?;
    assert_eq!(
        ws.next().await.transpose()?.unwrap().to_text()?,
        "fixture frame"
    );
    let list = p.invoke_tool("traffic.list_flows", json!({}), &c).await?;
    let rows = list.as_array().unwrap();
    assert_eq!(
        rows.iter().filter(|v| v["protocol"] == "websocket").count(),
        2
    );
    let flow = rows.iter().find(|r| r["path"] == "/audit").unwrap();
    let args = json!({"id":flow["id"]});
    let detail = p.invoke_tool("traffic.get_flow", args.clone(), &c).await?;
    assert_eq!(detail["responseBody"]["text"], "observed");
    assert!(!detail.to_string().contains("test-token"));
    assert!(detail.to_string().contains("[redacted]"));
    assert_eq!(
        p.invoke_tool("traffic.replay_flow", args.clone(), &c)
            .await?["status"],
        200
    );
    assert!(
        p.invoke_tool("traffic.export_curl", args, &c).await?["command"]
            .as_str()
            .unwrap()
            .contains("/audit")
    );
    assert_eq!(
        p.invoke_tool("traffic.export_har", json!({}), &c).await?["log"]["entries"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(ws_events.try_recv().is_ok());
    p.invoke_tool("traffic.stop_proxy", json!({"sessionId":"test"}), &c)
        .await?;
    assert!(
        TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port)))
            .await
            .is_err()
    );
    http.abort();
    Ok(())
}

#[tokio::test]
async fn abandoned_tls_handshake_publishes_connect() -> Result<()> {
    let cfg = tempfile::tempdir()?;
    let p = Traffic::new(cfg.path().into(), Default::default());
    let ctx = MeguminKernel::default().context();
    let mut events = ctx.events.subscribe();
    let running = p.start(&json!({"port":0}), &ctx).await?;
    let mut stream =
        TcpStream::connect(("127.0.0.1", running["port"].as_u64().unwrap() as u16)).await?;
    stream
        .write_all(b"CONNECT demo.example:8443 HTTP/1.1\r\nHost: demo.example:8443\r\n\r\n")
        .await?;
    let mut buf = [0; 1024];
    let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await??;
    assert!(buf[..n].starts_with(b"HTTP/1.1 200"));
    stream.shutdown().await?;
    let flow = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let event = events.recv().await?;
            if event.kind == "traffic.flow" {
                return Ok::<_, anyhow::Error>(event.payload);
            }
        }
    })
    .await??;
    assert_eq!(flow["url"], "https://demo.example:8443/");
    assert_eq!(flow["method"], "CONNECT");
    assert_eq!(flow["protocol"], "https-tls-error");
    assert_eq!(flow["status"], 0);
    assert_eq!(flow["host"], "demo.example");
    assert!(
        flow["note"]
            .as_str()
            .is_some_and(|s| s.contains("关闭") || s.contains("eof"))
    );
    p.stop().await?;
    Ok(())
}

#[tokio::test]
async fn closing_workspace_stops_its_proxy() -> Result<()> {
    let cfg = tempfile::tempdir()?;
    let kernel = MeguminKernel::default();
    let workspace = Arc::new(WorkspaceState::new(Arc::from([]), Default::default()));
    let ctx = kernel.context_for(Some(workspace.clone()));
    let p = Traffic::new(cfg.path().into(), Default::default());
    let port = p.start(&json!({"port":0}), &ctx).await?["port"]
        .as_u64()
        .unwrap() as u16;
    workspace.lifetime.cancel();
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if p.run.lock().await.is_none() {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await?;
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    Ok(())
}

#[tokio::test]
async fn expired_device_journal_and_disconnect_do_not_wedge_capture() -> Result<()> {
    let cfg = tempfile::tempdir()?;
    let mut p = Traffic::new(cfg.path().into(), Default::default());
    let socket = TcpListener::bind(("127.0.0.1", 0)).await?;
    p.adb.address = socket.local_addr()?;
    drop(socket);
    let b = ProxyBinding {
        device: "vanished".into(),
        port: 8960,
        previous: "null".into(),
        owned_reverse: true,
    };
    let journal = cfg.path().join("proxy-restore.json");
    std::fs::write(&journal, serde_json::to_vec(&b)?)?;
    let ctx = MeguminKernel::default().context();
    let r = p
        .start(
            &json!({"port":0,"autoConfigureAdbProxy":true,"deviceId":"sim-pixel-9-pro"}),
            &ctx,
        )
        .await?;
    assert_eq!(r["adbProxyConfigured"], false);
    assert!(r["restoreWarning"].as_str().unwrap().contains("vanished"));
    assert!(!journal.exists());
    std::fs::write(&journal, serde_json::to_vec(&b)?)?;
    p.run.lock().await.as_mut().unwrap().binding = Some(b);
    let stopped = p.stop().await?;
    assert_eq!(stopped["active"], false);
    assert!(stopped["restoreWarning"].is_string());
    let result = p
        .start(&json!({"port":0,"autoConfigureAdbProxy":true}), &ctx)
        .await?;
    assert!(result["warning"].is_string());
    assert_eq!(r["tunnelPort"], result["tunnelPort"]);
    assert_eq!(
        p.invoke_tool(
            "traffic.stop_proxy",
            json!({"captureId":r["captureId"]}),
            &ctx
        )
        .await?["active"],
        true
    );
    p.stop().await?;
    Ok(())
}

#[tokio::test]
async fn upstream_failures_and_tcp_tunnels_are_observable() -> Result<()> {
    let cfg = tempfile::tempdir()?;
    let ctx = MeguminKernel::default().context();
    let p = Traffic::new(cfg.path().into(), Default::default());
    let upstream = TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = upstream.local_addr()?;
    let server = tokio::spawn(async move {
        let (mut s, _) = upstream.accept().await?;
        let mut head = vec![];
        while !head.ends_with(b"\r\n\r\n") {
            head.push(s.read_u8().await?);
        }
        assert!(head.starts_with(b"GET http://offline.invalid/a HTTP/1.1\r\n"));
        s.shutdown().await?;
        Ok::<_, anyhow::Error>(())
    });
    let run = p
        .start(
            &json!({"port":0,"upstreamProxy":format!("http://{addr}")}),
            &ctx,
        )
        .await?;
    let mut client =
        TcpStream::connect(("127.0.0.1", run["port"].as_u64().unwrap() as u16)).await?;
    client.write_all(b"GET http://offline.invalid/a HTTP/1.1\r\nHost: offline.invalid\r\nConnection: close\r\n\r\n").await?;
    let mut reply = String::new();
    client.read_to_string(&mut reply).await?;
    assert!(reply.starts_with("HTTP/1.1 502"));
    server.await??;
    let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
    assert_eq!(rows[0]["protocol"], "http-upstream-error");
    assert_eq!(rows[0]["status"], 502);
    assert!(rows[0]["note"].as_str().unwrap().contains("上游"));
    let echo = TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = echo.local_addr()?;
    let mut raw =
        TcpStream::connect(("127.0.0.1", run["tunnelPort"].as_u64().unwrap() as u16)).await?;
    raw.write_all(format!("CONNECT {addr} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes())
        .await?;
    let (mut origin, _) = echo.accept().await?;
    let mut header = vec![];
    while !header.ends_with(b"\r\n\r\n") {
        header.push(raw.read_u8().await?);
    }
    assert!(header.starts_with(b"HTTP/1.1 200"));
    raw.write_all(b"opaque").await?;
    let mut bytes = [0; 6];
    origin.read_exact(&mut bytes).await?;
    assert_eq!(&bytes, b"opaque");
    let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
    assert_eq!(rows[0]["protocol"], "tcp-tunnel");
    p.stop().await?;
    Ok(())
}

#[tokio::test]
async fn https_upstream_proxy_rejection_is_recorded() -> Result<()> {
    let cfg = tempfile::tempdir()?;
    let ctx = MeguminKernel::default().context();
    let p = Traffic::new(cfg.path().into(), Default::default());
    let proxy = TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = proxy.local_addr()?;
    let peer = tokio::spawn(async move {
        let (mut s, _) = proxy.accept().await?;
        let mut head = vec![];
        while !head.ends_with(b"\r\n\r\n") {
            head.push(s.read_u8().await?);
        }
        ensure!(
            head.starts_with(b"CONNECT denied.invalid:443 HTTP/1.1\r\n"),
            "invalid upstream tunnel"
        );
        s.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            .await?;
        Ok::<_, anyhow::Error>(())
    });
    let run = p
        .start(
            &json!({"port":0,"upstreamProxy":format!("http://{addr}")}),
            &ctx,
        )
        .await?;
    let pem = Authority::load(cfg.path())?.pem;
    let client = reqwest::Client::builder()
        .no_proxy()
        .proxy(reqwest::Proxy::all(format!(
            "http://127.0.0.1:{}",
            run["port"]
        ))?)
        .add_root_certificate(reqwest::Certificate::from_pem(pem.as_bytes())?)
        .timeout(Duration::from_secs(8))
        .build()?;
    assert_eq!(
        client
            .get("https://denied.invalid/path")
            .send()
            .await?
            .status(),
        502
    );
    peer.await??;
    let rows = p.invoke_tool("traffic.list_flows", json!({}), &ctx).await?;
    assert_eq!(rows[0]["status"], 502);
    assert_eq!(rows[0]["protocol"], "https-upstream-error");
    assert!(!rows[0]["note"].as_str().unwrap().is_empty());
    p.stop().await?;
    Ok(())
}
