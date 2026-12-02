import { protobufPreview } from './protobufPreview';
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

type BodyPreview = {
  text?: string | null;
  base64: string;
  bytes: number;
  truncated: boolean;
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

function renderBody(body: BodyPreview, hex: boolean) {
  if (hex || body.text == null) {
    if (!body.base64) return '';
    try {
      const bytes = Uint8Array.from(atob(body.base64), (c) => c.charCodeAt(0));
      return Array.from(
        { length: Math.ceil(bytes.length / 16) },
        (_, i) =>
          (i * 16).toString(16).padStart(4, '0') +
          '  ' +
          Array.from(bytes.slice(i * 16, i * 16 + 16), (b) =>
            b.toString(16).padStart(2, '0')
          ).join(' ')
      ).join('\n');
    } catch {
      return body.text || '';
    }
  }
  try {
    return JSON.stringify(JSON.parse(body.text), null, 2);
  } catch {
    return body.text;
  }
}

function statusBadge(status: number): string {
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 300 && status < 400) return 'info';
  if (status >= 400 && status < 500) return 'warn';
  if (status >= 500) return 'danger';
  return '';
}

export function FlowInspector({ flow }: { flow: FlowDetail }) {
  const [side, setSide] = useState<'response' | 'request'>('response');
  const [tab, setTab] = useState<'body' | 'headers' | 'hex' | 'proto'>('body');
  const [copied, setCopied] = useState(false);

  const body = side === 'response' ? flow.responseBody : flow.requestBody;
  const headers =
    (side === 'response' ? flow.responseHeaders : flow.requestHeaders) || [];

  const bodyText = body?.bytes
    ? tab === 'proto'
      ? protobufPreview(body.base64)
      : renderBody(body, tab === 'hex')
    : '';

  return (
    <section className="flow-inspector" aria-label="流量详情">
      <div className="flow-summary">
        <span className="ui-badge info">{flow.method}</span>
        <span title={flow.url} style={{ fontFamily: 'var(--font-mono)' }}>
          {flow.url}
        </span>
        <span className={`ui-badge ${statusBadge(flow.status)}`}>
          {flow.status || (flow.protocol === 'https-tls-error' ? 'TLS 失败' : '—')}
        </span>
      </div>
      {(flow.note || flow.error || flow.protocol === 'https-tls-error') && (
        <div className="ui-alert info" style={{ margin: '4px 8px' }}>
          <span>
            {flow.note ||
              flow.error ||
              '客户端拒绝了代理证书：请点击上方“安装 CA 到设备”，或检查目标应用是否启用了 SSL Pinning。'}
          </span>
        </div>
      )}
      <div className="flow-tabs">
        <div className="seg-tabs compact">
          {(['request', 'response'] as const).map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={v === side}
              onClick={() => setSide(v)}
            >
              {v === 'request' ? '请求' : '响应'}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="seg-tabs compact">
            {(['body', 'headers', 'hex', 'proto'] as const).map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={v === tab}
                onClick={() => setTab(v)}
              >
                {{ body: '正文', headers: `头部 (${headers.length})`, hex: 'Hex', proto: 'Proto' }[v]}
              </button>
            ))}
          </div>
          {tab !== 'headers' && bodyText && (
            <button
              type="button"
              className="ui-btn sm ghost"
              onClick={() => {
                void navigator.clipboard.writeText(bodyText);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              }}
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              {copied ? '已复制' : '复制'}
            </button>
          )}
        </div>
      </div>
      {tab === 'headers' ? (
        <dl className="flow-headers">
          {headers.length ? (
            headers.map((h, i) => (
              <div key={i}>
                <dt style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                  {h.name}
                </dt>
                <dd style={{ fontFamily: 'var(--font-mono)' }}>{h.value}</dd>
              </div>
            ))
          ) : (
            <dd style={{ padding: 10, color: 'var(--dim)' }}>无请求/响应头记录</dd>
          )}
        </dl>
      ) : (
        <pre className="flow-detail">{bodyText || '（空正文）'}</pre>
      )}
      <small>
        {(body?.bytes || 0).toLocaleString()} B
        {body?.truncated ? ' · 预览前 16 KiB' : ''}
        {flow.mime ? ' · ' + flow.mime : ''}
      </small>
    </section>
  );
}
