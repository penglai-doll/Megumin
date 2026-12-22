import {demoHash} from './api/bundledDemo';
import { WorkspaceMemory, type Scratch } from './dock/workspaceMemory';
import { ToolCatalog } from './dock/ToolPicker';
import {WorkspaceTabBar} from './components/WorkspaceTabBar';
import {DossierView} from './views/DossierView';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, Settings as SettingsIcon, WandSparkles,
  BookOpen,
  Code2,
  FileArchive,
  Flame,
  LayoutDashboard,
  PlugZap,
  Search,
  Sparkles,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { MeguminClient } from './api/client';
import {
  DEMO_AI_CONFIG,
  DEMO_AI_MESSAGES,
  DEMO_CLASS_DETAILS,
  DEMO_DEVICES,
  DEMO_INVOCATIONS,
  DEMO_PLUGINS,
  DEMO_PROBES,
  DEMO_PROCESSES,
  DEMO_TOOLS,
  DEMO_WORKSPACE,
} from './data/demoWorkspace';
import type {
  AiChatMessage,
  AiConfig,
  ClassDetail,
  DynamicDevice,
  DynamicEvent,
  DynamicSessionInfo,
  EngineHealth,
  ExplosionReport,
  NavView,
  PermissionMode,
  PluginInfo,
  ProbeTemplate,
  ProcessInfo,
  SecurityFinding,
  ToolDescriptor,
  ToolInvocationRecord,
  WorkspaceSnapshot,
  WorkspaceTab,
} from './types/protocol';
import { MeguminCrest } from './components/Icons';
import { CommandPalette } from './components/CommandPalette';
import { ApkUploadModal } from './components/ApkUploadModal';
import { ChomusukeDrawer } from './components/ChomusukeDrawer';
import { OverviewView } from './views/OverviewView';
import { StaticCodexView } from './views/StaticCodexView';
const DynamicWorkbench=React.lazy(()=>import('./views/DynamicWorkbench').then(m=>({default:m.DynamicWorkbench})));
import { GrimoirePluginsView, clearPluginDrafts } from './views/GrimoirePluginsView';
import { FamiliarGateView } from './views/FamiliarGateView';

import { SettingsProvider, usePrefs } from './settings';
import { WindowControls } from './components/WindowControls';
import { Titlebar } from './components/Titlebar';
import { OnboardingWizard } from './components/OnboardingWizard';
import {term} from './i18n/terms';
import { SettingsModal } from './components/SettingsModal';
import { SplitPane } from './components/SplitPane';
import { ContextMenuProvider } from './components/ContextMenu';
import { motion } from 'motion/react';
// Keep visited views mounted and measurable. Hidden panels are inert, including tab stops.
function WorkspaceView({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [visited, visit] = useState(active);
  React.useLayoutEffect(() => { if (active) visit(true); }, [active]);
  if (!visited && !active) return null;
  return <div className="workspace-view" inert={!active} aria-hidden={!active}>{children}</div>;
}

export function App() {
  const client=useMemo(()=>new MeguminClient(),[]);
  return <SettingsProvider client={client}><Workbench/></SettingsProvider>;
}
function Workbench() {
  const {client,t,settings,saved,ready,save,load:loadSettings}=usePrefs();
  const [rerunWizard, setRerunWizard] = useState(false);
  const [settingsOpen,setSettingsOpen]=useState<boolean | 'runtime'>(false);
  const [fromDossier,setFromDossier]=useState(false);
  const [returnToDynamic, setReturnToDynamic] = useState(false);
  const [navigation, navigate] = useState(0);
  const [searchRequest,setSearchRequest]=useState(0);
  const [searchSeed,setSearchSeed]=useState('');
  const [traceDraft,setTraceDraft]=useState<Record<string,unknown>|null>(null);
  const classRequest=React.useRef(0);
  const [notice,setNotice]=useState('');
  const [exportNotice, setExportNotice] = useState('');
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const notify = (e: Event) => {
      setExportNotice((e as CustomEvent<string>).detail);
      clearTimeout(timeout);
      timeout = setTimeout(() => setExportNotice(''), 7000);
    };
    window.addEventListener('megumin-export', notify);
    return () => { clearTimeout(timeout); window.removeEventListener('megumin-export', notify); };
  }, []);

  const [isLive, setIsLive] = useState(false);
  const [health, setHealth] = useState<EngineHealth>({
    status: 'ok',
    engine: 'megumin-preview-demo',
    version: '0.1.7',
    activeWorkspaceId: DEMO_WORKSPACE.id,
    mcpEndpoint: 'http://127.0.0.1:7331/mcp',
    loadedPlugins: DEMO_PLUGINS.length,
    exposedTools: DEMO_TOOLS.length,
    permissionMode: 'interactive',
  });

  const [activeView, setActiveView] = useState<NavView>(client.sample ? 'dynamic' : 'overview');
  const [staticSubTab, setStaticSubTab] = useState<'code' | 'manifest' | 'elf'>('code');
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot>(DEMO_WORKSPACE);
  const [openDrafts] = useState(() => new Map<string, Scratch>());
  const memory = useMemo(() => openDrafts.get(workspace.id) ?? new Map<string, unknown>(), [openDrafts, workspace.id]);
  React.useLayoutEffect(() => { openDrafts.set(workspace.id, memory); }, [openDrafts, memory, workspace.id]);
  const activeWorkspace = React.useRef(workspace.id);
  const eventHistory = React.useRef(new Map<string, DynamicEvent[]>());
  const [tabs,setTabs] = useState<WorkspaceTab[]>([]);
  const [changing,setChanging] = useState(false);
  const changingRef=React.useRef(false);
  const views=React.useRef(new Map<string,{view:NavView; sub:'code'|'elf'|'manifest'; cls:string; line:number|null; messages:AiChatMessage[]}>());
  const previewSamples=React.useRef(new Map<string,WorkspaceSnapshot>());
  const [selectedClassName, setSelectedClassName] = useState<string>(
    DEMO_WORKSPACE.classes[0].className
  );
  const [classDetail, setClassDetail] = useState<ClassDetail | null>(
    DEMO_CLASS_DETAILS[DEMO_WORKSPACE.classes[0].className]
  );
  const [highlightLine, setHighlightLine] = useState<number | null>(24);

  // Explosion state
  const [explosionCasting, setExplosionCasting] = useState(false);
  const [liveStages, setLiveStages] = useState<ExplosionReport['stages'] | null>(null);
  const [liveMana, setLiveMana] = useState(100);

  // Plugins & Tools
  const [plugins, setPlugins] = useState<PluginInfo[]>(DEMO_PLUGINS);
  const [registryTools, setTools] = useState<ToolDescriptor[]>(DEMO_TOOLS);
  const dexOnly=/\.dex$/i.test(workspace.fileName);
  const tools=dexOnly ? registryTools.filter(t=>['ReadStatic','WriteAnnotation'].includes(t.permissionScope)&&!/^(apk\.|elf\.|rules\.|static\.resources$)/.test(t.id)) : registryTools;
  const [selectedRunnerTool, setSelectedRunnerTool] = useState<ToolDescriptor | null>(null);
  const [invocations, setInvocations] = useState<ToolInvocationRecord[]>(DEMO_INVOCATIONS);

  // Dynamic Analysis
  const [devices, setDevices] = useState<DynamicDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [instanceId, setInstanceId] = useState<string>();
  const ownedSelections = React.useRef(new Map<string,string>());
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [probes, setProbes] = useState<ProbeTemplate[]>(DEMO_PROBES);
  const [dynamicSession, setDynamicSession] = useState<DynamicSessionInfo | null>(null);
  const [dynamicEvents, setDynamicEvents] = useState<DynamicEvent[]>(
    client.getInitialDemoDynamicEvents()
  );

  // Chomusuke AI Drawer
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfig>(DEMO_AI_CONFIG);
  const [aiMessages, setAiMessages] = useState<AiChatMessage[]>(DEMO_AI_MESSAGES);
  const [aiSending, setAiSending] = useState(false);

  // Overlays
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const [uploadOpen, setUploadOpen] = useState(false);

  const deviceRequest = React.useRef(0);
  const selectDevice = useCallback(async (id:string, generation?: string) => {
    if (dynamicSession && id !== selectedDeviceId) {
      setNotice('当前会话仍在运行，请先断开会话再切换设备');
      return;
    }
    const request = ++deviceRequest.current;
    if (generation && id) ownedSelections.current.set(id, generation);
    const instance = ownedSelections.current.get(id);
    setInstanceId(instance);
    setSelectedDeviceId(id);
    setProcesses([]);
    if (!id) return;
    try {
      if (instance) {
        const result = await client.invokeTool('emulator.sandbox_status', {target:'preset', instanceId:instance});
        const guest = result.data as {owned?:boolean; instanceId?:string; device?:{serial?:string}} | undefined;
        if (request !== deviceRequest.current) return;
        if (!result.ok || !guest?.owned || guest.instanceId !== instance || guest.device?.serial !== id) {
          setNotice('专属沙箱实例已失效，请重新启动或选择设备');
          return;
        }
      }
      const found = await client.getProcesses(id);
      if(request===deviceRequest.current) setProcesses(found);
    } catch(e) {
      if(request===deviceRequest.current) setNotice('读取设备进程失败 · '+String(e));
    }
  }, [client, dynamicSession, selectedDeviceId]);
  const bootstrap = useCallback(async () => {
    const { live, health: h } = await client.checkHealth();
    await loadSettings();
    setIsLive(live);
    setHealth(h);

    const [ws, plg, tls, inv, prb, aiCfg] = await Promise.all([
      client.getCurrentWorkspace(),
      client.getPlugins(),
      client.getTools(),
      client.getInvocations(),
      client.getProbes(),
      client.getAiConfig(),
    ]);

    activeWorkspace.current = ws.id;
    setWorkspace(ws);
    if(live) setTabs(await client.requestJson<WorkspaceTab[]>('/api/workspaces'));
    else if(ws.id){previewSamples.current.set(ws.id,ws); setTabs([{id:ws.id,fileName:ws.fileName,...ws.summary}]);}
    setPlugins(plg);
    setTools(tls);
    setInvocations(inv);
    setProbes(prb);
    setAiConfig(aiCfg);
    if (live) {
      setAiMessages([]);
      setDynamicEvents([]);
      setHighlightLine(null);
    }

    if (ws.classes.length > 0) {
      const firstCls = ws.classes[0].className;
      setSelectedClassName(firstCls);
      const detail = await client.getClassDetail(firstCls);
      setClassDetail(detail);
    } else {
      setSelectedClassName('');
      setClassDetail(null);
    }

  }, [client,loadSettings]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!isLive) return;
    return client.connectWebSocket((evt) => {
      if (evt.type === 'tool.invoked' && evt.payload) {
        setInvocations((prev) => [evt.payload as ToolInvocationRecord, ...prev].slice(0, 80));
      } else if (evt.type === 'dynamic.event' && evt.payload) {
        const event = evt.payload as DynamicEvent;
        const sample = event.payload?.workspaceId;
        if (typeof sample !== 'string' || !sample) return;
        const history = [event, ...(eventHistory.current.get(sample) ?? [])].slice(0, 200);
        eventHistory.current.set(sample, history);
        if (sample === activeWorkspace.current) setDynamicEvents(history);
      } else if (evt.type === 'dynamic.session_ended' && evt.payload) {
        const ended = evt.payload as {
          sessionId?: string;
          packageName?: string;
          pid?: number;
          reason?: string;
        };
        setDynamicSession((cur) => {
          if (cur && ended.sessionId && cur.sessionId === ended.sessionId) {
            setNotice(
              `动态会话已结束 · ${ended.packageName || cur.packageName} (PID ${ended.pid ?? cur.pid})${
                ended.reason ? `：${ended.reason}` : '，应用重启后可点击“附加进程”重新接入'
              }`
            );
            return null;
          }
          return cur;
        });
      } else if (evt.type === 'explosion.stage' && evt.payload) {
        const p = evt.payload as { workspaceId: string; stages?: ExplosionReport['stages']; manaRemaining?: number };
        if (p.workspaceId !== activeWorkspace.current) return;
        if (p.stages) setLiveStages(p.stages);
        if (typeof p.manaRemaining === 'number') setLiveMana(p.manaRemaining);
      }
    });
  }, [isLive, client]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if(document.querySelector('.onboard[open]'))return;
      if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='f'){if(document.querySelector('dialog[open]'))return;e.preventDefault();setSearchSeed('');setActiveView('static');setSearchRequest(n=>n+1);return;}
      if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==='o'){if(document.querySelector('dialog[open]'))return;e.preventDefault();setUploadOpen(true);return;}
      if ((e.ctrlKey||e.metaKey)&&e.key===',') {e.preventDefault();setSettingsOpen(true);return;}
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]')) return;
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleSelectClass = useCallback(
    async (className: string, line?: number) => {
      const request=++classRequest.current;
      setSelectedClassName(className);
      setHighlightLine(line ?? null);
      try{const detail = await client.getClassDetail(className);
      if(request===classRequest.current)setClassDetail(detail);}catch(e){if(request===classRequest.current){setClassDetail(null);setNotice(String(e))}}
    },
    [client]
  );

  const handleJumpToClass = useCallback(
    (className: string, line?: number) => {
      setActiveView('static');
      setStaticSubTab('code');
      navigate(n => n + 1);
      void handleSelectClass(className, line);
    },
    [handleSelectClass]
  );

  const handleJumpToFinding = useCallback(
    (finding: SecurityFinding) => {
      setActiveView('static');
      if (finding.location.className) {
        setStaticSubTab('code');
        void handleSelectClass(finding.location.className, finding.location.line);
      } else if (finding.location.file.endsWith('.so')) {
        setStaticSubTab('elf');
      } else {
        setStaticSubTab('manifest');
      }
    },
    [handleSelectClass]
  );

  const handleCastExplosion = useCallback(async () => {
    if (dexOnly) {setNotice('独立 DEX 已索引，请在基础档案选择类后阅读代码');return}
    if (explosionCasting) return;
    setActiveView('overview');
    setExplosionCasting(true);
    setLiveMana(100);
    try {
      const report = await client.runExplosion((stages, mana) => {
        setLiveStages(stages);
        setLiveMana(mana);
      });
      setWorkspace((prev) => ({ ...prev, explosion: report }));
      setLiveStages(report.stages);
      setLiveMana(report.manaRemaining);
      if (isLive) {
        const refreshed = await client.getCurrentWorkspace();
        setWorkspace(refreshed);
        setInvocations(await client.getInvocations());
      }
    } catch(error) { setNotice(String(error)); } finally {
      setExplosionCasting(false);
    }
  }, [explosionCasting, client, isLive,dexOnly]);

  const handleSendAi = useCallback(
    async (prompt: string) => {
      setAiDrawerOpen(true);
      const userMsg: AiChatMessage = {
        id: `usr_${Date.now()}`,
        role: 'user',
        content: prompt,
        timestamp: new Date().toTimeString().slice(0, 8),
      };
      setAiMessages((prev) => [...prev, userMsg]);
      setAiSending(true);
      try {
        const reply = await client.sendAiMessage(prompt, aiMessages, {
          activeClass: settings.agent.includeContext && activeView === 'static' ? selectedClassName : undefined,
          activeView,
        });
        setAiMessages((prev) => [...prev, reply]);
        if (reply.toolCalls?.length) {
          const newRecs: ToolInvocationRecord[] = reply.toolCalls.map((tc) => ({
            id: tc.id,
            toolId: tc.toolId,
            pluginId: 'plugin.chomusuke-ai',
            source: 'builtinAi',
            timestamp: reply.timestamp,
            durationMs: tc.durationMs,
            ok: tc.status === 'completed',
            args: tc.args,
            summary: tc.summary,
          }));
          setInvocations((prev) => [...newRecs, ...prev].slice(0, 80));
        }
      } catch(error) { setNotice(String(error)); } finally {
        setAiSending(false);
      }
    },
    [client, aiMessages, activeView, selectedClassName, settings.agent.includeContext]
  );

  const changeWorkspace = async (operation: () => Promise<WorkspaceSnapshot>, closing?:string) => {
    if(changingRef.current || explosionCasting || aiSending || !!dynamicSession) {
      throw Error('请先结束当前任务，再切换样本');
    }
    changingRef.current=true; setChanging(true);
    try{
      const ws=await operation();
      if(workspace.id!==ws.id && workspace.id) views.current.set(workspace.id,{view:activeView,sub:staticSubTab,cls:selectedClassName,line:highlightLine,messages:aiMessages});
      if(closing){openDrafts.delete(closing);clearPluginDrafts(closing);views.current.delete(closing);previewSamples.current.delete(closing);eventHistory.current.delete(closing);}
      if(!client.isLive && ws.id)previewSamples.current.set(ws.id,ws);
      if(client.isLive)setTabs(await client.requestJson('/api/workspaces'));
      else setTabs([...previewSamples.current.values()].map(w=>({id:w.id,fileName:w.fileName,...w.summary})));
      if(ws.id===workspace.id)return;
      if(client.isLive){
        ++deviceRequest.current;
        setSelectedDeviceId('');setInstanceId(undefined);setProcesses([]);
      }
      const view=views.current.get(ws.id);
      ++classRequest.current;
      activeWorkspace.current = ws.id;
      setClassDetail(null);setWorkspace(ws);setLiveStages(null);setDynamicEvents(eventHistory.current.get(ws.id) ?? []);setDynamicSession(null);
      setSelectedRunnerTool(null);setSearchRequest(0);navigate(0);setReturnToDynamic(false);setFromDossier(false);setTraceDraft(null);setAiMessages(view?.messages??[]);setStaticSubTab(view?.sub??'code');
      setActiveView(view?.view??(/\.dex$/i.test(ws.fileName)?'dossier':'overview'));setHighlightLine(view?.line??null);
      const cls=view?.cls || ws.classes[0]?.className || '';
      setSelectedClassName(cls);
      if(cls)await handleSelectClass(cls,view?.line??undefined);
    }finally{changingRef.current=false;setChanging(false);}
  };
  const handleUploadApk=(file:File)=>changeWorkspace(()=>client.uploadApkFile(file));
  const handleOpenApkPath=(path:string)=>changeWorkspace(()=>client.openApkPath(path));
  const activate=(id:string)=>{if(id!==workspace.id)void changeWorkspace(async()=>client.isLive?
      client.requestJson<WorkspaceSnapshot>('/api/workspaces/'+encodeURIComponent(id)+'/activate',{method:'POST'}):previewSamples.current.get(id)!
    ).catch(e=>setNotice(String(e)))};
  const closeTab=(id:string)=>void changeWorkspace(async()=>{
    if(client.isLive) {
      const r=await client.requestJson<{workspace:WorkspaceSnapshot|null}>('/api/workspaces/'+encodeURIComponent(id),{method:'DELETE'});
      return r.workspace??await client.getCurrentWorkspace();
    }
    return (id!==workspace.id?workspace:[...previewSamples.current.values()].find(w=>w.id!==id)) ??
      {...DEMO_WORKSPACE,id:'',fileName:'',classes:[],explosion:null};
  },id).catch(e=>setNotice(String(e)));
  const navItems: {
    id: NavView;
    label: string;
    short: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'overview', label: 'Explosion 总览', short: 'Explode', icon: LayoutDashboard },
    { id: 'dossier', label: '基础档案', short:'档案', icon: FileArchive },
    { id: 'static', label: 'Arcane Codex 静态', short: 'Codex', icon: Code2 },
    { id: 'dynamic', label: 'Resonance 动态', short: 'Dynamic', icon: Activity },
    { id: 'plugins', label: 'Grimoire 插件', short: 'Plugins', icon: BookOpen },
    { id: 'mcp', label: 'Familiar Gate AI/MCP', short: 'AI / MCP', icon: PlugZap },
  ];

  const openGlobalSearch = useCallback((initialQuery?: string) => {
    setSearchSeed(initialQuery || '');
    setActiveView('static');
    setSearchRequest((n) => n + 1);
  }, []);

  const contextMenuActions = useMemo(
    () => ({
      activeView,
      setActiveView,
      openApk: () => setUploadOpen(true),
      openPalette: () => setPaletteOpen(true),
      openGlobalSearch,
      openSettings: () => setSettingsOpen(true),
      toggleAiDrawer: () => setAiDrawerOpen((v) => !v),
      aiDrawerOpen,
      triggerExplosion: () => void handleCastExplosion(),
      canExplode: !dexOnly && Boolean(workspace.id) && !explosionCasting,
      askAi: (prompt: string) => void handleSendAi(prompt),
      refreshEngine: () => void bootstrap(),
      isLive,
    }),
    [
      activeView,
      openGlobalSearch,
      aiDrawerOpen,
      handleCastExplosion,
      workspace.id,
      explosionCasting,
      handleSendAi,
      bootstrap,
      isLive,
    ]
  );

  return (
    <WorkspaceMemory.Provider value={memory}>
    <ToolCatalog.Provider value={{ tools, open: tool => {
      setSelectedRunnerTool({...tool});
      setActiveView('plugins');
    } }}>
    <ContextMenuProvider actions={contextMenuActions}>
    <div className="app-frame flex flex-col bg-[color:var(--surface-low,#050508)] text-[#f5f2fa] overflow-hidden select-none">
      {/* Top Luxury Obsidian Desktop Titlebar (Tauri v2 Ready) */}
      <Titlebar onError={setNotice}
        className="desktop-titlebar h-[44px] pl-3 bg-[color:var(--surface-low,#0b0913)]/95 backdrop-blur-xl border-b border-white/[0.07] flex items-center justify-between gap-3 shrink-0 z-20 shadow-[inset_0_-1px_0_rgba(217,164,65,0.12)]"
      >
        {/* Brand Emblem & Active APK */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="relative">
              <MeguminCrest className="w-8 h-8" />
            </div>
            <div className="leading-none">
              <div className="font-arcane font-bold tracking-[0.16em] text-[14px] text-white flex items-center gap-2">
                <span>MEGUMIN</span>
                <span className="font-mono-code text-[9.5px] tracking-normal px-1.5 py-0.5 rounded bg-[#d9a441]/15 text-[#f6d27a] border border-[#d9a441]/35">
                  {import.meta.env.VITE_MEGUMIN_TRIAL ? '本地试用' : 'v' + health.version}
                </span>
              </div>
              <div className="text-[10px] text-[#7e7496] tracking-wider mt-0.5">
                {t('subtitle')}
              </div>
            </div>
          </div>

          <div className="h-5 w-px bg-white/[0.09] hidden sm:block" />

          <WorkspaceTabBar tabs={tabs} active={workspace.id} base={client.baseUrl} disabled={changing||explosionCasting||aiSending||!!dynamicSession} activate={activate} close={closeTab} add={()=>setUploadOpen(true)} />
        </div>

        {client.sample && client.isTauriDesktop && (
          <button className="command leave-sample" onClick={() => location.search = ''}>退出示例</button>
        )}
        {/* Center Raycast-Style Glass Command Launcher */}
        <button
          onClick={() => setPaletteOpen(true)}
          className="title-search hidden md:flex items-center justify-between gap-4 w-full max-w-md px-3.5 py-1.5 rounded-xl bg-[color:var(--surface-low,#07060c)]/90 hover:bg-[color:var(--surface-high,#120e1e)] border border-white/[0.08] hover:border-[#d9a441]/45 text-xs text-[#83799a] transition-all cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="w-3.5 h-3.5 text-[#f6d27a]" />
            <span>{t('command')}</span>
          </span>
          <kbd className="text-[10px] font-mono-code px-1.5 py-0.5 rounded bg-white/[0.06] text-[#d6cee8] border border-white/[0.1]">
            Ctrl K
          </kbd>
        </button>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleCastExplosion}
            disabled={dexOnly||explosionCasting || !workspace.id}
            className="explosion-btn px-4 py-1.5 rounded-xl text-[11.5px] font-arcane font-bold text-white tracking-[0.12em] flex items-center gap-1.5 cursor-pointer disabled:opacity-75"
          >
            <Flame className="w-3.5 h-3.5 text-[#fef3c7]" />
            <span>{dexOnly?'DEX · 仅静态':t(explosionCasting?'analyzing':'analyze')}</span>
          </button>

          <button
            onClick={() => setActiveView('mcp')}
            className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#9d6bff]/14 hover:bg-[#9d6bff]/24 border border-[#9d6bff]/35 text-[11px] font-mono-code text-[#dccaff] cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <span>MCP · {tools.length}</span>
          </button>

          <button
            onClick={() => { if (!client.sample) void bootstrap(); }}
            className={`hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-mono-code border cursor-pointer ${
              isLive
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-[#d9a441]/12 border-[#d9a441]/30 text-[#f6d27a]'
            }`}
            title={
              isLive
                ? '已直连本地 Rust 引擎'
                : client.sample ? '正在使用合成记录' : '未连接引擎，点击重试'
            }
          >
            {isLive ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            <span>{isLive ? '本地引擎' : client.sample ? '合成示例' : '离线预览'}</span>
          </button>

          <button
            aria-label={t('assistant')} aria-expanded={aiDrawerOpen}
            onClick={() => setAiDrawerOpen((v) => !v)}
            className={`flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-xl border text-xs font-medium transition-all cursor-pointer ${
              aiDrawerOpen
                ? 'bg-[#9d6bff]/20 border-[#d9a441]/50 text-white shadow-[0_0_20px_-8px_rgba(157,107,255,0.75)]'
                : 'bg-[color:var(--surface-high,#141022)] border-white/[0.08] text-[#c7bfd8] hover:text-white'
            }`}
          >
            <img
              src="./assets/chomusuke-avatar.jpg"
              alt=""
              className="w-6 h-6 rounded-lg object-cover border border-[#d9a441]/45"
            />
            <span className="hidden sm:inline">{t('assistant')}</span>
          </button>
        </div>
        <WindowControls onError={setNotice} />
      </Titlebar>

      {/* Main Layout */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Luxury Far-Left Vertical Navigation Rail */}
        <nav className="w-[70px] shrink-0 bg-[color:var(--surface-low,#08070e)] border-r border-white/[0.07] flex flex-col items-center py-3.5 gap-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                disabled={dexOnly && (item.id==='dynamic'||item.id==='overview')}
                onClick={() => setActiveView(item.id)}
                title={t(item.id)} aria-label={t(item.id)} aria-current={active?'page':undefined}
                className={`relative group w-[54px] py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                  active
                    ? 'bg-gradient-to-b from-[#e63946]/22 to-[#d9a441]/10 text-[#f6d27a] border border-[#d9a441]/40 shadow-[0_0_24px_-8px_rgba(230,57,70,0.8)]'
                    : 'text-[#7c7296] hover:text-white hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                {active && (
                  <motion.span layoutId="nav-highlight" transition={{duration:settings.appearance.motion==="reduced"?0:.18}} className="absolute -left-[8px] top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-gradient-to-b from-[#f6d27a] to-[#e63946]" />
                )}
                <Icon className={`w-[18px] h-[18px] ${active ? 'text-[#ff5c77]' : ''}`} />
                <span className="text-[9px] font-mono-code tracking-tight">{!settings.appearance.chuunibyou && item.id === 'static' ? '静态分析' : !settings.appearance.chuunibyou && item.id === 'mcp' ? 'AI / MCP' : t(item.id)}</span>
              </button>
            );
          })}
          <div className="rail-settings"><button title="中二模式" aria-label="中二模式" aria-pressed={settings.appearance.chuunibyou} onClick={()=>void save({...settings,appearance:{...settings.appearance,chuunibyou:!settings.appearance.chuunibyou}}).catch(e=>setNotice(String(e)))}><WandSparkles size={18}/><span>中二模式</span></button>
            <button aria-label={t('settings')} title={t('settings')+' (Ctrl+,)'} onClick={()=>setSettingsOpen(true)}><SettingsIcon size={18}/><span>{t('settings')}</span></button></div>
        </nav>

        {/* Center Active View */}
        <SplitPane id="assistant" collapsed={aiDrawerOpen ? undefined : 'last'} initial={[.73,.27]}>
        <main className="workspace-root flex-1 min-w-0 h-full overflow-hidden select-text">
          {!dexOnly && activeView === 'overview' && (
            <OverviewView onOpenApk={()=>setUploadOpen(true)}
              workspace={workspace}
              explosionCasting={explosionCasting}
              liveStages={liveStages}
              liveMana={liveMana}
              onCastExplosion={handleCastExplosion}
              onJumpToFinding={handleJumpToFinding}
              onAskAiAboutFinding={(f) =>
                void handleSendAi(`请详细分析安全告警 [${f.ruleId}] ${f.title} 的原理、位置与修复代码建议`)
              }
              onOpenStaticTab={(sub) => {
                setStaticSubTab(sub);
                navigate(n => n + 1);
                setActiveView('static');
              }}
              onOpenDynamic={() => setActiveView('dynamic')}
            />
          )}

          <WorkspaceView key={'dossier/'+workspace.id} active={activeView==='dossier'||(dexOnly&&['overview','dynamic'].includes(activeView))}>
            <DossierView key={workspace.id} workspace={workspace} jump={(name,line)=>{setFromDossier(true);setReturnToDynamic(false);handleJumpToClass(name,line)}}/>
          </WorkspaceView>
          <WorkspaceView key={'static/'+workspace.id} active={activeView === 'static'}>
            <StaticCodexView key={workspace.id} active={activeView === 'static'} navigation={navigation}
              returnLabel={fromDossier?'返回基础档案':'返回动态分析'}
              onReturn={fromDossier?()=>{setFromDossier(false);setActiveView('dossier')}:returnToDynamic ? () => { setReturnToDynamic(false); setActiveView('dynamic'); } : undefined} searchRequest={searchRequest} searchSeed={searchSeed} onProbe={v=>{setTraceDraft(v);setActiveView("dynamic")}}
              workspace={workspace}
              activeSubTab={staticSubTab}
              onChangeSubTab={setStaticSubTab}
              selectedClassName={selectedClassName}
              classDetail={classDetail}
              highlightLine={highlightLine}
              onSelectClass={(cls, line) => void handleSelectClass(cls, line)}
              onAskAiAboutClass={(cls) =>
                void handleSendAi(`请分析类 ${cls} 的核心逻辑、潜在风险及关键外部调用`)
              }
              onAskAiAboutFinding={(f) =>
                void handleSendAi(`请详细分析安全告警 [${f.ruleId}] ${f.title} 的原理与修复方案`)
              }
              onAskAiPrompt={(p) => void handleSendAi(p)}
            />
          </WorkspaceView>
          {!dexOnly && <WorkspaceView key={'dynamic/'+workspace.id} active={activeView === 'dynamic'}>
            <React.Suspense fallback={<p className="empty-pane">正在载入动态工作台…</p>}><DynamicWorkbench active={activeView === 'dynamic'} workspace={workspace} key={workspace.id} workspaceId={workspace.id} pkg={workspace.summary.packageName}
              devices={devices} processes={processes} probes={probes} session={dynamicSession} events={dynamicEvents}
              selectedDevice={selectedDeviceId} instanceId={instanceId} selectDevice={selectDevice} refresh={() => { void client.getDynamicDevices().then(setDevices).catch(e => setNotice(String(e))); }}
              setSession={setDynamicSession} draft={traceDraft} source={classDetail} openSettings={() => setSettingsOpen('runtime')}
              jump={(name,line) => { setFromDossier(false);setReturnToDynamic(true); handleJumpToClass(name, line); }}
              ask={prompt => void handleSendAi(prompt)} /></React.Suspense>
          </WorkspaceView>}
          <WorkspaceView key={'plugins/'+workspace.id} active={activeView === 'plugins'}>
            <GrimoirePluginsView workspaceId={workspace.id} currentClass={selectedClassName} sessionId={dynamicSession?.sessionId} deviceId={selectedDeviceId} instanceId={instanceId}
              plugins={plugins}
              tools={tools}
              initialTool={selectedRunnerTool}
              onTogglePlugin={async (id, enabled) => {
                const updated = await client.togglePlugin(id, enabled);
                await loadSettings();setTools(await client.getTools());
                setPlugins((prev) => prev.map((p) => (p.id === id ? updated : p)));
              }}
              onReloadPlugins={async () => {
                setPlugins(await client.reloadPlugins());
                setTools(await client.getTools());
              }}
              onInvokeTool={async (toolId, args) => {
                const rec = await client.invokeTool(toolId, args);
                if (rec.ok && (toolId==='dynamic.detach' ||
                    (toolId==='synergy.stop' && (rec.data as {detached?:boolean})?.detached))) {
                  setDynamicSession(cur=>cur && cur.sessionId===args.sessionId ? null : cur);
                }
                setInvocations((prev) => [rec, ...prev].slice(0, 80));
                return rec;
              }}
            />
          </WorkspaceView>
          <WorkspaceView key={'mcp/'+workspace.id} active={activeView === 'mcp'}>
            <FamiliarGateView
              health={health}
              aiConfig={aiConfig}
              invocations={invocations}
              onSaveAiConfig={async (cfg) => {
                const updated = await client.saveAiConfig(cfg);
                setAiConfig(updated); await loadSettings();
              }}
              onChangePermissionMode={async (mode: PermissionMode) => {
                const next = await client.setPermissionMode(mode); await loadSettings();
                setHealth((prev) => ({ ...prev, permissionMode: next }));
              }}
            />
          </WorkspaceView>
        </main>

        {/* Right Dockable Chomusuke AI Familiar */}
        <ChomusukeDrawer
          open
          onClose={() => setAiDrawerOpen(false)}
          messages={aiMessages}
          aiConfig={aiConfig}
          activeClass={activeView === 'static' ? selectedClassName : undefined}
          sending={aiSending}
          onSend={(p) => void handleSendAi(p)}
          onJumpToClass={handleJumpToClass}
          onOpenSettings={() => setSettingsOpen(true)}
        /></SplitPane>
      </div>

      {/* Swiss-Precision Bottom Telemetry Bar */}
      <footer className="h-[26px] px-4 bg-[color:var(--surface-low,#07060c)] border-t border-white/[0.07] flex items-center justify-between text-[10px] font-mono-code text-[#7c7294] shrink-0 tabular-nums">
        <div className="flex items-center gap-3 truncate">
          <span className="text-[#f6d27a] flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[#ff4760]" />
            {!isLive ? '示例数据' : workspace.explosion
              ? `${t('done')} (${(workspace.explosion.totalDurationMs / 1000).toFixed(2)}s)`
              : t('ready')}
          </span>
          <span>·</span>
          <span>
            {workspace.summary.classCount} 个类 · {workspace.summary.methodCount} 个方法 ·{' '}
            {workspace.nativeLibs.length} ELF · {workspace.findings.length} 条发现
          </span>
        </div>
        <div className="hidden md:flex items-center gap-3 shrink-0">
          <span>
            {t('plugins')} · {plugins.filter((p) => p.enabled).length}/{plugins.length} 已启用
          </span>
          <span>·</span>
          <span>权限 · {term(health.permissionMode)}</span>
          <span>·</span>
          <span className={isLive ? 'text-emerald-400' : 'text-[#f6d27a]'}>
            {isLive ? client.baseUrl : client.sample ? '示例模式' : '未连接引擎'}
          </span>
        </div>
      </footer>

      {ready && ((!client.sample && !saved.appearance.onboardingCompleted) || rerunWizard) && <OnboardingWizard finished={()=>setRerunWizard(false)} />}
      {settingsOpen && <SettingsModal initial={settingsOpen === 'runtime' ? 'runtime' : 'appearance'} onWizard={()=>{setSettingsOpen(false);setRerunWizard(true)}} close={()=>setSettingsOpen(false)} onApplied={()=>{void Promise.all([client.getAiConfig(),client.checkHealth(),client.getTools(),client.getPlugins()]).then(([a,h,t,p])=>{setAiConfig(a);setHealth(h.health);setTools(t);setPlugins(p)})}}/>}
      {exportNotice && !notice && <button role="status" className="app-notice" onClick={()=>setExportNotice('')}>{exportNotice} ×</button>}
      {notice && <button role="alert" className="app-notice" onClick={()=>setNotice('')}>{notice} ×</button>}
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        workspace={workspace}
        tools={tools}
        onJumpToClass={handleJumpToClass}
        onTriggerExplosion={handleCastExplosion}
        onRunTool={(tool) => {
          setSelectedRunnerTool(tool);
          setActiveView('plugins');
        }}
        onAskAi={(p) => void handleSendAi(p)}
      />

      <ApkUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        isLiveBackend={isLive}
        onDemo={async file=>{
          if(workspace.sha256?.toLowerCase()!==demoHash)await handleUploadApk(file);
          setActiveView('dynamic');
        }}
        onUploadFile={handleUploadApk}
        onOpenPath={handleOpenApkPath}
      />
    </div>
    </ContextMenuProvider>
    </ToolCatalog.Provider>
    </WorkspaceMemory.Provider>
  );
}

export default App;
