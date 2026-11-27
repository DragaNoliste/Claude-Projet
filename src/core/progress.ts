/**
 * Fabrication progress of the tanks (weekly follow-up files) — shared core (browser + server).
 * Stages of the workshop, tank status, weighted progress of a group of tanks.
 */

export const STAGES = [
  { key: 'cutting', src: /^CUTTING/, label: 'Débitage' },
  { key: 'bevelling', src: /^BEVEL/, label: 'Chanfreinage' },
  { key: 'bending', src: /^BENDING|^ROLLING/, label: 'Roulage' },
  { key: 'assembly', src: /^ASSEMBL/, label: 'Assemblage' },
  { key: 'welding', src: /^WELD/, label: 'Soudage' },
  { key: 'ndt', src: /^NDT|^CND/, label: 'CND' },
  { key: 'painting', src: /^PAINT/, label: 'Peinture' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];

export type TankStatus = 'TERMINÉ' | 'EN LIVRAISON' | 'EN FABRICATION' | 'NON DÉMARRÉ';
export const STATUS_ORDER: TankStatus[] = ['TERMINÉ', 'EN LIVRAISON', 'EN FABRICATION', 'NON DÉMARRÉ'];

/** Stage keys plus the delivered share. */
export type ProgressKey = StageKey | 'delivered';
export const PROGRESS_KEYS: ProgressKey[] = [...STAGES.map((s) => s.key), 'delivered'];
export const PROGRESS_LABEL: Record<ProgressKey, string> = { ...Object.fromEntries(STAGES.map((s) => [s.key, s.label])), delivered: 'Livraison' } as Record<ProgressKey, string>;

const plainText = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
/** Workshop stage named in a phase or an activity text ("Phase Soudage", "Assemblage virole T1"…), null = other work (grinding, repair…). */
export function stageOfText(text: string): ProgressKey | null {
  const t = plainText(text);
  if (/LIVR|EXPEDI|CHARGEMENT/.test(t)) return 'delivered';
  if (/SABL|SANDBLAST|PEINT|PAINT|TRAITEMENT (DE )?SU[RF]*ACE/.test(t)) return 'painting';
  if (/\bNDT\b|\bCND\b|\bEND\b|RESSUAG|RADIO|ULTRASON|CONTROLE|QUALITE|INSPECTION/.test(t)) return 'ndt';
  if (/SOUD|WELD/.test(t)) return 'welding';
  if (/ASSEMBL|POINTAGE/.test(t)) return 'assembly';
  if (/CINTR|ROUL|BENDING|ROLLING/.test(t)) return 'bending';
  if (/CHANF|CHEUNF|BEVEL/.test(t)) return 'bevelling';
  if (/DEBIT|DECOUP|OXYCOUP|PLASMA|CUTTING/.test(t)) return 'cutting';
  return null;
}
/** Stage of an activity line: its phase, or else its text. */
export function stageOfLine(a: { phase?: string; activite: string }): ProgressKey | null {
  const phase = a.phase && !/OBSERVATION/i.test(a.phase) ? stageOfText(a.phase) : null;
  return phase ?? stageOfText(a.activite);
}

/**
 * Welding of one part of a tank (Virole, Fond…) when the tank's welding was not read from its part lines:
 * deduced = at least what passed NDT / painting / delivery, never above assembly; WELDING sheet (metres) = unknown per part.
 */
export function sectionWelding(s: { stages: Record<StageKey, number | null>; delivered: number | null }, source: 'weld' | 'deduced' | 'recalc'): number | null {
  if (source === 'recalc') return s.stages.welding;
  if (source === 'weld') return null;
  const later = Math.max(s.stages.ndt ?? 0, s.stages.painting ?? 0, s.delivered ?? 0);
  return Math.min(later, s.stages.assembly ?? 1);
}

/** What the progress calculations need of a tank. */
export interface TankProgress {
  weight: number;
  /** share 0..1 per stage, null = not followed / unknown */
  stages: Record<StageKey, number | null>;
  /** delivered share 0..1 */
  delivered: number;
}

export function computeStatus(t: Pick<TankProgress, 'stages' | 'delivered'>): TankStatus {
  if (t.delivered >= 0.995) return 'TERMINÉ';
  if (t.delivered > 0) return 'EN LIVRAISON';
  if (Object.values(t.stages).some((v) => (v ?? 0) > 0)) return 'EN FABRICATION';
  return 'NON DÉMARRÉ';
}

/** Share of the weight done at a stage (weighted by tank weight; tanks where the stage is not followed are left out). */
export function weightedStage(tanks: TankProgress[], key: StageKey | 'delivered') {
  let w = 0;
  let done = 0;
  const total = tanks.reduce((s, t) => s + t.weight, 0);
  for (const t of tanks) {
    const v = key === 'delivered' ? t.delivered : t.stages[key];
    if (v === null) continue;
    w += t.weight;
    done += t.weight * v;
  }
  // Not meaningful when the stage is unknown for most of the weight (e.g. a column in error in the file).
  return w && w >= total * 0.5 ? done / w : null;
}
