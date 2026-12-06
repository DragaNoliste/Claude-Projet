/**
 * Journey of a part — shared core (browser + server), pure functions only.
 *
 * Every part has its own ROUTE: an ordered list of operations chosen from the project's catalogue
 * (cutting → bevelling → bending → … → delivery → installation). Work is recorded as EVENTS written by a person
 * in the daily report: "on day D, N pieces of part P went through operation O". Quantities are partial and
 * additive (5 pieces on Monday, 2 on Tuesday). Everything else is derived from the events:
 *   - what is done / ready / left at every operation (a piece cannot enter an operation before leaving the previous one),
 *   - how long every piece waited between two operations (on hold = ready but not worked),
 *   - the progress of the part, weighted by the operations of ITS route only.
 * Nothing here is stored twice: events are the single source of truth.
 */

export type OpKind = 'shop' | 'transit' | 'site';

export interface OperationDef {
  /** stable key, e.g. "cutting" (never changes once events exist) */
  key: string;
  label: string;
  kind: OpKind;
  /** share of the part's progress (any positive number; normalised over the part's own route) */
  weight: number;
}

/** Starting catalogue. Each project edits its own copy: add, rename, remove, re-weight. */
export const DEFAULT_OPERATIONS: OperationDef[] = [
  { key: 'cutting', label: 'Débitage', kind: 'shop', weight: 10 },
  { key: 'bevelling', label: 'Chanfreinage', kind: 'shop', weight: 5 },
  { key: 'bending', label: 'Cintrage', kind: 'shop', weight: 5 },
  { key: 'subassembly', label: 'Sous-assemblage', kind: 'shop', weight: 10 },
  { key: 'assembly', label: 'Assemblage', kind: 'shop', weight: 25 },
  { key: 'welding', label: 'Soudage', kind: 'shop', weight: 45 },
  { key: 'ndt', label: 'Contrôle END', kind: 'shop', weight: 5 },
  { key: 'sandblasting', label: 'Sablage', kind: 'shop', weight: 3 },
  { key: 'painting', label: 'Peinture', kind: 'shop', weight: 5 },
  { key: 'delivery', label: 'Livraison chantier', kind: 'transit', weight: 5 },
  { key: 'installation', label: 'Pose / montage', kind: 'site', weight: 10 },
];

/** A saved route a part can start from (still editable on the part). */
export interface RouteTemplate {
  id: string;
  name: string;
  route: string[];
}

/** One per project: its operations and its route templates. */
export interface Catalogue {
  ops: OperationDef[];
  templates: RouteTemplate[];
}

export const DEFAULT_TEMPLATES: RouteTemplate[] = [
  { id: 'site', name: 'Pièce livrée telle quelle (pose chantier)', route: ['cutting', 'bevelling', 'bending', 'ndt', 'sandblasting', 'painting', 'delivery', 'installation'] },
  { id: 'shop', name: 'Pièce assemblée en atelier', route: ['cutting', 'bevelling', 'bending', 'subassembly', 'assembly', 'welding', 'ndt', 'sandblasting', 'painting', 'delivery', 'installation'] },
  { id: 'plain', name: 'Pièce simple (débitage → livraison)', route: ['cutting', 'delivery', 'installation'] },
];

export const defaultCatalogue = (): Catalogue => ({ ops: DEFAULT_OPERATIONS.map((o) => ({ ...o })), templates: DEFAULT_TEMPLATES.map((t) => ({ ...t, route: [...t.route] })) });

/** Catalogue read from storage, completed when a field is missing (a damaged value never breaks a page). */
export function usableCatalogue(c: Partial<Catalogue> | null | undefined): Catalogue {
  const d = defaultCatalogue();
  const ops = Array.isArray(c?.ops) && c!.ops.length ? c!.ops.filter((o) => o && typeof o.key === 'string' && o.key) : d.ops;
  const templates = Array.isArray(c?.templates) ? c!.templates.filter((t) => t && Array.isArray(t.route)) : d.templates;
  return { ops: ops.length ? ops : d.ops, templates };
}

export interface PartDims {
  /** mm */
  length?: number;
  width?: number;
  thickness?: number;
}

export interface JourneyPart {
  id: string;
  project: string;
  equipment: string;
  /** repère / mark, e.g. "A" */
  rep: string;
  des: string;
  /** number of pieces to make */
  qty: number;
  dims?: PartDims;
  /** weight of ONE piece in kg when known (typed or imported, never invented) */
  unitKg?: number;
  /** ordered operation keys for THIS part: some skip bending, some need sub-assembly… */
  route: string[];
  /** day the part becomes available to work (ISO); empty = the day of its first entry */
  since?: string;
}

export interface JourneyEvent {
  id: string;
  partId: string;
  /** operation key; for a hold, the operation the pieces are waiting for */
  op: string;
  /** ISO yyyy-mm-dd of the work */
  date: string;
  /** work: pieces done that day (> 0). hold: 0 */
  qty: number;
  kind: 'work' | 'hold';
  /** hold reason, or free remark */
  note?: string;
  by?: string;
  /** a wrong entry is voided, never deleted (traceability) */
  voided?: boolean;
}

// ------------------------------------------------------------------ Route
/** null when the route is usable, otherwise what is wrong (French, shown in the screen). */
export function routeError(route: string[], catalogue: OperationDef[]): string | null {
  if (!route.length) return 'Le parcours est vide : choisissez au moins une opération.';
  const known = new Set(catalogue.map((o) => o.key));
  const seen = new Set<string>();
  for (const k of route) {
    if (!known.has(k)) return `Opération inconnue : « ${k} ».`;
    if (seen.has(k)) return `L’opération « ${k} » apparaît deux fois.`;
    seen.add(k);
  }
  return null;
}

/** Physical plate weight in kg (steel 7.85 kg/dm³). Only an ESTIMATE shown as such; never stored as the real weight. */
export function plateKg(d: PartDims | undefined): number | null {
  if (!d?.length || !d.width || !d.thickness) return null;
  return Math.round(((d.length * d.width * d.thickness) / 1e6) * 7.85 * 10) / 10;
}

// ------------------------------------------------------------------ Quantities
const live = (events: JourneyEvent[], partId: string) => events.filter((e) => e.partId === partId && !e.voided);

/** Pieces that went through each operation of the route. */
export function doneByOp(part: JourneyPart, events: JourneyEvent[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(part.route.map((k) => [k, 0]));
  for (const e of live(events, part.id)) if (e.kind === 'work' && e.op in out) out[e.op] += e.qty;
  return out;
}

export interface OpState {
  op: string;
  done: number;
  /** pieces that finished the previous operation and have not gone through this one (the first operation: not started) */
  ready: number;
  /** pieces that have not reached this operation yet */
  upstream: number;
}

/** done / ready / upstream for every operation of the route. ready = done(previous) − done(this). */
export function opStates(part: JourneyPart, events: JourneyEvent[]): OpState[] {
  const d = doneByOp(part, events);
  return part.route.map((op, i) => {
    const before = i === 0 ? part.qty : d[part.route[i - 1]];
    return { op, done: d[op], ready: Math.max(0, before - d[op]), upstream: Math.max(0, part.qty - before) };
  });
}

/** How many pieces can still be recorded for an operation today (the bound the picker shows: "3 done · 2 left"). */
export function maxRecordable(part: JourneyPart, events: JourneyEvent[], op: string): number {
  const s = opStates(part, events).find((x) => x.op === op);
  return s ? s.ready : 0;
}

/** null when the entry is allowed, otherwise the reason (French). */
export function eventError(part: JourneyPart, events: JourneyEvent[], e: Pick<JourneyEvent, 'op' | 'qty' | 'kind'>): string | null {
  if (!part.route.includes(e.op)) return `Cette opération ne fait pas partie du parcours de la pièce ${part.rep}.`;
  if (e.kind === 'hold') return null;
  if (!Number.isInteger(e.qty) || e.qty <= 0) return 'La quantité doit être un nombre entier supérieur à 0.';
  const left = maxRecordable(part, events, e.op);
  if (e.qty > left) return `Il reste ${left} pièce(s) disponible(s) pour cette opération (${e.qty} demandée(s)).`;
  return null;
}

// ------------------------------------------------------------------ Time (per piece, first in first out)
const DAY = 86400000;
const days = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / DAY));

/** Date on which the k-th piece (0-based) left each operation, in order of recording. null = not done yet. */
function pieceDates(part: JourneyPart, events: JourneyEvent[]): Record<string, (string | null)[]> {
  const out: Record<string, (string | null)[]> = {};
  for (const op of part.route) {
    const dates: string[] = [];
    const work = live(events, part.id)
      .filter((e) => e.kind === 'work' && e.op === op)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const e of work) for (let i = 0; i < e.qty; i++) dates.push(e.date);
    out[op] = Array.from({ length: part.qty }, (_, i) => dates[i] ?? null);
  }
  return out;
}

export interface OpTiming {
  op: string;
  /** days the finished pieces waited before this operation (sum over pieces) */
  waitedDays: number;
  /** longest current wait of a piece that is ready now (days up to `today`) */
  waitingNow: number;
  /** pieces waiting now */
  waitingPieces: number;
}

/**
 * Waiting time per operation: a piece waits from the day it left the previous operation (the first operation: from `start`,
 * the day the part was created) until the day it goes through this one — or until `today` while it still waits.
 */
export function timing(part: JourneyPart, events: JourneyEvent[], today: string, start: string): OpTiming[] {
  const d = pieceDates(part, events);
  return part.route.map((op, i) => {
    let waitedDays = 0;
    let waitingNow = 0;
    let waitingPieces = 0;
    for (let k = 0; k < part.qty; k++) {
      const from = i === 0 ? start : d[part.route[i - 1]][k];
      if (!from) continue; // not yet at this operation
      const to = d[op][k];
      if (to) waitedDays += days(from, to);
      else {
        waitingPieces++;
        waitingNow = Math.max(waitingNow, days(from, today));
      }
    }
    return { op, waitedDays, waitingNow, waitingPieces };
  });
}

/** Days a piece took from its first operation to its last (one number per finished piece). */
export function journeyDays(part: JourneyPart, events: JourneyEvent[]): number[] {
  const d = pieceDates(part, events);
  const first = part.route[0];
  const last = part.route[part.route.length - 1];
  const out: number[] = [];
  for (let k = 0; k < part.qty; k++) if (d[first][k] && d[last][k]) out.push(days(d[first][k]!, d[last][k]!));
  return out;
}

// ------------------------------------------------------------------ Progress
/** 0..1: Σ weight × (done ÷ qty) over the operations of THIS part's route, divided by the route's total weight. */
export function partProgress(part: JourneyPart, events: JourneyEvent[], catalogue: OperationDef[]): number {
  const w = new Map(catalogue.map((o) => [o.key, o.weight]));
  const d = doneByOp(part, events);
  let sum = 0;
  let total = 0;
  for (const op of part.route) {
    const wt = w.get(op) ?? 0;
    total += wt;
    sum += wt * (part.qty ? Math.min(1, d[op] / part.qty) : 0);
  }
  return total ? sum / total : 0;
}

// ------------------------------------------------------------------ Daily report: what to ask on a given day
export interface DayQuestion {
  partId: string;
  /** the operation the pieces are ready for */
  op: string;
  pieces: number;
  /** since when they wait (ISO date) */
  since: string;
  /** days waiting up to `date` */
  days: number;
}

/**
 * Parts to show on the daily report of `date`: pieces ready for an operation (previous one finished, this one not started).
 * For each, the report asks one question: which operation was applied today, or "nothing" — which records a hold, and the
 * waiting time keeps counting. Pieces already worked or held on `date` are not asked again.
 */
export function dayQuestions(parts: JourneyPart[], events: JourneyEvent[], date: string, start: string | ((p: JourneyPart) => string)): DayQuestion[] {
  const out: DayQuestion[] = [];
  for (const part of parts) {
    // only parts already in progress are asked about (a part never touched is not a daily question)
    if (!live(events, part.id).some((e) => e.kind === 'work')) continue;
    const st = typeof start === 'function' ? start(part) : start;
    const answered = new Set(live(events, part.id).filter((e) => e.date === date).map((e) => e.op));
    const d = pieceDates(part, events);
    part.route.forEach((op, i) => {
      if (answered.has(op)) return;
      let pieces = 0;
      let since = '';
      for (let k = 0; k < part.qty; k++) {
        if (d[op][k]) continue;
        const from = i === 0 ? st : d[part.route[i - 1]][k];
        if (!from || from > date) continue;
        pieces++;
        if (!since || from < since) since = from;
      }
      if (pieces) out.push({ partId: part.id, op, pieces, since, days: days(since, date) });
    });
  }
  return out;
}

/** First day a part can be worked: its own since, otherwise its first entry, otherwise today. */
export function startOf(part: JourneyPart, events: JourneyEvent[], today: string): string {
  if (part.since) return part.since;
  const first = live(events, part.id).map((e) => e.date).sort()[0];
  return first ?? today;
}

// ------------------------------------------------------------------ Roll-up (dashboards, export)
export interface JourneyRollup {
  /** equipment name, or "" for the whole project */
  equipment: string;
  parts: number;
  pieces: number;
  /** pieces that went through the LAST operation of their route */
  finished: number;
  /** pieces waiting for an operation right now (previous one finished) */
  waiting: number;
  /** longest wait of any piece right now, in days */
  longestWait: number;
  /** known weight of the pieces (parts without a unit weight are left out, never guessed) */
  kg: number;
  /** share of the parts with a unit weight, 0..1: tells how far to trust `progress` as a weight share */
  kgCoverage: number;
  /** 0..1: progress weighted by kg when every part has a weight, otherwise by number of pieces */
  progress: number;
}

function rollOne(equipment: string, parts: JourneyPart[], events: JourneyEvent[], catalogue: OperationDef[], today: string): JourneyRollup {
  let pieces = 0;
  let finished = 0;
  let waiting = 0;
  let longestWait = 0;
  let kg = 0;
  let withKg = 0;
  for (const p of parts) {
    pieces += p.qty;
    const d = doneByOp(p, events);
    finished += d[p.route[p.route.length - 1]] ?? 0;
    if (p.unitKg) {
      kg += p.unitKg * p.qty;
      withKg++;
    }
    for (const t of timing(p, events, today, startOf(p, events, today))) {
      // a part never touched is not "waiting": only parts in progress count
      if (!live(events, p.id).some((e) => e.kind === 'work')) break;
      waiting += t.waitingPieces;
      longestWait = Math.max(longestWait, t.waitingNow);
    }
  }
  const byKg = parts.length > 0 && withKg === parts.length;
  let num = 0;
  let den = 0;
  for (const p of parts) {
    const w = byKg ? p.unitKg! * p.qty : p.qty;
    num += w * partProgress(p, events, catalogue);
    den += w;
  }
  return { equipment, parts: parts.length, pieces, finished, waiting, longestWait, kg: Math.round(kg * 10) / 10, kgCoverage: parts.length ? withKg / parts.length : 0, progress: den ? num / den : 0 };
}

/** One line per equipment (sorted by name), then the whole project as the last line (equipment ""). */
export function journeyRollup(parts: JourneyPart[], events: JourneyEvent[], catalogue: OperationDef[], today: string): JourneyRollup[] {
  const names = [...new Set(parts.map((p) => p.equipment))].sort((a, b) => a.localeCompare(b, 'fr'));
  return [...names.map((n) => rollOne(n, parts.filter((p) => p.equipment === n), events, catalogue, today)), rollOne('', parts, events, catalogue, today)];
}

// ------------------------------------------------------------------ Import of parts lists
/** What a parts list (Excel, or the tanks already loaded in the app) provides for one part card. */
export interface PartDraft {
  equipment: string;
  rep: string;
  des: string;
  qty: number;
  unitKg?: number;
  dims?: PartDims;
}

/** Part cards from drafts: ids are stable (project + equipment + rep) so a second import updates instead of duplicating. */
export function partsFromDrafts(project: string, drafts: PartDraft[], route: string[]): { parts: JourneyPart[]; issues: string[] } {
  const issues: string[] = [];
  const parts: JourneyPart[] = [];
  const seen = new Set<string>();
  drafts.forEach((d, i) => {
    const equipment = d.equipment.trim();
    const rep = d.rep.trim();
    if (!equipment || !rep) return void issues.push(`Ligne ${i + 1} ignorée : équipement ou repère manquant.`);
    if (!Number.isInteger(d.qty) || d.qty <= 0) return void issues.push(`Repère « ${rep} » (${equipment}) ignoré : quantité invalide.`);
    const id = `${equipment}-${rep}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (seen.has(id)) return void issues.push(`Repère « ${rep} » (${equipment}) en double : seule la première ligne est gardée.`);
    seen.add(id);
    const dims = d.dims && (d.dims.length || d.dims.width || d.dims.thickness) ? d.dims : undefined;
    parts.push({ id, project, equipment, rep, des: d.des.trim(), qty: d.qty, ...(d.unitKg && d.unitKg > 0 ? { unitKg: Math.round(d.unitKg * 100) / 100 } : {}), ...(dims ? { dims } : {}), route: [...route] });
  });
  return { parts, issues };
}