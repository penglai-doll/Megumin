import {
  Activity,
  Boxes,
  Code2,
  Database,
  FileText,
  Library,
  Network,
  SquareTerminal,
  Timer,
} from 'lucide-react';
import type { PanelKind } from '../dock/panelRegistry';
import { panels } from '../dock/panelRegistry';

export const features = [
  ['traffic', 'HTTP/HTTPS 实时抓包、域名聚类、系统 CA 安装与源码定位', Network],
  ['probe', '内置探针库、Frida JS 脚本编辑器与豆之助自动生成 Hook', Activity],
  ['logs', '实时结构化 Logcat、等级过滤与崩溃堆栈跳转源码', FileText],
  ['storage', '应用沙箱目录对比、SharedPreferences 与 SQLite 只读查询', Database],
  ['modules', '进程内存映射权限、RWX 高亮与直达 .so 原生库反编译', Boxes],
  ['frameworks', '一键配置沙箱环境、Magisk / LSPosed 管理与 frida-server 启停', Library],
  ['terminal', '完整交互式 ADB Shell 终端，支持任意命令与 Ctrl+C', SquareTerminal],
  ['timeline', '统一对齐网络、探针与生命周期事件的毫秒时间线', Timer],
  ['source', '动态调试时与反编译 Java / Smali 源码并排查阅', Code2],
] as const;

export function DynamicFeatureHub({
  open,
  simple,
}: {
  open: (k: PanelKind) => void;
  simple: boolean;
}) {
  return (
    <section className="feature-hub">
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
              !simple || ['traffic', 'probe', 'logs', 'storage', 'timeline'].includes(k)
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
