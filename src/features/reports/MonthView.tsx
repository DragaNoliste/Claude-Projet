/** "Mois (4 semaines)": the four weeks ending with the selected one, side by side, and per project. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { db } from '../../shared/db';
import { useLive } from '../../shared/live';
import { monthOverview, type MonthProject } from '../../core';
import type { ProgressSnapshot } from '../progress/parse';
import type { ReportsStore } from './useReports';
import { Bars } from './WeekViews';
import { Kpi, SectionTitle } from './ui';
import { frDate } from './logic';

const num = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const tonnes = (kg: number) => `${num(kg / 1000, 2)} t`;
const delivered = (v: number | null) => (v === null ? '—' : `${v > 0 ? '+' : ''}${num(v, 1)} t`);

export function MonthView({ rs, onWeek }: { rs: ReportsStore; onWeek: (date: string) => void }) {
  const [snaps, setSnaps] = useState<ProgressSnapshot[]>([]);
  const load = useCallback(() => {
    db.kvPrefix<ProgressSnapshot>('progress:')
      .then((l) => setSnaps(l.map(([, v]) => v).filter(Boolean)))
      .catch(() => setSnaps([]));
  }, []);
  useEffect(load, [load]);
  useLive(useCallback((e) => e.key.startsWith('progress:') && load(), [load]));
  const m = useMemo(() => monthOverview(rs.reports, rs.settings!, snaps, rs.date), [rs.reports, rs.settings, snaps, rs.date]);
  const t = m.total;
  const range = `S${m.weeks[0].week} → S${m.weeks[m.weeks.length - 1].week}`;
  const bars = (f: (w: (typeof m.weeks)[number]) => number, text: (v: number) => string) => m.weeks.map((w) => ({ label: `S${w.week}`, value: f(w), text: text(f(w)) }));

  const rows: [string, (w: Omit<(typeof m.weeks)[number], 'week' | 'key' | 'from' | 'to'>) => string][] = [
    ['Jours saisis', (w) => String(w.days)],
    ['Effectif moyen / jour', (w) => (w.days ? num(w.people, 1) : '—')],
    ['Heures', (w) => `${num(w.hours)} h`],
    ['Activités (lignes distinctes)', (w) => String(w.activities)],
    ['Activités terminées', (w) => String(w.done)],
    ['Taux de réalisation', (w) => (w.activities ? `${num((w.done / w.activities) * 100)} %` : '—')],
    ['En attente (dernier jour)', (w) => String(w.waiting)],
    ['Poids travaillé', (w) => tonnes(w.kg)],
    ['Livré (fichiers de suivi)', (w) => delivered(w.deliveredT)],
    ['Accidents / presqu’accidents', (w) => `${w.hse.accidents} / ${w.hse.presqu}`],
    ['Contrôles qualité / non-conformités', (w) => `${w.hse.cq} / ${w.hse.nc}`],
  ];
  const cell = (x: MonthProject | undefined) =>
    !x || (!x.hours && !x.activities && !x.kg && x.deliveredT === null) ? (
      <span className="text-slate-600">—</span>
    ) : (
      <>
        <p className="font-semibold text-white">{num(x.hours)} h</p>
        <p className="text-[11px] text-slate-400">
          {x.done}/{x.activities} term.
        </p>
        {x.kg > 0 && <p className="text-[11px] text-sky-300">{tonnes(x.kg)}</p>}
        {x.deliveredT !== null && <p className="text-[11px] text-accent">livré {delivered(x.deliveredT)}</p>}
      </>
    );
  const head = (
    <tr>
      <th className="px-4 py-1.5 text-left" />
      {m.weeks.map((w) => (
        <th key={w.key} className="px-3 py-1.5 text-right">
          <button type="button" className="rounded px-1 uppercase hover:bg-accent/15 hover:text-white" title="Ouvrir cette semaine" onClick={() => onWeek(w.from)}>
            Semaine {w.week}
          </button>
          <span className="block text-[10px] font-normal normal-case text-slate-500">
            {frDate(w.from).slice(0, 5)} → {frDate(w.to).slice(0, 5)}
          </span>
        </th>
      ))}
      <th className="px-4 py-1.5 text-right text-white">4 semaines</th>
    </tr>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label={`Heures · ${range}`} value={`${num(t.hours)} h`} sub={`${t.days} jour(s) saisi(s)`} hl />
        <Kpi label="Effectif moyen / jour" value={t.days ? num(t.people, 1) : '–'} />
        <Kpi label="Activités" value={t.activities} sub={`${t.done} terminée(s)`} />
        <Kpi label="Poids travaillé" value={tonnes(t.kg)} sub="repères × progression" />
        <Kpi label="Livré (Excel)" value={delivered(t.deliveredT)} sub="gain sur les 4 semaines" />
        <Kpi label="En attente" value={t.waiting} sub="au dernier jour saisi" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Heures par semaine</SectionTitle>
          <Bars
            items={bars(
              (w) => w.hours,
              (v) => `${num(v)} h`,
            )}
          />
        </section>
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Activités terminées par semaine</SectionTitle>
          <Bars
            items={bars(
              (w) => w.done,
              (v) => String(v),
            )}
          />
        </section>
        <section className="rounded-lg border border-navy-700 bg-navy-900/80">
          <SectionTitle>Poids travaillé par semaine (t)</SectionTitle>
          <Bars
            items={bars(
              (w) => w.kg / 1000,
              (v) => num(v, 2),
            )}
          />
        </section>
      </div>

      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <SectionTitle>Vue d’ensemble des 4 semaines</SectionTitle>
        <div className="overflow-x-auto pb-2">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-[10.5px] uppercase tracking-wider text-steel">{head}</thead>
            <tbody className="tabular-nums">
              {rows.map(([label, f]) => (
                <tr key={label} className="border-t border-navy-800">
                  <td className="px-4 py-1.5 text-slate-300">{label}</td>
                  {m.weeks.map((w) => (
                    <td key={w.key} className={`px-3 py-1.5 text-right ${w.days ? '' : 'text-slate-600'}`}>
                      {f(w)}
                    </td>
                  ))}
                  <td className="px-4 py-1.5 text-right font-bold text-white">{f(t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <SectionTitle right={<span className="text-xs text-slate-400">heures · terminées / activités · poids travaillé · livré</span>}>Par projet</SectionTitle>
        <div className="overflow-x-auto pb-2">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-[10.5px] uppercase tracking-wider text-steel">{head}</thead>
            <tbody className="tabular-nums">
              {m.projects.map((p) => (
                <tr key={p} className="border-t border-navy-800 align-top">
                  <td className="px-4 py-1.5 font-bold text-accent">{p}</td>
                  {m.weeks.map((w) => (
                    <td key={w.key} className="px-3 py-1.5 text-right">
                      {cell(w.projects[p])}
                    </td>
                  ))}
                  <td className="px-4 py-1.5 text-right">{cell(t.projects[p])}</td>
                </tr>
              ))}
              {!m.projects.length && (
                <tr>
                  <td colSpan={m.weeks.length + 2} className="px-4 py-8 text-center text-slate-400">
                    Aucune donnée sur ces 4 semaines.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-[11px] text-slate-500">
        Les 4 semaines se terminent par la semaine choisie en haut (flèches). Les heures et activités viennent des rapports de cet espace ; « Livré » vient des fichiers de suivi Excel de tout le
        projet.
      </p>
    </div>
  );
}
