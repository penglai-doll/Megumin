import { exportArtifact } from '../api/exportArtifact';
import { FlowInspector, type FlowDetail } from '../components/FlowInspector';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Filter,
  Link2,
  Network,
  PanelLeft,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  SquareTerminal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { DockWorkbench } from '../dock/DockWorkbench';
import { type PanelKind, type DockHandle } from '../dock/panelRegistry';
import { EmulatorScreenPanel } from '../dynamic/EmulatorScreenPanel';
import { DynamicFeatureHub, features } from '../dynamic/DynamicFeatureHub';
import { LogcatStudioPanel } from '../dynamic/LogcatStudioPanel';
import { StorageInspectorPanel } from '../dynamic/StorageInspectorPanel';
import { MemoryModulePanel } from '../dynamic/MemoryModulePanel';
import { MagiskLsposedPanel } from '../dynamic/MagiskLsposedPanel';
import {
  RuntimeTimelinePanel,
  type TimelinePoint,
} from '../dynamic/RuntimeTimelinePanel';
import { FridaStudioPanel } from '../dynamic/FridaStudioPanel';
import {
  TrafficStudioPanel,
  type FlowSelection,
} from '../dynamic/TrafficStudioPanel';
import type { WorkspaceSnapshot } from '../types/protocol';
import { usePrefs } from '../settings';
import { VirtualList } from '../components/VirtualList';
import { SourceComparePanel } from '../dynamic/SourceComparePanel';
import type {
  ClassDetail,
  DynamicDevice,
  DynamicEvent,
  DynamicSessionInfo,
  ProcessInfo,
  ProbeTemplate,
} from '../types/protocol';

const ElfDecompilerPanel = lazy(() =>
  import('./ElfDecompilerPanel').then((m) => ({
    default: m.ElfDecompilerPanel,
  }))
);
const AdbTerminalPanel = lazy(() =>
  import('../dynamic/AdbTerminalPanel').then((m) => ({
    default: m.AdbTerminalPanel,
  }))
);

type Flow = {
  id: string;
  method: string;
  url: string;
  status: number;
  host: string;
  path: string;
  mime: string;
  protocol: string;
  waitMs?: number;
};

type Link = {
  flowId: string;
  eventId: string;
  className?: string;
  line?: number;
  locationKind?: 'methodDeclaration' | 'dexInstruction';
};

interface Props {
  workspaceId: string;
  workspace: WorkspaceSnapshot;
  pkg: string;
  devices: DynamicDevice[];
  processes: ProcessInfo[];
  probes: ProbeTemplate[];
  session: DynamicSessionInfo | null;
  events: DynamicEvent[];
  selectedDevice: string;
  selectDevice: (s: string) => void;
  refresh: () => void;
  setSession: (s: DynamicSessionInfo | null) => void;
  draft: Record<string, unknown> | null;
  source: ClassDetail | null;
  jump: (c: string, l?: number) => void;
  ask: (s: string) => void;
}

function methodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'info';
    case 'POST':
      return 'ok';
    case 'PUT':
    case 'PATCH':
      return 'warn';
    case 'DELETE':
      return 'danger';
    default:
      return '';
  }
}

function statusBadgeClass(status: number): string {
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400 && status < 500) return 'warn';
  if (status >= 500) return 'danger';
  return '';
}

export function DynamicWorkbench(p: Props) {
  const dock = useRef<DockHandle | null>(null);
  const { client, settings, load } = usePrefs();
  const [pkg, choose] = useState(p.pkg);
  const [couple, synergy] = useState(false);
  const [configure, auto] = useState(true);
  const [coSession, setCo] = useState('');
  const [hosts, setHosts] = useState('');
  const [showHostConfig, setShowHostConfig] = useState(false);
  const [showHostTree, setShowHostTree] = useState(true);
  const [port, setPort] = useState<number | null>(null);
  const [flows, traffic] = useState<Flow[]>([]);
  const [links, correlate] = useState<Link[]>([]);
  const [selected, select] = useState('');
  const [selectedEvent, event] = useState('');
  const [detail, setDetail] = useState<FlowDetail | null>(null);
  const [query, filter] = useState('');
  const [selectedHost, selectHost] = useState<FlowSelection>({ host: '' });
  const [filters, setFilters] = useState({ method: '', status: '', mime: '' });
  const [observed, addObservation] = useState<TimelinePoint[]>([]);
  const [busy, working] = useState(false);
  const [error, notice] = useState('');
  const [statusBanner, setStatusBanner] = useState('');
  const [setupResult, setSetupResult] = useState<{
    deviceId: string;
    steps: { id: string; label: string; ok: boolean; skipped?: boolean; detail: string }[];
  } | null>(null);
  const setupPopoverRef = useRef<HTMLDivElement>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [source, showSource] = useState(p.source);
  const [sourceLine, showLine] = useState<number | undefined>();
  const [localDraft, setLocalDraft] = useState<Record<string, unknown> | null>(
    p.draft
  );

  // Dismiss setup checklist popover on click outside, Escape, or window blur
  useEffect(() => {
    if (!setupResult) return;
    const onPointerDown = (e: PointerEvent) => {
      if (setupPopoverRef.current && !setupPopoverRef.current.contains(e.target as Node)) {
        setSetupResult(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSetupResult(null);
    };
    const onBlur = () => setSetupResult(null);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [setupResult]);

  useEffect(() => {
    setLocalDraft(p.draft);
  }, [p.draft]);

  const invoke = useCallback(
    async <T,>(id: string, args: Record<string, unknown> = {}) => {
      if (!client.isLive) throw Error('请连接本地分析引擎');
      const rec = await client.invokeTool(id, args);
      if (!rec.ok) throw Error(rec.summary);
      return rec.data as T;
    },
    [client]
  );

  useEffect(() => {
    if (localDraft) {
      const timer = setTimeout(
        () => dock.current?.open('probe', undefined, true),
        0
      );
      return () => clearTimeout(timer);
    }
  }, [localDraft]);

  const run = async (fn: () => Promise<unknown>) => {
    working(true);
    notice('');
    try {
      await fn();
    } catch (e) {
      notice(e instanceof Error ? e.message : String(e));
    } finally {
      working(false);
    }
  };

  const snapshot = useCallback(async () => {
    if (!client.isLive) return;
    const [status, f, l] = await Promise.all([
      invoke<{ active: boolean; port: number }>('traffic.status'),
      invoke<Flow[]>('traffic.list_flows'),
      invoke<Link[]>('synergy.correlate_flow'),
    ]);
    setPort(status.active ? status.port : null);
    traffic(f || []);
    correlate(l || []);
  }, [client, invoke]);

  useEffect(() => {
    void snapshot().catch((e) =>
      notice(e instanceof Error ? e.message : String(e))
    );
    if (!client.isLive) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = client.connectWebSocket((e) => {
      const value = e.payload as Record<string, unknown>;
      if (
        value?.workspaceId === p.workspaceId &&
        (e.type === 'sysmon.storage' || e.type === 'sysmon.logcat')
      ) {
        const points: TimelinePoint[] =
          e.type === 'sysmon.storage'
            ? [
                {
                  id: 'storage/' + value.timestamp + '/' + value.name,
                  time: String(value.timestamp),
                  lane: '存储变更',
                  label: String(value.name) + ' · ' + value.changed + ' 项',
                  value,
                },
              ]
            : (
                (value.records || []) as {
                  time: string;
                  timestamp: string;
                  level: string;
                  tag: string;
                  message: string;
                  pid: string;
                  tid: string;
                }[]
              )
                .filter(
                  (r) =>
                    ['W', 'E', 'F'].includes(r.level) &&
                    Number.isFinite(Date.parse(r.timestamp))
                )
                .map((r) => ({
                  id: [value.sessionId, r.time, r.pid, r.tid, r.message].join(
                    '/'
                  ),
                  time: r.timestamp,
                  lane: 'Logcat 告警',
                  label: r.tag + ' · ' + r.message,
                  value: r,
                }));
        if (points.length)
          addObservation((old) =>
            Array.from(
              new Map([...old, ...points].map((v) => [v.id, v])).values()
            ).slice(-1500)
          );
      }
      if (e.type === 'traffic.flow' || e.type === 'synergy.correlated') {
        if (!timer)
          timer = setTimeout(() => {
            timer = undefined;
            void snapshot().catch((err) =>
              notice(err instanceof Error ? err.message : String(err))
            );
          }, 100);
      }
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [client, p.workspaceId, snapshot]);

  useEffect(() => {
    choose(p.pkg);
    showSource(p.source);
  }, [p.pkg, p.source]);

  async function selectFlow(id: string) {
    select(id);
    const d = await invoke<FlowDetail>('traffic.get_flow', { id });
    setDetail(d);
    const link = links.find((l) => l.flowId === id);
    if (link) {
      event(link.eventId);
      if (link.className) {
        showSource(await client.getClassDetail(link.className));
        showLine(link.line);
      }
    }
  }

  async function control() {
    if (p.session) {
      if (coSession === p.session.sessionId) {
        await invoke('synergy.stop', { sessionId: coSession });
        setCo('');
      } else {
        await client.detachDynamic(p.session.sessionId);
      }
      p.setSession(null);
      await snapshot();
      return;
    }
    if (!p.selectedDevice) throw Error('请先选择已连接的 Android 设备');
    if (!pkg) throw Error('请先输入目标应用包名');
    if (couple) {
      const r = await invoke<{ session: DynamicSessionInfo }>(
        'synergy.attach_with_traffic',
        {
          deviceId: p.selectedDevice,
          packageName: pkg,
          testHosts: hosts.split(/[,\s]+/).filter(Boolean),
          autoConfigureAdbProxy: configure,
        }
      );
      p.setSession(r.session);
      setCo(r.session.sessionId);
      await snapshot();
    } else {
      p.setSession(await client.attachDynamic(p.selectedDevice, pkg));
    }
  }

  async function setProxy() {
    if (port) {
      await invoke('traffic.stop_proxy');
    } else {
      await invoke('traffic.start_proxy', {
        port: settings.runtime.proxyPort,
        deviceId: p.selectedDevice,
        testHosts: hosts.split(/[,\s]+/).filter(Boolean),
        autoConfigureAdbProxy: configure,
        sessionId: p.session?.sessionId || '',
      });
    }
    await snapshot();
  }

  const quickAttach = () => void run(control);

  const eventList = (
    <VirtualList
      rows={p.events}
      label="探针事件"
      render={(e) => (
        <button
          type="button"
          className={'tree-row ' + (e.id === selectedEvent ? 'selected' : '')}
          onClick={() => {
            event(e.id);
            const match = links.find((v) => v.eventId === e.id);
            if (match) void run(() => selectFlow(match.flowId));
          }}
        >
          <span className="ui-badge">{e.category}</span>
          <span style={{ color: 'var(--dim)', fontFamily: 'var(--font-mono)', flex: 'none' }}>
            {e.timestamp.split('T').pop()?.slice(0, 12)}
          </span>
          <span>{e.title}</span>
        </button>
      )}
    />
  );

  const sourceLink = links.find(
    (link) => link.flowId === selected && link.className
  );
  const activeEvent = p.events.find((e) => e.id === selectedEvent);

  const filteredFlows = flows.filter((f) => {
    if (selectedHost.host) {
      if (f.host !== selectedHost.host) return false;
      if (selectedHost.path && ((f.path || '/').split('?')[0] || '/') !== selectedHost.path) {
        return false;
      }
    }
    if (query.trim() && !(f.url || '').toLowerCase().includes(query.trim().toLowerCase())) {
      return false;
    }
    if (filters.method && f.method.toUpperCase() !== filters.method.toUpperCase()) {
      return false;
    }
    if (filters.status) {
      if (filters.status.endsWith('xx')) {
        const prefix = filters.status[0];
        if (!String(f.status).startsWith(prefix)) return false;
      } else if (String(f.status) !== filters.status) {
        return false;
      }
    }
    if (filters.mime && !(f.mime || '').toLowerCase().includes(filters.mime.toLowerCase())) {
      return false;
    }
    return true;
  });

  function view(
    kind: PanelKind,
    target: string | undefined,
    changeTarget: (name: string) => void
  ): ReactNode {
    switch (kind) {
      case 'source':
        return (
          <SourceComparePanel
            classes={p.workspace.classes}
            target={target}
            changeTarget={changeTarget}
            linked={source}
            linkedLine={sourceLine}
          />
        );
      case 'timeline':
        return (
          <RuntimeTimelinePanel
            components={p.workspace.manifest.components}
            onComponent={(name) => {
              const cls = name.startsWith('.')
                ? p.pkg + name
                : name.includes('.')
                  ? name
                  : p.pkg + '.' + name;
              if (p.workspace.classes.some((c) => c.className === cls))
                p.jump(cls);
              else notice('当前 DEX 未定义此组件的类');
            }}
            events={p.events}
            flows={flows}
            observations={observed}
            session={p.session?.sessionId}
            onFlow={(id) => {
              dock.current?.open('traffic', undefined, true);
              void run(() => selectFlow(id));
            }}
            onEvent={(e) => {
              event(e.id);
              if (e.className) p.jump(e.className);
            }}
          />
        );
      case 'screen':
        return (
          <EmulatorScreenPanel
            device={p.selectedDevice}
            devices={p.devices}
            workspace={p.workspaceId}
            pkg={pkg}
            choose={p.selectDevice}
            refresh={p.refresh}
          />
        );
      case 'hub':
        return (
          <DynamicFeatureHub
            simple={settings.appearance.experience === 'simple'}
            open={(k) =>
              dock.current?.open(
                k,
                k === 'source'
                  ? source?.className || p.workspace.classes[0]?.className
                  : undefined
              )
            }
          />
        );
      case 'terminal':
        return (
          <Suspense fallback={<p className="empty-pane">正在打开 ADB 终端…</p>}>
            <AdbTerminalPanel device={p.selectedDevice} />
          </Suspense>
        );
      case 'logs':
        return (
          <LogcatStudioPanel
            key={p.session?.sessionId}
            session={p.session?.sessionId}
            pkg={pkg}
            onQuickAttach={quickAttach}
            jump={p.jump}
          />
        );
      case 'storage':
        return (
          <StorageInspectorPanel
            key={p.session?.sessionId}
            session={p.session?.sessionId}
            pkg={pkg}
            onQuickAttach={quickAttach}
          />
        );
      case 'modules':
        return (
          <MemoryModulePanel
            key={p.session?.sessionId}
            session={p.session?.sessionId}
            pkg={pkg}
            onQuickAttach={quickAttach}
            openElf={(v) => {
              const file = p.workspace.nativeLibs.find((l) =>
                v.endsWith('/' + l.name)
              );
              if (file) dock.current?.open('elf', file.path, true);
              else notice('当前 APK 中没有该原生库');
            }}
          />
        );
      case 'elf':
        return (
          <Suspense fallback={<p className="empty-pane">正在读取原生库…</p>}>
            <ElfDecompilerPanel
              workspace={p.workspace}
              initialPath={target}
              onClass={p.jump}
              onPlan={(v) => {
                setLocalDraft(v);
                dock.current?.open('probe', undefined, true);
              }}
            />
          </Suspense>
        );
      case 'frameworks':
        return (
          <MagiskLsposedPanel
            key={p.selectedDevice}
            device={p.selectedDevice}
            pkg={pkg}
          />
        );
      case 'probe':
        return (
          <FridaStudioPanel
            probes={p.probes}
            session={p.session?.sessionId}
            device={p.selectedDevice}
            pkg={pkg}
            draft={localDraft}
            onQuickAttach={quickAttach}
            onSessionUpdate={(info) => p.setSession(info)}
          >
            {p.events.length === 0 ? (
              <div className="ui-empty">
                <div className="ui-empty-icon">
                  <Radio size={20} />
                </div>
                <strong>等待实时探针事件</strong>
                <p>在“脚本编辑器”或“内置探针库”中点击运行后，来自目标进程的调用追踪、网络与加密回调事件会实时显示在这里。</p>
              </div>
            ) : (
              eventList
            )}
            {activeEvent && (
              <pre className="flow-detail">
                {JSON.stringify(activeEvent.payload, null, 2)}
              </pre>
            )}
          </FridaStudioPanel>
        );
      case 'traffic':
        return (
          <TrafficStudioPanel
            flows={flows}
            selected={selectedHost}
            select={selectHost}
            showSidebar={showHostTree}
          >
            {/* Traffic Primary Action Bar */}
            <div className="d-bar">
              <button
                type="button"
                className="ui-btn sm icon-only"
                aria-pressed={showHostTree}
                title="显示 / 隐藏左侧域名树"
                onClick={() => setShowHostTree((v) => !v)}
              >
                <PanelLeft size={13} />
              </button>

              <button
                type="button"
                className={`ui-btn sm ${port ? 'danger' : 'success'}`}
                disabled={busy}
                onClick={() => void run(setProxy)}
              >
                {port ? <Square size={11} /> : <Play size={12} />}
                {port ? '停止抓包' : '开启抓包'}
              </button>

              {port ? (
                <span className="ui-badge ok">● 127.0.0.1:{port}</span>
              ) : (
                <span className="ui-badge">代理未启动 (:{settings.runtime.proxyPort})</span>
              )}

              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={showHostConfig}
                onClick={() => setShowHostConfig((v) => !v)}
                title="设置域名过滤白名单（留空默认捕获全部流量）"
              >
                <Filter size={12} /> 代理作用域
              </button>

              <div style={{ marginLeft: 'auto', display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ui-btn sm primary"
                  disabled={busy || !p.selectedDevice || p.selectedDevice.startsWith('sim-')}
                  title="将抓包 CA 证书推送到当前 Android 设备并引导导入"
                  onClick={() =>
                    void run(async () => {
                      const r = await invoke<{ message?: string; copied?: string }>(
                        'traffic.install_ca_device',
                        { deviceId: p.selectedDevice }
                      );
                      setStatusBanner(
                        r.message ||
                          (r.copied
                            ? `CA 证书已推送至 ${r.copied}，请在设备安全设置中完成安装。`
                            : 'CA 证书已导入设备。')
                      );
                    })
                  }
                >
                  <ShieldCheck size={12} /> 导入 CA 到设备
                </button>
                <button
                  type="button"
                  className="ui-btn sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const v = await invoke<{ pem: string }>('traffic.export_ca');
                      await exportArtifact(
                        'megumin-test-ca.pem',
                        v.pem,
                        'application/x-pem-file'
                      );
                    })
                  }
                >
                  <Download size={12} /> 导出 CA
                </button>
                <button
                  type="button"
                  className="ui-btn sm"
                  disabled={busy || flows.length === 0}
                  onClick={() =>
                    void run(async () =>
                      exportArtifact(
                        'megumin.har',
                        JSON.stringify(
                          await invoke('traffic.export_har'),
                          null,
                          2
                        )
                      )
                    )
                  }
                >
                  <Download size={12} /> 导出 HAR
                </button>
              </div>
            </div>

            {statusBanner && (
              <div className="ui-alert ok" role="status" style={{ margin: '6px 10px 0' }}>
                <span>{statusBanner}</span>
                <button
                  type="button"
                  className="ui-btn sm ghost icon-only"
                  aria-label="关闭提示"
                  onClick={() => setStatusBanner('')}
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {showHostConfig && (
              <div className="d-bar-sub">
                <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>域名过滤范围：</span>
                <input
                  className="ui-input"
                  aria-label="域名过滤范围"
                  style={{ flex: 1, height: 25 }}
                  placeholder="留空默认捕获全部 HTTP/HTTPS 流量，或填入逗号分隔域名（如 api.example.com）"
                  value={hosts}
                  disabled={Boolean(port)}
                  onChange={(e) => setHosts(e.target.value)}
                />
              </div>
            )}

            {/* Compact Filter Strip */}
            <div className="d-bar-sub">
              <label className="ui-search-wrap" style={{ flex: 1, minWidth: 150, height: 26 }}>
                <Search size={12} />
                <input
                  aria-label="筛选主机或路径"
                  placeholder="搜索 URL / 域名 / 路径…"
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
              </label>

              <select
                className="ui-select"
                style={{ height: 26 }}
                aria-label="请求方法"
                value={filters.method}
                onChange={(e) =>
                  setFilters({ ...filters, method: e.target.value })
                }
              >
                <option value="">全部方法</option>
                {['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                className="ui-select"
                style={{ height: 26 }}
                aria-label="状态码"
                value={filters.status}
                onChange={(e) =>
                  setFilters({ ...filters, status: e.target.value })
                }
              >
                <option value="">全部状态</option>
                <option value="2xx">2xx 成功</option>
                <option value="3xx">3xx 重定向</option>
                <option value="4xx">4xx 客户端错</option>
                <option value="5xx">5xx 服务端错</option>
              </select>

              <div className="seg-tabs compact">
                {(
                  [
                    ['', '全部'],
                    ['json', 'JSON'],
                    ['html', 'HTML'],
                    ['javascript', 'JS'],
                    ['image', '图片'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    type="button"
                    key={label}
                    aria-pressed={filters.mime === val}
                    onClick={() => setFilters({ ...filters, mime: val })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {flows.length === 0 ? (
              <div className="ui-empty">
                <div className="ui-empty-icon">
                  <Network size={22} />
                </div>
                <strong>{port ? '正在监听 HTTP/HTTPS 请求…' : '网络抓包已就绪'}</strong>
                <p>
                  {port
                    ? `代理已在 127.0.0.1:${port} 运行，默认捕获全部代理流量。请在左侧模拟器中操作应用触发网络请求。`
                    : '一键启动内置本机代理并自动通过 ADB 配置设备 HTTP 代理，实时查看请求报文、JSON/Protobuf 解码与调用源码定位。'}
                </p>
                <div className="ui-steps">
                  <span><b>1</b> 点击“开启抓包”（保持顶部“自动配代理”开启即可自动配置 adb reverse 与设备代理）</span>
                  <span><b>2</b> 如需抓包 HTTPS 流量，点击右上角“导入 CA 到设备”并在设备安全设置中信任证书</span>
                  <span><b>3</b> 点击任意捕获请求即可检查报文、复制 cURL、重放或定位 Java 调用源码</span>
                </div>
                {!port && (
                  <button
                    type="button"
                    className="ui-btn success"
                    disabled={busy}
                    onClick={() => void run(setProxy)}
                  >
                    <Play size={13} /> 立即开启抓包
                  </button>
                )}
              </div>
            ) : filteredFlows.length === 0 ? (
              <div className="ui-empty">
                <div className="ui-empty-icon">
                  <Filter size={20} />
                </div>
                <strong>当前筛选条件下无匹配请求</strong>
                <p>已捕获 {flows.length} 条网络记录，但均被当前搜索词、域名或方法筛选条件隐藏。</p>
                <button
                  type="button"
                  className="ui-btn sm primary"
                  onClick={() => {
                    filter('');
                    selectHost({ host: '' });
                    setFilters({ method: '', status: '', mime: '' });
                  }}
                >
                  重置全部筛选
                </button>
              </div>
            ) : (
              <>
                <div className="flow-list-head">
                  <span>方法</span>
                  <span>状态</span>
                  <span>请求地址</span>
                  <span style={{ textAlign: 'right' }}>耗时</span>
                </div>
                <VirtualList
                  rows={filteredFlows}
                  label="抓包记录"
                  render={(f) => {
                    const hasLink = links.some((l) => l.flowId === f.id);
                    return (
                      <button
                        type="button"
                        className={
                          'flow-row raw-btn ' + (f.id === selected ? 'selected' : '')
                        }
                        onClick={() => void run(() => selectFlow(f.id))}
                      >
                        <span className={`ui-badge ${methodBadgeClass(f.method)}`}>
                          {f.method}
                        </span>
                        <span className={`ui-badge ${statusBadgeClass(f.status)}`}>
                          {f.status || '—'}
                        </span>
                        <span className="flow-url" title={f.url}>
                          {hasLink && (
                            <Link2
                              size={11}
                              style={{
                                display: 'inline',
                                marginRight: 5,
                                color: 'var(--accent)',
                              }}
                            />
                          )}
                          {f.url}
                        </span>
                        <span className="flow-ms">
                          {f.waitMs != null ? `${f.waitMs.toFixed(0)} ms` : '—'}
                        </span>
                        {f.waitMs != null && (
                          <i
                            className="flow-duration"
                            style={{
                              width: Math.min(72, 4 + Math.log1p(f.waitMs) * 9),
                            }}
                          />
                        )}
                      </button>
                    );
                  }}
                />
              </>
            )}

            {detail && (
              <>
                <div
                  className="d-bar"
                  style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}
                >
                  <button
                    type="button"
                    className="ui-btn sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const r = await invoke<{ command: string }>(
                          'traffic.export_curl',
                          { id: selected }
                        );
                        await navigator.clipboard.writeText(r.command);
                        setCopiedCurl(true);
                        window.setTimeout(() => setCopiedCurl(false), 1400);
                      })
                    }
                  >
                    {copiedCurl ? <Check size={12} /> : <Copy size={12} />}
                    {copiedCurl ? '已复制 cURL' : '复制 cURL'}
                  </button>

                  <button
                    type="button"
                    className="ui-btn sm"
                    disabled={busy || !['GET', 'HEAD'].includes(detail.method)}
                    onClick={() =>
                      void run(() => invoke('traffic.replay_flow', { id: selected }))
                    }
                  >
                    <RotateCw size={12} /> 重放请求
                  </button>

                  {sourceLink?.className && (
                    <button
                      type="button"
                      className="ui-btn sm primary"
                      onClick={() => {
                        const l = sourceLink;
                        p.jump(l.className!, l.line);
                      }}
                    >
                      <ArrowUpRight size={12} />
                      {sourceLink.locationKind === 'methodDeclaration'
                        ? '定位方法声明'
                        : sourceLink.locationKind === 'dexInstruction'
                          ? '定位调用指令'
                          : '定位关联源码'}
                    </button>
                  )}

                  <button
                    type="button"
                    className="ui-btn sm purple"
                    style={{ marginLeft: 'auto' }}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const evidence = settings.agent.includeContext
                          ? await invoke('ai.explain_traffic_flow', {
                              id: selected,
                            })
                          : { id: selected };
                        p.ask(
                          '请结合请求报文、已观察到的调用位置与引用，分析本次网络请求的业务含义、潜在安全风险与改进建议：' +
                            JSON.stringify(evidence).slice(0, 18000)
                        );
                      })
                    }
                  >
                    <Sparkles size={12} /> 豆之助分析请求
                  </button>
                </div>
                <FlowInspector key={detail.id} flow={detail} />
              </>
            )}
          </TrafficStudioPanel>
        );
      default:
        return null;
    }
  }

  return (
    <div className="dynamic-workbench">
      {/* Top Session & Device Control Toolbar */}
      <div className="d-bar">
        <Radio size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <strong style={{ fontSize: 13 }}>动态工作台</strong>

        {p.session && (
          <span className="ui-badge ok">
            ● PID {p.session.pid || '已附加'} · {p.session.engine}
          </span>
        )}

        {settings.agent.permissionMode === 'safeAudit' && (
          <button
            type="button"
            className="ui-btn sm warn"
            style={{ borderColor: 'var(--warn-border)', color: 'var(--warn)', background: 'var(--warn-bg)' }}
            onClick={() =>
              void run(async () => {
                await client.setPermissionMode('interactive');
                await load();
              })
            }
          >
            <Zap size={12} /> 切换交互调试权限
          </button>
        )}

        <select
          className="ui-select"
          style={{ height: 27, maxWidth: 210 }}
          aria-label="设备"
          value={p.selectedDevice}
          onChange={(e) => p.selectDevice(e.target.value)}
        >
          {!p.devices.length && <option value="">无可用设备</option>}
          {p.devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} ({d.id})
            </option>
          ))}
        </select>

        <button
          type="button"
          className="ui-btn sm icon-only"
          title="刷新已连接设备"
          onClick={p.refresh}
        >
          <RefreshCw size={13} />
        </button>

        <input
          list="running-apps"
          className="ui-input"
          style={{ width: 175, height: 27 }}
          placeholder="目标应用包名…"
          value={pkg}
          onChange={(e) => choose(e.target.value)}
        />
        <datalist id="running-apps">
          {p.processes.map((v) => (
            <option key={v.pid} value={v.name} />
          ))}
        </datalist>

        <button
          type="button"
          className={`ui-btn sm ${p.session ? 'danger' : 'primary'}`}
          disabled={busy || (!p.session && (!p.selectedDevice || !pkg))}
          onClick={() => void run(control)}
        >
          {p.session ? <Square size={11} /> : <Zap size={12} />}
          {p.session ? '断开进程' : '附加进程'}
        </button>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 11.5,
            color: 'var(--dim)',
            cursor: 'pointer',
          }}
          title="附加进程时自动联动开启网络抓包与调用源码关联"
        >
          <input
            type="checkbox"
            checked={couple}
            onChange={(e) => synergy(e.target.checked)}
          />
          协同抓包
        </label>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 11.5,
            color: 'var(--dim)',
            cursor: 'pointer',
          }}
          title="启动抓包时通过 adb shell settings 自动设置设备 HTTP 代理"
        >
          <input
            type="checkbox"
            checked={configure}
            onChange={(e) => auto(e.target.checked)}
          />
          自动配代理
        </label>

        <div className="dock-menu-anchor" style={{ marginLeft: 'auto' }} ref={setupPopoverRef}>
          <button
            type="button"
            className="ui-btn sm primary"
            disabled={busy || !p.selectedDevice || p.selectedDevice.startsWith('sim-')}
            title="一键检查并准备测试设备分析环境（CA 证书导入、调试组件与状态核检）"
            onClick={() =>
              void run(async () => {
                const res = await invoke<{
                  deviceId: string;
                  steps?: { id: string; label: string; ok: boolean; skipped?: boolean; detail: string }[];
                }>('emulator.setup_sandbox', { deviceId: p.selectedDevice });
                setSetupResult({
                  deviceId: res.deviceId || p.selectedDevice,
                  steps: res.steps || [],
                });
              })
            }
          >
            <Wrench size={12} /> 一键准备环境
          </button>

          {setupResult && (
            <div className="dock-menu align-right setup-popover" role="dialog" aria-label="环境准备结果">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px 8px', borderBottom: '1px solid var(--line)', marginBottom: 6 }}>
                <strong style={{ fontSize: 12 }}>环境准备 · {setupResult.deviceId}</strong>
                <button
                  type="button"
                  className="ui-btn sm ghost icon-only"
                  aria-label="关闭"
                  onClick={() => setSetupResult(null)}
                >
                  <X size={12} />
                </button>
              </div>
              {setupResult.steps.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {setupResult.steps.map((s) => (
                    <div key={s.id} className="setup-step-row">
                      <CheckCircle2
                        size={13}
                        style={{
                          color: s.ok ? 'var(--ok)' : s.skipped ? 'var(--dim)' : 'var(--warn)',
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {s.label}{' '}
                          <span className={`ui-badge ${s.ok ? 'ok' : s.skipped ? '' : 'warn'}`}>
                            {s.ok ? '就绪' : s.skipped ? '跳过' : '需手动'}
                          </span>
                        </div>
                        <small style={{ color: 'var(--dim)', display: 'block', marginTop: 2, lineHeight: 1.4 }}>
                          {s.detail}
                        </small>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <small style={{ color: 'var(--dim)', padding: 6 }}>已完成设备环境检测。</small>
              )}
            </div>
          )}
        </div>
      </div>

      <DockWorkbench
        area="dynamic"
        hash={p.workspace.sha256 || 'empty'}
        handle={dock}
        choices={['screen', 'hub', ...features.map((v) => v[0]), 'elf']}
        initial={[{ kind: 'screen' }, { kind: localDraft ? 'probe' : 'hub' }]}
        quad={[
          { kind: 'screen' },
          { kind: 'logs' },
          { kind: 'traffic' },
          { kind: 'timeline' },
        ]}
        actions={
          <button
            type="button"
            className="ui-btn sm"
            onClick={() => dock.current?.open('terminal')}
          >
            <SquareTerminal size={13} /> ADB 终端
          </button>
        }
        target={(k) =>
          k === 'source'
            ? source?.className || p.workspace.classes[0]?.className
            : undefined
        }
        renderPanel={({ kind, target }, changeTarget) =>
          view(kind, target, changeTarget)
        }
      />

      {error && (
        <button
          type="button"
          role="alert"
          className="inline-status"
          onClick={() => notice('')}
        >
          <span>{error}</span>
          <span>×</span>
        </button>
      )}
    </div>
  );
}
