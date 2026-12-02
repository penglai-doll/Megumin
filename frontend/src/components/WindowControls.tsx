import { useEffect, useState } from 'react';
import { Minus, Square, Copy, X } from 'lucide-react';

export function WindowControls({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!invoke) return;
    let mounted = true;
    const read = () => {
      void invoke<boolean>('plugin:window|is_maximized')
        .then((v) => {
          if (mounted) setMaximized(v);
        })
        .catch((e) => {
          if (mounted) onError(String(e));
        });
    };
    read();
    window.addEventListener('resize', read);
    return () => {
      mounted = false;
      window.removeEventListener('resize', read);
    };
  }, [invoke, onError]);
  if (!invoke) return null;
  const controls = [
    { title: '最小化', command: 'minimize', Icon: Minus },
    {
      title: maximized ? '还原窗口' : '最大化',
      command: 'toggle_maximize',
      Icon: maximized ? Copy : Square,
    },
    { title: '关闭窗口', command: 'close', Icon: X },
  ];
  return (
    <div className="window-controls">
      {controls.map(({ title, command, Icon }) => (
        <button
          key={command}
          type="button"
          title={title}
          aria-label={title}
          onClick={() =>
            void invoke('plugin:window|' + command).catch((e) =>
              onError(String(e))
            )
          }
        >
          <Icon size={15} strokeWidth={1.5} />
        </button>
      ))}
    </div>
  );
}
