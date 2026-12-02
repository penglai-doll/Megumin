import React from 'react';
import type { Severity } from '../types/protocol';

/** Megumin Stylized Arcane Crest / Witch Hat Emblem */
export const MeguminCrest: React.FC<{ className?: string }> = ({ className = 'w-7 h-7' }) => (
  <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
    <defs>
      <linearGradient id="megumin-crimson" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FF5263" />
        <stop offset="55%" stopColor="#E63946" />
        <stop offset="100%" stopColor="#F59E0B" />
      </linearGradient>
    </defs>
    {/* Outer rune ring */}
    <circle cx="20" cy="20" r="18" stroke="url(#megumin-crimson)" strokeWidth="1.5" strokeOpacity="0.65" />
    <circle cx="20" cy="20" r="14.5" stroke="#FCD34D" strokeWidth="0.75" strokeDasharray="3 3" strokeOpacity="0.55" />
    {/* Stylized pointed arch-wizard hat silhouette */}
    <path
      d="M7.5 27.5C12.5 25.2 27.5 25.2 32.5 27.5C29.5 29.8 10.5 29.8 7.5 27.5Z"
      fill="url(#megumin-crimson)"
      fillOpacity="0.9"
    />
    <path
      d="M12.5 25.5L21.5 9.5L28 14L24.5 16L27.5 25.5H12.5Z"
      fill="#1A1525"
      stroke="url(#megumin-crimson)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Golden crimson hat band + glowing gem */}
    <path d="M13.5 23.2H26.5" stroke="#FCD34D" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="20" cy="18.5" r="2.2" fill="#FF5263" stroke="#FCD34D" strokeWidth="0.9" />
  </svg>
);

/** Rotating Geometric Arcane Magic Circle SVG for EXPLOSION!! */
export const ExplosionMagicCircle: React.FC<{
  spinning?: boolean;
  size?: number;
  className?: string;
}> = ({ spinning = false, size = 160, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 200 200"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <radialGradient id="exp-core" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#FCD34D" stopOpacity="0.95" />
        <stop offset="35%" stopColor="#E63946" stopOpacity="0.55" />
        <stop offset="100%" stopColor="#E63946" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="exp-ring" x1="0" y1="0" x2="200" y2="200" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FCD34D" />
        <stop offset="50%" stopColor="#E63946" />
        <stop offset="100%" stopColor="#F59E0B" />
      </linearGradient>
    </defs>

    {/* Core ambient glow */}
    <circle cx="100" cy="100" r="68" fill="url(#exp-core)" className={spinning ? 'animate-pulse-ember' : ''} />

    {/* Outer rotating glyph ring */}
    <g
      style={{ transformOrigin: '100px 100px' }}
      className={spinning ? 'animate-spin-fast' : 'animate-spin-slow'}
    >
      <circle cx="100" cy="100" r="92" stroke="url(#exp-ring)" strokeWidth="1.4" strokeOpacity="0.85" />
      <circle
        cx="100"
        cy="100"
        r="84"
        stroke="#FCD34D"
        strokeWidth="1"
        strokeDasharray="6 4 2 4"
        strokeOpacity="0.6"
      />
      {/* 8 cardinal rune ticks */}
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
        <g key={deg} transform={`rotate(${deg} 100 100)`}>
          <line x1="100" y1="8" x2="100" y2="17" stroke="#FCD34D" strokeWidth="1.5" />
          <circle cx="100" cy="22" r="2.2" fill="#E63946" stroke="#FCD34D" strokeWidth="0.8" />
        </g>
      ))}
    </g>

    {/* Counter-rotating hexagram star */}
    <g style={{ transformOrigin: '100px 100px' }} className="animate-spin-reverse">
      <polygon
        points="100,26 164,137 36,137"
        stroke="#E63946"
        strokeWidth="1.35"
        strokeOpacity="0.85"
        fill="rgba(230, 57, 70, 0.06)"
      />
      <polygon
        points="100,174 164,63 36,63"
        stroke="#F59E0B"
        strokeWidth="1.25"
        strokeOpacity="0.8"
        fill="rgba(245, 158, 11, 0.04)"
      />
      <circle cx="100" cy="100" r="54" stroke="#FCD34D" strokeWidth="0.8" strokeOpacity="0.45" />
    </g>

    {/* Inner crimson eye core */}
    <circle cx="100" cy="100" r="22" fill="#120E19" stroke="url(#exp-ring)" strokeWidth="1.8" />
    <path d="M100 84L104.5 95.5L116 100L104.5 104.5L100 116L95.5 104.5L84 100L95.5 95.5Z" fill="#FCD34D" />
  </svg>
);

/** Minimalist Chomusuke Black Cat Familiar Emblem (AI Assistant) */
export const ChomusukeEmblem: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
    <circle cx="18" cy="18" r="16.5" fill="#181326" stroke="#9D6BFF" strokeWidth="1.3" strokeOpacity="0.7" />
    {/* Cat ears + head */}
    <path
      d="M9.5 17.5L11 9.5L15.5 13.2C17.1 12.7 18.9 12.7 20.5 13.2L25 9.5L26.5 17.5C27.2 22.8 23.6 26.8 18 26.8C12.4 26.8 8.8 22.8 9.5 17.5Z"
      fill="#0B0912"
      stroke="#B794FF"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    {/* Tiny crimson cross on forehead */}
    <path d="M18 14.3V17.1M16.6 15.7H19.4" stroke="#FF5263" strokeWidth="1.2" strokeLinecap="round" />
    {/* Glowing crimson-gold cat eyes */}
    <ellipse cx="14.3" cy="19.6" rx="1.9" ry="1.4" fill="#FCD34D" />
    <ellipse cx="21.7" cy="19.6" rx="1.9" ry="1.4" fill="#FCD34D" />
    <line x1="14.3" y1="18.6" x2="14.3" y2="20.6" stroke="#B91C2B" strokeWidth="0.9" />
    <line x1="21.7" y1="18.6" x2="21.7" y2="20.6" stroke="#B91C2B" strokeWidth="0.9" />
  </svg>
);

export const SEVERITY_STYLES: Record<
  Severity,
  { badge: string; dot: string; label: string; border: string }
> = {
  critical: {
    badge: 'bg-[#e63946]/18 text-[#ff7582] border border-[#e63946]/45',
    dot: 'bg-[#ff4d5a]',
    border: 'border-l-[#e63946]',
    label: 'CRITICAL',
  },
  high: {
    badge: 'bg-orange-500/16 text-orange-300 border border-orange-500/40',
    dot: 'bg-orange-400',
    border: 'border-l-orange-500',
    label: 'HIGH',
  },
  medium: {
    badge: 'bg-amber-500/15 text-amber-300 border border-amber-500/35',
    dot: 'bg-amber-400',
    border: 'border-l-amber-400',
    label: 'MEDIUM',
  },
  low: {
    badge: 'bg-sky-500/15 text-sky-300 border border-sky-500/35',
    dot: 'bg-sky-400',
    border: 'border-l-sky-400',
    label: 'LOW',
  },
  info: {
    badge: 'bg-slate-500/15 text-slate-300 border border-slate-500/30',
    dot: 'bg-slate-400',
    border: 'border-l-slate-400',
    label: 'INFO',
  },
};
