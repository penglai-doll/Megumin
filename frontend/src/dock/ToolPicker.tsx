import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AppWindow, Columns2, LayoutGrid, Maximize2, PanelTop, Puzzle, Search, X } from 'lucide-react';
import type { ToolDescriptor } from '../types/protocol';
import { toolTitle } from './toolLabels';
import { panels, type PanelKind } from './panelRegistry';

export const ToolCatalog = createContext<{
  tools: ToolDescriptor[];
  open: (tool: ToolDescriptor) => void;
}>({ tools: [], open: () => {} });

export const layouts = [
  ['focus', '专注 / 还原', Maximize2],
  ['single', '合并为标签', PanelTop],
  ['dual', '双栏', Columns2],
  ['grid', '四宫格', LayoutGrid],
  ['float', '悬浮当前工具', AppWindow],
  ['default', '默认排列', Columns2],
] as const;
export type Arrangement = typeof layouts[number][0];

export function ToolPicker({ layout, choices, choose, close, arrange }: {
  layout: boolean;
  choices: PanelKind[];
  choose: (kind: PanelKind) => void;
  close: () => void;
  arrange: (id: Arrangement) => void;
}) {
  const { tools, open } = useContext(ToolCatalog);
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector('input')?.focus();
    return () => element.close();
  }, []);
  const matches = (...v: string[]) => v.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const visible = choices.filter(k => matches(k, panels[k][0]));
  const available = tools.filter(t => matches(t.id, toolTitle(t), t.pluginId, t.description));
  return (
    <dialog className="tool-picker" ref={dialog} aria-label={layout ? '排列工具' : '添加工具'}
      onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <section>
        <header><strong>{layout ? '排列工具' : '添加工具'}</strong>
          <button type="button" className="command" onClick={close} aria-label="关闭"><X size={15}/></button></header>
        {layout ? <>
          <p>排列会保留所有标签。拖动标签可自定义分栏。</p>
          <div className="picker-grid">{layouts.map(([key, title, Icon]) =>
            <button key={key} type="button" onClick={() => { close(); arrange(key); }}>
              <Icon size={16}/>{title}
            </button>)}</div>
        </> : <>
          <label><Search size={16}/><input placeholder="搜索名称、插件或工具 ID" aria-label="搜索工具"
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                dialog.current?.querySelector<HTMLButtonElement>('.picker-results button')?.click();
            }}/></label>
          <div className="picker-results" key={query}>
            {!!visible.length && <><h3>工作台面板</h3>
              <div className="picker-grid">{visible.map(k =>
                <button type="button" key={k} onClick={() => { close(); choose(k); }}>
                  {panels[k][0]}<small>{panels[k][1] ? '可多开' : '打开'}</small>
                </button>)}</div></>}
            {!!available.length && <><h3>插件工具 · 进入插件中心查看参数</h3>
              {available.map(t =>
                <button key={t.id} type="button" title={t.description} onClick={() => { close(); open(t); }}>
                  <Puzzle size={15}/><span>{toolTitle(t)}<small>{t.id} · {t.readOnly?'只读':'可能更改状态'} · {t.pluginId}</small></span>
                </button>)}</>}
            {!visible.length && !available.length && <p>没有匹配的工具，请尝试其他关键词。</p>}
          </div>
        </>}
      </section>
    </dialog>
  );
}
