/** Crew histogram under the Gantt: planned crew per working day (bars) against the real crew of the daily reports (line). */
const fr = (v: number) => v.toLocaleString('fr-FR');

export function CrewHistogram({ planned, actual, today }: { planned: { date: string; crew: number }[]; actual: Map<string, number>; today: string }) {
  if (!planned.length) return null;
  const W = 900;
  const H = 170;
  const P = { l: 34, r: 10, t: 14, b: 22 };
  const real = planned.map((p) => actual.get(p.date));
  const max = Math.max(1, ...planned.map((p) => p.crew), ...real.map((v) => v ?? 0));
  const n = planned.length;
  const bw = Math.max(1, (W - P.l - P.r) / n);
  const X = (i: number) => P.l + i * bw;
  const Y = (v: number) => P.t + (1 - v / max) * (H - P.t - P.b);
  const pts = real.map((v, i) => (v === undefined ? null : `${X(i) + bw / 2},${Y(v)}`)).filter(Boolean);
  const step = Math.max(1, Math.ceil(n / 12));
  const todayIdx = planned.findIndex((p) => p.date >= today);
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-3" aria-label="Histogramme d’effectif">
      <h3 className="text-sm font-bold text-white">Effectif : prévu et réel</h3>
      <p className="mb-1 text-xs text-slate-400">Barres : effectif prévu par jour ouvré. Ligne : effectif réel des rapports journaliers.</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Effectif prévu, maximum ${fr(max)} personnes, ${n} jours ouvrés`}>
        {[0, 0.5, 1].map((g) => (
          <g key={g}>
            <line x1={P.l} x2={W - P.r} y1={Y(max * g)} y2={Y(max * g)} className="stroke-navy-700" />
            <text x={P.l - 5} y={Y(max * g) + 3} textAnchor="end" fontSize={10} className="fill-slate-500">
              {fr(Math.round(max * g))}
            </text>
          </g>
        ))}
        {planned.map((p, i) => (
          <rect key={p.date} x={X(i)} y={Y(p.crew)} width={Math.max(0.5, bw - 0.6)} height={H - P.b - Y(p.crew)} className="fill-brand-light/60">
            <title>{`${p.date} : ${p.crew} prévu${real[i] !== undefined ? `, ${real[i]} réel` : ''}`}</title>
          </rect>
        ))}
        {pts.length > 1 && <polyline points={pts.join(' ')} fill="none" strokeWidth={2} className="stroke-accent" />}
        {planned.map((p, i) =>
          i % step === 0 ? (
            <text key={p.date} x={X(i)} y={H - 6} fontSize={10} className="fill-slate-400">
              {p.date.slice(8)}/{p.date.slice(5, 7)}
            </text>
          ) : null,
        )}
        {todayIdx >= 0 && <line x1={X(todayIdx)} x2={X(todayIdx)} y1={P.t} y2={H - P.b} className="stroke-accent" strokeDasharray="4 3" />}
      </svg>
    </section>
  );
}
