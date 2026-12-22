import {demoHash} from '../api/bundledDemo';
import { PresetDiagnostics } from '../dynamic/PresetDiagnostics';
import { useDraft } from '../dock/workspaceMemory';
import { exportArtifact } from '../api/exportArtifact';
import type { FlowDetail } from '../components/FlowInspector';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  type MouseEvent as ReactMouseEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Filter,
  Link2,
  MoreHorizontal,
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
  Stethoscope,
  X,
} from 'lucide-react';
import { useContextMenu } from '../components/ContextMenu';
import { DockWorkbench } from '../dock/DockWorkbench';
import { type PanelKind, type DockHandle } from '../dock/panelRegistry';
import { EmulatorScreenPanel } from '../dynamic/EmulatorScreenPanel';
import { SandboxControls } from '../dynamic/SandboxControls';
import { DynamicFeatureHub, dynamicPanels } from '../dynamic/DynamicFeatureHub';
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
  summary?: string; connection?:string; recorded?:number;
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
  active?: boolean;
  openSettings: () => void;
  workspaceId: string;
  workspace: WorkspaceSnapshot;
  pkg: string;
  devices: DynamicDevice[];
  processes: ProcessInfo[];
  probes: ProbeTemplate[];
  session: DynamicSessionInfo | null;
  events: DynamicEvent[];
  selectedDevice: string;
  instanceId?: string;
  selectDevice: (s: string, instanceId?: string) => void;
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
  const [pkg, choose] = useDraft('DynamicWorkbench.pkg', p.pkg);
  const [coSession, setCo] = useState('');
  const [hosts, setHosts] = useDraft('DynamicWorkbench.hosts', '');
  const [upstreamProxy, setUpstreamProxy] = useDraft('DynamicWorkbench.upstreamProxy', '');
  const [showHostConfig, setShowHostConfig] = useState(false);
  const [showFilters, setShowFilters] = useDraft('DynamicWorkbench.showFilters', false);
  const [showTrafficMore, setShowTrafficMore] = useState(false);
  const [showHostTree, setShowHostTree] = useState(false);
  const [showAllWorkspaces, setShowAllWorkspaces] = useState(false);
  const [showDoctor, setShowDoctor] = useState(false);
  const trafficMoreRef = useRef<HTMLDivElement>(null);
  const [diagnosis, setDiagnosis] = useState<TrafficDiagnosis | null>(null);
  const [port, setPort] = useState<number | null>(null);
  const [tunnelMitm, setTunnelMitm] = useState<boolean>();
  const [tunnelPort, setTunnelPort] = useState<number | null>(null);
  const [flows, traffic] = useState<Flow[]>([]);
  const [links, correlate] = useState<Link[]>([]);
  const [linksUnavailable, setLinksUnavailable] = useState(false);
  const [selected, select] = useState('');
  const [lastRecord, setLastRecord] = useDraft('reader.selected', '');
  const restore = useRef(lastRecord);
  const previousScope = useRef(showAllWorkspaces);
  const [selectedEvent, event] = useState('');
  const [reading, setReading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [listError, setListError] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [detail, setDetail] = useState<FlowDetail | null>(null);
  const [query, filter] = useDraft('DynamicWorkbench.query', '');
  const [selectedHost, selectHost] = useDraft<FlowSelection>('DynamicWorkbench.selectedHost', { host: '' });
  const [filters, setFilters] = useDraft('DynamicWorkbench.filters', { method: '', status: '', mime: '' });
  const [observed, addObservation] = useState<TimelinePoint[]>([]);
  const [busy, working] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, notice] = useState('');
  const [statusBanner, setStatusBanner] = useState('');
  const [source, showSource] = useState(p.source);
  const [sourceLine, showLine] = useState<number | undefined>();
  const [localDraft, setLocalDraft] = useState<Record<string, unknown> | null>(
    p.draft
  );

  // Close top/traffic dropdown menus on click outside or Escape
  useEffect(() => {
    if (!showTrafficMore) return;
    const onDown = (e: PointerEvent) => {
      if (showTrafficMore && trafficMoreRef.current && !trafficMoreRef.current.contains(e.target as Node)) {
        setShowTrafficMore(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowTrafficMore(false);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [showTrafficMore]);

  useEffect(() => {
    setLocalDraft(p.draft);
  }, [p.draft]);

  const invoke = useCallback(
    async <T,>(id: string, args: Record<string, unknown> = {}) => {
      if (!client.isLive) {
        const { readSample } = await import('../data/readingSample');
        return await readSample(id, args) as T;
      }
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
    const scopeVersion=activeDemo.current;
    working(true);
    notice('');
    try {
      await fn();
    } catch (e) {
      if(scopeVersion===activeDemo.current)notice(e instanceof Error ? e.message : String(e));
    } finally {
      working(false);
    }
  };

  // A scope change retires pending list, detail and linked-source requests.
  const scope = useMemo(
    () => ({ active: false, list: 0, selection: 0 }),
    [client, client.isLive, p.workspaceId, showAllWorkspaces]
  );
  useLayoutEffect(() => {
    scope.active = true;
    select('');
    setReading(false);
    setDetail(null);
    setDetailError('');
    if (previousScope.current !== showAllWorkspaces) {
      selectHost({ host: '' });
      restore.current = '';
      setLastRecord('');
      previousScope.current = showAllWorkspaces;
    }
    traffic([]);
    correlate([]);
    setLinksUnavailable(false);
    setListError('');
    setListLoading(true);
    return () => {
      scope.active = false;
      scope.list++;
      scope.selection++;
    };
  }, [scope]);

  const snapshot = useCallback(async () => {
    if (!scope.active) return;
    const version = ++scope.list;
    try {
      const [status, f, l] = await Promise.all([
        invoke<{ active: boolean; port: number; tunnelPort?: number | null; tunnelMitm?: boolean }>('traffic.status'),
        invoke<Flow[]>(
          'traffic.list_flows',
          showAllWorkspaces ? { allWorkspaces: true } : {}
        ),
        // Correlation is optional. A disabled plugin must not block recorded traffic.
        invoke<Link[]>('synergy.correlate_flow').catch(() => null),
      ]);
      if (version !== scope.list) return;
      setPort(status.active ? status.port : null);
      setTunnelMitm(status.active ? status.tunnelMitm : undefined);
      setTunnelPort(status.active ? (status.tunnelPort ?? null) : null);
      traffic(f || []);
      correlate(l || []);
      setLinksUnavailable(l == null);
      setListError('');
    } catch (e) {
      if (version === scope.list) setListError(e instanceof Error ? e.message : String(e));
    } finally {
      if (version === scope.list) setListLoading(false);
    }
  }, [invoke, scope, showAllWorkspaces]);

  const diagRequest=useRef(0);
  const [diagMessage,setDiagMessage]=useState('');
  const runDiagnosis = useCallback(async () => {
    if (!client.isLive) return;
    const n=++diagRequest.current;
    setDiagMessage('正在检查本机状态…');
    setDiagnosis(null);
    try {
      const deviceId =
        p.selectedDevice && !p.selectedDevice.startsWith('sim-')
          ? p.selectedDevice
          : undefined;
      const diag = await invoke<TrafficDiagnosis>(
        'traffic.diagnose',
        deviceId ? { deviceId, instanceId:p.instanceId } : {}
      );
      if(n===diagRequest.current)setDiagnosis(diag);
    } catch {
      if(n===diagRequest.current)setDiagMessage('未能核验当前连接。请检查选中的设备和本机引擎。');
    }
  }, [client.isLive, invoke, p.selectedDevice,p.instanceId]);

  useEffect(() => {
    setDiagnosis(null);
    if ((p.selectedDevice && port) || showDoctor) void runDiagnosis();
    else setDiagMessage('当前记录或连接已变化，请重新诊断。');
    return ()=>{diagRequest.current++};
  }, [runDiagnosis, port, p.workspaceId, showDoctor, showDoctor && flows.length>0]);

  useEffect(() => {
    // The plugin console can start or stop the listener without producing a flow.
    if (p.active !== false) void snapshot();
  }, [p.active, snapshot]);

  useEffect(() => {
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
            void snapshot();
          }, 350);
      }
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [client, p.workspaceId, snapshot]);


  useEffect(() => {
    if (!selected) showSource(p.source);
  }, [p.source, selected]);

  const linksByFlow = useMemo(() => {
    const index = new Map<string, Link>();
    for (const link of links) {
      const first = index.get(link.flowId);
      if (!first || (!first.className && link.className)) index.set(link.flowId, link);
    }
    return index;
  }, [links]);

  async function selectFlow(id: string) {
    if (!scope.active) return;
    const version = ++scope.selection;
    select(id);
    if (!showAllWorkspaces) setLastRecord(id);
    setReading(true);
    setDetail(null);
    setDetailError('');
    setShowHostTree(false);
    showSource(null);
    showLine(undefined);
    try {
      const data = await invoke<FlowDetail>(
        'traffic.get_flow',
        showAllWorkspaces ? { id, allWorkspaces: true } : { id }
      );
      if (version !== scope.selection) return;
      if (data?.id !== id) throw Error('记录标识不匹配，请重新加载。');
      setDetail(data);
    } catch (e) {
      if (version === scope.selection) setDetailError(e instanceof Error ? e.message : String(e));
      return;
    }
    const link = linksByFlow.get(id);
    if (link) event(link.eventId);
    if (link?.className) {
      try {
        const code = await client.getClassDetail(link.className);
        if (version === scope.selection && code.className === link.className) {
          showSource(code);
          showLine(link.line);
        }
      } catch (e) {
        if (version === scope.selection) notice('无法读取关联源码 · ' + String(e));
      }
    }
  }

  async function control() {
    const attempt=activeDemo.current;
    if(restoring)return;
    if (p.session) {
      if (coSession === p.session.sessionId) {
        const result=await invoke<{detached?:boolean;message?:string;partial?:boolean}>('synergy.stop', { sessionId: coSession });
        if(activeDemo.current!==attempt)return;
        if(result.detached===false)throw Error(result.message||'未确认会话断开');
        if(result.message)notice(result.message);
        setCo('');
      } else {
        await client.detachDynamic(p.session.sessionId);
      }
      if(activeDemo.current!==attempt)return;
      dismissMessage();
      p.setSession(null);
      await snapshot();
      return;
    }
    if (!p.selectedDevice) throw Error('请先选择已连接的 Android 设备');
    if (!pkg) throw Error('请先输入目标应用包名');
    if (port) {
      const r = await invoke<{ session: DynamicSessionInfo }>(
        'synergy.attach_with_traffic',
        {
          deviceId: p.selectedDevice,
          packageName: pkg,
          testHosts: hosts.split(/[,\s]+/).filter(Boolean),
          autoConfigureAdbProxy: true,
        }
      );
      if(activeDemo.current!==attempt)return;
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
      if(activeDemo.current!==attempt)return;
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
        autoConfigureAdbProxy: Boolean(realDevice),
        upstreamProxy: upstreamProxy.trim() || undefined,
        sessionId: p.session?.sessionId || '',
      });
      if (res?.warning) {
        setStatusBanner(res.warning);
      } else if (res?.adbProxyConfigured) {
        setStatusBanner(
          `抓包已开启 (127.0.0.1:${res.port}) 并已自动配置设备代理；如应用已在运行，可点左侧“重启”使其立即走代理。`
        );
      }
    }
    await snapshot();
    await runDiagnosis();
  }

  const launching = useRef(false);
  const isDemo=p.workspace.sha256?.toLowerCase()===demoHash && p.pkg==='dev.megumin.localnotes';
  const [demoReceipt,setDemoReceipt]=useState<{instance:string;device:string;pid:number}>();
  const sameDemo=!!demoReceipt && demoReceipt.instance===p.instanceId && demoReceipt.device===p.selectedDevice;
  const [bootMessage,showSandboxMessage]=useState('');
  const [connectedDemo,setConnectedDemo]=useState('');
  const sandboxMessage=connectedDemo && connectedDemo===p.session?.sessionId && !restoring &&
    isDemo && sameDemo && p.session.pid===demoReceipt.pid &&
    p.session.packageName===pkg && p.session.deviceId===p.selectedDevice
      ? '已连接离线示例 · PID '+p.session.pid+'。在存储面板选择 SQLite → notes 查看笔记。'
      : bootMessage;
  const dismissMessage=()=>{showSandboxMessage('');setConnectedDemo('')};
  const activeDemo=useRef(0);
  const targetKey=(device:string,instance?:string)=>
    JSON.stringify([p.workspaceId,device,instance,p.session?.sessionId,pkg,restoring]);
  const target=targetKey(p.selectedDevice,p.instanceId);
  const requestedSelection=useRef('');
  useLayoutEffect(()=>{
    // An in-flight launch may select its own verified guest. Any other transition
    // retires pending reads, even if the next guest reuses the same serial.
    if(requestedSelection.current!==target){
      activeDemo.current++;
      showSandboxMessage('');
    }
    requestedSelection.current='';
    if(!p.session || restoring) setConnectedDemo('');
  },[target,p.session?.sessionId,restoring]);
  useLayoutEffect(()=>()=>{activeDemo.current++},[]);
  useEffect(() => {
    if (!/^专属模拟器已启动 · emulator-\d+$/.test(bootMessage)) return;
    const timer = window.setTimeout(() => showSandboxMessage(''), 3500);
    return () => window.clearTimeout(timer);
  }, [bootMessage]);
  async function quickStartSandbox(demo=false) {
    if(demo && (!isDemo || settings.agent.permissionMode==='safeAudit'))return;
    const attempt=activeDemo.current;
    if (launching.current || busy || restoring) return;
    if (!client.isLive) { notice('启动专属沙箱需要本地分析引擎'); return; }
    if (p.session) { notice('请先断开当前会话，再切换设备'); return; }
    launching.current = true;
    showSandboxMessage('正在启动专属沙箱，请等待 Android 启动完成…');
    await run(async () => {
      try {
        const res = await client.requestJson<{
          deviceId?: string; instanceId?: string; owned?: boolean; booted?: boolean; sandboxReady?: boolean;
          ready?: boolean; failedSteps?: string[]; launchError?: string; warning?: string;
        }>('/api/dynamic/quick-launch', {method:'POST', body: JSON.stringify({target:'preset'})});
        if (!res.deviceId || !res.instanceId || !res.owned || !res.booted) {
          throw Error(res.launchError || res.warning || '未验证专属沙箱的启动状态，保留当前设备选择');
        }
        if(activeDemo.current!==attempt)return;
        if(demo && p.instanceId && res.instanceId!==p.instanceId)throw Error('专属实例已更换，请重新选择后再试');
        requestedSelection.current=targetKey(res.deviceId,res.instanceId);
        p.selectDevice(res.deviceId, res.instanceId);
        if(demo){
          const {deviceId,instanceId}=res;
          const args={target:'preset',instanceId,workspaceId:p.workspaceId};
          showSandboxMessage('已核验专属沙箱，正在检查离线示例…');
          const check=await invoke<{device?:{serial:string};instanceId?:string;owned:boolean;packageName:string;installed?:boolean;processId?:number}>('emulator.sandbox_status',args);
          if(activeDemo.current!==attempt)return;
          if(!check.owned || check.instanceId!==instanceId || check.device?.serial!==deviceId || check.packageName!==p.pkg)
            throw Error('选中的实例或示例已更换，请重试');
          let verifiedPid:number;
          if(check.installed===true){
            if(!sameDemo || demoReceipt.instance!==instanceId || demoReceipt.device!==deviceId || check.processId!==demoReceipt.pid){
              setDemoReceipt(undefined);
              throw Error('同名应用已安装，未确认是本次启动的示例。没有覆盖或打开它。请在投屏核对应用后自行选择。');
            }
            verifiedPid=demoReceipt.pid;
          }else{
            if(sameDemo || check.installed!==false){
              setDemoReceipt(undefined);
              throw Error('示例的安装状态已改变或尚未确认，请重新检查。');
            }
            showSandboxMessage('正在安装随包示例并核对进程，稍后打开存储…');
            const started=await client.requestJson<{deviceId:string;instanceId:string;processId?:number;owned:boolean;installed:boolean;launched:boolean;packageName:string;launchError?:string}>('/api/dynamic/quick-launch',{method:'POST',body:JSON.stringify({...args,bundledDemo:true})});
            if(activeDemo.current!==attempt)return;
            if(!started.owned || started.deviceId!==deviceId || started.instanceId!==instanceId || started.packageName!==p.pkg ||
              !started.installed || !started.launched || !(Number(started.processId)>0))
              throw Error(started.launchError||'未确认示例进程，请在投屏检查');
            verifiedPid=Number(started.processId);
            setDemoReceipt({instance:instanceId,device:deviceId,pid:verifiedPid});
          }
          const session=await invoke<DynamicSessionInfo>('dynamic.attach',{deviceId,packageName:p.pkg,mode:'attach'});
          if(activeDemo.current!==attempt || session.deviceId!==deviceId || session.packageName!==p.pkg || session.pid!==verifiedPid){
            if(session.sessionId)await client.detachDynamic(session.sessionId);
            throw Error('应用进程已变化，未读取数据');
          }
          choose(p.pkg);
          p.setSession(session);
          dock.current?.open('storage', undefined, true);
          showSandboxMessage('');
          setConnectedDemo(session.sessionId);
          return;
        }
        dock.current?.open('screen', undefined, true);
        const issues = [res.launchError, res.warning, ...(res.failedSteps || [])].filter(Boolean);
        showSandboxMessage('专属模拟器已启动 · ' + res.deviceId +
          (issues.length ? ' · ' + issues.join('，') : !res.sandboxReady ? ' · 基础功能待验证' : ''));
      } catch (e) {
        if(activeDemo.current!==attempt)return;
        const msg=(demo?'示例体验未完成 · ':'启动未确认 · ')+String(e);
        showSandboxMessage(''); notice(msg);
      } finally { launching.current = false; }
    });
  }

  const connectReadOnly = () => void run(async () => {
    const attempt=activeDemo.current;
    if(restoring)return;
    if (p.session) throw Error('当前已连接到其他应用，请先断开旧会话');
    if (!p.selectedDevice || !pkg) throw Error('请先选择设备和正在运行的自有应用');
    if (p.instanceId) {
      const status=await invoke<{owned:boolean;instanceId?:string;device?:{serial:string}}>('emulator.sandbox_status',{target:'preset',instanceId:p.instanceId});
      if (activeDemo.current!==attempt)return;
      if (!status.owned || status.instanceId!==p.instanceId || status.device?.serial!==p.selectedDevice) throw Error('沙箱实例已变更，请重新选择');
    }
    const info=await invoke<DynamicSessionInfo>('dynamic.attach',{deviceId:p.selectedDevice,packageName:pkg,mode:'attach'});
    if(activeDemo.current!==attempt){
      if(info.sessionId)await client.detachDynamic(info.sessionId);
      return;
    }
    p.setSession(info);
  });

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
            if (match) void selectFlow(match.flowId);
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

  const sourceLink = linksByFlow.get(selected);
  const activeEvent = p.events.find((e) => e.id === selectedEvent);

  const filteredFlows = useMemo(() => {
    const search = query.trim().toLowerCase();
    const method = filters.method.toUpperCase();
    const mime = filters.mime.toLowerCase();
    if (!selectedHost.host && !search && !method && !mime && !filters.status) return flows;

    return flows.filter((f) => {
      if (selectedHost.host) {
        if (f.host !== selectedHost.host) return false;
        if (selectedHost.path && ((f.path || '/').split('?')[0] || '/') !== selectedHost.path) {
          return false;
        }
      }
      if (search && !(f.url || '').toLowerCase().includes(search)) return false;
      if (method && f.method.toUpperCase() !== method) return false;
      if (filters.status) {
        if (filters.status.endsWith('xx')) {
          if (!String(f.status).startsWith(filters.status[0])) return false;
        } else if (String(f.status) !== filters.status) {
          return false;
        }
      }
      return !mime || (f.mime || '').toLowerCase().includes(mime);
    });
  }, [flows, filters, query, selectedHost]);

  const selectedIndex = useMemo(
    () => selected ? filteredFlows.findIndex((flow) => flow.id === selected) : -1,
    [filteredFlows, selected]
  );
  const selectedFlow = filteredFlows[selectedIndex];
  useEffect(() => {
    if (!restore.current || listLoading || listError || !scope.active) return;
    const last = restore.current;
    restore.current = '';
    if (filteredFlows.some(row => row.id === last)) void selectFlow(last);
    else setLastRecord('');
  }, [listLoading, listError, scope, filteredFlows]);
  useLayoutEffect(() => {
    if (selectedIndex < 0 && reading) {
      scope.selection++;
      setLastRecord('');
      setReading(false);
      setDetail(null);
    }
  }, [selectedIndex, reading, scope]);

  function openFlowMenu(e: ReactMouseEvent, f: Flow) {
    const rowLink = linksByFlow.get(f.id);
    ctxMenu.open(
      e,
      [
        {
          id: 'flow-inspect',
          label: '查看报文详情',
          icon: <Search size={13} />,
          onSelect: () => void selectFlow(f.id),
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
          disabled: busy || !client.isLive,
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
          disabled: busy || !client.isLive || !['GET', 'HEAD'].includes(f.method.toUpperCase()),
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
          disabled: busy || !client.isLive,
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
  }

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
              void selectFlow(id);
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
            instanceId={p.instanceId}
            workspacePackage={p.pkg}
            paused={restoring}
            externalBusy={busy||restoring}
            sessionActive={!!p.session}
            device={p.selectedDevice}
            devices={p.devices}
            workspace={p.workspaceId}
            pkg={pkg}
            choose={p.selectDevice}
            refresh={p.refresh}
            onQuickStart={() => void quickStartSandbox()}
          />
        );
      case 'hub':
        return <DynamicFeatureHub open={kind => dock.current?.open(kind, undefined, true)}/>;
      case 'terminal':
        return (
          <Suspense fallback={<p className="empty-pane">正在打开 ADB 终端…</p>}>
            <AdbTerminalPanel device={p.selectedDevice} instanceId={p.instanceId} workspace={p.workspaceId} />
          </Suspense>
        );
      case 'logs':
        return (
          <LogcatStudioPanel
            key={p.session?.sessionId}
            session={p.session?.sessionId}
            pkg={pkg}
            onQuickAttach={connectReadOnly}
            jump={p.jump}
          />
        );
      case 'storage':
        return (
          <StorageInspectorPanel
            key={JSON.stringify([p.session?.sessionId,p.selectedDevice,p.instanceId,p.workspaceId,pkg])}
            session={p.session?.packageName === pkg && p.session.deviceId===p.selectedDevice ? p.session.sessionId : undefined}
            pkg={pkg} device={p.selectedDevice}
            debuggable={p.workspaceId && p.pkg===pkg ? p.workspace.manifest?.debuggable : undefined}
            onQuickAttach={connectReadOnly}
          />
        );
      case 'modules':
        return (
          <MemoryModulePanel
            key={p.session?.sessionId}
            session={p.session?.sessionId}
            pkg={pkg}
            onQuickAttach={connectReadOnly}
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
        if (p.instanceId || !p.selectedDevice) return <PresetDiagnostics key={JSON.stringify([p.selectedDevice,p.instanceId])} pause={setRestoring} device={p.selectedDevice} instanceId={p.instanceId} locked={busy||!!p.session} choose={p.selectDevice}/>;
        return (
          <MagiskLsposedPanel
            key={p.selectedDevice}
            device={p.selectedDevice}
            pkg={pkg}
          />
        );
      case 'probe':
        return (
          <FridaStudioPanel preset={!!p.instanceId}
            probes={p.probes}
            session={p.session?.sessionId}
            device={p.selectedDevice}
            pkg={pkg}
            draft={localDraft}
            eventCount={p.events.length}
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
            hideSidebar={() => setShowHostTree(false)}
            reader={{
              index: reading ? selectedIndex : -1,
              count: filteredFlows.length,
              detail: detail?.id === selected ? detail : null,
              error: detailError,
              select: (i) => void selectFlow(filteredFlows[i].id),
              close: () => { scope.selection++; setReading(false); setDetail(null); },
              actions: (
                <>
                  {sourceLink?.className && (
                    <button
                      type="button" className="ui-btn sm traffic-source"
                      title={sourceLink.locationKind === 'methodDeclaration'
                        ? '定位方法声明' : sourceLink.locationKind === 'dexInstruction'
                          ? '定位调用指令' : '定位关联源码'}
                      onClick={() => p.jump(sourceLink.className!, sourceLink.line)}
                    >
                      <ArrowUpRight size={13} /> 查看源码
                    </button>
                  )}
                  <button type="button" className="ui-btn sm ghost icon-only"
                    aria-label="更多请求操作" title="复制、重放与分析" aria-haspopup="menu"
                    onClick={(e) => openFlowMenu(e, selectedFlow)}>
                    <MoreHorizontal size={15} />
                  </button>
                </>
              ),
            }}
            toolbar={<>
            <div className="d-bar" style={{ gap: 6 }}>
              <button
                type="button"
                className="ui-btn sm icon-only"
                aria-pressed={showHostTree}
                aria-label="域名树" title="按域名和路径筛选"
                onClick={() => setShowHostTree((v) => !v)}
              >
                <PanelLeft size={13} />
              </button>

              {client.isLive && <button
                type="button"
                className={`ui-btn sm ${port ? 'danger' : 'success'}`}
                disabled={busy}
                onClick={() => void run(setProxy)}
              >
                {port ? <Square size={11} /> : <Play size={12} />}
                {port ? '停止抓包' : '开启抓包'}
              </button>}

              {client.isLive ? <button
                type="button"
                className={`ui-btn sm ${diagnosis?.issues?.length ? '' : 'ghost'}`}
                aria-pressed={showDoctor}
                title="查看链路诊断"
                onClick={() => {
                  setShowDoctor((v) => !v);
                }}
                style={{ padding: '3px 8px' }}
              >
                <span className={`ui-badge ${port ? 'ok' : ''}`} style={{ pointerEvents: 'none' }}>
                  {port
                    ? `● :${port}${tunnelPort ? tunnelMitm === true ? ' · SNI' : tunnelMitm === false ? ' · TCP' : ' · 隧道' : ''}`
                    : '链路诊断'}
                </span>
                {diagnosis?.issues?.length ? (
                  <span className="ui-badge warn">{diagnosis.issues.length} 项提醒</span>
                ) : null}
              </button> : null}

              <label className="ui-search-wrap" style={{ flex: 1, minWidth: 140, height: 26 }}>
                <Search size={12} />
                <input
                  aria-label="筛选主机或路径"
                  placeholder="搜索 URL / 域名 / 路径…"
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="ui-btn sm ghost icon-only"
                    style={{ width: 18, height: 18, minWidth: 18, minHeight: 18, padding: 0 }}
                    aria-label="清空搜索"
                    onClick={() => filter('')}
                  >
                    <X size={11} />
                  </button>
                )}
              </label>

              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={showFilters || Boolean(filters.method || filters.status || filters.mime)}
                title="按请求方法、状态码或文件类型筛选"
                onClick={() => setShowFilters((v) => !v)}
              >
                <Filter size={12} /> 筛选
              </button>

              {client.isLive && <div className="dock-menu-anchor" ref={trafficMoreRef}>
                <button
                  type="button"
                  className="ui-btn sm icon-only"
                  aria-expanded={showTrafficMore}
                  aria-label="更多抓包操作与配置" title="更多抓包操作与配置"
                  onClick={() => setShowTrafficMore((v) => !v)}
                >
                  <MoreHorizontal size={14} />
                </button>
                {showTrafficMore && (
                  <div className="dock-menu align-right" style={{ minWidth: 195 }}>
                    <button
                      type="button"
                      disabled={busy || flows.length === 0}
                      onClick={() => {
                        setShowTrafficMore(false);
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
                        );
                      }}
                    >
                      <Download size={13} /> 导出 HAR 报文
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setShowTrafficMore(false);
                        void run(async () => {
                          const v = await invoke<{ pem: string }>('traffic.export_ca');
                          await exportArtifact(
                            'megumin-test-ca.pem',
                            v.pem,
                            'application/x-pem-file'
                          );
                        });
                      }}
                    >
                      <Download size={13} /> 导出 CA 证书 (.pem)
                    </button>
                    {p.selectedDevice && !p.selectedDevice.startsWith('sim-') && (
                      <button
                        type="button"
                        disabled={busy || !client.isLive}
                        title="安装到所选设备的系统证书库，需相应权限"
                        onClick={() =>
                          void run(async () => {
                            const r = await invoke<{ message?: string; copied?: string; installedSystem?: boolean }>(
                              'traffic.install_ca_device',
                              { deviceId: p.selectedDevice }
                            );
                            setStatusBanner(
                              r.message ||
                                (r.installedSystem
                                  ? '系统级 CA 证书已安装，具体应用的可用性尚未验证。'
                                  : r.copied
                                    ? `CA 证书已推送至 ${r.copied}，请在设备安全设置中完成安装。`
                                    : '未确认 CA 证书安装结果。')
                            );
                            await runDiagnosis();
                          })
                        }
                      >
                        <ShieldCheck size={12} />
                        {diagnosis?.caSystemTrusted ? '✓ 系统 CA' : '安装系统 CA'}
                      </button>
                    )}
                    <hr />
                    <button
                      type="button"
                      onClick={() => {
                        setShowAllWorkspaces((v) => !v);
                        setShowTrafficMore(false);
                      }}
                    >
                      {showAllWorkspaces ? <Check size={13} /> : <span style={{ width: 13 }} />}
                      显示全部工作区流量
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowHostConfig((v) => !v);
                        setShowTrafficMore(false);
                      }}
                    >
                      <Filter size={13} /> 域名过滤与上游代理
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowDoctor((v) => !v);
                        setShowTrafficMore(false);
                        void runDiagnosis();
                      }}
                    >
                      <Stethoscope size={13} /> 实时链路诊断
                    </button>
                  </div>
                )}
              </div>}
            </div>

            {(selectedHost.host || showAllWorkspaces) && (
              <div className="d-bar-sub traffic-filters">
                {showAllWorkspaces && <span>全部工作区</span>}
                {selectedHost.host && (
                  <button type="button" className="ui-btn sm" onClick={() => selectHost({ host: '' })}
                    title="清除域名筛选">
                    <span>{selectedHost.host}{selectedHost.path}</span><X size={12} />
                  </button>
                )}
              </div>
            )}
            {linksUnavailable && flows.length > 0 && (
              <div className="d-bar-sub">
                <span>源码关联暂不可用，仍可阅读请求</span>
                <button type="button" className="ui-btn sm ghost" onClick={() => void snapshot()}>重试关联</button>
              </div>
            )}
            {listError && flows.length > 0 && (
              <div className="ui-alert" role="alert">
                <span>更新失败，正在显示上次的记录 · {listError}</span>
                <button type="button" className="ui-btn sm" onClick={() => void snapshot()}>重试</button>
              </div>
            )}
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

            {port && diagnosis?.caSystemTrusted === false && p.selectedDevice &&
              !p.selectedDevice.startsWith('sim-') && (
                <div className="flow-warning" role="status">
                  未检测到系统级 CA 证书，部分内容可能不可读。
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

            {/* Collapsible Filter Strip (Only shown when opened or active) */}
            {(showFilters || filters.method || filters.status || filters.mime) && (
              <div className="d-bar-sub" style={{ gap: 6, flexWrap: 'wrap' }}>
                <select
                  className="ui-select"
                  style={{ height: 25 }}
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
                  style={{ height: 25 }}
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

                {(filters.method || filters.status || filters.mime) && (
                  <button
                    type="button"
                    className="ui-btn sm ghost"
                    onClick={() => setFilters({ method: '', status: '', mime: '' })}
                  >
                    重置筛选
                  </button>
                )}
              </div>
            )}

            {/* Collapsible Diagnostics Drawer */}
            {showDoctor && !diagnosis && (
              <div className="d-bar-sub">
                <span>{diagMessage||'尚未获取链路诊断结果'}</span>
                <button type="button" className="ui-btn sm" onClick={() => void runDiagnosis()}>重试诊断</button>
                <button type="button" className="ui-btn sm" onClick={() => setShowDoctor(false)}>收起</button>
              </div>
            )}
            {showDoctor && diagnosis && (
              <div className="doctor-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Stethoscope size={13} style={{ color: 'var(--accent)' }} />
                    实时抓包诊断
                  </strong>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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
                    <button
                      type="button"
                      className="ui-btn sm ghost icon-only"
                      onClick={() => setShowDoctor(false)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`doctor-pill ${diagnosis.proxyActive ? 'ok' : 'warn'}`}>
                    {diagnosis.proxyActive ? `代理 :${diagnosis.proxyPort}` : '代理未开启'}
                  </span>
                  {diagnosis.adbReverseActive != null && (
                    <span className={`doctor-pill ${diagnosis.adbReverseActive ? 'ok' : 'warn'}`}>
                      {diagnosis.adbReverseActive ? 'ADB 反向转发 ✓' : 'ADB 反向转发未建立'}
                    </span>
                  )}
                  {diagnosis.deviceHttpProxy != null && (
                    <span className={`doctor-pill ${diagnosis.deviceHttpProxy && diagnosis.deviceHttpProxy !== ':0' && diagnosis.deviceHttpProxy !== 'null' ? 'ok' : 'warn'}`}>
                      设备代理: {diagnosis.deviceHttpProxy || '未设置'}
                    </span>
                  )}
                  <span className={`doctor-pill ${diagnosis.caSystemTrusted ? 'ok' : diagnosis.caUserTrusted ? 'warn' : 'danger'}`}>
                    {diagnosis.caSystemTrusted ? '系统 CA 已信任 ✓' : diagnosis.caUserTrusted
                      ? '仅用户 CA' : diagnosis.caSystemTrusted === false ? '未检测到系统 CA' : '系统 CA 未验证'}
                  </span>
                  {(tunnelPort || diagnosis.emulatorHttpProxyActive) && (
                    <span className="doctor-pill ok">
                      {(tunnelMitm ?? diagnosis.tunnelMitm) === true ? 'SNI HTTPS 隧道'
                        : (tunnelMitm ?? diagnosis.tunnelMitm) === false ? 'TCP 隧道' : '隧道模式未确认'}
                      {tunnelPort ? ` :${tunnelPort}` : ' 已启用'}
                    </span>
                  )}
                </div>
                <p role="status">上次检查 · {diagnosis.summary} {diagnosis.connection==='online'?'所选设备在线。':''}</p>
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
                    诊断未报告问题，是否收到请求请以列表记录为准。
                  </div>
                )}
              </div>
            )}

            </>}
          >
            {listLoading ? (
              <div className="flow-message" role="status">正在读取请求列表…</div>
            ) : !flows.length && listError ? (
              <div className="flow-message" role="alert">
                <strong>请求列表加载失败</strong>
                <span>{listError}</span>
                <button type="button" className="ui-btn sm" onClick={() => void snapshot()}>重试</button>
              </div>
            ) : flows.length === 0 ? (
              <div className="ui-empty">
                <div className="ui-empty-icon"><Network size={22} /></div>
                <strong>{port ? '正在等待请求' : '暂无请求记录'}</strong>
                <p>{port
                  ? `本机端口 ${port} 正在监听。当前范围内还没有请求记录，只有经过此监听器的请求才会显示。应用运行中不代表已有网络数据。`
                  : '当前工作区没有已记录的请求。应用运行中不代表已有网络数据，离线示例不会发起请求。'}</p>
                <p>有记录后，选择一条请求即可查看响应正文，使用上下箭头可连续比较。</p>
              </div>
            ) : filteredFlows.length === 0 ? (
              <div className="ui-empty">
                <div className="ui-empty-icon">
                  <Filter size={20} />
                </div>
                <strong>当前筛选条件下无匹配请求</strong>
                <p>已有 {flows.length} 条请求记录，当前筛选隐藏了全部记录。</p>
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
                  <span>请求地址 · {filteredFlows.length}</span>
                  <span style={{ textAlign: 'right' }}>耗时</span>
                </div>
                <VirtualList
                  rows={filteredFlows}
                  height={44}
                  revealIndex={reading ? selectedIndex : -1}
                  label="抓包记录"
                  render={(f) => {
                    const rowLink = linksByFlow.get(f.id);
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
                        aria-pressed={f.id === selected}
                        onClick={() => void selectFlow(f.id)}
                        onContextMenu={(e) => {
                          openFlowMenu(e, f);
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
                          <span className="flow-url-full">{f.url}</span>
                          <span className="flow-url-short">{f.path || '/'}</span>
                          <small className="flow-url-host">{f.host}</small>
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
          </TrafficStudioPanel>
        );
      default:
        return null;
    }
  }

  const sessionBar = <>
    <SandboxControls device={p.selectedDevice} busy={busy||restoring} start={() => void quickStartSandbox()}
      settings={p.openSettings} result={sandboxMessage}/>
    {client.isLive && (!p.selectedDevice||p.instanceId) && <button type="button" className="command" onClick={()=>dock.current?.open('frameworks',undefined,true)}>环境实测</button>}
    <label className="target-package">
      <span>应用包名</span>
      <input list="running-apps" placeholder="选择进程或输入包名" aria-label="应用包名"
        title={pkg} value={pkg} onChange={e => choose(e.target.value)} />
    </label>
    <datalist id="running-apps">
      {p.processes.map(v => <option key={v.pid} value={v.name}/>)}
    </datalist>
    {client.isLive ? <>
      {settings.agent.permissionMode === 'safeAudit' ?
        <button type="button" className="command" onClick={() => void run(async () => {
          await client.setPermissionMode('interactive');
          await load();
        })}>切换交互权限</button> : null}
      <button type="button" className={'command ' + (p.session ? 'danger' : '')}
        disabled={busy || restoring || (!p.session && (!p.selectedDevice || !pkg))}
        title={p.session ? '断开当前会话' : '选择设备和应用包名后可附加到进程'}
        onClick={() => void run(control)}>
        {p.session ? <Square size={12}/> : <Link2 size={13}/>}
        {p.session ? '断开 PID ' + (p.session.pid || '会话') : '附加进程'}
      </button>
      <span className="work-state" role="status">{port ? '抓包中 · ' + port : '未抓包'}</span>
    </> : <span className="work-state">合成记录 · 只读</span>}
  </>;

  return (
    <div className="dynamic-workbench">
      {isDemo && !p.session && client.isLive && (!p.selectedDevice||p.instanceId) &&
        <div className="storage-line demo-actions">
          <button type="button" className="ui-btn primary sm" disabled={busy||restoring||settings.agent.permissionMode==='safeAudit'} onClick={()=>void quickStartSandbox(true)}>{sameDemo?'重新连接 TouchLab':'在专属沙箱安装并启动 TouchLab'}</button>
          <small>{settings.agent.permissionMode==='safeAudit'?'当前为只读审核模式。':sameDemo?'核对本次示例进程，再读取笔记。':'可选 · 只安装随包示例，随后读取笔记。不覆盖同名应用。'}</small>
        </div>}
      {sandboxMessage && <button type="button" className="inline-status" role="status" onClick={dismissMessage}>
        <span>{sandboxMessage}</span><X size={14}/>
      </button>}
      <DockWorkbench
        area="dynamic"
        hash={p.workspace.sha256 || 'empty'}
        handle={dock}
        leftActions={sessionBar}
        choices={dynamicPanels}
        initial={client.isLive
          ? [{ kind: 'screen' }, { kind: localDraft ? 'probe' : 'traffic' }]
          : [{ kind: localDraft ? 'probe' : 'traffic' }]}
        quad={[
          { kind: 'screen' },
          { kind: 'logs' },
          { kind: 'traffic' },
          { kind: 'timeline' },
        ]}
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
