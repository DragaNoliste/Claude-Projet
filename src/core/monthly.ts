/**
 * Monthly overview: 4 consecutive weeks (Monday → Sunday), the last one being the selected week.
 * Same calculations as the daily and weekly views (status, hours, weight worked): nothing is computed differently.
 */
import type { DailyReport, ReportSettings } from '../features/reports/types.ts';
import type { ProgressSnapshot } from '../features/progress/parse.ts';
import { addDays, isoWeek, isoWeekOf, mondayOf } from './dates.ts';
import { isFilled, statusOf } from './activities.ts';
import { dayHours, hoursOf, peopleOf } from './manpower.ts';
import { workedAll } from './weight.ts';

export interface MonthProject {
  hours: number;
  /** distinct activity lines worked */
  activities: number;
  /** distinct lines finished during the week */
  done: number;
  /** weight worked (kg) */
  kg: number;
  /** tonnes delivered gained in the weekly follow-up file (null = week or previous file missing) */
  deliveredT: number | null;
}

export interface MonthWeek extends MonthProject {
  /** ISO week number */
  week: number;
  /** "2026-W48" */
  key: string;
  from: string;
  to: string;
  /** reports entered */
  days: number;
  /** average people per day entered */
  people: number;
  /** waiting items on the last report of the week */
  waiting: number;
  hse: { accidents: number; presqu: number; cq: number; nc: number };
  projects: Record<string, MonthProject>;
}

export interface Month {
  weeks: MonthWeek[];
  total: Omit<MonthWeek, 'week' | 'key' | 'from' | 'to'>;
  projects: string[];
}

const emptyProject = (): MonthProject => ({ hours: 0, activities: 0, done: 0, kg: 0, deliveredT: null });
const addT = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
const keyOf = (iso: string) => {
  const w = isoWeekOf(iso);
  return `${w.year}-W${String(w.week).padStart(2, '0')}`;
};

/**
 * @param reports every report of the space (the weight worked compares each day with the previous report)
 * @param date any day of the LAST of the four weeks
 */
export function monthOverview(reports: DailyReport[], s: ReportSettings, snapshots: ProgressSnapshot[], date: string, weeks = 4): Month {
  const worked = workedAll(reports);
  const last = mondayOf(date);
  const codes = new Set<string>(s.effectifProjects.map((p) => p.name));
  // lines of the whole month, for the totals (a line running over several weeks counts once)
  const monthLines = new Map<string, { p: string; done: boolean }>();

  const out: MonthWeek[] = Array.from({ length: weeks }, (_, i) => {
    const from = addDays(last, -7 * (weeks - 1 - i));
    const to = addDays(from, 6);
    const list = reports.filter((r) => r.date >= from && r.date <= to).sort((a, b) => a.date.localeCompare(b.date));
    const projects: Record<string, MonthProject> = {};
    const of = (p: string) => (codes.add(p), (projects[p] ??= emptyProject()));
    const lines = new Map<string, { p: string; done: boolean }>();
    for (const r of list) {
      for (const p of s.effectifProjects) {
        const h = hoursOf(r, s, p.name);
        if (h) of(p.name).hours += h;
      }
      for (const a of r.activities) {
        if (a.type !== 'ACTIVITE' || !isFilled(a)) continue;
        const k = a.lineId ?? `${a.projet}|${a.equipement.trim()}|${a.activite.trim()}`.toLowerCase();
        const done = statusOf(a) === 'TERMINÉ';
        lines.set(k, { p: a.projet, done: done || !!lines.get(k)?.done });
        monthLines.set(k, { p: a.projet, done: done || !!monthLines.get(k)?.done });
      }
      for (const l of worked.get(r.date) ?? []) of(l.a.projet).kg += l.worked;
    }
    for (const l of lines.values()) {
      const x = of(l.p);
      x.activities++;
      if (l.done) x.done++;
    }
    // Excel follow-up: delivered tonnes of this week minus those of the file before it
    const key = keyOf(from);
    for (const code of new Set(snapshots.map((x) => x.code))) {
      const mine = snapshots.filter((x) => x.code === code).sort((a, b) => a.week.localeCompare(b.week));
      const idx = mine.findIndex((x) => x.week === key);
      if (idx > 0) of(code).deliveredT = mine[idx].deliveredT - mine[idx - 1].deliveredT;
    }
    const all = Object.values(projects);
    const lastReport = list[list.length - 1];
    return {
      week: isoWeek(from),
      key,
      from,
      to,
      days: list.length,
      people: list.length ? list.reduce((t, r) => t + s.effectifProjects.reduce((u, p) => u + peopleOf(r, p.name), 0), 0) / list.length : 0,
      waiting: lastReport ? lastReport.activities.filter((a) => a.type === 'ATTENTE' && isFilled(a)).length : 0,
      hours: list.reduce((t, r) => t + dayHours(r, s), 0),
      activities: lines.size,
      done: [...lines.values()].filter((l) => l.done).length,
      kg: all.reduce((t, x) => t + x.kg, 0),
      deliveredT: all.reduce<number | null>((t, x) => addT(t, x.deliveredT), null),
      hse: list.reduce((t, r) => ({ accidents: t.accidents + (r.hse.accidents || 0), presqu: t.presqu + (r.hse.presqu || 0), cq: t.cq + (r.hse.cq || 0), nc: t.nc + (r.hse.nc || 0) }), {
        accidents: 0,
        presqu: 0,
        cq: 0,
        nc: 0,
      }),
      projects,
    };
  });

  const projects: Record<string, MonthProject> = {};
  for (const w of out)
    for (const [p, x] of Object.entries(w.projects)) {
      const t = (projects[p] ??= emptyProject());
      t.hours += x.hours;
      t.kg += x.kg;
      t.deliveredT = addT(t.deliveredT, x.deliveredT);
    }
  for (const l of monthLines.values()) {
    const t = (projects[l.p] ??= emptyProject());
    t.activities++;
    if (l.done) t.done++;
  }
  const sum = (f: (w: MonthWeek) => number) => out.reduce((t, w) => t + f(w), 0);
  const days = sum((w) => w.days);
  return {
    weeks: out,
    total: {
      days,
      people: days ? sum((w) => w.people * w.days) / days : 0,
      waiting: [...out].reverse().find((w) => w.days)?.waiting ?? 0,
      hours: sum((w) => w.hours),
      activities: monthLines.size,
      done: [...monthLines.values()].filter((l) => l.done).length,
      kg: sum((w) => w.kg),
      deliveredT: out.reduce<number | null>((t, w) => addT(t, w.deliveredT), null),
      hse: { accidents: sum((w) => w.hse.accidents), presqu: sum((w) => w.hse.presqu), cq: sum((w) => w.hse.cq), nc: sum((w) => w.hse.nc) },
      projects,
    },
    // projects with something to show, in the order of the settings
    projects: [...codes].filter((p) => {
      const t = projects[p];
      return t && (t.hours || t.activities || t.kg || t.deliveredT !== null);
    }),
  };
}
