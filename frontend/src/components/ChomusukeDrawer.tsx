import {usePrefs} from '../settings';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Loader2,
  Send,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { AiChatMessage, AiConfig } from '../types/protocol';

interface ChomusukeDrawerProps {
  open: boolean;
  onClose: () => void;
  messages: AiChatMessage[];
  aiConfig: AiConfig;
  activeClass?: string;
  sending: boolean;
  onSend: (prompt: string) => void;
  onJumpToClass: (className: string, line?: number) => void;
  onOpenSettings: () => void;
}

const QUICK_PROMPTS = [
  { label: '检查加密调用', prompt: '根据当前 APK 的实际引用解释加密调用与风险' },
  { label: '审计导出组件与 WebView', prompt: '审计 AndroidManifest 导出组件与 DeepLink WebView 风险' },
  { label: '生成优先修复方案', prompt: '结合分析报告生成按优先级排序的修复建议' },
];

export const ChomusukeDrawer: React.FC<ChomusukeDrawerProps> = ({
  open,
  onClose,
  messages,
  aiConfig,
  activeClass,
  sending,
  onSend,
  onJumpToClass,
  onOpenSettings,
}) => {
  const {t,settings}=usePrefs();
  const [input, setInput] = useState('');
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  if (!open) return null;

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim() || sending) return;
    onSend(input.trim());
    setInput('');
  };

  return (
    <aside className="w-full min-w-0 h-full bg-[color:var(--surface-low,#0b0913)]/95 backdrop-blur-xl border-l border-white/[0.08] flex flex-col shadow-[-12px_0_40px_rgba(0,0,0,0.65)]">
      {/* Luxury Familiar Header with Bespoke Chomusuke Artwork */}
      <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between shrink-0 bg-gradient-to-r from-[#161026] via-[#110d1e] to-[#170e1c]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            <img
              src="./assets/chomusuke-avatar.jpg"
              alt="Chomusuke Familiar"
              className="w-10 h-10 rounded-xl object-cover border border-[#d9a441]/50 shadow-[0_0_18px_rgba(157,107,255,0.45)]"
            />
            <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#110d1e]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[13.5px] font-arcane font-bold tracking-wider text-white">
                {t('assistant')}
              </span>
              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[#9d6bff]/20 text-[#d4bcff] border border-[#9d6bff]/40 font-mono-code">
                分析助手
              </span>
            </div>
            <button
              onClick={onOpenSettings}
              className="text-[10.5px] text-[#9b91b0] hover:text-[#f6d27a] transition-colors truncate block cursor-pointer mt-0.5"
            >
              {aiConfig.model} · {aiConfig.hasApiKey ? '在线模型' : '本地规则'}
            </button>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg text-[#8d82a3] hover:text-white hover:bg-white/[0.07] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Active Code Context Strip */}
      {activeClass && (
        <div className="px-4 py-1.5 bg-[color:var(--surface-high,#130f22)] border-b border-white/[0.06] flex items-center justify-between text-[11px]">
          <span className="text-[#857b9e]">聚焦符号</span>
          <span className="font-mono-code text-[#f6d27a] truncate max-w-[260px]" title={activeClass}>
            {activeClass.split('.').slice(-2).join('.')}
          </span>
        </div>
      )}

      {/* Conversation & Tool-Calling Feed */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            {msg.role === 'user' ? (
              <div className="max-w-[88%] rounded-2xl rounded-tr-sm px-3.5 py-2.5 bg-gradient-to-br from-[#e63946]/28 to-[#b11728]/24 border border-[#e63946]/45 text-[12.5px] text-white leading-relaxed shadow-md">
                {msg.content}
              </div>
            ) : (
              <div className="w-full space-y-2">
                {msg.toolCalls && msg.toolCalls.length > 0 && (
                  <div className="space-y-1.5 pl-2 border-l border-[#9d6bff]/35">
                    {msg.toolCalls.map((tc) => {
                      const isExpanded = Boolean(expandedTools[tc.id]);
                      return (
                        <div
                          key={tc.id}
                          className="rounded-xl bg-[color:var(--surface-high,#130f22)]/90 border border-[#9d6bff]/28 overflow-hidden text-[11px]"
                        >
                          <div className="flex items-center justify-between px-2.5 py-1.5 gap-2">
                            <button
                              onClick={() =>
                                setExpandedTools((prev) => ({ ...prev, [tc.id]: !prev[tc.id] }))
                              }
                              className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3 h-3 text-[#c8adff] shrink-0" />
                              ) : (
                                <ChevronRight className="w-3 h-3 text-[#c8adff] shrink-0" />
                              )}
                              <Wrench className="w-3 h-3 text-[#f6d27a] shrink-0" />
                              <span className="font-mono-code text-[#f0e7ff] truncate">{tc.toolId}</span>
                              <span className="text-[#7f7596] shrink-0 tabular-nums">{tc.durationMs}ms</span>
                            </button>
                            {tc.jumpClass && (
                              <button
                                onClick={() => onJumpToClass(tc.jumpClass!, tc.jumpLine)}
                                className="flex items-center gap-0.5 text-[10px] text-[#ff6b81] hover:text-[#f6d27a] shrink-0 cursor-pointer"
                              >
                                <span>Jump</span>
                                <ArrowUpRight className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          <div className="px-2.5 pb-1.5 text-[#9c92b0] truncate">{tc.summary}</div>
                          {isExpanded && (
                            <pre className="px-2.5 py-2 bg-[color:var(--surface-low,#08070d)] border-t border-white/[0.06] text-[10.5px] font-mono-code text-[#c9c0dc] overflow-x-auto m-0">
                              {JSON.stringify(tc.args, null, 2)}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="rounded-xl rounded-tl-sm px-3.5 py-2.5 glass-panel text-[12.5px] text-[#eee9f7] leading-relaxed whitespace-pre-wrap">
                  {msg.content}
                </div>
                <div className="flex items-center gap-2 text-[10px] text-[#6d6480] px-1 font-mono-code">
                  <span>{msg.model || t('assistant')}</span>
                  <span>·</span>
                  <span>{msg.timestamp}</span>
                </div>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-xs text-[#c8adff] px-2 py-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#f6d27a]" />
            <span>{t('assistant')}正在检索…</span>
          </div>
        )}
      </div>

      {/* Quick Analysis Prompts */}
      <div className="px-3.5 py-2 border-t border-white/[0.06] flex flex-wrap gap-1.5 bg-[color:var(--surface-high,#0e0b18)]">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q.label}
            disabled={sending}
            onClick={() => onSend(q.prompt)}
            className="text-[11px] px-2.5 py-1 rounded-full bg-white/[0.035] hover:bg-[#9d6bff]/20 border border-white/[0.08] hover:border-[#d9a441]/45 text-[#cbc2de] hover:text-white transition-colors flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-2.5 h-2.5 text-[#f6d27a]" />
            <span>{q.label}</span>
          </button>
        ))}
      </div>

      {/* Input Composer */}
      <form onSubmit={submit} className="p-3 border-t border-white/[0.08] bg-[color:var(--surface-low,#090710)]">
        <div className="flex items-end gap-2 bg-[color:var(--surface-high,#141022)] border border-white/[0.1] focus-within:border-[#d9a441]/60 rounded-xl px-3 py-2 transition-colors">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={'向'+t('assistant')+'提问…'}
            className="flex-1 bg-transparent text-[12.5px] text-white placeholder-[#6d6482] outline-none resize-none leading-snug"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="p-2 rounded-lg bg-gradient-to-br from-[#9d6bff] to-[#7c3aed] hover:brightness-110 disabled:opacity-35 text-white transition-all shrink-0 cursor-pointer shadow-lg"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>
    </aside>
  );
};
