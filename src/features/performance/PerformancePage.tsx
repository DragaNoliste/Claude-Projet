/**
 * Pilotage (phase 4): where each project and tank stands against its planning, the forecast at the pace of the
 * weekly follow-up files, man-hours vs budget, labour cost vs budget (administrator and managers) and productivity.
 * Every figure is computed by the shared core (see ./api.ts).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { db, kvUpdate } from '../../shared/db';
import { getPerf, type Perf } from './api';
import { useLive } from '../../shared/live';
import { navigate } from '../../shared/nav';
import { useAuth } from '../account/auth';
import { frDate, type CostSettings, type Plan, type Planning, type ProjectPerf, type ScheduleStatus, type TankPerf } from '../../core';
import type { ReportSettings } from '../reports/types';
import { JourneyPilotage } from '../journey/JourneyPanel';

const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d })} %`);
const num = (v: number, d = 0) => v.toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
export const STATUS_STYLE: Record<ScheduleStatus, string> = {
  terminé: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
  'en avance': 'border-sky-400/40 bg-sky-500/15 text-sky-200',
  'à l’heure': 'border-teal-400/40 bg-teal-500/10 text-teal-200',
  'à risque': 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  'en retard': 'border-red-400/40 bg-red-500/15 text-red-200',
  'sans planning': 'border-slate-500/40 bg-slate-500/10 text-slate-400',
};
export function ScheduleChip({ s }: { s: ScheduleStatus }) {
  return <span className={`inline-flex whitespace-nowrap rounded border px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${STATUS_STYLE[s]}`}>{s}</span>;
}

/** Progress bar with the planned position as a marker. */
function PlanBar({ actual, planned }: { actual: number | null; planned: number | null }) {
  return (
    <div className="relative h-3 overflow-hidden rounded bg-navy-800" title={`Réel ${pct(actual)} · prévu aujourd’hui ${pct(planned)}`}>
      {actual !== null && <div className="h-full rounded-r bg-accent" style={{ width: `${Math.min(1, actual) * 100}%` }} />}
      {planned !== null && <div className="absolute inset-y-0 w-0.5 bg-white" style={{ left: `calc(${Math.min(1, planned) * 100}% - 1px)` }} />}
    </div>
  );
}
function Budget({ used, budget, unit }: { used: number; budget: number | null; unit: string }) {
  const r = budget ? used / budget : null;
  return (
    <div title={budget ? `${num(used)} / ${num(budget)} ${unit}` : 'pas de budget'}>
      <div className="h-2 overflow-hidden rounded bg-navy-800">
        {r !== null && <div className={`h-full rounded-r ${r > 1 ? 'bg-red-400' : r > 0.9 ? 'bg-amber-400' : 'bg-brand-light'}`} style={{ width: `${Math.min(1, r) * 100}%` }} />}
      </div>
      <p className="mt-0.5 text-[11px] text-slate-400">
        {num(used)} {unit}
        {budget ? ` / ${num(budget)} (${pct(r)})` : ' · pas de budget'}
      </p>
    </div>
  );
}

export function PerformancePage() {
  const auth = useAuth();
  const [p, setP] = useState<Perf | null>(null);
  const [error, setError] = useState('');
  const [project, setProject] = useState<string>('');
  const [settings, setSettings] = useState(false);
  const [onlyLate, setOnlyLate] = useState(false);
  const load = useCallback(() => {
    getPerf()
      .then((d) => {
        setP(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  useLive(useCallback((e) => /^(report|progress|planning|costSettings|reportSettings|link)/.test(e.key) && load(), [load]));

  const main = useMemo(() => (p ? p.projects.filter((x) => x.weight > 0 || x.plan) : []), [p]);
  const sel = project || main[0]?.project || p?.projects[0]?.project || '';
  if (error) return <p className="p-6 text-sm text-red-300">Lecture impossible : {error}</p>;
  if (!p) return <p className="p-6 text-sm text-slate-400">Calcul du pilotage…</p>;

  const cur = p.currency ?? '';
  const others = p.projects.filter((x) => !main.includes(x) && x.hours > 0);
  const weeks = p.weeks.filter((w) => w.project === sel).slice(-12);
  const tanks = p.tanks
    .filter((t) => t.project === sel && (!onlyLate || t.schedule.status === 'en retard' || t.schedule.status === 'à risque'))
    .sort((a, b) => (b.schedule.delayDays ?? -1e9) - (a.schedule.delayDays ?? -1e9) || (a.delivered ?? 0) - (b.delivered ?? 0));
  const noPlan = !main.some((x) => x.planned !== null);

  return (
    <div className="mx-auto w-full max-w-[1800px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-900/80 p-3">
        <div className="mr-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Icon name="gauge" className="h-5 w-5 text-accent" /> Pilotage
          </h2>
          <p className="text-xs text-slate-400">
            Prévu / réel (fichiers de suivi), prévision au rythme des dernières semaines, heures{p.seesCosts ? ', coûts' : ''} et productivité · au {frDate(p.today)}
          </p>
        </div>
        {(auth.canEdit || auth.isManager) && (
          <Button className="ml-auto" variant="secondary" icon="calendar" onClick={() => setSettings(true)}>
            Planning, budgets{p.seesCosts ? ' et taux' : ''}
          </Button>
        )}
      </div>

      {noPlan && (
        <p className="rounded border border-sky-400/30 bg-sky-500/10 px-3 py-2 text-sm text-sky-100">
          Aucune date prévue pour l’instant : saisissez les dates de début et de fin (livraison) des projets — ou des réservoirs dans leur fiche — pour comparer le prévu et le réel. Les fichiers de
          suivi n’en contiennent pas.
        </p>
      )}
      {p.seesCosts && p.missingRates.length > 0 && (
        <p className="rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
          Taux horaire manquant pour {p.missingRates.length} métier(s) ({p.missingRates.slice(0, 6).join(', ')}
          {p.missingRates.length > 6 ? '…' : ''}) : leurs heures ne sont pas comptées dans les coûts.
        </p>
      )}

      {/* projects */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {main.map((x) => (
          <ProjectCard key={x.project} x={x} cur={cur} seesCosts={p.seesCosts} selected={x.project === sel} onSelect={() => setProject(x.project)} />
        ))}
      </div>
      {others.length > 0 && (
        <p className="text-xs text-slate-400">
          Autres projets (heures, sans fichier de suivi) :{' '}
          {others.map((x) => (
            <span key={x.project} className="mr-3">
              <b className="text-slate-200">{x.project}</b> {num(x.hours)} h{p.seesCosts && x.cost ? ` · ${num(x.cost.amount)} ${cur}` : ''}
            </span>
          ))}
        </p>
      )}

      <JourneyPilotage />

      {/* weeks of the selected project */}
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.12em]">
            Heures par semaine · <span className="text-accent">{sel}</span>
          </p>
          <WeekBars items={weeks.map((w) => ({ label: `S${+w.week.split('-W')[1]}`, value: w.hours, text: `${num(w.hours)} h` }))} unit="h" />
        </section>
        <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.12em]">
            Tonnes livrées par semaine (fichier de suivi) · <span className="text-accent">{sel}</span>
          </p>
          <WeekBars
            items={weeks.filter((w) => w.deliveredT !== null).map((w) => ({ label: `S${+w.week.split('-W')[1]}`, value: w.deliveredT!, text: `${num(w.deliveredT!, 1)} t` }))}
            unit="t"
            accent
          />
          <p className="mt-1 text-[11px] text-slate-500">Une valeur négative = le fichier a été corrigé à la baisse cette semaine-là.</p>
        </section>
      </div>

      {/* tanks of the selected project */}
      <section className="rounded-lg border border-navy-700 bg-navy-900/80">
        <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-4 py-2.5">
          <p className="text-xs font-bold uppercase tracking-[0.12em]">
            Réservoirs · <span className="text-accent">{sel}</span> · {tanks.length}
          </p>
          <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-300">
            <input type="checkbox" className="accent-[var(--color-accent)]" checked={onlyLate} onChange={(e) => setOnlyLate(e.target.checked)} /> en retard / à risque seulement
          </label>
        </div>
        <div className="max-h-[520px] overflow-auto">
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="sticky top-0 bg-navy-900 text-[10.5px] uppercase tracking-wider text-steel">
              <tr>
                <th className="px-3 py-1.5 text-left">Réservoir</th>
                <th className="px-2 py-1.5 text-left">Planning</th>
                <th className="w-48 px-2 py-1.5 text-left">Livré / prévu</th>
                <th className="px-2 py-1.5 text-left">Fin prévue</th>
                <th className="px-2 py-1.5 text-left">Prévision</th>
                <th className="px-2 py-1.5 text-right">Retard</th>
                <th className="px-2 py-1.5 text-right">Heures</th>
                {p.seesCosts && <th className="px-2 py-1.5 text-right">Coût</th>}
                {p.seesCosts && <th className="px-3 py-1.5 text-right">Coût/kg</th>}
              </tr>
            </thead>
            <tbody>
              {tanks.map((t) => (
                <TankRow key={t.id} t={t} cur={cur} seesCosts={p.seesCosts} />
              ))}
              {!tanks.length && (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-slate-400">
                    Aucun réservoir.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-[11px] text-slate-500">
        Prévu : droite entre la date de début (0 %) et la date de fin = livraison (100 %). Prévision : rythme de livraison des 4 dernières semaines importées, prolongé jusqu’à 100 %. Retard =
        prévision − fin prévue (plus de 7 jours = en retard).
        {p.seesCosts && ' Coût = heures × taux du métier ; le coût d’un projet vient de son effectif (aucune heure comptée deux fois), celui d’un réservoir de ses lignes de rapport.'}
      </p>

      {settings && <SettingsModal perf={p} onClose={() => setSettings(false)} onSaved={load} />}
    </div>
  );
}

function ProjectCard({ x, cur, seesCosts, selected, onSelect }: { x: ProjectPerf; cur: string; seesCosts: boolean; selected: boolean; onSelect: () => void }) {
  const s = x.schedule;
  return (
    <button type="button" onClick={onSelect} className={`rounded-lg border bg-navy-900/80 p-4 text-left transition-colors ${selected ? 'border-accent' : 'border-navy-700 hover:border-navy-600'}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-lg font-extrabold tracking-wide text-white">{x.project}</p>
          <p className="text-xs text-slate-400">
            {x.tanks} réservoir(s) · {num(x.weight, 1)} t{x.plan?.start && x.plan?.end ? ` · ${frDate(x.plan.start)} → ${frDate(x.plan.end)}` : ''}
          </p>
        </div>
        <ScheduleChip s={s.status} />
      </div>
      <div className="mt-3 space-y-1">
        <div className="flex justify-between text-xs text-slate-300">
          <span>
            Livré <b className="text-white">{pct(x.delivered, 1)}</b> · fabrication {pct(x.fabrication)}
          </span>
          <span>prévu {pct(x.planned)}</span>
        </div>
        <PlanBar actual={x.delivered} planned={x.planned} />
        <p className="text-[11px] text-slate-400">
          {s.forecast.done ? 'Livraison terminée' : s.forecast.date ? `Prévision de fin : ${frDate(s.forecast.date)}` : 'Prévision : rythme insuffisant ou trop peu de semaines'}
          {s.delayDays !== null && <span className={s.delayDays > 7 ? 'text-red-300' : 'text-emerald-300'}> · {s.delayDays > 0 ? `${s.delayDays} j de retard` : `${-s.delayDays} j d’avance`}</span>}
          {s.forecast.perDay ? ` · ${num(s.forecast.perDay * 700, 1)} pts/sem.` : ''}
        </p>
      </div>
      <div className={`mt-3 grid gap-3 ${seesCosts ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <div>
          <p className="text-[10.5px] uppercase tracking-wider text-steel">Heures</p>
          <Budget used={x.hours} budget={x.hoursBudget} unit="h" />
        </div>
        {seesCosts && x.cost && (
          <div>
            <p className="text-[10.5px] uppercase tracking-wider text-steel">Coût main-d’œuvre</p>
            {x.cost.hoursWithoutRate > 0 && x.cost.amount === 0 ? (
              <p className="text-[11px] text-amber-300">— aucun taux horaire : coût non calculable ({num(x.cost.hoursWithoutRate)} h sans taux)</p>
            ) : (
              <Budget used={x.cost.amount} budget={x.costBudget} unit={cur} />
            )}
            {x.cost.hoursWithoutRate > 0 && x.cost.amount > 0 && (
              <p className="text-[11px] text-amber-300">
                Partiel : {num(x.cost.hoursWithoutRate)} h sur {num(x.cost.hours)} h sans taux, montant incomplet
              </p>
            )}
            {x.costAtCompletion !== null && x.cost.hoursWithoutRate === 0 && (
              <p className="text-[11px] text-slate-500">
                À terminaison ≈ {num(x.costAtCompletion)} {cur}
              </p>
            )}
          </div>
        )}
      </div>
      <p className="mt-2 text-[11px] text-slate-400">
        Productivité : {x.kgPerHour !== null ? <b className="text-white">{num(x.kgPerHour, 1)} kg/h</b> : '— (aucune ligne avec repères)'}
        {x.byStatus['en retard'] ? <span className="ml-2 text-red-300">{x.byStatus['en retard']} réservoir(s) en retard</span> : null}
        {x.byStatus['à risque'] ? <span className="ml-2 text-amber-300">{x.byStatus['à risque']} à risque</span> : null}
      </p>
    </button>
  );
}

function TankRow({ t, cur, seesCosts }: { t: TankPerf; cur: string; seesCosts: boolean }) {
  const s = t.schedule;
  return (
    <tr className="cursor-pointer border-t border-navy-800 hover:bg-navy-800/40" onClick={() => navigate({ mode: 'reservoirs', tankId: t.id })} title="Ouvrir la fiche réservoir">
      <td className="px-3 py-1.5">
        <p className="font-semibold text-white">{t.no}</p>
        <p className="max-w-[220px] truncate text-xs text-slate-500">{t.name}</p>
      </td>
      <td className="px-2 py-1.5">
        <ScheduleChip s={s.status} />
      </td>
      <td className="px-2 py-1.5">
        <PlanBar actual={t.delivered} planned={s.planned} />
        <p className="text-[11px] text-slate-400">
          {pct(t.delivered)} / {pct(s.planned)}
        </p>
      </td>
      <td className="px-2 py-1.5 text-xs text-slate-300">{t.plan?.end ? frDate(t.plan.end) : '—'}</td>
      <td className="px-2 py-1.5 text-xs text-slate-300">{s.forecast.done ? 'terminé' : s.forecast.date ? frDate(s.forecast.date) : '—'}</td>
      <td className={`px-2 py-1.5 text-right text-xs tabular-nums ${s.delayDays !== null && s.delayDays > 7 ? 'font-bold text-red-300' : 'text-slate-400'}`}>
        {s.delayDays === null ? '—' : `${s.delayDays > 0 ? '+' : ''}${s.delayDays} j`}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">
        {t.hours ? `${num(t.hours)} h` : '—'}
        {t.plan?.hoursBudget ? <span className="block text-[10px] text-slate-500">/ {num(t.plan.hoursBudget)} h</span> : null}
      </td>
      {seesCosts && <td className="px-2 py-1.5 text-right tabular-nums">{t.cost && t.cost.amount ? `${num(t.cost.amount)} ${cur}` : '—'}</td>}
      {seesCosts && <td className="px-3 py-1.5 text-right tabular-nums">{t.costPerKg !== null ? `${num(t.costPerKg, 2)} ${cur}` : '—'}</td>}
    </tr>
  );
}

/** Bars per week (one series). Negative values (corrections of the file) drawn below the line. */
function WeekBars({ items, unit, accent }: { items: { label: string; value: number; text: string }[]; unit: string; accent?: boolean }) {
  if (!items.length) return <p className="py-10 text-center text-sm text-slate-500">Pas encore de données.</p>;
  const max = Math.max(1e-9, ...items.map((i) => Math.abs(i.value)));
  return (
    <div className="flex h-44 items-end gap-2 px-1 pt-3" role="img" aria-label={`Valeurs par semaine en ${unit}`}>
      {items.map((i) => (
        <div key={i.label} className="flex flex-1 flex-col items-center gap-1" title={`${i.label} : ${i.text}`}>
          <span className="text-[11px] font-bold text-slate-200">{i.value ? i.text : ''}</span>
          <div
            className={`w-full max-w-[48px] rounded-t ${i.value < 0 ? 'bg-red-400/70' : accent ? 'bg-accent' : 'bg-brand-light/80'}`}
            style={{ height: `${Math.max(2, (Math.abs(i.value) / max) * 110)}px` }}
          />
          <span className="text-[11px] text-slate-500">{i.label}</span>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ settings
function SettingsModal({ perf, onClose, onSaved }: { perf: Perf; onClose: () => void; onSaved: () => void }) {
  const auth = useAuth();
  const [planning, setPlanning] = useState<Planning | null>(null);
  const [costs, setCosts] = useState<CostSettings | null>(null);
  const [metiers, setMetiers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void (async () => {
      setPlanning({ tanks: {}, projects: {}, ...((await db.kvGet<Planning>('planning')) ?? {}) });
      if (perf.seesCosts) setCosts({ currency: '', rates: {}, budgets: {}, ...((await db.kvGet<CostSettings>('costSettings')) ?? {}) });
      const s = await db.kvPrefix<ReportSettings>('reportSettings:');
      setMetiers([...new Set(s.flatMap(([, v]) => v?.metiers ?? []))]);
    })();
  }, [perf.seesCosts]);
  const projects = perf.projects.map((x) => x.project);
  const setPlan = (p: string, k: keyof Plan, v: string) =>
    setPlanning((cur) => {
      if (!cur) return cur;
      const plan: Plan = { ...(cur.projects[p] ?? {}) };
      if (k === 'hoursBudget') plan[k] = v === '' ? undefined : Math.max(0, +v);
      else plan[k] = v || undefined;
      return { ...cur, projects: { ...cur.projects, [p]: plan } };
    });
  const save = async () => {
    if (!planning) return;
    for (const [p, x] of Object.entries(planning.projects)) if (x.start && x.end && x.end < x.start) return toast(`${p} : la fin prévue est avant le début.`, 'error');
    setBusy(true);
    try {
      // only the project part is changed: the tank dates entered meanwhile by others are kept
      if (auth.canEdit) await kvUpdate<Planning>('planning', (cur) => ({ tanks: {}, ...(cur ?? {}), projects: planning.projects }));
      if (costs) await kvUpdate<CostSettings>('costSettings', () => costs);
      toast('Planning et budgets enregistrés.', 'success');
      onSaved();
      onClose();
    } catch (e) {
      toast(`Échec : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={() => !busy && onClose()} title="Planning, budgets et taux" wide>
      {!planning ? (
        <p className="text-sm text-slate-400">Chargement…</p>
      ) : (
        <div className="space-y-5">
          <section>
            <p className="mb-2 text-xs font-bold uppercase tracking-[0.12em]">Projets : dates prévues et budget d’heures</p>
            <table className="w-full text-sm">
              <thead className="text-[10.5px] uppercase tracking-wider text-steel">
                <tr>
                  <th className="px-2 py-1 text-left">Projet</th>
                  <th className="px-2 py-1 text-left">Début prévu</th>
                  <th className="px-2 py-1 text-left">Fin prévue (livraison)</th>
                  <th className="px-2 py-1 text-left">Budget heures</th>
                  {costs && <th className="px-2 py-1 text-left">Budget main-d’œuvre ({costs.currency || 'devise'})</th>}
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => {
                  const x = planning.projects[p] ?? {};
                  return (
                    <tr key={p} className="border-t border-navy-800">
                      <td className="px-2 py-1 font-bold text-white">{p}</td>
                      <td className="px-2 py-1">
                        <input
                          type="date"
                          aria-label={`Début prévu ${p}`}
                          disabled={!auth.canEdit}
                          className={`${inputCls} !w-auto`}
                          value={x.start ?? ''}
                          onChange={(e) => setPlan(p, 'start', e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          type="date"
                          aria-label={`Fin prévue ${p}`}
                          disabled={!auth.canEdit}
                          className={`${inputCls} !w-auto`}
                          value={x.end ?? ''}
                          onChange={(e) => setPlan(p, 'end', e.target.value)}
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input
                          type="number"
                          min={0}
                          aria-label={`Budget heures ${p}`}
                          disabled={!auth.canEdit}
                          className={`${inputCls} !w-28`}
                          value={x.hoursBudget ?? ''}
                          onChange={(e) => setPlan(p, 'hoursBudget', e.target.value)}
                        />
                      </td>
                      {costs && (
                        <td className="px-2 py-1">
                          <input
                            type="number"
                            min={0}
                            aria-label={`Budget main-d’œuvre ${p}`}
                            className={`${inputCls} !w-32`}
                            value={costs.budgets?.[p] ?? ''}
                            onChange={(e) =>
                              setCosts({ ...costs, budgets: { ...(costs.budgets ?? {}), [p]: e.target.value === '' ? (undefined as unknown as number) : Math.max(0, +e.target.value) } })
                            }
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-1 text-[11px] text-slate-500">Les dates d’un réservoir se saisissent dans sa fiche (Réservoirs) ; un projet sans dates utilise celles de ses réservoirs.</p>
          </section>
          {costs && (
            <section>
              <p className="mb-2 text-xs font-bold uppercase tracking-[0.12em]">
                Taux horaires par métier <span className="font-normal normal-case tracking-normal text-slate-400">— visibles uniquement par l’administrateur et les managers</span>
              </p>
              <label className="mb-2 flex items-center gap-2 text-sm">
                Devise
                <input
                  aria-label="Devise"
                  className={`${inputCls} !w-24`}
                  placeholder="ex. MAD"
                  value={costs.currency}
                  onChange={(e) => setCosts({ ...costs, currency: e.target.value.toUpperCase().slice(0, 6) })}
                />
              </label>
              <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {metiers.map((m) => (
                  <label key={m} className="flex items-center justify-between gap-2 text-sm">
                    <span className={`truncate ${perf.missingRates.includes(m) && !(costs.rates[m] > 0) ? 'text-amber-200' : 'text-slate-300'}`}>{m}</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      aria-label={`Taux ${m}`}
                      className={`${inputCls} !w-24 text-right`}
                      value={costs.rates[m] ?? ''}
                      onChange={(e) => {
                        const rates = { ...costs.rates };
                        if (e.target.value === '') delete rates[m];
                        else rates[m] = Math.max(0, +e.target.value);
                        setCosts({ ...costs, rates });
                      }}
                    />
                  </label>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">Taux par heure. Un métier sans taux n’est pas compté dans les coûts (signalé). Chaque modification est enregistrée dans l’historique.</p>
            </section>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Annuler
            </Button>
            <Button variant="primary" icon="check" disabled={busy} onClick={() => void save()}>
              Enregistrer
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Planning card of one tank (tank sheet): dates and hours budget (editors), planned vs actual, forecast, cost. */
export function TankPlanning({ id }: { id: string }) {
  const auth = useAuth();
  const [p, setP] = useState<Perf | null>(null);
  const [edit, setEdit] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    getPerf()
      .then(setP)
      .catch(() => setP(null));
  }, []);
  useEffect(load, [load]);
  useLive(useCallback((e) => /^(planning|costSettings|progress|report)/.test(e.key) && load(), [load]));
  const t = p?.tanks.find((x) => x.id === id);
  const proj = p?.projects.find((x) => x.project === t?.project);
  if (!p) return null;
  const s = t?.schedule;
  const save = async () => {
    if (!edit) return;
    if (edit.start && edit.end && edit.end < edit.start) return toast('La fin prévue est avant le début.', 'error');
    setBusy(true);
    try {
      await kvUpdate<Planning>('planning', (cur) => {
        const pl = { tanks: {}, projects: {}, ...(cur ?? {}) };
        const clean = Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined && v !== '')) as Plan;
        const tanks = { ...pl.tanks };
        if (Object.keys(clean).length) tanks[id] = clean;
        else delete tanks[id];
        return { ...pl, tanks };
      });
      toast('Planning du réservoir enregistré.', 'success');
      setEdit(null);
      load();
    } catch (e) {
      toast(`Échec : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
          <Icon name="calendar" className="h-4 w-4 text-accent" /> Planning{p.seesCosts ? ' et coûts' : ''}
        </p>
        {s && <ScheduleChip s={s.status} />}
        {auth.canEdit && !edit && (
          <Button size="sm" variant="ghost" icon="edit" className="ml-auto" onClick={() => setEdit({ ...(t?.plan ?? {}) })}>
            Dates prévues
          </Button>
        )}
      </div>
      {edit ? (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex flex-col gap-0.5 text-xs text-slate-300">
            Début prévu
            <input type="date" className={`${inputCls} !w-auto`} value={edit.start ?? ''} onChange={(e) => setEdit({ ...edit, start: e.target.value || undefined })} />
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-slate-300">
            Fin prévue (livraison)
            <input type="date" className={`${inputCls} !w-auto`} value={edit.end ?? ''} onChange={(e) => setEdit({ ...edit, end: e.target.value || undefined })} />
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-slate-300">
            Budget heures
            <input
              type="number"
              min={0}
              className={`${inputCls} !w-28`}
              value={edit.hoursBudget ?? ''}
              onChange={(e) => setEdit({ ...edit, hoursBudget: e.target.value === '' ? undefined : Math.max(0, +e.target.value) })}
            />
          </label>
          <Button variant="ghost" disabled={busy} onClick={() => setEdit(null)}>
            Annuler
          </Button>
          <Button variant="primary" icon="check" disabled={busy} onClick={() => void save()}>
            Enregistrer
          </Button>
        </div>
      ) : !t || !s ? (
        <p className="text-sm text-slate-500">Pas encore de données de suivi pour ce réservoir.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <p className="mb-1 text-xs text-slate-300">
              Livré <b className="text-white">{pct(t.delivered)}</b> · prévu aujourd’hui {pct(s.planned)}
              {!t.plan?.end && proj?.plan?.end && <span className="text-slate-500"> (pas de dates propres : celles du projet ne s’appliquent pas au réservoir)</span>}
            </p>
            <PlanBar actual={t.delivered} planned={s.planned} />
            <p className="mt-1 text-[11px] text-slate-400">{t.plan?.start && t.plan?.end ? `${frDate(t.plan.start)} → ${frDate(t.plan.end)}` : 'Aucune date prévue'}</p>
          </div>
          <div className="text-sm">
            <p className="text-xs uppercase tracking-wider text-steel">Prévision</p>
            <p className="text-white">{s.forecast.done ? 'Livraison terminée' : s.forecast.date ? frDate(s.forecast.date) : 'rythme insuffisant'}</p>
            {s.delayDays !== null && (
              <p className={`text-xs ${s.delayDays > 7 ? 'text-red-300' : 'text-emerald-300'}`}>{s.delayDays > 0 ? `${s.delayDays} jours de retard` : `${-s.delayDays} jours d’avance`}</p>
            )}
          </div>
          <div>
            <p className="text-xs uppercase tracking-wider text-steel">Heures</p>
            <Budget used={t.hours} budget={t.plan?.hoursBudget ?? null} unit="h" />
            {p.seesCosts && t.cost && (
              <p className="mt-1 text-[11px] text-slate-400">
                Coût des lignes :{' '}
                <b className="text-white">
                  {num(t.cost.amount)} {p.currency ?? ''}
                </b>
                {t.costPerKg !== null && ` · ${num(t.costPerKg, 2)} ${p.currency ?? ''}/kg`}
                {t.cost.hoursWithoutRate > 0 && <span className="text-amber-300"> · {num(t.cost.hoursWithoutRate)} h sans taux</span>}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
