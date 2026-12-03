import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Boxes, RefreshCw, Search, Zap } from 'lucide-react';
import { useObservation } from './controls';

type LoadedClass = {
  className: string;
  loaderType: string;
  methodCount: number;
  methods: { name: string; signature: string }[];
};

type Module = {
  path: string;
  range: string;
  permissions: string;
  bytes: number;
  group: string;
};

export function MemoryModulePanel({
  session,
  pkg,
  onQuickAttach,
  openElf,
}: {
  session?: string;
  pkg?: string;
  onQuickAttach?: () => void;
  openElf: (s: string) => void;
}) {
  const call = useObservation();
  const [tab, pick] = useState<'内存映射' | '加载类' | '实例计数'>('内存映射');
  const [q, filter] = useState('');
  const [group, select] = useState('');
  const [maps, show] = useState<Module[]>([]);
  const [classes, setClasses] = useState<string[]>([]);
  const [classSourceNote, setClassSourceNote] = useState('');
  const [selected, describe] = useState<LoadedClass | null>(null);
  const [err, fail] = useState('');
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    if (!session) return;
    setBusy(true);
    try {
      fail('');
      setClassSourceNote('');
      const a = { sessionId: session };
      if (tab === '内存映射') {
        show(await call('inspector.list_modules', a));
      } else if (tab === '加载类') {
        const r = await call<{
          classes: string[];
          source?: string;
          note?: string;
        }>('inspector.search_loaded_classes', { ...a, prefix: q });
        setClasses(r.classes || []);
        setClassSourceNote(
          r.note ||
            (r.source === 'dex_fallback'
              ? '当前进程为非调试发行版，已展示工作区 DEX 类索引。'
              : '')
        );
        describe(null);
      } else {
        if (!q.trim()) {
          setCount(null);
          return;
        }
        const r = await call<{ instanceCount: number }>(
          'inspector.inspect_instances',
          { ...a, className: q.trim() }
        );
        setCount(r.instanceCount);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [call, q, session, tab]);

  // Auto-load memory maps / loaded classes on attach or tab switch
  useEffect(() => {
    if (session && (tab === '内存映射' || tab === '加载类')) {
      void read();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, tab]);

  const filteredMaps = maps.filter(
    (m) =>
      (!group || m.group === group) &&
      m.path.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <section className="d-panel">
      <div className="d-bar">
        <div className="seg-tabs compact">
          {(['内存映射', '加载类', '实例计数'] as const).map((s) => (
            <button
              type="button"
              aria-pressed={s === tab}
              onClick={() => pick(s)}
              key={s}
            >
              {s}
            </button>
          ))}
        </div>

        <label
          className="ui-search-wrap"
          style={{ flex: 1, minWidth: 140, maxWidth: 260, height: 26 }}
        >
          <Search size={12} />
          <input
            placeholder={
              tab === '内存映射' ? '过滤 .so 或路径…' : '输入类名或包前缀…'
            }
            value={q}
            onChange={(e) => filter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void read();
            }}
          />
        </label>

        {tab === '内存映射' && (
          <div className="seg-tabs compact">
            {[
              ['', '全部'],
              ['App .so', 'App .so'],
              ['RWX', 'RWX'],
              ['ART / DEX', 'DEX'],
            ].map(([val, label]) => (
              <button
                type="button"
                key={val}
                aria-pressed={group === val}
                onClick={() => select(val)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className="ui-btn sm primary"
          style={{ marginLeft: 'auto' }}
          disabled={!session || busy}
          onClick={() => void read()}
        >
          <RefreshCw size={12} /> {busy ? '读取中…' : '刷新'}
        </button>
      </div>

      {err && (
        <div className="ui-alert" role="alert">
          <span>{err}</span>
        </div>
      )}

      {!session ? (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Boxes size={22} />
          </div>
          <strong>附加应用后自动查看内存与 .so 模块</strong>
          <p>自动列出加载的 App .so（点一下直达反编译）、RWX 可写可执行页与运行时类。</p>
          {onQuickAttach && (
            <button
              type="button"
              className="ui-btn primary"
              onClick={onQuickAttach}
            >
              <Zap size={13} /> 一键附加当前应用 {pkg ? `(${pkg})` : ''}
            </button>
          )}
        </div>
      ) : tab === '内存映射' ? (
        filteredMaps.length === 0 ? (
          <div className="ui-empty">
            <div className="ui-empty-icon">
              <Boxes size={20} />
            </div>
            <strong>{busy ? '正在读取内存映射…' : '没有匹配的映射记录'}</strong>
            <p>切换上方分类或清空搜索条件即可查看全部映射。</p>
          </div>
        ) : (
          <div className="record-grid">
            <table>
              <thead>
                <tr>
                  <th>地址范围</th>
                  <th>权限</th>
                  <th>大小</th>
                  <th>分类</th>
                  <th>映射文件路径</th>
                </tr>
              </thead>
              <tbody>
                {filteredMaps.map((m) => (
                  <tr key={m.range + m.path}>
                    <td
                      style={{
                        fontFamily: 'var(--font-mono)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {m.range}
                    </td>
                    <td>
                      <span
                        className={`ui-badge ${
                          m.group === 'RWX' || m.permissions.includes('rwx')
                            ? 'danger'
                            : m.permissions.includes('x')
                              ? 'gold'
                              : ''
                        }`}
                      >
                        {m.permissions}
                      </span>
                    </td>
                    <td
                      style={{
                        fontFamily: 'var(--font-mono)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {(m.bytes / 1024).toFixed(1)} KB
                    </td>
                    <td>
                      <span
                        className={`ui-badge ${m.group === 'App .so' ? 'purple' : ''}`}
                      >
                        {m.group}
                      </span>
                    </td>
                    <td>
                      {m.group === 'App .so' ? (
                        <button
                          type="button"
                          className="ui-btn sm primary"
                          onClick={() => openElf(m.path)}
                        >
                          {m.path} <ArrowUpRight size={12} />
                        </button>
                      ) : (
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11.5,
                          }}
                        >
                          {m.path || '（匿名映射）'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === '加载类' ? (
        <div className="d-panel-scroll">
          {classSourceNote && (
            <div className="ui-alert info" style={{ margin: 0 }}>
              <span>{classSourceNote}</span>
            </div>
          )}
          {selected && (
            <div className="ui-card">
              <div className="ui-card-head">
                <strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                  {selected.className}
                </strong>
                <span className="ui-badge info">{selected.loaderType}</span>
              </div>
              <div style={{ padding: '8px 12px' }}>
                <details open>
                  <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                    声明的方法 ({selected.methodCount})
                  </summary>
                  <div
                    style={{
                      marginTop: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11.5,
                    }}
                  >
                    {selected.methods.map((m) => (
                      <div key={m.name + m.signature}>
                        {m.name}
                        <span style={{ color: 'var(--dim)' }}>
                          {m.signature}
                        </span>
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {classes.map((c) => (
              <button
                type="button"
                className="ui-btn sm ghost"
                style={{
                  justifyContent: 'flex-start',
                  fontFamily: 'var(--font-mono)',
                }}
                key={c}
                onClick={async () => {
                  try {
                    describe(
                      await call<LoadedClass>('inspector.describe_class', {
                        sessionId: session,
                        className: c,
                      })
                    );
                    fail('');
                  } catch (e) {
                    fail(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="ui-empty">
          <strong style={{ fontSize: 24, fontFamily: 'var(--font-mono)' }}>
            {count !== null ? count.toLocaleString() : '—'}
          </strong>
          <p>
            {count !== null
              ? `当前堆内存中类 ${q} 的存活实例数`
              : '在上方输入完整类名后按回车或点击“刷新”统计堆实例数量'}
          </p>
        </div>
      )}
    </section>
  );
}
