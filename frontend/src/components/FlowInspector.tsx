import {OfflineExplanation} from './OfflineExplanation';
import { useDraft } from '../dock/workspaceMemory';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Search, X } from 'lucide-react';
import { protobufPreview } from './protobufPreview';

type BodyPreview = {
  text?: string | null;
  base64: string;
  bytes: number;
  truncated: boolean;
  textTruncated?: boolean;
};
type Header = { name: string; value: string };
export type FlowDetail = {
  id: string;
  method: string;
  status: number;
  url: string;
  mime?: string;
  protocol?: string;
  note?: string;
  error?: string;
  requestHeaders?: Header[];
  responseHeaders?: Header[];
  requestBody: BodyPreview;
  responseBody: BodyPreview;
};

type Format = 'auto' | 'text' | 'hex' | 'proto';
type Preview = { text: string; message?: string; warning?: boolean };

function renderBody(body: BodyPreview | undefined, format: Format): Preview {
  if (!body) return { text: '', message: '这条记录未保存正文', warning: true };
  if (!body.bytes) return { text: '', message: '没有正文（0 B）' };
  if (format === 'text' && body.text == null)
    return { text: '', message: '没有可读文本，请切换至 Hex 查看原始字节。' };
  if (format === 'hex' || format === 'proto' || body.text == null) {
    if (!body.base64)
      return { text: '', message: '原始字节不可用', warning: true };
    try {
      if (format === 'proto') return { text: protobufPreview(body.base64) };
      const bytes = Uint8Array.from(atob(body.base64), (c) => c.charCodeAt(0));
      const text = Array.from(
        { length: Math.ceil(bytes.length / 16) },
        (_, i) =>
          (i * 16).toString(16).padStart(4, '0') +
          '  ' +
          Array.from(bytes.subarray(i * 16, i * 16 + 16), (b) =>
            b.toString(16).padStart(2, '0')
          ).join(' ')
      ).join('\n');
      return { text, message: format === 'auto' ? '无可读文本，显示 Hex' : undefined };
    } catch {
      return { text: '', message: '原始字节无法解码', warning: true };
    }
  }
  if (!body.text) return { text: '', message: '解码后正文为空' };
  if (format === 'auto' && /^[\s]*[\[{]/.test(body.text)) {
    try {
      // Keep the original number literals and repeated keys when formatting JSON.
      JSON.parse(body.text);
      let depth = 0;
      const indent = () => '\n' + '  '.repeat(depth);
      const text = body.text.replace(/"(?:[^"\\]|\\.)*"|\s+|[\[\]{},:]/g, (s) => {
        if (s.startsWith('"')) return s;
        if (s === ':') return ': ';
        if (s === ',') return ',' + indent();
        if (s === ']' || s === '}') {
          depth--;
          return indent() + s;
        }
        if (s === '[' || s === '{') {
          if (++depth > 64) throw Error();
          return s + indent();
        }
        return '';
      });
      return { text };
    } catch {
      // Malformed, very deeply nested, and partial JSON remain readable as text.
    }
  }
  return { text: body.text };
}

function statusBadge(status: number): string {
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400 && status < 500) return 'warn';
  if (status >= 500) return 'danger';
  return '';
}

function CopyButton({ text }: { text: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(''), 1500);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button
      type="button" className="ui-btn sm ghost"
      disabled={!text} aria-label="复制当前内容" title="复制当前内容"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setStatus('已复制');
        } catch {
          setStatus('复制失败');
        }
      }}
    >
      {status === '已复制' ? <Check size={13} /> : <Copy size={13} />}
      {status && <span role="status">{status}</span>}
    </button>
  );
}

// Keep the inspector mounted while the next record loads. Only numeric reading
// offsets are cached, never the contents of previous requests.
export function FlowInspector({ flow }: { flow: FlowDetail | null }) {
  const [side, setSide] = useDraft<'response' | 'request'>('FlowInspector.side', 'response');
  const [tab, setTab] = useDraft<'body' | 'headers'>('FlowInspector.tab', 'body');
  const [format, setFormat] = useDraft<Format>('FlowInspector.format', 'auto');
  const [finding, setFinding] = useDraft('FlowInspector.finding', false);
  const [query, setQuery] = useDraft('FlowInspector.query', '');
  const [match, setMatch] = useDraft('FlowInspector.match', 0);
  const bodyRef = useRef<HTMLPreElement>(null);
  const headersRef = useRef<HTMLDListElement>(null);
  const markRef = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, number>());

  const body = side === 'response' ? flow?.responseBody : flow?.requestBody;
  const headers = (side === 'response' ? flow?.responseHeaders : flow?.requestHeaders) || [];
  const viewingBody = tab === 'body';
  const { text, message, warning } = useMemo<Preview>(
    () => viewingBody ? renderBody(body, format) : { text: '' },
    [body, format, viewingBody]
  );
  const offsets = useMemo(() => {
    const matches: number[] = [];
    if (finding && query) {
      for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length))
        matches.push(i);
    }
    return matches;
  }, [text, finding, query]);
  const current = Math.min(match, offsets.length - 1);
  const offset = offsets[current];
  const positionKey = JSON.stringify([flow?.id, side, viewingBody ? format : tab]);

  useLayoutEffect(() => {
    const pane = viewingBody ? bodyRef.current : headersRef.current;
    if (!pane) return;
    const mark = markRef.current;
    if (mark) {
      const delta = mark.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      pane.scrollTop += delta - pane.clientHeight / 3;
    } else {
      pane.scrollTop = positions.current.get(positionKey) ?? 0;
    }
  }, [positionKey, viewingBody, offset, query]);

  function remember(top: number) {
    const saved = positions.current;
    saved.delete(positionKey);
    if (saved.size >= 128) saved.delete(saved.keys().next().value!);
    saved.set(positionKey, top);
  }
  function nextMatch(direction: number) {
    if (offsets.length) setMatch((current + direction + offsets.length) % offsets.length);
  }

  if (!flow) return null;
  const truncated = body?.truncated ||
    ((format === 'auto' || format === 'text') && body?.textTruncated);
  const issue = flow.error || flow.note ||
    (flow.protocol === 'https-tls-error' ? 'TLS 连接失败，未获得完整的响应。' : '');
  const label = side === 'response' ? '响应' : '请求';
  const copyText = viewingBody ? text : headers.map(h => h.name + ': ' + h.value).join('\n');

  return (
    <section className="flow-inspector" aria-label="流量详情">
      <div className="flow-summary">
        <b>{flow.method}</b>
        <span className="flow-address" title={flow.url}>{flow.url}</span>
        <span className={'ui-badge ' + statusBadge(flow.status)}>
          {flow.status || (flow.protocol === 'https-tls-error' ? 'TLS 失败' : '—')}
        </span>
        <OfflineExplanation kind="request" key={flow.id} subject={flow.id}/>
      </div>
      {issue && <div className="flow-warning" role="status">{issue}</div>}
      <div className="flow-tabs">
        <div className="seg-tabs compact" role="group" aria-label="方向">
          {(['response', 'request'] as const).map((value) => (
            <button key={value} type="button" aria-pressed={side === value} onClick={() => setSide(value)}>
              {value === 'response' ? '响应' : '请求'}
            </button>
          ))}
        </div>
        <div className="seg-tabs compact" role="group" aria-label="内容">
          <button type="button" aria-pressed={viewingBody} onClick={() => setTab('body')}>正文</button>
          <button type="button" aria-pressed={!viewingBody} onClick={() => setTab('headers')}>头部 ({headers.length})</button>
        </div>
        {viewingBody && (
          <select
            className="ui-select" aria-label="正文显示方式" title="正文显示方式"
            value={format} onChange={(e) => setFormat(e.target.value as Format)}
          >
            <option value="auto">自动</option>
            <option value="text">原文</option>
            <option value="hex">Hex</option>
            <option value="proto">Proto</option>
          </select>
        )}
        <div className="flow-inline-actions">
          {viewingBody && (
            <button
              type="button" className="ui-btn sm ghost icon-only" aria-pressed={finding}
              aria-label="查找正文" title="查找正文，切换请求时保留查找词"
              onClick={() => setFinding(!finding)}
            ><Search size={13} /></button>
          )}
          <CopyButton key={positionKey} text={copyText} />
        </div>
      </div>
      {viewingBody && finding && (
        <div className="flow-find">
          <input
            autoFocus className="ui-input" aria-label="正文查找词" value={query}
            placeholder="查找字段或内容"
            onChange={(e) => { setQuery(e.target.value); setMatch(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') nextMatch(e.shiftKey ? -1 : 1);
              if (e.key === 'Escape') { e.stopPropagation(); setFinding(false); }
            }}
          />
          <span role="status">{current + 1} / {offsets.length}</span>
          <button type="button" className="ui-btn sm ghost icon-only" disabled={!offsets.length}
            aria-label="上一个匹配" onClick={() => nextMatch(-1)}><ChevronUp size={13} /></button>
          <button type="button" className="ui-btn sm ghost icon-only" disabled={!offsets.length}
            aria-label="下一个匹配" onClick={() => nextMatch(1)}><ChevronDown size={13} /></button>
          <button type="button" className="ui-btn sm ghost icon-only"
            aria-label="关闭查找" onClick={() => setFinding(false)}><X size={13} /></button>
        </div>
      )}
      {viewingBody && truncated && (
        <div className="flow-warning" role="status">预览已截断，仅显示部分正文</div>
      )}
      {!viewingBody ? (
        <dl className="flow-headers" ref={headersRef} aria-label={label + '头部'} tabIndex={0}
          onScroll={(e) => remember(e.currentTarget.scrollTop)}>
          {headers.length ? headers.map((h, i) => (
            <div key={i}><dt>{h.name}</dt><dd>{h.value}</dd></div>
          )) : <dd>没有记录{label}头</dd>}
        </dl>
      ) : text ? (
        <pre className="flow-detail" aria-label={label + '正文'} tabIndex={0} ref={bodyRef}
          onScroll={(e) => remember(e.currentTarget.scrollTop)}>
          {offset == null ? text : <>{text.slice(0, offset)}<mark ref={markRef}>{query}</mark>{text.slice(offset + query.length)}</>}
        </pre>
      ) : (
        <div className="flow-message" role={warning ? 'alert' : 'status'}>{label} · {message}</div>
      )}
      <small>
        {body && body.bytes.toLocaleString() + ' B'}
        {text && message && ' · ' + message}
        {side === 'response' && flow.mime && ' · ' + flow.mime}
      </small>
    </section>
  );
}
