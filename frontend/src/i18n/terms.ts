const labels: Record<string, string> = {
  storage: '本地存储', network: '网络通信', crypto: '加密算法', webview: '网页组件',
  manifest: '应用清单', native: '原生库', secrets: '敏感凭据', privacy: '隐私',
  critical: '严重', high: '高危', medium: '中危', low: '低危', info: '提示',
  exported: '对外暴露', internal: '仅内部', ready: '待分析', pending: '等待',
  queued:'等待', running: '运行中', completed: '已完成', failed: '失败', skipped: '已跳过', partial:'部分完成',
  safeaudit:'安全审计', interactive:'交互调试', autonomous:'自动审计',
};
export const term = (key: string) => labels[key.toLowerCase()] ?? key;
