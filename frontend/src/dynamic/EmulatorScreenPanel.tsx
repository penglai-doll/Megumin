import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  ArrowLeft,
  Bell,
  Camera,
  Eraser,
  Home,
  Keyboard,
  Layers,
  MonitorPlay,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Send,
  Smartphone,
  Square,
  Upload,
  Volume1,
  Volume2,
} from 'lucide-react';
import { usePrefs, type ScreenStreamMode } from '../settings';
import { useObservation, download } from './controls';
import { useContextMenu } from '../components/ContextMenu';
import type { DynamicDevice } from '../types/protocol';

interface Props {
  device: string;
  devices: DynamicDevice[];
  workspace: string;
  pkg?: string;
  choose: (v: string) => void;
  refresh: () => void;
  onQuickStart?: (withProxy: boolean) => void;
}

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

const MODE_LABELS: Record<ScreenStreamMode, string> = {
  h264: 'H.264',
  mjpeg: 'JPEG',
  png: 'PNG',
};

export function EmulatorScreenPanel({
  device,
  devices,
  workspace,
  pkg,
  choose,
  refresh,
  onQuickStart,
}: Props) {
  const { client, settings } = usePrefs();
  const invoke = useObservation();
  const ctxMenu = useContextMenu();
  const preferredMode: ScreenStreamMode =
    settings.runtime.screenMode === 'mjpeg' || settings.runtime.screenMode === 'png'
      ? settings.runtime.screenMode
      : 'h264';

  const [streamMode, setStreamMode] = useState<ScreenStreamMode>(preferredMode);
  const [activeMode, setActiveMode] = useState<string>(preferredMode);
  const [profiles, available] = useState<string[]>([]);
  const [profile, pick] = useState('');
  const [status, message] = useState('');
  const [busy, wait] = useState(false);
  const [refreshId, reconnect] = useState(0);
  const [frame, setFrame] = useState(false);
  const [fps, setFps] = useState(0);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const deviceDimsRef = useRef<{ w: number; h: number } | null>(null);
  const [kbFocused, setKbFocused] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);

  const canvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const finger = useRef<{ x: number; y: number; t: number } | null>(null);
  const keyBuf = useRef('');
  const keyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setStreamMode(preferredMode);
  }, [preferredMode]);

  const [bundledSandbox, setBundledSandbox] = useState(false);

  useEffect(() => {
    let mounted = true;
    void invoke<{ profiles: string[]; bundled?: boolean }>('emulator.detect')
      .then((v) => {
        if (mounted) {
          const list = v.profiles || [];
          setBundledSandbox(Boolean(v.bundled));
          // Put Megumin-Lab first when available so zero-config picks the dedicated sandbox
          const sorted = list.includes('Megumin-Lab')
            ? ['Megumin-Lab', ...list.filter((n) => n !== 'Megumin-Lab')]
            : list;
          available(sorted);
          pick((old) =>
            sorted.includes(old) ? old : sorted[0] || ''
          );
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [invoke, refreshId]);

  const hasDevice = Boolean(device) && !device.startsWith('sim-');

  const screenMaxSize = settings.runtime.screenMaxSize ?? 720;
  const screenBitrateMbps = settings.runtime.screenBitrateMbps ?? 4;

  useEffect(() => {
    let live = true;
    setFrame(false);
    setFps(0);
    setDims(null);
    deviceDimsRef.current = null;
    setActiveMode(streamMode);
    if (!hasDevice || !client.isLive) return;

    const webCodecsOk =
      typeof window !== 'undefined' &&
      'VideoDecoder' in window &&
      'EncodedVideoChunk' in window;
    const requestedMode: ScreenStreamMode =
      streamMode === 'h264' && !webCodecsOk ? 'mjpeg' : streamMode;

    const ws = new WebSocket(
      client.baseUrl.replace(/^http/, 'ws') +
        '/ws/screen/' +
        encodeURIComponent(device) +
        '?mode=' +
        encodeURIComponent(requestedMode)
    );
    ws.binaryType = 'arraybuffer';

    let drawing = false;
    let frameCount = 0;
    let decoder: VideoDecoder | null = null;
    let decoderConfigured = false;
    let gotKeyframe = false;
    let chunkIndex = 0;

    const fpsTimer = window.setInterval(() => {
      if (live) {
        setFps(frameCount);
        frameCount = 0;
      }
    }, 1000);

    const drawSource = (src: CanvasImageSource, w: number, h: number) => {
      const c = canvas.current;
      if (!live || !c || !w || !h) return;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
        setDims({ w, h });
      }
      c.getContext('2d')?.drawImage(src, 0, 0);
      frameCount++;
      setFrame(true);
    };

    const ensureDecoder = (spsChunk: Uint8Array): boolean => {
      if (!webCodecsOk) return false;
      if (decoder && decoder.state === 'configured') return true;
      try {
        decoder?.close();
        decoder = new VideoDecoder({
          output: (vf) => {
            try {
              drawSource(vf, vf.displayWidth || vf.codedWidth, vf.displayHeight || vf.codedHeight);
            } finally {
              vf.close();
            }
          },
          error: () => {
            if (live && streamMode === 'h264') {
              message('H.264 硬件解码回退为 JPEG 高速流');
              setStreamMode('mjpeg');
            }
          },
        });
        decoder.configure({
          codec: detectAvcCodec(spsChunk),
          optimizeForLatency: true,
        });
        decoderConfigured = true;
        return true;
      } catch {
        if (live && streamMode === 'h264') {
          message('当前 WebView 不支持该 H.264 Profile，已自动切换 JPEG 流');
          setStreamMode('mjpeg');
        }
        return false;
      }
    };

    ws.onmessage = async (e) => {
      if (!live) return;
      if (typeof e.data === 'string') {
        try {
          const parsed = JSON.parse(e.data) as {
            type?: string;
            mode?: string;
            width?: number;
            height?: number;
            deviceWidth?: number;
            deviceHeight?: number;
            message?: string;
            error?: string;
          };
          if (parsed.type === 'meta') {
            if (parsed.mode) setActiveMode(parsed.mode);
            if (parsed.deviceWidth && parsed.deviceHeight) {
              deviceDimsRef.current = {
                w: parsed.deviceWidth,
                h: parsed.deviceHeight,
              };
            } else if (parsed.width && parsed.height) {
              deviceDimsRef.current = {
                w: parsed.width,
                h: parsed.height,
              };
            }
            if (parsed.width && parsed.height) {
              setDims({ w: parsed.width, h: parsed.height });
            }
            message('');
            return;
          }
          if (parsed.type === 'error' && (parsed.error || parsed.message)) {
            message(parsed.error || parsed.message || '');
            return;
          }
        } catch {
          message(e.data);
        }
        return;
      }

      const buf = new Uint8Array(e.data as ArrayBuffer);
      if (buf.length < 2) return;
      const tag = buf[0];

      // 0x01 = H.264 keyframe/SPS+PPS+IDR, 0x02 = H.264 delta
      if (tag === 0x01 || tag === 0x02) {
        const nal = buf.subarray(1);
        if (tag === 0x01) {
          if (!ensureDecoder(nal)) return;
          gotKeyframe = true;
        }
        if (!decoderConfigured || !gotKeyframe || !decoder || decoder.state !== 'configured') {
          return;
        }
        if (decoder.decodeQueueSize > 8 && tag === 0x02) {
          return; // drop lagging delta frames to stay low-latency
        }
        try {
          decoder.decode(
            new EncodedVideoChunk({
              type: tag === 0x01 ? 'key' : 'delta',
              timestamp: chunkIndex++ * 33_333,
              data: nal,
            })
          );
        } catch {
          if (live && streamMode === 'h264') {
            setStreamMode('mjpeg');
          }
        }
        return;
      }

      // Image frame: 0x03 JPEG, 0x04 PNG, or raw JPEG/PNG backwards compat
      if (drawing) return;
      drawing = true;
      try {
        let blob: Blob;
        if (tag === 0x03) {
          blob = new Blob([buf.subarray(1)], { type: 'image/jpeg' });
        } else if (tag === 0x04) {
          blob = new Blob([buf.subarray(1)], { type: 'image/png' });
        } else if (buf[0] === 0xff && buf[1] === 0xd8) {
          blob = new Blob([buf], { type: 'image/jpeg' });
        } else {
          blob = new Blob([buf], { type: 'image/png' });
        }
        const bmp = await createImageBitmap(blob);
        try {
          drawSource(bmp, bmp.width, bmp.height);
        } finally {
          bmp.close();
        }
      } catch (err) {
        if (live) message(String(err));
      } finally {
        drawing = false;
      }
    };

    ws.onerror = () => {
      if (live) message('投屏流连接中断，点击刷新可重连');
    };
    ws.onclose = () => {
      if (live) {
        setFrame(false);
        setFps(0);
      }
    };

    return () => {
      live = false;
      window.clearInterval(fpsTimer);
      try {
        decoder?.close();
      } catch {
        // ignore close error
      }
      ws.close();
    };
  }, [client, device, hasDevice, streamMode, refreshId, screenMaxSize, screenBitrateMbps]);

  useEffect(() => {
    return () => {
      if (keyTimer.current !== undefined) window.clearTimeout(keyTimer.current);
    };
  }, []);

  async function send(path: string, args: Record<string, unknown>) {
    return client.requestJson<Record<string, unknown>>(path, {
      method: 'POST',
      body: JSON.stringify({ ...args, deviceId: device }),
    });
  }

  function flushKeyBuffer() {
    if (keyTimer.current !== undefined) {
      window.clearTimeout(keyTimer.current);
      keyTimer.current = undefined;
    }
    const text = keyBuf.current;
    keyBuf.current = '';
    if (!text || !hasDevice) return;
    void send('/api/dynamic/input', { action: 'text', text }).catch((err) =>
      message(err instanceof Error ? err.message : String(err))
    );
  }

  function handleCanvasKeyDown(e: ReactKeyboardEvent<HTMLCanvasElement>) {
    if (!hasDevice) return;
    // Allow Ctrl+V / Cmd+V paste directly into emulator input field
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      e.stopPropagation();
      flushKeyBuffer();
      void navigator.clipboard
        ?.readText()
        .then((clip) => {
          const clean = clip.replace(/[\r\n]+/g, ' ').slice(0, 2048);
          if (clean) {
            return send('/api/dynamic/input', { action: 'text', text: clean });
          }
        })
        .catch((err) => message(err instanceof Error ? err.message : String(err)));
      return;
    }
    // Don't swallow global app shortcuts like Ctrl+K, Ctrl+Shift+F, Ctrl+,
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const specialMap: Record<string, string> = {
      Enter: 'enter',
      Backspace: 'del',
      Delete: 'forward_del',
      Tab: 'tab',
      Escape: 'escape',
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Home: 'move_home',
      End: 'move_end',
      PageUp: 'page_up',
      PageDown: 'page_down',
    };
    const mapped = specialMap[e.key];
    if (mapped) {
      e.preventDefault();
      e.stopPropagation();
      flushKeyBuffer();
      sendKey(mapped);
      return;
    }

    if (e.key.length === 1) {
      e.preventDefault();
      e.stopPropagation();
      keyBuf.current += e.key;
      if (keyTimer.current !== undefined) window.clearTimeout(keyTimer.current);
      keyTimer.current = window.setTimeout(flushKeyBuffer, 85);
    }
  }

  async function run(f: () => Promise<void>) {
    wait(true);
    message('');
    try {
      await f();
    } catch (e) {
      message(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }

  function point(e: PointerEvent<HTMLCanvasElement>) {
    const c = e.currentTarget;
    if (!c.width || !c.height) return null;
    const r = c.getBoundingClientRect();
    const scale = Math.min(r.width / c.width, r.height / c.height);
    const cx = (e.clientX - r.left - (r.width - c.width * scale) / 2) / scale;
    const cy = (e.clientY - r.top - (r.height - c.height * scale) / 2) / scale;
    if (cx < 0 || cy < 0 || cx >= c.width || cy >= c.height) return null;
    // Map canvas stream coordinates back to physical Android display coordinates
    const phys = deviceDimsRef.current;
    const physW = phys && phys.w > 0 ? phys.w : c.width;
    const physH = phys && phys.h > 0 ? phys.h : c.height;
    return {
      x: Math.floor((cx / c.width) * physW),
      y: Math.floor((cy / c.height) * physH),
    };
  }

  function triggerRipple(clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const id = Date.now();
    setRipple({ x: clientX - rect.left, y: clientY - rect.top, id });
    window.setTimeout(
      () => setRipple((old) => (old?.id === id ? null : old)),
      450
    );
  }

  function up(e: PointerEvent<HTMLCanvasElement>) {
    const end = point(e);
    const start = finger.current;
    finger.current = null;
    if (!end || !start) return;
    const moved = Math.hypot(end.x - start.x, end.y - start.y) > 10;
    void send('/api/dynamic/input', {
      action: moved ? 'swipe' : 'tap',
      x: start.x,
      y: start.y,
      endX: end.x,
      endY: end.y,
      duration: Math.max(40, Date.now() - start.t),
    }).catch((err) => message(err instanceof Error ? err.message : String(err)));
  }

  async function launch(onDevice: boolean, startProxy = false) {
    message(
      onDevice
        ? '正在安装并启动当前 APK…'
        : startProxy
          ? `正在启动 ${profile || 'Megumin-Lab'} 专属沙箱并联动抓包…`
          : `正在启动 ${profile || 'Megumin-Lab'} 模拟器并等待系统就绪…`
    );
    const result = await client.requestJson<{
      deviceId: string;
      installed?: boolean;
      launched?: boolean;
      launchError?: string;
      proxyPort?: number;
      warning?: string;
    }>('/api/dynamic/quick-launch', {
      method: 'POST',
      body: JSON.stringify(
        onDevice
          ? { deviceId: device, workspaceId: workspace || undefined, startProxy }
          : {
              profile: profile || undefined,
              workspaceId: workspace || undefined,
              startProxy,
            }
      ),
    });
    refresh();
    choose(result.deviceId);
    reconnect((n) => n + 1);
    const proxyHint = result.proxyPort ? `（代理端口 :${result.proxyPort} 已联动）` : '';
    message(
      result.launchError ||
        result.warning ||
        (result.installed
          ? `APK 已安装并启动${proxyHint}`
          : `模拟器已启动就绪${proxyHint}`)
    );
  }

  async function appAction(
    action: 'launch' | 'restart' | 'force_stop' | 'clear_data',
    doneMsg: string
  ) {
    await send('/api/dynamic/app-action', {
      action,
      workspaceId: workspace || undefined,
      packageName: pkg || undefined,
    });
    message(doneMsg);
  }

  async function sendText() {
    const text = textInput.trim();
    if (!text) return;
    await run(async () => {
      await send('/api/dynamic/input', { action: 'text', text });
      setTextInput('');
      message('已发送文本到设备');
    });
  }

  const sendKey = (key: string) =>
    void send('/api/dynamic/input', { action: 'key', key }).catch((err) =>
      message(err instanceof Error ? err.message : String(err))
    );

  return (
    <section className="d-screen">
      {/* Top Device & Stream Mode Bar */}
      <div className="d-bar">
        <Smartphone size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <select
          className="ui-select"
          aria-label="投屏设备"
          value={device}
          onChange={(e) => choose(e.target.value)}
          style={{ flex: 1, minWidth: 96 }}
        >
          {!devices.length && <option value="">未检测到设备</option>}
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} ({d.id})
            </option>
          ))}
        </select>

        <div className="seg-tabs compact" title="切换实时投屏串流引擎">
          {(['h264', 'mjpeg', 'png'] as ScreenStreamMode[]).map((m) => (
            <button
              type="button"
              key={m}
              aria-pressed={streamMode === m}
              onClick={() => {
                setStreamMode(m);
                reconnect((n) => n + 1);
              }}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ui-btn sm icon-only"
          title="刷新设备并重连画面"
          onClick={() => {
            refresh();
            reconnect((n) => n + 1);
          }}
        >
          <RotateCcw size={13} />
        </button>
      </div>

      {/* Live Screen Stage */}
      <div
        className={`screen-stage ${kbFocused ? 'kb-active' : ''}`}
        ref={stageRef}
        onContextMenu={(e) => {
          ctxMenu.open(
            e,
            [
              {
                id: 'scr-shot',
                label: '保存当前设备截图 (PNG)',
                icon: <Camera size={13} />,
                disabled: !frame,
                onSelect: () =>
                  canvas.current?.toBlob(
                    (b) => b && download('megumin-screen.png', b)
                  ),
              },
              {
                id: 'scr-reconnect',
                label: '重新连接投屏流',
                icon: <RotateCcw size={13} />,
                disabled: !hasDevice,
                onSelect: () => reconnect((n) => n + 1),
              },
              { type: 'separator', id: 'sep-scr-mode' },
              { type: 'header', id: 'hdr-scr-mode', label: '投屏画质流' },
              ...(
                [
                  ['h264', 'H.264 硬件流畅流 (推荐)'],
                  ['mjpeg', 'JPEG 兼容高速流'],
                  ['png', 'PNG 逐帧无损流'],
                ] as [ScreenStreamMode, string][]
              ).map(([m, label]) => ({
                id: 'scr-mode-' + m,
                label,
                checked: streamMode === m,
                onSelect: () => setStreamMode(m),
              })),
              { type: 'separator', id: 'sep-scr-keys' },
              { type: 'header', id: 'hdr-scr-keys', label: '设备导航与按键' },
              {
                id: 'scr-back',
                label: '返回上一页 (Back)',
                icon: <ArrowLeft size={13} />,
                disabled: !hasDevice,
                onSelect: () => sendKey('back'),
              },
              {
                id: 'scr-home',
                label: '回到主屏幕 (Home)',
                icon: <Home size={13} />,
                disabled: !hasDevice,
                onSelect: () => sendKey('home'),
              },
              {
                id: 'scr-recent',
                label: '多任务切换 (Recents)',
                icon: <Layers size={13} />,
                disabled: !hasDevice,
                onSelect: () => sendKey('recent'),
              },
              {
                id: 'scr-rotate',
                label: '旋转横竖屏',
                icon: <RotateCw size={13} />,
                disabled: !hasDevice,
                onSelect: () => sendKey('rotate'),
              },
              {
                id: 'scr-notif',
                label: '下拉通知栏',
                icon: <Bell size={13} />,
                disabled: !hasDevice,
                onSelect: () => sendKey('notifications'),
              },
              ...(hasDevice && (workspace || pkg)
                ? [
                    { type: 'separator' as const, id: 'sep-scr-app' },
                    {
                      id: 'scr-app-launch',
                      label: `启动应用${pkg ? ` (${pkg})` : ''}`,
                      icon: <Play size={13} />,
                      onSelect: () =>
                        void run(() => appAction('launch', '已直接启动应用')),
                    },
                    {
                      id: 'scr-app-restart',
                      label: '重启应用 (应用代理更改)',
                      icon: <RefreshCw size={13} />,
                      onSelect: () =>
                        void run(() => appAction('restart', '已重启当前应用')),
                    },
                    {
                      id: 'scr-app-stop',
                      label: '强制停止应用',
                      icon: <Square size={12} />,
                      danger: true,
                      onSelect: () =>
                        void run(() =>
                          appAction('force_stop', '当前应用已强停')
                        ),
                    },
                  ]
                : []),
            ],
            hasDevice ? `设备投屏 · ${device}` : '模拟器投屏'
          );
        }}
      >
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label="设备实时画面（点击后可直接键入文字、退格、回车与方向键）"
          hidden={!frame}
          onFocus={() => setKbFocused(true)}
          onBlur={() => {
            flushKeyBuffer();
            setKbFocused(false);
          }}
          onKeyDown={handleCanvasKeyDown}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.focus({ preventScroll: true });
            const p = point(e);
            if (p) {
              e.currentTarget.setPointerCapture(e.pointerId);
              finger.current = { ...p, t: Date.now() };
              triggerRipple(e.clientX, e.clientY);
            }
          }}
          onPointerUp={up}
          onPointerCancel={() => {
            finger.current = null;
          }}
        />
        {ripple && (
          <span
            key={ripple.id}
            className="touch-ripple"
            style={{ left: ripple.x, top: ripple.y }}
          />
        )}
        {frame && (
          <div className="screen-hud">
            <span style={{ color: '#34d399' }}>●</span>
            <span>{activeMode.toUpperCase()}</span>
            <span>·</span>
            <span>{fps} FPS</span>
            {dims && (
              <>
                <span>·</span>
                <span>
                  {dims.w}×{dims.h}
                </span>
              </>
            )}
            {kbFocused && (
              <>
                <span>·</span>
                <span style={{ color: '#f6d27a', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Keyboard size={11} /> 键盘输入中
                </span>
              </>
            )}
          </div>
        )}
        {!frame && (
          <div className="screen-empty">
            <MonitorPlay size={34} style={{ color: 'var(--accent)' }} />
            <strong>
              {hasDevice
                ? '正在建立低延迟投屏流…'
                : bundledSandbox
                  ? 'Megumin 专属沙箱已就绪'
                  : '选择或启动 Android 设备'}
            </strong>
            <span>
              {hasDevice
                ? `正在连接 ${device} (${MODE_LABELS[streamMode]})，支持鼠标点击与拖拽滑动`
                : bundledSandbox
                  ? '点击下方按钮即可后台自动启动 Megumin-Lab 专属沙箱、安装当前 APK 并联动开启抓包代理。'
                  : '支持本机模拟器与 USB 调试真机，连接后可实时触控并一键启停 APK'}
            </span>
            {!hasDevice && (profiles.length > 0 || bundledSandbox) && (
              <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="ui-btn sm success"
                  disabled={busy}
                  onClick={() =>
                    onQuickStart
                      ? onQuickStart(true)
                      : void run(() => launch(false, true))
                  }
                >
                  <Play size={12} />
                  {busy ? '正在准备沙箱…' : '一键启动沙箱 + 开启抓包'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hardware Navigation & Quick Keys */}
      <div className="device-nav-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {(
            [
              ['back', '返回', ArrowLeft],
              ['home', '主屏幕', Home],
              ['recent', '多任务', Layers],
            ] as const
          ).map(([k, title, Icon]) => (
            <button
              type="button"
              className="ui-btn sm icon-only"
              key={k}
              title={title}
              aria-label={title}
              disabled={!hasDevice}
              onClick={() => sendKey(k)}
            >
              <Icon size={14} />
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {(
            [
              ['volume_down', '音量减', Volume1],
              ['volume_up', '音量加', Volume2],
              ['rotate', '切换横竖屏', RotateCw],
              ['notifications', '下拉通知栏', Bell],
              ['power', '电源 / 亮屏', Power],
            ] as const
          ).map(([k, title, Icon]) => (
            <button
              type="button"
              className="ui-btn sm icon-only"
              key={k}
              title={title}
              aria-label={title}
              disabled={!hasDevice}
              onClick={() => sendKey(k)}
            >
              <Icon size={13} />
            </button>
          ))}
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="保存设备截图 PNG"
            aria-label="保存截图"
            disabled={!frame}
            onClick={() =>
              canvas.current?.toBlob(
                (b) => b && download('megumin-screen.png', b)
              )
            }
          >
            <Camera size={13} />
          </button>
        </div>
      </div>

      {/* Quick Text Injection Bar */}
      <form
        className="device-text-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void sendText();
        }}
      >
        <input
          className="ui-input"
          style={{ flex: 1, height: 26 }}
          placeholder="向设备输入框发送文字 (回车提交)…"
          value={textInput}
          disabled={!hasDevice || busy}
          onChange={(e) => setTextInput(e.target.value)}
        />
        <button
          type="submit"
          className="ui-btn sm"
          disabled={!hasDevice || busy || !textInput.trim()}
        >
          <Send size={12} /> 发送
        </button>
      </form>

      {/* Emulator & APK Lifecycle Action Dock */}
      <div className="device-action-dock">
        <div className="device-action-row">
          <select
            className="ui-select"
            aria-label="模拟器配置"
            value={profile}
            onChange={(e) => pick(e.target.value)}
            style={{ flex: 1, minWidth: 100 }}
          >
            {!profiles.length && <option value="">未检测到本机 AVD</option>}
            {profiles.map((n) => (
              <option key={n} value={n}>
                {n === 'Megumin-Lab' ? 'Megumin-Lab（项目专属沙箱）' : n}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ui-btn sm primary"
            disabled={busy || (!profile && !bundledSandbox)}
            onClick={() => void run(() => launch(false, true))}
            title="后台无弹窗启动专属模拟器、注入抓包代理参数并自动安装当前 APK"
          >
            <Play size={12} />
            {busy ? '启动中…' : '一键启动沙箱'}
          </button>
        </div>

        {hasDevice && (
          <div className="device-action-row">
            <button
              type="button"
              className="ui-btn sm success"
              disabled={busy || (!workspace && !pkg)}
              onClick={() =>
                void run(() => appAction('launch', '已直接启动应用'))
              }
              title="不重装，直接拉起当前应用主界面"
            >
              <Play size={12} /> 启动应用
            </button>
            <button
              type="button"
              className="ui-btn sm"
              disabled={busy || (!workspace && !pkg)}
              onClick={() =>
                void run(() => appAction('restart', '已重启当前应用'))
              }
              title="强停并重新启动当前应用（不重装）"
            >
              <RefreshCw size={12} /> 重启应用
            </button>
            <button
              type="button"
              className="ui-btn sm danger"
              disabled={busy || (!workspace && !pkg)}
              onClick={() =>
                void run(() => appAction('force_stop', '当前应用已强停'))
              }
            >
              <Square size={11} /> 强停
            </button>
            <button
              type="button"
              className="ui-btn sm"
              disabled={busy || (!workspace && !pkg)}
              onClick={() =>
                void run(() => appAction('clear_data', '已清空应用本地数据'))
              }
              title="执行 pm clear 清除应用缓存与数据"
            >
              <Eraser size={12} /> 清数据
            </button>
            {workspace && (
              <button
                type="button"
                className="ui-btn sm primary"
                disabled={busy}
                onClick={() => void run(() => launch(true))}
                title="将当前 APK 安装到设备并启动"
              >
                <Upload size={12} /> 安装并启动
              </button>
            )}
          </div>
        )}
      </div>

      {status && (
        <div
          role="status"
          style={{
            padding: '5px 10px',
            borderTop: '1px solid var(--line)',
            background: 'var(--control)',
            color: 'var(--accent)',
            fontSize: 11.5,
          }}
        >
          {status}
        </div>
      )}
    </section>
  );
}
