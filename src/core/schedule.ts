/**
 * Project schedule, Primavera style (shared core: browser + server). Pure functions, no network, no money.
 *
 *   WBS: Project → Tank → Activities (and milestones, duration 0).
 *   Critical path method: forward and backward pass, total and free float, loop detection (never throws).
 *   Links FS / SS / FF / SF with a lag in working days. Baseline (reference), data date, reschedule of the remaining work.
 *   Progress of an activity tied to a workshop stage = the real weighted progress of the tank (partprogress.ts).
 *   Declared start / finish / progress go "to confirm" until a manager or the administrator confirms or rejects.
 *
 * Everything is computed in working-day ordinals (calendar.ts), so the arithmetic is plain integers.
 */
import { addDays, fromISO } from './dates.ts';
import { addWorkdays, cleanCalendar, dateOfOrd, DEFAULT_CALENDAR, isWorkday, nextWorkday, ordOf, type WorkCalendar } from './calendar.ts';
import type { StageKey } from './progress.ts';

export type LinkType = 'FS' | 'SS' | 'FF' | 'SF';
export const LINK_TYPES: readonly LinkType[] = ['FS', 'SS', 'FF', 'SF'];
export interface Dep {
  /** id of the predecessor activity */
  from: string;
  type: LinkType;
  /** working days (negative = lead) */
  lag: number;
}
/** What an activity follows in the workshop: one of the part-by-part stages, or the delivery of the parts. */
export type StageRef = StageKey | 'delivery';

export interface Claim {
  by: string;
  at: string;
  before: { actualStart?: string; actualFinish?: string; progress?: number };
  after: { actualStart?: string; actualFinish?: string; progress?: number };
}
export interface ConfirmInfo {
  state: 'pending' | 'confirmed' | 'rejected';
  claim?: Claim;
  decidedBy?: string;
  decidedAt?: string;
  reason?: string;
}
export interface Activity {
  id: string;
  code: string;
  name: string;
  /** tank code (WBS parent) or null for a project-level activity */
  tank: string | null;
  milestone?: boolean;
  /** working days (ignored for a milestone) */
  duration: number;
  stage?: StageRef;
  deps: Dep[];
  /** planned crew (people per working day) */
  crew: number;
  /** start no earlier than (set by dragging the bar) */
  startNoEarlier?: string;
  actualStart?: string;
  actualFinish?: string;
  /** manual progress 0..1 (used when the activity has no stage) */
  progress?: number;
  confirm?: ConfirmInfo;
}
export interface LogEntry {
  at: string;
  by: string;
  id: string;
  what: string;
}
export interface Baseline {
  savedAt: string;
  by: string;
  dates: Record<string, { start: string; finish: string }>;
}
export interface ScheduleDoc {
  v: 1;
  project: string;
  calendar: WorkCalendar;
  projectStart: string;
  contractEnd?: string;
  /** data date: progress is measured at this date (default: today) */
  dataDate?: string;
  activities: Activity[];
  baseline?: Baseline;
  log: LogEntry[];
}

// ------------------------------------------------------------------ computation
export interface Row {
  id: string;
  start: string;
  finish: string;
  lateStart: string;
  lateFinish: string;
  /** working days (negative = behind a constraint) */
  totalFloat: number;
  freeFloat: number;
  critical: boolean;
  /** effective progress 0..1 */
  progress: number;
  status: 'todo' | 'doing' | 'done' | 'late';
  baseStart: string | null;
  baseFinish: string | null;
  /** working days of delay of the finish against the baseline (positive = later); null without baseline */
  slip: number | null;
  /** progress comes from the workshop figures */
  auto: boolean;
}
export type ScheduleResult =
  | { ok: true; rows: Row[]; byId: Map<string, Row>; start: string; finish: string; warnings: string[]; delayToContract: number | null; delayToBaseline: number | null }
  | { ok: false; error: string; cycle: string[] };

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const len = (a: Activity) => (a.milestone ? 0 : Math.max(1, Math.round(a.duration) || 1) - 1);

/** Order the activities so that predecessors come first; returns the loop when there is one. */
function topo(acts: readonly Activity[]): { order: Activity[] } | { cycle: string[] } {
  const byId = new Map(acts.map((a) => [a.id, a]));
  const indeg = new Map(acts.map((a) => [a.id, 0]));
  const succ = new Map<string, string[]>(acts.map((a) => [a.id, []]));
  for (const a of acts)
    for (const d of a.deps)
      if (byId.has(d.from) && d.from !== a.id) {
        indeg.set(a.id, (indeg.get(a.id) ?? 0) + 1);
        succ.get(d.from)!.push(a.id);
      }
  const queue = acts.filter((a) => indeg.get(a.id) === 0).map((a) => a.id);
  const order: Activity[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(byId.get(id)!);
    for (const s of succ.get(id) ?? []) {
      indeg.set(s, indeg.get(s)! - 1);
      if (indeg.get(s) === 0) queue.push(s);
    }
  }
  if (order.length === acts.length) return { order };
  // loop: walk back through the activities that never got free
  const left = new Set(acts.filter((a) => indeg.get(a.id)! > 0).map((a) => a.id));
  let cur = [...left][0];
  const seen: string[] = [];
  while (!seen.includes(cur)) {
    seen.push(cur);
    const a = byId.get(cur)!;
    cur = a.deps.find((d) => left.has(d.from) && d.from !== a.id)?.from ?? cur;
  }
  return { cycle: [...seen.slice(seen.indexOf(cur)), cur] };
}

export interface ComputeOptions {
  /** real progress 0..1 per activity id (from the part-by-part figures); wins over the manual progress */
  auto?: Record<string, number>;
  /** overrides doc.dataDate */
  dataDate?: string;
}

export function computeSchedule(doc: ScheduleDoc, opts: ComputeOptions = {}): ScheduleResult {
  const cal = cleanCalendar(doc.calendar);
  const acts = doc.activities;
  if (!acts.length) return { ok: true, rows: [], byId: new Map(), start: doc.projectStart, finish: doc.projectStart, warnings: [], delayToContract: null, delayToBaseline: null };
  const warnings: string[] = [];
  const ids = new Set(acts.map((a) => a.id));
  if (ids.size !== acts.length) return { ok: false, error: 'Deux activités ont le même identifiant.', cycle: [] };
  for (const a of acts) {
    for (const d of a.deps) {
      if (d.from === a.id) warnings.push(`${a.code} : une activité ne peut pas dépendre d’elle-même (lien ignoré).`);
      else if (!ids.has(d.from)) warnings.push(`${a.code} : prédécesseur introuvable (lien ignoré).`);
    }
  }
  const t = topo(acts);
  if ('cycle' in t) {
    const name = (id: string) => acts.find((a) => a.id === id)?.code ?? id;
    return { ok: false, error: `Boucle de dépendances : ${t.cycle.map(name).join(' → ')}. Supprimez un des liens.`, cycle: t.cycle };
  }
  const dataDate = opts.dataDate ?? doc.dataDate;
  const dataOrd = dataDate ? ordOf(cal, dataDate) : null;
  const startOrd = ordOf(cal, doc.projectStart);

  const progressOf = (a: Activity) => {
    const auto = a.stage && opts.auto && a.id in opts.auto ? clamp01(opts.auto[a.id]) : null;
    const p = auto ?? clamp01(a.progress ?? 0);
    return { p: a.actualFinish ? 1 : p, auto: auto !== null };
  };

  const shifted = new Set<string>();
  const es = new Map<string, number>();
  const ef = new Map<string, number>();
  const real = (d: Dep) => ids.has(d.from) && d.from !== '';
  for (const a of t.order) {
    const L = len(a);
    let s = startOrd;
    if (a.startNoEarlier) s = Math.max(s, ordOf(cal, a.startNoEarlier));
    for (const d of a.deps) {
      if (!real(d) || d.from === a.id) continue;
      const pa = acts.find((x) => x.id === d.from)!;
      const ps = es.get(pa.id)!;
      const pf = ef.get(pa.id)!;
      const lag = Math.round(d.lag) || 0;
      if (d.type === 'FS') s = Math.max(s, pf + lag + (pa.milestone || a.milestone ? 0 : 1));
      else if (d.type === 'SS') s = Math.max(s, ps + lag);
      else if (d.type === 'FF') s = Math.max(s, pf + lag - L);
      else s = Math.max(s, ps + lag - L);
    }
    const { p } = progressOf(a);
    let f = s + L;
    if (a.actualStart) {
      s = ordOf(cal, a.actualStart);
      f = s + L;
    } else if (dataOrd !== null && p < 1 && !a.actualFinish && s < dataOrd) {
      // not started but should have: the remaining work starts at the data date
      s = dataOrd;
      f = s + L;
      shifted.add(a.id);
    }
    if (a.actualFinish) f = Math.max(s, ordOf(cal, a.actualFinish));
    else if (a.actualStart && dataOrd !== null && !a.milestone) {
      const remaining = Math.max(1, Math.ceil((L + 1) * (1 - p)));
      f = Math.max(s + L, dataOrd + remaining - 1);
    }
    es.set(a.id, s);
    ef.set(a.id, f);
  }

  const projFinish = Math.max(...acts.map((a) => ef.get(a.id)!));
  const projStart = Math.min(...acts.map((a) => es.get(a.id)!));
  const succs = new Map<string, { a: Activity; d: Dep }[]>(acts.map((a) => [a.id, []]));
  for (const a of acts) for (const d of a.deps) if (real(d) && d.from !== a.id) succs.get(d.from)!.push({ a, d });

  const ls = new Map<string, number>();
  const lf = new Map<string, number>();
  const free = new Map<string, number>();
  for (const a of [...t.order].reverse()) {
    const L = ef.get(a.id)! - es.get(a.id)!; // keeps the real duration (actual dates included)
    let late = projFinish;
    let fr = Infinity;
    for (const { a: s, d } of succs.get(a.id)!) {
      const lag = Math.round(d.lag) || 0;
      const sS = ls.get(s.id)!;
      const sF = lf.get(s.id)!;
      const e = es.get(a.id)!;
      const fi = ef.get(a.id)!;
      const sEs = es.get(s.id)!;
      const sEf = ef.get(s.id)!;
      if (d.type === 'FS') {
        late = Math.min(late, sS - lag - (a.milestone || s.milestone ? 0 : 1));
        fr = Math.min(fr, sEs - (fi + lag + (a.milestone || s.milestone ? 0 : 1)));
      } else if (d.type === 'SS') {
        late = Math.min(late, sS - lag + L);
        fr = Math.min(fr, sEs - (e + lag));
      } else if (d.type === 'FF') {
        late = Math.min(late, sF - lag);
        fr = Math.min(fr, sEf - (fi + lag));
      } else {
        late = Math.min(late, sF - lag + L);
        fr = Math.min(fr, sEf - (e + lag));
      }
    }
    lf.set(a.id, late);
    ls.set(a.id, late - L);
    free.set(a.id, Math.max(0, fr === Infinity ? projFinish - ef.get(a.id)! : fr));
  }

  const rows: Row[] = acts.map((a) => {
    const { p, auto } = progressOf(a);
    const s = es.get(a.id)!;
    const f = ef.get(a.id)!;
    const tf = ls.get(a.id)! - s;
    const base = doc.baseline?.dates[a.id] ?? null;
    const done = p >= 1 || !!a.actualFinish;
    const doing = !done && (p > 0 || !!a.actualStart);
    const behind = dataOrd !== null && !done && (f < dataOrd || shifted.has(a.id) || (!doing && s < dataOrd));
    return {
      id: a.id,
      start: dateOfOrd(cal, s),
      finish: dateOfOrd(cal, f),
      lateStart: dateOfOrd(cal, ls.get(a.id)!),
      lateFinish: dateOfOrd(cal, lf.get(a.id)!),
      totalFloat: tf,
      freeFloat: free.get(a.id)!,
      critical: !done && tf <= 0,
      progress: p,
      status: behind ? 'late' : done ? 'done' : doing ? 'doing' : 'todo',
      baseStart: base?.start ?? null,
      baseFinish: base?.finish ?? null,
      slip: base ? f - ordOf(cal, base.finish) : null,
      auto,
    };
  });
  const finish = dateOfOrd(cal, projFinish);
  const delayToContract = doc.contractEnd ? Math.round((fromISO(finish).getTime() - fromISO(doc.contractEnd).getTime()) / 86400000) : null;
  const baseFinish = doc.baseline ? Object.values(doc.baseline.dates).reduce((m, d) => (d.finish > m ? d.finish : m), '') : '';
  const delayToBaseline = baseFinish ? projFinish - ordOf(cal, baseFinish) : null;
  return { ok: true, rows, byId: new Map(rows.map((r) => [r.id, r])), start: dateOfOrd(cal, projStart), finish, warnings, delayToContract, delayToBaseline };
}

// ------------------------------------------------------------------ baseline
/** Freezes the current planned dates as the reference. Later differences are measured against it. */
export function saveBaseline(doc: ScheduleDoc, rows: readonly Row[], by: string, at: string): ScheduleDoc {
  const dates: Baseline['dates'] = {};
  for (const r of rows) dates[r.id] = { start: r.start, finish: r.finish };
  return { ...doc, baseline: { savedAt: at, by, dates }, log: addLog(doc.log, { at, by, id: '', what: 'Référence enregistrée' }) };
}

// ------------------------------------------------------------------ confirmation
const LOG_MAX = 500;
const addLog = (log: readonly LogEntry[], e: LogEntry) => [...log, e].slice(-LOG_MAX);
export interface Declared {
  actualStart?: string | null;
  actualFinish?: string | null;
  progress?: number | null;
}
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Somebody declares a start, a finish, a real date or a progress. Others' declarations wait "to confirm";
 * a manager / the administrator (`privileged`) is confirmed at once. The previous values are kept in the claim,
 * so that a rejection restores them.
 */
export function declareProgress(doc: ScheduleDoc, id: string, change: Declared, by: string, at: string, privileged: boolean): { ok: true; doc: ScheduleDoc } | { ok: false; error: string } {
  const a = doc.activities.find((x) => x.id === id);
  if (!a) return { ok: false, error: 'Activité introuvable.' };
  for (const k of ['actualStart', 'actualFinish'] as const) {
    const v = change[k];
    if (v !== undefined && v !== null && !ISO.test(v)) return { ok: false, error: 'Date invalide.' };
  }
  const start = change.actualStart === undefined ? a.actualStart : (change.actualStart ?? undefined);
  const finish = change.actualFinish === undefined ? a.actualFinish : (change.actualFinish ?? undefined);
  if (start && finish && finish < start) return { ok: false, error: 'La fin réelle ne peut pas précéder le début réel.' };
  if (finish && !start) return { ok: false, error: 'Indiquez aussi le début réel.' };
  if (change.progress !== undefined && change.progress !== null && !(change.progress >= 0 && change.progress <= 1)) return { ok: false, error: 'Avancement entre 0 et 100 %.' };
  const progress = change.progress === undefined ? a.progress : (change.progress ?? undefined);
  const before = { actualStart: a.actualStart, actualFinish: a.actualFinish, progress: a.progress };
  const after = { actualStart: start, actualFinish: finish, progress: finish ? 1 : progress };
  if (JSON.stringify(before) === JSON.stringify(after)) return { ok: true, doc };
  const next: Activity = {
    ...a,
    actualStart: after.actualStart,
    actualFinish: after.actualFinish,
    progress: after.progress,
    confirm: privileged
      ? { state: 'confirmed', claim: { by, at, before, after }, decidedBy: by, decidedAt: at }
      : { state: 'pending', claim: { by, at, before: a.confirm?.state === 'pending' && a.confirm.claim ? a.confirm.claim.before : before, after } },
  };
  const what = privileged ? 'déclaré et confirmé' : 'déclaré, à confirmer';
  return { ok: true, doc: { ...doc, activities: doc.activities.map((x) => (x.id === id ? next : x)), log: addLog(doc.log, { at, by, id, what: `${a.code} : ${what}` }) } };
}

/** A manager / the administrator confirms or rejects a declaration. A rejection puts the previous values back. */
export function decideConfirmation(doc: ScheduleDoc, id: string, decision: 'confirm' | 'reject', by: string, at: string, reason = ''): { ok: true; doc: ScheduleDoc } | { ok: false; error: string } {
  const a = doc.activities.find((x) => x.id === id);
  if (!a) return { ok: false, error: 'Activité introuvable.' };
  if (a.confirm?.state !== 'pending' || !a.confirm.claim) return { ok: false, error: 'Rien à confirmer pour cette activité.' };
  const claim = a.confirm.claim;
  const next: Activity =
    decision === 'confirm'
      ? { ...a, confirm: { ...a.confirm, state: 'confirmed', decidedBy: by, decidedAt: at } }
      : { ...a, actualStart: claim.before.actualStart, actualFinish: claim.before.actualFinish, progress: claim.before.progress, confirm: { ...a.confirm, state: 'rejected', decidedBy: by, decidedAt: at, reason: reason.trim() || undefined } };
  const what = decision === 'confirm' ? 'confirmé' : `rejeté${reason.trim() ? ` (${reason.trim()})` : ''}`;
  return { ok: true, doc: { ...doc, activities: doc.activities.map((x) => (x.id === id ? next : x)), log: addLog(doc.log, { at, by, id, what: `${a.code} : ${what} (déclaré par ${claim.by})` }) } };
}

export const pendingConfirmations = (doc: ScheduleDoc) => doc.activities.filter((a) => a.confirm?.state === 'pending');

// ------------------------------------------------------------------ editing helpers
/** Dragging a bar: the activity cannot start before this working date. */
export function moveActivity(doc: ScheduleDoc, id: string, start: string | null, by: string, at: string): ScheduleDoc {
  const cal = cleanCalendar(doc.calendar);
  const v = start && ISO.test(start) ? nextWorkday(cal, start) : undefined;
  return {
    ...doc,
    activities: doc.activities.map((a) => (a.id === id ? { ...a, startNoEarlier: v } : a)),
    log: addLog(doc.log, { at, by, id, what: `${doc.activities.find((a) => a.id === id)?.code ?? id} : début au plus tôt ${v ?? 'retiré'}` }),
  };
}

export const calendarDays = (a: string, b: string) => Math.round((fromISO(b).getTime() - fromISO(a).getTime()) / 86400000);

// ------------------------------------------------------------------ default model per tank
export interface TankInput {
  code: string;
  name: string;
  kg: number;
}
const STEPS: { key: StageRef; code: string; name: string; days: number; crew: number }[] = [
  { key: 'cutting', code: 'DEB', name: 'Débitage', days: 3, crew: 4 },
  { key: 'bevelling', code: 'CHA', name: 'Chanfreinage', days: 2, crew: 3 },
  { key: 'bending', code: 'ROU', name: 'Roulage', days: 3, crew: 3 },
  { key: 'assembly', code: 'ASM', name: 'Assemblage', days: 8, crew: 6 },
  { key: 'welding', code: 'SOU', name: 'Soudage', days: 10, crew: 6 },
  { key: 'ndt', code: 'CND', name: 'CND', days: 3, crew: 2 },
  { key: 'painting', code: 'PEI', name: 'Peinture', days: 4, crew: 3 },
  { key: 'delivery', code: 'LIV', name: 'Livraison', days: 1, crew: 2 },
];
/** Activities of one tank, linked finish-to-start, durations scaled by the weight of the tank (20 t = the base durations). */
export function tankActivities(tank: TankInput, n = 0, startNoEarlier?: string): Activity[] {
  const k = Math.min(3, Math.max(0.5, tank.kg / 20000));
  const slug = tank.code.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'T';
  const short = `T${String(n + 1).padStart(2, '0')}`;
  return STEPS.map((s, i) => ({
    id: `${slug}:${s.code}`,
    code: `${short}-${s.code}`,
    ...(i === 0 && startNoEarlier ? { startNoEarlier } : {}),
    name: `${s.name} · ${tank.name}`,
    tank: tank.code,
    duration: s.key === 'delivery' ? 1 : Math.max(1, Math.round(s.days * k)),
    stage: s.key,
    deps: i ? [{ from: `${slug}:${STEPS[i - 1].code}`, type: 'FS', lag: 0 }] : [],
    crew: s.crew,
  }));
}

const WAVE = 8;
const WAVE_GAP = 8;
const addWorkdaysTo = addWorkdays;
/** First version of a project schedule: one chain of workshop activities per tank, all starting at the project start. */
export function defaultSchedule(project: string, tanks: readonly TankInput[], projectStart: string, contractEnd?: string): ScheduleDoc {
  // tanks start in waves of WAVE tanks, one wave every WAVE_GAP working days (a workshop does not start 57 tanks on day 1)
  const cal = DEFAULT_CALENDAR;
  const activities = tanks.flatMap((t, i) => tankActivities(t, i, Math.floor(i / WAVE) ? addWorkdaysTo(cal, projectStart, Math.floor(i / WAVE) * WAVE_GAP) : undefined));
  return { v: 1, project, calendar: { ...cal }, projectStart, contractEnd, activities, log: [] };
}

/** Progress of each stage-linked activity from the part-by-part figures of its tank (same numbers as the Avancement page). */
export function autoProgress(doc: ScheduleDoc, figuresOfTank: (tank: string) => { stages: Partial<Record<StageKey, number | null>>; delivered: number } | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of doc.activities) {
    if (!a.stage || !a.tank) continue;
    const f = figuresOfTank(a.tank);
    if (!f) continue;
    const v = a.stage === 'delivery' ? f.delivered : f.stages[a.stage];
    if (typeof v === 'number') out[a.id] = clamp01(v);
  }
  return out;
}

// ------------------------------------------------------------------ curves and histograms
/** Working dates from `from` to `to` (inclusive). */
export function workDates(cal: WorkCalendar, from: string, to: string): string[] {
  const out: string[] = [];
  const c = cleanCalendar(cal);
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(c, d)) out.push(d);
  return out;
}

/** Planned crew per working day (sum of the crews of the activities in progress that day). */
export function plannedCrew(doc: ScheduleDoc, rows: readonly Row[], from: string, to: string, useBaseline = false): { date: string; crew: number }[] {
  const cal = cleanCalendar(doc.calendar);
  const byId = new Map(doc.activities.map((a) => [a.id, a]));
  return workDates(cal, from, to).map((date) => {
    let crew = 0;
    for (const r of rows) {
      const a = byId.get(r.id);
      if (!a || a.milestone) continue;
      const s = useBaseline ? (r.baseStart ?? r.start) : r.start;
      const f = useBaseline ? (r.baseFinish ?? r.finish) : r.finish;
      if (date >= s && date <= f) crew += a.crew;
    }
    return { date, crew };
  });
}

/** Cumulative planned progress (0..1) at each date: each activity counts its duration × crew, spread over its working days. */
export function plannedCurve(doc: ScheduleDoc, rows: readonly Row[], dates: readonly string[], useBaseline = false): number[] {
  const cal = cleanCalendar(doc.calendar);
  const byId = new Map(doc.activities.map((a) => [a.id, a]));
  const items = rows
    .map((r) => {
      const a = byId.get(r.id)!;
      const s = ordOf(cal, useBaseline ? (r.baseStart ?? r.start) : r.start);
      const f = ordOf(cal, useBaseline ? (r.baseFinish ?? r.finish) : r.finish);
      return { s, f, w: a.milestone ? 0 : Math.max(1, a.duration) * Math.max(1, a.crew) };
    })
    .filter((x) => x.w > 0);
  const total = items.reduce((t, x) => t + x.w, 0);
  if (!total) return dates.map(() => 0);
  return dates.map((d) => {
    const o = ordOf(cal, d);
    const done = items.reduce((t, x) => t + (o < x.s ? 0 : o >= x.f ? x.w : (x.w * (o - x.s + 1)) / (x.f - x.s + 1)), 0);
    return done / total;
  });
}

/** Weight-averaged real progress of the activities (duration × crew), 0..1. */
export function overallProgress(doc: ScheduleDoc, rows: readonly Row[]): number {
  const w = new Map(doc.activities.map((a) => [a.id, a.milestone ? 0 : Math.max(1, a.duration) * Math.max(1, a.crew)]));
  let tot = 0;
  let done = 0;
  for (const r of rows) {
    tot += w.get(r.id) ?? 0;
    done += (w.get(r.id) ?? 0) * r.progress;
  }
  return tot ? done / tot : 0;
}

/** A date added to / removed from the holidays, kept sorted and unique. */
export const withHoliday = (cal: WorkCalendar, iso: string, on: boolean): WorkCalendar => ({ ...cal, holidays: on ? [...new Set([...cal.holidays, iso])].sort() : cal.holidays.filter((h) => h !== iso) });

// ------------------------------------------------------------------ validation (server)
const MAX_ACTIVITIES = 3000;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const isoOrU = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : undefined);

/** Cleans a document received from a client. Returns an error text for anything that cannot be a schedule. */
export function sanitizeSchedule(raw: unknown, project: string): { ok: true; doc: ScheduleDoc } | { ok: false; error: string } {
  const r = raw as Partial<ScheduleDoc> | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.activities)) return { ok: false, error: 'Planning illisible.' };
  if (r.activities.length > MAX_ACTIVITIES) return { ok: false, error: `Trop d’activités (maximum ${MAX_ACTIVITIES}).` };
  const projectStart = isoOrU(r.projectStart);
  if (!projectStart) return { ok: false, error: 'Date de début du projet invalide.' };
  const seen = new Set<string>();
  const activities: Activity[] = [];
  for (const x of r.activities as Partial<Activity>[]) {
    const id = str(x?.id, 80);
    if (!id || seen.has(id)) return { ok: false, error: 'Identifiant d’activité manquant ou en double.' };
    seen.add(id);
    const deps: Dep[] = (Array.isArray(x.deps) ? x.deps : [])
      .filter((d) => d && typeof d.from === 'string' && (LINK_TYPES as readonly string[]).includes(d.type))
      .map((d) => ({ from: d.from.slice(0, 80), type: d.type, lag: Math.max(-365, Math.min(365, Math.round(Number(d.lag)) || 0)) }));
    const conf = x.confirm && ['pending', 'confirmed', 'rejected'].includes(x.confirm.state) ? x.confirm : undefined;
    activities.push({
      id,
      code: str(x.code, 40) || id,
      name: str(x.name, 200),
      tank: x.tank ? str(x.tank, 120) : null,
      milestone: x.milestone ? true : undefined,
      duration: Math.max(0, Math.min(3650, Math.round(Number(x.duration)) || 0)),
      stage: x.stage && ['cutting', 'bevelling', 'bending', 'assembly', 'welding', 'ndt', 'painting', 'delivery'].includes(x.stage) ? x.stage : undefined,
      deps,
      crew: Math.max(0, Math.min(1000, Math.round(Number(x.crew)) || 0)),
      startNoEarlier: isoOrU(x.startNoEarlier),
      actualStart: isoOrU(x.actualStart),
      actualFinish: isoOrU(x.actualFinish),
      progress: typeof x.progress === 'number' ? clamp01(x.progress) : undefined,
      confirm: conf,
    });
  }
  const doc: ScheduleDoc = {
    v: 1,
    project,
    calendar: cleanCalendar(r.calendar),
    projectStart,
    contractEnd: isoOrU(r.contractEnd),
    dataDate: isoOrU(r.dataDate),
    activities,
    baseline: r.baseline && typeof r.baseline === 'object' && r.baseline.dates ? r.baseline : undefined,
    log: Array.isArray(r.log) ? r.log.slice(-LOG_MAX) : [],
  };
  return { ok: true, doc };
}
