import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Download,
  Eraser,
  FileText,
  Pause,
  Play,
  Search,
  Star,
  WrapText,
  Zap,
} from 'lucide-react';
import { download, useObservation } from './controls';
import { usePrefs } from '../settings';

type Row = {
  time: string;
  pid: string;
  tid: string;
  level: string;
  tag: string;
  message: string;
};

const levels = 'VDIWEF';
const aliases: Record<string, string> = {
  verbose: 'V',
  debug: 'D',
  info: 'I',
  warn: 'W',
  error: 'E',
  fatal: 'F',
};

export function LogcatStudioPanel({
  session,
  pkg,
  onQuickAttach,
  jump,
}: {
  session?: string;
  pkg?: string;
  onQuickAttach?: () => void;
  jump: (c: string, l?: number) => void;
}) {
  const call = useObservation();
  const { client } = usePrefs();
  const [rows, setRows] = useState<Row[]>([]);
  const [q, query] = useState('');
  const [minLevel, setMinLevel] = useState<'V' | 'I' | 'W' | 'E'>('V');
  const [live, watch] = useState(true);
  const [wrap, wrapping] = useState(true);
  const [follow, scroll] = useState(true);
  const [marks, mark] = useState<Set<string>>(new Set());
  const [error, fail] = useState('');
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRows([]);
    mark(new Set());
  }, [session]);

  useEffect(() => {
    if (!session || !live) return;
    let active = true;
    let t: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        if (!document.hidden) {
          const v = await call<Row[]>('sysmon.stream_logcat', {
            sessionId: session,
          });
          if (active) {
            setRows(v || []);
            fail('');
          }
        }
      } catch (e) {
        if (active) fail(e instanceof Error ? e.message : String(e));
      } finally {
        if (active) t = setTimeout(tick, 2200);
      }
    }
    void tick();
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [session, live, call]);

  const toks = q.trim().split(/\s+/).filter(Boolean);
  const minIdx = levels.indexOf(minLevel);
  const selected = rows.filter((r) => {
    if (levels.indexOf(r.level) < minIdx) return false;
    return toks.every((t) => {
      const minus = t.startsWith('-');
      const s = minus ? t.slice(1) : t;
      let keep = true;
      if (s.startsWith('tag:'))
        keep = r.tag.toLowerCase().includes(s.slice(4).toLowerCase());
      else if (s.startsWith('level:'))
        keep =
          levels.indexOf(r.level) >=
          levels.indexOf(aliases[s.slice(6)] || s.slice(6).toUpperCase());
      else if (s === 'package:mine') keep = true;
      else if (s.startsWith('pid:')) keep = r.pid === s.slice(4);
      else if (s.startsWith('re:')) {
        try {
          keep = new RegExp(s.slice(3), 'i').test(r.message);
        } catch {
          keep = false;
        }
      } else {
        keep = (r.message + ' ' + r.tag)
          .toLowerCase()
          .includes(s.toLowerCase());
      }
      return minus ? !keep : keep;
    });
  });

  const shown = selected.map((r) =>
    [r.time, r.pid, r.tid, r.level, r.tag, r.message].join(' ')
  );

  useEffect(() => {
    if (follow && end.current) end.current.scrollTop = end.current.scrollHeight;
  }, [rows, follow]);

  async function open(cls: string, method: string) {
    try {
      const d = await client.getClassDetail(cls);
      if (!d) throw Error('当前样本未定义该类');
      const matches = d.methods.filter((m) => m.name === method);
      jump(cls, matches.length === 1 ? matches[0].lineStart : undefined);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="d-panel">
      <div className="d-bar">
        <label className="ui-search-wrap" style={{ flex: 1, minWidth: 150, height: 26 }}>
          <Search size={12} />
          <input
            aria-label="搜索日志"
            value={q}
            onChange={(e) => query(e.target.value)}
            placeholder="搜索关键词 / tag: / re:正则…"
          />
        </label>

        <div className="seg-tabs compact" title="最低日志级别">
          {(
            [
              ['V', '全部'],
              ['I', 'Info+'],
              ['W', 'Warn+'],
              ['E', 'Error'],
            ] as const
          ).map(([lvl, label]) => (
            <button
              type="button"
              key={lvl}
              aria-pressed={minLevel === lvl}
              onClick={() => setMinLevel(lvl)}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`ui-btn sm ${live ? 'primary' : ''}`}
          onClick={() => watch(!live)}
        >
          {live ? <Pause size={12} /> : <Play size={12} />}
          {live ? '暂停' : '继续'}
        </button>
        <button
          type="button"
          className="ui-btn sm icon-only"
          title="清空当前显示"
          disabled={!rows.length}
          onClick={() => setRows([])}
        >
          <Eraser size={12} />
        </button>
        <button
          type="button"
          className="ui-btn sm icon-only"
          aria-pressed={wrap}
          onClick={() => wrapping(!wrap)}
          title="自动换行"
        >
          <WrapText size={12} />
        </button>
        <button
          type="button"
          className="ui-btn sm icon-only"
          aria-pressed={follow}
          onClick={() => scroll(!follow)}
          title="自动滚动到底部"
        >
          <ArrowDownToLine size={12} />
        </button>
        <button
          type="button"
          className="ui-btn sm"
          disabled={!shown.length}
          onClick={() => download('logcat.log', shown.join('\n'))}
        >
          <Download size={12} /> 导出
        </button>
      </div>

      {error && (
        <div className="ui-alert" role="alert">
          <span>{error}</span>
        </div>
      )}

      {!session ? (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <FileText size={22} />
          </div>
          <strong>附加应用后自动开始记录日志</strong>
          <p>支持关键词搜索、级别过滤，点击异常堆栈可直接跳到反编译源码行。</p>
          {onQuickAttach && (
            <button type="button" className="ui-btn primary" onClick={onQuickAttach}>
              <Zap size={13} /> 一键附加当前应用 {pkg ? `(${pkg})` : ''}
            </button>
          )}
        </div>
      ) : (
        <div className={'log-lines ' + (wrap ? 'wrap' : '')} ref={end}>
          {selected.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--dim)', fontFamily: 'var(--font-sans)' }}>
              正在等待应用日志输出…
            </div>
          ) : (
            selected.map((r, i) => {
              const key = shown[i];
              const m = r.message.match(/\bat ([\w.$]+)\.([\w$<>]+)\([^)]*:\d+\)/);
              const starred = marks.has(key);
              return (
                <div className="log-line-row" key={i} data-level={r.level}>
                  <button
                    type="button"
                    className="raw-btn"
                    style={{
                      background: 'transparent',
                      border: 0,
                      padding: 0,
                      color: starred ? 'var(--accent)' : 'var(--dim)',
                      cursor: 'pointer',
                    }}
                    aria-label="收藏日志行"
                    onClick={() =>
                      mark((old) => {
                        const n = new Set(old);
                        if (n.has(key)) n.delete(key);
                        else n.add(key);
                        return n;
                      })
                    }
                  >
                    <Star size={11} fill={starred ? 'currentColor' : 'none'} />
                  </button>
                  <span style={{ color: 'var(--dim)', whiteSpace: 'nowrap' }}>
                    {r.time}
                  </span>
                  <span
                    className={`ui-badge ${
                      r.level === 'E' || r.level === 'F'
                        ? 'danger'
                        : r.level === 'W'
                          ? 'warn'
                          : r.level === 'I'
                            ? 'ok'
                            : 'info'
                    }`}
                  >
                    {r.level}
                  </span>
                  <b style={{ whiteSpace: 'nowrap' }}>{r.tag}</b>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {m ? (
                      <button
                        type="button"
                        className="source-link raw-btn"
                        style={{
                          background: 'transparent',
                          border: 0,
                          padding: 0,
                          textAlign: 'left',
                        }}
                        title="点击定位反编译方法声明"
                        onClick={() => void open(m[1], m[2])}
                      >
                        {r.message}
                      </button>
                    ) : (
                      r.message
                    )}
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
