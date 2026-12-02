import { useMemo, type ReactNode } from 'react';
import { Globe, Layers } from 'lucide-react';

type FlowPath = { host: string; path: string };
export type FlowSelection = { host: string; path?: string };

export function TrafficStudioPanel({
  flows,
  selected,
  select,
  showSidebar = true,
  children,
}: {
  flows: FlowPath[];
  selected: FlowSelection;
  select: (value: FlowSelection) => void;
  showSidebar?: boolean;
  children: ReactNode;
}) {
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
    <section className="traffic-studio">
      {showSidebar && (
        <aside className="traffic-host-tree" aria-label="请求域名树">
          <div className="traffic-host-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Globe size={13} style={{ color: 'var(--accent)' }} />
              域名结构
            </span>
            <span className="ui-badge">{groups.length}</span>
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
      )}
      <main className="traffic-main">{children}</main>
    </section>
  );
}
