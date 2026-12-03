export const panels = {
  java: ['Java 源码', true],
  smali: ['Smali 指令', true],
  cfg: ['CFG 控制流图', true],
  elf: ['ELF 原生库', true],
  xrefs: ['引用与调用树', false],
  manifest: ['应用清单', false],
  resource: ['资源预览', true],
  screen: ['模拟器屏幕', false],
  hub: ['功能中心', false],
  probe: ['Frida 脚本工坊', false],
  traffic: ['网络流量', false],
  terminal: ['ADB 终端', true],
  logs: ['Logcat 日志', true],
  storage: ['存储与 SQLite', false],
  modules: ['内存与原生模块', false],
  timeline: ['事件时间线', false],
  frameworks: ['Magisk / LSPosed', false],
  source: ['静态源码对照', true],
} as const;
export type PanelKind = keyof typeof panels;
export interface PanelSpec {
  kind: PanelKind;
  target?: string;
}
export interface DockHandle {
  open: (kind: PanelKind, target?: string, reuse?: boolean) => void;
  reset?: () => void;
  quad?: () => void;
}
