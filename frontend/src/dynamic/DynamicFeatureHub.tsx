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
  ['traffic', 'HTTP/HTTPS 实时抓包、域名聚类、CA 导入与源码定位', Network],
  ['probe', '内置探针库、Frida JS 脚本编辑器与豆之助自动生成 Hook', Activity],
  ['logs', '实时结构化 Logcat、等级过滤与崩溃堆栈跳转源码', FileText],
  ['storage', '应用沙箱目录对比、SharedPreferences 与 SQLite 只读查询', Database],
  ['modules', '进程内存映射权限、RWX 高亮与直达 .so 原生库反编译', Boxes],
  ['frameworks', '沙箱环境核检、Magisk / LSPosed 模块状态与 Frida 诊断', Library],
  ['terminal', '完整交互式 ADB Shell 终端，支持任意命令与 Ctrl+C', SquareTerminal],
  ['timeline', '统一对齐网络、探针与生命周期事件的毫秒时间线', Timer],
  ['source', '动态调试时与反编译 Java / Smali 源码并排查阅', Code2],
] as const;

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
  return (
    <section className="feature-hub">
      <div className="quickstart-hero">
        <div className="quickstart-hero-head">
          <div className="quickstart-hero-title">
            <Rocket size={15} style={{ color: 'var(--accent)' }} />
            <span>零配置快速上手 · 一键启动动态分析</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span className={`doctor-pill ${hasRealDevice ? 'ok' : 'warn'}`}>
              <CheckCircle2 size={11} />
              {hasRealDevice ? `设备已连接 (${device})` : '等待启动模拟器'}
            </span>
            <span className={`doctor-pill ${proxyPort ? 'ok' : ''}`}>
              <Network size={11} />
              {proxyPort ? `抓包代理 :${proxyPort}` : '抓包代理待启动'}
            </span>
          </div>
        </div>
        <div className="quickstart-hero-sub">
          {hasRealDevice
            ? `当前已连接 ${device}${pkg ? `，目标应用 ${pkg}` : ''}。点击下方按钮可自动配齐 Root、系统级 CA 与 Frida 并开启抓包，零基础直接上手。`
            : '点击下方按钮将自动后台启动 Megumin-Lab 沙箱、自动安装系统级 CA 与启动 Frida Server、安装当前 APK 并开启 SNI HTTPS 抓包，左侧直接显示可触控屏幕。'}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {onQuickStart && (
            <button
              type="button"
              className="ui-btn sm success"
              disabled={busy}
              onClick={() => onQuickStart(true)}
            >
              <Play size={12} />
              {busy
                ? '正在准备环境…'
                : hasRealDevice
                  ? '一键安装 APK 并开始抓包'
                  : '一键启动专属沙箱 + 抓包'}
            </button>
          )}
          {onStartProxy && (
            <button
              type="button"
              className="ui-btn sm primary"
              disabled={busy}
              onClick={() => {
                open('traffic');
                if (!proxyPort) onStartProxy();
              }}
            >
              <Network size={12} />
              {proxyPort ? '打开实时抓包面板' : '打开并开启抓包'}
            </button>
          )}
          {onSetupEnv && hasRealDevice && (
            <button
              type="button"
              className="ui-btn sm"
              disabled={busy}
              onClick={onSetupEnv}
            >
              <ShieldCheck size={12} /> 一键配齐环境 (CA + Frida)
            </button>
          )}
        </div>
      </div>

      <div className="feature-hub-head">
        <div>
          <h2>动态分析功能中心</h2>
          <p>点击任意模块在当前工作区打开，所有窗口均支持拖拽停靠与分屏并排</p>
        </div>
        <span className="ui-badge gold">多窗口自由停靠</span>
      </div>
      <div className="feature-grid">
        {features
          .filter(
            ([k]) =>
              !simple || ['traffic', 'probe', 'logs', 'storage', 'timeline', 'frameworks'].includes(k)
          )
          .map(([k, detail, Icon]) => (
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
    </section>
  );
}
