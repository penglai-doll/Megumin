import { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import type { ClassDetail } from '../types/protocol';
import { usePrefs } from '../settings';
type Block = {
  id: number;
  pc: number;
  instructions: { pc: number; mnemonic: string; target?: number }[];
  predecessors: number[];
  successors: { to: number; kind: string }[];
};
type Graph = { entry: number | null; blocks: Block[] };
type Props = {
  classDetail: ClassDetail;
  methodSymbol?: string;
  onJumpToLine: (line: number) => void;
  onAskAi: (prompt: string) => void;
};
const hex = (pc: number) => '0x' + pc.toString(16).padStart(4, '0');
export function CfgGraphView({
  classDetail: d,
  methodSymbol,
  onJumpToLine,
  onAskAi,
}: Props) {
  const { client } = usePrefs(),
    [selected, method] = useState(''),
    [graph, show] = useState<Graph | null>(null),
    [block, select] = useState(0),
    [error, fail] = useState('');
  const methods = d.methods.map((m) => ({
    symbol: d.className + '.' + m.name + m.signature,
    line: m.lineStart,
    title: m.name + m.signature,
  }));
  const symbol =
    methods.find((m) => m.symbol === selected)?.symbol ||
    methods.find((m) => m.symbol === methodSymbol)?.symbol ||
    methods[0]?.symbol;
  useEffect(() => {
    let live = true;
    show(null);
    fail('');
    if (!symbol) return;
    if (!client.isLive) {
      fail('连接本地分析引擎后可读取 DEX 控制流。');
      return;
    }
    void client
      .invokeTool('dex.control_flow', { symbol })
      .then((r) => {
        if (!live) return;
        if (!r.ok) throw Error(r.summary);
        const data = r.data as Graph;
        show(data);
        select(data.entry ?? 0);
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [client, symbol]);
  const node = graph?.blocks.find((b) => b.id === block),
    jump = methods.find((m) => m.symbol === symbol);
  const edge = (id: number, label: string, key: string) => (
    <button type="button" className="ui-btn sm" key={key} onClick={() => select(id)}>
      {label} · B{id}
    </button>
  );
  return (
    <div className="cfg-browser">
      <header>
        <GitBranch size={16} style={{ color: 'var(--accent)' }} />
        <b>DEX 控制流</b>
        <select
          className="ui-select"
          aria-label="控制流方法"
          value={symbol || ''}
          onChange={(e) => method(e.target.value)}
        >
          {methods.map((m) => (
            <option key={m.symbol} value={m.symbol}>
              {m.title}
            </option>
          ))}
        </select>
      </header>
      {node && graph ? (
        <div className="cfg-content">
          <nav aria-label="基本块">
            {graph.blocks.map((b) => (
              <button
                key={b.id}
                onClick={() => select(b.id)}
                aria-current={block === b.id}
              >
                B{b.id}　{hex(b.pc)}
              </button>
            ))}
          </nav>
          <section>
            <div className="cfg-edges">
              <b>前驱</b>
              {node.predecessors.length
                ? node.predecessors.map((id) => edge(id, '来自', String(id)))
                : '入口'}
            </div>
            <pre className="cfg-ops">
              {node.instructions
                .map(
                  (i) =>
                    hex(i.pc) +
                    '  ' +
                    i.mnemonic +
                    (i.target != null ? ' → ' + hex(i.target) : '')
                )
                .join('\n')}
            </pre>
            <div className="cfg-edges">
              <b>后继</b>
              {node.successors.length
                ? node.successors.map((e, i) => edge(e.to, e.kind, String(i)))
                : '终点'}
            </div>
          </section>
        </div>
      ) : (
        <p role="status">
          {error ||
            (!symbol
              ? '此类没有方法'
              : graph
                ? '此方法没有 DEX 指令'
                : '读取基本块…')}
        </p>
      )}
      {node && (
        <footer className="pane-controls">
          <button
            className="command"
            onClick={() => jump && onJumpToLine(jump.line)}
          >
            定位方法声明
          </button>
          <button
            className="command"
            onClick={() =>
              onAskAi(
                '解释 DEX 方法 ' +
                  symbol +
                  ' 在 ' +
                  hex(node.pc) +
                  ' 的基本块及后继。' +
                  JSON.stringify(node)
              )
            }
          >
            解释所选基本块
          </button>
        </footer>
      )}
    </div>
  );
}
