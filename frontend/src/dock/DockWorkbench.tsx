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
import { AppWindow, LayoutGrid, Plus, RotateCcw } from 'lucide-react';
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
      {render(params, changeTarget)}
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
  const api = useRef<DockviewApi | null>(null),
    latest = useRef(props);
  latest.current = props;
  const [menu, setMenu] = useState(false),
    [notice, setNotice] = useState('');
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const cleanup = useRef<(() => void) | null>(null),
    toast = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveLayout = useRef<() => void>(() => {});
  const storageKey = 'dock/' + props.area + '/' + (props.hash || 'empty');

  // Close the "+ 添加窗口" dropdown whenever focus leaves, user clicks outside, or presses Escape
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenu(false);
      }
    };
    const onBlur = () => setMenu(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [menu]);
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
      existing.api.setActive();
      if (!multi && !reuse) message(title + '为单例窗口，已聚焦');
      return existing;
    }
    const name = panelTitle(spec);
    let targetPos = position;
    if (!targetPos && props.area === 'dynamic' && spec.kind !== 'screen') {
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
    return dv.addPanel({
      component: 'content',
      id: multi ? spec.kind + '-' + crypto.randomUUID() : spec.kind,
      title: name,
      params: spec,
      renderer: 'always',
      position: targetPos,
    });
  }
  function preset(grid: boolean) {
    const dv = api.current;
    if (!dv) return;
    dv.clear();
    const specs = grid ? latest.current.quad : latest.current.initial;
    const first = add(specs[0]);
    if (!first) return;
    const right =
      specs[1] && add(specs[1], { referencePanel: first, direction: 'right' });
    if (grid && specs[2])
      add(specs[2], { referencePanel: first, direction: 'below' });
    if (grid && specs[3] && right)
      add(specs[3], { referencePanel: right, direction: 'below' });
    if (!grid && props.area === 'dynamic' && right) {
      first.api.setSize({ width: Math.round(dv.width * 0.32) });
      right.api.setActive();
      return;
    }
    first.api.setActive();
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
      if (saved) dv.fromJSON(saved);
      if (!dv.panels.length) preset(false);
    } catch {
      preset(false);
    }
    const handle = {
      open: (kind: PanelKind, target?: string, reuse = false) => {
        setMenu(false);
        add({ kind, target }, undefined, reuse);
      },
      reset: () => preset(false),
      quad: () => preset(true),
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
    const layout = dv.onDidLayoutChange(saveLayout.current);
    const active = dv.onDidActivePanelChange((panel) => {
      if (panel?.params) latest.current.focus?.(panel.params as PanelSpec);
    });
    cleanup.current = () => {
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
            <div className="dock-menu-anchor" ref={menuWrapRef}>
              <button
                type="button"
                className="command"
                aria-haspopup="menu"
                aria-expanded={menu}
                onClick={() => setMenu((v) => !v)}
              >
                <Plus size={14} />
                添加窗口
              </button>
              {menu && (
                <div
                  role="menu"
                  className={`dock-menu ${props.leftActions ? 'align-right' : ''}`}
                >
                  {props.choices.map((k) => (
                    <button
                      type="button"
                      role="menuitem"
                      key={k}
                      onClick={() =>
                        props.handle.current?.open(k, latest.current.target?.(k))
                      }
                    >
                      {panels[k][0]}
                      <small>{panels[k][1] ? '可多开' : '单例'}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {props.actions}
            <button
              type="button"
              className="command"
              title="将当前窗口悬浮"
              aria-label="悬浮窗口"
              onClick={() => {
                const a = api.current;
                if (a?.activePanel) a.addFloatingGroup(a.activePanel);
              }}
            >
              <AppWindow size={14} />
            </button>
            <button
              type="button"
              className="command"
              title="四宫格"
              aria-label="四宫格"
              onClick={() => preset(true)}
            >
              <LayoutGrid size={14} />
            </button>
            <button
              type="button"
              className="command"
              title="恢复默认布局"
              aria-label="恢复默认布局"
              onClick={() => preset(false)}
            >
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
      )}
      <Content.Provider
        value={(spec, changeTarget) =>
          props.renderPanel(spec, (target) => {
            changeTarget(target);
            saveLayout.current();
          })
        }
      >
        <DockviewReact
          className="dockview-theme-abyss megumin-dock"
          components={components}
          onReady={ready}
        />
      </Content.Provider>
      {notice && (
        <div className="dock-toast" role="status" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}
    </div>
  );
}
