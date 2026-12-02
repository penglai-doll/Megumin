import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  ShieldCheck,
} from 'lucide-react';
import { EmulatorPanel } from './EmulatorPanel';
import { usePrefs, type Settings } from '../settings';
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
      { key: 'experience', label:'上手模式', options:options('simple|简洁模式','expert|专业模式') },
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
  {id:'storage',title:'存储与路径',icon:Blocks,fields:[
    {key:'baseDir',label:'默认存储目录'},{key:'workspacesDir',label:'工作区目录'},{key:'exportsDir',label:'导出目录'},
    {key:'scriptsDir',label:'脚本目录'},{key:'pluginsDir',label:'插件目录'},{key:'sandboxDir',label:'沙箱目录'}]},
  {id:'analysis',title:'一键分析策略',icon:Search,fields:[
    {key:'includeQuickDynamic',label:'包含快速动态分析',kind:'toggle'},
    {key:'dynamicTimeoutSec',label:'动态采样时间（秒）',min:1,max:300},
    {key:'dynamicAutoInstall',label:'自动安装当前 APK',kind:'toggle'},
    {key:'dynamicCaptureTraffic',label:'采集网络活动',kind:'toggle'},{key:'dynamicDefaultProbes',label:'默认动态探针 ID',kind:'list'}]},
  {
    id: 'runtime',
    title: '模拟器与运行环境',
    icon: Monitor,
    fields: [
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
          'h264|H.264 硬件流 (推荐 · 30–60 FPS 低延迟)',
          'mjpeg|JPEG 高速帧流 (高兼容 · 中低延迟)',
          'png|ADB PNG 无损帧 (低帧率保底)'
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
      { key: 'sdkPath', label: 'Android SDK 路径' },
      { key: 'adbPath', label: 'ADB 路径' },
      { key: 'devices', label: '本地模拟器地址（每行一项）', kind: 'list' },
      { key: 'proxyPort', label: '抓包代理端口', min: 1, max: 65535 },
      { key: 'sandboxDir', label: '离线沙箱目录' },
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
export function SettingsModal({
  close,
  onApplied,
  onWizard,
  runtime,
}: {
  close: () => void;
  onWizard: () => void;
  onApplied: () => void;
  runtime?: ReactNode;
}) {
  const { settings, saved, preview, save, t, hasKey, client } = usePrefs();
  const [selected, select] = useState<Section>('appearance'),
    [query, search] = useState(''),
    [key, setKey] = useState<string | undefined>();
  const [status, notice] = useState(''),
    [busy, working] = useState(false);
  const [listDrafts, setListDrafts] = useState<Record<string, string>>({});
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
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
      notice(String(e));
    } finally {
      working(false);
    }
  };
  const needle = query.trim().toLowerCase(),
    visible = sections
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
    !needle || '关于与安全声明版本协议合法免责aboutlicense'.includes(needle);
  const isAbout = selected === 'about' && showAboutNav;
  const section = isAbout
    ? null
    : visible.find((s) => s.id === selected) || visible[0];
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
              关于与安全声明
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ fontSize: 15 }}>MEGUMIN APK Analysis Workbench</strong>
                  <span className="ui-badge gold">v0.1.1</span>
                </div>
                <p style={{ margin: '8px 0 0', color: 'var(--dim)', lineHeight: 1.65 }}>
                  面向移动安全研究与 Android 逆向工程的纯 Rust 原生全栈工作台，集成 Multi-DEX 反编译、ELF (.so) 汇编与 Rizin 伪 C 还原、HTTP/HTTPS 代理抓包、模拟器投屏与 MCP AI 协同引擎。
                </p>
                <div className="about-grid">
                  <div>
                    <small>静态解析内核</small>
                    <b>Rust AXML / ARSC / Multi-DEX / Goblin + Rizin</b>
                  </div>
                  <div>
                    <small>动态观测引擎</small>
                    <b>ADB H.264/MJPEG 投屏 · 本机代理抓包 · Logcat / SQLite</b>
                  </div>
                  <div>
                    <small>隐私与遥测</small>
                    <b>100% 本地离线运行，零遥测上报，API 密钥本地 AES-GCM 加密</b>
                  </div>
                </div>
              </div>

              <div className="about-card notice">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6 }}>
                  <ShieldCheck size={15} style={{ color: 'var(--accent)' }} />
                  <strong>合法授权使用与安全声明</strong>
                </div>
                <ul>
                  <li>本工具仅面向自有应用研发调试、教学演示、CTF 竞赛及已获得明确书面授权的移动应用安全评估与合规测试场景。</li>
                  <li>严禁将本工具用于未授权的系统入侵、破解盗版、绕过合法计费/认证机制或任何违反当地法律法规的活动。</li>
                  <li>动态抓包、证书配置、模拟器调试及脚本分析功能均默认服务于受控测试环境，操作者须对自身测试行为与目标授权范围承担全部法律责任。</li>
                </ul>
              </div>
            </div>
          ) : section ? (
            <>
              <h3>{section.title}</h3>
              {section.fields.map((f) => {
                const value = (
                  settings[section.id] as unknown as Record<string, unknown>
                )[f.key];
                const fieldKey = `${section.id}.${f.key}`;
                let control: ReactNode;
                const change = (v: unknown) => update(section.id, f.key, v);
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
                else if (section.id === 'storage')
                  control = <div className="directory-field"><input aria-label={f.label} placeholder="跟随默认目录" value={String(value)} onChange={e=>change(e.target.value)}/>
                    {client.isTauriDesktop && <button type="button" className="command" onClick={()=>void action(async()=>{
                      const path=await window.__TAURI_INTERNALS__?.invoke?.<string|null>('pick_directory'); if(path)change(path);
                    })}>浏览</button>}</div>;
                else if (f.options)
                  control = (
                    <select
                      aria-label={f.label}
                      value={String(value ?? f.options[0][0])}
                      onChange={(e) =>
                        change(f.numeric ? Number(e.target.value) : e.target.value)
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
              {section.id === 'appearance' && <button type="button" className="command" onClick={()=>{preview(saved);onWizard()}}>重新运行新手引导</button>}
              {section.id === 'storage' && <div className="pane-controls"><button type="button" disabled={!client.isLive} className="command" onClick={()=>void action(async()=>{
                const rows=await client.requestJson<{key:string;path:string;bytes:number;unreadable:number}[]>('/api/storage/stats');
                notice(rows.map(r=>r.path+' · '+(r.bytes/1048576).toFixed(1)+' MiB'+(r.unreadable?'（部分目录不可读）':'')).join('\n'));
              })}>查看已保存目录的占用</button><button type="button" disabled={!client.isLive} className="command" onClick={()=>void action(async()=>{
                await client.requestJson('/api/storage/open',{method:'POST',body:JSON.stringify({key:'baseDir'})});
              })}>打开已保存目录</button></div>}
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
              {section.id === 'runtime' &&
                (runtime || (
                  <EmulatorPanel
                    persist={async () => {
                      await save(settings, key);
                      onApplied();
                    }}
                  />
                ))}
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
