/**
 * "Suivi projet": by project and by tank, the S-curve (planned, baseline, actual), late activities, milestones of the next
 * four weeks, forecast end against the contractual date, crew, delivered parts, activities to confirm. No money.
 * Reuses planning.ts (forecast at the pace of the weekly files) without changing it.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../account/auth';
import { inputCls } from '../../shared/ui';
import { versionedKv } from '../../shared/db';
import {
  addDays,
  computeSchedule,
  forecast,
  frDate,
  listWeeks,
  pendingConfirmations,
  plannedCrew,
  plannedCurve,
  toISO,
  weekMonday,
  workDates,
  type ScheduleDoc,
  type WeekSnapshot,
} from '../../core';
import { autoFor } from './api';
import { useProjects, useSchedule } from './ScheduleApp';
const fr = (v: number, d = 0) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

export function TrackingPage() {
  const auth = useAuth();
  const projects = useProjects();
  const [project, setProject] = useState<string | null>(() => localStorage.getItem('ipa-schedule-project'));
  useEffect(() => {
    if (projects?.length && (!project || !projects.includes(project))) setProject(projects[0]);
  }, [projects, project]);
  if (auth.cloud) {
    return (
      <div className="mx-auto max-w-3xl p-6 text-center text-slate-300">
        <h2 className="text-lg font-bold text-white">Suivi projet</h2>
        <p className="mt-2">Disponible en mode local : le planning est enregistré par le serveur de l’entreprise.</p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1500px] space-y-3 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h2 className="text-lg font-bold text-white">Suivi projet</h2>
          <p className="text-xs text-slate-400">Avancement prévu contre réel, retards, jalons, délai contractuel.</p>
        </div>
        {projects && projects.length > 0 && (
          <select aria-label="Projet" className={`${inputCls} w-auto`} value={project ?? ''} onChange={(e) => { setProject(e.target.value); localStorage.setItem('ipa-schedule-project', e.target.value); }}>
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        )}
      </div>
      {projects && !projects.length && <p className="rounded-lg border border-navy-700 bg-navy-900/60 p-4 text-sm text-slate-300">Aucun projet avec des pièces.</p>}
      {project && <Tracking key={project} project={project} />}
    </div>
  );
}

function Tracking({ project }: { project: string }) {
  const s = useSchedule(project);
  const [scope, setScope] = useState('');
  const [weeks, setWeeks] = useState<WeekSnapshot[]>([]);
  const today = toISO(new Date());
  useEffect(() => {
    let live = true;
    listWeeks(versionedKv, project).then((w) => live && setWeeks(w)).catch(() => live && setWeeks([]));
    return () => {
      live = false;
    };
  }, [project]);
  const doc = s.stored?.doc ?? null;

  const view = useMemo(() => {
    if (!doc) return null;
    const sub: ScheduleDoc = scope ? { ...doc, activities: doc.activities.filter((a) => a.tank === scope).map((a) => ({ ...a, deps: a.deps.filter((d) => doc.activities.find((x) => x.id === d.from)?.tank === scope) })) } : doc;
    const auto = autoFor(sub, s.figs);
    const r = computeSchedule(sub, { auto, dataDate: doc.dataDate ?? today });
    return r.ok ? { sub, r } : { error: r.error };
  }, [doc, scope, s.figs, today]);

  if (s.error) return <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{s.error}</p>;
  if (!s.stored) return <p className="p-4 text-sm text-slate-400">Chargement…</p>;
  if (!doc) return <p className="rounded-lg border border-navy-700 bg-navy-900/60 p-4 text-sm text-slate-300">Pas de planning pour ce projet : créez-le d’abord dans l’onglet Planning.</p>;
  if (!view || 'error' in view) return <p className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{view && 'error' in view ? view.error : 'Calcul impossible.'}</p>;
  const { sub, r } = view;

  // curves
  const start = r.start < today ? r.start : today;
  const end = (r.finish > today ? r.finish : today) > (doc.contractEnd ?? '') ? (r.finish > today ? r.finish : today) : (doc.contractEnd ?? r.finish);
  const dates = workDates(doc.calendar, start, end);
  const planned = plannedCurve(sub, r.rows, dates);
  const base = doc.baseline ? plannedCurve(sub, r.rows, dates, true) : null;
  const actual = weeks
    .map((w) => ({ date: addDays(weekMonday(w.week), 5), value: scope ? (w.tanks.find((t) => t.code === scope)?.fabrication ?? null) : w.total.fabrication }))
    .filter((p) => p.value !== null && p.date >= start);
  const fc = forecast(actual);
  const idxToday = Math.max(0, dates.findIndex((d) => d >= today));
  const plannedToday = planned[idxToday] ?? (today > end ? 1 : 0);
  const figs = [...s.figs.entries()].filter(([c]) => !scope || c === scope).map(([, f]) => f);
  const kg = figs.reduce((t, f) => t + f.kg, 0);
  const realFab = kg ? figs.reduce((t, f) => t + f.fig.fabrication * f.kg, 0) / kg : 0;
  const parts = figs.reduce((t, f) => t + f.parts, 0);
  const delivered = figs.reduce((t, f) => t + f.delivered, 0);
  const crewToday = plannedCrew(sub, r.rows, today, today)[0]?.crew ?? 0;
  const crewReal = s.crew.get(today) ?? [...s.crew.entries()].filter(([d]) => d <= today).sort(([a], [b]) => b.localeCompare(a))[0]?.[1];
  const late = r.rows.filter((x) => x.status === 'late');
  const horizon = addDays(today, 28);
  const ahead = sub.activities.filter((a) => a.milestone && r.byId.get(a.id) && r.byId.get(a.id)!.finish >= today && r.byId.get(a.id)!.finish <= horizon);
  const finishing = sub.activities.filter((a) => !a.milestone && r.byId.get(a.id)!.status !== 'done' && r.byId.get(a.id)!.finish <= horizon && r.byId.get(a.id)!.finish >= today);
  const delay = r.delayToContract;
  const gap = realFab - plannedToday;
  const pend = pendingConfirmations(doc).length;
  const tanksList = [...new Set(doc.activities.map((a) => a.tank).filter((t): t is string => !!t))];
  const nameOf = (id: string) => sub.activities.find((a) => a.id === id)?.name ?? id;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-400">
          Vue :{' '}
          <select className={`${inputCls} inline-block w-auto`} value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Réservoir">
            <option value="">Tout le projet</option>
            {tanksList.map((t) => (
              <option key={t} value={t}>
                {s.figs.get(t)?.name ?? t}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4 xl:grid-cols-8">
        <K label="Fabrication réelle" value={`${fr(realFab * 100, 1)} %`} sub="pondérée au kg" />
        <K label="Prévu aujourd’hui" value={`${fr(plannedToday * 100, 1)} %`} sub="courbe du planning" />
        <K label="Écart" value={`${gap >= 0 ? '+' : ''}${fr(gap * 100, 1)} pts`} tone={gap < -0.02 ? 'text-red-300' : 'text-emerald-300'} sub={gap < -0.02 ? 'en retard' : 'dans le prévu'} />
        <K label="Fin prévue" value={frDate(r.finish)} sub={doc.contractEnd ? `contrat ${frDate(doc.contractEnd)}` : 'sans date contractuelle'} />
        <K label="Délai" value={delay === null ? '—' : `${delay > 0 ? '+' : ''}${delay} j`} tone={delay !== null && delay > 0 ? 'text-red-300' : 'text-emerald-300'} sub={delay === null ? 'pas de date contractuelle' : delay > 0 ? 'après la date contractuelle' : 'avant la date contractuelle'} />
        <K label="Fin au rythme réel" value={fc.done ? 'terminé' : fc.date ? frDate(fc.date) : '—'} sub={fc.date ? `${fr((fc.perDay ?? 0) * 700, 1)} pts / semaine` : 'rythme insuffisant'} />
        <K label="Effectif aujourd’hui" value={`${crewReal ?? '—'} / ${crewToday}`} sub="réel / prévu" />
        <K label="Repères livrés" value={`${delivered} / ${parts}`} sub={pend ? `${pend} activité(s) à confirmer` : 'rien à confirmer'} />
      </div>

      <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-3" aria-label="Courbe en S">
        <h3 className="text-sm font-bold text-white">Courbe en S : avancement prévu et réel</h3>
        <SCurve dates={dates} planned={planned} base={base} actual={actual} today={today} contract={doc.contractEnd} />
      </section>

      <div className="grid gap-3 lg:grid-cols-3">
        <List title={`Activités en retard (${late.length})`} empty="Aucune activité en retard.">
          {late.slice(0, 12).map((x) => (
            <li key={x.id} className="flex justify-between gap-2">
              <span className="truncate">{nameOf(x.id)}</span>
              <span className="tabular-nums text-red-300">{frDate(x.finish)} · {fr(x.progress * 100)} %</span>
            </li>
          ))}
        </List>
        <List title="Jalons des 4 prochaines semaines" empty="Aucun jalon dans les 4 semaines.">
          {ahead.map((a) => (
            <li key={a.id} className="flex justify-between gap-2">
              <span className="truncate">◆ {a.name}</span>
              <span className="tabular-nums">{frDate(r.byId.get(a.id)!.finish)}</span>
            </li>
          ))}
        </List>
        <List title="Activités qui se terminent dans 4 semaines" empty="Aucune.">
          {finishing.slice(0, 12).map((a) => (
            <li key={a.id} className="flex justify-between gap-2">
              <span className="truncate">{a.name}</span>
              <span className="tabular-nums">{frDate(r.byId.get(a.id)!.finish)}</span>
            </li>
          ))}
        </List>
      </div>
    </>
  );
}

function K({ label, value, sub, tone = 'text-white' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-steel">{label}</p>
      <p className={`mt-0.5 text-lg font-bold tabular-nums ${tone}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400">{sub}</p>}
    </div>
  );
}
function List({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-3">
      <h3 className="text-sm font-bold text-white">{title}</h3>
      {children.length ? <ul className="mt-2 space-y-1 text-xs text-slate-200">{children}</ul> : <p className="mt-2 text-xs text-slate-400">{empty}</p>}
    </section>
  );
}

function SCurve({ dates, planned, base, actual, today, contract }: { dates: string[]; planned: number[]; base: number[] | null; actual: { date: string; value: number | null }[]; today: string; contract?: string }) {
  const W = 900;
  const H = 260;
  const P = { l: 40, r: 12, t: 14, b: 26 };
  const n = dates.length;
  if (n < 2) return <p className="text-xs text-slate-400">Pas assez de jours pour tracer la courbe.</p>;
  const x = (d: string) => {
    const i = dates.findIndex((z) => z >= d);
    const k = i < 0 ? n - 1 : i;
    return P.l + (k / (n - 1)) * (W - P.l - P.r);
  };
  const y = (v: number) => P.t + (1 - Math.min(1, Math.max(0, v))) * (H - P.t - P.b);
  const path = (s: number[]) => s.map((v, i) => `${i ? 'L' : 'M'}${(P.l + (i / (n - 1)) * (W - P.l - P.r)).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(n / 9));
  const act = actual.filter((a) => a.value !== null) as { date: string; value: number }[];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Courbe en S : prévu ${Math.round((planned[planned.length - 1] ?? 0) * 100)} % à la fin, réel ${act.length ? Math.round(act[act.length - 1].value * 100) : 0} % à la dernière clôture`}>
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line x1={P.l} x2={W - P.r} y1={y(g)} y2={y(g)} className="stroke-navy-700" />
          <text x={P.l - 5} y={y(g) + 3} textAnchor="end" fontSize={10} className="fill-slate-500">{g * 100} %</text>
        </g>
      ))}
      {dates.map((d, i) => (i % step === 0 ? <text key={d} x={P.l + (i / (n - 1)) * (W - P.l - P.r)} y={H - 8} fontSize={10} textAnchor="middle" className="fill-slate-400">{d.slice(8)}/{d.slice(5, 7)}</text> : null))}
      {contract && contract >= dates[0] && contract <= dates[n - 1] && <line x1={x(contract)} x2={x(contract)} y1={P.t} y2={H - P.b} className="stroke-amber-400" strokeDasharray="6 4" />}
      {base && <path d={path(base)} fill="none" strokeWidth={2} strokeDasharray="2 4" className="stroke-slate-400" />}
      <path d={path(planned)} fill="none" strokeWidth={2.5} className="stroke-brand-light" />
      {act.length > 0 && <polyline fill="none" strokeWidth={2.5} className="stroke-emerald-400" points={act.map((a) => `${x(a.date)},${y(a.value)}`).join(' ')} />}
      {act.map((a) => (
        <circle key={a.date} cx={x(a.date)} cy={y(a.value)} r={3.5} className="fill-emerald-400">
          <title>{`${frDate(a.date)} : réel ${fr(a.value * 100, 1)} %`}</title>
        </circle>
      ))}
      <line x1={x(today)} x2={x(today)} y1={P.t} y2={H - P.b} className="stroke-accent" strokeWidth={1.5} />
      <g fontSize={10.5} className="fill-slate-300">
        <line x1={P.l} x2={P.l + 18} y1={8} y2={8} className="stroke-brand-light" strokeWidth={2.5} />
        <text x={P.l + 22} y={11}>Prévu</text>
        {base && (
          <>
            <line x1={P.l + 80} x2={P.l + 98} y1={8} y2={8} className="stroke-slate-400" strokeWidth={2} strokeDasharray="2 4" />
            <text x={P.l + 102} y={11}>Référence</text>
          </>
        )}
        <line x1={P.l + 180} x2={P.l + 198} y1={8} y2={8} className="stroke-emerald-400" strokeWidth={2.5} />
        <text x={P.l + 202} y={11}>Réel (fabrication, clôtures hebdomadaires)</text>
      </g>
    </svg>
  );
}
