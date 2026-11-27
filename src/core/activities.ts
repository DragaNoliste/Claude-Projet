/**
 * Activity lines of the daily report — shared core (browser + server).
 * Status, trades per worker, waiting items ↔ activities, equipment text.
 */
import type { Activity, DailyReport, ReportPhoto, Status } from '../features/reports/types.ts';
import { uid } from '../shared/utils.ts';

/** Text of the PHASE / OBSERVATIONS column. */
export const phaseText = (a: { phase?: string; obs: string }) => [a.phase?.trim(), a.obs.trim()].filter(Boolean).join(' — ');

// ------------------------------------------------------------------ Status (replaces the Excel formulas)
export function statusOf(a: Activity): Status {
  if (a.type === 'ATTENTE') return /suivant|next/i.test(a.obs) ? 'ATTENTE PHASE SUIVANTE' : 'EN ATTENTE';
  if (a.etat === 'BLOQUÉ' || /bloq/i.test(a.obs)) return 'BLOQUÉ';
  if (a.avancement !== null && a.avancement >= 100) return 'TERMINÉ';
  if (a.avancement !== null && a.avancement > 0) return 'EN COURS';
  if (a.etat === 'EN COURS') return 'EN COURS';
  if (a.etat === 'NON DÉMARRÉ') return 'NON DÉMARRÉ';
  return 'À RENSEIGNER';
}

export const isFilled = (a: Activity) => !!(a.activite.trim() || a.equipement.trim());

export function projectSummary(r: DailyReport, projet: string) {
  const acts = r.activities.filter((a) => a.projet === projet && a.type === 'ACTIVITE' && isFilled(a));
  const st = acts.map(statusOf);
  return {
    activites: acts.length,
    terminees: st.filter((s) => s === 'TERMINÉ').length,
    enCours: st.filter((s) => s === 'EN COURS').length,
    bloquees: st.filter((s) => s === 'BLOQUÉ').length,
    attente: r.activities.filter((a) => a.projet === projet && a.type === 'ATTENTE' && isFilled(a)).length,
  };
}

/** Split "5555-TB01 | SUMP TANK | M76AAR15" */
export function splitEquip(e: string): { no: string; name: string; tag: string } {
  const [no = '', name = '', tag = ''] = e.split('|').map((x) => x.trim());
  return { no, name, tag };
}

// ------------------------------------------------------------------ Trades per worker
export const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');

/** "Chaudronnier" -> "CHAUDRONNIER" when it matches a trade of the list; other text is kept. */
export function matchMetier(t: string, metiers: string[]): string {
  const p = plain(t);
  if (!p) return '';
  return metiers.find((m) => plain(m) === p) ?? metiers.find((m) => plain(m) === p.replace(/S$/, '')) ?? t.trim();
}

export const MAX_WORKERS = 300;

/** "18 Soudeur + 2 Aide-soudeur" (or "Soudeur + Soudeur") → one trade per worker. */
function parseMoText(mo: string, metiers: string[]): string[] {
  return mo
    .split(/\s*[+,;/]\s*/)
    .filter(Boolean)
    .flatMap((part) => {
      const m = /^(\d+)\s*[x×]?\s*(.+)$/i.exec(part.trim());
      const n = m ? Math.min(MAX_WORKERS, +m[1]) : 1;
      return Array(n).fill(matchMetier(m ? m[2] : part, metiers));
    });
}

/** One trade per worker (NBR people), taken from moList or, for older lines, from the "mo" text. */
export function moSlots(a: Activity, metiers: string[]): string[] {
  const n = Math.min(MAX_WORKERS, Math.max(0, parseInt(a.nbr, 10) || 0));
  const src = a.moList ?? parseMoText(a.mo, metiers);
  return Array.from({ length: n }, (_, i) => src[i] ?? '');
}

/** Workers grouped by trade, in order of appearance: [{ m: 'SOUDEUR', n: 18 }, { m: '', n: 2 } (= trade not chosen yet)]. */
export interface MoGroup {
  m: string;
  n: number;
}
export function moGroups(list: string[]): MoGroup[] {
  const out: MoGroup[] = [];
  for (const m of list) {
    const g = out.find((x) => x.m === m);
    if (g) g.n++;
    else out.push({ m, n: 1 });
  }
  return out;
}
/** Groups → one trade per worker (same trade chosen twice = merged). */
export function fromGroups(groups: MoGroup[]): string[] {
  return moGroups(groups.flatMap((g) => Array(Math.max(0, Math.min(MAX_WORKERS, Math.round(g.n) || 0))).fill(g.m))).flatMap((g) => Array(g.n).fill(g.m));
}

/** Text of the Main-d'œuvre column (Excel): "18 SOUDEUR + 2 AIDE-SOUDEUR". */
export const moText = (list: string[]) =>
  moGroups(list.filter(Boolean))
    .map((g) => `${g.n} ${g.m}`)
    .join(' + ');

// ------------------------------------------------------------------ Waiting items ↔ activities
const dayCount = (depuis: string) => parseInt(depuis, 10) || 0;
export const daysText = (n: number) => `${n} jour${n > 1 ? 's' : ''}`;

/**
 * Waiting items of the previous report, carried into a new one: "waiting since" goes up by the days elapsed,
 * and their photos follow (same stored image, not a copy — it is only erased once no report uses it).
 */
export function carryWaiting(prev: DailyReport, date: string): { activities: Activity[]; photos: ReportPhoto[] } {
  const gap = Math.max(1, Math.round((Date.parse(date) - Date.parse(prev.date)) / 86400000));
  const newId = new Map<string, string>();
  const activities = prev.activities
    .filter((a) => a.type === 'ATTENTE' && isFilled(a))
    .map((a) => {
      const id = uid();
      newId.set(a.id, id);
      return { ...a, id, lineId: a.lineId ?? a.id, depuis: daysText(dayCount(a.depuis) + gap) };
    });
  const photos = prev.photos.filter((p) => p.activityId && newId.has(p.activityId)).map((p) => ({ ...p, activityId: newId.get(p.activityId!)!, ann: p.ann && { ...p.ann } }));
  return { activities, photos };
}

/** "Démarrer": a waiting item becomes an activity of the day (same line, photos follow). */
export const startWaiting = (a: Activity): Activity => ({
  ...a,
  type: 'ACTIVITE',
  etat: 'EN COURS',
  unite: a.unite || 'pcs',
  depuis: '',
  // a bare "Bloqué" note would keep the line blocked (older reports use the observation text as status)
  obs: /^\s*bloqu[ée]?\s*$/i.test(a.obs) ? '' : a.obs,
});

/** "Bloqué": an activity goes to the waiting list, counted from today. */
export const blockActivity = (a: Activity): Activity => ({ ...a, type: 'ATTENTE', etat: 'BLOQUÉ', depuis: daysText(0) });
