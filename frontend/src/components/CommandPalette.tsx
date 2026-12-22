import {usePrefs} from '../settings';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  Flame,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { SecurityFinding, ToolDescriptor, WorkspaceSnapshot } from '../types/protocol';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  workspace: WorkspaceSnapshot;
  tools: ToolDescriptor[];
  onJumpToClass: (className: string, line?: number) => void;
  onTriggerExplosion: () => void;
  onRunTool: (tool: ToolDescriptor) => void;
  onAskAi: (prompt: string) => void;
}

interface PaletteEntry {
  id: string;
  group: 'Action' | 'Class' | 'Finding' | 'String' | 'Harness Tool';
  title: string;
  subtitle: string;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  workspace,
  tools,
  onJumpToClass,
  onTriggerExplosion,
  onRunTool,
  onAskAi,
}) => {
  const {t,settings}=usePrefs();
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIdx(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {clearTimeout(timer); window.removeEventListener('keydown', onKey);};
  }, [open, onClose]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [
      {
        id: 'act_explosion',
        group: 'Action',
        title: t('analyze'),
        subtitle: 'Run 6-stage Rust static + audit + AI synthesis DAG',
        onSelect: () => {
          onClose();
          onTriggerExplosion();
        },
      },
      {
        id: 'act_ai_triage',
        group: 'Action',
        title: t('assistant')+' · 安全评估',
        subtitle: 'Launch multi-tool AI audit on current APK workspace',
        onSelect: () => {
          onClose();
          onAskAi('请对当前 APK 进行全面安全评估并给出优先修复清单');
        },
      },
    ];

    for (const cls of workspace.classes) {
      list.push({
        id: `cls_${cls.className}`,
        group: 'Class',
        title: cls.simpleName,
        subtitle: `${cls.packageName} · ${cls.dexFile} (${cls.methodCount} methods)`,
        onSelect: () => {
          onClose();
          onJumpToClass(cls.className);
        },
      });
    }

    for (const f of workspace.findings) {
      list.push({
        id: `fnd_${f.id}`,
        group: 'Finding',
        title: `[${f.severity.toUpperCase()}] ${f.title}`,
        subtitle: `${f.ruleId} · ${f.location.className || f.location.file}`,
        onSelect: () => {
          onClose();
          if (f.location.className) {
            onJumpToClass(f.location.className, f.location.line);
          }
        },
      });
    }

    for (const s of workspace.strings) {
      list.push({
        id: `str_${s.className}_${s.line}_${s.value}`,
        group: 'String',
        title: s.value,
        subtitle: `${s.className}.${s.methodName}() :L${s.line}`,
        onSelect: () => {
          onClose();
          onJumpToClass(s.className, s.line);
        },
      });
    }

    for (const t of tools) {
      list.push({
        id: `tool_${t.id}`,
        group: 'Harness Tool',
        title: t.id,
        subtitle: `${t.name} · ${t.description}`,
        onSelect: () => {
          onClose();
          onRunTool(t);
        },
      });
    }

    if (!query.trim()) return list.slice(0, 14);
    const q = query.toLowerCase();
    return list
      .filter((e) => e.title.toLowerCase().includes(q) || e.subtitle.toLowerCase().includes(q))
      .slice(0, 16);
  }, [t, workspace, tools, query, onClose, onJumpToClass, onTriggerExplosion, onRunTool, onAskAi]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const iconForGroup = (group: PaletteEntry['group']) => {
    switch (group) {
      case 'Action':
        return <Flame className="w-3.5 h-3.5 text-[#ff5263]" />;
      case 'Class':
        return <Code2 className="w-3.5 h-3.5 text-[#fcd34d]" />;
      case 'Finding':
        return <AlertTriangle className="w-3.5 h-3.5 text-orange-400" />;
      case 'String':
        return <Terminal className="w-3.5 h-3.5 text-emerald-400" />;
      case 'Harness Tool':
        return <Wrench className="w-3.5 h-3.5 text-[#b794ff]" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="command-dialog w-full max-w-2xl bg-[color:var(--surface-high,#13101d)] border border-[#e63946]/35 rounded-xl shadow-[0_24px_80px_rgba(0,0,0,0.85)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-white/[0.08]">
          <Search className="w-4 h-4 text-[#ff5263] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(entries.length - 1, i + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              }
              if (e.key === 'Enter' && entries[selectedIdx]) {
                entries[selectedIdx].onSelect();
              }
            }}
            placeholder={t('command')}
            className="flex-1 bg-transparent text-sm text-white placeholder-[#766c8a] outline-none"
          />
          <button
            onClick={onClose}
            className="p-1 rounded text-[#8a809e] hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[54vh] overflow-y-auto py-1.5">
          {entries.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-[#7e7592]">
              <Sparkles className="w-5 h-5 mx-auto mb-2 text-[#e63946]/60" />
              未找到匹配条目，试试搜索 `VaultCipher`、`AES/ECB` 或 `dex.`
            </div>
          ) : (
            entries.map((item, idx) => (
              <button
                key={item.id}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={item.onSelect}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors cursor-pointer ${
                  idx === selectedIdx
                    ? 'bg-[#e63946]/15 border-l-2 border-[#e63946]'
                    : 'border-l-2 border-transparent hover:bg-white/[0.03]'
                }`}
              >
                <div className="w-7 h-7 rounded-md bg-white/[0.04] border border-white/[0.07] flex items-center justify-center shrink-0">
                  {iconForGroup(item.group)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[#f4f1f8] truncate font-mono-code">
                    {item.title}
                  </div>
                  <div className="text-[11px] text-[#8f85a3] truncate">{item.subtitle}</div>
                </div>
                <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-white/[0.05] text-[#a49bb6] shrink-0">
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 bg-[color:var(--surface-low,#0d0b14)] border-t border-white/[0.06] text-[11px] text-[#786f8c]">
          <div className="flex items-center gap-3">
            <span>↑↓ 导航</span>
            <span>Enter 执行</span>
            <span>Esc 关闭</span>
          </div>
          <span className="text-[#fcd34d]/80 font-mono-code">Chant Bar · Megumin Harness</span>
        </div>
      </div>
    </div>
  );
};
