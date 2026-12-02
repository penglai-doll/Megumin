import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  GitFork,
  ListFilter,
  LoaderCircle,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';

export type HierarchyNode = {
  symbol: string;
  children: HierarchyNode[];
  cycle: boolean;
  hasMore: boolean;
};

export type UsageRow = {
  kind: string;
  snippet: string;
  line: number;
  className: string;
};

export type XrefsMode = 'usage' | 'callers' | 'callees';

interface Props {
  mode: XrefsMode;
  targetSymbol: string;
  loading: boolean;
  usages: Record<string, UsageRow[]> | null;
  tree: HierarchyNode | null;
  definedClasses: Set<string>;
  onSwitchMode: (mode: XrefsMode) => void;
  onRefresh: () => void;
  onJump: (className: string, line?: number) => void;
  onAskAi?: (symbol: string) => void;
}

function parseSymbol(sym: string): {
  pkg: string;
  cls: string;
  fullClass: string;
  method?: string;
  sig?: string;
} {
  const parenIdx = sym.indexOf('(');
  const head = parenIdx >= 0 ? sym.slice(0, parenIdx) : sym;
  const sig = parenIdx >= 0 ? sym.slice(parenIdx) : undefined;
  const parts = head.split('.');
  if (sig && parts.length >= 2) {
    const method = parts[parts.length - 1];
    const fullClass = parts.slice(0, -1).join('.');
    const cls = parts[parts.length - 2];
    const pkg = parts.slice(0, -2).join('.');
    return { pkg, cls, fullClass, method, sig };
  }
  const cls = parts[parts.length - 1] || sym;
  const pkg = parts.slice(0, -1).join('.');
  return { pkg, cls, fullClass: head };
}

function usageKindMeta(kind: string): { label: string; badge: string } {
  const k = (kind || '').toLowerCase();
  if (k.includes('call') || k.includes('invoke')) return { label: 'CALL', badge: 'info' };
  if (k.includes('field') || k.includes('read') || k.includes('write')) return { label: 'FIELD', badge: 'gold' };
  if (k.includes('type') || k.includes('extends') || k.includes('impl')) return { label: 'TYPE', badge: 'purple' };
  if (k.includes('string')) return { label: 'STR', badge: 'ok' };
  return { label: (kind || 'REF').toUpperCase().slice(0, 6), badge: '' };
}

function collectNodeKeys(node: HierarchyNode | null, prefix = '0'): string[] {
  if (!node) return [];
  const out = [prefix];
  node.children.forEach((child, i) => {
    out.push(...collectNodeKeys(child, `${prefix}.${i}`));
  });
  return out;
}

function filterTree(node: HierarchyNode, needle: string): HierarchyNode | null {
  if (!needle) return node;
  const kids = node.children
    .map((c) => filterTree(c, needle))
    .filter((c): c is HierarchyNode => c !== null);
  if (node.symbol.toLowerCase().includes(needle) || kids.length > 0) {
    return { ...node, children: kids };
  }
  return null;
}

function countTreeNodes(node: HierarchyNode | null): number {
  if (!node) return 0;
  return 1 + node.children.reduce((acc, c) => acc + countTreeNodes(c), 0);
}

export function XrefsHierarchyPanel({
  mode,
  targetSymbol,
  loading,
  usages,
  tree,
  definedClasses,
  onSwitchMode,
  onRefresh,
  onJump,
  onAskAi,
}: Props) {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const needle = filter.trim().toLowerCase();

  const usageGroups = useMemo(() => {
    if (!usages) return [];
    const entries = Object.entries(usages);
    const out: { className: string; pkg: string; simple: string; rows: UsageRow[] }[] = [];
    for (const [cls, rows] of entries) {
      const matched = needle
        ? rows.filter(
            (r) =>
              cls.toLowerCase().includes(needle) ||
              r.snippet.toLowerCase().includes(needle) ||
              r.kind.toLowerCase().includes(needle)
          )
        : rows;
      if (!matched.length) continue;
      const lastDot = cls.lastIndexOf('.');
      out.push({
        className: cls,
        pkg: lastDot > 0 ? cls.slice(0, lastDot) : '',
        simple: lastDot > 0 ? cls.slice(lastDot + 1) : cls,
        rows: matched,
      });
    }
    return out.sort((a, b) => b.rows.length - a.rows.length || a.className.localeCompare(b.className));
  }, [usages, needle]);

  const totalUsageCount = useMemo(
    () => usageGroups.reduce((acc, g) => acc + g.rows.length, 0),
    [usageGroups]
  );

  const visibleTree = useMemo(() => {
    if (!tree) return null;
    return filterTree(tree, needle);
  }, [tree, needle]);

  const treeNodeCount = useMemo(() => countTreeNodes(visibleTree), [visibleTree]);

  function toggleNode(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function collapseAll() {
    if (mode === 'usage') {
      setCollapsed(new Set(usageGroups.map((g) => 'u:' + g.className)));
    } else if (visibleTree) {
      const keys = collectNodeKeys(visibleTree);
      // Keep root expanded so direct children remain visible
      setCollapsed(new Set(keys.slice(1)));
    }
  }

  function expandAll() {
    setCollapsed(new Set());
  }

  function renderTreeNode(node: HierarchyNode, pathKey: string, depth: number) {
    const parsed = parseSymbol(node.symbol);
    const hasKids = node.children.length > 0;
    const isCollapsed = collapsed.has(pathKey);
    const jumpable = definedClasses.has(parsed.fullClass);

    return (
      <div className="xref-tree-branch" key={pathKey}>
        <div
          className={`xref-tree-row ${depth === 0 ? 'is-root' : ''}`}
          style={{ paddingLeft: 8 + depth * 18 }}
        >
          {depth > 0 && <span className="xref-tree-guide" aria-hidden="true" />}
          <button
            type="button"
            className="xref-chevron raw-btn"
            disabled={!hasKids}
            aria-label={isCollapsed ? '展开子节点' : '折叠子节点'}
            onClick={() => hasKids && toggleNode(pathKey)}
          >
            {hasKids ? (
              isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />
            ) : (
              <span className="xref-leaf-dot" />
            )}
          </button>

          <button
            type="button"
            className={`xref-sym-btn raw-btn ${jumpable ? 'jumpable' : ''}`}
            title={jumpable ? `点击跳转到 ${parsed.fullClass}` : node.symbol}
            onClick={() => jumpable && onJump(parsed.fullClass)}
          >
            {parsed.pkg && <span className="xref-pkg">{parsed.pkg}.</span>}
            <span className="xref-cls">{parsed.cls}</span>
            {parsed.method && (
              <>
                <span className="xref-dot">.</span>
                <span className="xref-method">{parsed.method}</span>
              </>
            )}
            {parsed.sig && <span className="xref-sig">{parsed.sig}</span>}
          </button>

          <div className="xref-row-tags">
            {hasKids && (
              <span className="ui-badge">{node.children.length}</span>
            )}
            {node.cycle && (
              <span className="ui-badge warn" title="存在递归调用环">
                递归 ↻
              </span>
            )}
            {node.hasMore && (
              <span className="ui-badge info" title="已达到当前展开深度上限">
                更多…
              </span>
            )}
            {jumpable && (
              <button
                type="button"
                className="xref-jump-icon raw-btn"
                title={`打开 ${parsed.fullClass}`}
                onClick={() => onJump(parsed.fullClass)}
              >
                <ArrowUpRight size={12} />
              </button>
            )}
          </div>
        </div>

        {hasKids && !isCollapsed && (
          <div className="xref-tree-children">
            {node.children.map((child, idx) =>
              renderTreeNode(child, `${pathKey}.${idx}`, depth + 1)
            )}
          </div>
        )}
      </div>
    );
  }

  const parsedTarget = targetSymbol ? parseSymbol(targetSymbol) : null;

  return (
    <section className="xref-panel" aria-label="交叉引用与调用层次">
      {/* Top Compact Toolbar */}
      <div className="d-bar">
        <div className="seg-tabs compact" role="tablist" aria-label="引用分析模式">
          {(
            [
              ['usage', '全部引用'],
              ['callers', '调用者 Callers'],
              ['callees', '被调用者 Callees'],
            ] as [XrefsMode, string][]
          ).map(([id, label]) => (
            <button
              type="button"
              role="tab"
              key={id}
              aria-pressed={mode === id}
              onClick={() => onSwitchMode(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <label className="ui-search-wrap" style={{ flex: 1, minWidth: 130, maxWidth: 260, height: 25 }}>
          <ListFilter size={12} />
          <input
            aria-label="筛选引用或调用节点"
            placeholder="过滤类名、方法或片段…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5 }}>
          <span className="ui-badge gold">
            {mode === 'usage'
              ? `${totalUsageCount} 处 / ${usageGroups.length} 类`
              : `${treeNodeCount} 节点`}
          </span>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="全部展开"
            aria-label="全部展开"
            onClick={expandAll}
          >
            <ChevronsUpDown size={13} />
          </button>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="全部折叠"
            aria-label="全部折叠"
            onClick={collapseAll}
          >
            <ChevronsDownUp size={13} />
          </button>
          <button
            type="button"
            className="ui-btn sm icon-only"
            title="重新查询当前符号"
            aria-label="刷新引用"
            disabled={loading || !targetSymbol}
            onClick={onRefresh}
          >
            <RefreshCw size={13} className={loading ? 'spin-icon' : ''} />
          </button>
          {onAskAi && targetSymbol && (
            <button
              type="button"
              className="ui-btn sm purple"
              onClick={() => onAskAi(targetSymbol)}
              title="让豆之助结合调用链分析该符号"
            >
              <Sparkles size={12} /> 解读调用链
            </button>
          )}
        </div>
      </div>

      {/* Target Symbol Breadcrumb Strip */}
      {parsedTarget && (
        <div className="xref-target-bar">
          <GitFork size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ color: 'var(--dim)', flexShrink: 0 }}>目标符号</span>
          <code className="xref-target-code" title={targetSymbol}>
            {parsedTarget.pkg ? `${parsedTarget.pkg}.` : ''}
            <b>{parsedTarget.cls}</b>
            {parsedTarget.method ? `.${parsedTarget.method}` : ''}
            {parsedTarget.sig ? parsedTarget.sig : ''}
          </code>
        </div>
      )}

      {/* Content Area */}
      <div className="xref-body">
        {loading ? (
          <div className="ui-empty">
            <div className="ui-empty-icon">
              <LoaderCircle size={20} className="spin-icon" />
            </div>
            <strong>正在检索交叉引用与调用图…</strong>
            <p>正在扫描 APK 全量 DEX 字节码指令与方法调用关系。</p>
          </div>
        ) : mode === 'usage' ? (
          usageGroups.length > 0 ? (
            <div className="xref-usage-list">
              {usageGroups.map((group) => {
                const gKey = 'u:' + group.className;
                const isCollapsed = collapsed.has(gKey);
                return (
                  <div className="xref-group-card" key={group.className}>
                    <button
                      type="button"
                      className="xref-group-head raw-btn"
                      onClick={() => toggleNode(gKey)}
                    >
                      {isCollapsed ? (
                        <ChevronRight size={13} style={{ color: 'var(--dim)' }} />
                      ) : (
                        <ChevronDown size={13} style={{ color: 'var(--accent)' }} />
                      )}
                      <span className="xref-group-title" title={group.className}>
                        {group.pkg && <span className="xref-pkg">{group.pkg}.</span>}
                        <span className="xref-cls">{group.simple}</span>
                      </span>
                      <span className="ui-badge">{group.rows.length}</span>
                    </button>

                    {!isCollapsed && (
                      <div className="xref-group-rows">
                        {group.rows.map((row, i) => {
                          const km = usageKindMeta(row.kind);
                          return (
                            <button
                              type="button"
                              key={`${row.line}-${i}`}
                              className="xref-usage-row raw-btn"
                              onClick={() => onJump(group.className, row.line)}
                            >
                              <span className="xref-line-pill">L{row.line}</span>
                              <span className={`ui-badge ${km.badge}`}>{km.label}</span>
                              <code className="xref-snippet">{row.snippet.trim()}</code>
                              <ArrowUpRight size={12} className="xref-row-arrow" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="ui-empty">
              <div className="ui-empty-icon">
                <Search size={20} />
              </div>
              <strong>{usages ? '未找到匹配的引用记录' : '尚未发起引用查询'}</strong>
              <p>
                {usages
                  ? needle
                    ? '尝试清空上方过滤关键词以查看全部引用结果。'
                    : '该符号在当前 APK 的 DEX 字节码中暂无直接调用或字段引用，可尝试切换“调用者 / 被调用者”。'
                  : '在 Java 代码中选中任意类、方法或字段后按 X 键，或点击工具栏“查找引用”即可查看所有引用位置。'}
              </p>
            </div>
          )
        ) : visibleTree ? (
          <div className="xref-tree-wrap">{renderTreeNode(visibleTree, '0', 0)}</div>
        ) : (
          <div className="ui-empty">
            <div className="ui-empty-icon">
              <GitFork size={20} />
            </div>
            <strong>{tree ? '无匹配的调用链节点' : '尚未生成调用层次树'}</strong>
            <p>
              {tree
                ? '当前过滤词未命中任何节点，请清空过滤框重试。'
                : '在源码中定位到任意方法，点击工具栏“调用层次”或右键菜单即可展开完整上下游调用树。'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
