import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  Code2,
  Columns2,
  Cpu,
  FileCode,
  FileText,
  FolderArchive,
  GitBranch,
  Pencil,
  Search,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import type { ClassDetail, SecurityFinding, WorkspaceSnapshot } from '../types/protocol';
import { SyntaxCodeView } from '../components/SyntaxCodeView';
import { CfgGraphView } from '../components/CfgGraphView';

export function PackageDetails({workspace,activeSubTab,selectedElfPath,setSelectedElfPath}:{workspace:WorkspaceSnapshot;activeSubTab:string;selectedElfPath:string;setSelectedElfPath:(v:string)=>void}){
  const selectedElf=workspace.nativeLibs.find(v=>v.path===selectedElfPath)||workspace.nativeLibs[0];
  return <div className="flex flex-col h-full min-h-0">        {/* Sub-Tab 2: Manifest & Permissions */}
        {activeSubTab === 'manifest' && (
          <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-2 gap-4 p-4 overflow-hidden">
            <SyntaxCodeView
              code={workspace.manifest.xml}
              language="xml"
              title="AndroidManifest.xml · Decoded by Pure-Rust AXML Engine"
            />
            <div className="overflow-y-auto space-y-4 pr-1">
              <div className="rounded-2xl glass-panel overflow-hidden">
                <div className="px-4 py-2.5 bg-[color:var(--surface-high,#141022)] border-b border-white/[0.06] text-xs font-display font-semibold text-white">
                  四大组件暴露面矩阵 ({workspace.manifest.components.length})
                </div>
                <div className="divide-y divide-white/[0.06]">
                  {workspace.manifest.components.map((comp, idx) => (
                    <div key={`${comp.kind}:${comp.name}:${idx}`} className="p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono-code text-white truncate">{comp.name}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] uppercase font-mono-code px-2 py-0.5 rounded bg-white/[0.06] text-[#c4bbd6]">
                            {comp.kind}
                          </span>
                          <span
                            className={`text-[10px] uppercase font-mono-code px-2 py-0.5 rounded ${
                              comp.exported
                                ? 'bg-[#e63946]/18 text-[#ff7582] border border-[#e63946]/35'
                                : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {comp.exported ? 'EXPORTED' : 'INTERNAL'}
                          </span>
                        </div>
                      </div>
                      {comp.intentFilters.length > 0 && (
                        <div className="text-[11px] font-mono-code text-[#7dd3fc]">
                          Intent: {comp.intentFilters.join(' · ')}
                        </div>
                      )}
                      {comp.riskNote && (
                        <div className="flex items-center gap-1.5 text-[11px] text-orange-300">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{comp.riskNote}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl glass-panel overflow-hidden">
                <div className="px-4 py-2.5 bg-[color:var(--surface-high,#141022)] border-b border-white/[0.06] text-xs font-display font-semibold text-white">
                  声明权限清单 ({workspace.manifest.permissions.length})
                </div>
                <div className="divide-y divide-white/[0.06]">
                  {workspace.manifest.permissions.map((perm, idx) => (
                    <div key={`${perm.name}:${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-mono-code text-[#eae4f5] truncate">{perm.name}</div>
                        <div className="text-[11px] text-[#8d82a3]">{perm.reason}</div>
                      </div>
                      <span
                        className={`text-[10px] uppercase font-mono-code px-2 py-0.5 rounded shrink-0 ${
                          perm.protectionLevel === 'dangerous'
                            ? 'bg-orange-500/18 text-orange-300 border border-orange-500/35'
                            : 'bg-white/[0.06] text-[#a79db9]'
                        }`}
                      >
                        {perm.protectionLevel}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Sub-Tab 3: Native ELF (.so) */}
        {activeSubTab === 'elf' && (
          <div className="flex-1 min-h-0 overflow-y-auto megumin-atelier-bg p-5 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {workspace.nativeLibs.map((lib) => {
                const active = selectedElf?.path === lib.path;
                return (
                  <button
                    key={lib.path}
                    onClick={() => setSelectedElfPath(lib.path)}
                    className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'glass-panel-gold border-[#d9a441]/55'
                        : 'glass-panel glass-card-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono-code font-semibold text-white">{lib.name}</span>
                      <span className="text-[10px] font-mono-code px-2 py-0.5 rounded bg-[#d9a441]/18 text-[#f6d27a]">
                        {lib.abi}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#8e84a3] mt-1 font-mono-code">
                      {lib.arch} · {(lib.sizeBytes / 1024).toFixed(0)} KB · {lib.jniExports.length} JNI
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedElf && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                <div className="rounded-2xl glass-panel p-5 space-y-4">
                  <div className="flex items-center gap-2 text-sm font-display font-semibold text-white">
                    <Shield className="w-4 h-4 text-[#f6d27a]" />
                    <span>二进制安全编译防护 · {selectedElf.path}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    {[
                      { name: 'PIE', pass: selectedElf.pie, label: selectedElf.pie ? 'Enabled' : 'Disabled' },
                      { name: 'NX Stack', pass: selectedElf.nx, label: selectedElf.nx ? 'Protected' : 'Executable!' },
                      { name: 'RELRO', pass: selectedElf.relro === 'Full', label: selectedElf.relro },
                      { name: 'Stack Canary', pass: selectedElf.stackCanary, label: selectedElf.stackCanary ? 'Protected' : 'Missing' },
                    ].map((check) => (
                      <div
                        key={check.name}
                        className="p-3 rounded-xl bg-[color:var(--surface-low,#09080f)] border border-white/[0.06] flex items-center justify-between"
                      >
                        <span className="text-[#b5acc8]">{check.name}</span>
                        <span
                          className={`font-mono-code px-2 py-0.5 rounded text-[11px] ${
                            check.pass ? 'bg-emerald-500/15 text-emerald-300' : 'bg-[#e63946]/20 text-[#ff7582]'
                          }`}
                        >
                          {check.label}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-[#9288a8] mb-2">
                      DT_NEEDED 动态链接依赖
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedElf.dependencies.map((d) => (
                        <span
                          key={d}
                          className="text-[11px] font-mono-code px-2.5 py-1 rounded-lg bg-white/[0.05] text-[#d9d1ea]"
                        >
                          {d}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl glass-panel p-5 space-y-4">
                  <div>
                    <div className="text-xs font-display font-semibold text-[#f6d27a] mb-2">
                      JNI 导出符号 ({selectedElf.jniExports.length})
                    </div>
                    <div className="space-y-1.5">
                      {selectedElf.jniExports.map((sym) => (
                        <div
                          key={sym}
                          className="px-3 py-1.5 rounded-lg bg-[color:var(--surface-low,#09080f)] border border-white/[0.06] text-xs font-mono-code text-[#7dd3fc] break-all"
                        >
                          {sym}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-display font-semibold text-[#ff6b81] mb-2">
                      内嵌关键字符串
                    </div>
                    <div className="space-y-1.5">
                      {selectedElf.interestingStrings.map((s) => (
                        <div
                          key={s}
                          className="px-3 py-1.5 rounded-lg bg-[color:var(--surface-low,#09080f)] border border-white/[0.06] text-xs font-mono-code text-teal-300 break-all"
                        >
                          {s}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
</div>;
}
