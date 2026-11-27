/**
 * Performance (shared core): one calculation for every dashboard — projects, tanks, weeks.
 * Uses the tank data (core/tanks.ts), the planning, the cost settings and the reports.
 * Nothing here is stored: every figure is recalculated from the documents.
 */
import type { DailyReport } from '../features/reports/types.ts';
import { isoWeekOf } from './dates.ts';
import { hoursOf } from './manpower.ts';
import { addCost, estimateAtCompletion, lineCost, projectDayCost, zeroCost, type Cost, type CostSettings } from './costs.ts';
import { fabricationOf, plannedAt, schedule, weekDate, type Plan, type Planning, type Schedule } from './planning.ts';
import { weightedStage } from './progress.ts';
import type { ScheduleStatus } from './planning.ts';
import { excelWeeks, normText, tankSummaries, type SpaceData, type TankData, type TankSummary } from './tanks.ts';

const weekOf = (iso: string) => {
  const w = isoWeekOf(iso);
  return `${w.year}-W${String(w.week).padStart(2, '0')}`;
};

export interface TankPerf {
  id: string;
  project: string;
  no: string;
  name: string;
  weight: number | null;
  fabrication: number | null;
  delivered: number | null;
  plan: Plan | null;
  schedule: Schedule;
  hours: number;
  /** labour cost of the tank's lines (null = costs not visible) */
  cost: Cost | null;
  kgWorked: number;
  /** cost per kg worked (lines with repères) */
  costPerKg: number | null;
}

export interface ProjectPerf {
  project: string;
  tanks: number;
  /** tonnes of the follow-up file */
  weight: number;
  fabrication: number | null;
  delivered: number | null;
  plan: Plan | null;
  /** planned share today: the project's own dates, else the weight-weighted plans of its tanks */
  planned: number | null;
  schedule: Schedule;
  hours: number;
  hoursBudget: number | null;
  cost: Cost | null;
  costBudget: number | null;
  /** estimate at completion of the labour cost, from the cost so far and the delivered share */
  costAtCompletion: number | null;
  kgWorked: number;
  kgPerHour: number | null;
  byStatus: Partial<Record<ScheduleStatus, number>>;
}

export interface WeekPerf {
  week: string;
  project: string;
  hours: number;
  cost: Cost | null;
  kgWorked: number;
  lines: number;
  /** tonnes delivered gained in the follow-up file that week */
  deliveredT: number | null;
}

export interface Performance {
  today: string;
  currency: string | null;
  projects: ProjectPerf[];
  tanks: TankPerf[];
  weeks: WeekPerf[];
  /** trades without an hourly rate (their hours are not in the costs) */
  missingRates: string[];
}

export interface PerformanceInput {
  data: TankData;
  reportSpaces: SpaceData[];
  planning: Planning;
  /** null = this account does not see the costs */
  costs: CostSettings | null;
  today: string;
}

export function performance({ data, reportSpaces, planning, costs, today }: PerformanceInput): Performance {
  const sums = tankSummaries(data);
  const reportOf = new Map<string, { r: DailyReport; s: SpaceData }>();
  for (const sp of reportSpaces) for (const r of sp.reports) reportOf.set(r.id, { r, s: sp });

  // ---------------------------------------------------------------- tanks
  const tankLinesCost = new Map<string, Cost>();
  if (costs)
    for (const l of data.lines) {
      if (!l.tankId || l.type !== 'ACTIVITE') continue;
      const x = reportOf.get(l.reportId);
      const a = x?.r.activities.find((y) => y.id === l.activityId);
      if (!x || !a) continue;
      tankLinesCost.set(l.tankId, addCost(tankLinesCost.get(l.tankId) ?? zeroCost(), lineCost(a, x.s.settings, costs)));
    }
  const tankPerf = (t: TankSummary): TankPerf => {
    const weeks = excelWeeks(data, t.id);
    const last = weeks[weeks.length - 1];
    const plan = planning.tanks[t.id] ?? null;
    const series = weeks.map((w) => ({ date: weekDate(w.week), value: w.delivered }));
    const cost = costs ? (tankLinesCost.get(t.id) ?? zeroCost()) : null;
    const kgLines = data.lines.filter((l) => l.tankId === t.id && l.type === 'ACTIVITE' && l.kg > 0);
    const kgWorked = kgLines.reduce((s, l) => s + l.worked, 0);
    let costPerKg: number | null = null;
    if (costs && kgWorked > 0) {
      const c = kgLines.reduce((s, l) => {
        const x = reportOf.get(l.reportId);
        const a = x?.r.activities.find((y) => y.id === l.activityId);
        return x && a ? s + lineCost(a, x.s.settings, costs).amount : s;
      }, 0);
      costPerKg = c / kgWorked;
    }
    return {
      id: t.id,
      project: t.project,
      no: t.no,
      name: t.name,
      weight: last?.weight ?? null,
      fabrication: last ? fabricationOf(last.stages) : null,
      delivered: last?.delivered ?? null,
      plan,
      schedule: schedule(plan ?? undefined, series, today),
      hours: t.hours,
      cost,
      kgWorked: t.workedKg,
      costPerKg,
    };
  };
  const tanks = sums.filter((t) => t.excel || t.lines || planning.tanks[t.id]).map(tankPerf);

  // ---------------------------------------------------------------- projects
  const names = [...new Set([...data.snapshots.map((s) => s.code), ...reportSpaces.flatMap((sp) => sp.settings.effectifProjects.map((p) => p.name)), ...Object.keys(planning.projects)])];
  const projects: ProjectPerf[] = [];
  for (const p of names) {
    const snaps = data.snapshots.filter((s) => normText(s.code) === normText(p)).sort((a, b) => a.week.localeCompare(b.week));
    const last = snaps[snaps.length - 1];
    let hours = 0;
    let cost: Cost | null = costs ? zeroCost() : null;
    for (const sp of reportSpaces)
      for (const r of sp.reports) {
        hours += hoursOf(r, sp.settings, p);
        if (cost && costs) cost = addCost(cost, projectDayCost(r, sp.settings, costs, p));
      }
    const startHours = reportSpaces.reduce((s, sp) => s + (sp.settings.effectifProjects.find((x) => x.name === p)?.cumulStart ?? 0), 0);
    hours += startHours;
    const pt = tanks.filter((t) => normText(t.project) === normText(p));
    if (!last && !hours && !planning.projects[p] && !pt.length) continue;
    const delivered = last ? weightedStage(last.tanks, 'delivered') : null;
    const fab = last ? weightOf(last.tanks.map((t) => ({ w: t.weight, v: fabricationOf(t.stages) }))) : null;
    const plan = planning.projects[p] ?? null;
    const series = snaps.map((s) => ({ date: weekDate(s.week), value: weightedStage(s.tanks, 'delivered') }));
    // planned today: the project's dates, else its planned tanks weighted by their weight
    const fromTanks = weightOf(pt.filter((t) => t.plan?.start && t.plan?.end).map((t) => ({ w: t.weight ?? 0, v: plannedAt(t.plan!, today) })));
    const sch = schedule(plan ?? undefined, series, today);
    const planned = sch.planned ?? fromTanks;
    if (sch.planned === null && fromTanks !== null && delivered !== null) {
      sch.planned = fromTanks;
      sch.gap = delivered - fromTanks;
      sch.status = delivered >= 0.995 ? 'terminé' : sch.gap < -0.1 ? 'en retard' : sch.gap > 0.05 ? 'en avance' : 'à l’heure';
    }
    const kgLines = data.lines.filter((l) => l.type === 'ACTIVITE' && l.kg > 0 && normText(l.projet) === normText(p));
    const kgHours = kgLines.reduce((s, l) => s + l.hours, 0);
    const kgWorked = data.lines.filter((l) => l.type === 'ACTIVITE' && normText(l.projet) === normText(p)).reduce((s, l) => s + l.worked, 0);
    const byStatus: Partial<Record<ScheduleStatus, number>> = {};
    for (const t of pt) byStatus[t.schedule.status] = (byStatus[t.schedule.status] ?? 0) + 1;
    projects.push({
      project: p,
      tanks: pt.length,
      weight: last ? last.tanks.reduce((s, t) => s + t.weight, 0) : 0,
      fabrication: fab,
      delivered,
      plan,
      planned,
      schedule: sch,
      hours,
      hoursBudget: plan?.hoursBudget ?? null,
      cost,
      costBudget: costs?.budgets?.[p] ?? null,
      costAtCompletion: cost ? estimateAtCompletion(cost.amount, delivered) : null,
      kgWorked,
      kgPerHour: kgHours > 0 ? kgLines.reduce((s, l) => s + l.worked, 0) / kgHours : null,
      byStatus,
    });
  }

  // ---------------------------------------------------------------- weeks
  const weeks = new Map<string, WeekPerf>();
  const wk = (week: string, project: string) => {
    const k = `${week}|${project}`;
    let w = weeks.get(k);
    if (!w) weeks.set(k, (w = { week, project, hours: 0, cost: costs ? zeroCost() : null, kgWorked: 0, lines: 0, deliveredT: null }));
    return w;
  };
  for (const sp of reportSpaces)
    for (const r of sp.reports)
      for (const p of sp.settings.effectifProjects) {
        const h = hoursOf(r, sp.settings, p.name);
        const c = costs ? projectDayCost(r, sp.settings, costs, p.name) : null;
        if (!h) continue;
        const w = wk(weekOf(r.date), p.name);
        w.hours += h;
        if (w.cost && c) w.cost = addCost(w.cost, c);
      }
  for (const l of data.lines)
    if (l.type === 'ACTIVITE') {
      const w = wk(l.week, l.projet);
      w.lines++;
      w.kgWorked += l.worked;
    }
  for (const p of new Set(data.snapshots.map((s) => s.code))) {
    const snaps = data.snapshots.filter((s) => s.code === p).sort((a, b) => a.week.localeCompare(b.week));
    snaps.forEach((s, i) => {
      if (!i) return;
      const t = (x: typeof s) => x.tanks.reduce((a, k) => a + k.deliveredT, 0);
      wk(s.week, p).deliveredT = t(s) - t(snaps[i - 1]);
    });
  }

  const missing = new Set<string>();
  if (costs)
    for (const sp of reportSpaces)
      for (const r of sp.reports) for (const [m, row] of Object.entries(r.effectif)) if (Object.values(row).some((v) => (v[0] || 0) + (v[1] || 0) > 0) && !(costs.rates[m] > 0)) missing.add(m);

  return {
    today,
    currency: costs ? costs.currency || null : null,
    projects: projects.sort((a, b) => b.weight - a.weight || a.project.localeCompare(b.project)),
    tanks,
    weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week) || a.project.localeCompare(b.project)),
    missingRates: [...missing].sort(),
  };
}

/** Weighted mean of the known values. */
function weightOf(list: { w: number; v: number | null }[]) {
  let w = 0;
  let s = 0;
  for (const x of list)
    if (x.v !== null && x.w > 0) {
      w += x.w;
      s += x.w * x.v;
    }
  return w ? s / w : null;
}
