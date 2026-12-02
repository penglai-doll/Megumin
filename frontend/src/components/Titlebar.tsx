import { useRef, type PointerEvent, type ReactNode } from 'react';

const controls =
  'button,a,input,select,textarea,label,[role="tab"],[contenteditable=true],[data-tauri-drag-region=false]';

export function Titlebar({
  children,
  className,
  onError,
}: {
  children: ReactNode;
  className: string;
  onError: (message: string) => void;
}) {
  const origin = useRef<{ x: number; y: number; id: number } | null>(null);
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  const background = (el: EventTarget) =>
    el instanceof Element && !el.closest(controls);
  function release(e: PointerEvent<HTMLElement>) {
    origin.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  return (
    <header
      data-tauri-drag-region="deep"
      className={className}
      onMouseDown={(e) => {
        if (background(e.target)) e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (!invoke || !background(e.target) || e.button !== 0 || !e.isPrimary)
          return;
        origin.current = { x: e.screenX, y: e.screenY, id: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const p = origin.current;
        if (!p || p.id !== e.pointerId || !(e.buttons & 1)) return;
        if (Math.max(Math.abs(e.screenX - p.x), Math.abs(e.screenY - p.y)) < 4)
          return;
        release(e);
        void invoke?.('plugin:window|start_dragging').catch((err) =>
          onError(String(err))
        );
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onDoubleClick={(e) => {
        if (e.button === 0 && background(e.target)) {
          e.preventDefault();
          void invoke?.('plugin:window|toggle_maximize').catch((err) =>
            onError(String(err))
          );
        }
      }}
    >
      {children}
    </header>
  );
}
