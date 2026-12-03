import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Code2,
  Database,
  Download,
  FileCode2,
  Folder,
  FolderOpen,
  RefreshCw,
  Search,
  Table2,
  Zap,
} from 'lucide-react';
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
  const [tables, setTables] = useState<string[]>([]);
  const [table, choose] = useState('');
  const [sql, edit] = useState('');
  const [showSql, setShowSql] = useState(false);
  const [page, pageTo] = useState(0);
  const [rows, show] = useState<Record<string, unknown>[]>([]);
  const [search, filter] = useState('');
  const [err, fail] = useState('');
  const [busy, setBusy] = useState(false);

  const prefFiles = useMemo(
    () =>
      files
        .filter((f) => f.path.startsWith('shared_prefs/') && f.path.endsWith('.xml'))
        .map((f) => f.path.split('/').pop()!)
        .sort(),
    [files]
  );

  const dbFiles = useMemo(
    () =>
      files
        .filter(
          (f) =>
            f.path.startsWith('databases/') &&
            !f.path.endsWith('-wal') &&
            !f.path.endsWith('-shm') &&
            !f.path.endsWith('-journal')
        )
        .map((f) => f.path.split('/').pop()!)
        .sort(),
    [files]
  );

  const loadFiles = useCallback(
    async (recordBaseline: boolean) => {
      if (!session) return;
      setBusy(true);
      fail('');
      try {
        const v = await call<{ files: FileRow[] }>('sysmon.list_sandbox_files', {
          sessionId: session,
        });
        if (recordBaseline) {
          snapshot((prev) => {
            baseline(prev);
            return v.files || [];
          });
        } else {
          baseline(null);
          snapshot(v.files || []);
        }
        setHasSnapshot(true);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [call, session]
  );

  // Auto-load sandbox file list immediately when session attaches!
  useEffect(() => {
    setHasSnapshot(false);
    snapshot([]);
    baseline(null);
    setName('');
    setTables([]);
    choose('');
    show([]);
    if (session) void loadFiles(false);
  }, [session, loadFiles]);

  const loadPref = useCallback(
    async (fileName: string) => {
      if (!session || !fileName) return;
      setBusy(true);
      fail('');
      setName(fileName);
      try {
        const p = await call<{
          values: Record<string, unknown>;
          changesSinceLastRead: string[];
        }>('sysmon.read_shared_prefs', { sessionId: session, name: fileName });
        show(
          Object.entries(p.values || {}).map(([k, v]) => ({
            键: k,
            值: v,
            类型: typeof v,
            变更: p.changesSinceLastRead?.includes(k) ? '已变更' : '',
          }))
        );
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [call, session]
  );

  const loadDb = useCallback(
    async (dbName: string, targetTable = '', customSql = '', nextPage = 0) => {
      if (!session || !dbName) return;
      setBusy(true);
      fail('');
      setName(dbName);
      choose(targetTable);
      try {
        const result = await call<Record<string, unknown>[]>('sysmon.query_sqlite', {
          sessionId: session,
          name: dbName,
          ...(targetTable ? { table: targetTable } : {}),
          ...(customSql ? { sql: customSql } : {}),
          page: nextPage,
        });
        if (!targetTable && !customSql) {
          const foundTables = (result || [])
            .filter((r) => r.type === 'table' && typeof r.name === 'string')
            .map((r) => String(r.name));
          setTables(foundTables);
          if (foundTables.length > 0) {
            // Auto-open the first table so beginners immediately see real rows!
            const first = foundTables[0];
            choose(first);
            const tableRows = await call<Record<string, unknown>[]>('sysmon.query_sqlite', {
              sessionId: session,
              name: dbName,
              table: first,
              page: 0,
            });
            show(tableRows || []);
            pageTo(0);
            return;
          }
        }
        show(result || []);
        pageTo(nextPage);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [call, session]
  );

  // Auto-open first XML or DB when switching tabs
  useEffect(() => {
    if (!session) return;
    if (tab === '偏好设置' && !name && prefFiles.length > 0) {
      void loadPref(prefFiles[0]);
    } else if (tab === 'SQLite' && !name && dbFiles.length > 0) {
      void loadDb(dbFiles[0]);
    }
  }, [tab, session, name, prefFiles, dbFiles, loadPref, loadDb]);

  const prior = new Map(base?.map((f) => [f.path, f]));
  const next = new Set(files.map((f) => f.path));
  const data =
    tab === '文件'
      ? [
          ...files.map((f) => ({
            路径: f.path,
            大小: f.bytes < 1024 ? `${f.bytes} B` : `${(f.bytes / 1024).toFixed(1)} KB`,
            修改时间: new Date(f.mtime * 1000).toLocaleString(),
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
              大小: `${f.bytes} B`,
              修改时间: '',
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
          {(
            [
              ['文件', `文件 (${files.length})`],
              ['偏好设置', `配置 XML (${prefFiles.length})`],
              ['SQLite', `数据库 (${dbFiles.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={id === tab}
              onClick={() => {
                pick(id);
                show([]);
                setName('');
                setTables([]);
                choose('');
                pageTo(0);
                edit('');
                fail('');
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ui-btn sm primary"
          disabled={!session || busy}
          onClick={() => {
            if (tab === '文件') void loadFiles(hasSnapshot);
            else if (tab === '偏好设置' && name) void loadPref(name);
            else if (tab === 'SQLite' && name) void loadDb(name, table, sql, page);
          }}
        >
          <RefreshCw size={12} />
          {busy ? '读取中…' : tab === '文件' ? '刷新并对比变更' : '刷新'}
        </button>

        {tab === 'SQLite' && (
          <button
            type="button"
            className="ui-btn sm"
            aria-pressed={showSql}
            onClick={() => setShowSql((v) => !v)}
          >
            <Code2 size={12} /> 自定义 SQL
          </button>
        )}

        <label className="ui-search-wrap" style={{ width: 155, height: 26, marginLeft: 'auto' }}>
          <Search size={12} />
          <input
            placeholder="搜索内容…"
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
            <Download size={12} /> 导出
          </button>
        )}
      </div>

      {/* Zero-typing clickable file/table pills for SharedPreferences & SQLite */}
      {session && tab === '偏好设置' && (
        <div className="d-bar-sub" style={{ flexWrap: 'wrap', gap: 5 }}>
          {prefFiles.length > 0 ? (
            prefFiles.map((f) => (
              <button
                type="button"
                key={f}
                className={`ui-btn sm ${name === f ? 'primary' : ''}`}
                onClick={() => void loadPref(f)}
              >
                <FileCode2 size={11} /> {f}
              </button>
            ))
          ) : (
            <span style={{ fontSize: 11.5, color: 'var(--dim)' }}>
              暂未发现 shared_prefs/*.xml（可手动输入文件名）：
            </span>
          )}
        </div>
      )}

      {session && tab === 'SQLite' && (
        <>
          <div className="d-bar-sub" style={{ flexWrap: 'wrap', gap: 5 }}>
            {dbFiles.length > 0 ? (
              dbFiles.map((f) => (
                <button
                  type="button"
                  key={f}
                  className={`ui-btn sm ${name === f ? 'primary' : ''}`}
                  onClick={() => void loadDb(f, '', '', 0)}
                >
                  <Database size={11} /> {f}
                </button>
              ))
            ) : (
              <span style={{ fontSize: 11.5, color: 'var(--dim)' }}>
                暂未发现 databases/*.db 数据库文件
              </span>
            )}
          </div>
          {tables.length > 0 && (
            <div className="d-bar-sub" style={{ flexWrap: 'wrap', gap: 5 }}>
              <span style={{ fontSize: 11, color: 'var(--dim)' }}>数据表：</span>
              {tables.map((t) => (
                <button
                  type="button"
                  key={t}
                  className={`ui-btn sm ${table === t && !sql ? 'success' : 'ghost'}`}
                  onClick={() => {
                    edit('');
                    void loadDb(name, t, '', 0);
                  }}
                >
                  <Table2 size={11} /> {t}
                </button>
              ))}
            </div>
          )}
          {showSql && (
            <div className="d-bar-sub" style={{ gap: 6 }}>
              <input
                className="ui-input"
                placeholder="输入只读 SELECT 查询，例如 SELECT * FROM users"
                value={sql}
                onChange={(e) => edit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && name && sql.trim()) {
                    void loadDb(name, '', sql.trim(), 0);
                  }
                }}
                style={{ flex: 1, height: 26 }}
              />
              <button
                type="button"
                className="ui-btn sm primary"
                disabled={!name || !sql.trim() || busy}
                onClick={() => void loadDb(name, '', sql.trim(), 0)}
              >
                执行查询
              </button>
            </div>
          )}
        </>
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
          <strong>附加应用后自动列出沙箱存储</strong>
          <p>自动扫描应用目录文件、SharedPreferences 配置与 SQLite 数据表，点击即可浏览。</p>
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
              <span>根目录</span>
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
          <strong>{busy ? '正在扫描应用数据…' : '当前目录暂无记录'}</strong>
          <p>在左侧手机中操作应用产生本地数据后，点击“刷新”即可立刻看到变更。</p>
        </div>
      )}

      {tab === 'SQLite' && session && rows.length > 0 && (
        <div className="d-bar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}>
          <button
            type="button"
            className="ui-btn sm"
            disabled={!page || busy}
            onClick={() => void loadDb(name, table, sql, page - 1)}
          >
            上一页
          </button>
          <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>第 {page + 1} 页</span>
          <button
            type="button"
            className="ui-btn sm"
            disabled={rows.length < 100 || busy}
            onClick={() => void loadDb(name, table, sql, page + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
