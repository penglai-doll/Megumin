import {usePrefs} from '../settings';
import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  Copy,
  KeyRound,
  PlugZap,
  Save,
  Shield,
  Terminal,
} from 'lucide-react';
import type {
  AiConfig,
  EngineHealth,
  PermissionMode,
  ToolInvocationRecord,
} from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';

interface FamiliarGateViewProps {
  health: EngineHealth;
  aiConfig: AiConfig;
  invocations: ToolInvocationRecord[];
  onSaveAiConfig: (cfg: Partial<AiConfig> & { apiKey?: string }) => Promise<void>;
  onChangePermissionMode: (mode: PermissionMode) => Promise<void>;
}

type ClientPreset = 'claude' | 'codex' | 'cursor' | 'http';

export const FamiliarGateView: React.FC<FamiliarGateViewProps> = ({
  health,
  aiConfig,
  invocations,
  onSaveAiConfig,
  onChangePermissionMode,
}) => {
  const {t,settings}=usePrefs();
  const [clientTab, setClientTab] = useState<ClientPreset>('claude');
  const [copied, setCopied] = useState(false);

  const [provider, setProvider] = useState<AiConfig['provider']>(aiConfig.provider);
  const [baseUrl, setBaseUrl] = useState(aiConfig.baseUrl);
  const [model, setModel] = useState(aiConfig.model);
  const [apiKey, setApiKey] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setProvider(aiConfig.provider);
    setBaseUrl(aiConfig.baseUrl);
    setModel(aiConfig.model);
  }, [aiConfig.provider, aiConfig.baseUrl, aiConfig.model]);

  const snippets: Record<ClientPreset, { label: string; lang: 'json' | 'js'; code: string }> = {
    claude: {
      label: 'Claude Code / Desktop (MCP stdio)',
      lang: 'json',
      code: JSON.stringify(
        {
          mcpServers: {
            megumin: {
              command: 'megumin',
              args: ['mcp', '--stdio'],
              env: {
                MEGUMIN_PERMISSION_MODE: health.permissionMode,
              },
            },
          },
        },
        null,
        2
      ),
    },
    codex: {
      label: 'Codex / GPT (Streamable HTTP MCP)',
      lang: 'json',
      code: JSON.stringify(
        {
          mcp_servers: {
            megumin: {
              url: health.mcpEndpoint,
              transport: 'streamable-http',
            },
          },
        },
        null,
        2
      ),
    },
    cursor: {
      label: 'Cursor / Windsurf (.cursor/mcp.json)',
      lang: 'json',
      code: JSON.stringify(
        {
          mcpServers: {
            'megumin-apk': {
              url: health.mcpEndpoint,
            },
          },
        },
        null,
        2
      ),
    },
    http: {
      label: 'DeepSeek Harness / Python / REST API',
      lang: 'js',
      code: `// 1. Discover all plugin-registered tools (JSON Schema)
const tools = await fetch("http://127.0.0.1:7331/api/tools").then(r => r.json());

// 2. Invoke any static/dynamic tool via Unified Tool Router
const res = await fetch("http://127.0.0.1:7331/api/tools/dex.decompile_class/invoke", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    source: "mcpClient",
    args: { className: "com.crimson.vault.crypto.VaultCipher" }
  })
}).then(r => r.json());`,
    },
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(snippets[clientTab].code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveAiConfig({
      provider,
      baseUrl,
      model,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    });
    setApiKey('');
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  };

  return (
    <div className="h-full overflow-y-auto megumin-atelier-bg p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[10px] font-arcane tracking-[0.24em] text-[#d9a441] uppercase">
            Model Context Protocol · Bidirectional AI Interface
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <PlugZap className="w-5 h-5 text-[#c8adff]" />
            <h1 className="text-xl font-display font-bold text-white">
              {t('mcpTitle')}
            </h1>
          </div>
          <p className="text-xs text-[#9b91b0] mt-1">
            将 Megumin 的全部静态反编译、审计规则与动态分析能力以标准 MCP 协议与 REST/WS 接口开放给任意外部 AI Agent。
          </p>
        </div>

        {/* Permission Policy Switcher */}
        <div className="flex items-center gap-2 glass-panel-gold rounded-xl p-1.5">
          <Shield className="w-4 h-4 text-[#fcd34d] ml-2" />
          <span className="text-[11px] text-[#9b91b0] mr-1">AI 权限守卫:</span>
          {(
            [
              { id: 'safeAudit', label: 'Safe Audit (只读+审计)' },
              { id: 'interactive', label: 'Interactive' },
              { id: 'autonomous', label: 'Autonomous' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              onClick={() => void onChangePermissionMode(mode.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                health.permissionMode === mode.id
                  ? 'bg-[#e63946]/22 text-white border border-[#e63946]/45'
                  : 'text-[#8e84a3] hover:text-white'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {/* Top Endpoints Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl bg-[color:var(--surface-high,#13101e)] border border-[#9d6bff]/30 p-4">
          <div className="text-[11px] font-mono-code text-[#b794ff] uppercase">MCP Streamable HTTP</div>
          <div className="text-sm font-mono-code text-white mt-1 truncate">{health.mcpEndpoint}</div>
          <div className="text-[11px] text-emerald-400 mt-1.5">
            ● {health.exposedTools} Tools · 4 Resources · 3 Prompts
          </div>
        </div>
        <div className="rounded-xl bg-[color:var(--surface-high,#13101e)] border border-white/[0.08] p-4">
          <div className="text-[11px] font-mono-code text-[#fcd34d] uppercase">MCP Stdio Binary</div>
          <div className="text-sm font-mono-code text-white mt-1">megumin mcp --stdio</div>
          <div className="text-[11px] text-[#9b91b0] mt-1.5">零外部依赖，单文件直连 Claude / Codex</div>
        </div>
        <div className="rounded-xl bg-[color:var(--surface-high,#13101e)] border border-white/[0.08] p-4">
          <div className="text-[11px] font-mono-code text-[#ff7582] uppercase">Headless REST & WebSocket</div>
          <div className="text-sm font-mono-code text-white mt-1">http://127.0.0.1:7331/api</div>
          <div className="text-[11px] text-[#9b91b0] mt-1.5">支持 DeepSeek Harness / CI 自动化流水线</div>
        </div>
      </div>

      {/* Main 2-Column Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: MCP Quick Connect Config + Live Audit Stream */}
        <div className="xl:col-span-7 space-y-5">
          {/* Quick Connect */}
          <div className="rounded-2xl bg-[color:var(--surface-high,#120f1c)] border border-white/[0.08] overflow-hidden">
            <div className="px-4 py-3 bg-[color:var(--surface-high,#161224)] border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'claude', label: 'Claude Code' },
                    { id: 'codex', label: 'Codex / GPT' },
                    { id: 'cursor', label: 'Cursor' },
                    { id: 'http', label: 'Harness HTTP' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setClientTab(t.id)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      clientTab === t.id
                        ? 'bg-[#9d6bff]/22 text-white border border-[#9d6bff]/45'
                        : 'text-[#8f85a6] hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <button
                onClick={handleCopy}
                className="px-3 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-white flex items-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? '已复制配置' : '复制配置'}</span>
              </button>
            </div>
            <div className="p-3.5">
              <SyntaxCodeView
                code={snippets[clientTab].code}
                language={snippets[clientTab].lang}
                title={snippets[clientTab].label}
              />
            </div>
          </div>

          {/* Real-time External AI & Tool Invocation Log */}
          <div className="rounded-2xl bg-[color:var(--surface-high,#120f1c)] border border-white/[0.08] overflow-hidden">
            <div className="px-4 py-3 bg-[color:var(--surface-high,#161224)] border-b border-white/[0.07] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-display font-semibold text-white">
                <Activity className="w-4 h-4 text-[#ff5263]" />
                <span>实时工具调用审计流 (MCP / Built-in AI / GUI / 全量分析)</span>
              </div>
              <span className="text-[11px] font-mono-code text-[#8b81a3]">
                {invocations.length} records
              </span>
            </div>
            <div className="divide-y divide-white/[0.06] max-h-[300px] overflow-y-auto">
              {invocations.map((inv) => (
                <div key={inv.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 flex items-center gap-2.5">
                    <span className="font-mono-code text-[11px] text-[#6d6483] shrink-0">
                      {inv.timestamp}
                    </span>
                    <span
                      className={`text-[10px] font-mono-code px-2 py-0.5 rounded uppercase shrink-0 ${
                        inv.source === 'mcpClient'
                          ? 'bg-[#9d6bff]/20 text-[#d3bcff]'
                          : inv.source === 'builtinAi'
                          ? 'bg-sky-500/18 text-sky-300'
                          : inv.source === 'explosionDag'
                          ? 'bg-[#e63946]/20 text-[#ff7c88]'
                          : 'bg-white/[0.07] text-[#c7bfd8]'
                      }`}
                    >
                      {inv.source}
                    </span>
                    <span className="font-mono-code text-[#fcd34d] shrink-0">{inv.toolId}</span>
                    <span className="text-[#9e94b4] truncate">{inv.summary}</span>
                  </div>
                  <span className="font-mono-code text-[11px] text-emerald-400 shrink-0">
                    {inv.durationMs}ms
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Built-in Chomusuke AI Model Provider Config */}
        <div className="xl:col-span-5">
          <form
            onSubmit={handleSaveProvider}
            className="rounded-2xl bg-[color:var(--surface-high,#120f1c)] border border-white/[0.08] p-5 space-y-4"
          >
            <div className="flex items-center gap-2.5 pb-3 border-b border-white/[0.07]">
              <Bot className="w-5 h-5 text-[#b794ff]" />
              <div>
                <h2 className="text-sm font-display font-semibold text-white">
                  {t('assistant')}模型配置
                </h2>
                <p className="text-[11px] text-[#8f85a6]">
                  兼容 DeepSeek / OpenAI / Anthropic / 本地 Ollama，自动注入全部插件 Tool Schema
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#b5acc8]">模型提供商 Preset</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
                    { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4.1' },
                    { id: 'ollama', label: 'Ollama (Local)', url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:14b' },
                    { id: 'anthropic_compat', label: 'Custom OpenAI-Compat', url: baseUrl, model },
                  ] as const
                ).map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    onClick={() => {
                      setProvider(p.id);
                      if (p.id !== 'anthropic_compat') {
                        setBaseUrl(p.url);
                        setModel(p.model);
                      }
                    }}
                    className={`px-3 py-2 rounded-xl text-xs font-medium border text-left transition-colors cursor-pointer ${
                      provider === p.id
                        ? 'bg-[#9d6bff]/18 border-[#9d6bff]/50 text-white'
                        : 'bg-[color:var(--surface-low,#0c0a13)] border-white/[0.07] text-[#9b91b0] hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#b5acc8]">API Base URL</label>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.1] rounded-lg px-3 py-2 text-xs font-mono-code text-white focus:outline-none focus:border-[#9d6bff]/60"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#b5acc8]">Model ID</label>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.1] rounded-lg px-3 py-2 text-xs font-mono-code text-[#fcd34d] focus:outline-none focus:border-[#9d6bff]/60"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-[#b5acc8] flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#fcd34d]" />
                  API Key（仅保存在本地运行内存）
                </span>
                <span className="text-[10.5px] font-mono-code text-emerald-400">
                  {aiConfig.hasApiKey ? '已配置' : '未配置（启用本地确定性降级）'}
                </span>
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-...（Ollama 本地模型可留空）"
                className="w-full bg-[color:var(--surface-low,#0b0912)] border border-white/[0.1] rounded-lg px-3 py-2 text-xs font-mono-code text-white placeholder-[#5e5573] focus:outline-none focus:border-[#9d6bff]/60"
              />
            </div>

            <div className="pt-2 flex items-center justify-between gap-3">
              <div className="text-[11px] text-[#857b9c] flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5" />
                <span>也支持环境变量 MEGUMIN_AI_API_KEY</span>
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#9d6bff] hover:bg-[#b088ff] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savedNotice ? '已保存!' : '保存模型配置'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
