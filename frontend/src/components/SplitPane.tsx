import { Children, Fragment, useRef, useState, type ReactNode } from 'react';
import { usePrefs } from '../settings';
export function SplitPane({
  id,
  initial,
  vertical = false,
  collapsed,
  children,
}: {
  id: string;
  initial: number[];
  vertical?: boolean;
  collapsed?: 'first'|'last';
  children: ReactNode;
}) {
  const { settings, save } = usePrefs();
  const panes = Children.toArray(children);
  const saved = settings.layout[id];
  const hidden = collapsed === 'first' ? 0 : collapsed === 'last' ? panes.length - 1 : -1;
  const sizes = saved?.length === panes.length ? saved : initial;
  const [drag, setDrag] = useState<number[] | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const current = useRef<number[] | null>(null);
  function adjust(i: number, delta: number) {
    const next = sizes.slice(),
      total = sizes[i] + sizes[i + 1],
      min = Math.min(0.12, total / 3);
    next[i] = Math.max(min, Math.min(total - min, sizes[i] + delta));
    next[i + 1] = total - next[i];
    setDrag(next);
    current.current = next;
  }
  function finish() {
    const v = current.current;
    current.current = null;
    setDrag(null);
    if (v)
      void save({ ...settings, layout: { ...settings.layout, [id]: v } }).catch(
        console.error
      );
  }
  return (
    <div
      ref={group}
      className={'split-group ' + (vertical ? 'vertical' : '')}
      data-split={id}
    >
      {panes.map((pane, i) => (
        <Fragment key={i}>
          {i > 0 && hidden !== i && hidden !== i-1 && (
            <div
              className="split-handle"
              role="separator"
              aria-label="调整分栏"
              aria-orientation={vertical ? 'horizontal' : 'vertical'}
              aria-valuenow={Math.round((drag || sizes)[i - 1] * 100)}
              tabIndex={0}
              onKeyDown={(e) => {
                const d = {
                  ArrowLeft: -0.025,
                  ArrowRight: 0.025,
                  ArrowUp: -0.025,
                  ArrowDown: 0.025,
                }[e.key as 'ArrowLeft'];
                if (d) {
                  e.preventDefault();
                  adjust(i - 1, d);
                  finish();
                }
              }}
              onPointerDown={(e) => {
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                const start = vertical ? e.clientY : e.clientX;
                const rect = group.current!.getBoundingClientRect();
                el.onpointermove = (event) => {
                  const span = vertical ? rect.height : rect.width;
                  if (span <= 0) return;
                  adjust(
                    i - 1,
                    ((vertical ? event.clientY : event.clientX) - start) / span
                  );
                };
                el.onlostpointercapture = () => {
                  el.onpointermove = null;
                  el.onlostpointercapture = null;
                  finish();
                };
              }}
            />
          )}
          <div
            className="split-child"
            style={{ flex: hidden === -1 ? (drag || sizes)[i] + ' 1 0%' : '1 1 0%',
              display: hidden === i ? 'none' : undefined }}
          >
            {pane}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
