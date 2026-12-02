import {usePrefs} from '../settings';
import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Pause,
  Play,
  Plug,
  Radio,
  RefreshCw,
  Shield,
  Smartphone,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  DynamicDevice,
  DynamicEvent,
  DynamicSessionInfo,
  ProbeTemplate,
  ProcessInfo,
} from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';

interface DynamicResonanceViewProps {
  devices: DynamicDevice[];
  processes: ProcessInfo[];
  probes: ProbeTemplate[];
  session: DynamicSessionInfo | null;
  events: DynamicEvent[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  onRefreshDevices: () => void;
  onAttach: (packageName: string) => Promise<void>;
  onDetach: () => Promise<void>;
  onDeployProbe: (probeId: string, customScript?: string) => Promise<void>;
  onEmitSampleEvent: () => void;
  onClearEvents: () => void;
  onJumpToClass: (className: string) => void;
}

export const DynamicResonanceView: React.FC<DynamicResonanceViewProps> = ({
  devices,
  processes,
  probes,
  session,
  events,
  selectedDeviceId,
  onSelectDevice,
  onRefreshDevices,
  onAttach,
  onDetach,
  onDeployProbe,
  onEmitSampleEvent,
  onClearEvents,
  onJumpToClass,
}) => {
  const {t,settings}=usePrefs();
  const [selectedPkg, setSelectedPkg] = useState(processes[0]?.name || 'com.crimson.vault');
  const [selectedProbeId, setSelectedProbeId] = useState(probes[0]?.id || 'probe.crypto');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [paused, setPaused] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(events[1]?.id || events[0]?.id || null);
  const [busy, setBusy] = useState(false);

  const selectedProbe = probes.find((p) => p.id === selectedProbeId) || probes[0];
  const activeEvent = events.find((e) => e.id === selectedEventId) || events[0] || null;

  const filteredEvents = useMemo(() => {
    if (categoryFilter === 'all') return events;
    return events.filter((e) => e.category === categoryFilter);
  }, [events, categoryFilter]);

  const handleAttachClick = async () => {
    setBusy(true);
    try {
      if (session) await onDetach();
      else await onAttach(selectedPkg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[color:var(--surface-low,#0b0912)]">
      {/* Top Embedded ADB & Session Control Bar */}
      <div className="px-5 py-3 bg-[color:var(--surface-high,#13101e)] border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#ff5263]" />
            <select
              value={selectedDeviceId}
              onChange={(e) => onSelectDevice(e.target.value)}
              className="bg-[color:var(--surface-low,#0b0912)] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs text-white font-mono-code focus:outline-none focus:border-[#e63946]/60"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} [{d.engine}]
                </option>
              ))}
            </select>
            <button
              onClick={onRefreshDevices}
              className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-[#a79db9] hover:text-white cursor-pointer"
              title="刷新纯 Rust ADB 设备探测"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-[#8d82a3]">目标进程:</span>
            <select
              value={selectedPkg}
              onChange={(e) => setSelectedPkg(e.target.value)}
              disabled={Boolean(session)}
              className="bg-[color:var(--surface-low,#0b0912)] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs text-[#fcd34d] font-mono-code focus:outline-none disabled:opacity-60"
            >
              {processes.map((p) => (
                <option key={p.pid} value={p.name}>
                  {p.name} (PID {p.pid})
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={handleAttachClick}
            disabled={busy}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
              session
                ? 'bg-[#e63946]/20 hover:bg-[#e63946]/30 border border-[#e63946]/50 text-[#ff8590]'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
          >
            {session ? <Square className="w-3.5 h-3.5" /> : <Plug className="w-3.5 h-3.5" />}
            <span>{session ? `Detach (PID ${session.pid})` : 'Attach 内置探针引擎'}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono-code">
          <span
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
              session
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                : 'bg-white/[0.04] border-white/[0.08] text-[#8d83a3]'
            }`}
          >
            <Radio className={`w-3 h-3 ${session ? 'animate-pulse text-emerald-400' : ''}`} />
            {session ? `RESONANCE ACTIVE · ${session.engine}` : 'STANDBY · NO ACTIVE SESSION'}
          </span>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-12 overflow-hidden">
        {/* Left: Defensive Telemetry Probe Library */}
        <div className="xl:col-span-5 border-r border-white/[0.08] flex flex-col min-h-0 bg-[color:var(--surface-high,#100d19)]">
          <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#fcd34d]" />
              <span className="text-xs font-display font-semibold text-white">
                内置防御性遥测探针库 (In-Process Probes)
              </span>
            </div>
            <span className="text-[10.5px] font-mono-code text-[#8b81a3]">frida-rust / ADB</span>
          </div>

          <div className="p-3 space-y-2 overflow-y-auto max-h-[46%] border-b border-white/[0.07]">
            {probes.map((probe) => {
              const isSelected = selectedProbe?.id === probe.id;
              const isActive = session?.activeProbes.includes(probe.id);
              return (
                <div
                  key={probe.id}
                  onClick={() => setSelectedProbeId(probe.id)}
                  className={`p-3 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[color:var(--surface-high,#1a1529)] border-[#e63946]/45'
                      : 'bg-[color:var(--surface-high,#13101d)] border-white/[0.06] hover:border-white/[0.15]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-white truncate">{probe.name}</span>
                      <span className="text-[10px] font-mono-code uppercase px-1.5 py-0.5 rounded bg-white/[0.06] text-[#c0b7d4]">
                        {probe.category}
                      </span>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeployProbe(probe.id);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                        isActive
                          ? 'bg-emerald-500/18 text-emerald-300 border border-emerald-500/40'
                          : 'bg-[#e63946]/18 hover:bg-[#e63946]/30 text-[#ff8490] border border-[#e63946]/35'
                      }`}
                    >
                      {isActive ? '已挂载' : '部署探针'}
                    </button>
                  </div>
                  <p className="text-[11.5px] text-[#9b91b0] mt-1 leading-relaxed">
                    {probe.description}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Probe Script Viewer */}
          <div className="flex-1 min-h-0 p-3 flex flex-col">
            {selectedProbe && (
              <SyntaxCodeView
                code={selectedProbe.scriptPreview}
                language="js"
                title={`${selectedProbe.id}.js · Declarative Telemetry Script`}
              />
            )}
          </div>
        </div>

        {/* Right: Live Telemetry Event Stream */}
        <div className="xl:col-span-7 flex flex-col min-h-0">
          {/* Live Telemetry Signal Oscilloscope Ribbon */}
          <div className="px-4 py-2 bg-[color:var(--surface-low,#0d0a16)] border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-2 text-[10.5px] font-mono-code">
              <span className="text-[#f6d27a]">{t('signal')}</span>
              <span className="text-[#6f6685]">·</span>
              <span className="text-[#a49bb6]">{events.length} telemetry frames</span>
            </div>
            <div className="flex items-end gap-1 h-5">
              {[28, 64, 42, 88, 52, 95, 36, 72, 60, 44, 82, 34, 58, 92, 48, 70].map((h, i) => {
                const isHot = h >= 80;
                return (
                  <span
                    key={i}
                    style={{ height: `${Math.max(20, (h + (events.length * 7) % 25) % 100)}%` }}
                    className={`w-1.5 rounded-t-sm transition-all duration-300 ${
                      isHot
                        ? 'bg-gradient-to-t from-[#e63946] to-[#f6d27a]'
                        : 'bg-[#9d6bff]/45'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Stream Toolbar */}
          <div className="px-4 py-2.5 bg-[color:var(--surface-high,#120f1c)] border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5">
              {['all', 'crypto', 'network', 'lifecycle', 'storage', 'trace'].map((cat) => (
                <button
                  key={cat}
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-code uppercase transition-colors cursor-pointer ${
                    categoryFilter === cat
                      ? 'bg-[#e63946]/20 text-white border border-[#e63946]/45'
                      : 'text-[#8e84a3] hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={onEmitSampleEvent}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-[#9d6bff]/18 hover:bg-[#9d6bff]/30 border border-[#9d6bff]/35 text-[#d4c0ff] flex items-center gap-1 cursor-pointer"
              >
                <Activity className="w-3 h-3" />
                <span>触发回放采样</span>
              </button>
              <button
                onClick={() => setPaused((p) => !p)}
                className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-[#b4abc7] cursor-pointer"
                title={paused ? '恢复流' : '暂停流'}
              >
                {paused ? <Play className="w-3.5 h-3.5 text-emerald-400" /> : <Pause className="w-3.5 h-3.5" />}
              </button>
              <button
                onClick={onClearEvents}
                className="p-1.5 rounded-lg bg-white/[0.04] hover:bg-[#e63946]/20 text-[#b4abc7] hover:text-[#ff7582] cursor-pointer"
                title="清空日志"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Event Rows */}
          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-white/[0.05]">
            {filteredEvents.map((ev) => {
              const selected = activeEvent?.id === ev.id;
              return (
                <div
                  key={ev.id}
                  onClick={() => setSelectedEventId(ev.id)}
                  className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    selected ? 'bg-[#e63946]/12 border-l-2 border-[#e63946]' : 'hover:bg-white/[0.025] border-l-2 border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-[11px] font-mono-code text-[#6f6685] shrink-0">
                      {ev.timestamp}
                    </span>
                    <span
                      className={`text-[10px] font-mono-code uppercase px-1.5 py-0.5 rounded shrink-0 ${
                        ev.severity === 'alert'
                          ? 'bg-[#e63946]/20 text-[#ff7582]'
                          : ev.severity === 'warn'
                          ? 'bg-amber-500/18 text-amber-300'
                          : 'bg-sky-500/15 text-sky-300'
                      }`}
                    >
                      {ev.category}
                    </span>
                    <span className="text-xs font-mono-code text-[#eee8fa] truncate">{ev.title}</span>
                  </div>
                  {ev.className && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToClass(ev.className!);
                      }}
                      className="text-[10.5px] font-mono-code text-[#fcd34d] hover:underline flex items-center gap-0.5 shrink-0 cursor-pointer"
                    >
                      <span>{ev.className.split('.').pop()}</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Payload Inspector */}
          {activeEvent && (
            <div className="h-[205px] shrink-0 border-t border-white/[0.08] p-3 bg-[color:var(--surface-low,#0e0b16)] flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-code text-[#fcd34d]">
                  Telemetry Payload · {activeEvent.probeId}
                </span>
                {activeEvent.className && (
                  <span className="font-mono-code text-[11px] text-[#9b91b0]">
                    {activeEvent.className}.{activeEvent.methodName}()
                  </span>
                )}
              </div>
              <div className="flex-1 min-h-0">
                <SyntaxCodeView
                  code={JSON.stringify(activeEvent.payload, null, 2)}
                  language="json"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
