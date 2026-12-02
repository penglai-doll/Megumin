import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Binary,
  Check,
  Copy,
  Cpu,
  ListFilter,
  LoaderCircle,
  RefreshCw,
  Send,
  Shield,
  Sparkles,
} from 'lucide-react';
import { usePrefs } from '../settings';
import type { WorkspaceSnapshot } from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';
import { VirtualList } from '../components/VirtualList';
import { useContextMenu } from '../components/ContextMenu';

type Func = {
  name: string;
  address: string;
  size: number;
  origin: string;
  exported: boolean;
};

type Listing = {
  functions: Func[];
  imports: string[];
  sections: { name: string; address: string; size: number }[];
  rizinAvailable: boolean;
  engine?: string;
  engineError?: string;
};

type Detail = {
  function: Func;
  instructions: { address: string; bytes: string; instruction: string }[];
  pseudoC?: string;
  pseudoCEngine?: string;
  rizinDeferred?: boolean;
  engine: string;
  engineError?: string;
  decompilerWarning?: string;
  truncated: boolean;
  stopReason?: string;
  javaDeclarations: { className: string; method: string; signature: string }[];
  rodataReferences: { from: string; address: string; text: string }[];
};

type Tab = '汇编' | '伪 C' | '节区与防护';

interface Props {
  workspace: WorkspaceSnapshot;
  initialPath?: string;
  onPlan: (v: Record<string, unknown>) => void;
  onClass: (name: string) => void;
}

export function ElfDecompilerPanel({
  workspace: w,
  initialPath,
  onPlan,
  onClass,
}: Props) {
  const { client } = usePrefs();
  const ctxMenu = useContextMenu();
  const [path, pick] = useState(initialPath || w.nativeLibs[0]?.path || '');
  const [listing, list] = useState<Listing | null>(null);
  const [detail, show] = useState<Detail | null>(null);
  const [addr, select] = useState('');
  const [tab, setTab] = useState<Tab>('汇编');
  const [filter, search] = useState('');
  const [onlyExported, setOnlyExported] = useState(false);
  const [error, fail] = useState('');
  const [loadingDisasm, setLoadingDisasm] = useState(false);
  const [loadingPseudoC, setLoadingPseudoC] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [plan, setPlan] = useState<Record<string, unknown> | null>(null);
  const [copied, setCopied] = useState(false);

  // Cache decompiled function results per workspace+path+addr+mode so switching tabs/functions is instant
  const disasmCache = useRef(new Map<string, Detail>());
  const pseudoCache = useRef(new Map<string, Detail>());

  useEffect(() => {
    if (initialPath && w.nativeLibs.some((l) => l.path === initialPath)) {
      pick(initialPath);
    } else if (!w.nativeLibs.some((l) => l.path === path)) {
      pick(w.nativeLibs[0]?.path || '');
    }
  }, [initialPath, w.id, w.nativeLibs]);

  const lib = w.nativeLibs.find((l) => l.path === path);

  // Stage 1: Ultra-fast pure-Rust goblin symbol listing (<100ms even on 30 MB .so)
  useEffect(() => {
    let live = true;
    list(null);
    select('');
    show(null);
    fail('');
    setPlan(null);
    setLoadingDisasm(false);
    setLoadingPseudoC(false);
    if (path && client.isLive) {
      void client
        .invokeTool('elf.list_functions', { path })
        .then((r) => {
          if (!live) return;
          if (!r.ok) throw Error(r.summary);
          const value = r.data as Listing;
          list(value);
          select(value.functions[0]?.address || '');
        })
        .catch((e) => {
          if (live) fail(e instanceof Error ? e.message : String(e));
        });
    }
    return () => {
      live = false;
    };
  }, [path, w.id, client]);

  // Stage 2: Instant disassembly + .rodata + skeleton pseudo-C via pure-Rust engine ('disasm')
  useEffect(() => {
    let live = true;
    fail('');
    setPlan(null);
    if (!addr || !path || !client.isLive) {
      show(null);
      return;
    }
    const cacheKey = `${w.id}|${path}|${addr}`;
    const cachedPseudo = pseudoCache.current.get(cacheKey);
    if (cachedPseudo) {
      show(cachedPseudo);
      return;
    }
    const cachedDisasm = disasmCache.current.get(cacheKey);
    if (cachedDisasm) {
      show(cachedDisasm);
      return;
    }
    setLoadingDisasm(true);
    void client
      .invokeTool('elf.decompile_function', { path, address: addr, engine: 'disasm' })
      .then((r) => {
        if (!live) return;
        if (!r.ok) throw Error(r.summary);
        const value = r.data as Detail;
        disasmCache.current.set(cacheKey, value);
        show(value);
      })
      .catch((e) => {
        if (live) fail(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoadingDisasm(false);
      });
    return () => {
      live = false;
    };
  }, [addr, path, w.id, client]);

  // Stage 3: Targeted single-function Rizin pseudo-C (NO whole-binary aaa!) fetched on-demand when viewing "伪 C"
  useEffect(() => {
    if (tab !== '伪 C' || !addr || !path || !client.isLive) return;
    if (listing && !listing.rizinAvailable) return;
    const cacheKey = `${w.id}|${path}|${addr}`;
    if (pseudoCache.current.has(cacheKey)) {
      show(pseudoCache.current.get(cacheKey)!);
      return;
    }
    let live = true;
    setLoadingPseudoC(true);
    void client
      .invokeTool('elf.decompile_function', { path, address: addr, engine: 'pseudoc' })
      .then((r) => {
        if (!live) return;
        if (!r.ok) throw Error(r.summary);
        const value = r.data as Detail;
        pseudoCache.current.set(cacheKey, value);
        show(value);
      })
      .catch((e) => {
        if (live) fail(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoadingPseudoC(false);
      });
    return () => {
      live = false;
    };
  }, [tab, addr, path, w.id, client, listing]);

  async function refreshPseudoC() {
    if (!addr || !path || !client.isLive) return;
    const cacheKey = `${w.id}|${path}|${addr}`;
    pseudoCache.current.delete(cacheKey);
    setLoadingPseudoC(true);
    fail('');
    try {
      const r = await client.invokeTool('elf.decompile_function', {
        path,
        address: addr,
        engine: 'pseudoc',
      });
      if (!r.ok) throw Error(r.summary);
      const value = r.data as Detail;
      pseudoCache.current.set(cacheKey, value);
      show(value);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingPseudoC(false);
    }
  }

  async function prepare(address: string, fnName?: string) {
    if (!address) return;
    setGenerating(true);
    fail('');
    try {
      const p = await client.requestJson<Record<string, unknown>>(
        '/api/ai/generate-native-probe',
        { method: 'POST', body: JSON.stringify({ path, address, name: fnName }) }
      );
      setPlan(p);
    } catch (e) {
      fail(String(e));
    } finally {
      setGenerating(false);
    }
  }

  const visibleFunctions = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (listing?.functions || []).filter((f) => {
      if (onlyExported && !f.exported) return false;
      if (!q) return true;
      return (f.name + ' ' + f.address).toLowerCase().includes(q);
    });
  }, [listing, filter, onlyExported]);

  if (!lib) {
    return (
      <div className="elf-work">
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Cpu size={22} />
          </div>
          <strong>无原生库 (.so)</strong>
          <p>当前 APK 安装包中未包含可分析的原生 ELF 二进制文件。</p>
        </div>
      </div>
    );
  }

  const draftScript = String(plan?.script || '');
  const draftSummary = String(plan?.summary || plan?.explanation || '');

  return (
    <section className="elf-work">
      {/* Top Library Selector Header */}
      <header>
        <Binary size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <select
          className="ui-select"
          value={path}
          aria-label="选择原生库"
          onChange={(e) => pick(e.target.value)}
          style={{ maxWidth: '46%' }}
        >
          {w.nativeLibs.map((l) => (
            <option key={l.path} value={l.path}>
              {l.path}
            </option>
          ))}
        </select>
        <span className="ui-badge info">{lib.arch}</span>
        <span className="ui-badge">{(lib.sizeBytes / 1024).toFixed(1)} KB</span>
        {listing && (
          <span className={`ui-badge ${listing.rizinAvailable ? 'ok' : 'gold'}`}>
            {listing.rizinAvailable ? 'Rizin + rz-ghidra 伪 C 就绪' : '内置反汇编 + 伪 C 引擎'}
          </span>
        )}
      </header>

      <div className="elf-columns">
        {/* Left Function Sidebar */}
        <aside className="elf-sidebar">
          <div className="elf-sidebar-head">
            <label className="ui-search-wrap">
              <ListFilter size={13} />
              <input
                placeholder="筛选函数名或地址…"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--dim)' }}>
                函数 {visibleFunctions.length} / {listing?.functions.length ?? 0}
              </span>
              <button
                type="button"
                className="ui-btn sm"
                aria-pressed={onlyExported}
                onClick={() => setOnlyExported((v) => !v)}
              >
                仅导出符号
              </button>
            </div>
          </div>

          <div className="elf-fn-list">
            {visibleFunctions.length > 0 ? (
              <VirtualList
                rows={visibleFunctions}
                height={52}
                label="ELF 函数列表"
                render={(f) => {
                  const isJni = f.name.startsWith('Java_');
                  return (
                    <button
                      type="button"
                      className={`elf-fn-item ${addr === f.address ? 'selected' : ''}`}
                      onClick={() => select(f.address)}
                      onContextMenu={(e) => {
                        select(f.address);
                        ctxMenu.open(
                          e,
                          [
                            {
                              id: 'elf-disasm',
                              label: '查看反汇编指令',
                              icon: <Cpu size={13} />,
                              onSelect: () => {
                                select(f.address);
                                setTab('汇编');
                              },
                            },
                            {
                              id: 'elf-pseudoc',
                              label: '使用 Rizin 还原伪 C 代码',
                              icon: <Binary size={13} />,
                              onSelect: () => {
                                select(f.address);
                                setTab('伪 C');
                              },
                            },
                            { type: 'separator', id: 'sep-elf-copy' },
                            {
                              id: 'elf-copy-name',
                              label: '复制函数符号名',
                              icon: <Copy size={13} />,
                              onSelect: () => ctxMenu.copyText(f.name),
                            },
                            {
                              id: 'elf-copy-addr',
                              label: `复制虚拟地址 (${f.address})`,
                              icon: <Copy size={13} />,
                              onSelect: () => ctxMenu.copyText(f.address),
                            },
                            { type: 'separator', id: 'sep-elf-ai' },
                            {
                              id: 'elf-frida',
                              label: '豆之助 · 生成 Frida Native 脚本',
                              icon: <Sparkles size={13} />,
                              accent: true,
                              disabled: !client.isLive,
                              onSelect: () => void prepare(f.address, f.name),
                            },
                          ],
                          f.name
                        );
                      }}
                    >
                      <b title={f.name}>{f.name}</b>
                      <div className="elf-fn-meta">
                        <span>{f.address}</span>
                        <span>· {f.size} B</span>
                        {isJni && <span className="ui-badge purple">JNI</span>}
                        {f.exported && <span className="ui-badge ok">导出</span>}
                      </div>
                    </button>
                  );
                }}
              />
            ) : listing ? (
              <p style={{ padding: 14, color: 'var(--dim)', textAlign: 'center' }}>
                未找到匹配函数
              </p>
            ) : client.isLive ? (
              <p style={{ padding: 14, color: 'var(--dim)', textAlign: 'center' }}>
                正在快速解析 ELF 符号表…
              </p>
            ) : null}
          </div>
        </aside>

        {/* Right Detail Workspace */}
        <main className="elf-main">
          <div className="elf-subbar">
            <div className="seg-tabs" role="tablist" aria-label="ELF 视图切换">
              {(['汇编', '伪 C', '节区与防护'] as Tab[]).map((t) => (
                <button
                  type="button"
                  role="tab"
                  aria-pressed={t === tab}
                  key={t}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {loadingPseudoC && (
                <span className="ui-badge info">
                  <LoaderCircle size={11} className="spin-icon" /> Rizin 单函数伪 C 还原中…
                </span>
              )}
              {tab === '伪 C' && listing?.rizinAvailable && !loadingPseudoC && addr && (
                <button
                  type="button"
                  className="ui-btn sm"
                  onClick={() => void refreshPseudoC()}
                  title="重新使用 Rizin rz-ghidra 还原当前函数伪 C"
                >
                  <RefreshCw size={12} /> 深度还原
                </button>
              )}
              {detail?.engine && <span className="ui-badge">{detail.pseudoCEngine || detail.engine}</span>}
              <button
                type="button"
                className="ui-btn purple sm"
                disabled={!addr || generating || !client.isLive}
                onClick={() => void prepare(addr, detail?.function.name)}
              >
                <Sparkles size={13} />
                {generating ? '正在生成脚本…' : '豆之助 · 生成 Frida Native 脚本'}
              </button>
            </div>
          </div>

          <div className="elf-body">
            {error && (
              <div className="ui-alert" role="alert" style={{ margin: 0 }}>
                <span>{error}</span>
              </div>
            )}

            {/* Native Frida Script Plan Card */}
            {plan && (
              <article className="native-draft">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Sparkles size={14} style={{ color: 'var(--purple)' }} />
                    <strong>
                      Frida Native 观测脚本 · {String(plan.symbol || detail?.function.name || addr)}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {draftScript && (
                      <button
                        type="button"
                        className="ui-btn sm"
                        onClick={() => {
                          void navigator.clipboard.writeText(draftScript);
                          setCopied(true);
                          window.setTimeout(() => setCopied(false), 1400);
                        }}
                      >
                        {copied ? <Check size={12} /> : <Copy size={12} />}
                        {copied ? '已复制' : '复制脚本'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ui-btn sm primary"
                      onClick={() =>
                        onPlan({
                          ...plan,
                          kind: 'native-script',
                          library: plan.library || lib.name,
                          symbol: plan.symbol || detail?.function.name,
                          address: plan.address || addr,
                        })
                      }
                    >
                      <Send size={12} />
                      送入 Frida 脚本工坊
                    </button>
                  </div>
                </div>
                {draftSummary && (
                  <p style={{ margin: 0, color: 'var(--dim)', lineHeight: 1.55 }}>
                    {draftSummary}
                  </p>
                )}
                {draftScript && <pre>{draftScript}</pre>}
              </article>
            )}

            {tab === '节区与防护' ? (
              <>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, fontWeight: 600 }}>
                    <Shield size={14} style={{ color: 'var(--accent)' }} />
                    二进制编译安全防护
                  </div>
                  <div className="elf-mitigations">
                    {[
                      { name: '栈不可执行 (NX)', ok: lib.nx, label: lib.nx ? '已开启' : '未启用' },
                      { name: '地址无关 (PIE)', ok: lib.pie, label: lib.pie ? '已开启' : '未启用' },
                      { name: '重定位只读 (RELRO)', ok: lib.relro === 'Full', label: lib.relro },
                      { name: '栈金丝雀 (Canary)', ok: lib.stackCanary, label: lib.stackCanary ? '已检出' : '未检出' },
                    ].map((m) => (
                      <div className="elf-mit-card" key={m.name}>
                        <span style={{ color: 'var(--dim)', fontSize: 11.5 }}>{m.name}</span>
                        <span className={`ui-badge ${m.ok ? 'ok' : 'danger'}`}>{m.label}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="ui-card">
                  <div className="ui-card-head">
                    <span>DT_NEEDED 动态依赖 ({lib.dependencies.length})</span>
                  </div>
                  <div style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {lib.dependencies.length ? (
                      lib.dependencies.map((dep) => (
                        <span key={dep} className="ui-badge">
                          {dep}
                        </span>
                      ))
                    ) : (
                      <span style={{ color: 'var(--dim)' }}>无</span>
                    )}
                  </div>
                </div>

                {listing?.sections.length ? (
                  <div className="ui-card">
                    <div className="ui-card-head">
                      <span>ELF 节区表 ({listing.sections.length})</span>
                    </div>
                    <div className="record-grid">
                      <table>
                        <thead>
                          <tr>
                            <th>节区名称</th>
                            <th>虚拟地址</th>
                            <th>大小 (Bytes)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {listing.sections.map((sec) => (
                            <tr key={sec.name + sec.address}>
                              <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                                {sec.name}
                              </td>
                              <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                                {sec.address}
                              </td>
                              <td style={{ fontFamily: 'var(--font-mono)' }}>
                                {sec.size.toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {listing?.imports.length ? (
                  <div className="ui-card">
                    <div className="ui-card-head">
                      <span>导入符号 ({listing.imports.length})</span>
                    </div>
                    <div style={{ padding: '10px 14px', display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {listing.imports.slice(0, 120).map((imp) => (
                        <span key={imp} className="ui-badge info">
                          {imp}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : detail ? (
              <>
                <div className="elf-fn-heading">
                  <h3>{detail.function.name}</h3>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="ui-badge gold">{detail.function.address}</span>
                    <span className="ui-badge">{detail.function.size} B</span>
                    <span className="ui-badge">{detail.instructions.length} 条指令</span>
                  </div>
                </div>

                {/* JNI Java Bridge Quick Links */}
                {detail.javaDeclarations.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {detail.javaDeclarations.map((j) => (
                      <button
                        type="button"
                        className="ui-btn sm primary"
                        key={j.className + j.method + j.signature}
                        onClick={() => onClass(j.className)}
                      >
                        JNI 对应 Java → {j.className}.{j.method}
                        {j.signature}
                        <ArrowUpRight size={12} />
                      </button>
                    ))}
                  </div>
                )}

                {tab === '汇编' ? (
                  <table className="elf-disasm-table">
                    <thead>
                      <tr>
                        <th>地址</th>
                        <th>机器码</th>
                        <th>汇编指令</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.instructions.map((ins) => (
                        <tr key={ins.address}>
                          <td className="addr">{ins.address}</td>
                          <td className="bytes">{ins.bytes}</td>
                          <td className="insn">{ins.instruction}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : detail.pseudoC ? (
                  <>
                    {(detail.decompilerWarning || detail.engineError) && (
                      <div className="ui-alert info" style={{ margin: 0 }}>
                        <span>{detail.decompilerWarning || detail.engineError}</span>
                      </div>
                    )}
                    <SyntaxCodeView
                      language="c"
                      code={detail.pseudoC}
                      title={`${detail.function.name} · 伪 C (${detail.pseudoCEngine || detail.engine})`}
                      maxHeightClass="min-h-[320px] flex-1"
                    />
                  </>
                ) : loadingPseudoC ? (
                  <div className="ui-empty">
                    <div className="ui-empty-icon">
                      <LoaderCircle size={20} className="spin-icon" />
                    </div>
                    <strong>正在使用 Rizin 还原当前函数伪 C…</strong>
                    <p>已跳过全库扫描，仅针对当前选定函数执行单函数反编译。</p>
                  </div>
                ) : (
                  <div className="ui-empty">
                    <div className="ui-empty-icon">
                      <Binary size={20} />
                    </div>
                    <strong>暂未生成伪 C 代码</strong>
                    <p>
                      {detail.decompilerWarning ||
                        detail.engineError ||
                        '当前函数未产生伪 C 输出，可切换至“汇编”视图查看精确指令或点击上方“深度还原”。'}
                    </p>
                  </div>
                )}

                {detail.truncated && (
                  <small style={{ color: 'var(--warn)' }}>
                    {detail.stopReason || '已达到单函数解码显示上限'}
                  </small>
                )}

                {detail.rodataReferences.length > 0 && (
                  <div className="ui-card">
                    <div className="ui-card-head">
                      <span>.rodata 字符串引用 ({detail.rodataReferences.length})</span>
                    </div>
                    <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {detail.rodataReferences.map((ref) => (
                        <div
                          key={ref.from + ref.address}
                          style={{
                            display: 'flex',
                            gap: 10,
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11.5,
                          }}
                        >
                          <span style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}>
                            {ref.from} → {ref.address}
                          </span>
                          <span style={{ color: 'var(--ok)', overflowWrap: 'anywhere' }}>
                            "{ref.text}"
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="ui-empty">
                <div className="ui-empty-icon">
                  {loadingDisasm ? (
                    <LoaderCircle size={20} className="spin-icon" />
                  ) : (
                    <Cpu size={20} />
                  )}
                </div>
                <strong>
                  {loadingDisasm
                    ? '正在快速反汇编目标函数…'
                    : listing
                      ? '请在左侧选择函数'
                      : '正在读取原生库…'}
                </strong>
                <p>支持毫秒级 ARM64/ARM/x86 反汇编、按需单函数 Rizin 伪 C 还原、JNI 映射与一键生成 Frida Native 脚本。</p>
              </div>
            )}
          </div>
        </main>
      </div>
    </section>
  );
}
