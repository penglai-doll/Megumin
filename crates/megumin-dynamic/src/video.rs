//! Screen capture packets for the desktop viewer.
use crate::adb::AdbClient;
use megumin_plugin_api::*;
use tokio::{
    io::AsyncReadExt,
    sync::mpsc,
    time::{Duration, Instant, timeout},
};

const LIMIT: usize = 64 << 20;

pub enum Packet {
    Meta {
        mode: &'static str,
        width: u32,
        height: u32,
        device_width: u32,
        device_height: u32,
    },
    Frame(Vec<u8>),
}

#[derive(Clone, Copy)]
pub struct StreamSettings {
    pub max_size: u32,
    pub bitrate_mbps: u8,
}

fn wm_size(text: &str) -> Option<(u32, u32)> {
    ["Override size:", "Physical size:"]
        .iter()
        .find_map(|label| {
            text.lines().find_map(|line| {
                let (w, h) = line.trim().strip_prefix(label)?.trim().split_once('x')?;
                let pair = (w.parse().ok()?, h.parse().ok()?);
                ((1..=16384).contains(&pair.0) && (1..=16384).contains(&pair.1)).then_some(pair)
            })
        })
}
fn scaled((w, h): (u32, u32), max_size: u32) -> (u32, u32) {
    let long = w.max(h);
    let target = if max_size == 0 {
        long
    } else {
        long.min(max_size)
    };
    ((w * target / long).max(1), (h * target / long).max(1))
}
fn video_size(device: (u32, u32), max_size: u32) -> Option<(u32, u32)> {
    if max_size == 0 {
        return None;
    }
    let (w, h) = scaled(device, max_size);
    let align = |n: u32| ((n + 8) / 16 * 16).max(16).min(max_size / 16 * 16);
    Some((align(w), align(h)))
}

/// Preserve the final still and stop re-sending it while the display is idle.
/// Keep at most one small compressed frame per viewer, never a raw framebuffer.
#[derive(Default)]
struct StillCache {
    previous: Vec<u8>,
    same: u8,
}

impl StillCache {
    fn changed(&mut self, frame: &[u8], geometry_changed: bool) -> bool {
        if !geometry_changed && self.previous == frame {
            self.same = self.same.saturating_add(1);
            return false;
        }
        self.same = 0;
        self.previous.clear();
        if frame.len() <= 2 << 20 {
            self.previous.extend_from_slice(frame);
        }
        true
    }

    fn interval(&self, mode: &str) -> Duration {
        let ms = match (mode, self.same >= 4) {
            ("mjpeg", false) => 60,
            ("mjpeg", true) => 160,
            (_, false) => 160,
            (_, true) => 300,
        };
        Duration::from_millis(ms)
    }
}

pub async fn stream(
    adb: &AdbClient,
    id: &str,
    mode: &str,
    settings: StreamSettings,
    tx: mpsc::Sender<Packet>,
) -> Result<()> {
    let closed = tx.clone();
    tokio::select! {
        _ = closed.closed() => Ok(()),
        result = produce(adb, id, mode, settings, tx) => result,
    }
}
async fn produce(
    adb: &AdbClient,
    id: &str,
    mode: &str,
    settings: StreamSettings,
    tx: mpsc::Sender<Packet>,
) -> Result<()> {
    let mut mode = match mode {
        "h264" => "h264",
        "mjpeg" => "mjpeg",
        "png" => "png",
        _ => bail!("未知投屏模式"),
    };
    let mut dimensions = None;
    let mut cache = StillCache::default();
    let mut native_size_only = settings.max_size == 0;
    while !tx.is_closed() {
        let frame_start = Instant::now();
        if mode == "h264" {
            let device = adb
                .shell(id, "shell:wm size")
                .await
                .ok()
                .and_then(|s| wm_size(&s));
            let size = device
                .and_then(|d| video_size(d, settings.max_size))
                .filter(|_| !native_size_only);
            let mut delivered = false;
            if recording(adb, id, &tx, device, size, settings, &mut delivered)
                .await
                .is_err()
            {
                if size.is_some() && !delivered && !tx.is_closed() {
                    native_size_only = true;
                    if recording(adb, id, &tx, device, None, settings, &mut delivered)
                        .await
                        .is_ok()
                    {
                        continue;
                    }
                }
                mode = "mjpeg";
            }
            continue;
        }
        let (w, h, dw, dh, frame) = if mode == "mjpeg" {
            match screenshot(adb, id, settings.max_size).await {
                Ok(frame) => frame,
                Err(_) => {
                    mode = "png";
                    dimensions = None;
                    continue;
                }
            }
        } else {
            let bytes = capture(adb, id, "exec:screencap -p").await?;
            ensure!(
                bytes.len() >= 33
                    && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    && &bytes[12..16] == b"IHDR",
                "设备未返回有效 PNG"
            );
            let width = u32::from_be_bytes(bytes[16..20].try_into()?);
            let height = u32::from_be_bytes(bytes[20..24].try_into()?);
            ensure!(width > 0 && height > 0, "无效 PNG 尺寸");
            (width, height, width, height, tagged(4, &bytes))
        };
        let geometry_changed = dimensions != Some((w, h, dw, dh));
        if geometry_changed {
            tx.send(Packet::Meta {
                mode,
                width: w,
                height: h,
                device_width: dw,
                device_height: dh,
            })
            .await
            .map_err(|_| anyhow!("连接结束"))?;
            dimensions = Some((w, h, dw, dh));
        }
        if cache.changed(&frame, geometry_changed) {
            tx.send(Packet::Frame(frame))
                .await
                .map_err(|_| anyhow!("连接结束"))?;
        }
        let min_interval = cache.interval(mode);
        if let Some(remaining) = min_interval.checked_sub(frame_start.elapsed()) {
            tokio::time::sleep(remaining).await;
        }
    }
    Ok(())
}

async fn screenshot(
    adb: &AdbClient,
    id: &str,
    max_size: u32,
) -> Result<(u32, u32, u32, u32, Vec<u8>)> {
    let bytes = capture(adb, id, "exec:screencap").await?;
    tokio::task::spawn_blocking(move || jpeg(&bytes, max_size)).await?
}

async fn capture(adb: &AdbClient, id: &str, command: &str) -> Result<Vec<u8>> {
    let mut stream = adb.service(Some(id), command).await?.take(LIMIT as u64 + 1);
    let mut bytes = Vec::new();
    timeout(Duration::from_secs(6), stream.read_to_end(&mut bytes)).await??;
    ensure!(bytes.len() <= LIMIT, "截图过大");
    Ok(bytes)
}

fn tagged(tag: u8, payload: &[u8]) -> Vec<u8> {
    let mut packet = Vec::with_capacity(1 + payload.len());
    packet.push(tag);
    packet.extend_from_slice(payload);
    packet
}

fn jpeg(raw: &[u8], max_size: u32) -> Result<(u32, u32, u32, u32, Vec<u8>)> {
    ensure!(raw.len() >= 12, "无效原始帧头");
    let word = |i: usize| u32::from_le_bytes(raw[i..i + 4].try_into().unwrap()) as usize;
    let (w, h, format) = (word(0), word(4), word(8));
    ensure!(
        (1..=16384).contains(&w) && (1..=16384).contains(&h),
        "无效截图尺寸"
    );
    let bpp = match format {
        1 | 2 | 5 => 4,
        3 => 3,
        4 => 2,
        _ => bail!("不支持的像素格式"),
    };
    let size = w * h * bpp;
    let header = raw.len().checked_sub(size).context("截断的截图")?;
    ensure!(header == 12 || header == 16, "原始截图长度异常");
    let (width, height) = scaled((w as u32, h as u32), max_size);
    let (width, height) = (width as usize, height as usize);
    let pixels = &raw[header..];
    let mut rgb = Vec::with_capacity(width * height * 3);
    let columns: Vec<_> = (0..width).map(|x| x * w / width * bpp).collect();
    for y in 0..height {
        let row = (y * h / height) * w * bpp;
        for &column in &columns {
            let i = row + column;
            match format {
                4 => {
                    let n = u16::from_le_bytes([pixels[i], pixels[i + 1]]);
                    rgb.extend([
                        (n >> 11) as u8 * 8,
                        ((n >> 5) & 63) as u8 * 4,
                        (n & 31) as u8 * 8,
                    ]);
                }
                5 => rgb.extend([pixels[i + 2], pixels[i + 1], pixels[i]]),
                _ => rgb.extend_from_slice(&pixels[i..i + 3]),
            }
        }
    }
    let mut output = vec![3];
    jpeg_encoder::Encoder::new(&mut output, 72).encode(
        &rgb,
        width as u16,
        height as u16,
        jpeg_encoder::ColorType::Rgb,
    )?;
    Ok((width as u32, height as u32, w as u32, h as u32, output))
}

// Android AVC encoders emit Annex B. A leading 1 bit encodes first_mb_in_slice = 0.
#[derive(Default)]
struct AccessUnits {
    pending: Vec<u8>,
    scan: usize,
    picture: Vec<u8>,
    has_slice: bool,
    idr: bool,
    sps: Vec<u8>,
    pps: Vec<u8>,
    synced: bool,
}
impl AccessUnits {
    fn flush(&mut self, out: &mut Vec<Vec<u8>>) {
        if self.has_slice {
            if self.idr {
                self.synced = !self.sps.is_empty() && !self.pps.is_empty();
            }
            if self.synced {
                let mut packet = vec![if self.idr { 1 } else { 2 }];
                if self.idr {
                    packet.extend(&self.sps);
                    packet.extend(&self.pps);
                }
                packet.append(&mut self.picture);
                out.push(packet);
            }
            self.picture.clear();
            self.has_slice = false;
            self.idr = false;
        }
    }
    fn starts_picture(data: &[u8]) -> bool {
        match data.first().map(|b| b & 31) {
            Some(6..=9) => true,
            Some(1 | 5) => data.get(1).is_some_and(|b| b & 128 != 0),
            _ => false,
        }
    }
    fn nal(&mut self, data: &[u8], out: &mut Vec<Vec<u8>>) -> Result<()> {
        let Some(&header) = data.first() else {
            return Ok(());
        };
        ensure!(header & 128 == 0, "无效 AVC 单元");
        let kind = header & 31;
        if Self::starts_picture(data) {
            self.flush(out);
        }
        let dest = match kind {
            7 => {
                self.sps.clear();
                &mut self.sps
            }
            8 => {
                self.pps.clear();
                &mut self.pps
            }
            1 | 5 => {
                self.has_slice = true;
                self.idr |= kind == 5;
                &mut self.picture
            }
            6 => &mut self.picture,
            _ => return Ok(()),
        };
        ensure!(dest.len() + data.len() + 4 <= 8 << 20, "AVC 图像过大");
        dest.extend([0, 0, 0, 1]);
        dest.extend_from_slice(data);
        Ok(())
    }
    fn feed(&mut self, chunk: &[u8], end: bool) -> Result<Vec<Vec<u8>>> {
        self.pending.extend_from_slice(chunk);
        let mut out = vec![];
        let mut start = 0;
        while self.scan + 2 < self.pending.len() {
            if self.pending[self.scan..].starts_with(&[0, 0, 1]) {
                let mut stop = self.scan;
                while stop > start && self.pending[stop - 1] == 0 {
                    stop -= 1;
                }
                if stop > start {
                    let nal = self.pending[start..stop].to_vec();
                    self.nal(&nal, &mut out)?;
                }
                self.scan += 3;
                start = self.scan;
            } else {
                self.scan += 1;
            }
        }
        if start > 0 {
            self.pending.drain(..start);
            self.scan -= start;
        }
        ensure!(self.pending.len() <= 8 << 20, "AVC 单元过大");
        // A new picture header ends the previous one. Do not wait for the entire next
        // NAL (potentially a full frame interval) before sending the completed picture.
        if self.has_slice && Self::starts_picture(&self.pending) {
            self.flush(&mut out);
        }
        if end {
            let last = std::mem::take(&mut self.pending);
            self.scan = 0;
            self.nal(&last, &mut out)?;
            self.flush(&mut out);
        }
        Ok(out)
    }
    fn has_pending_frame(&self) -> bool {
        self.has_slice
            || self
                .pending
                .first()
                .is_some_and(|b| matches!(b & 31, 1 | 5))
    }
    /// Flush the final frame when Android's screenrecord goes idle (no display changes),
    /// while preserving SPS/PPS/sync state for the next frame.
    fn flush_idle(&mut self) -> Result<Vec<Vec<u8>>> {
        let mut out = vec![];
        let mut last = std::mem::take(&mut self.pending);
        self.scan = 0;
        while last.last() == Some(&0) {
            last.pop();
        }
        if !last.is_empty() {
            self.nal(&last, &mut out)?;
        }
        self.flush(&mut out);
        Ok(out)
    }
}
// Read coded dimensions and frame cropping from an Annex B SPS (ITU-T H.264 7.3.2.1.1).
fn sps_dimensions(sps: &[u8]) -> Option<(u32, u32)> {
    let nal = sps.strip_prefix(&[0, 0, 0, 1])?;
    if nal.first()? & 31 != 7 {
        return None;
    }
    let mut rbsp = Vec::new();
    let mut zeros = 0;
    for &byte in nal.get(1..)?.iter().take(2048) {
        if zeros == 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        rbsp.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
    struct Bits<'a>(&'a [u8], usize);
    impl Bits<'_> {
        fn bit(&mut self) -> Option<u32> {
            let b = (*self.0.get(self.1 / 8)? >> (7 - self.1 % 8)) & 1;
            self.1 += 1;
            Some(u32::from(b))
        }
        fn ue(&mut self) -> Option<u32> {
            let mut n = 0;
            while self.bit()? == 0 {
                n += 1;
                if n > 30 {
                    return None;
                }
            }
            let mut v = 1;
            for _ in 0..n {
                v = 2 * v + self.bit()?;
            }
            Some(v - 1)
        }
    }
    let profile = *rbsp.first()?;
    let mut b = Bits(&rbsp, 24);
    b.ue()?;
    let mut chroma = 1;
    if matches!(
        profile,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        chroma = b.ue()?;
        if chroma > 3 {
            return None;
        }
        if chroma == 3 && b.bit()? == 1 {
            chroma = 0;
        }
        b.ue()?;
        b.ue()?;
        b.bit()?;
        // Uncommon custom scaling matrices can use the display dimensions from wm.
        if b.bit()? != 0 {
            return None;
        }
    }
    b.ue()?;
    match b.ue()? {
        0 => {
            b.ue()?;
        }
        1 => {
            b.bit()?;
            b.ue()?;
            b.ue()?;
            let n = b.ue()?;
            if n > 255 {
                return None;
            }
            for _ in 0..n {
                b.ue()?;
            }
        }
        2 => {}
        _ => return None,
    }
    b.ue()?;
    b.bit()?;
    let width = (b.ue()? + 1).checked_mul(16)?;
    let rows = b.ue()? + 1;
    let only_frame = b.bit()?;
    if only_frame == 0 {
        b.bit()?;
    }
    let frames = 2 - only_frame;
    let height = rows.checked_mul(16 * frames)?;
    b.bit()?;
    let (mut w, mut h) = (width, height);
    if b.bit()? == 1 {
        let crop_w = b.ue()?.checked_add(b.ue()?)?;
        let crop_h = b.ue()?.checked_add(b.ue()?)?;
        w = w.checked_sub(crop_w.checked_mul(if matches!(chroma, 1 | 2) { 2 } else { 1 })?)?;
        h = h.checked_sub(crop_h.checked_mul(frames * if chroma == 1 { 2 } else { 1 })?)?;
    }
    ((1..=16384).contains(&w) && (1..=16384).contains(&h)).then_some((w, h))
}

async fn recording(
    adb: &AdbClient,
    id: &str,
    tx: &mpsc::Sender<Packet>,
    device: Option<(u32, u32)>,
    size: Option<(u32, u32)>,
    settings: StreamSettings,
    delivered: &mut bool,
) -> Result<()> {
    let flag = size
        .map(|(w, h)| format!(" --size {w}x{h}"))
        .unwrap_or_default();
    let bps = u32::from(settings.bitrate_mbps) * 1_000_000;
    let command =
        format!("exec:screenrecord{flag} --bit-rate {bps} --time-limit 175 --output-format=h264 -");
    let mut stream = adb.service(Some(id), &command).await?;
    let started = Instant::now();
    let mut parser = AccessUnits::default();
    let mut buffer = [0; 65536];
    let mut announced = false;
    let mut previewed = false;
    loop {
        // A static display can produce exactly one IDR with no following Annex B delimiter.
        // Show a still while awaiting the next NAL; a socket timeout is not an end-of-frame.
        let waiting_for_delimiter = !announced
            && !previewed
            && !parser.sps.is_empty()
            && !parser.pps.is_empty()
            && parser.pending.first().is_some_and(|b| b & 31 == 5);
        // Once live H.264 streaming has begun, flush the final pending slice after 65ms of idle
        // so the last rendered frame after a tap/scroll is never trapped until the next touch.
        let idle_flush_ready = announced && parser.has_pending_frame();
        let seconds = if announced || previewed { 176 } else { 6 };
        let deadline = started + Duration::from_secs(seconds);
        let n = tokio::select! {
            result = tokio::time::timeout_at(deadline,stream.read(&mut buffer)) =>
                result.context("等待编码器输出超时")??,
            _ = tokio::time::sleep(Duration::from_millis(65)), if idle_flush_ready => {
                for frame in parser.flush_idle()? {
                    tx.send(Packet::Frame(frame))
                        .await
                        .map_err(|_| anyhow!("连接结束"))?;
                }
                continue;
            }
            _ = tokio::time::sleep(Duration::from_millis(300)), if waiting_for_delimiter => {
                let (width,height,device_width,device_height,frame) = screenshot(adb,id,settings.max_size).await?;
                tx.send(Packet::Meta {mode:"mjpeg",width,height,device_width,device_height}).await.map_err(|_|anyhow!("连接结束"))?;
                tx.send(Packet::Frame(frame)).await.map_err(|_|anyhow!("连接结束"))?;
                previewed = true;
                continue;
            }
        };
        for frame in parser.feed(&buffer[..n], n == 0)? {
            if !announced {
                let (width, height) = sps_dimensions(&parser.sps)
                    .or(size)
                    .or(device)
                    .context("无法解析编码尺寸，切换截图模式")?;
                let (device_width, device_height) = device.unwrap_or((width, height));
                tx.send(Packet::Meta {
                    mode: "h264",
                    width,
                    height,
                    device_width,
                    device_height,
                })
                .await
                .map_err(|_| anyhow!("连接结束"))?;
                announced = true;
                *delivered = true;
            }
            tx.send(Packet::Frame(frame))
                .await
                .map_err(|_| anyhow!("连接结束"))?;
        }
        if n == 0 {
            ensure!(
                announced && started.elapsed() >= Duration::from_secs(173),
                "录屏提前结束"
            );
            return Ok(());
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_stills_back_off_until_content_or_geometry_changes() {
        let mut cache = StillCache::default();
        assert!(cache.changed(&[3, 42], true));
        let active = cache.interval("mjpeg");
        for _ in 0..5 {
            assert!(!cache.changed(&[3, 42], false));
        }
        assert!(cache.interval("mjpeg") > active);
        assert!(cache.changed(&[3, 42], true));
        assert_eq!(cache.interval("mjpeg"), active);
        assert!(cache.changed(&[3, 43], false));
        assert!(cache.changed(&vec![4; (2 << 20) + 1], false));
        assert!(cache.previous.is_empty());
    }
    #[test]
    fn split_start_codes_and_multislice_access_units() {
        let mut parser = AccessUnits::default();
        let bytes = [
            0, 0, 0, 1, 0x67, 42, 0, 0, 1, 0x68, 9, 0, 0, 1, 0x65, 128, 0, 0, 1, 0x65, 64, 0, 0, 0,
            1, 0x41, 128,
        ];
        let mut frames = vec![];
        for b in bytes {
            frames.extend(parser.feed(&[b], false).unwrap());
        }
        frames.extend(parser.feed(&[], true).unwrap());
        assert_eq!(
            frames,
            vec![
                vec![
                    1, 0, 0, 0, 1, 0x67, 42, 0, 0, 0, 1, 0x68, 9, 0, 0, 0, 1, 0x65, 128, 0, 0, 0,
                    1, 0x65, 64
                ],
                vec![2, 0, 0, 0, 1, 0x41, 128]
            ]
        );
    }
    #[test]
    fn idle_flush_emits_final_frame_and_preserves_sync() {
        let mut parser = AccessUnits::default();
        let initial = [
            0, 0, 0, 1, 0x67, 42, 0, 0, 1, 0x68, 9, 0, 0, 1, 0x65, 128, 0, 0, 1, 0x41, 128,
        ];
        // As soon as the first slice of the next picture is known, emit the previous IDR.
        assert!(parser.feed(&initial[..initial.len() - 1], false).unwrap().is_empty());
        let first = parser.feed(&[128], false).unwrap();
        assert_eq!(first, vec![vec![1, 0, 0, 0, 1, 0x67, 42, 0, 0, 0, 1, 0x68, 9, 0, 0, 0, 1, 0x65, 128]]);
        assert!(parser.has_pending_frame());
        let flushed = parser.flush_idle().unwrap();
        assert_eq!(flushed, vec![vec![2, 0, 0, 0, 1, 0x41, 128]]);
        assert!(!parser.has_pending_frame());
        // Next delta frame arrives seamlessly with SPS/PPS sync intact
        let next = parser.feed(&[0, 0, 1, 0x41, 129], false).unwrap();
        assert!(next.is_empty());
        assert_eq!(
            parser.flush_idle().unwrap(),
            vec![vec![2, 0, 0, 0, 1, 0x41, 129]]
        );
    }
    #[test]
    fn capture_geometry_uses_override_and_retains_device_pixels() {
        assert_eq!(
            wm_size("Physical size: 1440x3200\nOverride size: 1080x2400"),
            Some((1080, 2400))
        );
        assert_eq!(video_size((1080, 2400), 720), Some((320, 720)));
        assert_eq!(video_size((2400, 1080), 720), Some((720, 320)));
        assert_eq!(video_size((1080, 2400), 0), None);
        let mut raw = vec![0; 12 + 48 * 96 * 4];
        raw[0] = 48;
        raw[4] = 96;
        raw[8] = 1;
        let (w, h, dw, dh, _) = jpeg(&raw, 48).unwrap();
        assert_eq!((w, h, dw, dh), (24, 48, 48, 96));
    }
    #[test]
    fn image_packets_validate_lengths() {
        for header in [12, 16] {
            let mut raw = vec![0; header + 4];
            raw[0] = 1;
            raw[4] = 1;
            raw[8] = 1;
            let (w, h, dw, dh, data) = jpeg(&raw, 720).unwrap();
            assert_eq!((dw, dh), (1, 1));
            assert_eq!((w, h), (1, 1));
            assert!(data.starts_with(&[3, 255, 216]));
            assert!(jpeg(&raw[..raw.len() - 1], 720).is_err());
        }
        assert_eq!(tagged(4, b"PNG"), b"\x04PNG");
    }
}
