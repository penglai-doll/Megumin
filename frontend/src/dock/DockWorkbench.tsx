import { PanelInstance } from './workspaceMemory';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type SerializedDockview,
  type AddPanelPositionOptions,
} from 'dockview';
import { LayoutGrid, Plus } from 'lucide-react';
import { ToolPicker, type Arrangement } from './ToolPicker';
import 'dockview/dist/styles/dockview.css';
import {
  panels,
  type PanelKind,
  type PanelSpec,
  type DockHandle,
} from './panelRegistry';
import { usePrefs } from '../settings';
type RenderPanel = (
  spec: PanelSpec,
  changeTarget: (target: string) => void
) => ReactNode;
const Content = createContext<RenderPanel>(() => null);
function panelTitle(spec: PanelSpec) {
  const title = panels[spec.kind][0];
  if (!spec.target) return title;
  const base = spec.target.split('/').pop() || spec.target;
  const short = ['java', 'smali', 'cfg', 'source'].includes(spec.kind)
    ? base.split('.').pop()
    : base;
  return title + ' · ' + short;
}
function Panel({ params, api }: IDockviewPanelProps<PanelSpec>) {
  const render = useContext(Content);
  function changeTarget(target: string) {
    const next = { ...params, target };
    api.updateParameters(next);
    api.setTitle(panelTitle(next));
  }
  return (
    <div className="dock-content" data-panel={params.kind}>
      <PanelInstance.Provider value={api.id}>{render(params, changeTarget)}</PanelInstance.Provider>
    </div>
  );
}
const components = { content: Panel };
const layouts = new Map<string, SerializedDockview>();
const pending = new Map<string, Promise<unknown>>();
interface Props {
  area: 'static' | 'dynamic';
  hash: string;
  choices: PanelKind[];
  initial: PanelSpec[];
  quad: PanelSpec[];
  renderPanel: RenderPanel;
  handle: RefObject<DockHandle | null>;
  target?: (kind: PanelKind) => string | undefined;
  focus?: (spec: PanelSpec) => void;
  leftActions?: ReactNode;
  actions?: ReactNode;
  hideToolbar?: boolean;
}
export function DockWorkbench(props: Props) {
  const { settings, client } = usePrefs();
  const viewport = useRef<HTMLDivElement>(null);
  const api = useRef<DockviewApi | null>(null),
    latest = useRef(props);
  latest.current = props;
  const [menu, setMenu] = useState<'tools' | 'layout' | null>(null),
    [notice, setNotice] = useState('');

  const cleanup = useRef<(() => void) | null>(null),
    toast = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveLayout = useRef<() => void>(() => {});
  const storageKey = 'dock/' + props.area + '/' + (props.hash || 'empty');

  const arranging = useRef(false);
  function message(s: string) {
    setNotice(s);
    clearTimeout(toast.current);
    toast.current = setTimeout(() => setNotice(''), 3200);
  }
  function add(
    spec: PanelSpec,
    position?: AddPanelPositionOptions,
    reuse = false
  ) {
    const dv = api.current;
    if (!dv) return;
    const [title, multi] = panels[spec.kind];
    const existing = dv.panels.find(
      (p) =>
        p.params?.kind === spec.kind &&
        (!multi || (reuse && p.params.target === spec.target))
    );
    if (existing) {
      if (dv.activePanel?.api.isMaximized() && dv.activePanel.group !== existing.group) dv.exitMaximizedGroup();
      existing.api.setActive();
      if (!multi && !reuse) message(title + '为单例窗口，已聚焦');
      return existing;
    }
    const name = panelTitle(spec);
    let targetPos = position;
    if (!targetPos && props.area === 'dynamic' && dv.groups.length > 1 && spec.kind !== 'screen') {
      const rightPanel = dv.panels.find((p) => p.params?.kind !== 'screen');
      if (rightPanel) {
        targetPos = { referencePanel: rightPanel, direction: 'within' };
      } else {
        const screenPanel = dv.panels.find((p) => p.params?.kind === 'screen');
        if (screenPanel) {
          targetPos = { referencePanel: screenPanel, direction: 'right' };
        }
      }
    }
    if (dv.activePanel?.api.isMaximized() && targetPos) dv.exitMaximizedGroup();
    return dv.addPanel({
      component: 'content',
      id: multi ? spec.kind + '-' + crypto.randomUUID() : spec.kind,
      title: name,
      params: spec,
      renderer: 'always',
      position: targetPos,
    });
  }
  function arrange(mode: Arrangement) {
    const dv = api.current;
    if (!dv || arranging.current) return;
    const active = dv.activePanel;
    if (mode === 'focus') {
      if (active?.api.isMaximized()) active.api.exitMaximized();
      else active?.api.maximize();
      return;
    }
    dv.exitMaximizedGroup();
    if (mode === 'float') {
      if (active) dv.addFloatingGroup(active);
      return;
    }
    // Keep the original React roots, including extra instances and unsaved buffers.
    arranging.current = true;
    try {
      const { initial, quad, area } = latest.current;
      const specs = mode === 'grid' ? quad : mode === 'default' ? initial : [];
      const placed = specs.map(spec => {
        const match = dv.panels.find(p => p.params?.kind === spec.kind &&
          (!spec.target || p.params.target === spec.target));
        return match ?? add(spec, undefined, true)!;
      });
      if (mode === 'single' || mode === 'dual') {
        const first = active ?? dv.panels[0] ?? add(initial[0]);
        if (first) placed.push(first);
        if (mode === 'dual') {
          if (dv.panels.length < 2) {
            const other = [...initial, ...quad].find(spec => spec.kind !== first?.params?.kind);
            if (other) add(other);
          }
          const second = dv.panels.find(p => p !== first && p.group !== first?.group) ??
            dv.panels.find(p => p !== first);
          if (second) placed.push(second);
          if (placed[1]?.params?.kind === 'screen') placed.reverse();
        }
      }
      const [first, right, lower, last] = placed;
      if (!first) return;
      const base = dv.groups.find(g => g.api.location.type === 'grid') ?? dv.addGroup();
      for (const panel of [...dv.panels]) {
        if (panel.group !== base) panel.api.moveTo({ group: base, skipSetActive: true });
      }
      const split = (panel: typeof first, ref: typeof first, position: 'right' | 'bottom') =>
        panel.api.moveTo({ group: ref.group, position, skipSetActive: true });
      if (right) split(right, first, 'right');
      if (lower) split(lower, first, 'bottom');
      if (last && right) split(last, right, 'bottom');
      if (area === 'dynamic' && first.params?.kind === 'screen' && right) {
        for (const panel of [...first.group.panels]) {
          if (panel !== first) panel.api.moveTo({ group: right.group, skipSetActive: true });
        }
        if (!lower) first.api.setSize({ width: Math.round(dv.width * 0.30) });
      }
      for (const panel of placed) panel.api.setActive();
      const preferred = mode === 'default' && area === 'dynamic' ? right : first;
      (mode === 'dual' && active ? active : preferred ?? first).api.setActive();
    } finally {
      arranging.current = false;
      saveLayout.current();
    }
    if (dv.activePanel?.params) latest.current.focus?.(dv.activePanel.params as PanelSpec);
  }
  function ready({ api: dv }: DockviewReadyEvent) {
    cleanup.current?.();
    api.current = dv;
    let saved =
      layouts.get(storageKey) ??
      (settings.layout[storageKey] as unknown as
        | SerializedDockview
        | undefined);
    if (!client.isLive && !saved) {
      try {
        saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      } catch {
        /* rebuild below */
      }
    }
    try {
      if (saved) {
        dv.fromJSON(saved);
        for (const panel of dv.panels) panel.api.setRenderer('always');
      }
      if (!dv.panels.length) {
        arrange('default');
        if (dv.width && dv.width < 840 && props.area === 'dynamic') arrange('single');
      }
    } catch {
      arrange('default');
    }
    const handle = {
      open: (kind: PanelKind, target?: string, reuse = false) => {
        setMenu(null);
        add({ kind, target }, undefined, reuse);
      },
      reset: () => arrange('default'),
      quad: () => arrange('grid'),
    };
    props.handle.current = handle;
    let timer: ReturnType<typeof setTimeout> | undefined,
      dirty = false;
    const persist = () => {
      clearTimeout(timer);
      if (!dirty) return;
      dirty = false;
      const data = layouts.get(storageKey);
      if (!data) return;
      if (!client.isLive) {
        localStorage.setItem(storageKey, JSON.stringify(data));
        return;
      }
      const previous = pending.get(storageKey) ?? Promise.resolve();
      const req = previous
        .catch(() => {})
        .then(() =>
          client.requestJson(
            '/api/layout/' +
              encodeURIComponent(props.area) +
              '/' +
              encodeURIComponent(props.hash || 'empty'),
            { method: 'PUT', body: JSON.stringify(data) }
          )
        );
      pending.set(storageKey, req);
      void req
        .catch((e) => message(String(e)))
        .finally(() => {
          if (pending.get(storageKey) === req) pending.delete(storageKey);
        });
    };
    saveLayout.current = () => {
      layouts.set(storageKey, dv.toJSON());
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(persist, 220);
    };
    // A status banner or wrapping toolbar can shrink the host without a window resize.
    const observer = new ResizeObserver(([entry]) => {
      const {clientWidth:w,clientHeight:h}=entry.target;
      if (w && h && (w!==dv.width || h!==dv.height)) dv.layout(w,h);
    });
    if(viewport.current) observer.observe(viewport.current);
    const layout = dv.onDidLayoutChange(saveLayout.current);
    const active = dv.onDidActivePanelChange((panel) => {
      if (!arranging.current && panel?.params) latest.current.focus?.(panel.params as PanelSpec);
    });
    cleanup.current = () => {
      observer.disconnect();
      layout.dispose();
      active.dispose();
      persist();
      if (props.handle.current === handle) props.handle.current = null;
      clearTimeout(toast.current);
    };
  }
  useEffect(
    () => () => {
      cleanup.current?.();
      cleanup.current = null;
    },
    []
  );
  return (
    <div className="docking">
      {!props.hideToolbar && (
        <div className="workspace-toolbar dock-tools">
          {props.leftActions && (
            <div className="dock-toolbar-group">{props.leftActions}</div>
          )}
          <div
            className="dock-toolbar-group"
            style={props.leftActions ? { marginLeft: 'auto' } : undefined}
          >
            {props.actions}
            <button type="button" className="command add-tool" aria-haspopup="dialog"
              onClick={() => setMenu('tools')}><Plus size={15}/>添加工具</button>
            <button type="button" className="command" aria-haspopup="dialog"
              onClick={() => setMenu('layout')}><LayoutGrid size={14}/>布局</button>
          </div>
        </div>
      )}
      {menu && <ToolPicker layout={menu === 'layout'} choices={props.choices}
        choose={kind => props.handle.current?.open(kind, latest.current.target?.(kind))}
        close={() => setMenu(null)} arrange={arrange} />}
      <Content.Provider
        value={(spec, changeTarget) =>
          props.renderPanel(spec, (target) => {
            changeTarget(target);
            saveLayout.current();
          })
        }
      >
        <div className="dock-viewport" ref={viewport}>
          <DockviewReact
            className="dockview-theme-abyss megumin-dock"
            components={components}
            onReady={ready}
          />
        </div>
      </Content.Provider>
      {notice && (
        <div className="dock-toast" role="status" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}
    </div>
  );
}
