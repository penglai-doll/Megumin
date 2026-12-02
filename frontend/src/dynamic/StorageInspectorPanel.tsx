import { useMemo, useState } from 'react';
import { Database, Download, Folder, FolderOpen, RefreshCw, Search, Zap } from 'lucide-react';
import { download, Records, useObservation } from './controls';

type Branch = { children: Map<string, Branch>; count: number };

function folders(paths: string[]) {
  const root: Branch = { children: new Map(), count: 0 };
  for (const path of paths) {
    let node = root;
    node.count++;
    for (const part of path.split('/').slice(0, -1)) {
      let child = node.children.get(part);
      if (!child) {
        child = { children: new Map(), count: 0 };
        node.children.set(part, child);
      }
      child.count++;
      node = child;
    }
  }
  return root;
}

function DirectoryBranch({
  node,
  prefix,
  folder,
  select,
}: {
  node: Branch;
  prefix: string;
  folder: string;
  select: (path: string) => void;
}) {
  return (
    <>
      {Array.from(node.children.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, child]) => {
          const path = prefix + name + '/';
          const item = (
            <button
              type="button"
              className="raw-btn"
              aria-pressed={folder === path}
              onClick={() => select(path)}
            >
              {folder === path ? (
                <FolderOpen size={13} style={{ color: 'var(--accent)' }} />
              ) : (
                <Folder size={13} style={{ color: 'var(--dim)' }} />
              )}
              <span>{name}</span>
              <small>{child.count}</small>
            </button>
          );
          return child.children.size ? (
            <details key={path}>
              <summary>{item}</summary>
              <DirectoryBranch
                node={child}
                prefix={path}
                folder={folder}
                select={select}
              />
            </details>
          ) : (
            <div key={path}>{item}</div>
          );
        })}
    </>
  );
}

type FileRow = {
  path: string;
  bytes: number;
  mtime: number;
  permissions: string;
};

export function StorageInspectorPanel({
  session,
  pkg,
  onQuickAttach,
}: {
  session?: string;
  pkg?: string;
  onQuickAttach?: () => void;
}) {
  const call = useObservation();
  const [tab, pick] = useState<'文件' | '偏好设置' | 'SQLite'>('文件');
  const [files, snapshot] = useState<FileRow[]>([]);
  const [folder, selectFolder] = useState('');
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [base, baseline] = useState<FileRow[] | null>(null);
  const [name, setName] = useState('');
  const [table, choose] = useState('');
  const [sql, edit] = useState('');
  const [page, pageTo] = useState(0);
  const [rows, show] = useState<Record<string, unknown>[]>([]);
  const [search, filter] = useState('');
  const [err, fail] = useState('');
  const [busy, setBusy] = useState(false);

  async function read(nextPage = 0) {
    if (!session) return;
    setBusy(true);
    fail('');
    try {
      const a = { sessionId: session };
      if (tab === '文件') {
        const v = await call<{ files: FileRow[] }>(
          'sysmon.list_sandbox_files',
          a
        );
        baseline(hasSnapshot ? files : null);
        snapshot(v.files || []);
        setHasSnapshot(true);
      } else if (tab === '偏好设置') {
        const p = await call<{
          values: Record<string, unknown>;
          changesSinceLastRead: string[];
        }>('sysmon.read_shared_prefs', { ...a, name });
        show(
          Object.entries(p.values || {}).map(([k, v]) => ({
            键: k,
            值: v,
            类型: typeof v,
            变更: p.changesSinceLastRead?.includes(k) ? '已变更' : '',
          }))
        );
      } else {
        show(
          await call<Record<string, unknown>[]>('sysmon.query_sqlite', {
            ...a,
            name,
            ...(table ? { table } : {}),
            ...(sql ? { sql } : {}),
            page: nextPage,
          })
        );
        pageTo(nextPage);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const prior = new Map(base?.map((f) => [f.path, f]));
  const next = new Set(files.map((f) => f.path));
  const data =
    tab === '文件'
      ? [
          ...files.map((f) => ({
            路径: f.path,
            字节: f.bytes,
            修改时间: new Date(f.mtime * 1000).toLocaleString(),
            权限: f.permissions,
            变更: base
              ? prior.has(f.path)
                ? prior.get(f.path)?.mtime !== f.mtime ||
                  prior.get(f.path)?.bytes !== f.bytes
                  ? '修改'
                  : ''
                : '新增'
              : '',
          })),
          ...(base || [])
            .filter((f) => !next.has(f.path))
            .map((f) => ({
              路径: f.path,
              字节: f.bytes,
              修改时间: '',
              权限: f.permissions,
              变更: '删除',
            })),
        ]
      : rows;

  const tree = useMemo(
    () => folders([...new Set([...files, ...(base || [])].map((f) => f.path))]),
    [files, base]
  );

  const shown = data.filter(
    (row) =>
      JSON.stringify(row).toLowerCase().includes(search.toLowerCase()) &&
      (tab !== '文件' || String(row.路径 ?? '').startsWith(folder))
  );

  return (
    <section className="d-panel">
      <div className="d-bar">
        <div className="seg-tabs compact">
          {(['文件', '偏好设置', 'SQLite'] as const).map((t) => (
            <button
              type="button"
              key={t}
              aria-pressed={t === tab}
              onClick={() => {
                pick(t);
                show([]);
                choose('');
                setName('');
                pageTo(0);
                edit('');
                fail('');
              }}
            >
              {t}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ui-btn sm primary"
          disabled={!session || busy}
          onClick={() => void read()}
        >
          <RefreshCw size={12} />
          {busy
            ? '读取中…'
            : tab === '文件'
              ? hasSnapshot
                ? '对比快照'
                : '读取沙箱快照'
              : '读取'}
        </button>

        <label className="ui-search-wrap" style={{ width: 170, height: 26, marginLeft: 'auto' }}>
          <Search size={12} />
          <input
            placeholder="筛选记录…"
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
        </label>

        {!!data.length && (
          <button
            type="button"
            className="ui-btn sm"
            onClick={() =>
              download(
                'storage.json',
                JSON.stringify(data, null, 2),
                'application/json'
              )
            }
          >
            <Download size={12} /> 导出 JSON
          </button>
        )}
      </div>

      {tab !== '文件' && (
        <div className="d-bar-sub">
          <input
            className="ui-input"
            list={'db-' + tab}
            aria-label="存储文件名"
            placeholder={tab === 'SQLite' ? '数据库文件名 (如 app.db)' : 'SharedPreferences XML 文件名'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: 200, height: 26 }}
          />
          <datalist id={'db-' + tab}>
            {files
              .filter((f) =>
                f.path.startsWith(
                  tab === 'SQLite' ? 'databases/' : 'shared_prefs/'
                )
              )
              .map((f) => (
                <option key={f.path}>{f.path.split('/').pop()}</option>
              ))}
          </datalist>
          {tab === 'SQLite' && (
            <>
              <input
                className="ui-input"
                placeholder="表名（留空查看表结构）"
                value={table}
                onChange={(e) => choose(e.target.value)}
                style={{ width: 170, height: 26 }}
              />
              <input
                className="ui-input"
                placeholder="只读 SELECT 查询语句…"
                value={sql}
                onChange={(e) => edit(e.target.value)}
                style={{ flex: 1, minWidth: 160, height: 26 }}
              />
            </>
          )}
        </div>
      )}

      {err && (
        <div className="ui-alert" role="alert">
          <span>{err}</span>
        </div>
      )}

      {!session ? (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Database size={22} />
          </div>
          <strong>附加进程后查看沙箱存储</strong>
          <p>支持快照对比应用私有目录文件变更、读取 SharedPreferences 键值以及只读查询 SQLite 数据库。</p>
          {onQuickAttach && (
            <button type="button" className="ui-btn primary" onClick={onQuickAttach}>
              <Zap size={13} /> 一键附加当前应用 {pkg ? `(${pkg})` : ''}
            </button>
          )}
        </div>
      ) : tab === '文件' && hasSnapshot ? (
        <div className="storage-browser">
          <nav className="directory-tree" aria-label="沙箱目录">
            <button
              type="button"
              className="raw-btn"
              aria-pressed={!folder}
              onClick={() => selectFolder('')}
            >
              <FolderOpen size={13} style={{ color: 'var(--accent)' }} />
              <span>应用根目录</span>
              <small>{tree.count}</small>
            </button>
            <DirectoryBranch
              node={tree}
              prefix=""
              folder={folder}
              select={selectFolder}
            />
          </nav>
          <Records rows={shown} />
        </div>
      ) : shown.length > 0 ? (
        <Records rows={shown} />
      ) : (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Database size={20} />
          </div>
          <strong>点击上方“{tab === '文件' ? '读取沙箱快照' : '读取'}”开始检查</strong>
          <p>已连接会话 {session}，随时读取目标应用的最新持久化存储内容。</p>
        </div>
      )}

      {tab === 'SQLite' && session && (
        <div className="d-bar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}>
          <button
            type="button"
            className="ui-btn sm"
            disabled={!page || busy}
            onClick={() => void read(page - 1)}
          >
            上一页
          </button>
          <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>第 {page + 1} 页</span>
          <button
            type="button"
            className="ui-btn sm"
            disabled={rows.length < 100 || busy}
            onClick={() => void read(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
