/**
 * Weekly snapshots of the part-by-part progress (shared core: browser + server).
 *
 * "Closing a week" freezes the figures of every tank of a project with the stage weights used that week: later changes
 * of weights or progress never rewrite the past. Snapshots feed the week-against-week comparison and the monthly total.
 *
 *   partweek:<project>:<YYYY-Www>   → WeekSnapshot
 */
import { addDays, fromISO, isoWeekOf, toISO } from './dates.ts';
import { figuresOf, usableWeights, type Figures, type StageWeights } from './partprogress.ts';
import { keyPart, listTanks, loadWeights, type TankPartsDoc, type VersionedKv } from './partstore.ts';

export interface TankFigures extends Figures {
  code: string;
  name: string;
  group: string;
}

export interface WeekSnapshot {
  v: 1;
  project: string;
  /** "2026-W48" */
  week: string;
  closedAt: string;
  closedBy: string;
  /** the stage weights in force when the week was closed */
  weights: StageWeights;
  tanks: TankFigures[];
  total: Figures;
}

// ------------------------------------------------------------------ weeks and months
/** "2026-W48" of a date (YYYY-MM-DD). */
export const weekOfDate = (iso: string) => {
  const { year, week } = isoWeekOf(iso);
  return `${year}-W${String(week).padStart(2, '0')}`;
};
/** Monday of an ISO week. */
export function weekMonday(week: string): string {
  const [y, w] = week.split('-W').map(Number);
  const jan4 = `${y}-01-04`;
  const d = fromISO(jan4);
  const monday = addDays(jan4, -((d.getDay() + 6) % 7));
  return addDays(monday, (w - 1) * 7);
}
/** Month ("2026-11") a week counts in: the month of its Thursday (the ISO rule), so a week is never split. */
export const monthOfWeek = (week: string) => addDays(weekMonday(week), 3).slice(0, 7);
export const isWeekId = (s: string) => /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(s);

// ------------------------------------------------------------------ snapshot
export function snapshotOf(project: string, week: string, docs: readonly TankPartsDoc[], weights: StageWeights, closedAt: string, closedBy: string): WeekSnapshot {
  const w = usableWeights(weights);
  const tanks = docs.map((d) => ({ code: d.code, name: d.name, group: d.group, ...figuresOf(d.parts, w) }));
  return { v: 1, project, week, closedAt, closedBy, weights: w, tanks, total: figuresOf(docs.flatMap((d) => d.parts), w) };
}

export const weekKey = (project: string, week: string) => `partweek:${keyPart(project)}:${week}`;
export const weeksPrefix = (project: string) => `partweek:${keyPart(project)}:`;

export async function listWeeks(kv: VersionedKv, project: string): Promise<WeekSnapshot[]> {
  const rows = await kv.listVersioned<WeekSnapshot>(weeksPrefix(project));
  return rows.map(([, s]) => s).sort((a, b) => a.week.localeCompare(b.week));
}

/**
 * Closes a week: freezes the current figures. A week already closed is refused unless `replace` (a correction made on
 * purpose: the document history keeps the previous version).
 */
export async function closeWeek(
  kv: VersionedKv,
  project: string,
  week: string,
  by: string,
  opts: { replace?: boolean; now?: Date } = {},
): Promise<{ ok: true; snapshot: WeekSnapshot } | { ok: false; error: string }> {
  if (!isWeekId(week)) return { ok: false, error: `Semaine invalide : ${week}.` };
  const docs = (await listTanks(kv, project)).map((t) => t.doc);
  if (!docs.length) return { ok: false, error: 'Aucun réservoir à clôturer pour ce projet.' };
  const { weights } = await loadWeights(kv, project);
  const snapshot = snapshotOf(project, week, docs, weights, (opts.now ?? new Date()).toISOString(), by);
  const key = weekKey(project, week);
  const { value, updated } = await kv.getVersioned<WeekSnapshot>(key);
  if (value && !opts.replace) return { ok: false, error: `La semaine ${week} est déjà clôturée.` };
  const r = await kv.saveVersioned(key, snapshot, value ? updated : 'new');
  if (!r.ok) return { ok: false, error: 'Quelqu’un vient de clôturer cette semaine, réessayez.' };
  return { ok: true, snapshot };
}

// ------------------------------------------------------------------ comparison
export interface TankChange {
  code: string;
  name: string;
  group: string;
  from: TankFigures | null;
  to: TankFigures | null;
  /** in points of share (0.05 = +5 points); a tank missing from one week counts as 0 there */
  fabrication: number;
  delivered: number;
  fabricatedKg: number;
  deliveredKg: number;
}
export interface WeekComparison {
  from: WeekSnapshot;
  to: WeekSnapshot;
  /** false when the stage weights differ: the fabrication shares are not measured on the same scale */
  sameWeights: boolean;
  total: { fabrication: number; delivered: number; fabricatedKg: number; deliveredKg: number; kg: number };
  stages: Record<string, number | null>;
  tanks: TankChange[];
}

/** What changed between two closed weeks (any two, not only consecutive ones). */
export function compareWeeks(from: WeekSnapshot, to: WeekSnapshot): WeekComparison {
  const a = new Map(from.tanks.map((t) => [t.code, t]));
  const b = new Map(to.tanks.map((t) => [t.code, t]));
  const codes = [...new Set([...to.tanks.map((t) => t.code), ...from.tanks.map((t) => t.code)])];
  const tanks = codes.map((code): TankChange => {
    const x = a.get(code) ?? null;
    const y = b.get(code) ?? null;
    const ref = y ?? x!;
    return {
      code,
      name: ref.name,
      group: ref.group,
      from: x,
      to: y,
      fabrication: (y?.fabrication ?? 0) - (x?.fabrication ?? 0),
      delivered: (y?.delivered ?? 0) - (x?.delivered ?? 0),
      fabricatedKg: (y?.fabricatedKg ?? 0) - (x?.fabricatedKg ?? 0),
      deliveredKg: (y?.deliveredKg ?? 0) - (x?.deliveredKg ?? 0),
    };
  });
  const stages: Record<string, number | null> = {};
  for (const k of Object.keys(to.total.stages)) {
    const p = from.total.stages[k as keyof typeof from.total.stages];
    const q = to.total.stages[k as keyof typeof to.total.stages];
    stages[k] = p === null || q === null ? null : q - p;
  }
  const sameWeights = JSON.stringify(from.weights) === JSON.stringify(to.weights);
  return {
    from,
    to,
    sameWeights,
    total: {
      fabrication: to.total.fabrication - from.total.fabrication,
      delivered: to.total.delivered - from.total.delivered,
      fabricatedKg: to.total.fabricatedKg - from.total.fabricatedKg,
      deliveredKg: to.total.deliveredKg - from.total.deliveredKg,
      kg: to.total.kg - from.total.kg,
    },
    stages,
    tanks: tanks.sort((p, q) => Math.abs(q.fabricatedKg) - Math.abs(p.fabricatedKg)),
  };
}

// ------------------------------------------------------------------ series for the manager charts
export interface WeekPoint {
  week: string;
  fabrication: number;
  delivered: number;
  kg: number;
  /** progress of the week in points of share, null for the first closed week (nothing to compare to) */
  gain: number | null;
  gainKg: number | null;
  /** false when the stage weights changed since the previous week: the gain mixes progress and re-weighting */
  comparable: boolean;
}

/** One point per closed week, oldest first, with the gain over the previous closed week. */
export function weeklySeries(snapshots: readonly WeekSnapshot[]): WeekPoint[] {
  const sorted = [...snapshots].sort((a, b) => a.week.localeCompare(b.week));
  return sorted.map((s, i) => {
    const prev = i ? sorted[i - 1] : null;
    return {
      week: s.week,
      fabrication: s.total.fabrication,
      delivered: s.total.delivered,
      kg: s.total.kg,
      gain: prev ? s.total.fabrication - prev.total.fabrication : null,
      gainKg: prev ? s.total.fabricatedKg - prev.total.fabricatedKg : null,
      comparable: !prev || JSON.stringify(prev.weights) === JSON.stringify(s.weights),
    };
  });
}

export interface StageRow {
  key: string;
  /** share of the total weight that went through the stage, 0..1 (null when no weight) */
  share: number | null;
  /** change since the earlier week, in points (null when there is no earlier week) */
  gain: number | null;
}

/** Share per operation at the latest closed week and its change over the previous one. */
export function stageRows(latest: WeekSnapshot, previous: WeekSnapshot | null): StageRow[] {
  return Object.keys(latest.total.stages).map((key) => {
    const share = latest.total.stages[key as keyof typeof latest.total.stages];
    const before = previous?.total.stages[key as keyof typeof latest.total.stages] ?? null;
    return { key, share, gain: previous && share !== null && before !== null ? share - before : null };
  });
}

export interface PaceForecast {
  /** mean progress per month over the months that have a starting point, in points of share (null: not enough data) */
  perMonth: number | null;
  /** months still needed at that pace to finish fabrication (null: no pace, or already finished) */
  monthsLeft: number | null;
  /** the average is over this many months */
  basedOn: number;
}

/**
 * A simple pace estimate for the manager: remaining fabrication ÷ average monthly progress. An indication, not a
 * commitment: it assumes the pace of the closed months continues.
 */
export function paceForecast(months: readonly MonthProgress[], fabrication: number, last = 3): PaceForecast {
  const used = months.filter((m) => m.fabrication !== null && m.fabrication > 0).slice(-last);
  if (!used.length) return { perMonth: null, monthsLeft: null, basedOn: 0 };
  const perMonth = used.reduce((s, m) => s + (m.fabrication as number), 0) / used.length;
  const left = 1 - fabrication;
  return { perMonth, monthsLeft: left <= 1e-9 ? null : left / perMonth, basedOn: used.length };
}

// ------------------------------------------------------------------ month
export interface MonthProgress {
  /** "2026-11" */
  month: string;
  /** weeks closed in the month, oldest first */
  weeks: string[];
  /** the last closed week of the month: the figures at the end of the month */
  end: WeekSnapshot;
  /** the last closed week before the month, null for the first month with data */
  start: WeekSnapshot | null;
  /** progress made during the month, in points of share; null when there is no earlier week to compare to */
  fabrication: number | null;
  delivered: number | null;
  fabricatedKg: number | null;
  deliveredKg: number | null;
}

/** Monthly totals from the closed weeks: the progress of a month = its last closed week minus the last one before it. */
export function monthlyProgress(snapshots: readonly WeekSnapshot[]): MonthProgress[] {
  const sorted = [...snapshots].sort((a, b) => a.week.localeCompare(b.week));
  const months = [...new Set(sorted.map((s) => monthOfWeek(s.week)))].sort();
  return months.map((month) => {
    const inMonth = sorted.filter((s) => monthOfWeek(s.week) === month);
    const end = inMonth[inMonth.length - 1];
    const start = [...sorted].reverse().find((s) => monthOfWeek(s.week) < month) ?? null;
    return {
      month,
      weeks: inMonth.map((s) => s.week),
      end,
      start,
      fabrication: start ? end.total.fabrication - start.total.fabrication : null,
      delivered: start ? end.total.delivered - start.total.delivered : null,
      fabricatedKg: start ? end.total.fabricatedKg - start.total.fabricatedKg : null,
      deliveredKg: start ? end.total.deliveredKg - start.total.deliveredKg : null,
    };
  });
}

/** Closest week the user is probably working on: the ISO week of today. */
export const currentWeek = (now = new Date()) => weekOfDate(toISO(now));
