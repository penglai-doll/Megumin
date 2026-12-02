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
