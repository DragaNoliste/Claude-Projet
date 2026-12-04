/**
 * Data reconciliation (shared core, pure, READ-ONLY): finds and explains the differences between two views of the
 * same data, without changing anything. Nothing here merges, deletes or "fixes" a record: it only reports.
 *
 *  - reconcileEquipment: weekly Excel follow-up (tanks) against the part-by-part documents.
 *  - reconcileHours: man-hours per report, per week: duplicates, stale automatic effectif, Sundays.
 *  - costReadiness: trades without hourly rate, projects without budget (so a 0 cost is never read as "free").
 *  - dateAudit: where each project's dates live, and which stores are empty.
 */
import type { DailyReport, ReportSettings } from '../features/reports/types.ts';
import { isoWeekOf } from './dates.ts';
import { computeAutoEffectif, dayHours, hoursOf, metierHours } from './manpower.ts';
import type { CostSettings } from './costs.ts';
import type { Planning } from './planning.ts';

// ------------------------------------------------------------------ equipment

export interface EquipmentSide {
  /** client tag or code as written in the source (e.g. "V-55TA01" or "TA01") */
  code: string;
  name: string;
  /** tonnes */
  tonnes: number;
}

export interface EquipmentPair {
  key: string;
  excel: EquipmentSide;
  parts: EquipmentSide;
  /** parts − excel, tonnes */
  deltaT: number;
}

export interface EquipmentReconciliation {
  excel: { count: number; tonnes: number };
  parts: { count: number; tonnes: number };
  /** parts − excel */
  gap: { count: number; tonnes: number };
  matched: EquipmentPair[];
  onlyExcel: EquipmentSide[];
  onlyParts: EquipmentSide[];
  /** the same key (last 4 letters/digits of the code) used by 2 or more records of one side: probably a typo in a tag */
  duplicateKeys: { side: 'excel' | 'parts'; key: string; names: string[] }[];
  /** tonnes: Σ only-in-parts − Σ only-in-excel + Σ weight differences of matched pairs. Always equals gap.tonnes. */
  explained: { onlyPartsT: number; onlyExcelT: number; weightDifferencesT: number; totalT: number };
}

/** Key used to pair the two sources: the last 4 letters/digits of the code ("V-55TA01" and "TA01" → "TA01"). */
export const equipmentKey = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-4);

const sum = (l: readonly { tonnes: number }[]) => l.reduce((t, x) => t + x.tonnes, 0);

export function reconcileEquipment(excel: readonly EquipmentSide[], parts: readonly EquipmentSide[]): EquipmentReconciliation {
  const group = (l: readonly EquipmentSide[]) => {
    const m = new Map<string, EquipmentSide[]>();
    for (const x of l) {
      const k = equipmentKey(x.code);
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    return m;
  };
  const ge = group(excel);
  const gp = group(parts);
  const matched: EquipmentPair[] = [];
  const onlyExcel: EquipmentSide[] = [];
  const onlyParts: EquipmentSide[] = [];
  for (const k of new Set([...ge.keys(), ...gp.keys()])) {
    const e = ge.get(k) ?? [];
    const p = gp.get(k) ?? [];
    const n = Math.min(e.length, p.length);
    for (let i = 0; i < n; i++) matched.push({ key: k, excel: e[i], parts: p[i], deltaT: p[i].tonnes - e[i].tonnes });
    onlyExcel.push(...e.slice(n));
    onlyParts.push(...p.slice(n));
  }
  const duplicateKeys: EquipmentReconciliation['duplicateKeys'] = [];
  for (const [side, g] of [['excel', ge], ['parts', gp]] as const)
    for (const [key, l] of g) if (l.length > 1) duplicateKeys.push({ side, key, names: l.map((x) => x.name) });
  const weightDifferencesT = matched.reduce((t, x) => t + x.deltaT, 0);
  const explained = { onlyPartsT: sum(onlyParts), onlyExcelT: sum(onlyExcel), weightDifferencesT, totalT: sum(onlyParts) - sum(onlyExcel) + weightDifferencesT };
  return {
    excel: { count: excel.length, tonnes: sum(excel) },
    parts: { count: parts.length, tonnes: sum(parts) },
    gap: { count: parts.length - excel.length, tonnes: sum(parts) - sum(excel) },
    matched,
    onlyExcel,
    onlyParts,
    duplicateKeys,
    explained,
  };
}

// ------------------------------------------------------------------ man-hours

export interface HoursInput {
  space: string;
  report: DailyReport;
  settings: ReportSettings;
}

export interface ReportHours {
  space: string;
  date: string;
  week: string;
  /** hours as every screen counts them (stored effectif) */
  hours: number;
  /** hours the automatic rule would give today from the activities (null: the report is not automatic) */
  autoHours: number | null;
  /** automatic report whose stored effectif no longer equals what the activities give */
  stale: boolean;
  sunday: boolean;
  /** an earlier report of the same space with the same effectif AND the same activities (copy of a day) */
  duplicateOf: string | null;
}

export interface HoursReconciliation {
  reports: ReportHours[];
  weeks: { space: string; week: string; days: number; hours: number; hoursWithoutDuplicates: number }[];
  total: { hours: number; hoursWithoutDuplicates: number };
}

const weekKey = (iso: string) => {
  const w = isoWeekOf(iso);
  return `${w.year}-W${String(w.week).padStart(2, '0')}`;
};

const signature = (r: DailyReport) =>
  JSON.stringify([r.effectif, r.activities.map((a) => [a.projet, a.type, a.equipement, a.activite, a.avancement, a.nbr])]);

export function reconcileHours(input: readonly HoursInput[]): HoursReconciliation {
  const sorted = [...input].sort((a, b) => a.space.localeCompare(b.space) || a.report.date.localeCompare(b.report.date));
  const seen = new Map<string, string>();
  const reports: ReportHours[] = sorted.map(({ space, report, settings }) => {
    const hours = dayHours(report, settings);
    const autoHours = report.autoEffectif ? dayHours({ ...report, effectif: computeAutoEffectif(report, settings) }, settings) : null;
    const sig = `${space}|${signature(report)}`;
    const first = hours > 0 ? seen.get(sig) : undefined;
    if (hours > 0 && !first) seen.set(sig, report.date);
    return {
      space,
      date: report.date,
      week: weekKey(report.date),
      hours,
      autoHours,
      stale: autoHours !== null && autoHours !== hours,
      sunday: new Date(`${report.date}T00:00:00Z`).getUTCDay() === 0,
      duplicateOf: first ?? null,
    };
  });
  const byWeek = new Map<string, HoursReconciliation['weeks'][number]>();
  for (const r of reports) {
    const k = `${r.space}|${r.week}`;
    const w = byWeek.get(k) ?? { space: r.space, week: r.week, days: 0, hours: 0, hoursWithoutDuplicates: 0 };
    w.days++;
    w.hours += r.hours;
    if (!r.duplicateOf) w.hoursWithoutDuplicates += r.hours;
    byWeek.set(k, w);
  }
  return {
    reports,
    weeks: [...byWeek.values()],
    total: { hours: reports.reduce((t, r) => t + r.hours, 0), hoursWithoutDuplicates: reports.filter((r) => !r.duplicateOf).reduce((t, r) => t + r.hours, 0) },
  };
}

// ------------------------------------------------------------------ costs

export interface CostReadiness {
  /** every trade that worked hours and has no rate (> 0), with its hours */
  tradesWithoutRate: { trade: string; hours: number }[];
  /** projects with hours and no budget (null or 0) */
  projectsWithoutBudget: string[];
  hoursWithoutRate: number;
  totalHours: number;
  /** share of the hours that are priced (0..1); an amount is only complete at 1 */
  pricedShare: number;
  /** true only when every worked hour has a rate: an amount shown while false must say it is partial */
  complete: boolean;
}

export function costReadiness(input: readonly HoursInput[], costs: CostSettings): CostReadiness {
  const hoursByTrade = new Map<string, number>();
  const projectHours = new Map<string, number>();
  for (const { report, settings } of input) {
    const trades = new Set([...settings.metiers, ...Object.keys(report.effectif)]);
    for (const m of trades) {
      const h = metierHours(report, settings, m);
      if (h) hoursByTrade.set(m, (hoursByTrade.get(m) ?? 0) + h);
    }
    for (const p of settings.effectifProjects) {
      const h = hoursOf(report, settings, p.name);
      if (h) projectHours.set(p.name, (projectHours.get(p.name) ?? 0) + h);
    }
  }
  const tradesWithoutRate = [...hoursByTrade].filter(([m]) => !((costs.rates[m] ?? 0) > 0)).map(([trade, hours]) => ({ trade, hours })).sort((a, b) => b.hours - a.hours);
  const totalHours = [...hoursByTrade.values()].reduce((t, h) => t + h, 0);
  const hoursWithoutRate = tradesWithoutRate.reduce((t, x) => t + x.hours, 0);
  return {
    tradesWithoutRate,
    projectsWithoutBudget: [...projectHours.keys()].filter((p) => !((costs.budgets?.[p] ?? 0) > 0)).sort(),
    hoursWithoutRate,
    totalHours,
    pricedShare: totalHours ? 1 - hoursWithoutRate / totalHours : 1,
    complete: hoursWithoutRate === 0,
  };
}

// ------------------------------------------------------------------ dates

export interface DateAuditRow {
  project: string;
  /** dates entered in Pilotage settings (kv "planning") */
  planning: { start?: string; end?: string; hoursBudget?: number } | null;
  /** dates of another store (e.g. the Primavera schedule), when the caller provides them */
  schedule: { start?: string; end?: string; contractEnd?: string; forecastEnd?: string } | null;
  /** what the Pilotage dashboard can show: only the planning store */
  dashboardShowsDates: boolean;
  /** the two stores both have an end date and they differ (days, schedule − planning) */
  endGapDays: number | null;
  issues: string[];
}

const days = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

export function dateAudit(projects: readonly string[], planning: Planning, schedules: Record<string, DateAuditRow['schedule']> = {}): DateAuditRow[] {
  return projects.map((project) => {
    const pl = planning.projects[project] ?? null;
    const sc = schedules[project] ?? null;
    const issues: string[] = [];
    const dashboardShowsDates = !!(pl?.start && pl?.end);
    if (!dashboardShowsDates && sc) issues.push('Dates présentes dans le planning détaillé mais absentes des réglages Pilotage : le tableau de bord ne les voit pas.');
    if (!dashboardShowsDates && !sc) issues.push('Aucune date de projet dans aucune source.');
    if (pl?.start && pl?.end && pl.end < pl.start) issues.push('La fin prévue est avant le début.');
    const scEnd = sc?.contractEnd ?? sc?.end;
    const endGapDays = pl?.end && scEnd ? days(scEnd, pl.end) : null;
    if (endGapDays) issues.push(`Les deux sources donnent une fin différente (${endGapDays > 0 ? '+' : ''}${endGapDays} j).`);
    return { project, planning: pl, schedule: sc, dashboardShowsDates, endGapDays, issues };
  });
}
