import {
  Activity,
  Boxes,
  CheckCircle2,
  Code2,
  Database,
  FileText,
  Library,
  Network,
  Play,
  Rocket,
  ShieldCheck,
  SquareTerminal,
  Timer,
} from 'lucide-react';
import type { PanelKind } from '../dock/panelRegistry';
import { panels } from '../dock/panelRegistry';

export const features = [
  ['traffic', '查看应用全部 HTTP / HTTPS 请求与返回内容', Network],
  ['probe', '运行 Frida 脚本，实时拦截方法调用与加密参数', Activity],
  ['logs', '查看应用实时日志，点异常堆栈直达源码', FileText],
  ['storage', '自动浏览应用私有文件、配置 XML 与 SQLite 表', Database],
  ['modules', '查看加载的原生 .so 模块并直达反编译伪 C', Boxes],
  ['terminal', '在设备里直接执行任意 ADB Shell 命令', SquareTerminal],
  ['frameworks', '管理 Magisk / LSPosed 模块与沙箱快照', Library],
  ['timeline', '按时间轴回看抓包、日志与探针事件', Timer],
  ['source', '动态分析时并排对照反编译 Java / Smali 源码', Code2],
] as const;

const CORE_KINDS: PanelKind[] = ['traffic', 'probe', 'logs', 'storage', 'modules', 'terminal'];
const EXTRA_KINDS: PanelKind[] = ['frameworks', 'timeline', 'source'];

export function DynamicFeatureHub({
  open,
  simple,
  device,
  pkg,
  proxyPort,
  busy,
  onQuickStart,
  onStartProxy,
  onSetupEnv,
}: {
  open: (k: PanelKind) => void;
  simple: boolean;
  device?: string;
  pkg?: string;
  proxyPort?: number | null;
  busy?: boolean;
  onQuickStart?: (withProxy: boolean) => void;
  onStartProxy?: () => void;
  onSetupEnv?: () => void;
}) {
  const hasRealDevice = Boolean(device) && !device?.startsWith('sim-');
  const coreCards = features.filter(([k]) => CORE_KINDS.includes(k));
  const extraCards = features.filter(([k]) => EXTRA_KINDS.includes(k));

  return (
    <section className="feature-hub">
      {/* 3-Step Zero-Config Hero Card */}
      <div className="quickstart-hero">
        <div className="quickstart-hero-head">
          <div className="quickstart-hero-title">
            <Rocket size={16} style={{ color: 'var(--accent)' }} />
            <span>三步上手动态分析</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span className={`doctor-pill ${hasRealDevice ? 'ok' : ''}`}>
              <CheckCircle2 size={11} />
              {hasRealDevice ? `已连接 ${device}` : '① 待启动模拟器'}
            </span>
            <span className={`doctor-pill ${proxyPort ? 'ok' : ''}`}>
              <Network size={11} />
              {proxyPort ? `抓包中 :${proxyPort}` : '② 抓包未开启'}
            </span>
          </div>
        </div>

        <div className="hub-step-strip">
          <div className={`hub-step ${hasRealDevice ? 'done' : 'active'}`}>
            <b>1</b>
            <div>
              <strong>启动沙箱</strong>
              <small>自动配齐 Root、系统 CA 与 Frida</small>
            </div>
          </div>
          <div className={`hub-step ${proxyPort ? 'done' : hasRealDevice ? 'active' : ''}`}>
            <b>2</b>
            <div>
              <strong>开启抓包 / 操作手机</strong>
              <small>在左侧直接点击 App 触发请求</small>
            </div>
          </div>
          <div className="hub-step">
            <b>3</b>
            <div>
              <strong>看请求 · 跑脚本 · 查数据</strong>
              <small>点击下方任意功能立即查看</small>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {onQuickStart && (
            <button
              type="button"
              className="ui-btn success"
              disabled={busy}
              onClick={() => onQuickStart(true)}
            >
              <Play size={13} />
              {busy
                ? '正在准备环境…'
                : hasRealDevice
                  ? pkg
                    ? '一键装包运行 + 开启抓包'
                    : '一键配齐环境 + 开启抓包'
                  : '一键启动专属沙箱 + 抓包'}
            </button>
          )}
          {onStartProxy && (
            <button
              type="button"
              className="ui-btn primary"
              disabled={busy}
              onClick={() => {
                open('traffic');
                if (!proxyPort) onStartProxy();
              }}
            >
              <Network size={13} />
              {proxyPort ? '查看实时抓包' : '直接打开抓包'}
            </button>
          )}
          {onSetupEnv && hasRealDevice && (
            <button
              type="button"
              className="ui-btn"
              disabled={busy}
              onClick={onSetupEnv}
            >
              <ShieldCheck size={13} /> 重新配齐 CA / Frida
            </button>
          )}
        </div>
      </div>

      {/* Core 6 Feature Cards */}
      <div className="feature-hub-head">
        <div>
          <h2>常用分析功能</h2>
          <p>点一下即可在右侧打开，也可以直接用顶部标签随时切换</p>
        </div>
      </div>
      <div className="feature-grid">
        {coreCards.map(([k, detail, Icon]) => (
          <button
            type="button"
            className="feature-card raw-btn"
            key={k}
            onClick={() => open(k)}
          >
            <span className="feature-card-icon">
              <Icon size={18} />
            </span>
            <span>
              <strong>{panels[k][0]}</strong>
              <small>{detail}</small>
            </span>
          </button>
        ))}
      </div>

      {/* Extra Tools Slim Row */}
      {!simple && (
        <div className="hub-extra-row">
          <span style={{ fontSize: 11.5, color: 'var(--dim)' }}>更多工具：</span>
          {extraCards.map(([k, , Icon]) => (
            <button
              type="button"
              key={k}
              className="ui-btn sm"
              onClick={() => open(k)}
            >
              <Icon size={12} /> {panels[k][0]}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
