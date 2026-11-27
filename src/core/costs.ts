/**
 * Labour cost (shared core, browser + server).
 *
 * Hourly rate per trade (settings entered by the administrator, nothing hard-coded).
 *  - Cost of a project on a day = Σ trades of its effectif × people × hours of the project's slots × rate.
 *    This is the SAME man-power as the hours of the report (no cost counted twice).
 *  - Cost of a tank = Σ its activity lines: each worker of the line × day hours × rate of his trade.
 *    The rest of the project's cost (chef d'atelier, contremaître, lines without equipment) stays "non affecté".
 */
import type { Activity, DailyReport, ReportSettings } from '../features/reports/types.ts';
import { matchMetier, moSlots } from './activities.ts';

/** Stored in kv "costSettings" (read and written by the administrator and the managers only). */
export interface CostSettings {
  currency: string;
  /** rate per hour, per trade (name of the trade as in the report settings) */
  rates: Record<string, number>;
  /** labour cost budget per project (money: kept here, with the rates, out of sight of the other accounts) */
  budgets?: Record<string, number>;
}
export const emptyCostSettings = (): CostSettings => ({ currency: '', rates: {} });

const rateOf = (c: CostSettings, metier: string) => {
  const r = c.rates[metier];
  return typeof r === 'number' && r > 0 ? r : null;
};

export interface Cost {
  /** cost of the hours that have a rate */
  amount: number;
  /** hours counted */
  hours: number;
  /** hours of trades without a rate (not in the amount) */
  hoursWithoutRate: number;
}
export const zeroCost = (): Cost => ({ amount: 0, hours: 0, hoursWithoutRate: 0 });
export const addCost = (a: Cost, b: Cost): Cost => ({ amount: a.amount + b.amount, hours: a.hours + b.hours, hoursWithoutRate: a.hoursWithoutRate + b.hoursWithoutRate });

/** Cost of one activity line (its workers, whole day of the project). */
export function lineCost(a: Activity, s: ReportSettings, c: CostSettings): Cost {
  if (a.type !== 'ACTIVITE') return zeroCost();
  const p = s.effectifProjects.find((x) => x.name === a.projet);
  if (!p) return zeroCost();
  const h = p.hours[0] + p.hours[1];
  const out = zeroCost();
  for (const t of moSlots(a, s.metiers)) {
    const r = t ? rateOf(c, matchMetier(t, s.metiers)) : null;
    out.hours += h;
    if (r === null) out.hoursWithoutRate += h;
    else out.amount += h * r;
  }
  return out;
}

/** Cost of a project on a day, from its effectif (all the man-power of the report). */
export function projectDayCost(r: DailyReport, s: ReportSettings, c: CostSettings, projet: string): Cost {
  const p = s.effectifProjects.find((x) => x.name === projet);
  const out = zeroCost();
  if (!p) return out;
  for (const [metier, row] of Object.entries(r.effectif)) {
    const v = row[projet];
    if (!v) continue;
    const h = (v[0] || 0) * p.hours[0] + (v[1] || 0) * p.hours[1];
    if (!h) continue;
    const rate = rateOf(c, metier);
    out.hours += h;
    if (rate === null) out.hoursWithoutRate += h;
    else out.amount += h * rate;
  }
  return out;
}

/** Estimate at completion from the cost so far and the progress (null when progress is unknown or 0). */
export function estimateAtCompletion(spent: number, progress: number | null) {
  if (progress === null || progress <= 0.01) return null;
  return spent / Math.min(1, progress);
}
