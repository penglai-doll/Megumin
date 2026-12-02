use megumin_dynamic::adb::AdbClient;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
async fn req(s: &mut tokio::net::TcpStream) -> String {
    let mut h = [0; 4];
    s.read_exact(&mut h).await.unwrap();
    let len = usize::from_str_radix(std::str::from_utf8(&h).unwrap(), 16).unwrap();
    let mut b = vec![0; len];
    s.read_exact(&mut b).await.unwrap();
    String::from_utf8(b).unwrap()
}
#[tokio::test]
async fn adb_wire_devices_processes_packages_and_pid_scoped_logcat() {
    let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let adb = AdbClient {
        address: l.local_addr().unwrap(),
    };
    let task = tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            tokio::spawn(async move {
                let mut cmd = req(&mut s).await;
                if cmd == "host:transport:test-serial" {
                    s.write_all(b"OKAY").await.unwrap();
                    cmd = req(&mut s).await;
                }
                let (framed, answer) = match cmd.as_str() {
                    "host:devices-l" => (
                        true,
                        "test-serial device product:test model:Test_Phone transport_id:1\n",
                    ),
                    "shell:getprop ro.build.version.release" => (false, "15\n"),
                    "shell:getprop ro.product.cpu.abi" => (false, "arm64-v8a\n"),
                    "shell:ps -A" => (
                        false,
                        "USER PID PPID NAME\nu0_a10 132 1 com.example.audit\n",
                    ),
                    "track-jdwp" => (true, "132\n"),
                    "shell:pm list packages -3" => (false, "package:com.example.audit\n"),
                    "shell:logcat -T 1 --pid=132 -v threadtime" => (
                        false,
                        "12-01 10:00:00.100 132 132 I Megumin: trace durationMs=7\n",
                    ),
                    _ => panic!("unexpected service {cmd}"),
                };
                s.write_all(b"OKAY").await.unwrap();
                if framed {
                    s.write_all(format!("{:04X}", answer.len()).as_bytes())
                        .await
                        .unwrap();
                }
                s.write_all(answer.as_bytes()).await.unwrap();
            });
        }
    });
    let dev = adb.devices().await.unwrap();
    assert_eq!(dev.len(), 1);
    assert_eq!(dev[0].android_version, "15");
    assert_eq!(dev[0].name, "Test Phone");
    let p = adb.processes("test-serial").await.unwrap();
    assert_eq!(p[0].pid, 132);
    assert!(p[0].debuggable);
    assert_eq!(
        adb.packages("test-serial").await.unwrap(),
        ["com.example.audit"]
    );
    let mut text = String::new();
    adb.logcat("test-serial", 132)
        .await
        .unwrap()
        .read_to_string(&mut text)
        .await
        .unwrap();
    assert!(text.contains("durationMs=7"));
    task.abort();
}

#[tokio::test]
async fn restore_device_proxy_and_owned_reverse() {
    use megumin_dynamic::adb::ProxyBinding;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let adb = AdbClient {
        address: listener.local_addr().unwrap(),
    };
    let peer = tokio::spawn(async move {
        let forwards = "host-1 tcp:18234 tcp:18234\nhost-1 tcp:9000 tcp:9000\n";
        let reverse = format!("{:04x}{forwards}", forwards.len());
        for (cmd, body) in [
            ("shell:settings get global http_proxy", "127.0.0.1:18234"),
            ("shell:settings put global http_proxy :0", ""),
            ("shell:settings get global http_proxy", ":0"),
            ("reverse:list-forward", reverse.as_str()),
            ("reverse:killforward:tcp:18234", "OKAY"),
        ] {
            let (mut sock, _) = listener.accept().await.unwrap();
            assert_eq!(req(&mut sock).await, "host:transport:selected");
            sock.write_all(b"OKAY").await.unwrap();
            assert_eq!(req(&mut sock).await, cmd);
            sock.write_all(b"OKAY").await.unwrap();
            sock.write_all(body.as_bytes()).await.unwrap();
        }
    });
    adb.restore_proxy(&ProxyBinding {
        device: "selected".into(),
        previous: "null".into(),
        port: 18234,
        owned_reverse: true,
    })
    .await
    .unwrap();
    peer.await.unwrap();
}
