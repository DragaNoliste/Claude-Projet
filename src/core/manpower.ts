/**
 * Effectif (staffing) and man-hours — shared core (browser + server).
 * Hours = people per trade and project × hours of the morning / afternoon slot of that project.
 */
import type { Activity, DailyReport, Effectif, ReportSettings } from '../features/reports/types.ts';
import { isFilled, matchMetier, moSlots, plain } from './activities.ts';

export function emptyEffectif(s: ReportSettings): Effectif {
  const e: Effectif = {};
  for (const m of s.metiers) {
    e[m] = {};
    for (const p of s.effectifProjects) e[m][p.name] = [0, 0];
  }
  return e;
}

export const persons = (r: DailyReport, projet: string, half: 0 | 1) => Object.values(r.effectif).reduce((s, row) => s + (row[projet]?.[half] || 0), 0);

/** People present that day on a project = max(morning, afternoon) per trade. */
export const peopleOf = (r: DailyReport, projet: string) => Object.values(r.effectif).reduce((s, row) => s + Math.max(row[projet]?.[0] || 0, row[projet]?.[1] || 0), 0);

export function hoursOf(r: DailyReport, s: ReportSettings, projet: string) {
  const p = s.effectifProjects.find((x) => x.name === projet);
  if (!p) return 0;
  return persons(r, projet, 0) * p.hours[0] + persons(r, projet, 1) * p.hours[1];
}
export const dayHours = (r: DailyReport, s: ReportSettings) => s.effectifProjects.reduce((t, p) => t + hoursOf(r, s, p.name), 0);
export const dayPeople = (r: DailyReport, s: ReportSettings) => s.effectifProjects.reduce((t, p) => t + peopleOf(r, p.name), 0);

export function metierHours(r: DailyReport, s: ReportSettings, metier: string) {
  const row = r.effectif[metier] ?? {};
  return s.effectifProjects.reduce((t, p) => t + (row[p.name]?.[0] || 0) * p.hours[0] + (row[p.name]?.[1] || 0) * p.hours[1], 0);
}
export function metierPeople(r: DailyReport, metier: string) {
  const row = r.effectif[metier] ?? {};
  return Object.values(row).reduce((t, v) => t + Math.max(v[0] || 0, v[1] || 0), 0);
}

/** Cumulated hours of a project up to and including `date`. */
export function cumulHours(all: DailyReport[], s: ReportSettings, projet: string, date: string) {
  const p = s.effectifProjects.find((x) => x.name === projet);
  return (p?.cumulStart ?? 0) + all.filter((r) => r.date <= date).reduce((t, r) => t + hoursOf(r, s, projet), 0);
}

/**
 * Man-hours of one activity line: its people (NBR) × the day's hours of its project (morning + afternoon slot).
 * Same rule as the automatic effectif (each person on a line counts for the whole day), without the
 * chef d'atelier / contremaître, who are not on the lines.
 */
export function lineHours(a: Pick<Activity, 'type' | 'nbr' | 'projet'>, s: ReportSettings) {
  if (a.type !== 'ACTIVITE') return 0;
  const p = s.effectifProjects.find((x) => x.name === a.projet);
  const n = Math.max(0, parseInt(a.nbr, 10) || 0);
  return p ? n * (p.hours[0] + p.hours[1]) : 0;
}

const isChef = (m: string) => plain(m) === 'CHEFDATELIER';
const isContremaitre = (m: string) => plain(m) === 'CONTREMAITRE';

/**
 * Effectif computed from the activities:
 *  - activity projects (SMP, PAP, PAT…): one person per trade chosen in "Main-d'œuvre", same morning and afternoon;
 *    CHEF D'ATELIER and CONTREMAÎTRE = 1 / 1 when the project has at least one activity that day, else 0;
 *  - other projects (MHS, MS…): unchanged (entered by hand).
 */
export function computeAutoEffectif(r: DailyReport, s: ReportSettings): Effectif {
  const eff: Effectif = {};
  const rows = new Set([...s.metiers, ...Object.keys(r.effectif)]);
  for (const m of rows) eff[m] = { ...(r.effectif[m] ?? {}) };
  for (const p of s.reportProjects) {
    const acts = r.activities.filter((a) => a.projet === p && a.type === 'ACTIVITE' && isFilled(a));
    const counts = new Map<string, number>();
    for (const a of acts)
      for (const t of moSlots(a, s.metiers)) {
        if (!t) continue;
        const m = matchMetier(t, s.metiers);
        counts.set(m, (counts.get(m) ?? 0) + 1);
      }
    for (const m of counts.keys()) if (!eff[m]) eff[m] = {};
    for (const m of Object.keys(eff)) {
      let n = counts.get(m) ?? 0;
      if (isChef(m) || isContremaitre(m)) n = acts.length ? 1 : 0;
      eff[m][p] = [n, n];
    }
  }
  // Drop custom rows that no longer count anybody.
  for (const m of Object.keys(eff)) if (!s.metiers.includes(m) && Object.values(eff[m]).every((v) => !v[0] && !v[1])) delete eff[m];
  return eff;
}
