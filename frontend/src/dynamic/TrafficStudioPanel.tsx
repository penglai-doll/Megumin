import { useDraft } from '../dock/workspaceMemory';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Globe, Layers, Maximize2, Minimize2, X } from 'lucide-react';
import { FlowInspector, type FlowDetail } from '../components/FlowInspector';
import './traffic.css';

type FlowPath = { host: string; path: string };
export type FlowSelection = { host: string; path?: string };

interface Props {
  flows: FlowPath[];
  selected: FlowSelection;
  select: (value: FlowSelection) => void;
  showSidebar: boolean;
  hideSidebar: () => void;
  toolbar: ReactNode;
  children: ReactNode;
  reader: {
    index: number;
    count: number;
    detail: FlowDetail | null;
    error: string;
    select: (index: number) => void;
    close: () => void;
    actions: ReactNode;
  };
}

function Splitter({ listId, ratio, change }: {
  listId: string; ratio: number; change: (value: number) => void;
}) {
  function resize(value: number) {
    change(Math.max(30, Math.min(57, Math.round(value))));
  }
  return (
    <div
      role="separator" tabIndex={0} className="traffic-splitter"
      aria-label="请求列表宽度" aria-orientation="vertical" aria-controls={listId}
      aria-valuemin={30} aria-valuemax={57} aria-valuenow={ratio} aria-valuetext={ratio + '%'}
      title="拖动或使用左右键调整宽度，双击恢复默认宽度"
      onDoubleClick={() => change(41)}
      onKeyDown={(e) => {
        switch (e.key) {
          case 'ArrowLeft': resize(ratio - 2); break;
          case 'ArrowRight': resize(ratio + 2); break;
          case 'Home': resize(30); break;
          case 'End': resize(57); break;
          default: return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (e.button === 0 && e.isPrimary) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const bounds = e.currentTarget.parentElement!.getBoundingClientRect();
        resize(100 * (e.clientX - bounds.left) / bounds.width);
      }}
    />
  );
}

export function TrafficStudioPanel({
  flows, selected, select, showSidebar, hideSidebar, toolbar, reader, children,
}: Props) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [ratio, setRatio] = useDraft('TrafficStudioPanel.ratio', 41);
  const [focus, setFocus] = useState(false);
  const opened = reader.index >= 0;
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (opened && !wasOpen.current && list.current &&
        getComputedStyle(list.current).visibility === 'hidden') {
      back.current?.focus({ preventScroll: true });
    }
    wasOpen.current = opened;
    if (!opened) setFocus(false);
  }, [opened]);

  function close() {
    reader.close();
    requestAnimationFrame(() => {
      list.current?.querySelector<HTMLElement>('.flow-row.selected')?.focus({ preventScroll: true });
    });
  }
  return (
    <section
      className="traffic-studio"
      data-reading={opened} data-focus={opened && focus}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (showSidebar) hideSidebar();
        else if (opened && e.currentTarget.querySelector('.traffic-reader')?.contains(e.target as Node)) close();
      }}
    >
      <main className="traffic-main">
        <div className="traffic-controls">{toolbar}</div>
        <div className="traffic-browser">
          {showSidebar && (
            <HostTree
              flows={flows} selected={selected} hide={hideSidebar}
              select={(value) => { select(value); hideSidebar(); }}
            />
          )}
          <div className="traffic-records" id={listId} ref={list} style={{ flexBasis: ratio + '%' }}>
            {children}
          </div>
          {opened && <Splitter listId={listId} ratio={ratio} change={setRatio} />}
          <section className="traffic-reader" aria-label="请求详情" hidden={!opened}>
            <div className="traffic-reader-nav">
              <button type="button" ref={back} className="ui-btn sm ghost" aria-label="返回请求列表"
                onClick={close}><ArrowLeft size={13} />列表</button>
              <button type="button" className="ui-btn sm ghost icon-only" aria-label="上一条请求"
                title="上一条请求" disabled={reader.index <= 0}
                onClick={() => reader.select(reader.index - 1)}><ChevronUp size={15} /></button>
              <span aria-live="polite">{reader.index + 1} / {reader.count}</span>
              <button type="button" className="ui-btn sm ghost icon-only" aria-label="下一条请求"
                title="下一条请求" disabled={reader.index + 1 >= reader.count}
                onClick={() => reader.select(reader.index + 1)}><ChevronDown size={15} /></button>
              <button type="button" className="ui-btn sm ghost icon-only traffic-focus"
                title={focus ? '恢复分栏' : '专注阅读'} aria-label={focus ? '恢复分栏' : '专注阅读'}
                onClick={() => setFocus(!focus)}>
                {focus ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              {reader.detail && reader.actions}
            </div>
            {opened && !reader.detail && (
              reader.error ? (
                <div className="flow-message" role="alert">
                  <strong>无法读取这条请求</strong>
                  <span>{reader.error}</span>
                  <button type="button" className="ui-btn sm" onClick={() => reader.select(reader.index)}>
                    重新加载
                  </button>
                </div>
              ) : <div className="flow-message" role="status">正在读取请求详情…</div>
            )}
            <FlowInspector flow={opened ? reader.detail : null} />
          </section>
        </div>
      </main>
    </section>
  );
}

function HostTree({ flows, selected, select, hide }: Pick<Props, 'flows' | 'selected' | 'select'> & { hide: () => void }) {
  const groups = useMemo(() => {
    const tree = new Map<
      string,
      { count: number; paths: Map<string, number> }
    >();
    for (const f of flows) {
      let domain = tree.get(f.host);
      if (!domain) {
        domain = { count: 0, paths: new Map() };
        tree.set(f.host, domain);
      }
      const path = (f.path || '/').split('?')[0] || '/';
      domain.count++;
      domain.paths.set(path, (domain.paths.get(path) || 0) + 1);
    }
    return [...tree].sort((a, b) => b[1].count - a[1].count);
  }, [flows]);

  return (
    <aside className="traffic-host-tree" aria-label="请求域名树">
      <div className="traffic-host-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Globe size={13} style={{ color: 'var(--accent)' }} />
          域名结构
        </span>
        <span className="ui-badge">{groups.length}</span>
        <button type="button" className="ui-btn sm ghost icon-only" aria-label="关闭域名树" onClick={hide}>
          <X size={13} />
        </button>
      </div>
      <div className="traffic-host-scroll">
        <button
          type="button"
          className="traffic-host-btn raw-btn"
          aria-pressed={!selected.host}
          onClick={() => select({ host: '' })}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Layers size={12} /> 全部请求
          </span>
          <span className="ui-badge">{flows.length}</span>
        </button>
        {groups.map(([host, group]) => (
          <details key={host} open={selected.host === host}>
            <summary aria-label={'展开 ' + host}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {host}
              </span>
              <span className="ui-badge">{group.count}</span>
            </summary>
            <button
              type="button"
              className="traffic-host-btn raw-btn"
              aria-pressed={selected.host === host && !selected.path}
              onClick={() => select({ host })}
            >
              <span>全部路径</span>
              <small>{group.count}</small>
            </button>
            {[...group.paths]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([path, count]) => (
                <button
                  type="button"
                  className="traffic-host-btn raw-btn"
                  key={path}
                  aria-pressed={
                    selected.host === host && selected.path === path
                  }
                  onClick={() => select({ host, path })}
                  title={path}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {path}
                  </span>
                  <small>{count}</small>
                </button>
              ))}
          </details>
        ))}
        {groups.length === 0 && (
          <div style={{ padding: '14px 8px', color: 'var(--dim)', fontSize: 11, textAlign: 'center' }}>
            捕获流量后自动按域名聚类
          </div>
        )}
      </div>
    </aside>
  );
}
