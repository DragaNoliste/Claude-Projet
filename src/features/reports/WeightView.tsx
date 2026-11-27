import { useMemo } from 'react';
import type { ReportsStore } from './useReports';
import { Bars, type WeekScope } from './WeekViews';
import { Kpi, SectionTitle } from './ui';
import { addDays, frDate, frShort, isFilled, isoWeek, lineKg, mondayOf, piecesQtyText, splitEquip, workedAll, type WorkedLine } from './logic';
import { kgText } from './RepPicker';

const t = (kg: number) => (kg / 1000).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Weight worked (tonnage): for every activity line with repères, weight of the parts × progress gained that day.
 * Day, week, per project and tank, and the last weeks. Shown in the app only (not in the Excel report).
 */
export function WeightView({ rs, sc }: { rs: ReportsStore; sc: WeekScope }) {
  const worked = useMemo(() => workedAll(rs.reports), [rs.reports]);
  const day = (d: string) => (worked.get(d) ?? []).reduce((s, l) => s + l.worked, 0);
  const days = sc.days.concat(worked.has(addDays(sc.days[0], 6)) ? [addDays(sc.days[0], 6)] : []);
  const scopeDays = sc.selected === 'WEEK' ? days : [sc.selected];
  const lines: WorkedLine[] = scopeDays.flatMap((d) => worked.get(d) ?? []);
  const total = lines.reduce((s, l) => s + l.worked, 0);
  const entered = scopeDays.filter((d) => rs.reports.some((r) => r.date === d));
  const best = days.reduce((b, d) => (day(d) > day(b) ? d : b), days[0]);

  // Activity lines without repères are not counted: show how many.
  const acts = rs.reports.filter((r) => scopeDays.includes(r.date)).flatMap((r) => r.activities.filter((a) => a.type === 'ACTIVITE' && isFilled(a)));
  const without = acts.filter((a) => !lineKg(a)).length;

  // Per project and equipment
  const tankOf = (l: WorkedLine) => {
    const e = splitEquip(l.a.equipement);
    return e.no || l.a.equipement || '—';
  };
  const rows = new Map<string, { projet: string; tank: string; name: string; byDay: Record<string, number>; total: number }>();
  for (const d of days)
    for (const l of worked.get(d) ?? []) {
      const k = `${l.a.projet}|${tankOf(l)}`;
      const row = rows.get(k) ?? { projet: l.a.projet, tank: tankOf(l), name: splitEquip(l.a.equipement).name, byDay: {}, total: 0 };
      row.byDay[d] = (row.byDay[d] ?? 0) + l.worked;
      row.total += l.worked;
      rows.set(k, row);
    }
  const table = [...rows.values()].filter((r) => r.total > 0).sort((a, b) => a.projet.localeCompare(b.projet) || b.total - a.total);
  const projects = [...new Set(table.map((r) => r.projet))];

  // Last 8 weeks
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(mondayOf(sc.days[0]), -7 * (7 - i)));
  const weekTotal = (monday: string) => Array.from({ length: 7 }, (_, i) => day(addDays(monday, i))).reduce((s, v) => s + v, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Kpi label={sc.selected === 'WEEK' ? `Poids travaillé · semaine ${sc.week}` : `Poids travaillé · ${frDate(sc.selected)}`} value={`${t(total)} t`} sub={`${Math.round(total).toLocaleString('fr-FR')} kg`} hl />
        <Kpi label="Moyenne par jour saisi" value={entered.length ? `${t(total / entered.length)} t` : '–'} sub={`${entered.length} jour(s)`} />
        <Kpi label="Meilleur jour" value={day(best) ? `${t(day(best))} t` : '–'} sub={day(best) ? frShort(best) : ''} />
        <Kpi label="Lignes comptées" value={lines.filter((l) => l.worked > 0).length} sub={`${lines.length} ligne(s) avec repères`} />
        <Kpi label="Activités sans repère" value={without} sub={without ? 'non comptées : choisissez leurs repères' : 'tout est compté'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Poids travaillé par jour (t) · semaine {sc.week}</SectionTitle>
          <Bars items={days.map((d) => ({ label: frShort(d), value: day(d), text: t(day(d)) }))} />
        </section>
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Poids travaillé par semaine (t) · 8 dernières semaines</SectionTitle>
          <Bars items={weeks.map((m) => ({ label: `S${isoWeek(m)}`, value: weekTotal(m), text: t(weekTotal(m)) }))} />
        </section>
      </div>

      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <SectionTitle right={<span className="text-xs text-slate-400">en tonnes</span>}>Par projet et par équipement · semaine {sc.week}</SectionTitle>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-[10.5px] uppercase tracking-wider text-steel">
              <tr>
                <th className="px-4 py-1.5 text-left">Équipement</th>
                {days.map((d) => (
                  <th key={d} className={`px-2 py-1.5 text-right capitalize ${sc.selected === d ? 'text-white' : ''}`}>
                    {frShort(d)}
                  </th>
                ))}
                <th className="px-4 py-1.5 text-right">Semaine</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const list = table.filter((r) => r.projet === p);
                return [
                  <tr key={p} className="border-t border-navy-700 bg-navy-850/60 font-bold">
                    <td className="px-4 py-1.5 text-accent">{p}</td>
                    {days.map((d) => (
                      <td key={d} className="px-2 py-1.5 text-right tabular-nums">
                        {t(list.reduce((s, r) => s + (r.byDay[d] ?? 0), 0))}
                      </td>
                    ))}
                    <td className="px-4 py-1.5 text-right tabular-nums text-white">{t(list.reduce((s, r) => s + r.total, 0))}</td>
                  </tr>,
                  ...list.map((r) => (
                    <tr key={p + r.tank} className="border-t border-navy-800">
                      <td className="px-4 py-1.5">
                        <span className="font-semibold">{r.tank}</span> <span className="text-xs text-slate-500">{r.name}</span>
                      </td>
                      {days.map((d) => (
                        <td key={d} className={`px-2 py-1.5 text-right tabular-nums ${r.byDay[d] ? 'text-slate-200' : 'text-slate-600'}`}>
                          {r.byDay[d] ? t(r.byDay[d]) : '–'}
                        </td>
                      ))}
                      <td className="px-4 py-1.5 text-right font-semibold tabular-nums">{t(r.total)}</td>
                    </tr>
                  )),
                ];
              })}
              {!table.length && (
                <tr>
                  <td colSpan={days.length + 2} className="px-4 py-8 text-center text-slate-400">
                    Aucun poids cette semaine. Choisissez les repères des activités (bouton « Repères » de chaque ligne) et renseignez leur avancement.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <SectionTitle right={<span className="text-xs text-slate-400">poids des repères × progression du jour</span>}>
          Détail des lignes · {sc.selected === 'WEEK' ? `semaine ${sc.week}` : frDate(sc.selected)}
        </SectionTitle>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead className="text-[10.5px] uppercase tracking-wider text-steel">
              <tr>
                <th className="px-3 py-1.5 text-left">Jour</th>
                <th className="px-3 py-1.5 text-left">Équipement</th>
                <th className="px-3 py-1.5 text-left">Activité</th>
                <th className="px-3 py-1.5 text-left">Repères</th>
                <th className="px-3 py-1.5 text-right">Poids repères</th>
                <th className="px-3 py-1.5 text-right">Avancement</th>
                <th className="px-3 py-1.5 text-right">Travaillé</th>
              </tr>
            </thead>
            <tbody>
              {lines
                .slice()
                .sort((a, b) => a.date.localeCompare(b.date) || b.worked - a.worked)
                .map((l) => (
                  <tr key={l.date + l.a.id} className="border-t border-navy-800">
                    <td className="whitespace-nowrap px-3 py-1.5 capitalize text-slate-400">{frShort(l.date)}</td>
                    <td className="px-3 py-1.5">
                      <span className="text-xs font-bold text-accent">{l.a.projet}</span> {tankOf(l)}
                    </td>
                    <td className="max-w-[280px] truncate px-3 py-1.5" title={l.a.activite}>
                      {l.a.activite}
                    </td>
                    <td className="max-w-[200px] truncate px-3 py-1.5 font-mono text-xs text-slate-300" title={piecesQtyText(l.a)}>
                      {piecesQtyText(l.a)}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-sky-300">{kgText(l.kg)}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-slate-300">
                      {l.from} % → {l.to} %
                    </td>
                    <td className={`px-3 py-1.5 text-right font-bold tabular-nums ${l.worked > 0 ? 'text-white' : 'text-slate-600'}`}>{kgText(l.worked)}</td>
                  </tr>
                ))}
              {!lines.length && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                    Aucune ligne avec repères sur cette période.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
