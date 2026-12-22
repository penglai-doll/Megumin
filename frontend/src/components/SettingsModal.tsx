import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Palette,
  CaseSensitive,
  Network,
  Bot,
  Blocks,
  Monitor,
  Search,
  X,
  Check,
  LoaderCircle,
  Info,
  FolderOpen,
  FileSearch,
  ExternalLink,
  RefreshCw,
  Github,
  Sparkles,
  Download,
} from 'lucide-react';
import { EmulatorPanel, type DetectedRuntimePaths } from './EmulatorPanel';
import { usePrefs, type Settings } from '../settings';

const GITHUB_REPO_URL = 'https://github.com/penglai-doll/Megumin';
const GITHUB_RELEASES_URL = 'https://github.com/penglai-doll/Megumin/releases';

type SettingsSection = Exclude<keyof Settings, 'layout'>;
type Section = SettingsSection | 'about';
type Field = {
  key: string;
  label: string;
  options?: string[][];
  numeric?: boolean;
  min?: number;
  max?: number;
  step?: number;
  kind?: 'list' | 'text' | 'toggle';
  pathKind?: 'dir' | 'file';
  placeholder?: string;
};
type UpdateCheckResult = {
  currentVersion: string;
  latestVersion?: string;
  hasUpdate: boolean;
  releaseName?: string;
  releaseUrl?: string;
  publishedAt?: string;
  notes?: string;
  error?: string;
  repoUrl?: string;
  releasesUrl?: string;
};

const options = (...pairs: string[]) => pairs.map((p) => p.split('|'));
const sections: {
  id: SettingsSection;
  title: string;
  icon: typeof Palette;
  fields: Field[];
}[] = [
  {
    id: 'appearance',
    title: '外观与风格',
    icon: Palette,
    fields: [
      {
        key: 'experience',
        label: '上手模式',
        options: options('simple|简洁模式', 'expert|专业模式'),
      },
      { key: 'chuunibyou', label: '中二模式', kind: 'toggle' },
      {
        key: 'theme',
        label: '主题',
        options: options(
          'obsidian|曜石红魔',
          'slate|极夜深蓝',
          'light|羊皮纸浅色',
          'contrast|高对比度'
        ),
      },
      {
        key: 'illustration',
        label: '插画强度',
        options: options(
          'off|关闭插画',
          'avatar|仅保留头像',
          'full|完整立绘与魔法阵'
        ),
      },
      {
        key: 'motion',
        label: '动效',
        options: options('system|跟随系统', 'reduced|精简', 'full|完整流畅'),
      },
    ],
  },
  {
    id: 'editor',
    title: '字体与代码视图',
    icon: CaseSensitive,
    fields: [
      { key: 'uiFont', label: '界面字体' },
      { key: 'scale', label: '界面缩放 (%)', min: 90, max: 125, step: 1 },
      { key: 'codeFont', label: '等宽字体' },
      { key: 'codeSize', label: '代码字号 (px)', min: 11, max: 18 },
      { key: 'lineHeight', label: '代码行高', min: 1, max: 2.5, step: 0.05 },
      { key: 'ligatures', label: '字体连字', kind: 'toggle' },
      {
        key: 'view',
        label: '默认代码视图',
        options: options(
          'java|Java',
          'smali|Smali',
          'split|Java 与 Smali 双栏'
        ),
      },
      {
        key: 'lineNumbers',
        label: '行号',
        options: options('line|源码行号', 'pc|Dalvik PC 偏移'),
      },
    ],
  },
  {
    id: 'ai',
    title: 'AI 模型与 API',
    icon: Network,
    fields: [
      {
        key: 'provider',
        label: '服务提供商',
        options: options(
          'deepseek|DeepSeek',
          'openai|OpenAI',
          'anthropic_compat|Anthropic 兼容网关',
          'ollama|Ollama 本地',
          'custom|自定义兼容服务'
        ),
      },
      { key: 'baseUrl', label: 'Base URL' },
      { key: 'model', label: '模型 ID' },
      { key: 'apiKey', label: 'API Key' },
      { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.05 },
      { key: 'maxTokens', label: '最大输出 Tokens', min: 1, max: 131072 },
    ],
  },
  {
    id: 'agent',
    title: '智能体设置',
    icon: Bot,
    fields: [
      { key: 'maxToolRounds', label: '最大工具调用轮次', min: 1, max: 16 },
      {
        key: 'permissionMode',
        label: '操作权限',
        options: options(
          'safeAudit|安全审计',
          'interactive|交互式调试',
          'autonomous|自动审计'
        ),
      },
      { key: 'systemPrompt', label: '补充系统提示词', kind: 'text' },
      { key: 'includeContext', label: '附带当前阅读上下文', kind: 'toggle' },
      { key: 'mcpEnabled', label: '启用 MCP 接口', kind: 'toggle' },
      {
        key: 'mcpPort',
        label: '桌面服务端口（重启后生效）',
        min: 1,
        max: 65535,
      },
    ],
  },
  {
    id: 'plugins',
    title: '插件与审计规则',
    icon: Blocks,
    fields: [
      { key: 'directories', label: '插件目录（每行一项）', kind: 'list' },
      {
        key: 'excludedPackages',
        label: '默认排除包（每行一项）',
        kind: 'list',
      },
      { key: 'memoryMb', label: 'WASM 内存上限 (MiB)', min: 8, max: 256 },
      { key: 'timeoutMs', label: 'WASM 执行超时 (ms)', min: 100, max: 60000 },
    ],
  },
  {
    id: 'storage',
    title: '存储与路径',
    icon: Blocks,
    fields: [
      { key: 'baseDir', label: '默认存储目录', pathKind: 'dir' },
      { key: 'workspacesDir', label: '工作区目录', pathKind: 'dir' },
      { key: 'exportsDir', label: '导出目录', pathKind: 'dir' },
      { key: 'scriptsDir', label: '脚本目录', pathKind: 'dir' },
      { key: 'pluginsDir', label: '插件目录', pathKind: 'dir' },
      { key: 'sandboxDir', label: '沙箱目录', pathKind: 'dir' },
    ],
  },
  {
    id: 'analysis',
    title: '一键分析策略',
    icon: Search,
    fields: [
      { key: 'includeQuickDynamic', label: '包含快速动态分析', kind: 'toggle' },
      { key: 'dynamicTimeoutSec', label: '动态采样时间（秒）', min: 1, max: 300 },
      { key: 'dynamicAutoInstall', label: '自动安装当前 APK', kind: 'toggle' },
      { key: 'dynamicCaptureTraffic', label: '采集网络活动', kind: 'toggle' },
      { key: 'dynamicDefaultProbes', label: '默认动态探针 ID', kind: 'list' },
    ],
  },
  {
    id: 'runtime',
    title: '模拟器与运行环境',
    icon: Monitor,
    fields: [
      {
        key: 'sdkPath',
        label: 'Android SDK 目录',
        pathKind: 'dir',
        placeholder: '留空自动探测本机或随包 SDK',
      },
      {
        key: 'adbPath',
        label: 'ADB 可执行文件',
        pathKind: 'file',
        placeholder: '留空自动探测 adb.exe',
      },
      {
        key: 'sandboxDir',
        label: '离线沙箱目录',
        pathKind: 'dir',
        placeholder: '留空自动发现 Megumin-Lab 沙箱',
      },
      {
        key: 'emulatorCores',
        label: '模拟器 CPU 核心数',
        numeric: true,
        options: options(
          '2|2 核 (低占用)',
          '4|4 核 (推荐 · 均衡流畅)',
          '6|6 核 (高性能)',
          '8|8 核 (旗舰)',
          '12|12 核'
        ),
      },
      {
        key: 'emulatorMemoryMb',
        label: '模拟器内存容量',
        numeric: true,
        options: options(
          '2048|2 GB',
          '4096|4 GB (推荐)',
          '6144|6 GB',
          '8192|8 GB (大型应用推荐)',
          '12288|12 GB'
        ),
      },
      {
        key: 'emulatorGpu',
        label: '模拟器 GPU 渲染模式',
        options: options(
          'auto|自动硬件加速 (推荐)',
          'angle_indirect|ANGLE 显卡加速 (Windows 推荐)',
          'host|宿主机 OpenGL 直通 (最高帧率)',
          'swiftshader_indirect|SwiftShader 软件渲染 (兼容性兜底)'
        ),
      },
      {
        key: 'screenMode',
        label: '实时投屏引擎',
        options: options(
          'h264|H.264 视频（推荐，按画面变化更新）',
          'mjpeg|JPEG 兼容截图（帧率取决于设备）',
          'png|PNG 无损截图（更新较慢）'
        ),
      },
      {
        key: 'screenMaxSize',
        label: '投屏分辨率上限',
        numeric: true,
        options: options(
          '480|480p (极速省资源)',
          '720|720p (推荐 · 清晰流畅)',
          '1080|1080p (高清)',
          '1440|1440p (超清)',
          '0|设备原始分辨率'
        ),
      },
      {
        key: 'screenBitrateMbps',
        label: 'H.264 投屏码率',
        numeric: true,
        options: options(
          '2|2 Mbps (低带宽)',
          '4|4 Mbps (推荐)',
          '8|8 Mbps (高画质)',
          '12|12 Mbps (极清)'
        ),
      },
      { key: 'proxyPort', label: '抓包代理端口', min: 1, max: 65535 },
      { key: 'devices', label: '额外本机模拟器地址（每行一项）', kind: 'list' },
    ],
  },
];

const providers: Record<string, [string, string]> = {
  deepseek: ['https://api.deepseek.com/v1', 'deepseek-chat'],
  openai: ['https://api.openai.com/v1', ''],
  ollama: ['http://127.0.0.1:11434/v1', ''],
  anthropic_compat: ['', ''],
  custom: ['', ''],
};

async function openExternalUrl(url: string) {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (invoke) {
    await invoke('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function SettingsModal({
  initial = 'appearance',
  close,
  onApplied,
  onWizard,
  runtime,
}: {
  initial?: Section;
  close: () => void;
  onWizard: () => void;
  onApplied: () => void;
  runtime?: ReactNode;
}) {
  const { settings, saved, preview, save, t, hasKey, client } = usePrefs();
  const [selected, select] = useState<Section>(initial);
  const [query, search] = useState('');
  const [key, setKey] = useState<string | undefined>();
  const [status, notice] = useState('');
  const [busy, working] = useState(false);
  const [listDrafts, setListDrafts] = useState<Record<string, string>>({});
  const [advancedRuntime, setAdvancedRuntime] = useState(initial === 'runtime');
  const [detectedPaths, setDetectedPaths] = useState<DetectedRuntimePaths>({});
  const [storagePaths, setStoragePaths] = useState<Record<string, string>>({});
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const canBrowseNative =
    client.isTauriDesktop || Boolean(window.__TAURI_INTERNALS__?.invoke);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (!client.isLive) return;
    if (selected === 'storage' && Object.keys(storagePaths).length === 0) {
      void client
        .requestJson<{ key: string; path: string }[]>('/api/storage/stats')
        .then((rows) => {
          const map: Record<string, string> = {};
          for (const r of rows) map[r.key] = r.path;
          setStoragePaths(map);
        })
        .catch(() => {});
    }
  }, [client, selected, storagePaths]);

  const handleDetectedPaths = useCallback((paths: DetectedRuntimePaths) => {
    setDetectedPaths(paths);
  }, []);

  function cancel() {
    preview(saved);
    close();
  }

  function update(id: SettingsSection, name: string, value: unknown) {
    let group = { ...settings[id], [name]: value };
    if (id === 'ai' && name === 'provider') {
      const [baseUrl, model] = providers[String(value)];
      group = { ...group, baseUrl, model };
      setKey(undefined);
    }
    preview({ ...settings, [id]: group });
    notice('');
  }

  const action = async (fn: () => Promise<void>) => {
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

  async function pickPath(kind: 'dir' | 'file', onPicked: (path: string) => void) {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) {
      notice('当前在浏览器模式运行，请直接粘贴本机路径或在桌面客户端中使用文件选择器');
      return;
    }
    await action(async () => {
      const cmd = kind === 'file' ? 'pick_executable_file' : 'pick_directory';
      const picked = await invoke<string | null>(cmd);
      if (picked) onPicked(picked);
    });
  }

  async function checkUpdates() {
    setCheckingUpdate(true);
    setUpdateResult(null);
    notice('');
    try {
      if (!client.isLive) {
        throw Error('请先连接本地分析引擎后再检查更新');
      }
      const res = await client.requestJson<UpdateCheckResult>('/api/system/check-update');
      setUpdateResult(res);
    } catch (e) {
      setUpdateResult({
        currentVersion: '0.1.7',
        hasUpdate: false,
        error: e instanceof Error ? e.message : String(e),
        repoUrl: GITHUB_REPO_URL,
        releasesUrl: GITHUB_RELEASES_URL,
      });
    } finally {
      setCheckingUpdate(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const visible = sections
    .map((s) => ({
      ...s,
      fields: s.fields.filter(
        (f) =>
          !needle ||
          (s.title + f.label + f.key).toLowerCase().includes(needle)
      ),
    }))
    .filter((s) => s.fields.length);
  const showAboutNav =
    !needle || '关于与更新版本github检查更新releaseaboutupdate'.includes(needle);
  const isAbout = selected === 'about' && showAboutNav;
  const section = isAbout
    ? null
    : visible.find((s) => s.id === selected) || visible[0];

  const detectedHintFor = (secId: SettingsSection, fieldKey: string): string | null => {
    if (secId === 'runtime') {
      if (fieldKey === 'sdkPath') return detectedPaths.sdkPath || null;
      if (fieldKey === 'adbPath') return detectedPaths.adbPath || null;
      if (fieldKey === 'sandboxDir') return detectedPaths.sandboxDir || null;
    }
    if (secId === 'storage') {
      return storagePaths[fieldKey] || null;
    }
    return null;
  };

  return (
    <dialog
      className="settings-modal"
      ref={dialog}
      onClick={(e) => {
        if (e.target === dialog.current && !busy) cancel();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
      aria-labelledby="settings-title"
    >
      <header className="modal-heading">
        <h2 id="settings-title">{t('settings')}</h2>
        <button
          type="button"
          aria-label="关闭设置"
          onClick={cancel}
          disabled={busy}
        >
          <X size={18} />
        </button>
      </header>
      <div className="settings-body">
        <aside>
          <label className="filter-input">
            <Search size={15} />
            <input
              aria-label="搜索设置"
              placeholder="搜索设置"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          {visible.map((s) => (
            <button
              type="button"
              key={s.id}
              className={!isAbout && s.id === section?.id ? 'selected' : ''}
              onClick={() => select(s.id)}
            >
              <s.icon size={16} />
              {s.title}
            </button>
          ))}
          {showAboutNav && (
            <button
              type="button"
              className={isAbout ? 'selected' : ''}
              onClick={() => select('about')}
            >
              <Info size={16} />
              关于与更新
            </button>
          )}
        </aside>
        <form
          id="pref-form"
          onSubmit={(e) => {
            e.preventDefault();
            void action(async () => {
              await save(settings, key);
              onApplied();
              close();
            });
          }}
        >
          {isAbout ? (
            <div className="about-pane">
              <h3>关于 MEGUMIN · 红魔解析工坊</h3>
              <div className="about-card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 15 }}>MEGUMIN APK Analysis Workbench</strong>
                  <span className="ui-badge gold">v0.1.7</span>
                </div>
                <p style={{ margin: '8px 0 0', color: 'var(--dim)', lineHeight: 1.65 }}>
                  开箱即用的纯 Rust 原生 Android 逆向与动态分析工作台：集成 Multi-DEX 反编译、ELF (.so) Rizin 伪 C 还原、系统级 CA 一键抓包、SNI HTTPS 解密、Frida 实时脚本执行、专属 Megumin-Lab 沙箱与 MCP AI 协同。
                </p>

                <div className="about-actions">
                  <button
                    type="button"
                    className="command primary"
                    disabled={checkingUpdate || !client.isLive}
                    onClick={() => void checkUpdates()}
                  >
                    {checkingUpdate ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    {checkingUpdate ? '正在检查更新…' : '检查更新'}
                  </button>
                  <button
                    type="button"
                    className="command"
                    onClick={() =>
                      void action(() =>
                        openExternalUrl(updateResult?.repoUrl || GITHUB_REPO_URL)
                      )
                    }
                  >
                    <Github size={14} /> GitHub 仓库 <ExternalLink size={12} />
                  </button>
                  <button
                    type="button"
                    className="command"
                    onClick={() =>
                      void action(() =>
                        openExternalUrl(updateResult?.releasesUrl || GITHUB_RELEASES_URL)
                      )
                    }
                  >
                    <Download size={14} /> 查看全部发行版 <ExternalLink size={12} />
                  </button>
                </div>

                {updateResult && (
                  <div
                    className={`update-card ${
                      updateResult.error
                        ? 'error'
                        : updateResult.hasUpdate
                          ? 'available'
                          : 'latest'
                    }`}
                  >
                    {updateResult.error ? (
                      <>
                        <strong>检查更新失败</strong>
                        <p>{updateResult.error}</p>
                      </>
                    ) : updateResult.hasUpdate ? (
                      <>
                        <div className="update-card-head">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <Sparkles size={14} style={{ color: 'var(--accent)' }} />
                            <strong>
                              发现新版本：{updateResult.releaseName || `v${updateResult.latestVersion}`}
                            </strong>
                          </span>
                          <span className="ui-badge gold">
                            v{updateResult.currentVersion} → v{updateResult.latestVersion}
                          </span>
                        </div>
                        {updateResult.notes && (
                          <pre className="update-notes">{updateResult.notes.slice(0, 800)}</pre>
                        )}
                        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                          <button
                            type="button"
                            className="command primary"
                            onClick={() =>
                              void action(() =>
                                openExternalUrl(
                                  updateResult.releaseUrl || GITHUB_RELEASES_URL
                                )
                              )
                            }
                          >
                            <Download size={13} /> 前往 GitHub 下载更新
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="update-card-head">
                        <strong>
                          当前已是最新版本（v{updateResult.latestVersion || updateResult.currentVersion}）
                        </strong>
                        <span className="ui-badge ok">最新</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="about-grid">
                  <div>
                    <small>静态解析内核</small>
                    <b>Rust AXML / ARSC / Multi-DEX / Goblin + Rizin 伪 C</b>
                  </div>
                  <div>
                    <small>动态分析沙箱</small>
                    <b>Megumin-Lab 专属环境 · 投屏和高级组件需逐项验证</b>
                  </div>
                  <div>
                    <small>本地隐私与开源</small>
                    <b>100% 本地离线运行，零遥测上报，API 密钥本地 AES-GCM 加密 · GitHub 开源</b>
                  </div>
                </div>
              </div>
            </div>
          ) : section ? (
            <>
              <h3>{section.title}</h3>
              {section.id === 'runtime' && (
                <>
                  <p className="runtime-note">在动态分析中打开“专属沙箱”检查并启动随包环境。这里的自选路径只用于高级流程。</p>
                  <button type="button" className="command" aria-expanded={advancedRuntime}
                    onClick={() => setAdvancedRuntime(v => !v)}>
                    {advancedRuntime ? '收起' : '展开'}高级设置 · 自选模拟器、组件和路径
                  </button>
                </>
              )}
              {section.id === 'runtime' && (advancedRuntime || needle) && (
                <>
                  {runtime || (
                    <EmulatorPanel
                      onDetectedPaths={handleDetectedPaths}
                      persist={async () => {
                        await save(settings, key);
                        onApplied();
                      }}
                    />
                  )}
                  <div className="runtime-divider">
                    <strong>路径、性能与投屏配置</strong>
                    {(detectedPaths.sdkPath ||
                      detectedPaths.adbPath ||
                      detectedPaths.sandboxDir) && (
                      <button
                        type="button"
                        className="command"
                        onClick={() => {
                          preview({
                            ...settings,
                            runtime: {
                              ...settings.runtime,
                              sdkPath:
                                settings.runtime.sdkPath ||
                                detectedPaths.sdkPath ||
                                '',
                              adbPath:
                                settings.runtime.adbPath ||
                                detectedPaths.adbPath ||
                                '',
                              sandboxDir:
                                settings.runtime.sandboxDir ||
                                detectedPaths.sandboxDir ||
                                '',
                            },
                          });
                          notice('已自动填入本机探测到的路径，点击右下角“保存设置”生效');
                        }}
                      >
                        <Sparkles size={13} /> 自动填入探测路径
                      </button>
                    )}
                  </div>
                </>
              )}
              {section.fields.map((f) => {
                if (section.id === 'runtime' && !advancedRuntime && !needle &&
                    ['sdkPath','adbPath','sandboxDir','devices','proxyPort'].includes(f.key)) return null;
                const value = (
                  settings[section.id] as unknown as Record<string, unknown>
                )[f.key];
                const fieldKey = `${section.id}.${f.key}`;
                let control: ReactNode;
                const change = (v: unknown) => update(section.id, f.key, v);
                const hint = detectedHintFor(section.id, f.key);

                if (f.key === 'apiKey')
                  control = (
                    <input
                      aria-label={f.label}
                      type="password"
                      autoComplete="new-password"
                      value={key ?? ''}
                      placeholder={
                        hasKey ? '已保存 · 输入新密钥替换' : '输入 API Key'
                      }
                      onChange={(e) => setKey(e.target.value)}
                    />
                  );
                else if (f.pathKind) {
                  const strVal = String(value ?? '');
                  control = (
                    <div className="path-field-wrap">
                      <div className="directory-field">
                        <input
                          aria-label={f.label}
                          placeholder={
                            hint
                              ? `自动探测：${hint}`
                              : f.placeholder || '留空跟随自动探测 / 默认目录'
                          }
                          value={strVal}
                          onChange={(e) => change(e.target.value)}
                        />
                        {strVal && (
                          <button
                            type="button"
                            className="command"
                            title="清空并恢复自动探测"
                            onClick={() => change('')}
                          >
                            清空
                          </button>
                        )}
                        <button
                          type="button"
                          className="command"
                          disabled={busy}
                          title={
                            canBrowseNative
                              ? f.pathKind === 'file'
                                ? '打开文件选择器'
                                : '打开文件夹选择器'
                              : '桌面客户端支持图形化选择，浏览器模式下请手动粘贴路径'
                          }
                          onClick={() => void pickPath(f.pathKind!, (p) => change(p))}
                        >
                          {f.pathKind === 'file' ? (
                            <FileSearch size={13} />
                          ) : (
                            <FolderOpen size={13} />
                          )}
                          {f.pathKind === 'file' ? '选择文件' : '选择目录'}
                        </button>
                      </div>
                      {hint && !strVal && (
                        <small className="path-hint" title={hint}>
                          当前自动使用：{hint}
                        </small>
                      )}
                    </div>
                  );
                } else if (f.options)
                  control = (
                    <select
                      aria-label={f.label}
                      value={String(value ?? f.options[0][0])}
                      onChange={(e) =>
                        change(
                          f.numeric ? Number(e.target.value) : e.target.value
                        )
                      }
                    >
                      {f.options.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  );
                else if (f.kind === 'toggle')
                  control = (
                    <input
                      aria-label={f.label}
                      type="checkbox"
                      role="switch"
                      checked={Boolean(value)}
                      onChange={(e) => change(e.target.checked)}
                    />
                  );
                else if (f.kind === 'text')
                  control = (
                    <textarea
                      rows={3}
                      value={String(value ?? '')}
                      onChange={(e) => change(e.target.value)}
                    />
                  );
                else if (f.kind === 'list')
                  control = (
                    <textarea
                      rows={3}
                      value={
                        fieldKey in listDrafts
                          ? listDrafts[fieldKey]
                          : Array.isArray(value)
                            ? value.join('\n')
                            : String(value ?? '')
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        setListDrafts((prev) => ({ ...prev, [fieldKey]: raw }));
                        change(
                          raw
                            .split(/\r?\n/)
                            .map((v) => v.trim())
                            .filter(Boolean)
                        );
                      }}
                    />
                  );
                else if (f.min !== undefined)
                  control = (
                    <input
                      type="number"
                      min={f.min}
                      max={f.max}
                      step={f.step ?? 1}
                      value={Number(value)}
                      onChange={(e) => change(Number(e.target.value))}
                    />
                  );
                else
                  control = (
                    <input
                      value={String(value ?? '')}
                      onChange={(e) => change(e.target.value)}
                    />
                  );
                return (
                  <label className="setting-field" key={section.id + f.key}>
                    <span>{f.label}</span>
                    {control}
                  </label>
                );
              })}
              {section.id === 'appearance' && (
                <button
                  type="button"
                  className="command"
                  onClick={() => {
                    preview(saved);
                    onWizard();
                  }}
                >
                  重新运行新手引导
                </button>
              )}
              {section.id === 'storage' && (
                <div className="pane-controls">
                  <button
                    type="button"
                    disabled={!client.isLive}
                    className="command"
                    onClick={() =>
                      void action(async () => {
                        const rows = await client.requestJson<
                          {
                            key: string;
                            path: string;
                            bytes: number;
                            unreadable: number;
                          }[]
                        >('/api/storage/stats');
                        notice(
                          rows
                            .map(
                              (r) =>
                                r.path +
                                ' · ' +
                                (r.bytes / 1048576).toFixed(1) +
                                ' MiB' +
                                (r.unreadable ? '（部分目录不可读）' : '')
                            )
                            .join('\n')
                        );
                      })
                    }
                  >
                    查看已保存目录的占用
                  </button>
                  <button
                    type="button"
                    disabled={!client.isLive}
                    className="command"
                    onClick={() =>
                      void action(async () => {
                        await client.requestJson('/api/storage/open', {
                          method: 'POST',
                          body: JSON.stringify({ key: 'baseDir' }),
                        });
                      })
                    }
                  >
                    打开已保存目录
                  </button>
                </div>
              )}
              {section.id === 'ai' && (
                <button
                  type="button"
                  className="command"
                  disabled={busy || !client.isLive}
                  onClick={() =>
                    void action(async () => {
                      const r = await client.requestJson<{
                        latencyMs: number;
                        modelFound: boolean;
                      }>('/api/ai/test', {
                        method: 'POST',
                        body: JSON.stringify({ ...settings.ai, apiKey: key }),
                      });
                      notice(
                        '握手成功 · ' +
                          r.latencyMs +
                          ' ms · ' +
                          (r.modelFound ? '模型可用' : '服务未列出此模型')
                      );
                    })
                  }
                >
                  测试连通性
                </button>
              )}
              {section.id === 'plugins' && (
                <button
                  type="button"
                  className="command"
                  disabled={busy || !client.isLive}
                  onClick={() =>
                    void action(async () => {
                      await save(settings, key);
                      const rows = await client.reloadPlugins();
                      onApplied();
                      notice('已重新加载 ' + rows.length + ' 个插件');
                    })
                  }
                >
                  保存并重载插件
                </button>
              )}
            </>
          ) : (
            <p>没有匹配的设置项</p>
          )}
        </form>
      </div>
      <footer>
        <span role="status">{status}</span>
        <button className="command" onClick={cancel} disabled={busy}>
          取消
        </button>
        <button
          className="command primary"
          type="submit"
          form="pref-form"
          disabled={busy}
        >
          {busy ? <LoaderCircle size={15} /> : <Check size={15} />}保存设置
        </button>
      </footer>
    </dialog>
  );
}
