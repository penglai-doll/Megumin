import {term} from '../i18n/terms';
import {ExplosionMagicCircle} from '../components/Icons';
import {usePrefs} from '../settings';
import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cpu,
  FileCode2,
  Flame,
  KeyRound,
  Layers,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { ExplosionReport, SecurityFinding, WorkspaceSnapshot } from '../types/protocol';
import { SEVERITY_STYLES } from '../components/Icons';
import { AttackRadarChart, RiskDialGauge } from '../components/AttackRadarChart';

interface OverviewViewProps {
  workspace: WorkspaceSnapshot;
  explosionCasting: boolean;
  liveStages: ExplosionReport['stages'] | null;
  liveMana: number;
  onCastExplosion: () => void;
  onOpenApk: () => void;
  onJumpToFinding: (finding: SecurityFinding) => void;
  onAskAiAboutFinding: (finding: SecurityFinding) => void;
  onOpenStaticTab: (subtab: 'code' | 'manifest' | 'elf') => void;
  onOpenDynamic?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  workspace,
  explosionCasting,
  liveStages,
  liveMana,
  onCastExplosion,
  onOpenApk,
  onJumpToFinding,
  onAskAiAboutFinding,
  onOpenStaticTab,
  onOpenDynamic,
}) => {
  const {t,settings,client}=usePrefs();
  const simple = settings.appearance.experience === 'simple';
  const report = workspace.explosion;
  const stages = liveStages || report?.stages || [];
  const riskScore = report?.riskScore ?? 0;
  const mana = explosionCasting ? liveMana : report ? report.manaRemaining : 100;

  if (!workspace.id) return <div className="h-full overflow-auto megumin-atelier-bg p-6"><section className="welcome-apk">
    <img className="welcome-art" src="./assets/megumin-hero-art.jpg" alt="" /><div className="welcome-content"><h1>{settings.appearance.chuunibyou?'开启新的魔导档案':'打开 APK 或 DEX'}</h1>
    <p>导入安装包查看清单、源码和签名。也可以从示例开始，试着找到一条请求的返回内容。</p>
    <div className="welcome-actions">
      <button className="command primary" onClick={onOpenApk}><FileCode2 size={17}/>选择 APK 或 DEX 文件</button>
      {client.isTauriDesktop && client.isLive && <button className="command" onClick={() => location.search = '?sample'}>体验请求示例</button>}
      <button className="command" onClick={onOpenDynamic}>进入动态分析</button>
    </div></div></section></div>;
  return (
    <div className="h-full overflow-y-auto megumin-atelier-bg p-6 space-y-6">
      {/* CINEMATIC ILLUSTRATED EXPLOSION HERO STAGE */}
      <section className="overview-hero relative rounded-2xl overflow-hidden border border-[#d9a441]/30 shadow-[0_28px_80px_-24px_rgba(0,0,0,0.95),0_0_50px_-24px_rgba(230,57,70,0.45)] bg-[color:var(--surface-low,#08070d)]">
        {/* Right-anchored Bespoke Megumin Arch-Wizard Artwork */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src="./assets/megumin-hero-art.jpg"
            alt=""
            className="w-full h-full object-cover object-right opacity-80 select-none"
          />
          {/* Silky Obsidian Editorial Gradient Mask for razor-sharp typography legibility */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(90deg, rgba(7,6,11,0.98) 0%, rgba(9,7,14,0.94) 44%, rgba(12,9,18,0.62) 68%, rgba(12,9,18,0.28) 100%)',
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(8,7,13,0.15) 0%, rgba(8,7,13,0.0) 45%, rgba(8,7,13,0.96) 100%)',
            }}
          />

          {/* Subtle Drifting Ember Particles while casting */}
          {settings.appearance.chuunibyou && explosionCasting && (
            <div className="absolute inset-0">
              {[14, 28, 42, 62, 74, 86].map((left, i) => (
                <span
                  key={left}
                  style={{ left: `${left}%`, bottom: `${12 + (i % 3) * 14}%`, animationDelay: `${i * 0.45}s` }}
                  className="absolute w-1.5 h-1.5 rounded-full bg-[#f6d27a] shadow-[0_0_12px_#ff3b5c] animate-ember"
                />
              ))}
            </div>
          )}
        </div>

        {/* Hero Foreground Content */}
        <div className="hero-foreground relative z-10 p-6 lg:p-7">
          <div className="flex items-start sm:items-center gap-5 min-w-0 max-w-3xl">
            {/* Luxury Rotating Arcane Astrolabe Sigil (pure black composited with screen blend!) */}
            <div className="sigil-wrap relative w-[108px] h-[108px] shrink-0 hidden sm:flex items-center justify-center">
              {settings.appearance.chuunibyou && explosionCasting && (
                <div className="absolute inset-0 rounded-full border-2 border-[#f6d27a]/70 animate-shockwave" />
              )}
              <img
                src="./assets/arcane-sigil.jpg"
                alt=""
                className={`w-[108px] h-[108px] rounded-full object-contain mix-blend-screen select-none ${
                  explosionCasting ? 'animate-spin-fast animate-pulse-ember' : 'animate-spin-slow'
                }`}
              />
              <ExplosionMagicCircle size={96} className="day-sigil" />
            </div>

            <div className="min-w-0 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10.5px] font-mono-code uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-[#e63946]/22 text-[#ff8694] border border-[#e63946]/45 backdrop-blur-md">
                  {workspace.summary.packageName}
                </span>
                <span className="text-[10.5px] font-mono-code text-[#f6d27a] bg-[#d9a441]/15 border border-[#d9a441]/35 px-2.5 py-0.5 rounded-full backdrop-blur-md">
                  v{workspace.summary.versionName} · API {workspace.summary.minSdk}–{workspace.summary.targetSdk}
                </span>
                <span className="text-[10.5px] font-mono-code text-[#b4abc8] bg-black/45 px-2 py-0.5 rounded-full border border-white/[0.08]">
                  {formatBytes(workspace.fileSizeBytes)}
                </span>
              </div>

              <div>
                <div className="text-[10px] font-arcane tracking-[0.26em] text-[#d9a441] uppercase">
                  {settings.appearance.chuunibyou?'红魔解析工坊':'APK 分析工作区'}
                </div>
                <h1 className="text-2xl sm:text-[28px] font-display font-bold tracking-tight text-white mt-0.5 truncate">
                  {workspace.summary.appName}{' '}
                  <span className="text-sm font-normal text-[#9e94b4] font-mono-code">
                    / {workspace.fileName}
                  </span>
                </h1>
              </div>

              <p className="text-[13px] text-[#d2cae3] leading-relaxed max-w-2xl">
                {explosionCasting
                  ? t('analyzing')
                  : report?.executiveSummary ||
                    (workspace.id?'运行全量分析以查看组件、代码、原生库与审计发现。':'打开 APK 文件，查看清单、反编译代码和审计结果。')}
              </p>

              {report?.dynamicTriage&&<details className="runtime-summary"><summary>快速动态采样 · {term(report.dynamicTriage.status)} · {report.dynamicTriage.summary}</summary>{report.dynamicTriage.hosts?.length?<p>观测主机　{report.dynamicTriage.hosts.join('、')}</p>:null}{report.dynamicTriage.algorithms?.length?<p>算法标识　{report.dynamicTriage.algorithms.join('、')}</p>:null}{report.dynamicTriage.notes.map((n,i)=><p key={i}>{n}</p>)}</details>}
              {/* Mana Bar & Execution Telemetry */}
              <div className="flex flex-wrap items-center gap-5 pt-1">
                <div className="flex items-center gap-2.5">
                  <span className="text-[10.5px] font-arcane tracking-widest text-[#f6d27a]">{t('progress')}</span>
                  <div className="w-32 h-2 rounded-full bg-black/60 overflow-hidden border border-[#d9a441]/30">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#b11728] via-[#e63946] to-[#f6d27a] transition-all duration-300"
                      style={{ width: `${settings.appearance.chuunibyou?mana:100-mana}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-mono-code text-[#cfc6e0] tabular-nums">
                    {mana===0?t('done'):settings.appearance.chuunibyou?mana+' MP':(100-mana)+'%'}
                  </span>
                </div>

                {report && (
                  <div className="flex items-center gap-1.5 text-[11px] font-mono-code text-[#c5bdd8] tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-[#f6d27a]" />
                    <span>耗时 {(report.totalDurationMs / 1000).toFixed(2)}s</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Swiss-Watch Risk Dial + EXPLOSION CTA */}
          <div className="hero-actions">
            <RiskDialGauge score={riskScore} level={report?.riskLevel || 'ready'} />

            <button
              onClick={onCastExplosion}
              disabled={explosionCasting || !workspace.id}
              className="explosion-btn px-6 py-4 rounded-xl text-white font-arcane font-bold tracking-[0.14em] flex flex-col items-center justify-center gap-1 min-w-[178px] cursor-pointer disabled:opacity-75"
            >
              <div className="flex items-center gap-2 text-[15px]">
                {explosionCasting ? (
                  <Loader2 className="w-5 h-5 animate-spin text-[#fef3c7]" />
                ) : (
                  <Flame className="w-5 h-5 text-[#fef3c7]" />
                )}
                <span>{t(explosionCasting?'analyzing':'analyze')}</span>
              </div>
              <span className="font-sans text-[10.5px] font-medium text-white/90 tracking-normal">
                {settings.appearance.chuunibyou?'一键爆裂全链路分析':'清单 · 代码 · 原生库'}
              </span>
            </button>
            {onOpenDynamic && workspace.id && (
              <button
                type="button"
                onClick={onOpenDynamic}
                className="px-4 py-2 rounded-xl text-[12px] font-medium text-[#f6d27a] bg-[#d9a441]/14 hover:bg-[#d9a441]/24 border border-[#d9a441]/40 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>进入动态分析</span>
              </button>
            )}
          </div>
        </div>

        {/* 6-Stage Parallel DAG Pipeline Bar */}
        {settings.appearance.experience === 'expert' && stages.length > 0 && (
          <div className="relative z-10 px-6 pb-5 pt-4 border-t border-white/[0.08] bg-[color:var(--surface-low,#08070e)]/75 backdrop-blur-md">
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10.5px] font-mono-code uppercase tracking-widest text-[#f6d27a] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#ff4760]" />
                {t('pipeline')}
              </span>
              <span className="text-[11px] font-mono-code text-[#8f85a6]">
                {settings.appearance.chuunibyou?'Unseal → Manifest / DEX / ELF → Chomusuke':'解包 → 清单 / DEX / ELF → 审计 → 汇总'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5">
              {stages.map((stage, i) => (
                <div
                  key={stage.id}
                  className={`relative rounded-xl p-3 border transition-all ${
                    stage.status === 'running'
                      ? 'bg-[#e63946]/18 border-[#ff4760]/70 shadow-[0_0_24px_-6px_rgba(230,57,70,0.8)]'
                      : stage.status === 'completed'
                      ? 'bg-[color:var(--surface-high,#120f1e)]/85 border-[#d9a441]/22 hover:border-[#d9a441]/45'
                      : 'bg-[color:var(--surface-low,#0b0913)]/70 border-white/[0.05] opacity-55'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="text-[10px] font-mono-code text-[#d9a441]">阶段 {i + 1}</span>
                    {stage.status === 'completed' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : stage.status === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 text-[#f6d27a] animate-spin" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-white/15" />
                    )}
                  </div>
                  <div className="text-xs font-semibold text-white truncate">{stage.name}</div>
                  <div className="text-[10.5px] text-[#9b91b0] truncate mt-0.5">{settings.appearance.chuunibyou?stage.chant:term(stage.status)}</div>
                  <div className="mt-2 pt-1.5 border-t border-white/[0.06] flex items-center justify-between text-[10px] font-mono-code">
                    <span className="text-[#786e8e] truncate max-w-[105px]">
                      {stage.pluginId.replace('plugin.', '')}
                    </span>
                    <span className="text-[#f6d27a] tabular-nums">
                      {stage.durationMs ? `${stage.durationMs}ms` : '—'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Luxury Refractive Telemetry Metric Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          onClick={() => onOpenStaticTab('code')}
          className="text-left rounded-2xl glass-panel glass-card-hover p-4 cursor-pointer"
        >
          <div className="flex items-center justify-between text-[#a49bb8] text-xs mb-2.5">
            <span className="font-medium">DEX 字节码索引</span>
            <div className="w-7 h-7 rounded-lg bg-[#d9a441]/14 border border-[#d9a441]/30 flex items-center justify-center">
              <FileCode2 className="w-3.5 h-3.5 text-[#f6d27a]" />
            </div>
          </div>
          <div className="text-2xl font-display font-bold text-white tabular-nums">
            {workspace.summary.classCount.toLocaleString()}{' '}
            <span className="text-xs font-normal text-[#8e84a3]">个类</span>
          </div>
          <div className="text-[11px] font-mono-code text-[#807698] mt-1">
            {workspace.summary.dexCount} DEX · {workspace.summary.methodCount.toLocaleString()} 个方法
          </div>
        </button>

        <button
          onClick={() => onOpenStaticTab('elf')}
          className="text-left rounded-2xl glass-panel glass-card-hover p-4 cursor-pointer"
        >
          <div className="flex items-center justify-between text-[#a49bb8] text-xs mb-2.5">
            <span className="font-medium">原生库 ELF (.so)</span>
            <div className="w-7 h-7 rounded-lg bg-[#e63946]/15 border border-[#e63946]/35 flex items-center justify-center">
              <Cpu className="w-3.5 h-3.5 text-[#ff5c77]" />
            </div>
          </div>
          <div className="text-2xl font-display font-bold text-white tabular-nums">
            {workspace.nativeLibs.length}{' '}
            <span className="text-xs font-normal text-[#8e84a3]">个原生库</span>
          </div>
          <div className="text-[11px] font-mono-code text-[#807698] mt-1">
            {workspace.nativeLibs.reduce((acc, l) => acc + l.jniExports.length, 0)} 个 JNI 导出 ·{' '}
            {workspace.nativeLibs.filter((l) => !l.stackCanary || l.relro === 'None').length} 项防护提示
          </div>
        </button>

        <button
          onClick={() => onOpenStaticTab('manifest')}
          className="text-left rounded-2xl glass-panel glass-card-hover p-4 cursor-pointer"
        >
          <div className="flex items-center justify-between text-[#a49bb8] text-xs mb-2.5">
            <span className="font-medium">应用清单与组件</span>
            <div className="w-7 h-7 rounded-lg bg-orange-500/15 border border-orange-500/35 flex items-center justify-center">
              <Layers className="w-3.5 h-3.5 text-orange-300" />
            </div>
          </div>
          <div className="text-2xl font-display font-bold text-white tabular-nums">
            {workspace.manifest.components.filter((c) => c.exported).length}{' '}
            <span className="text-xs font-normal text-[#8e84a3]">个对外组件</span>
          </div>
          <div className="text-[11px] font-mono-code text-[#807698] mt-1">
            {workspace.manifest.permissions.filter((p) => p.protectionLevel === 'dangerous').length} 项危险权限 ·{' '}
            {workspace.manifest.usesCleartextTraffic ? '允许明文流量' : '未启用明文流量'}
          </div>
        </button>

        <div className="rounded-2xl glass-panel p-4">
          <div className="flex items-center justify-between text-[#a49bb8] text-xs mb-2.5">
            <span className="font-medium">APK 签名链与证书</span>
            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <KeyRound className="w-3.5 h-3.5 text-emerald-300" />
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {workspace.summary.signatureSchemes.map((s) => (
              <span
                key={s}
                className="text-[10px] font-mono-code px-2 py-0.5 rounded bg-emerald-500/12 text-emerald-300 border border-emerald-500/30"
              >
                {s}
              </span>
            ))}
          </div>
          <div
            className="text-[10.5px] font-mono-code text-[#7e7594] mt-2 truncate"
            title={workspace.summary.certSubject}
          >
            {workspace.summary.certSubject}
          </div>
        </div>
      </section>

      {/* Main Lower Grid: Findings Ledger + 风险分布概览 & Baseline */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Findings Ledger */}
        <div className="findings-ledger xl:col-span-8 rounded-2xl glass-panel overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-white/[0.07] flex items-center justify-between bg-[color:var(--surface-high,#141022)]/85">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-4 h-4 text-[#ff4760]" />
              <h2 className="text-sm font-display font-semibold text-white">
                {t('report')} ({workspace.findings.length})
              </h2>
            </div>
            <div className="flex items-center gap-2 text-[10.5px] font-mono-code">
              <span className="px-2 py-0.5 rounded bg-[#e63946]/18 text-[#ff7582] border border-[#e63946]/30">
                {workspace.findings.filter((f) => f.severity === 'critical').length} 严重
              </span>
              <span className="px-2 py-0.5 rounded bg-orange-500/16 text-orange-300 border border-orange-500/30">
                {workspace.findings.filter((f) => f.severity === 'high').length} 高危
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {workspace.findings.filter((f) => f.severity === 'medium').length} 中危
              </span>
            </div>
          </div>

          <div className="divide-y divide-white/[0.06]">
            {workspace.findings.map((finding) => {
              const sev = SEVERITY_STYLES[finding.severity];
              return (
                <div
                  key={finding.id}
                  className={`p-4 border-l-2 ${sev.border} hover:bg-white/[0.025] transition-colors`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] font-mono-code font-semibold px-2 py-0.5 rounded ${sev.badge}`}>
                          {term(finding.severity)}
                        </span>
                        <span className="text-[11px] font-mono-code text-[#d9a441]">{finding.ruleId}</span>
                        <span className="text-[10.5px] px-2 py-0.5 rounded bg-white/[0.05] text-[#c7bfd8]">
                          {term(finding.category)}
                        </span>
                      </div>
                      <h3 className="text-[13.5px] font-semibold text-white">{finding.title}</h3>
                      <p className="text-xs text-[#aaa0bf] leading-relaxed">{finding.description}</p>
                      <details open={!simple} className="text-[11px] font-mono-code text-[#f6d27a]/90 bg-[color:var(--surface-low,#08070d)] border border-white/[0.07] rounded-lg px-3 py-1.5 overflow-x-auto">
                        <summary className="cursor-pointer text-xs">查看证据</summary>
                        <div className="select-text whitespace-pre-wrap [overflow-wrap:anywhere] pt-1">{finding.evidence}</div>
                      </details>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => onAskAiAboutFinding(finding)}
                        className="px-2.5 py-1.5 rounded-lg text-[11px] bg-[#9d6bff]/16 hover:bg-[#9d6bff]/28 border border-[#9d6bff]/35 text-[#d8c4ff] flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3 text-[#f6d27a]" />
                        <span>{t('ask')}</span>
                      </button>
                      <button
                        onClick={() => onJumpToFinding(finding)}
                        className="px-2.5 py-1.5 rounded-lg text-[11px] bg-white/[0.05] hover:bg-[#e63946]/20 border border-white/[0.1] hover:border-[#e63946]/45 text-white flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <span>跳转源码</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Intel Column: 6-Axis 风险分布概览 + Baseline */}
        <details open={!simple} className={simple ? 'order-first col-span-full space-y-3' : 'xl:col-span-4 space-y-5'}>
          <summary className="cursor-pointer text-sm font-semibold text-[color:var(--accent)]">
            风险分布、第三方 SDK 与清单基线
          </summary>
          <div className="rounded-2xl glass-panel-gold p-5">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[11px] font-arcane tracking-[0.16em] uppercase text-[#f6d27a]">
                风险分布概览
              </h3>
              <span className="text-[10px] font-mono-code text-[#8e84a3]">六项指标</span>
            </div>
            <AttackRadarChart findings={workspace.findings} riskScore={riskScore} />
          </div>

          <div className="rounded-2xl glass-panel p-5 space-y-3">
            <h3 className="text-[11px] font-arcane tracking-[0.16em] uppercase text-[#f6d27a]">
              第三方 SDK 与加固特征
            </h3>
            <div className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-[color:var(--surface-low,#09080f)] border border-white/[0.07]">
              <span className="text-[#998fae]">加壳 / 保护特征</span>
              {workspace.summary.packerHint ? (
                <span className="font-mono-code text-orange-300 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {workspace.summary.packerHint}
                </span>
              ) : (
                <span className="font-mono-code text-emerald-400 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {workspace.classes.length?'未见明确迹象':'无法判断'}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {workspace.summary.detectedSdks.map((sdk) => (
                <span
                  key={sdk}
                  className="text-[11px] font-mono-code px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[#dcd4ec]"
                >
                  {sdk}
                </span>
              ))}
            </div>
          </div>

          <div className="rounded-2xl glass-panel p-5 space-y-2.5">
            <h3 className="text-[11px] font-arcane tracking-[0.16em] uppercase text-[#f6d27a]">
              Manifest 安全基线
            </h3>
            {[
              { label: 'android:debuggable', ok: !workspace.manifest.debuggable, val: String(workspace.manifest.debuggable) },
              { label: 'android:allowBackup', ok: !workspace.manifest.allowBackup, val: String(workspace.manifest.allowBackup) },
              { label: 'usesCleartextTraffic', ok: !workspace.manifest.usesCleartextTraffic, val: String(workspace.manifest.usesCleartextTraffic) },
              { label: 'NetworkSecurityConfig', ok: Boolean(workspace.manifest.networkSecurityConfig), val: workspace.manifest.networkSecurityConfig || 'Missing' },
            ].map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between px-3 py-2 rounded-lg bg-[color:var(--surface-low,#09080f)] border border-white/[0.06] text-xs"
              >
                <span className="font-mono-code text-[#b9b0ce]">{row.label}</span>
                <span
                  className={`font-mono-code px-2 py-0.5 rounded text-[10.5px] ${
                    row.ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-[#e63946]/20 text-[#ff7582]'
                  }`}
                >
                  {row.val}
                </span>
              </div>
            ))}
          </div>
        </details>
      </section>
    </div>
  );
};
