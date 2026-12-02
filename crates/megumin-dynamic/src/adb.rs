//! ADB server protocol. Command strings sent to Android are fixed or use a parsed numeric PID.
use megumin_plugin_api::*;
use std::net::{Ipv4Addr, SocketAddr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::{Duration, timeout},
};
#[derive(Clone)]
pub struct AdbClient {
    pub address: SocketAddr,
}
impl Default for AdbClient {
    fn default() -> Self {
        let port = std::env::var("ANDROID_ADB_SERVER_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&n| n != 0)
            .unwrap_or(5037);
        Self {
            address: (Ipv4Addr::LOCALHOST, port).into(),
        }
    }
}
async fn packet(s: &mut TcpStream) -> Result<Vec<u8>> {
    let mut len = [0; 4];
    s.read_exact(&mut len).await?;
    let size = usize::from_str_radix(std::str::from_utf8(&len)?, 16)?;
    let mut b = vec![0; size];
    s.read_exact(&mut b).await?;
    Ok(b)
}
async fn request(s: &mut TcpStream, cmd: &str) -> Result<()> {
    ensure!(cmd.len() <= 65535, "ADB 命令过长，请缩短输入");
    s.write_all(format!("{:04x}{cmd}", cmd.len()).as_bytes())
        .await?;
    let mut status = [0; 4];
    s.read_exact(&mut status).await?;
    match &status {
        b"OKAY" => Ok(()),
        b"FAIL" => bail!("ADB: {}", String::from_utf8_lossy(&packet(s).await?)),
        _ => bail!("ADB 服务端响应异常，请检查连接并重新连接设备"),
    }
}
impl AdbClient {
    pub(crate) async fn service(&self, serial: Option<&str>, cmd: &str) -> Result<TcpStream> {
        timeout(Duration::from_secs(3), async {
            let mut s = TcpStream::connect(self.address)
                .await
                .context("无法连接本机 ADB 服务，请检查 Android SDK 和设备连接")?;
            if let Some(id) = serial {
                ensure!(
                    !id.is_empty() && id.len() < 256 && !id.chars().any(char::is_control),
                    "无效设备序列号，请重新选择已连接的设备"
                );
                request(&mut s, &format!("host:transport:{id}")).await?;
            }
            request(&mut s, cmd).await?;
            Ok(s)
        })
        .await
        .context("ADB 连接超时，请重新连接设备")?
    }
    pub(crate) async fn shell(&self, id: &str, cmd: &str) -> Result<String> {
        let s = self.service(Some(id), cmd).await?;
        let mut b = Vec::new();
        timeout(
            Duration::from_secs(4),
            s.take(4 * 1024 * 1024 + 1).read_to_end(&mut b),
        )
        .await??;
        ensure!(
            b.len() <= 4 * 1024 * 1024,
            "设备响应超过 4 MiB，请缩小查询范围"
        );
        Ok(String::from_utf8_lossy(&b).into_owned())
    }
    pub async fn online(&self, device: &str) -> Result<bool> {
        let mut s = self.service(None, "host:devices").await?;
        let data = timeout(Duration::from_secs(2), packet(&mut s)).await??;
        Ok(std::str::from_utf8(&data)?
            .lines()
            .any(|line| line.split_whitespace().eq([device, "device"])))
    }
    pub async fn forward_27042(&self, device: &str) -> Result<bool> {
        let mut s = self.service(None, "host:list-forward").await?;
        let data = timeout(Duration::from_secs(2), packet(&mut s)).await??;
        Ok(std::str::from_utf8(&data)?
            .lines()
            .any(|l| l.split_whitespace().eq([device, "tcp:27042", "tcp:27042"])))
    }
    pub async fn forward_tcp(&self, device: &str, local_port: u16, remote_port: u16) -> Result<()> {
        ensure!(
            !device.is_empty() && device.len() < 256 && !device.chars().any(char::is_control),
            "无效设备序列号"
        );
        let mut s = self
            .service(
                None,
                &format!("host-serial:{device}:forward:tcp:{local_port};tcp:{remote_port}"),
            )
            .await?;
        let mut status = [0; 4];
        timeout(Duration::from_secs(3), s.read_exact(&mut status)).await??;
        match &status {
            b"OKAY" => Ok(()),
            b"FAIL" => bail!(
                "ADB forward: {}",
                String::from_utf8_lossy(&packet(&mut s).await?)
            ),
            _ => bail!(
                "ADB forward rejected: {}",
                String::from_utf8_lossy(&status)
            ),
        }
    }
    pub async fn is_root(&self, device: &str) -> bool {
        self.shell(device, "shell:id -u")
            .await
            .is_ok_and(|u| u.trim() == "0")
    }
    pub async fn root_device(&self, device: &str) -> Result<bool> {
        if self.is_root(device).await {
            return Ok(true);
        }
        let debuggable = self
            .shell(device, "shell:getprop ro.debuggable")
            .await
            .unwrap_or_default();
        if debuggable.trim() != "1" {
            return Ok(false);
        }
        let _ = self.service(Some(device), "root:").await;
        for _ in 0..20 {
            if self.is_root(device).await {
                return Ok(true);
            }
            if let Some(port) = device
                .strip_prefix("emulator-")
                .and_then(|s| s.parse::<u16>().ok())
            {
                let _ = self.register_emulator(port).await;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Ok(self.is_root(device).await)
    }
    pub async fn shell_root(&self, device: &str, command: &str) -> Result<String> {
        if self.is_root(device).await {
            return self.shell(device, &format!("shell:{command}")).await;
        }
        if self
            .shell(device, "shell:su -c 'id -u'")
            .await
            .is_ok_and(|u| u.trim() == "0")
        {
            let quoted = command.replace('\'', "'\"'\"'");
            return self
                .shell(device, &format!("shell:su -c '{quoted}'"))
                .await;
        }
        if self.root_device(device).await.unwrap_or(false) {
            return self.shell(device, &format!("shell:{command}")).await;
        }
        bail!("当前设备未获得 Root 权限")
    }
    pub async fn proxy_state(
        &self,
        device: &str,
        port: Option<u16>,
    ) -> Result<(String, Option<bool>)> {
        let value = self
            .shell(device, "shell:settings get global http_proxy")
            .await?;
        let reverse = if let Some(port) = port {
            let mut s = self.service(Some(device), "reverse:list-forward").await?;
            let data = timeout(Duration::from_secs(2), packet(&mut s)).await??;
            let needle = format!("tcp:{port}");
            Some(
                std::str::from_utf8(&data)?
                    .lines()
                    .any(|l| l.split_whitespace().skip(1).eq([&needle, &needle])),
            )
        } else {
            None
        };
        Ok((value.trim().into(), reverse))
    }
    pub async fn devices(&self) -> Result<Vec<DynamicDevice>> {
        let mut s = self.service(None, "host:devices-l").await?;
        let bytes = timeout(Duration::from_secs(2), packet(&mut s)).await??;
        let mut items = vec![];
        for line in std::str::from_utf8(&bytes)?.lines() {
            let parts: Vec<_> = line.split_whitespace().collect();
            if parts.len() < 2 {
                continue;
            }
            let id = parts[0];
            let online = parts[1] == "device";
            let (version, abi) = if online {
                let (v, a) = tokio::join!(
                    self.shell(id, "shell:getprop ro.build.version.release"),
                    self.shell(id, "shell:getprop ro.product.cpu.abi")
                );
                (v.unwrap_or_default(), a.unwrap_or_default())
            } else {
                Default::default()
            };
            items.push(DynamicDevice {
                id: id.into(),
                name: parts
                    .iter()
                    .find_map(|s| s.strip_prefix("model:"))
                    .unwrap_or(id)
                    .replace('_', " "),
                android_version: version.trim().into(),
                abi: abi.trim().into(),
                transport: if id.contains(':') || id.starts_with("emulator-") {
                    "adb_tcp"
                } else {
                    "adb_usb"
                }
                .into(),
                engine: "adb_telemetry".into(),
                status: if online { "online" } else { "offline" }.into(),
            });
        }
        Ok(items)
    }
    pub async fn packages(&self, id: &str) -> Result<Vec<String>> {
        Ok(self
            .shell(id, "shell:pm list packages -3")
            .await?
            .lines()
            .filter_map(|l| l.trim().strip_prefix("package:").map(str::to_owned))
            .collect())
    }
    pub async fn processes(&self, id: &str) -> Result<Vec<ProcessInfo>> {
        let output = self.shell(id, "shell:ps -A").await?;
        let mut lines = output.lines();
        let cols: Vec<_> = lines
            .next()
            .context("设备未返回进程列表，请检查设备是否在线")?
            .split_whitespace()
            .collect();
        let col = |name: &str| {
            cols.iter()
                .position(|v| *v == name)
                .context("设备进程列表缺少必要列")
        };
        let (ip, iu) = (col("PID")?, col("USER")?);
        let iname = col("NAME")
            .or_else(|_| col("CMDLINE"))
            .or_else(|_| col("CMD"))?;
        let debug = timeout(Duration::from_millis(800), async {
            let mut s = self.service(Some(id), "track-jdwp").await?;
            packet(&mut s).await
        })
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
        let debug: std::collections::BTreeSet<usize> = String::from_utf8_lossy(&debug)
            .split_whitespace()
            .filter_map(|p| p.parse().ok())
            .collect();
        Ok(lines
            .filter_map(|line| {
                let row: Vec<_> = line.split_whitespace().collect();
                let pid = row.get(ip)?.parse().ok()?;
                Some(ProcessInfo {
                    pid,
                    name: row.get(iname)?.to_string(),
                    user: row.get(iu)?.to_string(),
                    debuggable: debug.contains(&pid),
                })
            })
            .collect())
    }
    pub async fn logcat(&self, id: &str, pid: usize) -> Result<TcpStream> {
        self.service(
            Some(id),
            &format!("shell:logcat -T 1 --pid={pid} -v threadtime"),
        )
        .await
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct ProxyBinding {
    pub device: String,
    pub previous: String,
    pub port: u16,
    pub owned_reverse: bool,
}
impl AdbClient {
    pub async fn register_emulator(&self, console: u16) -> Result<()> {
        ensure!(
            (5554..=5682).contains(&console) && console % 2 == 0,
            "invalid emulator console port"
        );
        self.service(None, &format!("host:emulator:{}", console + 1))
            .await?;
        Ok(())
    }
    async fn reverse_cmd(&self, device: &str, cmd: &str) -> Result<()> {
        let mut s = self.service(Some(device), cmd).await?;
        let mut status = [0; 4];
        timeout(Duration::from_secs(3), s.read_exact(&mut status)).await??;
        ensure!(
            &status == b"OKAY",
            "ADB reverse rejected: {}",
            String::from_utf8_lossy(&status)
        );
        Ok(())
    }
    pub async fn plan_proxy(&self, device: &str, port: u16) -> Result<ProxyBinding> {
        let previous = self
            .shell(device, "shell:settings get global http_proxy")
            .await?
            .trim()
            .to_owned();
        ensure!(
            previous
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".:[]-_".contains(&b)),
            "invalid previous Android proxy"
        );
        let mut list = self.service(Some(device), "reverse:list-forward").await?;
        let raw = timeout(Duration::from_secs(3), packet(&mut list)).await??;
        let needle = format!("tcp:{port}");
        let list = String::from_utf8_lossy(&raw);
        let existing = list
            .lines()
            .find(|line| line.split_whitespace().nth(1) == Some(&needle));
        if let Some(line) = existing {
            ensure!(
                line.split_whitespace().nth(2) == Some(&needle),
                "device reverse port in use"
            )
        }
        Ok(ProxyBinding {
            previous,
            device: device.into(),
            port,
            owned_reverse: existing.is_none(),
        })
    }
    pub async fn apply_proxy(&self, binding: &ProxyBinding) -> Result<()> {
        let device = &binding.device;
        let port = binding.port;
        let needle = format!("tcp:{port}");
        if binding.owned_reverse {
            self.reverse_cmd(
                device,
                &format!("reverse:forward:norebind:{needle};{needle}"),
            )
            .await?;
        }
        let configured = async {
            self.shell(
                device,
                &format!("shell:settings put global http_proxy 127.0.0.1:{port}"),
            )
            .await?;
            ensure!(
                self.shell(device, "shell:settings get global http_proxy")
                    .await?
                    .trim()
                    == format!("127.0.0.1:{port}"),
                "device did not accept proxy"
            );
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(e) = configured {
            self.restore_proxy(&binding).await?;
            return Err(e);
        }
        Ok(())
    }
    pub async fn restore_proxy(&self, b: &ProxyBinding) -> Result<()> {
        ensure!(
            b.previous
                .bytes()
                .all(|v| v.is_ascii_alphanumeric() || b".:[]-_".contains(&v)),
            "invalid saved proxy value"
        );
        let current = self
            .shell(&b.device, "shell:settings get global http_proxy")
            .await?;
        if current.trim() == format!("127.0.0.1:{}", b.port) {
            let cmd = if b.previous == "null" || b.previous.is_empty() {
                "shell:settings put global http_proxy :0".into()
            } else {
                format!("shell:settings put global http_proxy {}", b.previous)
            };
            self.shell(&b.device, &cmd).await?;
            let actual = self
                .shell(&b.device, "shell:settings get global http_proxy")
                .await?;
            let cleared = matches!(actual.trim(), "null" | "" | ":0");
            ensure!(
                actual.trim() == b.previous
                    || cleared && matches!(b.previous.as_str(), "null" | "" | ":0"),
                "设备代理未恢复，请重新连接设备后停止抓包"
            );
        }
        let mut list = self
            .service(Some(&b.device), "reverse:list-forward")
            .await?;
        let raw = timeout(Duration::from_secs(3), packet(&mut list)).await??;
        let needle = format!("tcp:{}", b.port);
        if b.owned_reverse
            && String::from_utf8_lossy(&raw).lines().any(|line| {
                let fields: Vec<_> = line.split_whitespace().collect();
                fields.get(1) == Some(&needle.as_str()) && fields.get(2) == Some(&needle.as_str())
            })
        {
            self.reverse_cmd(&b.device, &format!("reverse:killforward:tcp:{}", b.port))
                .await?;
        }
        Ok(())
    }
}
