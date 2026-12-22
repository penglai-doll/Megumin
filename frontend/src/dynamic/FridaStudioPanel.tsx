import { useDraft } from '../dock/workspaceMemory';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  MoreHorizontal,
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

const DEFAULT_SCRIPT = `// 直接点击右上角“运行脚本”即可实时注入并查看输出（支持 Frida 16 & 17）
Java.perform(function () {
  console.log('[Megumin] Java Runtime attached');
  send({ category: 'lifecycle', title: 'Frida 脚本已就绪', message: 'Java Runtime attached' });
});
`;

const TEMPLATES: { label: string; code: string }[] = [
  {
    label: 'Java Hook',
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
    label: '加密算法',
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
    label: 'SSL 抓包解绑',
    code: `// 通用 OkHttp / TrustManager 证书校验放行（适合测试抓包遇到 SSL Pinning 时使用）
Java.perform(function () {
  try {
    const X509TrustManager = Java.use('javax.net.ssl.X509TrustManager');
    const SSLContext = Java.use('javax.net.ssl.SSLContext');
    const TrustAll = Java.registerClass({
      name: 'io.megumin.TrustAllManager',
      implements: [X509TrustManager],
      methods: {
        checkClientTrusted(chain, authType) {},
        checkServerTrusted(chain, authType) {},
        getAcceptedIssuers() { return []; },
      },
    });
    const init = SSLContext.init.overload('[Ljavax.net.ssl.KeyManager;', '[Ljavax.net.ssl.TrustManager;', 'java.security.SecureRandom');
    init.implementation = function (km, tm, sr) {
      send({ category: 'network', title: 'SSLContext.init bypassed' });
      return init.call(this, km, [TrustAll.$new()], sr);
    };
  } catch (e) {
    console.log('SSLContext hook skipped: ' + e);
  }
  try {
    const Pinner = Java.use('okhttp3.CertificatePinner');
    Pinner.check.overload('java.lang.String', 'java.util.List').implementation = function (host) {
      send({ category: 'network', title: 'OkHttp Pinning bypassed', host: host });
    };
  } catch (_) {}
});
`,
  },
  {
    label: 'Native 符号',
    code: `// 监听指定 .so 导出函数入参及返回值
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
  preset=false,
  probes,
  session,
  device,
  pkg,
  draft,
  eventCount = 0,
  onQuickAttach,
  onSessionUpdate,
  children,
}: {
  preset?:boolean;
  probes: ProbeTemplate[];
  session?: string;
  device?: string;
  pkg?: string;
  draft?: Record<string, unknown> | null;
  eventCount?: number;
  onQuickAttach?: () => void;
  onSessionUpdate?: (info: DynamicSessionInfo) => void;
  children: ReactNode;
}) {
  const { client } = usePrefs();
  const [tab, setTab] = useState<'editor' | 'events' | 'library'>('editor');
  const [injectMode, setInjectMode] = useState<'attach' | 'spawn'>('attach');
  const [selected, setSelected] = useState<string[]>([
    'probe.network',
    'probe.crypto',
  ]);
  const [scriptName, setScriptName] = useDraft('FridaStudioPanel.scriptName', 'default_audit');
  const [code, setCode] = useDraft('FridaStudioPanel.code', DEFAULT_SCRIPT);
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
  const [showMore, setShowMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [fridaEnv, setFridaEnv] = useState<{
    fridaPid?: string;
    fridaBinaryStaged?: boolean | null;
    hostFridaVersion?: string | null;
    customJsExecution?: boolean;
  } | null>(null);
  const [startingServer, setStartingServer] = useState(false);

  const hasRealDevice = !preset && Boolean(device) && !device?.startsWith('sim-');

  useEffect(() => {
    if (!showMore) return;
    const onDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setShowMore(false);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [showMore]);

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
      text: '已载入豆之助生成的 Frida 脚本，直接点击“运行脚本”即可注入。',
    });
    setErrMsg('');
  }, [draft]);

  async function startFridaServerNow() {
    if (!device || preset) return;
    setStartingServer(true);
    setErrMsg('');
    setStatusInfo(null);
    try {
      const staged = fridaEnv?.fridaBinaryStaged === true;
      const rec = staged
        ? await client.invokeTool('framework.manage_frida_server', {
            deviceId: device,
            action: 'start',
          })
        : await client.invokeTool('emulator.provision', {
            deviceId: device,
            component: 'frida',
          });
      if (!rec.ok) throw Error(rec.summary);
      setStatusInfo({ kind: 'ok', text: 'frida-server 已启动，可直接运行脚本！' });
      await refreshFridaEnv();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingServer(false);
    }
  }

  async function runTelemetry() {
    if(preset)return;
    setRunning(true);
    setErrMsg('');
    setStatusInfo(null);
    try {
      if (!client.isLive) throw Error('请先连接本地分析引擎');
      if (!device) throw Error('请先选择或启动设备');
      if (!pkg) throw Error('请先在顶部填写或选择目标应用包名');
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
      if (res.customScriptExecuted) {
        setStatusInfo({
          kind: 'ok',
          text: `Frida 脚本已注入运行（PID ${res.pid}），输出正在流入“实时输出”。`,
        });
        await refreshFridaEnv();
      } else {
        setStatusInfo({
          kind: 'info',
          text: res.warning || `已启用内置探针（PID ${res.pid}）。`,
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
      const trimmed = scriptName.trim() || 'default_audit';
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
        throw Error('组合名称仅支持字母、数字、下划线或连字符');
      }
      await client.requestJson('/api/dynamic/scripts', {
        method: 'PUT',
        body: JSON.stringify({ name: trimmed, probes: selected }),
      });
      await refreshSaved();
      setShowMore(false);
      setStatusInfo({ kind: 'ok', text: `已保存组合 "${trimmed}"` });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="d-panel probe-studio">
      {preset && <p className="ui-alert info">普通沙箱未随包提供 Frida。可查看或编辑草稿，运行不可用。</p>}
      <div className="d-bar">
        <div className="seg-tabs compact">
          {(
            [
              ['editor', '脚本', Code2],
              ['events', `实时输出${eventCount ? ` (${eventCount})` : ''}`, Activity],
              ['library', '内置探针', FileCode2],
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
          <div className="seg-tabs compact" title="Attach 附加到已运行应用；Spawn 重新拉起应用">
            <button
              type="button"
              aria-pressed={injectMode === 'attach'}
              onClick={() => setInjectMode('attach')}
            >
              Attach
            </button>
            <button
              type="button"
              aria-pressed={injectMode === 'spawn'}
              onClick={() => setInjectMode('spawn')}
            >
              Spawn
            </button>
          </div>
          <button
            type="button"
            className="ui-btn sm success"
            disabled={preset || running || !device || !pkg}
            onClick={() => void runTelemetry()}
          >
            <Play size={12} />
            {running ? '注入中…' : '运行脚本'}
          </button>
        </div>
      </div>

      {/* Show a single helpful banner ONLY if frida-server is stopped */}
      {hasRealDevice && fridaEnv && !fridaEnv.fridaPid && (
        <div className="ui-alert info" style={{ margin: '6px 10px 0', alignItems: 'center' }}>
          <span>当前设备尚未启动 frida-server（直接点击“运行脚本”也会尝试自动启动）</span>
          <button
            type="button"
            className="ui-btn sm primary"
            disabled={startingServer}
            onClick={() => void startFridaServerNow()}
          >
            <Zap size={11} />
            {startingServer ? '启动中…' : '一键启动 Frida'}
          </button>
        </div>
      )}

      {draft && (
        <div className="probe-draft-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <Sparkles size={14} style={{ color: 'var(--purple)', flexShrink: 0 }} />
            <strong style={{ fontSize: 12 }}>
              豆之助生成 · {String(draft.symbol || draft.className || '目标方法')}
            </strong>
          </div>
          {!session && onQuickAttach && (
            <button type="button" className="ui-btn sm primary" onClick={onQuickAttach}>
              <Zap size={12} /> 附加进程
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

      {/* TAB 1: Script Editor */}
      {tab === 'editor' && (
        <>
          <div className="d-bar-sub" style={{ gap: 5, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: 'var(--dim)' }}>常用模板：</span>
            {TEMPLATES.map((tpl) => (
              <button
                type="button"
                key={tpl.label}
                className="ui-btn sm ghost"
                onClick={() => setCode(tpl.code)}
              >
                {tpl.label}
              </button>
            ))}

            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5 }}>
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
                {copied ? '已复制' : '复制'}
              </button>

              <div className="dock-menu-anchor" ref={moreRef}>
                <button
                  type="button"
                  className="ui-btn sm icon-only"
                  title="更多脚本选项"
                  onClick={() => setShowMore((v) => !v)}
                >
                  <MoreHorizontal size={13} />
                </button>
                {showMore && (
                  <div className="dock-menu align-right" style={{ minWidth: 210, padding: 8 }}>
                    {pkg && device && (
                      <button
                        type="button"
                        onClick={() => {
                          const cmd =
                            injectMode === 'spawn'
                              ? `frida -D ${device} -f ${pkg} -l script.js`
                              : `frida -D ${device} -n ${pkg} -l script.js`;
                          void navigator.clipboard.writeText(cmd);
                          setShowMore(false);
                          setStatusInfo({ kind: 'ok', text: '已复制终端 Frida CLI 命令' });
                        }}
                      >
                        <Terminal size={12} /> 复制 Frida CLI 命令
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowMore(false);
                        void refreshFridaEnv();
                      }}
                    >
                      <RefreshCw size={12} /> 刷新 Frida 环境状态
                    </button>
                    <div className="menu-group-label">保存 / 读取探针组合</div>
                    <div style={{ display: 'flex', gap: 4, padding: '4px 6px' }}>
                      <input
                        className="ui-input"
                        style={{ flex: 1, height: 24, fontSize: 11.5 }}
                        placeholder="组合名…"
                        value={scriptName}
                        onChange={(e) => setScriptName(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ui-btn sm primary"
                        onClick={() => void savePresetGroup()}
                      >
                        <Save size={11} />
                      </button>
                    </div>
                    {saved.map((x) => (
                      <button
                        type="button"
                        key={x.name}
                        onClick={() => {
                          setScriptName(x.name);
                          if (x.probes) setSelected(x.probes);
                          setShowMore(false);
                        }}
                      >
                        <span>读取：{x.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          <textarea
            className="ui-code-editor"
            aria-label="Frida JavaScript 脚本编辑器"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </>
      )}

      {/* TAB 2: Live Output Events */}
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

      {/* TAB 3: Built-in Probe Library */}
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
                    <Eye size={12} /> 预览
                  </button>
                  <button
                    type="button"
                    className="ui-btn sm primary"
                    onClick={() => {
                      setCode(p.scriptPreview);
                      setTab('editor');
                    }}
                  >
                    载入脚本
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
    </section>
  );
}
