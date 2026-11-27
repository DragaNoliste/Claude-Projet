/**
 * Charts of the Avancement page (plain SVG / HTML, theme colours).
 * Stage series colours are a validated categorical palette on the navy surface (fixed order, never cycled):
 * Débitage #6d7fe3 · Assemblage #b8891c · Soudage #159aa6 · Livré #e5532f.
 */
import { useState } from 'react';

const pct0 = (v: number) => `${Math.round(v * 100)} %`;
const t1 = (v: number) => v.toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const SERIES_COLORS = { cutting: '#6d7fe3', assembly: '#b8891c', welding: '#159aa6', delivered: '#e5532f' } as const;

export interface LineSeries {
  name: string;
  color: string;
  /** one value per label, 0..1, null = no data that week */
  points: (number | null)[];
}

/** Progress curve over the imported weeks (0–100 %), crosshair + tooltip on hover, labels at the line ends. */
export function ProgressCurve({ labels, series }: { labels: string[]; series: LineSeries[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 250;
  const L = 40;
  const R = 130;
  const T = 12;
  const B = 28;
  const n = labels.length;
  const x = (i: number) => (n <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (n - 1));
  // y axis from a round value under the lowest point (small weekly changes stay readable) up to 100 %
  const all = series.flatMap((s) => s.points).filter((p): p is number => p !== null);
  const lo = all.length ? Math.max(0, Math.min(0.8, Math.floor((Math.min(...all) - 0.05) * 10) / 10)) : 0;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((1 - lo) * i) / 4);
  const y = (v: number) => T + (1 - (v - lo) / (1 - lo)) * (H - T - B);
  // end labels, pushed apart so they never overlap
  const ends = series
    .map((s) => {
      const i = s.points
        .map((p, k) => (p === null ? -1 : k))
        .filter((k) => k >= 0)
        .pop();
      return i === undefined ? null : { s, i, v: s.points[i]!, y: y(s.points[i]!) };
    })
    .filter((e): e is NonNullable<typeof e> => !!e)
    .sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto max-h-[300px] w-full" role="img" aria-label="Courbe d’avancement par semaine" onMouseLeave={() => setHover(null)}>
        {ticks.map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} stroke="var(--color-navy-700)" strokeWidth="1" strokeDasharray={g > lo ? '3 4' : undefined} />
            <text x={L - 6} y={y(g) + 3.5} textAnchor="end" className="fill-[var(--color-steel)] text-[10px]">
              {Math.round(g * 100)}%
            </text>
          </g>
        ))}
        {labels.map((l, i) => (
          <text key={l + i} x={x(i)} y={H - 8} textAnchor="middle" className={`text-[10px] ${hover === i ? 'fill-white font-bold' : 'fill-[var(--color-steel)]'}`}>
            {l}
          </text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--color-steel)" strokeWidth="1" opacity="0.5" />}
        {series.map((s) => {
          const pts = s.points.map((p, i) => (p === null ? null : ([x(i), y(p)] as const)));
          const d = pts.reduce((acc, p, i) => (p ? acc + `${acc && pts[i - 1] ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}` : acc), '');
          return (
            <g key={s.name}>
              <path d={d} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
              {pts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 5 : 4} fill={s.color} stroke="var(--color-navy-900)" strokeWidth="2" />)}
            </g>
          );
        })}
        {ends.map((e) => (
          <text key={e.s.name} x={x(e.i) + 9} y={e.y + 3.5} className="fill-slate-200 text-[10.5px] font-semibold">
            {e.s.name} {pct0(e.v)}
          </text>
        ))}
        {/* hit areas, wider than the marks */}
        {labels.map((l, i) => (
          <rect
            key={'h' + l + i}
            x={x(i) - (n <= 1 ? 60 : (W - L - R) / (n - 1) / 2)}
            y={T}
            width={n <= 1 ? 120 : (W - L - R) / (n - 1)}
            height={H - T - B}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
          />
        ))}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-2 rounded-md border border-navy-600 bg-navy-950/95 px-3 py-2 text-xs shadow-xl"
          style={{ left: `${(x(hover) / W) * 100}%`, transform: x(hover) > W / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)' }}
        >
          <p className="mb-1 font-bold text-white">{labels[hover]}</p>
          {series.map((s) => (
            <p key={s.name} className="flex items-center gap-2 text-slate-300">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              <span className="flex-1">{s.name}</span>
              <b className="tabular-nums text-white">{s.points[hover] === null ? '—' : pct0(s.points[hover]!)}</b>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300">
      {items.map((i) => (
        <span key={i.name} className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded" style={{ background: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}

/** Workshop flow: tonnes that went through each stage, as horizontal bars (single hue; delivered in accent). */
export function StageFlow({ rows, total }: { rows: { key: string; label: string; value: number | null; note?: string }[]; total: number }) {
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        const last = r.key === 'delivered';
        return (
          <div
            key={r.key}
            className="group grid grid-cols-[92px_minmax(0,1fr)_104px] items-center gap-2 text-sm"
            title={r.value === null ? 'Non disponible' : `${r.label} : ${pct0(r.value)} — ${t1(r.value * total)} t sur ${t1(total)} t${r.note ? ` (${r.note})` : ''}`}
          >
            <span className={last ? 'font-bold text-white' : 'text-slate-300'}>
              {r.label}
              {r.note && <sup className="ml-0.5 text-amber-300">*</sup>}
            </span>
            <div className="relative h-4 overflow-hidden rounded bg-navy-800">
              {r.value !== null && (
                <div className={`h-full rounded-r ${last ? 'bg-accent' : 'bg-brand-light/80 group-hover:bg-brand-light'}`} style={{ width: `${Math.max(0, Math.min(1, r.value)) * 100}%` }} />
              )}
            </div>
            <span className="text-right text-xs tabular-nums">
              {r.value === null ? (
                <span className="text-slate-500">n.d.</span>
              ) : (
                <>
                  <b className="text-white">{pct0(r.value)}</b> <span className="text-slate-400">{t1(r.value * total)} t</span>
                </>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Weight split as one segmented bar with 2px gaps; legend below with tonnes and share. */
export function WeightSplit({ parts }: { parts: { label: string; value: number; className: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div className="flex h-4 gap-[2px] overflow-hidden rounded">
        {shown.map((p) => (
          <div
            key={p.label}
            className={`${p.className} first:rounded-l last:rounded-r`}
            style={{ width: `${(p.value / total) * 100}%` }}
            title={`${p.label} : ${t1(p.value)} t (${pct0(p.value / total)})`}
          />
        ))}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {parts.map((p) => (
          <span key={p.label} className="flex items-center gap-1.5 text-slate-300">
            <span className={`h-2 w-2 shrink-0 rounded-sm ${p.className}`} />
            <span className="truncate">{p.label}</span>
            <b className="ml-auto tabular-nums text-white">{t1(p.value)} t</b>
            <span className="w-9 text-right tabular-nums text-slate-500">{pct0(p.value / total)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Heat cell (sequential, one hue: darker navy → brand indigo; done = green tint). */
export function HeatCell({ v, mark, title }: { v: number | null; mark?: 'weld' | 'deduced' | null; title?: string }) {
  if (v === null)
    return (
      <div className="flex h-7 min-w-[52px] items-center justify-center rounded bg-navy-850 text-xs text-slate-600" title={title ?? 'Non disponible : étape non suivie pour ce réservoir'}>
        —
      </div>
    );
  const done = v >= 0.995;
  const bg = done ? 'rgba(52, 211, 153, 0.28)' : v > 0 ? `rgba(109, 127, 227, ${0.12 + v * 0.62})` : 'transparent';
  return (
    <div
      className={`relative flex h-7 min-w-[52px] items-center justify-center rounded text-xs font-semibold tabular-nums ${done ? 'text-emerald-200' : v > 0 ? 'text-white' : 'border border-navy-700 text-slate-500'}`}
      style={{ background: bg }}
      title={title}
    >
      {Math.round(v * 100)}%{mark && <span className={`absolute right-0.5 top-0 text-[9px] ${mark === 'weld' ? 'text-teal-300' : 'text-amber-300'}`}>{mark === 'weld' ? 'ml' : '≥'}</span>}
    </div>
  );
}

/** Gauge for one value (e.g. metres of weld). */
export function Gauge({ value, label, sub }: { value: number; label: string; sub: string }) {
  const r = 34;
  const c = Math.PI * r;
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 90 52" className="w-32" role="img" aria-label={`${label} ${pct0(value)}`}>
        <path d={`M 11 46 A ${r} ${r} 0 0 1 79 46`} fill="none" stroke="var(--color-navy-700)" strokeWidth="9" strokeLinecap="round" />
        <path d={`M 11 46 A ${r} ${r} 0 0 1 79 46`} fill="none" stroke="#159aa6" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${c * Math.min(1, value)} ${c}`} />
        <text x="45" y="44" textAnchor="middle" className="fill-white text-[15px] font-bold">
          {pct0(value)}
        </text>
      </svg>
      <p className="text-xs font-semibold text-slate-200">{label}</p>
      <p className="text-[11px] text-slate-400">{sub}</p>
    </div>
  );
}
