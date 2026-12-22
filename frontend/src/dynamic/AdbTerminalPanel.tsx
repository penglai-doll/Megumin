import {DeviceChecks} from './PresetDiagnostics';
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Clipboard, Copy, RotateCcw, SquareTerminal, Trash2, Zap } from 'lucide-react';
import { usePrefs } from '../settings';
import { useContextMenu } from '../components/ContextMenu';

const QUICK_COMMANDS: [string, string][] = [
  ['ps -A | head -n 40', '进程列表'],
  ['dumpsys activity activities | grep -E "mResumedActivity|topResumedActivity"', '顶层界面'],
  ['pm list packages -3', '第三方应用'],
  ['ss -tulpn 2>/dev/null || netstat -tulpn 2>/dev/null || cat /proc/net/tcp', '网络连接'],
  ['wm size && wm density', '屏幕参数'],
  ['getprop ro.build.version.release && getprop ro.product.cpu.abi', '系统信息'],
];

export function AdbTerminalPanel({ device,instanceId,workspace }: { device: string; instanceId?:string; workspace?:string }) {
  const { client, settings, load } = usePrefs();
  const ctxMenu = useContextMenu();
  const node = useRef<HTMLDivElement>(null);
  const sendCmd = useRef<(raw: string) => void>(() => {});
  const clearTerm = useRef<() => void>(() => {});
  const getSelectionRef = useRef<() => string>(() => '');
  const [ready, setReady] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  const hasDevice = Boolean(device) && !device.startsWith('sim-');
  const safeAuditLocked = settings.agent.permissionMode === 'safeAudit';

  useEffect(() => {
    if (!node.current) return;
    const term = new Terminal({
      fontSize: 12.5,
      fontFamily: 'JetBrains Mono, Cascadia Code, Consolas, monospace',
      convertEol: true,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: '#12101a',
        foreground: '#f2edf9',
        cursor: '#efb964',
        selectionBackground: 'rgba(239, 185, 100, 0.28)',
        black: '#1f1b2e',
        red: '#ff6b81',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#38bdf8',
        white: '#f2edf9',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node.current);
    const resize = new ResizeObserver(() => {
      if (node.current?.offsetWidth) {
        try {
          fit.fit();
        } catch {
          // ignore fit race
        }
      }
    });
    resize.observe(node.current);

    let ws: WebSocket | undefined;
    let live = true;
    clearTerm.current = () => term.clear();
    getSelectionRef.current = () => term.getSelection();

    term.writeln('\x1b[33mMEGUMIN Interactive ADB Shell\x1b[0m · 设备: ' + (device || '未选择'));

    if (hasDevice && client.isLive && !safeAuditLocked) {
      ws = new WebSocket(
        client.baseUrl.replace(/^http/, 'ws') +
          '/ws/terminal?deviceId=' +
          encodeURIComponent(device)+(instanceId?"&instanceId="+encodeURIComponent(instanceId):"")
      );
      ws.onopen = () => {
        if (!live) return;
        setReady(true);
        term.writeln('\x1b[32m● 已建立实时交互式 adb shell 会话（支持任意命令与 Ctrl+C）\x1b[0m\r\n');
      };
      ws.onmessage = (e) => {
        if (!live) return;
        if (typeof e.data !== 'string') return;
        try {
          const msg = JSON.parse(e.data) as {
            type?: string;
            data?: string;
            output?: string;
            error?: string;
          };
          if (msg.type === 'output' && typeof msg.data === 'string') {
            term.write(msg.data);
          } else if (msg.type === 'error' && (msg.error || msg.data)) {
            term.write('\x1b[31m' + String(msg.error || msg.data) + '\x1b[0m\r\n');
          } else if (msg.output !== undefined || msg.error !== undefined) {
            if (msg.output) term.writeln(String(msg.output).trimEnd());
            if (msg.error) term.writeln('\x1b[31m' + String(msg.error).trimEnd() + '\x1b[0m');
          }
        } catch {
          term.write(e.data);
        }
      };
      ws.onerror = () => {
        if (live) term.writeln('\r\n\x1b[31m× ADB 终端 WebSocket 连接异常\x1b[0m');
      };
      ws.onclose = () => {
        if (live) {
          setReady(false);
          term.writeln('\r\n\x1b[90m○ ADB 终端会话已断开（可点击右上角重连）\x1b[0m');
        }
      };
    } else if (safeAuditLocked) {
      term.writeln('\x1b[33m交互式 ADB 终端需要交互调试权限，请点击上方按钮切换后自动连接。\x1b[0m');
    } else {
      term.writeln('\x1b[90m请先在顶部工具栏连接模拟器或 USB 调试设备。\x1b[0m');
    }

    const sendRaw = (raw: string) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'input', data: raw }));
    };

    sendCmd.current = (raw: string) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      sendRaw(raw);
      term.focus();
    };

    const sub = term.onData((data) => {
      sendRaw(data);
    });

    return () => {
      live = false;
      setReady(false);
      sub.dispose();
      resize.disconnect();
      ws?.close();
      term.dispose();
    };
  }, [client, device, instanceId, hasDevice, safeAuditLocked, reconnectTick]);

  return (
    <section className="d-terminal">
      {safeAuditLocked && (
        <div className="ui-alert info" style={{ margin: '6px 8px' }}>
          <span>当前为安全审计只读模式，实时 ADB Shell 需本机交互调试权限。</span>
          <button
            type="button"
            className="ui-btn sm primary"
            onClick={() =>
              void client
                .setPermissionMode('interactive')
                .then(() => load())
                .then(() => setReconnectTick((n) => n + 1))
            }
          >
            <Zap size={12} /> 启用交互调试并连接
          </button>
        </div>
      )}
      {instanceId&&hasDevice&&!safeAuditLocked&&<DeviceChecks key={JSON.stringify([device,instanceId,workspace])} device={device} instanceId={instanceId} workspace={workspace}/>}
      <div className="d-bar terminal-controls">
        <SquareTerminal size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <span className={`ui-badge ${ready ? 'ok' : ''}`}>
          {ready ? '● 已连接' : '○ 未连接'}
        </span>
        <select className="ui-input" aria-label="原有终端快捷项" disabled={!ready} value="" onChange={e=>{const entry=QUICK_COMMANDS.find(v=>v[1]===e.target.value);if(entry)sendCmd.current(entry[0]+'\n')}}>
          <option value="">终端快捷项…</option>
          <optgroup label="进程与应用">{QUICK_COMMANDS.slice(0,3).map(([cmd,label])=><option key={label} value={label} title={cmd}>{label}</option>)}</optgroup>
          <optgroup label="系统与显示">{QUICK_COMMANDS.slice(3).map(([cmd,label])=><option key={label} value={label} title={cmd}>{label}</option>)}</optgroup>
        </select>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 5 }}>
          <button
            type="button"
            className="ui-btn sm danger"
            disabled={!ready}
            title="发送 Ctrl+C 中断当前命令"
            onClick={() => sendCmd.current('\x03')}
          >
            <Zap size={12} /> Ctrl+C
          </button>
          <button
            type="button"
            className="ui-btn sm"
            title="清空终端屏幕"
            onClick={() => clearTerm.current()}
          >
            <Trash2 size={12} /> 清屏
          </button>
          <button
            type="button"
            className="ui-btn sm"
            title="重新建立 ADB Shell 连接"
            disabled={!hasDevice}
            onClick={() => setReconnectTick((n) => n + 1)}
          >
            <RotateCcw size={12} /> 重连
          </button>
        </div>
      </div>
      <div
        className="xterm-host"
        ref={node}
        onContextMenu={(e) => {
          const sel = getSelectionRef.current();
          ctxMenu.open(
            e,
            [
              {
                id: 'term-copy',
                label: '复制终端选中内容',
                icon: <Copy size={13} />,
                shortcut: 'Ctrl+Shift+C',
                disabled: !sel,
                onSelect: () => ctxMenu.copyText(sel),
              },
              {
                id: 'term-paste',
                label: '粘贴剪贴板到终端',
                icon: <Clipboard size={13} />,
                disabled: !ready,
                onSelect: async () => {
                  try {
                    const clip = await navigator.clipboard.readText();
                    if (clip) sendCmd.current(clip);
                  } catch {
                    // ignore clipboard denied
                  }
                },
              },
              { type: 'separator', id: 'sep-term-1' },
              {
                id: 'term-sigint',
                label: '发送 Ctrl+C 中断当前命令',
                icon: <Zap size={13} />,
                danger: true,
                disabled: !ready,
                onSelect: () => sendCmd.current('\x03'),
              },
              {
                id: 'term-clear',
                label: '清空终端屏幕',
                icon: <Trash2 size={13} />,
                onSelect: () => clearTerm.current(),
              },
              {
                id: 'term-reconnect',
                label: '重新连接 ADB Shell',
                icon: <RotateCcw size={13} />,
                disabled: !hasDevice,
                onSelect: () => setReconnectTick((n) => n + 1),
              },
            ],
            'ADB 交互终端'
          );
        }}
      />
    </section>
  );
}
