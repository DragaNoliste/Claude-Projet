/**
 * Planning and forecast (shared core, browser + server).
 *
 * - Planned progress at a date: straight line between the planned start (0 %) and the planned end (100 %).
 * - Actual progress: the weekly follow-up file (the reference): fabrication = mean of the stages followed,
 *   delivered = delivered share.
 * - Forecast: the pace of the last weeks of the follow-up file (least squares on up to 4 weeks), projected to 100 %.
 */
import { addDays, fromISO, toISO } from './dates.ts';
import { STAGES, type StageKey } from './progress.ts';

/** Dates and budgets entered for a tank or a project (empty = not planned). */
export interface Plan {
  /** planned start / end (end = delivered), ISO dates */
  start?: string;
  end?: string;
  /** budget of man-hours */
  hoursBudget?: number;
}
/** Stored in kv "planning". */
export interface Planning {
  tanks: Record<string, Plan>;
  projects: Record<string, Plan>;
}
export const emptyPlanning = (): Planning => ({ tanks: {}, projects: {} });

/** Fabrication progress of a tank: mean of the stages followed (null = none followed). */
export function fabricationOf(stages: Record<StageKey, number | null>): number | null {
  const v = STAGES.map((s) => stages[s.key]).filter((x): x is number => x !== null);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

/** Planned share at a date (0 before the start, 1 after the end), null without dates. */
export function plannedAt(p: Plan | undefined, date: string): number | null {
  if (!p?.start || !p?.end) return null;
  const a = fromISO(p.start).getTime();
  const b = fromISO(p.end).getTime();
  const t = fromISO(date).getTime();
  if (b <= a) return t >= b ? 1 : 0;
  return Math.max(0, Math.min(1, (t - a) / (b - a)));
}

/** Thursday of an ISO week "2026-W48" (the middle of the week), as a date. */
export function weekDate(week: string) {
  const [y, w] = week.split('-W').map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000 + (w - 1) * 7 * 86400000);
  return toISO(new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate() + 3));
}

export interface Forecast {
  /** progress per day at the recent pace (share 0..1 per day) */
  perDay: number | null;
  /** date when 100 % is reached at that pace (null: already done, or pace nil / unknown) */
  date: string | null;
  done: boolean;
  /** points used */
  points: number;
}

/** Projects a series of (date, share) to 100 % at the pace of its last points. */
export function forecast(series: { date: string; value: number | null }[], window = 4): Forecast {
  const pts = series.filter((p): p is { date: string; value: number } => p.value !== null).slice(-window);
  const last = pts[pts.length - 1];
  if (!last) return { perDay: null, date: null, done: false, points: 0 };
  if (last.value >= 0.995) return { perDay: null, date: null, done: true, points: pts.length };
  if (pts.length < 2) return { perDay: null, date: null, done: false, points: pts.length };
  const t0 = fromISO(pts[0].date).getTime();
  const xs = pts.map((p) => (fromISO(p.date).getTime() - t0) / 86400000);
  const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
  const my = pts.reduce((s, p) => s + p.value, 0) / pts.length;
  const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  const slope = sxx ? xs.reduce((s, x, i) => s + (x - mx) * (pts[i].value - my), 0) / sxx : 0;
  if (slope <= 0.0002) return { perDay: slope > 0 ? slope : 0, date: null, done: false, points: pts.length }; // < 0.02 %/day: no realistic date
  const days = Math.ceil((1 - last.value) / slope);
  return { perDay: slope, date: days > 3650 ? null : addDays(last.date, days), done: false, points: pts.length };
}

export type ScheduleStatus = 'terminé' | 'en avance' | 'à l’heure' | 'en retard' | 'à risque' | 'sans planning';

export interface Schedule {
  planned: number | null;
  actual: number | null;
  /** actual − planned (share) */
  gap: number | null;
  forecast: Forecast;
  /** forecast end − planned end, in days (positive = late) */
  delayDays: number | null;
  status: ScheduleStatus;
}

/**
 * Where a tank / project stands against its plan at `today`.
 * `series` = delivered share per week (the end of the plan is the delivery).
 */
export function schedule(p: Plan | undefined, series: { date: string; value: number | null }[], today: string): Schedule {
  const f = forecast(series);
  const actual = [...series].reverse().find((x) => x.value !== null)?.value ?? null;
  const planned = plannedAt(p, today);
  const gap = planned !== null && actual !== null ? actual - planned : null;
  const delayDays = p?.end && f.date ? Math.round((fromISO(f.date).getTime() - fromISO(p.end).getTime()) / 86400000) : null;
  let status: ScheduleStatus = 'sans planning';
  if (actual !== null && actual >= 0.995) status = 'terminé';
  else if (planned !== null) {
    if (delayDays !== null && delayDays > 7) status = 'en retard';
    else if (gap !== null && gap < -0.1) status = f.date ? 'à risque' : 'en retard';
    else if ((gap !== null && gap > 0.05) || (delayDays !== null && delayDays < -7)) status = 'en avance';
    else if (!f.date && p?.end && today > p.end) status = 'en retard';
    else status = 'à l’heure';
  }
  return { planned, actual, gap, forecast: f, delayDays, status };
}
