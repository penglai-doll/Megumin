import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  BookOpen,
  Check,
  Clipboard,
  ClipboardCopy,
  Code2,
  Eraser,
  FileArchive,
  Flame,
  FolderOpen,
  LayoutDashboard,
  PlugZap,
  RefreshCw,
  Scissors,
  Search,
  Settings,
  Sparkles,
  SquareCheck,
  Terminal,
} from 'lucide-react';
import type { NavView } from '../types/protocol';

export type ContextMenuEntry =
  | { type: 'separator'; id: string }
  | { type: 'header'; id: string; label: string }
  | {
      type?: 'item';
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      disabled?: boolean;
      danger?: boolean;
      accent?: boolean;
      checked?: boolean;
      onSelect: () => void | Promise<void>;
    };

export interface GlobalContextActions {
  activeView: NavView;
  setActiveView: (view: NavView) => void;
  openApk: () => void;
  openPalette: () => void;
  openGlobalSearch: (initialQuery?: string) => void;
  openSettings: () => void;
  toggleAiDrawer: () => void;
  aiDrawerOpen: boolean;
  triggerExplosion: () => void;
  canExplode: boolean;
  askAi: (prompt: string) => void;
  refreshEngine: () => void;
  isLive: boolean;
}

interface MenuState {
  x: number;
  y: number;
  title?: string;
  entries: ContextMenuEntry[];
}

interface ContextMenuApi {
  open: (
    event: MouseEvent | React.MouseEvent,
    entries: ContextMenuEntry[],
    title?: string
  ) => void;
  close: () => void;
  copyText: (text: string) => Promise<void>;
}

const ContextMenuContext = createContext<ContextMenuApi>({
  open: () => {},
  close: () => {},
  copyText: async () => {},
});

const handledEvents = new WeakSet<Event>();

export function useContextMenu() {
  return useContext(ContextMenuContext);
}

export async function copyToClipboard(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fallback for restricted clipboard contexts
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
}

function isEditableElement(
  el: EventTarget | null
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    return ['text', 'search', 'url', 'email', 'password', 'tel', 'number'].includes(t);
  }
  return false;
}

function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function insertAtCursor(
  el: HTMLInputElement | HTMLTextAreaElement,
  insertText: string
) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const next = el.value.slice(0, start) + insertText + el.value.slice(end);
  setNativeInputValue(el, next);
  const caret = start + insertText.length;
  el.focus();
  try {
    el.setSelectionRange(caret, caret);
  } catch {
    // Some input types (e.g. number) disallow setSelectionRange
  }
}

const VIEW_ITEMS: { id: NavView; label: string; icon: ReactNode }[] = [
  { id: 'overview', label: 'Explosion 总览', icon: <LayoutDashboard size={13} /> },
  { id: 'dossier', label: '基础档案', icon: <FileArchive size={13} /> },
  { id: 'static', label: '静态法典 (DEX / ELF)', icon: <Code2 size={13} /> },
  { id: 'dynamic', label: '动态工作台 (投屏 / 抓包)', icon: <Activity size={13} /> },
  { id: 'plugins', label: '插件工坊', icon: <BookOpen size={13} /> },
  { id: 'mcp', label: 'AI / MCP 网关', icon: <PlugZap size={13} /> },
];

export function ContextMenuProvider({
  actions,
  children,
}: {
  actions: GlobalContextActions;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const panelRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const close = useCallback(() => {
    setMenu(null);
    setActiveIndex(-1);
  }, []);

  const open = useCallback(
    (
      event: MouseEvent | React.MouseEvent,
      entries: ContextMenuEntry[],
      title?: string
    ) => {
      const nativeEvent = 'nativeEvent' in event ? event.nativeEvent : event;
      handledEvents.add(nativeEvent);
      event.preventDefault();
      event.stopPropagation();
      setMenu({
        x: event.clientX,
        y: event.clientY,
        title,
        entries,
      });
      setPos({ left: event.clientX, top: event.clientY });
      setActiveIndex(-1);
    },
    []
  );

  // Global contextmenu interceptor: replaces default WebView2 browser menu everywhere
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (handledEvents.has(e) || e.defaultPrevented) {
        return;
      }
      e.preventDefault();

      const act = actionsRef.current;
      const target = e.target as HTMLElement | null;
      const rawSelection = window.getSelection()?.toString().trim() || '';

      // 1. Editable input / textarea context menu
      if (isEditableElement(target)) {
        const isPassword =
          target instanceof HTMLInputElement && target.type === 'password';
        const selStart = target.selectionStart ?? 0;
        const selEnd = target.selectionEnd ?? 0;
        const selected = target.value.slice(selStart, selEnd);
        const hasSelection = selEnd > selStart;
        const canEdit = !target.readOnly && !target.disabled;

        const entries: ContextMenuEntry[] = [
          {
            id: 'cut',
            label: '剪切',
            icon: <Scissors size={13} />,
            shortcut: 'Ctrl+X',
            disabled: !hasSelection || !canEdit || isPassword,
            onSelect: async () => {
              await copyToClipboard(selected);
              insertAtCursor(target, '');
            },
          },
          {
            id: 'copy',
            label: '复制',
            icon: <ClipboardCopy size={13} />,
            shortcut: 'Ctrl+C',
            disabled: !hasSelection || isPassword,
            onSelect: async () => {
              await copyToClipboard(selected);
            },
          },
          {
            id: 'paste',
            label: '粘贴',
            icon: <Clipboard size={13} />,
            shortcut: 'Ctrl+V',
            disabled: !canEdit,
            onSelect: async () => {
              try {
                const clip = await navigator.clipboard.readText();
                if (clip !== undefined) insertAtCursor(target, clip);
              } catch {
                target.focus();
                document.execCommand('paste');
              }
            },
          },
          { type: 'separator', id: 'sep-edit-1' },
          {
            id: 'select-all',
            label: '全选',
            icon: <SquareCheck size={13} />,
            shortcut: 'Ctrl+A',
            disabled: !target.value,
            onSelect: () => {
              target.focus();
              target.select();
            },
          },
          {
            id: 'clear',
            label: '清空内容',
            icon: <Eraser size={13} />,
            disabled: !canEdit || !target.value,
            danger: true,
            onSelect: () => {
              setNativeInputValue(target, '');
              target.focus();
            },
          },
        ];

        if (hasSelection && !isPassword && selected.trim().length > 0) {
          const preview =
            selected.trim().length > 26
              ? selected.trim().slice(0, 26) + '…'
              : selected.trim();
          entries.push(
            { type: 'separator', id: 'sep-edit-ai' },
            {
              id: 'search-selection',
              label: `在工程中搜索 “${preview}”`,
              icon: <Search size={13} />,
              onSelect: () => act.openGlobalSearch(selected.trim()),
            },
            {
              id: 'ask-ai-selection',
              label: '让豆之助分析选中内容',
              icon: <Sparkles size={13} />,
              accent: true,
              onSelect: () =>
                act.askAi(`请分析以下内容在当前 APK 中的含义与潜在安全影响：\n\`\`\`\n${selected.slice(0, 4000)}\n\`\`\``),
            }
          );
        }

        setMenu({ x: e.clientX, y: e.clientY, title: '文本编辑', entries });
        setPos({ left: e.clientX, top: e.clientY });
        setActiveIndex(-1);
        return;
      }

      // 2. Selected text anywhere in workspace (code, logs, AI response, dossier)
      if (rawSelection.length > 0) {
        const preview =
          rawSelection.length > 28
            ? rawSelection.slice(0, 28) + '…'
            : rawSelection;
        const entries: ContextMenuEntry[] = [
          {
            id: 'copy-selection',
            label: '复制选中文本',
            icon: <ClipboardCopy size={13} />,
            shortcut: 'Ctrl+C',
            onSelect: async () => {
              await copyToClipboard(rawSelection);
            },
          },
          {
            id: 'search-selection',
            label: `全局搜索 “${preview}”`,
            icon: <Search size={13} />,
            shortcut: 'Ctrl+Shift+F',
            onSelect: () => act.openGlobalSearch(rawSelection),
          },
          {
            id: 'ask-ai-selection',
            label: '让豆之助 AI 解释选中内容',
            icon: <Sparkles size={13} />,
            accent: true,
            onSelect: () =>
              act.askAi(
                `请详细解释并审计以下选中片段的作用、关键逻辑与安全风险：\n\`\`\`\n${rawSelection.slice(0, 6000)}\n\`\`\``
              ),
          },
          { type: 'separator', id: 'sep-sel-nav' },
          {
            id: 'open-palette',
            label: '咏唱命令栏',
            icon: <Terminal size={13} />,
            shortcut: 'Ctrl+K',
            onSelect: act.openPalette,
          },
        ];
        setMenu({ x: e.clientX, y: e.clientY, title: '选中内容', entries });
        setPos({ left: e.clientX, top: e.clientY });
        setActiveIndex(-1);
        return;
      }

      // 3. Global Workbench Context Menu (replaces default browser menu)
      const entries: ContextMenuEntry[] = [
        {
          id: 'open-apk',
          label: '导入 / 切换 APK 样本…',
          icon: <FolderOpen size={13} />,
          shortcut: 'Ctrl+O',
          onSelect: act.openApk,
        },
        {
          id: 'palette',
          label: '咏唱命令栏',
          icon: <Terminal size={13} />,
          shortcut: 'Ctrl+K',
          onSelect: act.openPalette,
        },
        {
          id: 'global-search',
          label: '全工程代码与字符串搜索',
          icon: <Search size={13} />,
          shortcut: 'Ctrl+Shift+F',
          onSelect: () => act.openGlobalSearch(),
        },
        {
          id: 'explosion',
          label: '触发 EXPLOSION 全量扫描',
          icon: <Flame size={13} />,
          accent: true,
          disabled: !act.canExplode,
          onSelect: act.triggerExplosion,
        },
        { type: 'separator', id: 'sep-views' },
        { type: 'header', id: 'hdr-views', label: '工作区视图' },
        ...VIEW_ITEMS.map((v) => ({
          id: 'view-' + v.id,
          label: v.label,
          icon: v.icon,
          checked: act.activeView === v.id,
          onSelect: () => act.setActiveView(v.id),
        })),
        { type: 'separator', id: 'sep-tools' },
        {
          id: 'toggle-ai',
          label: act.aiDrawerOpen ? '收起豆之助 AI 抽屉' : '展开豆之助 AI 抽屉',
          icon: <Sparkles size={13} />,
          onSelect: act.toggleAiDrawer,
        },
        {
          id: 'refresh-engine',
          label: act.isLive ? '刷新引擎与设备状态' : '重新连接本地分析引擎',
          icon: <RefreshCw size={13} />,
          onSelect: act.refreshEngine,
        },
        {
          id: 'settings',
          label: '偏好设置',
          icon: <Settings size={13} />,
          shortcut: 'Ctrl+,',
          onSelect: act.openSettings,
        },
      ];

      setMenu({ x: e.clientX, y: e.clientY, title: 'MEGUMIN 工作台', entries });
      setPos({ left: e.clientX, top: e.clientY });
      setActiveIndex(-1);
    };

    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  // Clamp position inside viewport after render
  useLayoutEffect(() => {
    if (!menu || !panelRef.current) return;
    const rect = panelRef.current.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const nextLeft = Math.min(Math.max(pad, menu.x), maxLeft);
    const nextTop = Math.min(Math.max(pad, menu.y), maxTop);
    setPos({ left: nextLeft, top: nextTop });
  }, [menu]);

  // Dismiss on outside click, Escape, scroll, blur, resize + keyboard navigation
  const actionableIndices = useMemo(() => {
    if (!menu) return [];
    const list: number[] = [];
    menu.entries.forEach((entry, idx) => {
      if (
        entry.type !== 'separator' &&
        entry.type !== 'header' &&
        !entry.disabled
      ) {
        list.push(idx);
      }
    });
    return list;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const onScroll = (e: Event) => {
      if (panelRef.current && panelRef.current.contains(e.target as Node)) {
        return;
      }
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (!actionableIndices.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((cur) => {
          const posIdx = actionableIndices.indexOf(cur);
          return actionableIndices[(posIdx + 1) % actionableIndices.length];
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((cur) => {
          const posIdx = actionableIndices.indexOf(cur);
          return actionableIndices[
            (posIdx - 1 + actionableIndices.length) % actionableIndices.length
          ];
        });
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveIndex(actionableIndices[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveIndex(actionableIndices[actionableIndices.length - 1]);
      } else if (e.key === 'Enter' && activeIndex >= 0) {
        e.preventDefault();
        const entry = menu.entries[activeIndex];
        if (
          entry &&
          entry.type !== 'separator' &&
          entry.type !== 'header' &&
          !entry.disabled
        ) {
          close();
          void entry.onSelect();
        }
      }
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [menu, actionableIndices, activeIndex, close]);

  const api = useMemo<ContextMenuApi>(
    () => ({ open, close, copyText: copyToClipboard }),
    [open, close]
  );

  return (
    <ContextMenuContext.Provider value={api}>
      {children}
      {menu &&
        createPortal(
          <div
            ref={panelRef}
            className="megumin-ctx-menu"
            role="menu"
            aria-label={menu.title || '上下文菜单'}
            style={{ left: pos.left, top: pos.top }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {menu.title && (
              <div className="megumin-ctx-title">{menu.title}</div>
            )}
            <div className="megumin-ctx-list">
              {menu.entries.map((entry, idx) => {
                if (entry.type === 'separator') {
                  return <div key={entry.id} className="megumin-ctx-sep" role="separator" />;
                }
                if (entry.type === 'header') {
                  return (
                    <div key={entry.id} className="megumin-ctx-header">
                      {entry.label}
                    </div>
                  );
                }
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="menuitem"
                    disabled={entry.disabled}
                    className={
                      'megumin-ctx-item' +
                      (entry.danger ? ' danger' : '') +
                      (entry.accent ? ' accent' : '') +
                      (idx === activeIndex ? ' active' : '')
                    }
                    onMouseEnter={() => {
                      if (!entry.disabled) setActiveIndex(idx);
                    }}
                    onClick={() => {
                      if (entry.disabled) return;
                      close();
                      void entry.onSelect();
                    }}
                  >
                    <span className="megumin-ctx-icon">
                      {entry.checked ? <Check size={13} /> : entry.icon}
                    </span>
                    <span className="megumin-ctx-label">{entry.label}</span>
                    {entry.shortcut && (
                      <kbd className="megumin-ctx-kbd">{entry.shortcut}</kbd>
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </ContextMenuContext.Provider>
  );
}
