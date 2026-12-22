import {
  DEMO_AI_CONFIG,
  DEMO_CLASS_DETAILS,
  DEMO_DEVICES,
  DEMO_DYNAMIC_EVENTS,
  DEMO_INVOCATIONS,
  DEMO_PLUGINS,
  DEMO_PROBES,
  DEMO_PROCESSES,
  DEMO_TOOLS,
  DEMO_WORKSPACE,
} from '../data/demoWorkspace';
import type {
  AiChatMessage,
  AiConfig,
  ClassDetail,
  DynamicDevice,
  DynamicEvent,
  DynamicSessionInfo,
  EngineHealth,
  ExplosionReport,
  PermissionMode,
  PluginInfo,
  ProbeTemplate,
  ProcessInfo,
  ToolDescriptor,
  ToolInvocationRecord,
  WorkspaceSnapshot,
} from '../types/protocol';

const DEFAULT_BASE =
  (import.meta.env.VITE_MEGUMIN_API_URL as string | undefined) ||
  (!import.meta.env.DEV && typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol) && !window.__TAURI_INTERNALS__
    ? window.location.origin : 'http://127.0.0.1:7331');

interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown> | ArrayBuffer, options?: {headers: Record<string,string>}) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export class MeguminClient {
  public baseUrl: string;
  public isLive: boolean = false;
  public readonly sample = typeof location !== 'undefined' && new URLSearchParams(location.search).has('sample');
  public isTauriDesktop: boolean = false;

  constructor(baseUrl = DEFAULT_BASE) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.isTauriDesktop = typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
  }

  private async resolveTauriEngineUrl(): Promise<void> {
    if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__?.invoke) return;
    try {
      const url = await window.__TAURI_INTERNALS__.invoke<string>('get_engine_url');
      if (url && typeof url === 'string') {
        this.baseUrl = url.replace(/\/$/, '');
        this.isTauriDesktop = true;
      }
    } catch {
      throw Error('桌面引擎未启动，已阻止连接其他本地服务');
    }
  }

  public async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    if (this.sample) throw Error('示例模式不连接本地引擎');
    const controller = new AbortController();
    const isLong =
      [
        '/api/workspace/upload',
        '/api/explosion/run',
        '/api/ai/chat',
        '/api/ai/generate-probe',
        '/api/ai/generate-native-probe',
        '/api/dynamic/quick-launch',
        '/api/dynamic/app-action',
        '/api/dynamic/run-script',
        '/api/emulator/launch',
        '/api/emulator/setup-sandbox',
        '/api/traffic/install-ca',
        '/api/sysmon/sqlite',
      ].includes(path) ||
      path.endsWith('/invoke') ||
      path.startsWith('/api/static/elf') ||
      path.startsWith('/api/static/search') ||
      path.startsWith('/api/static/usages') ||
      path.startsWith('/api/static/hierarchy');
    const timeoutMs = isLong ? 300_000 : 30_000;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
        headers: {
          ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...(init?.headers || {}),
        },
      });
      if (!resp.ok) {
        const text = await resp.text();
        try {
          const parsed = JSON.parse(text) as { error?: string; message?: string };
          if (parsed.error || parsed.message) {
            throw new Error(parsed.error || parsed.message);
          }
        } catch (err) {
          if (err instanceof Error && err.message && !text.trim().startsWith('{')) {
            throw err;
          }
          if (err instanceof Error && text.trim().startsWith('{') && !err.message.includes('JSON')) {
            throw err;
          }
        }
        throw new Error(`HTTP ${resp.status}: ${text}`);
      }
      return (await resp.json()) as T;
    } catch (err) {
      if (timedOut) {
        throw new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)，请检查本地引擎或设备连接`);
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('请求已取消');
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<{ live: boolean; health: EngineHealth }> {
    try {
      if (this.sample) throw Error('示例模式');
      await this.resolveTauriEngineUrl();
      const health = await this.requestJson<EngineHealth>('/api/health');
      this.isLive = true;
      return { live: true, health };
    } catch {
      this.isLive = false;
      return {
        live: false,
        health: {
          status: 'ok',
          engine: 'megumin-preview-demo',
          version: '0.1.7',
          activeWorkspaceId: DEMO_WORKSPACE.id,
          mcpEndpoint: `${this.baseUrl}/mcp`,
          loadedPlugins: DEMO_PLUGINS.length,
          exposedTools: DEMO_TOOLS.length,
          permissionMode: 'interactive',
        },
      };
    }
  }

  async getCurrentWorkspace(): Promise<WorkspaceSnapshot> {
    if (this.isLive) {
      const res = await this.requestJson<{ workspace: WorkspaceSnapshot | null } | WorkspaceSnapshot>(
        '/api/workspace/current'
      );
      if ('workspace' in res) {
        return res.workspace ?? {
          id: '', fileName: '', fileSizeBytes: 0, sha256: '', loadedAt: '',
          summary: { packageName: '', appName: '尚未载入 APK', versionName: '', versionCode: 0, minSdk: 0, targetSdk: 0,
            dexCount: 0, classCount: 0, methodCount: 0, nativeLibCount: 0, fileCount: 0, signatureSchemes: [],
            certSubject: '', certSha256: '', detectedSdks: [], packerHint: null },
          manifest: { xml: '', debuggable: false, allowBackup: false, usesCleartextTraffic: false,
            networkSecurityConfig: null, permissions: [], components: [] },
          files: [], classes: [], nativeLibs: [], strings: [], findings: [], explosion: null,
        };
      }
      return res;
    }
    return structuredClone(DEMO_WORKSPACE);
  }

  async uploadApkFile(file: File): Promise<WorkspaceSnapshot> {
    if (this.isLive) {
      const form = new FormData();
      form.append('file', file);
      return await this.requestJson<WorkspaceSnapshot>('/api/workspace/upload', {
        method: 'POST',
        body: form,
      });
    }

    // Preview-mode graceful local metadata wrapper
    const clone = structuredClone(DEMO_WORKSPACE);
    clone.id = `ws_local_${Date.now()}`;
    clone.fileName = file.name;
    clone.fileSizeBytes = file.size;
    clone.loadedAt = new Date().toISOString();
    clone.summary.appName = file.name.replace(/\.apk$/i, '');
    clone.explosion = null;
    return clone;
  }

  async openApkPath(path: string): Promise<WorkspaceSnapshot> {
    if (this.isLive) {
      return await this.requestJson<WorkspaceSnapshot>('/api/workspace/upload', {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
    }
    const clone = structuredClone(DEMO_WORKSPACE);
    const base = path.split(/[\\/]/).pop() || 'sample.apk';
    clone.fileName = base;
    clone.explosion = null;
    return clone;
  }

  async runExplosion(
    onStageUpdate?: (stages: ExplosionReport['stages'], mana: number) => void
  ): Promise<ExplosionReport> {
    if (this.isLive) {
      return await this.requestJson<ExplosionReport>('/api/explosion/run', {
        method: 'POST',
        body: JSON.stringify({ includeAiSynthesis: true }),
      });
    }

    // Cinematic staged simulation for preview mode
    const template = structuredClone(DEMO_WORKSPACE.explosion!);
    const stages: ExplosionReport['stages'] = template.stages.map((s) => ({
      ...s,
      status: 'pending',
      durationMs: 0,
    }));
    let mana = 100;
    onStageUpdate?.(structuredClone(stages), mana);

    for (let i = 0; i < stages.length; i++) {
      stages[i].status = 'running';
      onStageUpdate?.(structuredClone(stages), mana);
      await new Promise((r) => setTimeout(r, 240));
      stages[i].status = 'completed';
      stages[i].durationMs = template.stages[i].durationMs;
      mana = Math.max(0, Math.round(((stages.length - 1 - i) / stages.length) * 100));
      onStageUpdate?.(structuredClone(stages), mana);
    }

    return {
      ...template,
      runId: `exp_${Date.now()}`,
      startedAt: new Date(Date.now() - template.totalDurationMs).toISOString(),
      finishedAt: new Date().toISOString(),
      stages,
      manaRemaining: 0,
    };
  }

  async getClassDetail(className: string): Promise<ClassDetail> {
    if (this.isLive) {
      return await this.requestJson<ClassDetail>(
        `/api/static/class/${encodeURIComponent(className)}`
      );
    }
    const existing = DEMO_CLASS_DETAILS[className];
    if (existing && this.sample && className === 'com.crimson.vault.net.ApiClient') {
      const { catalogExample } = await import('../data/readingSample');
      return catalogExample(existing);
    }
    if (existing) return structuredClone(existing);
    return {
      className,
      packageName: className.split('.').slice(0, -1).join('.'),
      dexFile: 'classes.dex',
      accessFlags: ['public'],
      superClass: 'java.lang.Object',
      interfaces: [],
      javaSource: `package ${className.split('.').slice(0, -1).join('.')};\n\n// Decompiled preview for ${className}\npublic class ${className.split('.').pop()} {\n    public void execute() {\n        // Connect live Rust backend (megumin serve) for full DEX decompilation\n    }\n}`,
      smaliSource: `.class public L${className.replace(/\./g, '/')};\n.super Ljava/lang/Object;`,
      methods: [{ name: 'execute', signature: '()V', accessFlags: ['public'], lineStart: 5 }],
      fields: [],
      xrefsIn: [],
      xrefsOut: [],
    };
  }

  async getPlugins(): Promise<PluginInfo[]> {
    if (this.isLive) {
      return await this.requestJson<PluginInfo[]>('/api/plugins');
    }
    return structuredClone(DEMO_PLUGINS);
  }

  async togglePlugin(pluginId: string, enabled: boolean): Promise<PluginInfo> {
    if (this.isLive) {
      return await this.requestJson<PluginInfo>(
        `/api/plugins/${encodeURIComponent(pluginId)}/toggle`,
        { method: 'POST', body: JSON.stringify({ enabled }) }
      );
    }
    const target = DEMO_PLUGINS.find((p) => p.id === pluginId) || DEMO_PLUGINS[0];
    return { ...target, enabled };
  }

  async reloadPlugins(): Promise<PluginInfo[]> {
    if (this.isLive) {
      return await this.requestJson<PluginInfo[]>('/api/plugins/reload', { method: 'POST' });
    }
    return structuredClone(DEMO_PLUGINS);
  }

  async getTools(): Promise<ToolDescriptor[]> {
    if (this.isLive) {
      return await this.requestJson<ToolDescriptor[]>('/api/tools');
    }
    return structuredClone(DEMO_TOOLS);
  }

  async invokeTool(toolId: string, args: Record<string, unknown>): Promise<ToolInvocationRecord> {
    if (this.isLive) {
      return await this.requestJson<ToolInvocationRecord>(
        `/api/tools/${encodeURIComponent(toolId)}/invoke`,
        {
          method: 'POST',
          body: JSON.stringify({ args, source: 'ui' }),
        }
      );
    }
    const started = performance.now();
    await new Promise((r) => setTimeout(r, 120));
    const tool = DEMO_TOOLS.find((t) => t.id === toolId);
    let data: unknown = { status: 'ok', args };
    let summary = `Executed ${toolId} in preview sandbox`;
    if (toolId === 'apk.get_summary') {
      data = DEMO_WORKSPACE.summary;
      summary = `${DEMO_WORKSPACE.summary.packageName} · ${DEMO_WORKSPACE.summary.classCount} classes`;
    } else if (toolId === 'dex.decompile_class') {
      const cls = String(args.className || 'com.crimson.vault.crypto.VaultCipher');
      data = await this.getClassDetail(cls);
      summary = `Decompiled ${cls}`;
    } else if (toolId === 'rules.run_audit') {
      data = DEMO_WORKSPACE.findings;
      summary = `${DEMO_WORKSPACE.findings.length} static security findings`;
    } else if (toolId === 'elf.list_libraries') {
      data = DEMO_WORKSPACE.nativeLibs;
      summary = `${DEMO_WORKSPACE.nativeLibs.length} ELF binaries inspected`;
    } else if (toolId === 'dynamic.list_devices') {
      data = DEMO_DEVICES;
      summary = `${DEMO_DEVICES.length} devices available`;
    }
    return {
      id: `inv_${Date.now()}`,
      toolId,
      pluginId: tool?.pluginId || 'plugin.unknown',
      source: 'ui',
      timestamp: new Date().toTimeString().slice(0, 8),
      durationMs: Math.max(4, Math.round(performance.now() - started)),
      ok: true,
      args,
      summary,
      data,
    };
  }

  async getInvocations(): Promise<ToolInvocationRecord[]> {
    if (this.isLive) {
      return await this.requestJson<ToolInvocationRecord[]>('/api/tools/invocations?limit=50');
    }
    return structuredClone(DEMO_INVOCATIONS);
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionMode> {
    if (this.isLive) {
      const res = await this.requestJson<{ permissionMode: PermissionMode }>(
        '/api/settings/permission-mode',
        { method: 'POST', body: JSON.stringify({ mode }) }
      );
      return res.permissionMode;
    }
    return mode;
  }

  async getDynamicDevices(): Promise<DynamicDevice[]> {
    if (this.isLive) {
      return await this.requestJson<DynamicDevice[]>('/api/dynamic/devices');
    }
    return structuredClone(DEMO_DEVICES);
  }

  async getProcesses(deviceId: string): Promise<ProcessInfo[]> {
    if (this.isLive) {
      const reply = await this.invokeTool('dynamic.list_processes',{deviceId});
      if (!reply.ok) throw new Error(reply.summary);
      return reply.data as ProcessInfo[];
    }
    return structuredClone(DEMO_PROCESSES);
  }

  async getProbes(): Promise<ProbeTemplate[]> {
    if (this.isLive) {
      return await this.requestJson<ProbeTemplate[]>('/api/dynamic/probes');
    }
    return structuredClone(DEMO_PROBES);
  }

  async attachDynamic(deviceId: string, packageName: string): Promise<DynamicSessionInfo> {
    if (this.isLive) {
      return await this.requestJson<DynamicSessionInfo>('/api/dynamic/attach', {
        method: 'POST',
        body: JSON.stringify({ deviceId, packageName, mode: 'attach' }),
      });
    }
    return {
      sessionId: `sess_${Date.now()}`,
      deviceId,
      packageName,
      pid: 14820,
      engine: deviceId.startsWith('sim') ? 'replay_sandbox' : 'frida_embedded',
      activeProbes: ['probe.crypto', 'probe.network', 'probe.lifecycle'],
      startedAt: new Date().toISOString(),
    };
  }

  async deployProbe(sessionId: string, probeId: string, customScript?: string): Promise<void> {
    if (this.isLive) {
      await this.requestJson('/api/dynamic/probe', {
        method: 'POST',
        body: JSON.stringify({ sessionId, probeId, customScript: customScript || null }),
      });
    }
  }

  async detachDynamic(sessionId: string): Promise<void> {
    if (this.isLive) {
      await this.requestJson('/api/dynamic/detach', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
    }
  }

  getInitialDemoDynamicEvents(): DynamicEvent[] {
    return structuredClone(DEMO_DYNAMIC_EVENTS);
  }

  async getAiConfig(): Promise<AiConfig> {
    if (this.isLive) {
      return await this.requestJson<AiConfig>('/api/ai/config');
    }
    return structuredClone(DEMO_AI_CONFIG);
  }

  async saveAiConfig(
    config: Partial<AiConfig> & { apiKey?: string }
  ): Promise<AiConfig> {
    if (this.isLive) {
      return await this.requestJson<AiConfig>('/api/ai/config', {
        method: 'POST',
        body: JSON.stringify(config),
      });
    }
    return {
      ...DEMO_AI_CONFIG,
      ...config,
      hasApiKey: Boolean(config.apiKey || DEMO_AI_CONFIG.hasApiKey),
    };
  }

  async sendAiMessage(
    prompt: string,
    history: AiChatMessage[],
    context: { activeClass?: string; activeView: string }
  ): Promise<AiChatMessage> {
    if (this.isLive) {
      const payload = {
        messages: [
          ...history.map((m) => ({ role: m.role, content: m.content })),
          { role: 'user', content: prompt },
        ],
        context,
      };
      const res = await this.requestJson<AiChatMessage>('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return {
        ...res,
        timestamp: res.timestamp || new Date().toTimeString().slice(0, 8),
      };
    }

    await new Promise((r) => setTimeout(r, 420));
    const lower = prompt.toLowerCase();
    if (lower.includes('crypto') || lower.includes('加密') || lower.includes('vaultcipher')) {
      return {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toTimeString().slice(0, 8),
        model: 'Chomusuke Local Harness',
        mode: 'local-deterministic',
        toolCalls: [
          {
            id: `tc_${Date.now()}_1`,
            toolId: 'dex.decompile_class',
            args: { className: 'com.crimson.vault.crypto.VaultCipher' },
            status: 'completed',
            durationMs: 12,
            summary: 'Decompiled VaultCipher (38 lines, 5 methods)',
            jumpClass: 'com.crimson.vault.crypto.VaultCipher',
            jumpLine: 24,
          },
          {
            id: `tc_${Date.now()}_2`,
            toolId: 'dex.find_xrefs',
            args: { symbol: 'VaultCipher.encryptLegacyRecord' },
            status: 'completed',
            durationMs: 8,
            summary: '1 caller: ApiClient.sendHeartbeat()',
            jumpClass: 'com.crimson.vault.net.ApiClient',
            jumpLine: 23,
          },
        ],
        content:
          '已完成对 `com.crimson.vault.crypto.VaultCipher` 的静态与调用链追踪：\n\n1. **不安全分组模式 (`CRIMSON-CRYPTO-001`)**：`encryptLegacyRecord()` 第 24 行直接调用 `Cipher.getInstance("AES/ECB/PKCS5Padding")`，ECB 模式不具备语义安全性。\n2. **硬编码降级密钥**：当入参 `keyMaterial` 为空或长度不足 16 字节时，会回退到静态常量 `FALLBACK_KEY`。\n3. **调用链波及**：`ApiClient.sendHeartbeat()` 在构建心跳令牌时直接调用该方法，且 Native 层 `libvault_crypto.so`（`armeabi-v7a`）同时缺少 `Full RELRO` 与 `Stack Canary`。\n\n**修复建议**：替换为 Android Keystore 托管的 `AES/GCM/NoPadding` + 随机 12 字节 IV，并在密钥异常时直接失败而非回退。',
      };
    }

    if (lower.includes('webview') || lower.includes('deeplink') || lower.includes('manifest') || lower.includes('导出')) {
      return {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toTimeString().slice(0, 8),
        model: 'Chomusuke Local Harness',
        mode: 'local-deterministic',
        toolCalls: [
          {
            id: `tc_${Date.now()}_m1`,
            toolId: 'apk.get_manifest',
            args: { includeXml: false },
            status: 'completed',
            durationMs: 9,
            summary: '3 exported attack-surface components',
          },
          {
            id: `tc_${Date.now()}_m2`,
            toolId: 'dex.decompile_class',
            args: { className: 'com.crimson.vault.ui.DeepLinkBridgeActivity' },
            status: 'completed',
            durationMs: 11,
            summary: 'Found unvalidated target query param -> WebView.loadUrl',
            jumpClass: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
            jumpLine: 30,
          },
        ],
        content:
          '导出组件与 Manifest 审计摘要：\n\n- **`DeepLinkBridgeActivity`** (`exported=true`)：接收 `crimsonvault://open?target=...` 后未校验域名白名单，直接传给开启 JS 且注册了 `CrimsonBridge` 的 `WebView.loadUrl()`。\n- **`VaultExportProvider`** (`exported=true`, `grantUriPermissions=true`)：在 `openFile()` 中未对 `uri.getPath()` 做 `getCanonicalPath()` 边界校验。\n- **`TelemetrySyncService`** (`exported=true`)：未声明 `android:permission`。\n\n点击上方工具调用卡片即可直接跳转到对应源码行。',
      };
    }

    return {
      id: `msg_${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toTimeString().slice(0, 8),
      model: 'Chomusuke Local Harness',
      mode: 'local-deterministic',
      toolCalls: [
        {
          id: `tc_${Date.now()}_g1`,
          toolId: 'rules.run_audit',
          args: { minSeverity: 'medium' },
          status: 'completed',
          durationMs: 19,
          summary: 'Summarized 6 medium+ findings across DEX, Manifest & ELF',
          jumpClass: context.activeClass || 'com.crimson.vault.crypto.VaultCipher',
          jumpLine: 24,
        },
      ],
      content: `结合当前工作区 **${DEMO_WORKSPACE.summary.packageName}**（上下文：\`${context.activeClass || context.activeView}\`）：\n\n当前 **EXPLOSION** 综合风险分为 **76/100 (High)**，首要关注点为：\n1. \`VaultCipher\` 的 AES/ECB 与硬编码降级密钥（Critical）\n2. \`VaultExportProvider\` 导出 Provider 缺少路径规范化校验（High）\n3. \`DeepLinkBridgeActivity\` 外部 Intent URL 未校验加载至 WebView（High）\n\n可在 **Familiar Gate** 配置 DeepSeek / OpenAI / Ollama 接口解锁完整大模型多轮推理，或点击任意告警跳转代码逐行核查。`,
    };
  }

  connectWebSocket(onEvent: (event: { type: string; payload: unknown }) => void): () => void {
    if (!this.isLive) return () => {};
    const wsUrl = this.baseUrl.replace(/^http/, 'ws') + '/ws';
    let ws: WebSocket | null = null;
    let closed = false;
    let delay = 1200;
    let reconnectTimer: number | undefined;

    const openSocket = () => {
      if (closed) return;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          delay = 1200;
        };
        ws.onmessage = (ev) => {
          try {
            const parsed = JSON.parse(ev.data);
            onEvent(parsed);
          } catch {
            // ignore malformed messages
          }
        };
        ws.onclose = () => {
          if (closed) return;
          reconnectTimer = window.setTimeout(() => {
            delay = Math.min(delay * 1.5, 5000);
            openSocket();
          }, delay);
        };
      } catch {
        // retry silently
      }
    };
    openSocket();
    return () => {
      closed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }
}
