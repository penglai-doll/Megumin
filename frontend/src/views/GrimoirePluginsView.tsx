import { toolTitle, resultSummary } from '../dock/toolLabels';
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
import './pluginRegistry.css';
import { SyntaxCodeView } from '../components/SyntaxCodeView';

interface GrimoirePluginsViewProps {
  workspaceId: string;
  plugins: PluginInfo[];
  tools: ToolDescriptor[];
  currentClass?: string;
  deviceId?: string;
  sessionId?: string;
  instanceId?: string;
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

// Arguments may contain local paths or private data. Keep them in this window's
// memory only, separate for every APK and plugin, and drop them on sample close.
type Drafts = { selected: string; values: Map<string, string> };
const workspaces = new Map<string, Drafts>();

export function clearPluginDrafts(workspaceId: string) {
  workspaces.delete(workspaceId);
}

function defaultArgs(tool: ToolDescriptor, currentClass?: string) {
  const schema = tool.inputSchema;
  const sample = schema?.default ?? (Array.isArray(schema?.examples) ? schema.examples[0] : null);
  if (sample && typeof sample === 'object') return JSON.stringify(sample, null, 2);
  // Retain examples for existing built-ins that don't declare a schema example.
  const examples: Record<string, object> = {
    'dex.decompile_class': { className: currentClass },
    'dex.disassemble_smali': { className: currentClass },
    'emulator.download': { component:'platform-tools' },
    'emulator.detect': { target:'preset' },
    'ai.explain_class': { className:currentClass },
    'emulator.check_env': { target: 'preset' },
    'emulator.sandbox_status': { target: 'preset', inventory:true },
    'emulator.verify': { target: 'preset' },
    'rules.run_audit': { minSeverity: 'medium' },
  };
  return JSON.stringify(examples[tool.id] ?? {}, null, 2);
}

type Outcome = { result?: ToolInvocationRecord; error?: string };

export function GrimoirePluginsView(props: GrimoirePluginsViewProps) {
  return <PluginRegistry key={props.workspaceId} {...props} />;
}

function PluginRegistry({
  workspaceId,
  plugins,
  tools,
  initialTool,
  currentClass,
  instanceId, deviceId, sessionId,
  onTogglePlugin,
  onReloadPlugins,
  onInvokeTool,
}: GrimoirePluginsViewProps) {
  const { t } = usePrefs();
  const [drafts] = useState<Drafts>(() =>
    workspaces.get(workspaceId) ?? { selected: '', values: new Map() }
  );
  const [selectedId, setSelectedId] = useState(initialTool?.id || drafts.selected);
  const selectedTool = tools.find(tool => tool.id === selectedId) ?? tools[0];
  const toolId = selectedTool?.id ?? '';
  const inspect = /^frameworks\.(logs|modules|status)$/.test(toolId);
  const pinned = !!instanceId && (inspect || toolId==='traffic.diagnose' || toolId==='emulator.detect');
  const activeStop = toolId==='synergy.stop' && sessionId;
  const key = selectedTool ? JSON.stringify([selectedTool.pluginId, selectedTool.id, pinned ? instanceId : '']) : '';
  const runner = React.useRef<HTMLSelectElement>(null);
  const [values, setValues] = useState(drafts.values);
  const draftKey = activeStop ? key+'@'+activeStop : key;
  const argsJson = pinned ? JSON.stringify(toolId==='emulator.detect'?{target:'preset',instanceId}:{deviceId,instanceId},null,2) : values.get(draftKey) ?? (activeStop ? JSON.stringify({sessionId},null,2) : selectedTool ? defaultArgs(selectedTool,currentClass) : '');
  const required = selectedTool?.inputSchema?.required;
  const needs = Array.isArray(required) ? required.filter((k):k is string=>typeof k==='string') : [];
  const unavailable=!!instanceId && !inspect && /^(dynamic\.run_script$|frameworks?\.|emulator\.(setup_sandbox|provision)$)/.test(selectedTool?.id??'');
  const [outcomes, setOutcomes] = useState(new Map<string, Outcome>());
  const { result: lastResult, error: parseError } = outcomes.get(key) ?? {};
  const [running, setRunning] = useState('');
  const [updating, setUpdating] = useState('');
  const [updateError, setUpdateError] = useState('');

  useEffect(() => {
    workspaces.set(workspaceId, drafts);
  }, [workspaceId, drafts]);

  function choose(id: string) {
    drafts.selected = id;
    setSelectedId(id);
  }

  useEffect(() => {
    if (!initialTool) return;
    choose(initialTool.id);
    const frame = requestAnimationFrame(() => {
      const target = runner.current;
      if (!target || target.closest('[inert]')) return;
      target.closest('.plugin-runner')?.scrollIntoView({block:'start'});
      target.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [initialTool]);

  async function updateRegistry(id: string, change: () => Promise<void>) {
    setUpdating(id);
    setUpdateError('');
    try {
      await change();
    } catch (error) {
      setUpdateError((id === 'reload' ? '重载失败' : '更新插件失败 · ' + id) + ' · ' + String(error));
    } finally {
      setUpdating('');
    }
  }

  function record(outcome: Outcome) {
    // Capture the tool identity at submission time, never at completion time.
    setOutcomes(previous => new Map(previous).set(key, outcome));
  }

  const handleRunTool = async () => {
    if (!selectedTool || running || unavailable) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(argsJson || '{}');
      if(!parsed || Array.isArray(parsed)||typeof parsed!=='object') throw Error('请输入 JSON 对象');
      const missing=needs.filter(k=>parsed[k]===undefined||parsed[k]===null||parsed[k]==='');
      if(missing.length){record({error:'未运行，请填写必需参数 · '+missing.join('、')});return}
    } catch (err) {
      record({ error: '参数 JSON 无效 · ' + String(err) });
      return;
    }
    record({});
    setRunning(selectedTool.id);
    try {
      const result = await onInvokeTool(selectedTool.id, parsed);
      record(result.toolId === selectedTool.id
        ? { result }
        : { error: '结果与当前调用的工具标识不一致，请重新检查工具注册。' });
    } catch (err) {
      record({ error: '调用失败 · ' + String(err) });
    } finally {
      setRunning('');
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
    <div className="plugin-registry h-full overflow-y-auto megumin-atelier-bg p-6 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mt-0.5">
            <BookOpen className="w-5 h-5 text-[#f6d27a]" />
            <h1 className="text-xl font-display font-bold text-white">
              {t('pluginTitle')}
            </h1>
          </div>
          <p className="text-xs text-[#9b91b0] mt-1">
            在此管理内置引擎、WASM 与 Skill 插件。参数草稿仅保留在当前窗口，按样本和工具分开保存。
          </p>
        </div>

        <button
          disabled={!!updating}
          onClick={() => void updateRegistry('reload', onReloadPlugins)}
          className="px-3.5 py-2 rounded-xl glass-panel-gold hover:brightness-110 text-xs font-medium text-white flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#f6d27a] ${updating === 'reload' ? 'animate-spin' : ''}`} />
          <span>热重载外部 WASM / Skill 插件</span>
        </button>
      </div>

      {updateError && <div className="ui-alert" role="alert">{updateError}</div>}
      <details className="rounded-xl glass-panel p-3">
        <summary className="cursor-pointer">
          <span className="text-[11px] font-mono-code uppercase tracking-wider text-[#fcd34d] flex items-center gap-1.5">
            <GitCommitHorizontal className="w-4 h-4" />
            插件生命周期与挂接点
          </span>
          <span className="text-[11px] text-[#8b81a3]">
            已启用 {plugins.filter((p) => p.enabled).length} / {plugins.length} · {tools.length} 个工具
          </span>
        </summary>
        <div className="plugin-hooks grid gap-2 mt-3">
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
      </details>

      <div className="plugin-layout">
        {/* Plugin Registry Cards */}
        <div className="plugin-list space-y-3">
          <div className="text-xs font-display font-semibold uppercase tracking-wider text-[#a49bb6]">
            已注册插件 ({plugins.length})
          </div>
          <div className="plugin-cards grid gap-3.5">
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
                        disabled={!!updating}
                        aria-label={(plugin.enabled ? '禁用' : '启用') + plugin.name}
                        aria-pressed={plugin.enabled}
                        onClick={() => void updateRegistry(plugin.id, () => onTogglePlugin(plugin.id, !plugin.enabled))}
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
        <div className="plugin-runner space-y-3">
          <div className="text-xs font-display font-semibold uppercase tracking-wider text-[#fcd34d] flex items-center gap-1.5">
            <Wrench className="w-3.5 h-3.5" />
            <span>插件工具调试器</span>
          </div>

          <div className="rounded-2xl bg-[color:var(--surface-high,#120f1c)] border border-white/[0.08] overflow-hidden">
            {/* Tool Selector */}
            <div className="p-3.5 border-b border-white/[0.07] space-y-2.5 bg-[color:var(--surface-high,#161224)]">
              <select
                aria-label="插件工具" ref={runner}
                value={selectedTool?.id || ''}
                disabled={!selectedTool}
                onChange={(e) => choose(e.target.value)}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.12] rounded-lg px-3 py-2 text-xs font-mono-code text-[#fcd34d] focus:outline-none focus:border-[#e63946]/60"
              >
                {tools.map((t) => (
                  <option key={t.id} value={t.id}>
                    {toolTitle(t)} — {t.id}
                  </option>
                ))}
              </select>

              {!selectedTool && <p role="status">暂无可用工具，请检查插件是否已启用。</p>}
              {selectedTool && (
                <div className="space-y-1.5">
                  <p className="text-sm">{toolTitle(selectedTool)}</p>
                  <p className="text-xs" style={{color:'var(--dim)'}}>{selectedTool.description}</p>
                  {unavailable?<p className="ui-alert">普通专属沙箱不适用此项。请在动态分析的「Magisk / LSPosed」查看清单和快照。</p>:
                    activeStop?<p className="text-xs">默认断开当前会话，仅停止与此会话关联的监听。请先确认会话。</p>:pinned?<p className="text-xs">只读检查当前专属实例，已填入设备信息。</p>:<p className="text-xs">{needs.length?'运行前请填写 · '+needs.join('、'):'没有必填参数，可展开参数说明查看选项'}。{selectedTool.readOnly?'调用只读工具后，请核对返回内容。':'运行可能更改状态，请先核对目标和参数。'}</p>}
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-mono-code">
                    <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[#c7bfd8]">
                      插件 · {selectedTool.pluginId}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#9d6bff]/18 text-[#cfb6ff]">
                      权限 · {selectedTool.permissionScope}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                      {selectedTool.readOnly ? '只读' : '可能更改状态'}
                    </span>
                  </div>
                  <details key={key} className="plugin-schema">
                    <summary>查看参数定义</summary>
                    <pre>{JSON.stringify(selectedTool.inputSchema, null, 2)}</pre>
                  </details>
                </div>
              )}
            </div>

            {/* JSON Args Input */}
            <div className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono-code text-[#968ca9] flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[#ff5263]" />
                  参数 (JSON)
                </span>
                <button
                  onClick={handleRunTool}
                  disabled={!!running || !selectedTool || unavailable}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#e63946] hover:bg-[#ff5263] disabled:opacity-45 text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3 h-3" />
                  <span>{running ? '运行中…' : '运行工具'}</span>
                </button>
              </div>
              {running && <p role="status">正在运行 {running}</p>}
              <textarea
                key={key} rows={4} aria-label="插件参数 JSON"
                disabled={!selectedTool || pinned} spellCheck={false}
                value={argsJson}
                onChange={e => {
                  const next = new Map(values).set(draftKey, e.target.value);
                  drafts.values = next;
                  setValues(next);
                  if (parseError) record({});
                }}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.09] focus:border-[#e63946]/55 rounded-lg p-3 text-xs font-mono-code text-[#ece7f6] outline-none"
              />
              {parseError && (
                <div role="alert" className="text-xs text-[#ff7582] bg-[#e63946]/15 px-3 py-1.5 rounded-lg">
                  {parseError}
                </div>
              )}

              {/* Tool Output */}
              {lastResult && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px] font-mono-code">
                    <span className={lastResult.ok ? 'text-emerald-400' : 'text-[#ff7582]'}>
                      {lastResult.ok ? pinned ? '已返回检查结果' : '上次调用成功' : '上次调用失败'} · {lastResult.ok?toolTitle(selectedTool!):lastResult.summary}
                    </span>
                    <span className="text-[#fcd34d]">{lastResult.durationMs}ms</span>
                  </div>
                  {lastResult.ok&&<p role="status" className="text-xs">{resultSummary(lastResult.data)}</p>}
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
