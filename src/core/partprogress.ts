/**
 * Progress entered part by part (shared core: browser + server). Replaces the calculation of the weekly Excel
 * follow-up file (tank sheets): each part has a share 0..1 per workshop stage and a delivered share; the
 * fabrication progress of a part is the sum of its stage shares times the stage weights of the PROJECT.
 *
 * Rules taken from the PAP follow-up file (W48): cutting 10 %, bevelling 5 %, bending 5 %, assembly 25 %,
 * welding 45 %, NDT 5 %, painting 5 %. A tank, a section or a whole project is the average of its parts
 * weighted by their weight in kg. Pure functions only: nothing here mutates its input.
 */
import { STAGES, type StageKey, type TankProgress } from './progress.ts';

/** Percent per stage (0..100), the total must be 100. One set per project. */
export type StageWeights = Record<StageKey, number>;

export const DEFAULT_STAGE_WEIGHTS: StageWeights = { cutting: 10, bevelling: 5, bending: 5, assembly: 25, welding: 45, ndt: 5, painting: 5 };

/** null when the weights are usable, otherwise what is wrong (French, shown in the settings screen). */
export function weightsError(w: Partial<Record<StageKey, number>> | null | undefined): string | null {
  if (!w) return 'Aucune pondération.';
  let total = 0;
  for (const s of STAGES) {
    const v = w[s.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return `La pondération de « ${s.label} » est manquante.`;
    if (v < 0 || v > 100) return `La pondération de « ${s.label} » doit être entre 0 et 100 %.`;
    total += v;
  }
  if (Math.abs(total - 100) > 0.01) return `Le total des pondérations est ${Math.round(total * 100) / 100} % : il doit être de 100 %.`;
  return null;
}

/** The weights when valid, otherwise the default ones (a stored value that was damaged never breaks a page). */
export function usableWeights(w: Partial<Record<StageKey, number>> | null | undefined): StageWeights {
  return weightsError(w) ? { ...DEFAULT_STAGE_WEIGHTS } : { ...(w as StageWeights) };
}

export interface PartLine {
  /** stable identity of the line (marks can repeat in a tank) */
  id: string;
  /** repère / POS MARK, e.g. "1A", "N13" */
  rep: string;
  des: string;
  /** section of the tank: Virole, Fond, Toit, Accessoires… */
  section: string;
  qty: number;
  /** weight of the line in kg, quantity included */
  kg: number;
  /** share 0..1 per stage */
  stages: Record<StageKey, number>;
  /** delivered share 0..1 */
  delivered: number;
  /** free remark on the line (the "Notes" column of the follow-up file) */
  note?: string;
}

/**
 * Stages entered as done / not done (0 % or 100 %), as in the follow-up file where nearly every cell is 0 or 1.
 * Welding is the one stage that can really be half done on a big part, so it also takes intermediate values.
 * Values already stored between 0 and 100 on a done / not done stage are kept and still counted.
 */
export const BINARY_STAGES: readonly StageKey[] = ['cutting', 'bevelling', 'bending', 'assembly', 'ndt', 'painting'];
export const isBinaryStage = (k: StageKey | 'delivered') => k !== 'delivered' && BINARY_STAGES.includes(k);

export const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export const emptyStages = (): Record<StageKey, number> => Object.fromEntries(STAGES.map((s) => [s.key, 0])) as Record<StageKey, number>;

/** Fabrication progress of one part, 0..1. */
export function partFabrication(p: Pick<PartLine, 'stages'>, w: StageWeights): number {
  let sum = 0;
  for (const s of STAGES) sum += clamp01(p.stages[s.key]) * w[s.key];
  return sum / 100;
}

export interface Figures {
  parts: number;
  kg: number;
  /** weighted share per stage, null when the group has no weight */
  stages: Record<StageKey, number | null>;
  delivered: number;
  fabrication: number;
  /** kg fabricated (weight × fabrication) and kg delivered */
  fabricatedKg: number;
  deliveredKg: number;
}

/** Figures of a group of parts (a section, a tank, a project). */
export function figuresOf(parts: readonly PartLine[], w: StageWeights): Figures {
  let kg = 0;
  let fab = 0;
  let del = 0;
  const acc = emptyStages();
  for (const p of parts) {
    kg += p.kg;
    fab += partFabrication(p, w) * p.kg;
    del += clamp01(p.delivered) * p.kg;
    for (const s of STAGES) acc[s.key] += clamp01(p.stages[s.key]) * p.kg;
  }
  const stages = Object.fromEntries(STAGES.map((s) => [s.key, kg ? acc[s.key] / kg : null])) as Record<StageKey, number | null>;
  return { parts: parts.length, kg, stages, delivered: kg ? del / kg : 0, fabrication: kg ? fab / kg : 0, fabricatedKg: fab, deliveredKg: del };
}

/** Sections in order of first appearance, with their figures. */
export function sectionsOf(parts: readonly PartLine[], w: StageWeights): { section: string; figures: Figures }[] {
  const order: string[] = [];
  const by = new Map<string, PartLine[]>();
  for (const p of parts) {
    if (!by.has(p.section)) {
      by.set(p.section, []);
      order.push(p.section);
    }
    by.get(p.section)!.push(p);
  }
  return order.map((section) => ({ section, figures: figuresOf(by.get(section)!, w) }));
}

/** What the existing pages (status, weighted stage) need of a tank; weight in tonnes like the weekly snapshots. */
export function toTankProgress(f: Figures): TankProgress {
  return { weight: f.kg / 1000, stages: f.stages, delivered: f.delivered };
}

// ------------------------------------------------------------------ entry operations (never mutate)

type Target = StageKey | 'delivered';
const setValue = (p: PartLine, target: Target, v: number): PartLine => (target === 'delivered' ? { ...p, delivered: v } : { ...p, stages: { ...p.stages, [target]: v } });

/** Sets one stage (or "delivered") of the given parts. The value is a share 0..1. */
export function setStage(parts: readonly PartLine[], ids: readonly string[], target: Target, value: number): PartLine[] {
  const v = clamp01(value);
  const set = new Set(ids);
  return parts.map((p) => (set.has(p.id) ? setValue(p, target, v) : p));
}

/** Sets one stage of every part of a section (the shortcut: "Shell, welding 100 %"). */
export function setSectionStage(parts: readonly PartLine[], section: string, target: Target, value: number): PartLine[] {
  const v = clamp01(value);
  return parts.map((p) => (p.section === section ? setValue(p, target, v) : p));
}

/** Sets the delivered weight of one part in kg (0..the weight of the line); the share is kg / weight. */
export function setDeliveredKg(parts: readonly PartLine[], id: string, kg: number): PartLine[] {
  return parts.map((p) => (p.id === id ? { ...p, delivered: p.kg > 0 ? clamp01((Number.isFinite(kg) ? kg : 0) / p.kg) : 0 } : p));
}

/** Sets the remark of one part (an empty text removes it). */
export function setNote(parts: readonly PartLine[], id: string, text: string): PartLine[] {
  const note = text.trim();
  return parts.map((p) => {
    if (p.id !== id) return p;
    const { note: _old, ...rest } = p;
    return note ? { ...rest, note } : rest;
  });
}

export type PartInput =Pick<PartLine, 'rep' | 'des' | 'section' | 'qty' | 'kg'>;
export type PartResult = { ok: true; parts: PartLine[] } | { ok: false; error: string };

/** null when a part's identity fields are usable. */
export function partError(p: PartInput): string | null {
  if (!p.rep.trim()) return 'Le repère est obligatoire.';
  if (!p.section.trim()) return 'La partie du réservoir est obligatoire.';
  if (!Number.isFinite(p.qty) || p.qty < 1 || !Number.isInteger(p.qty)) return 'La quantité doit être un nombre entier d’au moins 1.';
  if (!Number.isFinite(p.kg) || p.kg <= 0) return 'Le poids doit être supérieur à 0 kg.';
  return null;
}

const sameKey = (a: PartInput, b: PartInput) => a.section.trim().toLowerCase() === b.section.trim().toLowerCase() && a.rep.trim().toLowerCase() === b.rep.trim().toLowerCase();

/** Adds a new part (all progress at 0). The identity `id` is given by the caller so the result is predictable. */
export function addPart(parts: readonly PartLine[], input: PartInput, id: string): PartResult {
  const err = partError(input);
  if (err) return { ok: false, error: err };
  if (parts.some((p) => p.id === id)) return { ok: false, error: 'Cette ligne existe déjà.' };
  if (parts.some((p) => sameKey(p, input))) return { ok: false, error: `Le repère « ${input.rep.trim()} » existe déjà dans « ${input.section.trim()} ».` };
  const part: PartLine = { id, rep: input.rep.trim(), des: input.des.trim(), section: input.section.trim(), qty: input.qty, kg: input.kg, stages: emptyStages(), delivered: 0 };
  return { ok: true, parts: [...parts, part] };
}

/** Edits the identity fields of an existing part; its progress is kept. */
export function editPart(parts: readonly PartLine[], id: string, patch: Partial<PartInput>): PartResult {
  const cur = parts.find((p) => p.id === id);
  if (!cur) return { ok: false, error: 'Ligne introuvable.' };
  const next: PartInput = { rep: patch.rep ?? cur.rep, des: patch.des ?? cur.des, section: patch.section ?? cur.section, qty: patch.qty ?? cur.qty, kg: patch.kg ?? cur.kg };
  const err = partError(next);
  if (err) return { ok: false, error: err };
  if (parts.some((p) => p.id !== id && sameKey(p, next)) && sameKey(cur, next) === false) return { ok: false, error: `Le repère « ${next.rep.trim()} » existe déjà dans « ${next.section.trim()} ».` };
  return { ok: true, parts: parts.map((p) => (p.id === id ? { ...p, rep: next.rep.trim(), des: next.des.trim(), section: next.section.trim(), qty: next.qty, kg: next.kg } : p)) };
}
