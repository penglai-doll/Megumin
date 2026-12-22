import { useContextMenu } from '../components/ContextMenu';
import { exportArtifact } from '../api/exportArtifact';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileBox,
  Globe,
  KeyRound,
  Layers,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { WorkspaceSnapshot, ManifestPermission } from '../types/protocol';
import { usePrefs } from '../settings';

type Indicator = {
  kind: string;
  scope: string;
  value: string;
  count: number;
  sources: string[];
  location: { file: string; className: string; line: number };
};

type Profile = {
  workspaceId: string;
  md5: string;
  sha1: string;
  sha256: string;
  certificates: Record<string, string>[];
  indicators: Indicator[];
  skippedFiles: string[];
  indicatorLimitReached: boolean;
  v4: string;
  dexInventory?:{path:string;bytes:number;indexed:number}[];
  protection?: { assessment:'none'|'unknown'|'hint'; signals:string[] };
};

const PERM_GROUPS: {
  key: string;
  label: string;
  badgeClass: string;
}[] = [
  { key: 'dangerous', label: '危险权限', badgeClass: 'danger' },
  { key: 'signature', label: '签名权限', badgeClass: 'purple' },
  { key: 'custom', label: '自定义权限', badgeClass: 'warn' },
  { key: 'normal', label: '普通权限', badgeClass: 'ok' },
  { key: 'unknown', label: '待核实权限', badgeClass: '' },
];

const XML_SCHEMA_RE =
  /^https?:\/\/(schemas\.android\.com|www\.w3\.org|apache\.org\/xml|xml\.org|xmlpull\.org|ns\.adobe\.com|purl\.org|schemas\.xmlsoap\.org)/i;
const GARBAGE_URL_RE =
  /^https?:\/\/(\.|[^./\s]+\/?$|[^/\s]*\$\{|[^/\s]*%7[Bb]|localhost\/\$)/i;

type IocTab = 'effective' | 'ip' | 'url' | 'domain' | 'secret' | 'xml';

function classifyIndicator(ind: Indicator): {
  bucket: Exclude<IocTab, 'effective'>;
  label: string;
  badgeClass: string;
  noisy: boolean;
} {
  const k = ind.kind.toLowerCase();
  const v = ind.value || '';
  if (
    k.includes('xml') ||
    k.includes('schema') ||
    k.includes('namespace') ||
    XML_SCHEMA_RE.test(v)
  ) {
    return { bucket: 'xml', label: 'XML 命名空间', badgeClass: '', noisy: true };
  }
  if (k === 'ip' || k.includes('ipv4') || k.includes('ipv6')) {
    return { bucket: 'ip', label: 'IP', badgeClass: 'info', noisy: false };
  }
  if (
    k.includes('secret') ||
    k.includes('key') ||
    k.includes('token') ||
    k.includes('cred') ||
    k.includes('凭据') ||
    k.includes('密钥')
  ) {
    return { bucket: 'secret', label: '敏感凭据', badgeClass: 'danger', noisy: false };
  }
  if (k === 'domain' || k.includes('域名') || k === 'host') {
    const noisy = !v.includes('.') || v.startsWith('.') || v.includes('${');
    return { bucket: 'domain', label: '域名', badgeClass: 'purple', noisy };
  }
  const noisy = GARBAGE_URL_RE.test(v);
  return {
    bucket: 'url',
    label: ind.kind === 'URL' ? 'URL' : ind.kind,
    badgeClass: 'gold',
    noisy,
  };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function DossierView({
  workspace: w,
  jump,
}: {
  workspace: WorkspaceSnapshot;
  jump: (c: string, line?: number) => void;
}) {
  const { client } = usePrefs();
  const ctx=useContextMenu();
  const raw=/\.dex$/i.test(w.fileName);
  const [dexFilter,filterDex]=useState('');
  const [profile, setProfile] = useState<Profile | null>(null);
  const entries=profile?.dexInventory??w.files.filter(f=>f.kind==='dex').map(f=>({path:f.path,bytes:f.sizeBytes,indexed:w.classes.filter(c=>c.dexFile===f.path).length}));
  const verdict=profile?.protection?.assessment??(w.summary.packerHint?'hint':entries.length&&entries.every(v=>v.indexed)?'none':'unknown');
  const assessment={hint:'有加壳迹象',unknown:'无法判断',none:'未见明确加壳迹象'}[verdict];
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [iocTab, setIocTab] = useState<IocTab>('effective');
  const [showRawNoise, setShowRawNoise] = useState(false);
  const [compFilter, setCompFilter] = useState<'all' | 'exported' | 'activity' | 'service' | 'receiver' | 'provider'>('all');
  const [limit, setLimit] = useState(120);
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    let active = true;
    setProfile(null);
    setError('');
    if (client.isLive && w.id) {
      void client
        .invokeTool('dossier.get_full_profile', {})
        .then((r) => {
          if (!r.ok) throw Error(r.summary);
          const p = r.data as Profile;
          if (active && p.workspaceId === w.id) setProfile(p);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    }
    return () => {
      active = false;
    };
  }, [client, w.id]);

  const copyText = (key: string, val?: string) => {
    if (!val) return;
    void navigator.clipboard.writeText(val);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((old) => (old === key ? '' : old)), 1400);
  };

  const classifiedIocs = useMemo(() => {
    return (profile?.indicators || []).map((ind) => ({
      ...ind,
      meta: classifyIndicator(ind),
    }));
  }, [profile]);

  const counts = useMemo(() => {
    let effective = 0,
      ip = 0,
      url = 0,
      domain = 0,
      secret = 0,
      xml = 0,
      hiddenNoise = 0;
    for (const r of classifiedIocs) {
      if (r.meta.bucket === 'xml') {
        xml++;
        continue;
      }
      if (r.meta.noisy && !showRawNoise) {
        hiddenNoise++;
        continue;
      }
      effective++;
      if (r.meta.bucket === 'ip') ip++;
      else if (r.meta.bucket === 'url') url++;
      else if (r.meta.bucket === 'domain') domain++;
      else if (r.meta.bucket === 'secret') secret++;
    }
    return { effective, ip, url, domain, secret, xml, hiddenNoise };
  }, [classifiedIocs, showRawNoise]);

  const filteredIocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return classifiedIocs.filter((r) => {
      if (iocTab === 'xml') {
        if (r.meta.bucket !== 'xml') return false;
      } else {
        if (r.meta.bucket === 'xml') return false;
        if (r.meta.noisy && !showRawNoise) return false;
        if (iocTab !== 'effective' && r.meta.bucket !== iocTab) return false;
      }
      if (!q) return true;
      return [r.kind, r.value, r.scope, ...r.sources]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [classifiedIocs, iocTab, showRawNoise, query]);

  if (!w.id) {
    return (
      <div className="dossier">
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <FileBox size={22} />
          </div>
          <strong>尚未载入 APK 样本</strong>
          <p>点击顶部标签栏的“+”导入安装包后，即可查看完整样本身份、证书指纹、权限矩阵与静态外联线索。</p>
        </div>
      </div>
    );
  }

  const s = w.summary;
  const byGroup = w.manifest.permissions.reduce<Record<string, ManifestPermission[]>>(
    (acc, p) => {
      const group =
        p.protectionLevel === 'unknown' && !p.name.startsWith('android.permission.')
          ? 'custom'
          : p.protectionLevel;
      (acc[group] ??= []).push(p);
      return acc;
    },
    {}
  );

  const exportedCount = w.manifest.components.filter((c) => c.exported).length;
  const filteredComponents = w.manifest.components.filter((c) => {
    if (compFilter === 'all') return true;
    if (compFilter === 'exported') return c.exported;
    return c.kind === compFilter;
  });

  function resolveComponentClass(name: string): string {
    if (name.startsWith('.')) return s.packageName + name;
    if (name.includes('.')) return name;
    return s.packageName + '.' + name;
  }

  function download(format: 'CSV' | 'JSON') {
    const escape = (str: string) => '"' + str.replaceAll('"', '""') + '"';
    const exportRows = filteredIocs.map(({ meta: _meta, ...rest }) => rest);
    const contents =
      format === 'JSON'
        ? JSON.stringify(exportRows, null, 2)
        : '\uFEFF' +
          [
            ['类型', '线索', '范围', '匹配次数', '来源'],
            ...exportRows.map((r) => [
              r.kind,
              r.value,
              r.scope,
              String(r.count),
              r.sources.join(' | '),
            ]),
          ]
            .map((line) => line.map(escape).join(','))
            .join('\r\n');
    void exportArtifact(
      (s.packageName || 'sample').replace(/[^a-zA-Z0-9._-]/g, '_') +
        '-ioc.' +
        format.toLowerCase(),
      contents,
      format === 'JSON' ? 'application/json' : 'text/csv;charset=utf-8'
    );
  }

  const identityRows: { label: string; value?: string; mono?: boolean; copyId?: string }[] = [
    { label: '应用包名', value: s.packageName, mono: true, copyId: 'pkg' },
    { label: '版本号', value: `${s.versionName} (${s.versionCode})`, mono: true },
    {
      label: 'SDK 级别',
      value: `Min ${s.minSdk}  /  Target ${s.targetSdk}  /  Compile ${s.compileSdk ?? '未声明'}`,
      mono: true,
    },
    {
      label: '安装包大小',
      value: `${formatSize(w.fileSizeBytes)} (${w.fileSizeBytes.toLocaleString()} 字节)`,
      mono: true,
    },
    {
      label: '结构统计',
      value: `${s.fileCount} 文件 · ${s.dexCount} DEX · ${s.nativeLibCount} 原生库`,
      mono: true,
    },
    {
      label: '代码规模',
      value: `${s.classCount.toLocaleString()} 类 · ${s.methodCount.toLocaleString()} 方法 · ${(s.stringCount ?? w.strings.length).toLocaleString()} 字符串`,
      mono: true,
    },
    { label: 'MD5', value: profile?.md5 || (client.isLive ? '读取中…' : '预览模式'), mono: true, copyId: profile?.md5 ? 'md5' : undefined },
    { label: 'SHA-1', value: profile?.sha1 || (client.isLive ? '读取中…' : '预览模式'), mono: true, copyId: profile?.sha1 ? 'sha1' : undefined },
    { label: 'SHA-256', value: w.sha256, mono: true, copyId: 'sha256' },
  ];

  return (
    <div className="dossier">
      <div className="dossier-inner">
        {raw ? <section className="ui-card dex-inventory">
          <h2>{w.fileName}</h2>
          <p>独立 DEX · 仅静态阅读 · {formatSize(w.fileSizeBytes)} · {w.classes.length} 个类 · {s.methodCount} 个方法</p>
          <p>没有 APK 清单、签名和安装目标。右键下方文件，或筛选类名后发送到静态分析。</p>
          <small>SHA-256 · {w.sha256}</small>
        </section> : (
        <section className="dossier-hero">
          <div className="dossier-hero-id">
            <div className="dossier-icon">
              {s.iconPath ? (
                <img
                  src={client.baseUrl + '/api/workspaces/' + w.id + '/icon'}
                  alt="应用图标"
                />
              ) : (
                <FileBox size={26} />
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <h1>{s.appName}</h1>
              <div className="dossier-hero-meta">
                <span className="ui-badge gold">{s.packageName}</span>
                <span className="ui-badge">v{s.versionName}</span>
                <span className="ui-badge info">API {s.minSdk}–{s.targetSdk}</span>
                <span className="ui-badge">{formatSize(w.fileSizeBytes)}</span>
                <button
                  type="button"
                  className="ui-btn sm ghost"
                  onClick={() => copyText('hero-pkg', s.packageName)}
                  title="复制包名"
                >
                  {copiedKey === 'hero-pkg' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'hero-pkg' ? '已复制' : '复制包名'}
                </button>
              </div>
            </div>
          </div>

          <div className="dossier-kpis">
            <div className="dossier-kpi">
              <b>{s.classCount.toLocaleString()}</b>
              <small>DEX 类</small>
            </div>
            <div className="dossier-kpi">
              <b>{s.nativeLibCount}</b>
              <small>原生库</small>
            </div>
            <div className="dossier-kpi">
              <b>{w.manifest.permissions.length}</b>
              <small>权限</small>
            </div>
            <div className="dossier-kpi">
              <b style={{ color: exportedCount > 0 ? 'var(--warn)' : 'var(--ok)' }}>
                {exportedCount}/{w.manifest.components.length}
              </b>
              <small>对外组件</small>
            </div>
          </div>
        </section>)}

        {error && (
          <div className="ui-alert" role="alert">
            <span>{error}</span>
          </div>
        )}

        <section className="ui-card dex-inventory">
          <div className="ui-card-head"><strong>加壳迹象与 DEX 浏览</strong><span className="ui-badge">{raw?"独立文件 · 无法判断 APK 是否加壳":assessment}</span></div>
          {!raw&&<p>{profile?.protection?.signals.length?'命中库名 · '+profile.protection.signals.join('、'):s.packerHint||'仅检查三类已知库名和标准 DEX 索引。'} 单一标记不能证明加壳或恶意，也无法排除其他保护。</p>}
          {!!entries.length&&<input className="ui-input" aria-label="在 DEX 中找类" placeholder="按类名筛选，再发送到静态分析" value={dexFilter} onChange={e=>filterDex(e.target.value)}/>}
          {entries.map(entry=>{
            const hits=w.classes.filter(c=>c.dexFile===entry.path&&(dexFilter.includes('.')?c.className:c.className.split('.').pop()||'').toLowerCase().includes(dexFilter.trim().toLowerCase()));
            const target=hits.find(c=>c.className.split('.').pop()?.toLowerCase()===dexFilter.trim().toLowerCase()) || hits.find(c=>!c.className.includes('$')) || hits[0];
            const send=()=>{if(target)jump(target.className)};
            return <div key={entry.path} className="dex-entry" onContextMenu={e=>ctx.open(e,[{id:'open-dex',label:'发送到静态分析',disabled:!target,onSelect:send}],entry.path)}>
              <b>{entry.path}</b><span>{formatSize(entry.bytes)} · 已索引 {entry.indexed} 类</span>
              <button type="button" className="command" disabled={!target} onClick={send}>发送到静态分析</button>
              <small>{!entry.indexed?'没有可读类，条目可能为空、受保护或不受支持。':!target?'此 DEX 没有匹配的类':hits.length+' 个匹配 · 打开 '+target.className}</small>
            </div>
          })}
          {!entries.length&&<p>未发现可浏览的标准 DEX 条目。仅支持 APK 内现有的可读 DEX。</p>}
        </section>
        {!raw&&<>
        <div className="dossier-grid">
          <section className="ui-card">
            <div className="ui-card-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Shield size={15} style={{ color: 'var(--accent)' }} />
                样本身份与哈希指纹
              </span>
              <span className="ui-badge">{w.fileName}</span>
            </div>
            <dl className="dossier-kv">
              {identityRows.map((row) => (
                <div className="dossier-kv-row" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd className={row.mono ? 'mono' : ''}>{row.value ?? '—'}</dd>
                  {row.copyId ? (
                    <button
                      type="button"
                      className="ui-btn sm ghost icon-only"
                      title={`复制 ${row.label}`}
                      onClick={() => copyText(row.copyId!, row.value)}
                    >
                      {copiedKey === row.copyId ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              ))}
            </dl>
          </section>

          <section className="ui-card">
            <div className="ui-card-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <KeyRound size={15} style={{ color: 'var(--ok)' }} />
                签名证书与保护特征
              </span>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {s.signatureSchemes.length ? (
                  s.signatureSchemes.map((scheme) => (
                    <span key={scheme} className="ui-badge ok">
                      {scheme}
                    </span>
                  ))
                ) : (
                  <span className="ui-badge warn">未识别签名</span>
                )}
              </div>
            </div>
            <div className="dossier-kv">
              <div className="dossier-kv-row">
                <dt>加固特征</dt>
                <dd>
                  {s.packerHint ? (
                    <span className="ui-badge warn">{s.packerHint}</span>
                  ) : (
                    <span className="ui-badge ok">
                      <ShieldCheck size={11} /> {assessment}
                    </span>
                  )}
                </dd>
                <span />
              </div>
              <div className="dossier-kv-row">
                <dt>第三方 SDK</dt>
                <dd style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {s.detectedSdks.length ? (
                    s.detectedSdks.map((sdk) => (
                      <span key={sdk} className="ui-badge">
                        {sdk}
                      </span>
                    ))
                  ) : (
                    <span style={{ color: 'var(--dim)' }}>未检出</span>
                  )}
                </dd>
                <span />
              </div>
              <div className="dossier-kv-row">
                <dt>APK v4 签名</dt>
                <dd style={{ color: 'var(--dim)' }}>{profile?.v4 || '需独立 .idsig 文件验证'}</dd>
                <span />
              </div>
              {(profile?.certificates.length
                ? profile.certificates
                : s.certSubject
                  ? [{ subject: s.certSubject, sha256: s.certSha256 }]
                  : []
              ).map((c, idx) => (
                <div
                  key={idx}
                  style={{
                    marginTop: 8,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--line)',
                    background: 'var(--canvas)',
                  }}
                >
                  {[
                    ['证书主体', c.subject, undefined],
                    ['颁发者', c.issuer, undefined],
                    ['序列号', c.serialNumber, undefined],
                    ['有效期', c.notBefore ? `${c.notBefore} — ${c.notAfter}` : undefined, undefined],
                    ['证书 SHA-256', c.sha256, `cert-${idx}`],
                  ]
                    .filter(([, val]) => Boolean(val))
                    .map(([k, val, cid]) => (
                      <div className="dossier-kv-row" key={String(k)}>
                        <dt>{k}</dt>
                        <dd className="mono">{val}</dd>
                        {cid ? (
                          <button
                            type="button"
                            className="ui-btn sm ghost icon-only"
                            title="复制证书 SHA-256"
                            onClick={() => copyText(String(cid), String(val))}
                          >
                            {copiedKey === cid ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                        ) : (
                          <span />
                        )}
                      </div>
                    ))}
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Permissions Matrix */}
        <details className="dossier-section" open>
          <summary>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ChevronDown size={15} style={{ color: 'var(--dim)' }} />
              <ShieldAlert size={15} style={{ color: 'var(--warn)' }} />
              请求权限清单 · {w.manifest.permissions.length}
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {PERM_GROUPS.filter((g) => (byGroup[g.key]?.length || 0) > 0).map((g) => (
                <span key={g.key} className={`ui-badge ${g.badgeClass}`}>
                  {g.label} {byGroup[g.key].length}
                </span>
              ))}
            </div>
          </summary>
          <div className="dossier-section-body">
            {w.manifest.permissions.length === 0 ? (
              <p style={{ color: 'var(--dim)', margin: 0 }}>未声明系统权限。</p>
            ) : (
              PERM_GROUPS.filter((g) => (byGroup[g.key]?.length || 0) > 0).map((g) => (
                <div className="perm-group" key={g.key}>
                  <div className="perm-group-title">
                    <span className={`ui-badge ${g.badgeClass}`}>{g.label}</span>
                    <span style={{ color: 'var(--dim)', fontSize: 11 }}>
                      {byGroup[g.key].length} 项
                    </span>
                  </div>
                  <div className="perm-list">
                    {byGroup[g.key].map((p) => (
                      <div className="perm-item" key={p.name}>
                        <code>{p.name}</code>
                        <small>{p.reason}</small>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </details>

        {/* Components Exposure Matrix */}
        <details className="dossier-section">
          <summary>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ChevronDown size={15} style={{ color: 'var(--dim)' }} />
              <Layers size={15} style={{ color: 'var(--info)' }} />
              四大组件清单 · {w.manifest.components.length}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <span className={`ui-badge ${exportedCount > 0 ? 'danger' : 'ok'}`}>
                对外暴露 {exportedCount}
              </span>
              <span className="ui-badge">内部 {w.manifest.components.length - exportedCount}</span>
            </div>
          </summary>
          <div className="dossier-section-body">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <div className="seg-tabs compact">
                {(
                  [
                    ['all', '全部'],
                    ['exported', '仅对外暴露'],
                    ['activity', 'Activity'],
                    ['service', 'Service'],
                    ['receiver', 'Receiver'],
                    ['provider', 'Provider'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={compFilter === id}
                    onClick={() => setCompFilter(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {filteredComponents.map((c) => {
              const fqcn = resolveComponentClass(c.name);
              const inDex = w.classes.some((cls) => cls.className === fqcn);
              return (
                <div className="comp-row" key={c.kind + c.name}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                    <span className="ui-badge">{c.kind.toUpperCase()}</span>
                    <span className={`ui-badge ${c.exported ? 'danger' : 'ok'}`}>
                      {c.exported ? '对外暴露' : '仅内部'}
                    </span>
                    <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, overflowWrap: 'anywhere' }}>
                      {c.name}
                    </code>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {c.permission && <span className="ui-badge purple">{c.permission}</span>}
                    {inDex && (
                      <button
                        type="button"
                        className="ui-btn sm"
                        onClick={() => jump(fqcn)}
                      >
                        查看源码 <ArrowUpRight size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {filteredComponents.length === 0 && (
              <p style={{ color: 'var(--dim)', margin: 0 }}>当前筛选条件下无组件。</p>
            )}
          </div>
        </details>

        {/* Static External Endpoints & IOC Ledger */}
        <section className="ui-card">
          <div className="ui-card-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Globe size={15} style={{ color: 'var(--accent)' }} />
              静态外联与敏感线索
              <span className="ui-badge gold">{counts.effective}</span>
            </span>
            <small style={{ color: 'var(--dim)', fontWeight: 400 }}>
              来自安装包静态解析，实际通信需结合动态抓包核实
            </small>
          </div>

          <div className="ioc-toolbar">
            <div className="seg-tabs compact">
              {(
                [
                  ['effective', `全部有效 (${counts.effective})`],
                  ['ip', `IP (${counts.ip})`],
                  ['url', `URL (${counts.url})`],
                  ['domain', `域名 (${counts.domain})`],
                  ['secret', `敏感凭据 (${counts.secret})`],
                  ['xml', `XML 命名空间 (${counts.xml})`],
                ] as [IocTab, string][]
              ).map(([tabId, label]) => (
                <button
                  type="button"
                  key={tabId}
                  aria-pressed={iocTab === tabId}
                  onClick={() => {
                    setIocTab(tabId);
                    setLimit(120);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <label className="ui-search-wrap" style={{ width: 210 }}>
                <Search size={13} />
                <input
                  aria-label="筛选线索"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setLimit(120);
                  }}
                  placeholder="筛选域名、IP 或来源…"
                />
              </label>
              {counts.hiddenNoise > 0 && (
                <button
                  type="button"
                  className="ui-btn sm"
                  aria-pressed={showRawNoise}
                  onClick={() => setShowRawNoise((v) => !v)}
                  title="默认已自动过滤模板碎片等疑似噪声条目"
                >
                  {showRawNoise ? '隐藏噪声项' : `含 ${counts.hiddenNoise} 条疑似噪声`}
                </button>
              )}
              {(['CSV', 'JSON'] as const).map((fmt) => (
                <button
                  type="button"
                  className="ui-btn sm"
                  disabled={!profile}
                  key={fmt}
                  onClick={() => download(fmt)}
                >
                  <Download size={12} /> 导出 {fmt}
                </button>
              ))}
            </div>
          </div>

          <div className="ioc-table-wrap">
            <table className="ioc-table">
              <thead>
                <tr>
                  <th className="col-kind">类型</th>
                  <th>线索值</th>
                  <th className="col-count">匹配</th>
                  <th className="col-src">来源位置</th>
                </tr>
              </thead>
              <tbody>
                {filteredIocs.slice(0, limit).map((r, idx) => (
                  <tr key={`${r.kind}|${r.value}|${idx}`}>
                    <td className="col-kind">
                      <span className={`ui-badge ${r.meta.badgeClass}`}>
                        {r.meta.label}
                      </span>
                    </td>
                    <td className="col-val">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ flex: 1, minWidth: 0 }}>{r.value}</span>
                        <button
                          type="button"
                          className="ui-btn sm ghost icon-only"
                          title="复制线索"
                          onClick={() => copyText('ioc-' + r.value, r.value)}
                        >
                          {copiedKey === 'ioc-' + r.value ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                      </div>
                      {r.scope && (
                        <small style={{ color: 'var(--dim)', fontFamily: 'var(--font-sans)', fontSize: 11 }}>
                          {r.scope}
                        </small>
                      )}
                    </td>
                    <td className="col-count">{r.count}</td>
                    <td className="col-src">
                      {r.location.className ? (
                        <button
                          type="button"
                          className="ui-btn sm ioc-src-btn"
                          title={r.sources.join(' · ')}
                          onClick={() =>
                            jump(r.location.className, r.location.line || undefined)
                          }
                        >
                          <ArrowUpRight size={12} style={{ flexShrink: 0 }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {r.sources[0] || r.location.className}
                          </span>
                        </button>
                      ) : (
                        <span
                          style={{
                            color: 'var(--dim)',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                          }}
                          title={r.sources.join('、')}
                        >
                          {r.sources.slice(0, 2).join('、')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!filteredIocs.length && (
            <div style={{ padding: '22px 16px', textAlign: 'center', color: 'var(--dim)' }}>
              {profile
                ? '当前分类或搜索条件下无匹配线索'
                : client.isLive
                  ? '正在扫描安装包静态外联与敏感线索…'
                  : '请连接本地 Rust 引擎以读取完整外联线索'}
            </div>
          )}

          {filteredIocs.length > limit && (
            <div style={{ padding: '10px 14px', borderTop: '1px solid var(--line)', textAlign: 'center' }}>
              <button
                type="button"
                className="ui-btn sm"
                onClick={() => setLimit(limit + 120)}
              >
                展开更多 ({filteredIocs.length - limit} 条剩余)
              </button>
            </div>
          )}

          {(!!profile?.skippedFiles.length || profile?.indicatorLimitReached) && (
            <div
              style={{
                padding: '8px 14px',
                borderTop: '1px solid var(--line)',
                fontSize: 11,
                color: 'var(--dim)',
                display: 'flex',
                gap: 14,
                flexWrap: 'wrap',
              }}
            >
              {!!profile?.skippedFiles.length && (
                <span>未扫描文件：{profile.skippedFiles.join('、')}</span>
              )}
              {profile?.indicatorLimitReached && <span>提示：线索数量已达单样本收录上限</span>}
            </div>
          )}
        </section>
        </>}
      </div>
    </div>
  );
}
