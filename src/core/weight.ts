/**
 * Weight of the repères (parts lists) and weight worked — shared core (browser + server).
 * Weight worked on a day = weight of the line's parts × progress gained since the previous report.
 */
import type { Activity, DailyReport, Piece } from '../features/reports/types.ts';

/** Weight of the parts chosen on a line, in kg. */
export const lineKg = (a: Activity) => (a.pieces ?? []).reduce((t, p) => t + (p.kg || 0), 0);
/** Repère text of a line from its parts ("1A, 1B, 1C"). */
export const piecesText = (a: Pick<Activity, 'pieces'>) => (a.pieces ?? []).map((p) => p.rep).join(', ');
/** Same, with the quantities: "1A ×3, 1B". */
export const piecesQtyText = (a: Pick<Activity, 'pieces'>) => (a.pieces ?? []).map((p) => (p.qty && p.qty > 1 ? `${p.rep} ×${p.qty}` : p.rep)).join(', ');
/** Number of units of the chosen repères. */
export const piecesQty = (a: Pick<Activity, 'pieces'>) => (a.pieces ?? []).reduce((t, p) => t + (p.qty ?? 1), 0);
/** A part with a new quantity: weight = unit weight × quantity (bounded by the quantity of the parts list). */
export function withQty(p: Piece, n: number): Piece {
  const unit = p.unitKg ?? p.kg / (p.qty || 1);
  const qty = Math.max(1, Math.min(p.qtyMax ?? Number.MAX_SAFE_INTEGER, Math.round(n) || 1));
  return { ...p, qty, unitKg: unit, kg: unit * qty };
}

/** Note added to the observations for repères typed by hand (not in the parts list). Never says "bloqué": the line is not blocked. */
const FREE_NOTE = /\s*(?:—\s*)?Repères? hors nomenclature\s*:[^—]*/i;
export function withFreeNote(obs: string, pieces: Piece[]): string {
  const base = obs
    .replace(FREE_NOTE, '')
    .replace(/^\s*—\s*/, '')
    .trim();
  const free = pieces.filter((p) => p.free).map((p) => (p.qty && p.qty > 1 ? `${p.rep} ×${p.qty}` : p.rep));
  if (!free.length) return base;
  const note = `${free.length > 1 ? 'Repères' : 'Repère'} hors nomenclature : ${free.join(', ')}`;
  return base ? `${base} — ${note}` : note;
}

export interface WorkedLine {
  date: string;
  a: Activity;
  /** weight of the line's parts (kg) */
  kg: number;
  /** progress before this day and on this day (0–100) */
  from: number;
  to: number;
  /** weight worked that day = kg × (to − from) / 100 */
  worked: number;
}

const textKey = (a: Activity) => `${a.projet}|${a.equipement.trim()}|${a.activite.trim()}`.toLowerCase();
const lineKey = (a: Activity) => a.lineId ?? textKey(a);

/**
 * Weight worked on a day: for every activity line with parts, its weight × the progress gained since the previous report
 * (same line, found by its lineId, or by project + equipment + text for older lines). A line that is new starts from 0 %.
 */
export function workedOn(r: DailyReport, prev: DailyReport | undefined): WorkedLine[] {
  const before = new Map<string, number>();
  for (const a of prev?.activities ?? []) {
    before.set(lineKey(a), a.type === 'ACTIVITE' ? (a.avancement ?? 0) : 0);
    if (a.lineId) before.set(textKey(a), a.type === 'ACTIVITE' ? (a.avancement ?? 0) : 0);
  }
  return r.activities
    .filter((a) => a.type === 'ACTIVITE' && lineKg(a) > 0)
    .map((a) => {
      const kg = lineKg(a);
      const to = Math.max(0, Math.min(100, a.avancement ?? 0));
      const from = Math.min(to, before.get(lineKey(a)) ?? before.get(textKey(a)) ?? 0);
      return { date: r.date, a, kg, from, to, worked: (kg * (to - from)) / 100 };
    });
}

/** Weight worked on every report of the list (sorted by date), each compared with the report just before it. */
export function workedAll(reports: DailyReport[]): Map<string, WorkedLine[]> {
  const sorted = [...reports].sort((x, y) => x.date.localeCompare(y.date));
  return new Map(sorted.map((r, i) => [r.date, workedOn(r, sorted[i - 1])]));
}
