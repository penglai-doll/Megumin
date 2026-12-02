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
  AlertTriangle,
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
  Stethoscope,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { useContextMenu } from '../components/ContextMenu';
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
  note?: string;
};

type TrafficDiagnosis = {
  proxyActive?: boolean;
  proxyPort?: number | null;
  adbReverseActive?: boolean | null;
  deviceHttpProxy?: string | null;
  caHash?: string | null;
  caSystemTrusted?: boolean | null;
  caUserTrusted?: boolean | null;
  emulatorHttpProxyActive?: boolean;
  tunnelMitm?: boolean;
  emulatorHttpProxyHint?: string | null;
  nativeLibraries?: string[];
  issues?: string[];
  recommendations?: string[];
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
  const ctxMenu = useContextMenu();
  const [pkg, choose] = useState(p.pkg);
  const [couple, synergy] = useState(false);
  const [configure, auto] = useState(true);
  const [coSession, setCo] = useState('');
  const [hosts, setHosts] = useState('');
  const [upstreamProxy, setUpstreamProxy] = useState('');
  const [showHostConfig, setShowHostConfig] = useState(false);
  const [showHostTree, setShowHostTree] = useState(true);
  const [showAllWorkspaces, setShowAllWorkspaces] = useState(false);
  const [showDoctor, setShowDoctor] = useState(false);
  const [diagnosis, setDiagnosis] = useState<TrafficDiagnosis | null>(null);
  const [port, setPort] = useState<number | null>(null);
  const [tunnelPort, setTunnelPort] = useState<number | null>(null);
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
      invoke<{ active: boolean; port: number; tunnelPort?: number | null }>('traffic.status'),
      invoke<Flow[]>(
        'traffic.list_flows',
        showAllWorkspaces ? { allWorkspaces: true } : {}
      ),
      invoke<Link[]>('synergy.correlate_flow'),
    ]);
    setPort(status.active ? status.port : null);
    setTunnelPort(status.active ? (status.tunnelPort ?? null) : null);
    traffic(f || []);
    correlate(l || []);
  }, [client, invoke, showAllWorkspaces]);

  const runDiagnosis = useCallback(async () => {
    if (!client.isLive) return;
    try {
      const deviceId =
        p.selectedDevice && !p.selectedDevice.startsWith('sim-')
          ? p.selectedDevice
          : undefined;
      const diag = await invoke<TrafficDiagnosis>(
        'traffic.diagnose',
        deviceId ? { deviceId } : {}
      );
      setDiagnosis(diag);
    } catch {
      // Backend older than traffic.diagnose or device busy
    }
  }, [client.isLive, invoke, p.selectedDevice]);

  useEffect(() => {
    void runDiagnosis();
  }, [runDiagnosis, port, p.workspaceId]);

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
    const d = await invoke<FlowDetail>(
      'traffic.get_flow',
      showAllWorkspaces ? { id, allWorkspaces: true } : { id }
    );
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
      await runDiagnosis();
    } else {
      const info = await invoke<DynamicSessionInfo>('dynamic.attach', {
        deviceId: p.selectedDevice,
        packageName: pkg || undefined,
        autoSpawn: true,
      });
      p.setSession(info);
    }
  }

  async function setProxy() {
    if (port) {
      const res = await invoke<{ restoreWarning?: string; warning?: string }>(
        'traffic.stop_proxy'
      );
      if (res?.restoreWarning || res?.warning) {
        setStatusBanner(res.restoreWarning || res.warning || '');
      }
    } else {
      const realDevice =
        p.selectedDevice && !p.selectedDevice.startsWith('sim-')
          ? p.selectedDevice
          : undefined;
      const res = await invoke<{
        port: number;
        tunnelPort?: number | null;
        adbProxyConfigured?: boolean;
        warning?: string;
      }>('traffic.start_proxy', {
        port: settings.runtime.proxyPort,
        deviceId: realDevice,
        testHosts: hosts.split(/[,\s]+/).filter(Boolean),
        autoConfigureAdbProxy: configure && Boolean(realDevice),
        upstreamProxy: upstreamProxy.trim() || undefined,
        sessionId: p.session?.sessionId || '',
      });
      if (res?.warning) {
        setStatusBanner(res.warning);
      } else if (res?.adbProxyConfigured) {
        setStatusBanner(
          `代理已启动 (127.0.0.1:${res.port}) 并已自动配置设备代理；如目标应用已在运行，建议重启应用以使新代理生效。`
        );
      }
    }
    await snapshot();
    await runDiagnosis();
  }

  async function quickStartSandbox(withProxy = true) {
    const realDevice =
      p.selectedDevice && !p.selectedDevice.startsWith('sim-')
        ? p.selectedDevice
        : undefined;
    const res = await client.requestJson<{
      deviceId: string;
      installed?: boolean;
      launched?: boolean;
      launchError?: string;
      proxyPort?: number;
      warning?: string;
    }>('/api/dynamic/quick-launch', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: realDevice,
        workspaceId: p.workspaceId || undefined,
        startProxy: withProxy,
        autoSetup: true,
      }),
    });
    p.refresh();
    if (res.deviceId) p.selectDevice(res.deviceId);
    await snapshot();
    await runDiagnosis();
    dock.current?.open('traffic', undefined, true);
    setStatusBanner(
      res.launchError ||
        res.warning ||
        `沙箱 ${res.deviceId} 已就绪${res.installed ? '并启动当前 APK' : ''}${
          res.proxyPort ? ` · 代理端口 :${res.proxyPort}` : ''
        }`
    );
  }

  async function runSetupSandbox() {
    if (!p.selectedDevice || p.selectedDevice.startsWith('sim-')) {
      throw Error('请先连接本地模拟器或设备');
    }
    const res = await invoke<{
      deviceId: string;
      steps?: { id: string; label: string; ok: boolean; skipped?: boolean; detail: string }[];
    }>('emulator.setup_sandbox', { deviceId: p.selectedDevice });
    setSetupResult({
      deviceId: res.deviceId || p.selectedDevice,
      steps: res.steps || [],
    });
    await runDiagnosis();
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
            onQuickStart={(withProxy) =>
              void run(() => quickStartSandbox(withProxy))
            }
          />
        );
      case 'hub':
        return (
          <DynamicFeatureHub
            simple={settings.appearance.experience === 'simple'}
            device={p.selectedDevice}
            pkg={pkg}
            proxyPort={port}
            busy={busy}
            onQuickStart={(withProxy) =>
              void run(() => quickStartSandbox(withProxy))
            }
            onStartProxy={() => void run(setProxy)}
            onSetupEnv={() => void run(runSetupSandbox)}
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
                <span className="ui-badge ok">
                  ● 127.0.0.1:{port}
                  {tunnelPort ? ` · 隧道:${tunnelPort}` : ''}
                </span>
              ) : (
                <span className="ui-badge">代理未启动 (:{settings.runtime.proxyPort})</span>
              )}

              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={showDoctor}
                onClick={() => {
                  setShowDoctor((v) => !v);
                  void runDiagnosis();
                }}
                title="实时诊断抓包链路：代理监听、ADB 端口转发、设备代理与 CA 证书状态"
              >
                <Stethoscope size={12} />
                抓包诊断
                {diagnosis?.issues?.length ? (
                  <span className="ui-badge warn" style={{ marginLeft: 3 }}>
                    {diagnosis.issues.length}
                  </span>
                ) : null}
              </button>

              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={showAllWorkspaces}
                onClick={() => setShowAllWorkspaces((v) => !v)}
                title="包含打开当前 APK 之前或跨标签页采集的全部代理请求"
              >
                全部流量
              </button>

              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={showHostConfig}
                onClick={() => setShowHostConfig((v) => !v)}
                title="设置域名过滤白名单与上游宿主机代理"
              >
                <Filter size={12} /> 代理配置
              </button>

              <div style={{ marginLeft: 'auto', display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ui-btn sm primary"
                  disabled={busy || !p.selectedDevice || p.selectedDevice.startsWith('sim-')}
                  title="自动将抓包 CA 安装为系统级证书（非 Root 设备自动回退用户导入）"
                  onClick={() =>
                    void run(async () => {
                      const r = await invoke<{ message?: string; copied?: string; installedSystem?: boolean }>(
                        'traffic.install_ca_device',
                        { deviceId: p.selectedDevice }
                      );
                      setStatusBanner(
                        r.message ||
                          (r.installedSystem
                            ? '系统级 CA 证书已安装就绪，HTTPS 明文抓包立即生效。'
                            : r.copied
                              ? `CA 证书已推送至 ${r.copied}，请在设备安全设置中完成安装。`
                              : 'CA 证书已导入设备。')
                      );
                      await runDiagnosis();
                    })
                  }
                >
                  <ShieldCheck size={12} /> 安装系统 CA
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
                          await invoke(
                            'traffic.export_har',
                            showAllWorkspaces ? { allWorkspaces: true } : {}
                          ),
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
              <div className="d-bar-sub" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>域名过滤：</span>
                <input
                  className="ui-input"
                  aria-label="域名过滤范围"
                  style={{ flex: 1, minWidth: 180, height: 25 }}
                  placeholder="留空默认捕获全部流量，或填逗号分隔域名（如 api.example.com）"
                  value={hosts}
                  disabled={Boolean(port)}
                  onChange={(e) => setHosts(e.target.value)}
                />
                <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>上游代理：</span>
                <input
                  className="ui-input"
                  aria-label="上游宿主机代理"
                  style={{ width: 210, height: 25 }}
                  placeholder="默认自动读取宿主机 HTTP_PROXY"
                  value={upstreamProxy}
                  disabled={Boolean(port)}
                  onChange={(e) => setUpstreamProxy(e.target.value)}
                />
              </div>
            )}

            {/* Live Traffic Diagnostics Strip & Panel */}
            {diagnosis && (
              <>
                <div className="doctor-strip">
                  <span className={`doctor-pill ${diagnosis.proxyActive ? 'ok' : 'warn'}`}>
                    {diagnosis.proxyActive
                      ? `代理 :${diagnosis.proxyPort}`
                      : '代理未开启'}
                  </span>
                  {diagnosis.adbReverseActive !== null && diagnosis.adbReverseActive !== undefined && (
                    <span className={`doctor-pill ${diagnosis.adbReverseActive ? 'ok' : 'warn'}`}>
                      {diagnosis.adbReverseActive ? 'ADB 反向转发 ✓' : 'ADB 反向转发未建立'}
                    </span>
                  )}
                  {diagnosis.deviceHttpProxy !== null && diagnosis.deviceHttpProxy !== undefined && (
                    <span
                      className={`doctor-pill ${
                        diagnosis.deviceHttpProxy && diagnosis.deviceHttpProxy !== ':0' && diagnosis.deviceHttpProxy !== 'null'
                          ? 'ok'
                          : 'warn'
                      }`}
                    >
                      设备代理: {diagnosis.deviceHttpProxy || '未设置'}
                    </span>
                  )}
                  {(diagnosis.caSystemTrusted !== null && diagnosis.caSystemTrusted !== undefined) ||
                  (diagnosis.caUserTrusted !== null && diagnosis.caUserTrusted !== undefined) ? (
                    <span
                      className={`doctor-pill ${
                        diagnosis.caSystemTrusted === true
                          ? 'ok'
                          : diagnosis.caUserTrusted === true
                            ? 'warn'
                            : diagnosis.caSystemTrusted === false && diagnosis.caUserTrusted === false
                              ? 'danger'
                              : ''
                      }`}
                    >
                      {diagnosis.caSystemTrusted === true
                        ? '系统 CA 已信任 ✓'
                        : diagnosis.caUserTrusted === true
                          ? '仅用户 CA（Android 7+ 发行版默认不信任）'
                          : diagnosis.caSystemTrusted === false && diagnosis.caUserTrusted === false
                            ? '未安装抓包 CA'
                            : 'CA 状态未知（需权限或核验）'}
                    </span>
                  ) : null}
                  {(tunnelPort || diagnosis.emulatorHttpProxyActive) && (
                    <span
                      className="doctor-pill ok"
                      title={
                        diagnosis.tunnelMitm !== false
                          ? 'QEMU 透明隧道已启用 SNI HTTPS 解密，可捕获原生库 / Flutter / Rust / 绕过系统代理的应用流量'
                          : 'QEMU -http-proxy TCP 透传隧道已启用'
                      }
                    >
                      {diagnosis.tunnelMitm !== false ? 'SNI HTTPS 隧道' : '模拟器 TCP 隧道'}
                      {tunnelPort ? ` :${tunnelPort}` : '已启用'}
                    </span>
                  )}
                  {diagnosis.issues && diagnosis.issues.length > 0 && (
                    <button
                      type="button"
                      className="ui-btn sm ghost"
                      style={{ marginLeft: 'auto', color: 'var(--warn)' }}
                      onClick={() => setShowDoctor((v) => !v)}
                    >
                      <AlertTriangle size={12} />
                      {showDoctor ? '收起诊断建议' : `查看 ${diagnosis.issues.length} 条排查建议`}
                    </button>
                  )}
                </div>
                {showDoctor && (
                  <div className="doctor-panel">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Stethoscope size={13} style={{ color: 'var(--accent)' }} />
                        实时抓包诊断助手
                      </strong>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {!port && (
                          <button
                            type="button"
                            className="ui-btn sm success"
                            disabled={busy}
                            onClick={() => void run(setProxy)}
                          >
                            <Play size={11} /> 开启抓包
                          </button>
                        )}
                        {p.selectedDevice && !p.selectedDevice.startsWith('sim-') && pkg && (
                          <button
                            type="button"
                            className="ui-btn sm"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await invoke('emulator.app_action', {
                                  deviceId: p.selectedDevice,
                                  action: 'restart',
                                  packageName: pkg,
                                });
                                setStatusBanner(`已重启 ${pkg} 以重新读取设备代理配置`);
                              })
                            }
                          >
                            <RefreshCw size={11} /> 重启目标应用
                          </button>
                        )}
                        <button
                          type="button"
                          className="ui-btn sm"
                          onClick={() => void runDiagnosis()}
                        >
                          <RefreshCw size={11} /> 重新检测
                        </button>
                      </div>
                    </div>
                    {diagnosis.issues && diagnosis.issues.length > 0 ? (
                      <ul className="doctor-issue-list">
                        {diagnosis.issues.map((issue, idx) => (
                          <li key={'iss-' + idx} style={{ color: 'var(--warn)' }}>
                            {issue}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div style={{ fontSize: 11.5, color: 'var(--ok)' }}>
                        ✓ 当前代理链路配置正常，可直接在左侧设备操作应用触发流量。
                      </div>
                    )}
                    {diagnosis.recommendations && diagnosis.recommendations.length > 0 && (
                      <ul className="doctor-issue-list">
                        {diagnosis.recommendations.map((rec, idx) => (
                          <li key={'rec-' + idx}>{rec}</li>
                        ))}
                      </ul>
                    )}
                    {diagnosis.emulatorHttpProxyHint && (
                      <div style={{ fontSize: 11, color: 'var(--dim)', fontFamily: 'var(--font-mono)' }}>
                        模拟器 TCP 隧道提示：{diagnosis.emulatorHttpProxyHint}
                      </div>
                    )}
                  </div>
                )}
              </>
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
                  <span><b>1</b> 点击“开启抓包”（自动配置 adb reverse 与设备代理，专属沙箱同步启用 SNI HTTPS 解密隧道）</span>
                  <span><b>2</b> 点击右上角“安装系统 CA”自动写入系统证书库（零手动操作，所有应用 HTTPS 抓包即刻生效）</span>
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
                    const rowLink = links.find((l) => l.flowId === f.id);
                    const hasLink = Boolean(rowLink);
                    const isErrorFlow =
                      f.protocol === 'https-tls-error' ||
                      f.protocol === 'https-upstream-error' ||
                      f.status === 0 ||
                      f.status >= 500;
                    return (
                      <button
                        type="button"
                        className={
                          'flow-row raw-btn ' + (f.id === selected ? 'selected' : '')
                        }
                        onClick={() => void run(() => selectFlow(f.id))}
                        onContextMenu={(e) => {
                          ctxMenu.open(
                            e,
                            [
                              {
                                id: 'flow-inspect',
                                label: '查看报文详情',
                                icon: <Search size={13} />,
                                onSelect: () => void run(() => selectFlow(f.id)),
                              },
                              {
                                id: 'flow-copy-url',
                                label: '复制完整 URL',
                                icon: <Copy size={13} />,
                                onSelect: () => ctxMenu.copyText(f.url),
                              },
                              {
                                id: 'flow-copy-curl',
                                label: '复制为 cURL 命令',
                                icon: <Copy size={13} />,
                                onSelect: () =>
                                  void run(async () => {
                                    const r = await invoke<{ command: string }>(
                                      'traffic.export_curl',
                                      showAllWorkspaces
                                        ? { id: f.id, allWorkspaces: true }
                                        : { id: f.id }
                                    );
                                    await ctxMenu.copyText(r.command);
                                    setStatusBanner('已复制 cURL 命令到剪贴板');
                                  }),
                              },
                              {
                                id: 'flow-replay',
                                label: '重放此请求 (GET/HEAD)',
                                icon: <RotateCw size={13} />,
                                disabled: !['GET', 'HEAD'].includes(f.method.toUpperCase()),
                                onSelect: () =>
                                  void run(() =>
                                    invoke('traffic.replay_flow', { id: f.id })
                                  ),
                              },
                              { type: 'separator', id: 'sep-flow-filter' },
                              {
                                id: 'flow-filter-host',
                                label:
                                  selectedHost.host === f.host
                                    ? '清除当前域名过滤'
                                    : `仅看域名 ${f.host}`,
                                icon: <Filter size={13} />,
                                onSelect: () =>
                                  selectHost(
                                    selectedHost.host === f.host
                                      ? { host: '' }
                                      : { host: f.host }
                                  ),
                              },
                              ...(rowLink?.className
                                ? [
                                    {
                                      id: 'flow-jump-src',
                                      label: '定位关联 Java 源码',
                                      icon: <ArrowUpRight size={13} />,
                                      onSelect: () =>
                                        p.jump(rowLink.className!, rowLink.line),
                                    },
                                  ]
                                : []),
                              { type: 'separator', id: 'sep-flow-ai' },
                              {
                                id: 'flow-ai',
                                label: '让豆之助 AI 分析此接口',
                                icon: <Sparkles size={13} />,
                                accent: true,
                                onSelect: () =>
                                  void run(async () => {
                                    const evidence = settings.agent.includeContext
                                      ? await invoke('ai.explain_traffic_flow', {
                                          id: f.id,
                                        })
                                      : { id: f.id, url: f.url, method: f.method };
                                    p.ask(
                                      '请结合请求报文、已观察到的调用位置与引用，分析本次网络请求的业务含义、潜在安全风险与改进建议：' +
                                        JSON.stringify(evidence).slice(0, 18000)
                                    );
                                  }),
                              },
                            ],
                            `${f.method} · ${f.host}`
                          );
                        }}
                      >
                        <span className={`ui-badge ${methodBadgeClass(f.method)}`}>
                          {f.method}
                        </span>
                        <span
                          className={`ui-badge ${
                            isErrorFlow ? 'danger' : statusBadgeClass(f.status)
                          }`}
                          title={f.note || f.protocol}
                        >
                          {f.protocol === 'https-tls-error'
                            ? 'TLS×'
                            : f.protocol === 'https-upstream-error'
                              ? '502'
                              : f.status || '—'}
                        </span>
                        <span className="flow-url" title={f.note ? `${f.url}\n${f.note}` : f.url}>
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
                          {f.note && (
                            <span style={{ color: 'var(--warn)', marginLeft: 8, fontSize: 10.5 }}>
                              · {f.note}
                            </span>
                          )}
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
                          showAllWorkspaces
                            ? { id: selected, allWorkspaces: true }
                            : { id: selected }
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
            title="一键自动配齐分析环境（ADB Root、系统级 CA 证书、Frida Server 与 27042 端口转发）"
            onClick={() => void run(runSetupSandbox)}
          >
            <Wrench size={12} /> 一键配齐环境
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
                            {s.ok ? '已就绪' : s.skipped ? '跳过' : '未完成'}
                          </span>
                        </div>
                        {s.detail && (
                          <small style={{ color: 'var(--dim)', display: 'block', marginTop: 2, lineHeight: 1.4 }}>
                            {s.detail}
                          </small>
                        )}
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
