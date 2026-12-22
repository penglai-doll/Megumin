import {OfflineExplanation} from '../components/OfflineExplanation';
import { useDraft } from '../dock/workspaceMemory';
import { DockWorkbench } from '../dock/DockWorkbench';
import type { DockHandle } from '../dock/panelRegistry';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  Copy,
  GitBranch,
  GitFork,
  MessageSquarePlus,
  Pencil,
  PanelLeft,
  Radio,
  Search,
  Sparkles,
} from 'lucide-react';
import { useContextMenu, type ContextMenuEntry } from '../components/ContextMenu';
import { usePrefs } from '../settings';
import type {
  Annotation,
  ClassDetail,
  SecurityFinding,
  SymbolSpan,
  WorkspaceSnapshot,
} from '../types/protocol';
import { ProjectTree } from '../components/ProjectTree';
import {
  GlobalSearchModal,
  type SearchHit,
} from '../components/GlobalSearchModal';
import { SplitPane } from '../components/SplitPane';
import { SyntaxCodeView } from '../components/SyntaxCodeView';
import { CfgGraphView } from '../components/CfgGraphView';
import {
  XrefsHierarchyPanel,
  type HierarchyNode,
  type UsageRow,
  type XrefsMode,
} from '../components/XrefsHierarchyPanel';
import { lazy, Suspense } from 'react';
const ElfDecompilerPanel = lazy(() =>
  import('./ElfDecompilerPanel').then((m) => ({ default: m.ElfDecompilerPanel }))
);
import { PackageDetails } from './PackageDetails';
type Place = { cls: string; line?: number; symbol?: string };
type Resource = { id: string; name: string; value: string; type: string };
interface Props {
  active: boolean;
  navigation: number;
  onReturn?: () => void;
  returnLabel?:string;
  workspace: WorkspaceSnapshot;
  activeSubTab: 'code' | 'manifest' | 'elf';
  onChangeSubTab: (v: 'code' | 'manifest' | 'elf') => void;
  selectedClassName: string;
  classDetail: ClassDetail | null;
  highlightLine: number | null;
  onSelectClass: (c: string, l?: number) => void;
  onAskAiAboutClass: (c: string) => void;
  onAskAiAboutFinding: (f: SecurityFinding) => void;
  onAskAiPrompt: (p: string) => void;
  onProbe: (v: Record<string, unknown>) => void;
  searchRequest: number;
  searchSeed?: string;
}
export function StaticCodexView({
  workspace: ws, active, navigation, onReturn, returnLabel,
  activeSubTab,
  onChangeSubTab,
  selectedClassName,
  highlightLine,
  classDetail: d,
  onSelectClass,
  onAskAiAboutFinding,
  onAskAiPrompt,
  onProbe,
  searchRequest,
  searchSeed = '',
}: Props) {
  const { settings, client, t } = usePrefs();
  const ctxMenu = useContextMenu();
  const dock = useRef<DockHandle|null>(null);
  const dexOnly=/\.dex$/i.test(ws.fileName);
  const [treeHidden, hideTree] = useDraft('StaticCodexView.treeHidden', false);
  const focusedTarget=useRef('');
  useEffect(() => {
    if (!navigation) return;
    if (activeSubTab === 'code') dock.current?.open('java', selectedClassName, true);
    else dock.current?.open(activeSubTab, activeSubTab === 'elf' ? elf : undefined, true);
  }, [navigation]);
  const [search, setSearch] = useState(false),
    [message, notice] = useState(''),
    [notes, setNotes] = useState<Annotation[]>([]);
  const [loc, location] = useState<Place>({
      cls: selectedClassName,
      line: highlightLine || undefined,
    }),
    [history, setHistory] = useState<Place[]>([{ cls: selectedClassName }]),
    [cursor, at] = useState(0);
  const [elf, setElf] = useState(''),
    [editing, edit] = useDraft('StaticCodexView.editing', ''),
    [input, setInput] = useDraft('StaticCodexView.input', ''),
    [xrefMode, setXrefMode] = useState<XrefsMode>('usage'),
    [xrefTarget, setXrefTarget] = useState(''),
    [xrefLoading, setXrefLoading] = useState(false),
    [usages, setUsages] = useState<Record<string, UsageRow[]> | null>(null),
    [tree, setTree] = useState<HierarchyNode | null>(null);
  const definedClasses = useMemo(
    () => new Set(ws.classes.map((c) => c.className)),
    [ws.classes]
  );

  // Reset navigation history & xref cache when switching APK workspace
  useEffect(() => {
    setHistory(selectedClassName ? [{ cls: selectedClassName }] : []);
    at(0);
    setUsages(null);
    setTree(null);
    setXrefTarget('');
  }, [ws.id]);
  useEffect(() => {
    if (searchRequest) setSearch(true);
  }, [searchRequest]);
  useEffect(() => {
    if (client.isLive && ws.id)
      void client
        .requestJson<Annotation[]>('/api/static/annotations')
        .then(setNotes)
        .catch((e) => notice(String(e)));
    else setNotes([]);
  }, [client, ws.id]);
  useEffect(() => {
    if (selectedClassName && selectedClassName !== focusedTarget.current && activeSubTab==='code') {
      dock.current?.open('java',selectedClassName,true);
      focusedTarget.current=selectedClassName;
    }
    location((old) =>
      old.cls === selectedClassName
        ? { ...old, line: highlightLine ?? old.line }
        : { cls: selectedClassName, line: highlightLine || undefined }
    );
  }, [selectedClassName, highlightLine]);
  function jump(cls: string, line?: number, symbol?: string, record = true) {
    if (!ws.classes.some((c) => c.className === cls)) {
      notice('当前 APK 未定义 ' + cls);
      return;
    }
    const p = { cls, line, symbol };
    ctxMenu.close();
    dock.current?.open('java',cls,true);
    onChangeSubTab('code');
    location(p);
    onSelectClass(cls, line);
    if (record) {
      const next = [...history.slice(0, cursor + 1), p];
      setHistory(next);
      at(next.length - 1);
    }
  }
  function back(n: number) {
    const i = cursor + n;
    if (i >= 0 && i < history.length) {
      at(i);
      const p = history[i];
      jump(p.cls, p.line, p.symbol, false);
    }
  }
  function openFile(path:string) {
    ctxMenu.close();
    if(path==='AndroidManifest.xml'){dock.current?.open('manifest',undefined,true);onChangeSubTab('manifest')}
    else if(path.endsWith('.so')){setElf(path);dock.current?.open('elf',path,true);onChangeSubTab('elf')}
    else {dock.current?.open('resource',path,true)}
  }
  function resolveMethod(lineNum?: number, skipClinit = false) {
    if (!d?.methods?.length) return undefined;
    const pool = skipClinit
      ? d.methods.filter((m) => m.name !== '<clinit>')
      : d.methods;
    const list = pool.length ? pool : d.methods;
    const valid = list
      .filter((m) => m.lineStart > 0)
      .sort((a, b) => a.lineStart - b.lineStart);
    if (!valid.length) return list[0];
    if (lineNum && lineNum > 0) {
      const preceding = valid.filter((m) => m.lineStart <= lineNum);
      if (preceding.length) return preceding[preceding.length - 1];
    }
    return valid[0];
  }
  const activeLine = loc.line;
  const activeSym = loc.symbol;
  const method = resolveMethod(activeLine, true);
  const methodId =
    method && d
      ? d.className + '.' + method.name + method.signature
      : undefined;
  const symbol = activeSym || methodId || selectedClassName;
  const action = async (kind: string, override?: { line?: number; symbol?: string }) => {
    const useLine = override?.line ?? activeLine;
    const useSym = override?.symbol ?? activeSym;
    const resolvedMethod = resolveMethod(useLine, kind === 'probe');
    const resolvedMethodId =
      resolvedMethod && d
        ? d.className + '.' + resolvedMethod.name + resolvedMethod.signature
        : undefined;
    const targetSymbol = useSym || resolvedMethodId || selectedClassName;
    try {
      if (kind === 'usage') {
        dock.current?.open('xrefs', undefined, true);
        setXrefMode('usage');
        setXrefTarget(targetSymbol);
        setXrefLoading(true);
        try {
          setUsages(
            await client.requestJson<Record<string, UsageRow[]>>(
              '/api/static/usages?' + new URLSearchParams({ symbol: targetSymbol })
            )
          );
        } finally {
          setXrefLoading(false);
        }
        return;
      }
      if (kind === 'callees' || kind === 'callers') {
        dock.current?.open('xrefs', undefined, true);
        setXrefMode(kind);
        setXrefTarget(targetSymbol);
        setXrefLoading(true);
        try {
          setTree(
            await client.requestJson<HierarchyNode>(
              '/api/static/hierarchy/' +
                encodeURIComponent(targetSymbol) +
                '?direction=' +
                kind +
                '&depth=6'
            )
          );
        } finally {
          setXrefLoading(false);
        }
        return;
      }
      if (kind === 'cfg') {
        dock.current?.open('cfg', selectedClassName, true);
        return;
      }
      if (kind === 'explain') {
        onAskAiPrompt('请结合当前源码、批注与直接引用解释 ' + targetSymbol);
        return;
      }
      if (kind === 'probe') {
        if(dexOnly){ notice('独立 DEX 仅支持静态阅读');return; }
        const id = targetSymbol.includes('(') ? targetSymbol : resolvedMethodId;
        const bodyPayload = {
          symbol: id || targetSymbol,
          className: d?.className || selectedClassName,
          line: useLine || resolvedMethod?.lineStart || 1,
          methodName: resolvedMethod?.name,
        };
        if (!bodyPayload.symbol && !bodyPayload.className) {
          throw Error('当前未打开有效类，无法生成动态追踪探针');
        }
        const v = await client.requestJson<Record<string, unknown>>(
          '/api/ai/generate-probe',
          { method: 'POST', body: JSON.stringify(bodyPayload) }
        );
        onProbe({
          ...v,
          symbol: v.symbol || bodyPayload.symbol,
          className: v.className || bodyPayload.className,
          methodName: v.methodName || bodyPayload.methodName,
          line: v.line || bodyPayload.line,
        });
        return;
      }
      if (kind === 'bookmark') {
        await annotate(kind, '');
        return;
      }
      edit(kind);
      setInput(
        notes.find(
          (n) =>
            n.kind === kind &&
            n.symbol === targetSymbol &&
            n.line === (useLine || 1)
        )?.text || ''
      );
    } catch (e) {
      notice(e instanceof Error ? e.message : String(e));
    }
  };
  async function annotate(kind: string, text: string) {
    const target = loc.symbol || methodId || selectedClassName;
    const existing = notes.find(
      (n) =>
        n.kind === kind &&
        n.className === selectedClassName &&
        (kind === 'rename' ? n.symbol === target : n.line === (loc.line || 1))
    );
    const remove = !!existing && (kind === 'bookmark' || !text.trim());
    if (!client.isLive) throw Error('请连接本地分析引擎后保存批注');
    setNotes(
      await client.requestJson('/api/static/annotations', {
        method: remove ? 'DELETE' : 'POST',
        body: JSON.stringify({
          className: selectedClassName,
          symbol: target,
          kind,
          line: loc.line || 1,
          text: text.trim(),
        }),
      })
    );
    onSelectClass(selectedClassName, loc.line);
    edit('');
    notice(remove ? '已移除标记' : '已保存至此 APK 的工作区');
  }
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    const targetEl = e.target as HTMLElement | null;
    if (
      document.querySelector('dialog[open]') ||
      !targetEl ||
      /INPUT|TEXTAREA|SELECT|CANVAS/.test(targetEl.tagName) ||
      targetEl.isContentEditable ||
      Boolean(targetEl.closest('.xterm'))
    ) {
      return;
    }
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      back(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key === 'Escape') {
      if (editing) {
        e.preventDefault();
        edit('');
      }
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      void action('bookmark');
    } else if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      (e.key.toLowerCase() === 'x' || e.key.toLowerCase() === 'n' || e.key === ';')
    ) {
      e.preventDefault();
      void action(
        e.key.toLowerCase() === 'x'
          ? 'usage'
          : e.key.toLowerCase() === 'n'
            ? 'rename'
            : 'comment'
      );
    }
  };
  useEffect(() => {
    if (!active) return;
    const listener = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [active]);
  function focusSymbol(s: SymbolSpan) {
    void client
      .getClassDetail(s.className)
      .then((v) =>
        jump(
          s.className,
          v.symbolSpans?.find((x) => x.target === s.target)?.line,
          s.target
        )
      )
      .catch(() => notice('当前 APK 未定义 ' + s.target));
  }
  function hit(h: SearchHit) {
    if (h.className) jump(h.className, h.line);
    else if (h.file) openFile(h.file);
    else notice(h.snippet);
  }
  const code = (lang: 'java'|'smali', d:ClassDetail) =>
    d && (
      <SyntaxCodeView
        action={<OfflineExplanation kind="class" key={d.className} subject={d.className}/>}
        language={lang}
        code={lang === 'java' ? d.javaSource : d.smaliSource}
        title={lang === 'java' ? 'Java 伪代码' : 'Smali 指令'}
        highlightLine={lang === 'java' ? loc.line || highlightLine : null}
        pcLines={lang === 'java' ? d.linePcs : undefined}
        spans={lang === 'java' ? d.symbolSpans : undefined}
        inlineFindings={
          lang === 'java'
            ? ws.findings.filter((f) => f.location.className === d.className)
            : []
        }
        onAskAiAboutFinding={onAskAiAboutFinding}
        onSymbol={focusSymbol}
        onLine={(line, s) =>
          location({ cls: d.className, line, symbol: s?.target })
        }
        onLineMenu={
          lang === 'java'
            ? (line, s, e) => {
                location({ cls: d.className, line, symbol: s?.target });
                const sel = window.getSelection()?.toString().trim() || '';
                const lineMethod = resolveMethod(line, true);
                const symLabel = s?.target || (lineMethod ? `${d.className}.${lineMethod.name}()` : d.className);
                const entries: ContextMenuEntry[] = [
                  ...(sel
                    ? [
                        {
                          id: 'copy-code-sel',
                          label: '复制选中代码',
                          icon: <Copy size={13} />,
                          shortcut: 'Ctrl+C',
                          onSelect: () => ctxMenu.copyText(sel),
                        },
                        {
                          id: 'search-code-sel',
                          label: `搜索 “${sel.length > 20 ? sel.slice(0, 20) + '…' : sel}”`,
                          icon: <Search size={13} />,
                          onSelect: () => setSearch(true),
                        },
                        { type: 'separator' as const, id: 'sep-code-sel' },
                      ]
                    : []),
                  {
                    id: 'goto-def',
                    label: '跳转到符号定义',
                    icon: <ArrowUpRight size={13} />,
                    disabled: !s && !d?.symbolSpans?.some((v) => v.target === symbol),
                    onSelect: () => {
                      const targetSpan = s || d?.symbolSpans?.find((v) => v.target === symbol);
                      if (targetSpan) focusSymbol(targetSpan);
                    },
                  },
                  {
                    id: 'copy-sym',
                    label: '复制符号名',
                    icon: <Copy size={13} />,
                    onSelect: () => ctxMenu.copyText(symLabel),
                  },
                  { type: 'separator', id: 'sep-code-nav' },
                  {
                    id: 'usage',
                    label: '查找交叉引用 (Xrefs)',
                    icon: <Search size={13} />,
                    shortcut: 'X',
                    onSelect: () => void action('usage', { line, symbol: s?.target }),
                  },
                  {
                    id: 'callers',
                    label: '查看调用者 (Callers)',
                    icon: <GitFork size={13} />,
                    onSelect: () => void action('callers', { line, symbol: s?.target }),
                  },
                  {
                    id: 'callees',
                    label: '查看被调用者 (Callees)',
                    icon: <GitFork size={13} />,
                    onSelect: () => void action('callees', { line, symbol: s?.target }),
                  },
                  {
                    id: 'cfg',
                    label: '查看控制流图 (CFG)',
                    icon: <GitBranch size={13} />,
                    onSelect: () => void action('cfg', { line, symbol: s?.target }),
                  },
                  { type: 'separator', id: 'sep-code-ann' },
                  {
                    id: 'rename',
                    label: '重命名符号',
                    icon: <Pencil size={13} />,
                    shortcut: 'N',
                    onSelect: () => void action('rename', { line, symbol: s?.target }),
                  },
                  {
                    id: 'comment',
                    label: '添加行批注',
                    icon: <MessageSquarePlus size={13} />,
                    shortcut: ';',
                    onSelect: () => void action('comment', { line, symbol: s?.target }),
                  },
                  {
                    id: 'bookmark',
                    label: '切换行书签',
                    icon: <Bookmark size={13} />,
                    shortcut: 'Ctrl+B',
                    onSelect: () => void action('bookmark', { line, symbol: s?.target }),
                  },
                  { type: 'separator', id: 'sep-code-ai' },
                  {
                    id: 'explain',
                    label: `${t('assistant')} · 解释当前方法`,
                    icon: <Sparkles size={13} />,
                    accent: true,
                    onSelect: () => void action('explain', { line, symbol: s?.target }),
                  },
                  {
                    id: 'probe', disabled:dexOnly,
                    label:
                      '生成 Frida 观测脚本' +
                      (lineMethod?.name ? ` · ${lineMethod.name}()` : ''),
                    icon: <Radio size={13} />,
                    onSelect: () => void action('probe', { line, symbol: s?.target }),
                  },
                ];
                ctxMenu.open(e, entries, `${d.className.split('.').pop() || d.className} · L${line}`);
              }
            : undefined
        }
      />
    );
  return (
    <div className="static-browser">
      <SplitPane id="static-tree" collapsed={treeHidden ? 'first' : undefined} initial={[0.24, 0.76]}>
        <ProjectTree
          ws={ws}
          notes={notes}
          navigate={jump}
          file={openFile}
          signature={() => openFile('@signature')}
          notify={notice}
          onAskAi={onAskAiPrompt}
        />
        <section className="code-workspace">
          <DockWorkbench
            handle={dock}
            area="static"
            hash={ws.sha256}
            choices={dexOnly?['java','smali','cfg','xrefs']:['java', 'smali', 'cfg', 'elf', 'xrefs', 'manifest','resource']}
            initial={[
              activeSubTab === 'code'
                ? {
                    kind:
                      settings.appearance.experience === 'expert' &&
                      settings.editor.view === 'smali'
                        ? 'smali'
                        : 'java',
                    target: selectedClassName,
                  }
                : {
                    kind: activeSubTab,
                    target: activeSubTab === 'elf' ? elf : undefined,
                  },
            ]}
            quad={[
              { kind: 'java', target: selectedClassName },
              { kind: 'smali', target: selectedClassName },
              { kind: 'cfg', target: selectedClassName },
              { kind: 'xrefs' },
            ]}
            leftActions={
              <>
                <button type="button" className="command" aria-label="项目树" title="显示或收起项目树"
                  aria-expanded={!treeHidden} onClick={() => hideTree(v => !v)}><PanelLeft size={14}/></button>
                {onReturn && <button type="button" className="command return-link" onClick={onReturn}>
                  <ArrowLeft size={14}/>{returnLabel||'返回动态分析'}
                </button>}
                <button
                  type="button"
                  aria-label="后退"
                  title="后退 (Alt+←)"
                  className="command"
                  disabled={cursor === 0}
                  onClick={() => back(-1)}
                >
                  <ArrowLeft size={14} />
                </button>
                <button
                  type="button"
                  aria-label="前进"
                  title="前进 (Alt+→)"
                  className="command"
                  disabled={cursor + 1 >= history.length}
                  onClick={() => back(1)}
                >
                  <ArrowRight size={14} />
                </button>
                <button
                  type="button"
                  className="command"
                  onClick={() => setSearch(true)}
                  title="全局代码与资源搜索 (Ctrl+Shift+F)"
                >
                  <Search size={13} />
                  全局搜索
                </button>
                <button
                  type="button"
                  className="command"
                  onClick={() => void action('usage')}
                  disabled={!d}
                  title="查找当前符号的全部引用 (X)"
                >
                  查找引用 X
                </button>
                <button
                  type="button"
                  className="command"
                  onClick={() => void action('callees')}
                  disabled={!d}
                  title="查看当前方法的调用层次树"
                >
                  <GitFork size={13} />
                  调用层次
                </button>
              </>
            }
            target={(k) =>
              k === 'resource' ? 'resources.arsc' : k === 'elf'
                ? elf || ws.nativeLibs[0]?.path
                : ['java', 'smali', 'cfg'].includes(k)
                  ? selectedClassName
                  : undefined
            }
            focus={({ kind, target }) => {
              if (target && ['java', 'smali', 'cfg'].includes(kind)) {
                focusedTarget.current = target;
                onChangeSubTab('code');
                if (target !== selectedClassName) onSelectClass(target);
              }
            }}
            renderPanel={({ kind, target }) => {
              if (kind === 'elf')
                return (
                  <Suspense fallback={<p className="empty-pane">正在打开原生库…</p>}>
                    <ElfDecompilerPanel
                      workspace={ws}
                      initialPath={target || elf}
                      onPlan={onProbe}
                      onClass={jump}
                    />
                  </Suspense>
                );
              if (kind === 'manifest')
                return (
                  <PackageDetails
                    workspace={ws}
                    activeSubTab={kind}
                    selectedElfPath={target || elf}
                    setSelectedElfPath={(p) => openFile(p)}
                  />
                );
              if (kind === 'resource') return <ResourcePanel path={target || ''} />;
              if (kind === 'xrefs')
                return (
                  <XrefsHierarchyPanel
                    mode={xrefMode}
                    targetSymbol={xrefTarget || symbol || ''}
                    loading={xrefLoading}
                    usages={usages}
                    tree={tree}
                    definedClasses={definedClasses}
                    onSwitchMode={(nextMode) =>
                      void action(nextMode, { symbol: xrefTarget || symbol })
                    }
                    onRefresh={() =>
                      void action(xrefMode, { symbol: xrefTarget || symbol })
                    }
                    onJump={(cls, line) => jump(cls, line)}
                    onAskAi={(sym) =>
                      onAskAiPrompt(
                        `请结合当前 APK 的交叉引用与调用层次树，深入分析符号 ${sym} 的调用链作用与潜在安全风险`
                      )
                    }
                  />
                );
              return (
                <PinnedCode
                  name={target || selectedClassName}
                  active={d}
                  render={(detail) =>
                    kind === 'cfg' ? (
                      <CfgGraphView
                        methodSymbol={
                          detail.className === selectedClassName ? methodId : undefined
                        }
                        classDetail={detail}
                        onJumpToLine={(l) => jump(detail.className, l)}
                        onAskAi={onAskAiPrompt}
                      />
                    ) : (
                      code(kind === 'smali' ? 'smali' : 'java', detail)
                    )
                  }
                />
              );
            }}
          />
          {editing && (
            <form
              className="workspace-toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                void annotate(editing, input).catch((e) => notice(String(e)));
              }}
            >
              <label>
                {editing === 'rename' ? '重命名符号' : '行批注'}
                <input
                  className="field-input"
                  autoFocus
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
              <button className="ui-btn sm primary">保存</button>
              <button type="button" className="ui-btn sm" onClick={() => edit('')}>
                取消
              </button>
            </form>
          )}
          {message && (
            <button
              role="status"
              className="inline-status"
              onClick={() => notice('')}
            >
              {message} ×
            </button>
          )}
        </section>
      </SplitPane>
      {search && (
        <GlobalSearchModal
          initialQuery={searchSeed}
          close={() => setSearch(false)}
          openHit={hit}
        />
      )}
    </div>
  );
}


function PinnedCode({name,active,render}:{name:string;active:ClassDetail|null;render:(d:ClassDetail)=>React.ReactNode}){
 const {client}=usePrefs();
 const [detail,setDetail]=useState<ClassDetail|null>(null),[error,setError]=useState('');
 const current=active?.className===name?active:detail?.className===name?detail:null;
 useEffect(()=>{let mounted=true;setError('');if(name && !current)void client.getClassDetail(name).then(v=>{if(mounted)setDetail(v)}).catch(e=>{if(mounted)setError(String(e))});return()=>{mounted=false}},[name,current,client]);
 return current?render(current):<p className="empty-pane">{error || (name?'正在读取源码…':'选择一个类查看源码')}</p>;
}
function ResourcePanel({path}:{path:string}){
 const {client}=usePrefs();
 const [filter,setFilter]=useState(''),[data,setData]=useState<{image?:string;text?:string;items?:Resource[]}>({});
 useEffect(()=>{let live=true;const signature=path==='@signature';
 const request=signature?client.invokeTool('apk.get_summary',{}).then(r=>({text:JSON.stringify(r.data,null,2)})):
 client.requestJson<typeof data>('/api/static/resources?'+new URLSearchParams(path==='resources.arsc'?{q:filter,limit:'500'}:{path} as Record<string,string>));
 void request.then(r=>{if(live)setData(r)}).catch(e=>{if(live)setData({text:String(e)})});return()=>{live=false}},[client,path,filter]);
 return <div className="resource-preview">{path==='resources.arsc'&&<input aria-label="筛选资源" className="field-input" value={filter} onChange={e=>setFilter(e.target.value)}/>}
 {data.items?.length===0&&<p className="empty-pane">{filter?'没有匹配的资源，请更换筛选条件。':'没有可列出的资源。也可从项目树打开具体文件。'}</p>}
 {data.image?<img src={data.image} alt={path}/>:data.items?<table><tbody>{data.items.map(r=><tr key={r.id}><td>{r.id}</td><td>{r.name}</td><td>{r.value}</td></tr>)}</tbody></table>:<SyntaxCodeView language={path.endsWith('.xml')?'xml':'json'} code={data.text||''} title={path}/>}</div>
}
