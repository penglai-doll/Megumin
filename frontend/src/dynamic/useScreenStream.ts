import { useEffect, useRef, useState } from 'react';
import { usePrefs, type ScreenStreamMode } from '../settings';
import { LatestStill, type Size } from './screenInteraction';

/** Extract avc1.PPCCLL codec string from H.264 Annex-B SPS NAL unit if present. */
function detectAvcCodec(data: Uint8Array): string {
  for (let i = 0; i < data.length - 6; i++) {
    let startLen = 0;
    if (
      data[i] === 0 &&
      data[i + 1] === 0 &&
      data[i + 2] === 0 &&
      data[i + 3] === 1
    ) {
      startLen = 4;
    } else if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      startLen = 3;
    }
    if (startLen > 0) {
      const nalIdx = i + startLen;
      if ((data[nalIdx] & 0x1f) === 7 && nalIdx + 3 < data.length) {
        const hex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
        return `avc1.${hex(data[nalIdx + 1])}${hex(data[nalIdx + 2])}${hex(data[nalIdx + 3])}`;
      }
    }
  }
  return 'avc1.42E01F';
}

export const MODE_LABELS: Record<ScreenStreamMode, string> = {
  h264: 'H.264',
  mjpeg: 'JPEG',
  png: 'PNG',
};

const emptyStats = { fps: 0, received: 0, skipped: 0, queue: 0, drawMs: 0 };
type Display = Size & { device: string; mode: ScreenStreamMode };
type Still = { blob: Blob; receivedAt: number; epoch: number };
type Paint = { source: VideoFrame | ImageBitmap; width: number; height: number; receivedAt: number };

export function useScreenStream(device: string, mode: ScreenStreamMode, refreshId: number, instanceId?: string) {
  const { client, settings } = usePrefs();
  const canvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const deviceDims = useRef<Size | null>(null);
  const [visible, setVisible] = useState(false);
  const [display, setDisplay] = useState<Display | null>(null);
  const [stats, setStats] = useState(emptyStats);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const base = client.isLive ? client.baseUrl.replace(/^http/, 'ws') : '';

  // Dockview keeps inactive panels mounted. Only the viewer socket is disposable.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let intersects = false;
    const update = () => setVisible(
      intersects && !document.hidden && !stage.closest('[inert],[hidden]') &&
        getComputedStyle(stage).visibility === 'visible'
    );
    const intersection = new IntersectionObserver(([entry]) => {
      intersects = entry.isIntersecting;
      update();
    });
    intersection.observe(stage.parentElement ?? stage);
    const observer = new MutationObserver(update);
    for (let node = stage.parentElement; node; node = node.parentElement) {
      observer.observe(node, { attributeFilter: ['inert', 'hidden', 'style', 'class'] });
    }
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      intersection.disconnect();
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    setStats(emptyStats);
    setDisplay(null);
    setError('');
    setNote('');
    setRetrying(false);
    deviceDims.current = null;
    if (!device || !visible || !base) return;
    let live = true;
    let retryDelay = 800;
    let retryTimer: number | undefined;
    let disconnect = () => {};
    let requested = mode;
    if (mode === 'h264' && (!('VideoDecoder' in window) || !('EncodedVideoChunk' in window))) {
      requested = 'mjpeg';
      setNote('当前运行环境不支持视频解码，已改用 JPEG。');
    }

    function connect() {
      if (!live) return;
      const params = new URLSearchParams({ mode: requested });
      if (instanceId) params.set('instanceId', instanceId);
      const socket = new WebSocket(base + '/ws/screen/' + encodeURIComponent(device) + '?' + params);
      socket.binaryType = 'arraybuffer';
      let connected = true;
      let epoch = 0;
      let actual = requested;
      let geometry: Size | null = null;
      let painted: Display | null = null;
      let decoder: VideoDecoder | null = null;
      let keyTimer: number | undefined;
      let queued: Paint | null = null;
      let raf = 0;
      let sample = performance.now();
      let counts = { ...emptyStats };
      let packetIndex = 0;
      const firstFrame = window.setTimeout(() => {
        if (!painted) retry('未收到可用画面', requested === 'h264' ? 'mjpeg' : undefined);
      }, 16000);
      const tick = window.setInterval(() => {
        const now = performance.now();
        const seconds = (now - sample) / 1000;
        setStats({ ...counts, fps: Math.round(counts.fps / seconds),
          received: Math.round(counts.received / seconds), queue: decoder?.decodeQueueSize ?? 0 });
        sample = now;
        counts = { ...emptyStats };
      }, 1000);

      function releaseFrames() {
        epoch++;
        if (keyTimer !== undefined) window.clearTimeout(keyTimer);
        keyTimer = undefined;
        if (decoder && decoder.state !== 'closed') decoder.close();
        decoder = null;
        cancelAnimationFrame(raf);
        raf = 0;
        queued?.source.close();
        queued = null;
      }

      function paint(next: Paint) {
        if (queued) {
          counts.skipped++;
          queued.source.close();
        }
        queued = next;
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const frame = queued;
          queued = null;
          if (!frame) return;
          const { source, width, height } = frame;
          try {
            const c = canvas.current;
            if (!connected || !c || !width || !height) return;
            if (c.width !== width || c.height !== height) {
              c.width = width;
              c.height = height;
            }
            const ctx = c.getContext('2d', { alpha: false });
            if (!ctx) throw Error('无法绘制投屏画面');
            ctx.drawImage(source, 0, 0, width, height);
            counts.fps++;
            counts.drawMs = Math.round(performance.now() - frame.receivedAt);
            deviceDims.current = geometry ?? { w: width, h: height };
            if (!painted || painted.w !== width || painted.h !== height || painted.mode !== actual) {
              window.clearTimeout(firstFrame);
              painted = { w: width, h: height, mode: actual, device };
              setDisplay(painted);
              setError('');
              setRetrying(false);
              retryDelay = 800;
            }
          } catch (err) {
            retry(String(err));
          } finally {
            source.close();
          }
        });
      }

      function retry(reason: string, fallback?: ScreenStreamMode) {
        if (!connected || !live) return;
        disconnect();
        setDisplay(null);
        setStats(emptyStats);
        setRetrying(true);
        if (fallback) {
          requested = fallback;
          setNote(reason + '，已切换为 ' + MODE_LABELS[fallback] + '。');
        } else {
          setError(reason);
        }
        retryTimer = window.setTimeout(connect, fallback ? 100 : retryDelay);
        retryDelay = Math.min(6000, retryDelay * 1.5);
      }

      const stills = new LatestStill<Still>(async (packet) => {
        try {
          const source = await createImageBitmap(packet.blob);
          if (!connected || packet.epoch !== epoch) {
            source.close();
            return;
          }
          paint({ source, width: source.width, height: source.height, receivedAt: packet.receivedAt });
        } catch {
          if (connected && packet.epoch === epoch) retry('图片解码失败', actual === 'mjpeg' ? 'png' : undefined);
        }
      });

      function decodeVideo(bytes: Uint8Array, key: boolean) {
        const fallback = () => retry('H.264 解码失败', 'mjpeg');
        try {
          if (decoder && decoder.decodeQueueSize >= 6) {
            // Delta pictures depend on earlier slices. Resume only at a complete keyframe.
            counts.skipped += decoder.decodeQueueSize;
            releaseFrames();
            keyTimer = window.setTimeout(() => retry('解码积压，等待关键帧超时', 'mjpeg'), 900);
          }
          if (!decoder) {
            if (!key) { counts.skipped++; return; }
            if (keyTimer !== undefined) window.clearTimeout(keyTimer);
            keyTimer = undefined;
            const generation = epoch;
            decoder = new VideoDecoder({
              output: (source) => {
                if (!connected || generation !== epoch) {
                  source.close();
                  return;
                }
                paint({ source, width: source.displayWidth, height: source.displayHeight,
                  receivedAt: source.timestamp / 1000 });
              },
              error: () => { if (generation === epoch) fallback(); },
            });
            decoder.configure({ codec: detectAvcCodec(bytes), optimizeForLatency: true });
          }
          const timestamp = Math.max(packetIndex + 1, Math.round(performance.now() * 1000));
          packetIndex = timestamp;
          decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data: bytes }));
        } catch { fallback(); }
      }

      socket.onmessage = (event) => {
        if (!connected) return;
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'error') {
              retry(msg.error || msg.message || '投屏不可用');
            } else if (msg.type === 'meta') {
              releaseFrames();
              if (msg.mode === 'h264' || msg.mode === 'png' || msg.mode === 'mjpeg') actual = msg.mode;
              const w = msg.deviceWidth ?? msg.width;
              const h = msg.deviceHeight ?? msg.height;
              geometry = w > 0 && h > 0 ? { w, h } : null;
            }
          } catch { retry('无法读取画面信息'); }
          return;
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (bytes.length < 2) return;
        counts.received++;
        const tag = bytes[0];
        if (tag === 1 || tag === 2) {
          decodeVideo(bytes.subarray(1), tag === 1);
          return;
        }
        const jpg = tag === 3 || (tag === 0xff && bytes[1] === 0xd8);
        const blob = new Blob([tag === 3 || tag === 4 ? bytes.subarray(1) : bytes],
          { type: jpg ? 'image/jpeg' : 'image/png' });
        if (stills.enqueue({ blob, receivedAt: performance.now(), epoch })) counts.skipped++;
      };
      socket.onclose = () => retry('投屏连接中断，正在重试。');
      disconnect = () => {
        connected = false;
        window.clearInterval(tick);
        window.clearTimeout(firstFrame);
        stills.close();
        releaseFrames();
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        if (socket.readyState === 0) {
          socket.onopen = () => socket.close();
        } else socket.close();
      };
    }
    const startTimer = window.setTimeout(connect, 80);
    return () => {
      window.clearTimeout(startTimer);
      live = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      disconnect();
    };
  }, [base, device, instanceId, visible, mode, refreshId, settings.runtime.screenMaxSize, settings.runtime.screenBitrateMbps]);

  const frame = display?.device === device && visible && Boolean(base) ? display : null;
  return { canvas, stageRef, deviceDims, frame, stats, note, error, retrying, base };
}
