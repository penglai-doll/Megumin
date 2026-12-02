use megumin_dynamic::{HybridDynamicEngine, adb::AdbClient};
use megumin_plugin_api::*;
use std::sync::Arc;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

async fn request(socket: &mut TcpStream) -> String {
    let mut prefix = [0; 4];
    socket.read_exact(&mut prefix).await.unwrap();
    let n = usize::from_str_radix(std::str::from_utf8(&prefix).unwrap(), 16).unwrap();
    let mut data = vec![0; n];
    socket.read_exact(&mut data).await.unwrap();
    String::from_utf8(data).unwrap()
}
async fn session(listener: &TcpListener, expected: &str) -> TcpStream {
    let (mut socket, _) = listener.accept().await.unwrap();
    assert_eq!(request(&mut socket).await, "host:transport:USB42");
    socket.write_all(b"OKAY").await.unwrap();
    assert_eq!(request(&mut socket).await, expected);
    socket.write_all(b"OKAY").await.unwrap();
    socket
}
#[tokio::test]
async fn spawn_and_observe_release_process_without_jdwp() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut engine = HybridDynamicEngine::default();
    engine.adb = AdbClient {
        address: listener.local_addr().unwrap(),
    };
    let (ready, wait) = tokio::sync::oneshot::channel();
    let peer = tokio::spawn(async move {
        for (cmd, body) in [
            ("shell:ps -A", "USER PID NAME\n"),
            ("track-jdwp", "0000"),
            (
                "shell:monkey -p app.release -c android.intent.category.LAUNCHER 1",
                "Events injected: 1\n",
            ),
            ("shell:ps -A", "USER PID NAME\nu0_a12 41 app.release\n"),
            ("track-jdwp", "0000"),
        ] {
            session(&listener, cmd)
                .await
                .write_all(body.as_bytes())
                .await
                .unwrap();
        }
        let mut socket = session(&listener, "shell:logcat -T 1 --pid=41 -v threadtime").await;
        drop(session(&listener, "shell:pidof frida-server megumin-frida-server").await);
        wait.await.unwrap();
        socket
            .write_all(b"12-01 10:00:00.100 41 41 I Megumin: crypto algorithm=AES\n")
            .await
            .unwrap();
        let next =
            tokio::time::timeout(std::time::Duration::from_millis(2300), listener.accept()).await;
        assert!(next.is_err(), "unsolicited device polling");
        socket
    });
    let mut snap = WorkspaceSnapshot::default();
    snap.summary.package_name = "app.release".into();
    let (events, mut receive) = tokio::sync::broadcast::channel(10);
    let c = ToolContext {
        settings: Default::default(),
        active: Some(Arc::new(WorkspaceState::new(Arc::from([]), snap))),
        events,
        cancel: CancellationToken::new(),
        hooks: vec![],
        extensions: Default::default(),
    };
    tokio::time::timeout(std::time::Duration::from_secs(5),async{
        let result=engine.invoke_tool("dynamic.run_script",json!({"deviceId":"USB42","packageName":"app.release","mode":"spawn","presetIds":["probe.crypto"],"customScript":"void 0;"}),&c).await.unwrap();
        assert_eq!(result["engine"],"adb_telemetry");assert_eq!(result["pid"],41);
        assert_eq!(result["customScriptExecuted"],false);
        assert!(result["warning"].as_str().unwrap().contains("设备未报告"));
        assert_eq!(result["activeProbes"],json!(["probe.crypto"]));
        ready.send(()).unwrap();
        let event=receive.recv().await.unwrap();
        assert_eq!(event.kind,"dynamic.event");
        let _socket = peer.await.unwrap();
        engine.invoke_tool("dynamic.detach",json!({"sessionId":result["sessionId"]}),&c).await.unwrap();
    }).await.unwrap();
}

#[tokio::test]
async fn attach_defaults_spawn_then_stale_pid_poll_ends_quietly() -> Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let mut engine = HybridDynamicEngine::default();
    engine.adb.address = listener.local_addr()?;
    let (stop, wait) = tokio::sync::oneshot::channel();
    let peer = tokio::spawn(async move {
        for (cmd, body) in [
            ("shell:ps -A", "USER PID NAME\n"),
            ("track-jdwp", "0000"),
            (
                "shell:monkey -p app.release -c android.intent.category.LAUNCHER 1",
                "Events injected: 1\n",
            ),
            ("shell:ps -A", "USER PID NAME\nu0 41 app.release\n"),
            ("track-jdwp", "0000"),
        ] {
            session(&listener, cmd)
                .await
                .write_all(body.as_bytes())
                .await?;
        }
        let _logs = session(&listener, "shell:logcat -T 1 --pid=41 -v threadtime").await;
        for (cmd, body) in [
            ("shell:ps -A", "USER PID NAME\nu0 41 app.release\n"),
            ("track-jdwp", "0000"),
            ("shell:logcat -d -t 400 --pid=41 -v threadtime -v epoch", ""),
            ("shell:ps -A", "USER PID NAME\nu0 99 app.release\n"),
            ("track-jdwp", "0000"),
        ] {
            session(&listener, cmd)
                .await
                .write_all(body.as_bytes())
                .await?;
        }
        wait.await?;
        Ok::<_, anyhow::Error>(())
    });
    let mut snap = WorkspaceSnapshot::default();
    snap.summary.package_name = "app.release".into();
    let (events, mut receive) = tokio::sync::broadcast::channel(8);
    let c = ToolContext {
        settings: Default::default(),
        active: Some(Arc::new(WorkspaceState::new(Arc::from([]), snap))),
        events,
        cancel: CancellationToken::new(),
        hooks: vec![],
        extensions: Default::default(),
    };
    let engine = Arc::new(engine);
    let attach = engine
        .invoke_tool(
            "dynamic.attach",
            json!({"deviceId":"USB42","autoSpawn":true}),
            &c,
        )
        .await?;
    assert_eq!(attach["pid"], 41);
    let monitor = megumin_dynamic::monitors::Monitor {
        engine,
        inspector: false,
    };
    for _ in 0..3 {
        assert_eq!(
            monitor
                .invoke_tool(
                    "sysmon.stream_logcat",
                    json!({"sessionId":attach["sessionId"]}),
                    &c
                )
                .await?,
            json!([])
        );
    }
    let quiet = receive.recv().await?;
    assert_eq!(quiet.kind, "sysmon.logcat");
    let event = receive.recv().await?;
    assert_eq!(event.kind, "dynamic.session_ended");
    assert_eq!(event.payload["currentPid"], 99);
    stop.send(()).unwrap();
    peer.await??;
    Ok(())
}
