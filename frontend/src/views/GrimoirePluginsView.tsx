import {usePrefs} from '../settings';
import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Box,
  Cpu,
  FileCode2,
  GitCommitHorizontal,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { PluginInfo, ToolDescriptor, ToolInvocationRecord } from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';

interface GrimoirePluginsViewProps {
  plugins: PluginInfo[];
  tools: ToolDescriptor[];
  initialTool?: ToolDescriptor | null;
  onTogglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
  onReloadPlugins: () => Promise<void>;
  onInvokeTool: (toolId: string, args: Record<string, unknown>) => Promise<ToolInvocationRecord>;
}

const HOOK_STAGES = [
  'PreWorkspaceLoad',
  'PostWorkspaceLoad',
  'PreDecompile',
  'PostDecompile',
  'OnFindingCreated',
  'OnDynamicEvent',
  'PreToolCall',
  'PostToolCall',
];

export const GrimoirePluginsView: React.FC<GrimoirePluginsViewProps> = ({
  plugins,
  tools,
  initialTool,
  onTogglePlugin,
  onReloadPlugins,
  onInvokeTool,
}) => {
  const {t,settings}=usePrefs();
  const [selectedTool, setSelectedTool] = useState<ToolDescriptor | null>(
    initialTool || tools[0] || null
  );
  const [argsJson, setArgsJson] = useState('{}');
  const [lastResult, setLastResult] = useState<ToolInvocationRecord | null>(null);
  const [running, setRunning] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  useEffect(() => {
    if (initialTool) {
      setSelectedTool(initialTool);
    }
  }, [initialTool]);

  useEffect(() => {
    if (!tools.length) {
      setSelectedTool(null);
    } else if (!selectedTool || !tools.some((t) => t.id === selectedTool.id)) {
      setSelectedTool(tools[0]);
    }
  }, [tools, selectedTool]);

  useEffect(() => {
    if (!selectedTool) return;
    if (selectedTool.id === 'dex.decompile_class') {
      setArgsJson(JSON.stringify({ className: 'com.crimson.vault.crypto.VaultCipher' }, null, 2));
    } else if (selectedTool.id === 'dex.search_strings') {
      setArgsJson(JSON.stringify({ query: 'AES/ECB' }, null, 2));
    } else if (selectedTool.id === 'rules.run_audit') {
      setArgsJson(JSON.stringify({ minSeverity: 'medium' }, null, 2));
    } else {
      setArgsJson('{}');
    }
    setParseError(null);
  }, [selectedTool?.id]);

  const handleRunTool = async () => {
    if (!selectedTool) return;
    setParseError(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(argsJson || '{}');
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Invalid JSON arguments');
      return;
    }
    setRunning(true);
    try {
      const res = await onInvokeTool(selectedTool.id, parsed);
      setLastResult(res);
    } finally {
      setRunning(false);
    }
  };

  const kindBadge = (kind: PluginInfo['kind']) => {
    if (kind === 'builtin_rust') {
      return {
        label: 'BUILTIN RUST',
        cls: 'bg-[#e63946]/18 text-[#ff7582] border border-[#e63946]/35',
        icon: Cpu,
      };
    }
    if (kind === 'wasm') {
      return {
        label: 'WASM SANDBOX',
        cls: 'bg-[#9d6bff]/18 text-[#c9adff] border border-[#9d6bff]/35',
        icon: Box,
      };
    }
    return {
      label: 'HARNESS PACK',
      cls: 'bg-amber-500/16 text-amber-300 border border-amber-500/35',
      icon: FileCode2,
    };
  };

  return (
    <div className="h-full overflow-y-auto megumin-atelier-bg p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[10px] font-arcane tracking-[0.24em] text-[#d9a441] uppercase">
            DeepSeek Harness Philosophy · One Registration, Four Surfaces
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <BookOpen className="w-5 h-5 text-[#f6d27a]" />
            <h1 className="text-xl font-display font-bold text-white">
              {t('pluginTitle')}
            </h1>
          </div>
          <p className="text-xs text-[#9b91b0] mt-1">
            所有内置 Rust 引擎、沙箱 WASM 与热重载 Skill 包共享同一份 ToolDescriptor：一次注册自动暴露至 GUI、内置 AI、MCP Server 与 CLI。
          </p>
        </div>

        <button
          onClick={async () => {
            setReloading(true);
            try {
              await onReloadPlugins();
            } finally {
              setReloading(false);
            }
          }}
          className="px-3.5 py-2 rounded-xl glass-panel-gold hover:brightness-110 text-xs font-medium text-white flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#f6d27a] ${reloading ? 'animate-spin' : ''}`} />
          <span>热重载外部 WASM / Skill 插件</span>
        </button>
      </div>

      {/* Harness Lifecycle Hook Pipeline Strip */}
      <section className="rounded-2xl glass-panel p-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-[11px] font-mono-code uppercase tracking-wider text-[#fcd34d] flex items-center gap-1.5">
            <GitCommitHorizontal className="w-4 h-4" />
            Harness Kernel Lifecycle Hook Pipeline
          </span>
          <span className="text-[11px] text-[#8b81a3]">
            {plugins.filter((p) => p.enabled).length}/{plugins.length} Plugins Active · {tools.length} Unified Tools
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2">
          {HOOK_STAGES.map((hook) => {
            const attached = plugins.filter((p) => p.enabled && p.hooks.includes(hook));
            return (
              <div
                key={hook}
                className="p-2.5 rounded-xl bg-[color:var(--surface-low,#0c0a13)] border border-white/[0.06] space-y-1.5"
              >
                <div className="text-[10.5px] font-mono-code text-[#e6dff5] truncate" title={hook}>
                  {hook}
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono-code">
                  <span className="text-[#786e8e]">hooks</span>
                  <span className={attached.length > 0 ? 'text-[#ff7582]' : 'text-[#5b536e]'}>
                    {attached.length}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Main Grid: Plugin Cards + Unified Tool Tester */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Plugin Registry Cards */}
        <div className="xl:col-span-7 space-y-3">
          <div className="text-xs font-display font-semibold uppercase tracking-wider text-[#a49bb6]">
            已注册插件 ({plugins.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {plugins.map((plugin) => {
              const badge = kindBadge(plugin.kind);
              const BadgeIcon = badge.icon;
              return (
                <div
                  key={plugin.id}
                  className={`rounded-2xl p-4 border transition-all flex flex-col justify-between gap-3 ${
                    plugin.enabled
                      ? 'bg-[color:var(--surface-high,#13101e)] border-white/[0.09]'
                      : 'bg-[color:var(--surface-low,#0e0b15)] border-white/[0.05] opacity-60'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-display font-semibold text-white">
                            {plugin.name}
                          </h3>
                          <span className="text-[10px] font-mono-code text-[#807696]">
                            v{plugin.version}
                          </span>
                        </div>
                        <div className="text-[10.5px] font-mono-code text-[#7e7594]">{plugin.id}</div>
                      </div>

                      <button
                        onClick={() => void onTogglePlugin(plugin.id, !plugin.enabled)}
                        className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                          plugin.enabled ? 'bg-[#e63946]' : 'bg-white/15'
                        }`}
                        title={plugin.enabled ? '禁用插件' : '启用插件'}
                      >
                        <div
                          className={`w-4 h-4 rounded-full bg-white transition-transform ${
                            plugin.enabled ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[9.5px] font-mono-code px-2 py-0.5 rounded inline-flex items-center gap-1 ${badge.cls}`}
                      >
                        <BadgeIcon className="w-3 h-3" />
                        {badge.label}
                      </span>
                      <span className="text-[10px] font-mono-code px-2 py-0.5 rounded bg-white/[0.05] text-[#c5bcd6]">
                        {plugin.toolCount} tools
                      </span>
                      {plugin.explosionStages.length > 0 && (
                        <span className="text-[10px] font-mono-code px-2 py-0.5 rounded bg-[#f59e0b]/15 text-[#fcd34d]">
                          {t('pipeline')}
                        </span>
                      )}
                    </div>

                    <p className="text-[11.5px] text-[#a69cbc] leading-relaxed">
                      {plugin.description}
                    </p>
                  </div>

                  <div className="pt-2.5 border-t border-white/[0.06] flex items-center justify-between text-[10.5px] font-mono-code text-[#827899]">
                    <span className="flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-emerald-400" />
                      {plugin.permissions.join(', ')}
                    </span>
                    <span>
                      {plugin.invocations} calls · {plugin.avgLatencyMs}ms
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Unified Tool Schema Explorer & Interactive Runner */}
        <div className="xl:col-span-5 space-y-3">
          <div className="text-xs font-display font-semibold uppercase tracking-wider text-[#fcd34d] flex items-center gap-1.5">
            <Wrench className="w-3.5 h-3.5" />
            <span>Unified Tool Router · 在线调试器</span>
          </div>

          <div className="rounded-2xl bg-[color:var(--surface-high,#120f1c)] border border-white/[0.08] overflow-hidden">
            {/* Tool Selector */}
            <div className="p-3.5 border-b border-white/[0.07] space-y-2.5 bg-[color:var(--surface-high,#161224)]">
              <select
                value={selectedTool?.id || ''}
                onChange={(e) => {
                  const found = tools.find((t) => t.id === e.target.value);
                  if (found) setSelectedTool(found);
                }}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.12] rounded-lg px-3 py-2 text-xs font-mono-code text-[#fcd34d] focus:outline-none focus:border-[#e63946]/60"
              >
                {tools.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} — {t.name}
                  </option>
                ))}
              </select>

              {selectedTool && (
                <div className="space-y-1.5">
                  <p className="text-xs text-[#bbb1cf]">{selectedTool.description}</p>
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-mono-code">
                    <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[#c7bfd8]">
                      Plugin: {selectedTool.pluginId}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#9d6bff]/18 text-[#cfb6ff]">
                      Scope: {selectedTool.permissionScope}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                      GUI + AI + MCP + CLI
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* JSON Args Input */}
            <div className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono-code text-[#968ca9] flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[#ff5263]" />
                  Arguments (JSON)
                </span>
                <button
                  onClick={handleRunTool}
                  disabled={running || !selectedTool}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#e63946] hover:bg-[#ff5263] disabled:opacity-45 text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3 h-3" />
                  <span>{running ? 'Running...' : 'Invoke Tool'}</span>
                </button>
              </div>
              <textarea
                rows={4}
                value={argsJson}
                onChange={(e) => setArgsJson(e.target.value)}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.09] focus:border-[#e63946]/55 rounded-lg p-3 text-xs font-mono-code text-[#ece7f6] outline-none"
              />
              {parseError && (
                <div className="text-xs text-[#ff7582] bg-[#e63946]/15 px-3 py-1.5 rounded-lg">
                  {parseError}
                </div>
              )}

              {/* Tool Output */}
              {lastResult && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px] font-mono-code">
                    <span className={lastResult.ok ? 'text-emerald-400' : 'text-[#ff7582]'}>
                      {lastResult.ok ? 'OK' : 'ERR'} · {lastResult.summary}
                    </span>
                    <span className="text-[#fcd34d]">{lastResult.durationMs}ms</span>
                  </div>
                  <SyntaxCodeView
                    code={JSON.stringify(lastResult.data ?? lastResult, null, 2)}
                    language="json"
                    maxHeightClass="max-h-[260px]"
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
