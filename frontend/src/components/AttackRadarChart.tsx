import {term} from '../i18n/terms';
import React, { useMemo } from 'react';
import type { SecurityFinding } from '../types/protocol';

interface AttackRadarChartProps {
  findings: SecurityFinding[];
  riskScore: number;
}

const AXES: { key: SecurityFinding['category']; label: string }[] = [
  { key: 'Crypto', label: 'Crypto' },
  { key: 'WebView', label: 'WebView' },
  { key: 'Storage', label: 'Storage' },
  { key: 'Network', label: 'Network' },
  { key: 'Native', label: 'Native ELF' },
  { key: 'Manifest', label: 'Manifest' },
];

const WEIGHT: Record<SecurityFinding['severity'], number> = {
  critical: 95,
  high: 75,
  medium: 50,
  low: 28,
  info: 15,
};

export const AttackRadarChart: React.FC<AttackRadarChartProps> = ({ findings, riskScore }) => {
  const scores = useMemo(() => {
    return AXES.map((axis) => {
      const matched = findings.filter((f) => f.category === axis.key);
      if (matched.length === 0) return 14;
      const top = Math.max(...matched.map((m) => WEIGHT[m.severity]));
      return Math.min(100, top + (matched.length - 1) * 10);
    });
  }, [findings]);

  const cx = 120;
  const cy = 112;
  const radius = 74;

  const pointAt = (index: number, pct: number) => {
    const angle = (Math.PI * 2 * index) / AXES.length - Math.PI / 2;
    const r = (radius * pct) / 100;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)] as const;
  };

  const dataPoints = scores.map((val, i) => pointAt(i, val).join(',')).join(' ');

  return (
    <div className="flex flex-col items-center justify-center">
      <svg viewBox="0 0 240 226" className="w-full max-w-[235px] h-auto overflow-visible">
        <defs>
          <radialGradient id="radar-fill" cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#f6d27a" stopOpacity="0.42" />
            <stop offset="60%" stopColor="#e63946" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#e63946" stopOpacity="0.12" />
          </radialGradient>
        </defs>

        {/* Concentric Hexagonal Webs */}
        {[25, 50, 75, 100].map((ring) => (
          <polygon
            key={ring}
            points={AXES.map((_, i) => pointAt(i, ring).join(',')).join(' ')}
            fill="none"
            stroke={ring === 100 ? 'rgba(217, 164, 65, 0.25)' : 'rgba(255, 255, 255, 0.06)'}
            strokeWidth={ring === 100 ? '1' : '0.8'}
          />
        ))}

        {/* Radial Spokes */}
        {AXES.map((axis, i) => {
          const [x, y] = pointAt(i, 100);
          const [lx, ly] = pointAt(i, 122);
          return (
            <g key={axis.key}>
              <line
                x1={cx}
                y1={cy}
                x2={x}
                y2={y}
                stroke="rgba(255, 255, 255, 0.07)"
                strokeWidth="0.8"
              />
              <text
                x={lx}
                y={ly + 3}
                textAnchor="middle"
                className="fill-[#9e94b4] text-[9.5px] font-mono-code"
              >
                {term(axis.key)}
              </text>
            </g>
          );
        })}

        {/* Active Risk Surface Polygon */}
        <polygon
          points={dataPoints}
          fill="url(#radar-fill)"
          stroke="#ff4760"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />

        {/* Vertex Nodes */}
        {scores.map((val, i) => {
          const [x, y] = pointAt(i, val);
          return (
            <circle
              key={i}
              cx={x}
              cy={y}
              r="3.2"
              fill="#f6d27a"
              stroke="#09080e"
              strokeWidth="1.4"
            />
          );
        })}

        {/* Center Risk Readout */}
        <circle cx={cx} cy={cy} r="19" fill="var(--surface-elevated)" stroke="rgba(217, 164, 65, 0.45)" strokeWidth="1.2" />
        <text
          x={cx}
          y={cy + 4}
          textAnchor="middle"
          fill="var(--text-primary)" className="text-[12px] font-bold font-mono-code"
        >
          {riskScore}
        </text>
      </svg>
    </div>
  );
};

interface RiskDialGaugeProps {
  score: number;
  level: string;
}

export const RiskDialGauge: React.FC<RiskDialGaugeProps> = ({ score, level }) => {
  const r = 44;
  const circ = 2 * Math.PI * r;
  const offset = circ - (Math.min(100, Math.max(0, score)) / 100) * circ;

  return (
    <div className="relative w-[112px] h-[112px] flex items-center justify-center shrink-0">
      <svg viewBox="0 0 110 110" className="w-full h-full -rotate-90">
        <defs>
          <linearGradient id="dial-grad" x1="0" y1="0" x2="110" y2="110" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f6d27a" />
            <stop offset="55%" stopColor="#e63946" />
            <stop offset="100%" stopColor="#ff2e55" />
          </linearGradient>
        </defs>
        {/* Swiss Watch Outer Tick Track */}
        <circle
          cx="55"
          cy="55"
          r="50"
          fill="none"
          stroke="rgba(217, 164, 65, 0.22)"
          strokeWidth="1"
          strokeDasharray="1.5 5.2"
        />
        <circle
          cx="55"
          cy="55"
          r={r}
          fill="var(--surface-elevated)"
          stroke="rgba(255, 255, 255, 0.08)"
          strokeWidth="6"
        />
        <circle
          cx="55"
          cy="55"
          r={r}
          fill="none"
          stroke="url(#dial-grad)"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 650ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-[9px] font-mono-code uppercase tracking-widest text-[#9c92b0]">风险评分</span>
        <span className="text-2xl font-display font-bold text-[var(--text-primary)] leading-none mt-0.5 tabular-nums">
          {score}
        </span>
        <span className="text-[9.5px] font-mono-code uppercase text-[#ff6b81] mt-0.5">{term(level)}</span>
      </div>
    </div>
  );
};
