import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export function VirtualList<T>({
  rows, height = 34, render, label, revealIndex,
}: {
  rows: T[];
  height?: number;
  render: (v: T, i: number) => ReactNode;
  label: string;
  revealIndex?: number;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => height,
    overscan: 8,
  });
  useLayoutEffect(() => {
    if (revealIndex != null && revealIndex >= 0 && scroll.current?.clientHeight)
      list.scrollToIndex(revealIndex, { align: 'auto' });
  }, [list, revealIndex]);
  return (
    <div ref={scroll} className="virtual-list" aria-label={label}>
      <div style={{ height: list.getTotalSize(), position: 'relative' }}>
        {list.getVirtualItems().map(x => (
          <div key={x.key} style={{
            position: 'absolute', top: 0, left: 0, width: '100%', height: x.size,
            transform: 'translateY(' + x.start + 'px)',
          }}>
            {render(rows[x.index], x.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
