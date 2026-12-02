import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Activity,
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import { usePrefs } from '../settings';
import type { DynamicSessionInfo, ProbeTemplate } from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';

const DEFAULT_SCRIPT = `// Megumin Frida 实时脚本（点击“运行 Frida 脚本”将直接注入目标进程并实时回传 send() 与 console.log()）
Java.perform(function () {
  console.log('[Megumin] Java Runtime attached');
  send({ category: 'lifecycle', title: 'Frida 脚本已就绪', message: 'Java Runtime attached' });
});
`;

const TEMPLATES: { label: string; code: string }[] = [
  {
    label: 'Java 方法观测',
    code: `Java.perform(function () {
  const Activity = Java.use('android.app.Activity');
  Activity.onResume.implementation = function () {
    send({ category: 'lifecycle', title: 'Activity.onResume', cls: this.getClass().getName() });
    return this.onResume();
  };
});
`,
  },
  {
    label: 'Crypto 算法审计',
    code: `Java.perform(function () {
  const Cipher = Java.use('javax.crypto.Cipher');
  Cipher.getInstance.overload('java.lang.String').implementation = function (algo) {
    send({ category: 'crypto', title: 'Cipher.getInstance', algorithm: algo });
    return this.getInstance(algo);
  };
});
`,
  },
  {
    label: 'Native 符号观测',
    code: `// 监听指定 .so 导出符号入参及返回值
const libName = 'libapp.so';
const symName = 'JNI_OnLoad';
const addr = Module.findExportByName(libName, symName);
if (addr) {
  Interceptor.attach(addr, {
    onEnter(args) {
      send({ category: 'trace', title: libName + '!' + symName, arg0: args[0].toString() });
    }
  });
}
`,
  },
];

function buildScriptFromDraft(draft: Record<string, unknown>): string {
  if (typeof draft.script === 'string' && draft.script.trim()) {
    return draft.script;
  }
  if (draft.kind === 'native-observation' || draft.kind === 'native-script') {
    const lib = String(draft.library || 'libtarget.so');
    const sym = String(draft.symbol || 'target_fn');
    const addr = String(draft.address || '0x0');
    return `// 豆之助生成的 Native 观测脚本 · ${lib}!${sym} (${addr})
const mod = Process.findModuleByName(${JSON.stringify(lib)});
if (mod) {
  const target = Module.findExportByName(${JSON.stringify(lib)}, ${JSON.stringify(sym)}) || mod.base.add(${addr});
  Interceptor.attach(target, {
    onEnter(args) {
      send({ category: 'trace', library: ${JSON.stringify(lib)}, symbol: ${JSON.stringify(sym)}, arg0: String(args[0]), arg1: String(args[1]) });
    },
    onLeave(retval) {
      send({ category: 'trace', library: ${JSON.stringify(lib)}, symbol: ${JSON.stringify(sym)}, ret: String(retval) });
    }
  });
}
`;
  }
  const cls = String(
    draft.className ||
      String(draft.symbol || '')
        .split('(')[0]
        .split('.')
        .slice(0, -1)
        .join('.')
  );
  const method = String(
    draft.methodName ||
      String(draft.symbol || '')
        .split('(')[0]
        .split('.')
        .pop() ||
      'target'
  );
  return `// 豆之助生成的 Java 方法追踪脚本 · ${cls}.${method}
Java.perform(function () {
  const Target = Java.use(${JSON.stringify(cls)});
  Target[${JSON.stringify(method)}].overloads.forEach(function (ov) {
    ov.implementation = function () {
      send({ category: 'trace', className: ${JSON.stringify(cls)}, method: ${JSON.stringify(method)}, args: Array.prototype.slice.call(arguments).map(String) });
      return ov.apply(this, arguments);
    };
  });
});
`;
}

type RunScriptResponse = DynamicSessionInfo & {
  customScriptExecuted?: boolean;
  fridaVersion?: string | null;
  warning?: string;
};

export function FridaStudioPanel({
  probes,
  session,
  device,
  pkg,
  draft,
  onQuickAttach,
  onSessionUpdate,
  children,
}: {
  probes: ProbeTemplate[];
  session?: string;
  device?: string;
  pkg?: string;
  draft?: Record<string, unknown> | null;
  onQuickAttach?: () => void;
  onSessionUpdate?: (info: DynamicSessionInfo) => void;
  children: ReactNode;
}) {
  const { client } = usePrefs();
  const [tab, setTab] = useState<'editor' | 'library' | 'events'>('editor');
  const [injectMode, setInjectMode] = useState<'attach' | 'spawn'>('attach');
  const [selected, setSelected] = useState<string[]>([
    'probe.network',
    'probe.crypto',
  ]);
  const [scriptName, setScriptName] = useState('default_audit');
  const [code, setCode] = useState(DEFAULT_SCRIPT);
  const [saved, setSaved] = useState<{ name: string; probes?: string[] }[]>([]);
  const [previewCode, setPreviewCode] = useState('');
  const [previewTitle, setPreviewTitle] = useState('');
  const [statusInfo, setStatusInfo] = useState<{
    kind: 'ok' | 'info';
    text: string;
  } | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [fridaEnv, setFridaEnv] = useState<{
    fridaPid?: string;
    fridaBinaryStaged?: boolean | null;
    adbForward27042?: boolean | null;
    hostFridaVersion?: string | null;
    hostFridaPath?: string | null;
    customJsExecution?: boolean;
  } | null>(null);
  const [startingServer, setStartingServer] = useState(false);

  const hasRealDevice = Boolean(device) && !device?.startsWith('sim-');

  const refreshFridaEnv = useCallback(async () => {
    if (!client.isLive || !hasRealDevice || !device) {
      setFridaEnv(null);
      return;
    }
    try {
      const rec = await client.invokeTool('frameworks.status', { deviceId: device });
      if (rec.ok && rec.data && typeof rec.data === 'object') {
        setFridaEnv(rec.data as Record<string, unknown> as typeof fridaEnv);
      }
    } catch {
      // ignore transient status failure
    }
  }, [client, device, hasRealDevice]);

  useEffect(() => {
    void refreshFridaEnv();
  }, [refreshFridaEnv]);

  async function refreshSaved() {
    if (!client.isLive) return;
    const r = await client.requestJson<{
      saved: { name: string; probes?: string[] }[];
    }>('/api/dynamic/scripts');
    setSaved(r.saved || []);
  }

  useEffect(() => {
    void refreshSaved().catch(() => {});
  }, [client]);

  useEffect(() => {
    if (!draft) return;
    setCode(buildScriptFromDraft(draft));
    setTab('editor');
    setStatusInfo({
      kind: 'info',
      text: '已载入豆之助生成的 Frida 脚本，点击右上角“运行 Frida 脚本”即可直接注入目标进程！',
    });
    setErrMsg('');
  }, [draft]);

  async function startFridaServerNow() {
    if (!device) return;
    setStartingServer(true);
    setErrMsg('');
    setStatusInfo(null);
    try {
      const staged = fridaEnv?.fridaBinaryStaged === true;
      if (staged) {
        const rec = await client.invokeTool('framework.manage_frida_server', {
          deviceId: device,
          action: 'start',
        });
        if (!rec.ok) throw Error(rec.summary);
        const data = rec.data as { pid?: string; forwarded?: boolean };
        setStatusInfo({
          kind: 'ok',
          text: `frida-server 已启动（PID ${data.pid || '?'}，27042 端口${data.forwarded ? '已转发' : '待转发'}）`,
        });
      } else {
        const rec = await client.invokeTool('emulator.provision', {
          deviceId: device,
          component: 'frida',
        });
        if (!rec.ok) throw Error(rec.summary);
        const data = rec.data as { message?: string };
        setStatusInfo({
          kind: 'ok',
          text: data.message || 'Frida Server 已部署并启动',
        });
      }
      await refreshFridaEnv();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingServer(false);
    }
  }

  async function runTelemetry() {
    setRunning(true);
    setErrMsg('');
    setStatusInfo(null);
    try {
      if (!client.isLive) throw Error('请先连接本地 Rust 分析引擎');
      if (!device) throw Error('请先在顶部工具栏选择已连接的设备');
      if (!pkg) throw Error('请先在顶部输入目标应用包名');
      const res = await client.requestJson<RunScriptResponse>(
        '/api/dynamic/run-script',
        {
          method: 'POST',
          body: JSON.stringify({
            sessionId: session || undefined,
            deviceId: device,
            packageName: pkg,
            mode: injectMode,
            presetIds: selected,
            customScript: code.trim() || undefined,
            autoStartFrida: true,
          }),
        }
      );
      if (res.sessionId && onSessionUpdate) {
        onSessionUpdate({
          sessionId: res.sessionId,
          deviceId: res.deviceId,
          packageName: res.packageName,
          pid: res.pid,
          engine: res.engine,
          activeProbes: res.activeProbes || [],
          startedAt: res.startedAt,
        });
      }
      const probeCount = res.activeProbes?.length ?? selected.length;
      if (res.customScriptExecuted) {
        setStatusInfo({
          kind: 'ok',
          text: `Frida 脚本已实时注入运行（Frida ${res.fridaVersion || ''} · PID ${res.pid}），输出将实时流入“实时事件流”标签页！`,
        });
        await refreshFridaEnv();
      } else {
        setStatusInfo({
          kind: 'info',
          text: `已启用 ${probeCount} 项动态探针（引擎：${res.engine} · PID ${res.pid}）。${
            res.warning || '请先点击“启动 frida-server”后再运行自定义 JS 脚本。'
          }`,
        });
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  async function savePresetGroup() {
    setErrMsg('');
    setStatusInfo(null);
    try {
      const trimmed = scriptName.trim();
      if (!trimmed || !/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
        throw Error('组合名称仅支持字母、数字、下划线或连字符');
      }
      if (!selected.length) {
        throw Error('请先在“内置探针库”勾选至少一项遥测预设');
      }
      await client.requestJson('/api/dynamic/scripts', {
        method: 'PUT',
        body: JSON.stringify({
          name: trimmed,
          probes: selected,
        }),
      });
      await refreshSaved();
      setStatusInfo({ kind: 'ok', text: `已保存预设组合 "${trimmed}"（含 ${selected.length} 项探针）` });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="d-panel probe-studio">
      {/* Top Studio Header Bar */}
      <div className="d-bar">
        <div className="seg-tabs compact">
          {(
            [
              ['editor', 'Frida 脚本', Code2],
              ['library', `内置探针库 (${selected.length})`, FileCode2],
              ['events', '实时事件流', Activity],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              type="button"
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div className="seg-tabs compact" title="目标进程附着方式（Spawn 会在未运行时拉起应用）">
            <button
              type="button"
              aria-pressed={injectMode === 'attach'}
              onClick={() => setInjectMode('attach')}
            >
              Attach 附加
            </button>
            <button
              type="button"
              aria-pressed={injectMode === 'spawn'}
              onClick={() => setInjectMode('spawn')}
            >
              Spawn 拉起
            </button>
          </div>
          <button
            type="button"
            className="ui-btn sm success"
            disabled={running || !device || !pkg}
            onClick={() => void runTelemetry()}
          >
            <Play size={12} />
            {running ? '注入中…' : '运行 Frida 脚本'}
          </button>
        </div>
      </div>

      {/* Live Frida Environment Diagnostics Strip */}
      {hasRealDevice && fridaEnv && (
        <div className="doctor-strip">
          <span className={`doctor-pill ${fridaEnv.fridaPid ? 'ok' : 'warn'}`}>
            {fridaEnv.fridaPid
              ? `frida-server 运行中 (PID ${fridaEnv.fridaPid})`
              : fridaEnv.fridaBinaryStaged
                ? 'frida-server 已部署但未启动'
                : '设备未启动 frida-server'}
          </span>
          {!fridaEnv.fridaPid && (
            <button
              type="button"
              className="ui-btn sm primary"
              disabled={startingServer}
              onClick={() => void startFridaServerNow()}
            >
              <Zap size={11} />
              {startingServer
                ? '正在启动…'
                : fridaEnv.fridaBinaryStaged
                  ? '一键启动 frida-server'
                  : '一键部署并启动 Frida'}
            </button>
          )}
          {fridaEnv.hostFridaVersion !== undefined && (
            <span
              className={`doctor-pill ${fridaEnv.hostFridaVersion ? 'ok' : 'warn'}`}
              title={fridaEnv.hostFridaPath || ''}
            >
              {fridaEnv.hostFridaVersion
                ? `本机 Frida v${fridaEnv.hostFridaVersion}${fridaEnv.customJsExecution ? ' · 实时执行就绪' : ''}`
                : '本机未检测到 python frida'}
            </span>
          )}
          {fridaEnv.adbForward27042 !== undefined && fridaEnv.adbForward27042 !== null && (
            <span className={`doctor-pill ${fridaEnv.adbForward27042 ? 'ok' : ''}`}>
              {fridaEnv.adbForward27042 ? 'ADB 27042 转发 ✓' : '27042 未转发'}
            </span>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 5 }}>
            {pkg && (
              <button
                type="button"
                className="ui-btn sm"
                title="复制在本机终端执行的 Frida 命令（请先将脚本保存为 script.js）"
                onClick={() => {
                  const cmd =
                    injectMode === 'spawn'
                      ? `frida -D ${device} -f ${pkg} -l script.js`
                      : `frida -D ${device} -n ${pkg} -l script.js`;
                  void navigator.clipboard.writeText(cmd);
                  setCopiedCmd(true);
                  window.setTimeout(() => setCopiedCmd(false), 1600);
                }}
              >
                {copiedCmd ? <Check size={11} /> : <Terminal size={11} />}
                {copiedCmd ? '已复制命令' : '复制 Frida CLI 命令'}
              </button>
            )}
            <button
              type="button"
              className="ui-btn sm icon-only"
              title="刷新 Frida 运行环境状态"
              onClick={() => void refreshFridaEnv()}
            >
              <RefreshCw size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Draft Notification Banner from AI / Static Codex / ELF */}
      {draft && (
        <div className="probe-draft-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <Sparkles size={14} style={{ color: 'var(--purple)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 12 }}>
                豆之助观测方案 · {String(draft.symbol || draft.className || '目标方法')}
              </strong>
              {(draft.summary || draft.explanation) ? (
                <div style={{ fontSize: 11, color: 'var(--dim)' }}>
                  {String(draft.summary || draft.explanation)}
                </div>
              ) : null}
            </div>
          </div>
          {!session && onQuickAttach && (
            <button type="button" className="ui-btn sm primary" onClick={onQuickAttach}>
              <Zap size={12} /> 附加目标进程
            </button>
          )}
        </div>
      )}

      {errMsg && (
        <div className="ui-alert" role="alert">
          <span>{errMsg}</span>
        </div>
      )}
      {statusInfo && (
        <div className={`ui-alert ${statusInfo.kind}`} role="status">
          <span>{statusInfo.text}</span>
        </div>
      )}

      {/* TAB 1: Script Draft Editor */}
      {tab === 'editor' && (
        <>
          <div className="d-bar-sub">
            <input
              className="ui-input"
              style={{ width: 145, height: 26 }}
              placeholder="预设组合名…"
              value={scriptName}
              onChange={(e) => setScriptName(e.target.value)}
            />
            <button
              type="button"
              className="ui-btn sm"
              disabled={!client.isLive}
              onClick={() => void savePresetGroup()}
              title="将当前勾选的内置探针组合保存到脚本目录"
            >
              <Save size={12} /> 保存预设组合
            </button>
            <button
              type="button"
              className="ui-btn sm"
              onClick={() => {
                void navigator.clipboard.writeText(code);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? '已复制' : '复制脚本'}
            </button>
            {saved.length > 0 && (
              <select
                className="ui-select"
                style={{ height: 26, maxWidth: 150 }}
                aria-label="读取已保存组合"
                defaultValue=""
                onChange={(e) => {
                  const found = saved.find((v) => v.name === e.target.value);
                  if (found) {
                    setScriptName(found.name);
                    if (found.probes) setSelected(found.probes);
                  }
                }}
              >
                <option value="">读取已保存组合…</option>
                {saved.map((x) => (
                  <option key={x.name} value={x.name}>
                    {x.name}
                  </option>
                ))}
              </select>
            )}
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {TEMPLATES.map((tpl) => (
                <button
                  type="button"
                  key={tpl.label}
                  className="ui-btn sm ghost"
                  onClick={() => setCode(tpl.code)}
                >
                  + {tpl.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            className="ui-code-editor"
            aria-label="Frida JavaScript 脚本草稿编辑器"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </>
      )}

      {/* TAB 2: Built-in Probe Library */}
      {tab === 'library' && (
        <div className="probe-card-grid">
          {probes.map((p) => {
            const isChecked = selected.includes(p.id);
            return (
              <div className={`probe-card ${isChecked ? 'checked' : ''}`} key={p.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, p.id]
                          : selected.filter((id) => id !== p.id)
                      )
                    }
                  />
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong>{p.name}</strong>
                      <span className="ui-badge">{p.category}</span>
                    </div>
                    <small>{p.description}</small>
                  </div>
                </label>
                <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="ui-btn sm"
                    onClick={() => {
                      setPreviewTitle(p.name);
                      setPreviewCode(p.scriptPreview);
                    }}
                  >
                    <Eye size={12} /> 预览参考代码
                  </button>
                  <button
                    type="button"
                    className="ui-btn sm primary"
                    onClick={() => {
                      setCode(p.scriptPreview);
                      setTab('editor');
                    }}
                  >
                    载入编辑器
                  </button>
                </div>
              </div>
            );
          })}
          {previewCode && (
            <div style={{ marginTop: 8 }}>
              <SyntaxCodeView
                language="js"
                code={previewCode}
                title={`探针参考代码 · ${previewTitle}`}
                maxHeightClass="max-h-[240px]"
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Real-time Event Stream */}
      {tab === 'events' && (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {children}
        </div>
      )}
    </section>
  );
}
