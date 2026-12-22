import type { PanelKind } from '../dock/panelRegistry';

export const dynamicPanels: PanelKind[] = [
  'traffic', 'screen', 'logs', 'source', 'timeline', 'storage', 'modules', 'elf', 'terminal', 'probe', 'frameworks', 'hub'
];

// Existing saved layouts can still refer to the hub panel.
export function DynamicFeatureHub({ open }: { open: (kind: PanelKind) => void }) {
  return <section className="workflow-guide">
    <h2>从一条请求开始</h2>
    <ol>
      <li><strong>找返回内容</strong><p>打开网络请求，用路径筛选记录。点一行就能看到响应正文。</p></li>
      <li><strong>连续比较</strong><p>查找正文字段，再点下一条。切到头部可以比较相同的响应头。</p></li>
      <li><strong>看代码后返回</strong><p>有关联的记录会显示“查看源码”。点击“返回动态分析”继续阅读。</p></li>
    </ol>
    <button className="command primary" onClick={() => open('traffic')}>打开网络请求</button>
    <p>使用“添加工具”打开设备投屏或其他工具。拖动标签可分栏，“布局”可随时切换排列。</p>
  </section>;
}
