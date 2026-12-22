import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { usePrefs } from '../settings';
import { devicePoint, ScrollSteps, TouchQueue, type Point, type Size } from './screenInteraction';

type Finger = {
  id: number;
  start: Point;
  time: number;
  queue: TouchQueue | null;
  box: DOMRect;
  source: Size;
  device: Size;
};
type CanvasEvent = PointerEvent<HTMLCanvasElement>;

export function useScreenTouch(
  device: string, base: string, ready: boolean, dims: RefObject<Size | null>,
  feedback: (text: string) => void, ripple: (x: number, y: number) => void, instanceId?: string
) {
  const { client } = usePrefs();
  const finger = useRef<Finger | null>(null);
  const queue = useRef<TouchQueue | null>(null);
  const steps = useRef<ScrollSteps | null>(null);
  const latency = useRef<number | null>(null);
  const [inputMode, setMode] = useState('兼容滑动');
  const [reason, setReason] = useState('');
  const [legacyDevice, setLegacyDevice] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const legacy = ready && legacyDevice === device && Boolean(device);
  useEffect(() => { setLegacyDevice(''); }, [device, instanceId, ready]);
  const cancel = useCallback(() => {
    steps.current?.cancel();
    steps.current = null;
    finger.current?.queue?.finish(null);
    finger.current = null;
  }, []);

  const portrait = !dims.current || dims.current.w <= dims.current.h;
  useEffect(() => {
    setReason('');
    setUnsupported(false);
    setMode('兼容滑动');
    latency.current = null;
    if (!ready) return;
    window.addEventListener('blur', cancel);
    let socket: WebSocket | undefined;
    let live = true;
    if (legacy) setMode('分段滚动');
    else if (instanceId && !portrait) {
      setReason('横屏使用兼容滑动。');
    } else if (/^emulator-\d{4}$/.test(device)) {
      setMode('检测触控');
      let sentAt = 0;
      const query = instanceId ? '?instanceId=' + encodeURIComponent(instanceId) : '';
      socket = new WebSocket(base + '/ws/touch/' + encodeURIComponent(device) + query);
      const fallback = (detail: string) => {
        if (!live) return;
        if (finger.current?.queue) finger.current = null;
        queue.current = null;
        setMode('兼容滑动');
        setReason(detail);
        socket?.close();
      };
      socket.onmessage = (event) => {
        if (!live) return;
        if (event.data === 'ready' || (instanceId && event.data === 'pointer')) {
          queue.current = new TouchQueue((touch) => {
            if (socket?.readyState !== WebSocket.OPEN) return;
            sentAt = performance.now();
            socket.send(JSON.stringify(touch));
          });
          setMode(event.data === 'pointer' ? '实时拖动' : '连续触控');
          if (event.data === 'pointer') setReason('取消时释放当前触点，应用可能按松手处理。');
        } else if (event.data === 'ok') {
          latency.current = Math.round(performance.now() - sentAt);
          queue.current?.acknowledge();
        } else {
          setUnsupported(event.data === 'unsupported');
          fallback(event.data === 'unsupported' ? '该系统不支持完整的连续触控。' : '连续触控连接不可用。');
        }
      };
      socket.onclose = () => {
        if (live && queue.current) fallback('连续触控已断开。');
        else if (live) {
          setMode('兼容滑动');
          setReason(reason => reason || '连续触控连接未建立。');
        }
      };
    }
    return () => {
      live = false;
      window.removeEventListener('blur', cancel);
      cancel();
      queue.current = null;
      socket?.close();
    };
  }, [base, device, instanceId, ready, cancel, legacy, portrait, attempt]);

  function point(e: CanvasEvent) {
    const c = e.currentTarget;
    if (!ready || !dims.current) return null;
    const active = finger.current;
    if (active && (active.device.w !== dims.current.w || active.device.h !== dims.current.h)) {
      return null;
    }
    // The first full video frame can replace a still at a different display resolution.
    // Keep the original viewport transform until release, unless the device itself rotates.
    return devicePoint({ x: e.clientX, y: e.clientY }, active?.box ?? c.getBoundingClientRect(),
      active?.source ?? { w: c.width, h: c.height }, dims.current);
  }

  function down(e: CanvasEvent) {
    if (e.button !== 0 || !e.isPrimary || finger.current) return;
    const p = point(e);
    if (!p || !dims.current) return;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    steps.current?.cancel();
    steps.current = legacy ? new ScrollSteps(p, async (a, b) => {
      const sentAt = performance.now();
      try {
        await client.requestJson('/api/dynamic/input', {
          method: 'POST',
          body: JSON.stringify({ deviceId: device, instanceId, action: 'swipe', ...a,
            endX: b.x, endY: b.y, duration: 155 }),
        });
        latency.current = Math.round(performance.now() - sentAt);
      } catch (err) {
        feedback(String(err));
        throw err;
      }
    }) : null;
    const stream = queue.current;
    if (stream && !stream.start(p)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      feedback('上次操作尚未结束，请稍后再试。');
      return;
    }
    finger.current = {
      id: e.pointerId, start: p, time: performance.now(), queue: stream,
      box: e.currentTarget.getBoundingClientRect(),
      source: { w: e.currentTarget.width, h: e.currentTarget.height }, device: dims.current,
    };
    ripple(e.clientX, e.clientY);
  }

  function move(e: CanvasEvent) {
    const current = finger.current;
    if (current?.id !== e.pointerId) return;
    const p = point(e);
    if (!p || !(e.buttons & 1)) cancel();
    else {
      current.queue?.update(p);
      steps.current?.update(p);
    }
  }

  function up(e: CanvasEvent) {
    const current = finger.current;
    if (current?.id !== e.pointerId) return;
    const end = point(e);
    finger.current = null;
    if (current.queue) {
      current.queue.finish(end);
      return;
    }
    if (!end) { cancel(); return; }
    if (steps.current?.started) {
      steps.current.update(end, true);
      return;
    }
    const { start, time } = current;
    const moved = Math.hypot(end.x - start.x, end.y - start.y) > 10;
    const duration = Math.round(performance.now() - time);
    const sentAt = performance.now();
    void client.requestJson('/api/dynamic/input', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: device, instanceId, action: moved || duration >= 500 ? 'swipe' : 'tap',
        ...start, endX: end.x, endY: end.y, duration: Math.max(60, duration),
      }),
    }).then(() => { latency.current = Math.round(performance.now() - sentAt); })
      .catch((err) => feedback(err instanceof Error ? err.message : String(err)));
  }

  function lost(e: CanvasEvent) {
    if (finger.current?.id === e.pointerId) cancel();
  }

  return {
    handlers: {
      onPointerDown: down, onPointerMove: move, onPointerUp: up,
      onPointerCancel: lost, onLostPointerCapture: lost,
    },
    cancel, inputMode, reason, latency,
    retry: ready && instanceId && portrait && inputMode === '兼容滑动' && reason && !unsupported
      ? () => setAttempt(n => n + 1) : null,
    legacy, unsupported,
    toggleLegacy: () => {
      if (legacy) setLegacyDevice('');
      else setLegacyDevice(device);
    },
  };
}
