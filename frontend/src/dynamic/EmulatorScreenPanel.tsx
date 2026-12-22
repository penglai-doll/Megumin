import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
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
  Settings2,
  Smartphone,
  Square,
  Upload,
} from 'lucide-react';
import { usePrefs, type ScreenStreamMode } from '../settings';
import { useObservation, download } from './controls';
import { useContextMenu } from '../components/ContextMenu';
import { useScreenStream, MODE_LABELS } from './useScreenStream';
import { useScreenTouch } from './useScreenTouch';
import './screenPanel.css';
import type { DynamicDevice } from '../types/protocol';

interface Props {
  device: string;
  instanceId?: string;
  devices: DynamicDevice[];
  workspace: string;
  workspacePackage?: string;
  pkg?: string;
  choose: (v: string, instanceId?: string) => void;
  refresh: () => void;
  onQuickStart?: (withProxy: boolean) => void;
  paused?: boolean;
  externalBusy?: boolean;
  sessionActive?: boolean;
}

interface RuntimeCheck {
  instanceId?: string;
  packageName?: string;
  installed?: boolean | null;
  processId?: number | null;
}

const confirmations = {
  install: ['安装并启动', '将当前 APK 安装到目标设备并请求启动。'],
  cold: ['冷启动', '冷启动会中断专属沙箱内的操作。'],
  stop: ['关闭模拟器', '未保存的操作会中断。'],
  legacy: ['开启分段滚动', '拖动时会分多次短滑动，适合滚动列表。取消只能阻止后续滑动，仅本次投屏生效。'],
  restart: ['重启应用', '未保存的操作可能丢失。'],
  force_stop: ['强制停止', '应用将立即停止，未保存的操作可能丢失。'],
  clear_data: ['清除数据', '此操作会删除该应用的本地数据，无法撤销。'],
} as const;
type ConfirmAction = keyof typeof confirmations;

function screenActive(dialog: HTMLDialogElement) {
  const panel = dialog.parentElement;
  if (!panel?.isConnected || document.hidden || panel.closest('[inert],[hidden],[aria-hidden="true"]')) return false;
  const rect = panel.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 &&
    rect.left < innerWidth && rect.right > 0 && getComputedStyle(panel).visibility === 'visible';
}

export function EmulatorScreenPanel({
  device,
  instanceId,
  devices,
  workspace,
  workspacePackage,
  pkg,
  choose,
  refresh,
  onQuickStart,
  paused = false,
  externalBusy = false,
  sessionActive = false,
}: Props) {
  const { client, settings } = usePrefs();
  const invoke = useObservation();
  const ctxMenu = useContextMenu();
  const preferredMode: ScreenStreamMode =
    settings.runtime.screenMode === 'mjpeg' || settings.runtime.screenMode === 'png'
      ? settings.runtime.screenMode
      : 'h264';

  const [streamMode, setStreamMode] = useState<ScreenStreamMode>(preferredMode);
  const [diagnostics, showDiagnostics] = useState(false);
  const [status, message] = useState('');
  const [busy, wait] = useState(false);
  const switchingLocked = busy || externalBusy || sessionActive;
  const [refreshId, reconnect] = useState(0);
  const hasDevice = client.isLive && Boolean(device) && !device.startsWith('sim-');
  const canInput = hasDevice && !paused && settings.agent.permissionMode !== 'safeAudit';
  const samplePackage = workspace ? workspacePackage?.trim() : '';
  const appScope = JSON.stringify([device, instanceId, workspace, workspace ? samplePackage : pkg]);
  const [runtime, setRuntime] = useState<(RuntimeCheck & { scope: string; checked: string }) | null>(null);
  const info = runtime?.scope === appScope ? runtime : null;
  const currentPackage = info?.packageName || samplePackage || (!workspace ? pkg : '') || '';
  const canCheck = Boolean(instanceId && workspace && hasDevice);
  const [moreActions, setMoreActions] = useState(false);
  const [pending, setPending] = useState<{ action: ConfirmAction; scope: string } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmationScope = JSON.stringify([appScope, currentPackage, settings.agent.permissionMode, client.baseUrl, sessionActive]);
  const allowed = (action: ConfirmAction) =>
    canInput && !busy && !externalBusy && (!sessionActive || action === 'legacy');
  const confirming = pending?.scope === confirmationScope && allowed(pending.action) ? pending.action : null;

  useLayoutEffect(() => {
    if (!pending) return;
    const dialog = dialogRef.current;
    if (!confirming || !dialog || !screenActive(dialog)) {
      setPending(null);
      return;
    }
    const cancel = () => {
      dialog.close();
      setPending(null);
    };
    const checkVisible = () => { if (!screenActive(dialog)) cancel(); };
    const observer = new MutationObserver(checkVisible);
    for (let el = dialog.parentElement; el; el = el.parentElement) {
      observer.observe(el, { attributeFilter: ['inert', 'hidden', 'aria-hidden', 'style', 'class'] });
    }
    const intersection = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) cancel(); });
    intersection.observe(dialog.parentElement!);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', checkVisible);
    dialog.showModal();
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', checkVisible);
      observer.disconnect();
      intersection.disconnect();
      dialog.close();
    };
  }, [pending, confirming]);
  const checkVersion = useRef(0);
  useEffect(() => {
    setRuntime(null);
    setMoreActions(false);
    message('');
    return () => { checkVersion.current++; };
  }, [appScope]);
  const { canvas, stageRef, deviceDims, frame, stats, note, error, retrying, base } =
    useScreenStream(hasDevice && !paused ? device : '', streamMode, refreshId, instanceId);
  const touch = useScreenTouch(device, base, canInput && Boolean(frame),
    deviceDims, message, triggerRipple, instanceId);
  const fallback = frame && frame.mode !== streamMode;
  const [kbFocused, setKbFocused] = useState(false);
  const [showTextBar, setShowTextBar] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const keyBuf = useRef('');
  const keyTimer = useRef<number | undefined>(undefined);
  const keyboardGeneration = useRef(0);

  useEffect(() => {
    setStreamMode(preferredMode);
  }, [preferredMode]);

  useEffect(() => {
    if (!showMoreMenu) return;
    const onDown = (e: globalThis.PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [showMoreMenu]);

  const showing = Boolean(frame);
  useEffect(() => {
    if (!showing) setKbFocused(false);
    return () => {
      keyboardGeneration.current++;
      if (keyTimer.current !== undefined) window.clearTimeout(keyTimer.current);
      keyBuf.current = '';
      touch.cancel();
    };
  }, [showing, device, instanceId, canInput, touch.cancel]);

  async function send(path: string, args: Record<string, unknown>) {
    return client.requestJson<Record<string, unknown>>(path, {
      method: 'POST',
      body: JSON.stringify({ ...args, deviceId: device, instanceId }),
    });
  }

  function flushKeyBuffer() {
    if (keyTimer.current !== undefined) {
      window.clearTimeout(keyTimer.current);
      keyTimer.current = undefined;
    }
    const text = keyBuf.current;
    keyBuf.current = '';
    if (!text || !canInput || !frame) return;
    void send('/api/dynamic/input', { action: 'text', text }).catch((err) =>
      message(err instanceof Error ? err.message : String(err))
    );
  }

  function handleCanvasKeyDown(e: ReactKeyboardEvent<HTMLCanvasElement>) {
    if (!canInput || !frame) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      e.stopPropagation();
      flushKeyBuffer();
      const generation = keyboardGeneration.current;
      void navigator.clipboard
        ?.readText()
        .then((clip) => {
          const clean = clip.replace(/[\r\n]+/g, ' ').slice(0, 2048);
          if (clean && generation === keyboardGeneration.current) {
            return send('/api/dynamic/input', { action: 'text', text: clean });
          }
        })
        .catch((err) => message(err instanceof Error ? err.message : String(err)));
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab') return;

    const specialMap: Record<string, string> = {
      Enter: 'enter',
      Backspace: 'del',
      Delete: 'forward_del',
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

  async function refreshRuntime(summary = '', confirmInstall = false) {
    if (!canCheck) return;
    const version = ++checkVersion.current;
    message([summary, '正在核对安装和进程…'].filter(Boolean).join(' · '));
    try {
      const result = await invoke<RuntimeCheck>('emulator.sandbox_status', {
        target: 'preset', instanceId, workspaceId: workspace,
      });
      if (version !== checkVersion.current) return;
      if (result.instanceId !== instanceId || !result.packageName ||
          (samplePackage && result.packageName !== samplePackage)) {
        throw new Error('沙箱实例或样本包名不匹配，请重新确认选择');
      }
      setRuntime({
        ...result, scope: appScope,
        checked: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      });
      message(result.processId && confirmInstall ? '已核实应用正在运行。长按请按住画面，松开结束。' : summary);
    } catch (err) {
      if (version !== checkVersion.current) return;
      setRuntime(null);
      message([summary, '状态未确认，' + (err instanceof Error ? err.message : String(err))]
        .filter(Boolean).join(' · '));
    }
  }

  // A session may have been created by a different dock panel.
  useEffect(()=>{
    if (sessionActive && canCheck && !paused) void refreshRuntime();
  }, [sessionActive,canCheck,appScope,paused]);

  async function launch(action: 'install' | 'start' | 'cold') {
    const install = action === 'install';
    const version = ++checkVersion.current;
    setRuntime(null);
    message(install ? '正在安装并启动当前 APK…' : '正在启动专属沙箱…');
    const result = await client.requestJson<{
      deviceId?: string;
      instanceId?: string;
      installed?: boolean;
      launched?: boolean;
      booted?: boolean;
      owned?: boolean;
      failedSteps?: string[];
      launchError?: string;
      warning?: string;
    }>('/api/dynamic/quick-launch', {
      method: 'POST',
      body: JSON.stringify(install
        ? instanceId
          ? { target: 'preset', instanceId, workspaceId: workspace }
          : { target: 'custom', deviceId: device, workspaceId: workspace,
              autoSetup: false, startProxy: false }
        : { target: 'preset', coldBoot: action === 'cold' }),
    });
    if (version !== checkVersion.current) return;
    const issue = result.launchError || result.warning ||
      (result.failedSteps?.length ? '未通过检查 · ' + result.failedSteps.join('、') : '');
    if (!install) {
      if (!result.owned || !result.booted || !result.deviceId || !result.instanceId) {
        throw new Error(issue || '未确认专属沙箱启动，保留当前设备选择');
      }
      choose(result.deviceId, result.instanceId);
      reconnect((n) => n + 1);
      message(issue || '专属沙箱已启动');
      return;
    }
    if ((result.deviceId && result.deviceId !== device) || (instanceId && result.instanceId !== instanceId)) {
      throw new Error('安装返回的设备与当前选择不匹配，运行状态未确认');
    }
    const summary = [
      result.installed ? '已安装' : '安装未确认',
      result.launched ? '已请求启动' : '启动请求未确认',
      issue,
    ].filter(Boolean).join(' · ');
    if (canCheck) await refreshRuntime(summary, Boolean(result.installed && result.launched && !issue));
    else message(summary + ' · 未核对进程');
  }

  function ask(action: ConfirmAction) {
    if (allowed(action) && !pending) setPending({ action, scope: confirmationScope });
  }

  function confirmAction() {
    const dialog = dialogRef.current;
    if (!dialog?.open || !confirming || !screenActive(dialog)) return;
    // Close synchronously so a second click cannot submit this decision again.
    dialog.close();
    setPending(null);
    if (confirming === 'install' || confirming === 'cold') {
      void run(() => launch(confirming));
    } else if (confirming === 'legacy') {
      if (frame && touch.unsupported && !touch.legacy) touch.toggleLegacy();
    } else if (confirming === 'stop') {
      void run(async () => {
        const version = ++checkVersion.current;
        await invoke('emulator.stop', { deviceId: device, instanceId });
        if (version !== checkVersion.current) return;
        choose('');
        message(`已关闭 ${device}`);
      });
    } else {
      const done = { restart: '已请求重启', force_stop: '已请求停止', clear_data: '已请求清除数据' };
      void run(() => appAction(confirming, done[confirming]));
    }
  }

  async function appAction(
    action: 'launch' | 'restart' | 'force_stop' | 'clear_data',
    doneMsg: string
  ) {
    const version = ++checkVersion.current;
    setRuntime(null);
    await send('/api/dynamic/app-action', {
      action,
      workspaceId: workspace || undefined,
      packageName: currentPackage || undefined,
    });
    if (version !== checkVersion.current) return;
    if (canCheck) await refreshRuntime(doneMsg);
    else message(doneMsg);
  }

  async function sendText() {
    const text = textInput.trim();
    if (!text) return;
    await run(async () => {
      await send('/api/dynamic/input', { action: 'text', text });
      setTextInput('');
      message('已输入文本');
    });
  }

  function sendKey(key: string) {
    if (!canInput) return;
    void send('/api/dynamic/input', { action: 'key', key }).catch((err) =>
      message(err instanceof Error ? err.message : String(err))
    );
  }

  return (
    <section className="d-screen screen-panel">
      {/* Slim Phone Header */}
      <div className="d-bar" style={{ gap: 6 }}>
        <Smartphone size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <select
          className="ui-select"
          aria-label="选择设备"
          value={device}
          disabled={switchingLocked}
          title={sessionActive ? '请先断开当前会话再切换投屏设备' : '手动选择投屏设备'}
          onChange={(e) => { message(''); choose(e.target.value); }}
          style={{ flex: 1, minWidth: 90, height: 26 }}
        >
          <option value="">选择投屏设备</option>
          {device && !devices.some((d) => d.id === device) && <option value={device}>{device}</option>}
          {devices.map((d) => (
            <option key={d.id} value={d.id} disabled={d.status === 'offline'}>
              {d.id.startsWith('emulator-') ? `${d.id} · ${d.name}` : d.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="ui-btn sm icon-only"
          title="刷新设备列表并重连画面"
          aria-label="刷新设备列表并重连画面"
          onClick={() => {
            refresh();
            reconnect((n) => n + 1);
          }}
        >
          <RotateCcw size={13} />
        </button>

        <div className="dock-menu-anchor" ref={menuRef}>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="投屏与模拟器选项"
            aria-expanded={showMoreMenu}
            onClick={() => setShowMoreMenu((v) => !v)}
          >
            <Settings2 size={13} />
          </button>
          {showMoreMenu && (
            <div className="dock-menu align-right screen-menu">
              <div className="menu-group-label">投屏画质</div>
              {(['h264', 'mjpeg', 'png'] as ScreenStreamMode[]).map((m) => (
                <button
                  type="button"
                  key={m}
                  onClick={() => {
                    setStreamMode(m);
                    reconnect((n) => n + 1);
                    setShowMoreMenu(false);
                  }}
                >
                  <span>
                    {m === 'h264'
                      ? 'H.264 视频（推荐）'
                      : m === 'mjpeg'
                        ? 'JPEG 兼容模式'
                        : 'PNG 无损截图'}
                  </span>
                  {streamMode === m && <small style={{ color: 'var(--accent)' }}>✓</small>}
                </button>
              ))}
              {hasDevice && device.startsWith('emulator-') && (
                <>
                  <div className="menu-group-label">模拟器</div>
                  <button
                    type="button"
                    disabled={!canInput || switchingLocked}
                    onClick={() => {
                      setShowMoreMenu(false);
                      ask('cold');
                    }}
                  >
                    <span>冷启动专属沙箱…</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canInput || switchingLocked}
                    onClick={() => {
                      setShowMoreMenu(false);
                      ask('stop');
                    }}
                  >
                    <span style={{ color: 'var(--danger)' }}>关闭当前模拟器</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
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
                label: '保存设备截图 (PNG)',
                icon: <Camera size={13} />,
                disabled: !frame,
                onSelect: () =>
                  canvas.current?.toBlob(
                    (b) => b && download('megumin-screen.png', b)
                  ),
              },
              {
                id: 'scr-reconnect',
                label: '重连画面流',
                icon: <RotateCcw size={13} />,
                disabled: !hasDevice,
                onSelect: () => reconnect((n) => n + 1),
              },
              ...(hasDevice && device.startsWith('emulator-')
                ? [
                    {
                      id: 'scr-cold-reboot',
                      label: '冷启动专属沙箱…',
                      disabled: !canInput || switchingLocked,
                      icon: <RefreshCw size={13} />,
                      onSelect: () => ask('cold'),
                    },
                  ]
                : []),
              { type: 'separator', id: 'sep-scr-mode' },
              ...(
                [
                  ['h264', 'H.264 视频'],
                  ['mjpeg', 'JPEG 兼容流'],
                  ['png', 'PNG 无损流'],
                ] as [ScreenStreamMode, string][]
              ).map(([m, label]) => ({
                id: 'scr-mode-' + m,
                label,
                checked: streamMode === m,
                onSelect: () => setStreamMode(m),
              })),
              { type: 'separator', id: 'sep-scr-keys' },
              {
                id: 'scr-back',
                label: '返回 (Back)',
                icon: <ArrowLeft size={13} />,
                disabled: !canInput,
                onSelect: () => sendKey('back'),
              },
              {
                id: 'scr-home',
                label: '主屏幕 (Home)',
                icon: <Home size={13} />,
                disabled: !canInput,
                onSelect: () => sendKey('home'),
              },
              {
                id: 'scr-tab',
                label: '发送 Tab 键',
                disabled: !canInput,
                onSelect: () => sendKey('tab'),
              },
              {
                id: 'scr-rotate',
                label: '旋转屏幕',
                icon: <RotateCw size={13} />,
                disabled: !canInput,
                onSelect: () => sendKey('rotate'),
              },
              {
                id: 'scr-notif',
                label: '下拉通知栏',
                icon: <Bell size={13} />,
                disabled: !canInput,
                onSelect: () => sendKey('notifications'),
              },
            ],
            hasDevice ? `设备投屏 · ${device}` : '模拟器屏幕'
          );
        }}
      >
        <canvas
          ref={canvas}
          tabIndex={canInput ? 0 : -1}
          aria-label="设备实时画面（点击后可直接键盘输入）"
          hidden={!frame}
          onFocus={() => setKbFocused(true)}
          onBlur={() => {
            touch.cancel();
            flushKeyBuffer();
            setKbFocused(false);
          }}
          onKeyDown={handleCanvasKeyDown}
          {...touch.handlers}
        />
        {ripple && (
          <span
            key={ripple.id}
            className="touch-ripple"
            style={{ left: ripple.x, top: ripple.y }}
          />
        )}
        {!frame && (
          <div className="screen-empty">
            <MonitorPlay size={30} style={{ color: 'var(--accent)' }} />
            <strong>{hasDevice ? retrying ? '正在重新连接…' : '等待设备画面…' : '设备投屏'}</strong>
            <span>
              {hasDevice ? error || device + ' · ' + MODE_LABELS[streamMode]
                : client.isLive ? '启动专属沙箱，或刷新列表后选择已连接的设备。'
                : '预览模式下无法连接设备。'}
            </span>
            {!hasDevice && client.isLive && (
              <button
                type="button"
                className="ui-btn primary"
                disabled={switchingLocked || settings.agent.permissionMode === 'safeAudit'}
                onClick={() => onQuickStart ? onQuickStart(false) : void run(() => launch('start'))}
              >
                <Play size={13} />
                {busy || externalBusy ? '处理中…' : '启动专属沙箱'}
              </button>
            )}
            {hasDevice && retrying && (
              <button className="ui-btn sm" onClick={() => reconnect((n) => n + 1)}>立即重连</button>
            )}
          </div>
        )}
      </div>
      {frame && (
        <div className="screen-performance">
          <button type="button" className="raw-btn" aria-label="投屏性能详情"
            title="显示投屏性能详情" aria-expanded={diagnostics} onClick={() => showDiagnostics(!diagnostics)}>
            <span>{MODE_LABELS[frame.mode]}{fallback ? ' 兼容帧' : ''}</span>
            <span>{stats.fps ? stats.fps + ' FPS' : '等待新帧'}</span>
            <span>{canInput ? touch.inputMode : '只读'}</span>
            {kbFocused && <Keyboard size={12} />}
            <span>{diagnostics ? '收起' : '详情'}</span>
          </button>
          {fallback && (
            <button type="button" className="ui-btn sm" onClick={() => reconnect((n) => n + 1)}>
              重试 {MODE_LABELS[streamMode]}
            </button>
          )}
          {canInput && touch.retry && (
            <button type="button" className="ui-btn sm" onClick={touch.retry}>重试拖动</button>
          )}
          {canInput && (touch.unsupported || touch.legacy) && (
            <button type="button" className="ui-btn sm" disabled={!allowed('legacy') && !touch.legacy}
              onClick={() => touch.legacy ? touch.toggleLegacy() : ask('legacy')}>
              {touch.legacy ? '关闭分段滚动' : '分段滚动…'}
            </button>
          )}
          {canInput && touch.inputMode === '实时拖动' && (
            <div className="screen-input-notice">
              移出或取消会松手，可能触发点击。
            </div>
          )}
          {diagnostics && (
            <div className="screen-metrics">
              <div>画面 {frame.w}×{frame.h} · 接收 {stats.received} 帧/秒 · 绘制 {stats.fps} 帧/秒</div>
              <div>解码排队 {stats.queue} · 跳过约 {stats.skipped} 帧 · 本机绘制 {stats.fps ? stats.drawMs + ' ms' : '—'}</div>
              <div>最近触控往返 {touch.latency.current == null ? '—' : touch.latency.current + ' ms'}</div>
              {note && <div>{note}</div>}
              {fallback && !note && <div>当前显示兼容截图。视频首帧可能仍在等待画面变化。</div>}
              {canInput && touch.reason && touch.inputMode !== '实时拖动' && <div>{touch.reason}</div>}
              {canInput && touch.inputMode === '实时拖动' && <div>离开画面或取消会释放触点，应用可能按松手处理，不能保证 Android 收到 ACTION_CANCEL。</div>}
              {canInput && touch.inputMode === '兼容滑动' && <div>松开后执行滑动。</div>}
              {touch.inputMode === '分段滚动' && <div>分段执行短滑动，仅适合滚动列表。取消只停止后续滑动。</div>}
              <div>静止画面可能没有新帧。接收快、绘制慢时可降低分辨率。若模拟器窗口也卡顿，请检查主机负载和模拟器图形设置。</div>
            </div>
          )}
        </div>
      )}

      {/* Compact Hardware Navigation Bar */}
      {hasDevice && <div className="device-nav-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {(
            [
              ['back', '返回', ArrowLeft],
              ['home', '主页', Home],
              ['recent', '多任务', Layers],
            ] as const
          ).map(([k, title, Icon]) => (
            <button
              type="button"
              className="ui-btn sm icon-only"
              key={k}
              title={title}
              aria-label={title}
              disabled={!canInput}
              onClick={() => sendKey(k)}
            >
              <Icon size={14} />
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="ui-btn sm icon-only"
            aria-pressed={showTextBar}
            title="展开文字输入框（或直接点击画面打字）"
            disabled={!canInput}
            onClick={() => setShowTextBar((v) => !v)}
          >
            <Keyboard size={13} />
          </button>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="旋转屏幕"
            disabled={!canInput}
            onClick={() => sendKey('rotate')}
          >
            <RotateCw size={13} />
          </button>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="电源 / 亮屏"
            disabled={!canInput}
            onClick={() => sendKey('power')}
          >
            <Power size={13} />
          </button>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="保存 PNG 截图"
            disabled={!frame}
            onClick={() =>
              canvas.current?.toBlob((b) => b && download('megumin-screen.png', b))
            }
          >
            <Camera size={13} />
          </button>
        </div>
      </div>}

      {/* Collapsible Text Input Bar */}
      {showTextBar && (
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
            placeholder="发送文字到设备 (回车提交)…"
            value={textInput}
            disabled={!canInput || busy}
            onChange={(e) => setTextInput(e.target.value)}
          />
          <button
            type="submit"
            className="ui-btn sm primary"
            disabled={!canInput || busy || !textInput.trim()}
          >
            <Send size={12} /> 发送
          </button>
        </form>
      )}

      {hasDevice && (workspace || pkg) && (
        <div className="device-action-dock">
          <div className="screen-app-id">
            <span>{workspace ? '当前样本' : '所选应用'}</span>
            <code title={currentPackage}>{currentPackage || '包名待核对'}</code>
          </div>
          {canCheck && (
            <div className="screen-app-check" role="status">
              <span>{info?.installed === true ? '已安装' : info?.installed === false ? '未安装' : '安装未核对'}</span>
              <span>{info?.processId && info.processId > 0 ? '运行中 · PID ' + info.processId
                : info?.installed === true && info.processId === null ? '未检测到进程' : '进程未确认'}</span>
              {info && <time title="最近一次状态检查">{info.checked}</time>}
            </div>
          )}
          <div className="device-action-row">
            {workspace ? (
              <button type="button" className="ui-btn sm primary"
                disabled={!canInput || switchingLocked}
                onClick={() => ask('install')}>
                <Upload size={12} /> 安装并启动
              </button>
            ) : (
              <button type="button" className="ui-btn sm primary"
                disabled={!canInput || switchingLocked || !currentPackage}
                onClick={() => void run(() => appAction('launch', '已请求启动'))}>
                <Play size={12} /> 启动应用
              </button>
            )}
            {canCheck && (
              <button type="button" className="ui-btn sm" disabled={busy}
                onClick={() => void run(() => refreshRuntime())}>
                <RefreshCw size={12} /> 刷新运行状态
              </button>
            )}
            <button type="button" className="ui-btn sm" aria-expanded={moreActions}
              onClick={() => setMoreActions(!moreActions)}>
              {moreActions ? '收起操作' : '更多操作'}
            </button>
          </div>
          {moreActions && (
            <div className="device-action-row screen-extra-actions">
              {workspace && (
                <button type="button" className="ui-btn sm"
                  disabled={!canInput || switchingLocked || info?.installed === false}
                  onClick={() => void run(() => appAction('launch', '已请求启动'))}>
                  <Play size={12} /> 启动应用
                </button>
              )}
              {([
                ['restart', RefreshCw],
                ['force_stop', Square],
                ['clear_data', Eraser],
              ] as const).map(([action, Icon]) => (
                <button type="button" key={action}
                  className={'ui-btn sm' + (action === 'restart' ? '' : ' danger')}
                  disabled={!canInput || switchingLocked || !currentPackage || info?.installed === false}
                  title={currentPackage || '请先核对应用包名'}
                  onClick={() => ask(action)}>
                  <Icon size={12} /> {confirmations[action][0]}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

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
      {confirming && (
        <dialog className="screen-confirm" ref={dialogRef} data-action={confirming}
          aria-label={confirmations[confirming][0]} aria-modal="true"
          onCancel={(event) => { event.preventDefault(); setPending(null); }}
          onClick={(event) => { if (event.target === event.currentTarget) setPending(null); }}>
          <div>
            <strong>{confirmations[confirming][0]}</strong>
            <span>{confirming === 'cold' && !instanceId ? '目标设备 · 专属沙箱' : '目标设备 · ' + device}</span>
            {confirming !== 'cold' && confirming !== 'stop' && confirming !== 'legacy' && (
              <code>{currentPackage || '当前 APK · 包名未确认'}</code>
            )}
            <p>{confirmations[confirming][1]}</p>
            <footer>
              <button type="button" className="ui-btn" onClick={() => setPending(null)}>取消</button>
              <button type="button" className={'ui-btn ' + (confirming === 'install' || confirming === 'legacy' ? 'primary' : 'danger')}
                onClick={confirmAction}>确认{confirmations[confirming][0]}</button>
            </footer>
          </div>
        </dialog>
      )}
    </section>
  );
}
