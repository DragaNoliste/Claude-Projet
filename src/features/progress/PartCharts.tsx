/**
 * Small SVG charts and cards for the weekly and monthly screens (no chart library: the application stays light and
 * the figures are plain data from src/core/partweeks.ts). Every chart carries a text alternative and a table of the
 * same figures sits next to it on the screen, so nothing depends on colour alone.
 */
import type { ReactNode } from 'react';

const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

/** A key figure of the page. `delta` is shown under the value (green up, red down, grey flat). */
export function KpiCard({ label, value, sub, delta, tone = 'text-white' }: { label: string; value: string; sub?: string; delta?: { text: string; sign: number } | null; tone?: string }) {
  const d = delta ? (delta.sign > 0 ? 'text-emerald-300' : delta.sign < 0 ? 'text-red-300' : 'text-slate-400') : '';
  return (
    <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">{label}</p>
      <p className={`mt-0.5 text-2xl font-bold tabular-nums ${tone}`}>{value}</p>
      {delta && (
        <p className={`text-xs font-semibold tabular-nums ${d}`}>
          {delta.sign > 0 ? '▲ ' : delta.sign < 0 ? '▼ ' : '■ '}
          {delta.text}
        </p>
      )}
      {sub && <p className="text-[11px] text-slate-400">{sub}</p>}
    </div>
  );
}

export function ChartCard({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
      <h3 className="text-sm font-bold text-white">{title}</h3>
      {hint && <p className="mb-2 text-xs text-slate-400">{hint}</p>}
      {children}
    </section>
  );
}

const W = 560;
const H = 220;
const PAD = { l: 38, r: 12, t: 12, b: 30 };

/** Lines over time, values 0..1 shown as 0..100 %. Two series: fabrication (solid) and delivered (dashed). */
export function TrendChart({ labels, a, b, aName, bName }: { labels: string[]; a: number[]; b?: number[]; aName: string; bName?: string }) {
  const n = labels.length;
  const x = (i: number) => PAD.l + (n <= 1 ? (W - PAD.l - PAD.r) / 2 : (i * (W - PAD.l - PAD.r)) / (n - 1));
  const y = (v: number) => PAD.t + (1 - Math.min(1, Math.max(0, v))) * (H - PAD.t - PAD.b);
  const path = (s: number[]) => s.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(n / 8));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${aName} par semaine : ${a.map((v, i) => `${labels[i]} ${fr(v * 100, 0)} %`).join(', ')}`} className="h-auto w-full">
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(g)} y2={y(g)} className="stroke-navy-700" strokeWidth={1} />
          <text x={PAD.l - 6} y={y(g) + 3} textAnchor="end" className="fill-slate-500" fontSize={10}>
            {g * 100} %
          </text>
        </g>
      ))}
      {labels.map((l, i) =>
        i % step === 0 || i === n - 1 ? (
          <text key={l} x={x(i)} y={H - 10} textAnchor="middle" className="fill-slate-400" fontSize={10}>
            {l}
          </text>
        ) : null,
      )}
      {b && <path d={path(b)} fill="none" className="stroke-sky-400" strokeWidth={2} strokeDasharray="5 4" />}
      <path d={path(a)} fill="none" className="stroke-accent" strokeWidth={2.5} />
      {a.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r={3.5} className="fill-accent">
          <title>{`${labels[i]} : ${aName} ${fr(v * 100, 1)} %${b ? `, ${bName} ${fr(b[i] * 100, 1)} %` : ''}`}</title>
        </circle>
      ))}
      <g fontSize={10.5} className="fill-slate-300">
        <line x1={PAD.l} x2={PAD.l + 18} y1={6} y2={6} className="stroke-accent" strokeWidth={2.5} />
        <text x={PAD.l + 22} y={9}>
          {aName}
        </text>
        {b && (
          <>
            <line x1={PAD.l + 110} x2={PAD.l + 128} y1={6} y2={6} className="stroke-sky-400" strokeWidth={2} strokeDasharray="5 4" />
            <text x={PAD.l + 132} y={9}>
              {bName}
            </text>
          </>
        )}
      </g>
    </svg>
  );
}

/** Columns for a gain (points of share). A negative value hangs below the zero line and is red. */
export function GainChart({ items, unit = 'pts' }: { items: { label: string; value: number | null }[]; unit?: string }) {
  const vals = items.map((i) => i.value ?? 0);
  const max = Math.max(0.01, ...vals.map((v) => Math.abs(v)));
  const hasNeg = vals.some((v) => v < 0);
  const top = PAD.t + 14;
  const zero = hasNeg ? top + (H - top - PAD.b) * 0.7 : H - PAD.b;
  const up = zero - top;
  const down = H - PAD.b - zero;
  const bw = Math.min(46, ((W - PAD.l - PAD.r) / Math.max(1, items.length)) * 0.62);
  const cx = (i: number) => PAD.l + ((i + 0.5) * (W - PAD.l - PAD.r)) / Math.max(1, items.length);
  const step = Math.max(1, Math.ceil(items.length / 10));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Progression : ${items.map((i) => `${i.label} ${i.value === null ? 'sans référence' : `${fr((i.value as number) * 100, 1)} ${unit}`}`).join(', ')}`} className="h-auto w-full">
      <line x1={PAD.l} x2={W - PAD.r} y1={zero} y2={zero} className="stroke-navy-600" strokeWidth={1} />
      {items.map((it, i) => {
        const v = it.value;
        if (v === null) {
          return (
            <text key={it.label} x={cx(i)} y={zero - 4} textAnchor="middle" className="fill-slate-600" fontSize={10}>
              —
            </text>
          );
        }
        const h = (Math.abs(v) / max) * (v >= 0 ? up : Math.max(down, 1));
        return (
          <g key={it.label}>
            <rect x={cx(i) - bw / 2} y={v >= 0 ? zero - h : zero} width={bw} height={Math.max(h, 1)} rx={2} className={v < 0 ? 'fill-red-400' : 'fill-emerald-400'}>
              <title>{`${it.label} : ${v >= 0 ? '+' : ''}${fr(v * 100, 1)} ${unit}`}</title>
            </rect>
            <text x={cx(i)} y={v >= 0 ? zero - h - 4 : zero + h + 11} textAnchor="middle" className="fill-slate-200" fontSize={10} fontWeight={600}>
              {v >= 0 ? '+' : ''}
              {fr(v * 100, 1)}
            </text>
          </g>
        );
      })}
      {items.map((it, i) =>
        i % step === 0 || i === items.length - 1 ? (
          <text key={`l${it.label}`} x={cx(i)} y={H - 10} textAnchor="middle" className="fill-slate-400" fontSize={10}>
            {it.label}
          </text>
        ) : null,
      )}
      <text x={PAD.l - 6} y={PAD.t + 4} textAnchor="end" className="fill-slate-500" fontSize={10}>
        {unit}
      </text>
    </svg>
  );
}

/** Horizontal bars 0..100 % (one per operation, per tank…). `gain` is shown as a small trailing figure. */
export function ShareBars({ rows }: { rows: { label: string; share: number | null; gain?: number | null; tone?: string }[] }) {
  return (
    <ul className="space-y-2" aria-label="Avancement par ligne">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-2 text-xs">
          <span className="truncate text-slate-300" title={r.label}>
            {r.label}
          </span>
          <span className="h-2.5 overflow-hidden rounded-full bg-navy-700" role="img" aria-label={`${r.label} ${r.share === null ? 'sans poids' : `${fr(r.share * 100, 0)} %`}`}>
            <span className={`block h-full rounded-full ${r.tone ?? 'bg-accent'}`} style={{ width: `${Math.min(100, Math.max(0, (r.share ?? 0) * 100))}%` }} />
          </span>
          <span className="w-24 text-right tabular-nums text-slate-200">
            <b>{r.share === null ? '—' : `${fr(r.share * 100, 0)} %`}</b>
            {r.gain !== undefined && r.gain !== null && (
              <span className={`ml-1 ${r.gain > 0.0005 ? 'text-emerald-300' : r.gain < -0.0005 ? 'text-red-300' : 'text-slate-500'}`}>
                {r.gain >= 0 ? '+' : ''}
                {fr(r.gain * 100, 1)}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
