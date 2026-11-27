/**
 * Merging two versions of the same daily report saved at the same time by two people (shared core).
 *
 *   base   = the version both started from
 *   mine   = the version being saved
 *   theirs = the version the other person saved in between
 *
 * Every change of each side is kept: lines added on either side, lines deleted on one side and untouched on the
 * other, fields changed on one side only. When both changed the SAME field of the SAME line differently, the
 * version being saved wins and the other value is reported (it also stays in the history of the server).
 */
import type { Activity, DailyReport, ReportPhoto } from '../features/reports/types.ts';

/** JSON with sorted keys: two objects with the same content compare equal whatever their key order. */
export function stableJson(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}
const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

export interface MergeResult<T> {
  value: T;
  /** what both changed differently (kept: the version being saved) */
  conflicts: string[];
}

/** Three-way merge of a plain object, field by field. */
function mergeFields<T extends object>(base: T | undefined, mine: T, theirs: T, label: (k: string) => string, skip: string[] = []): MergeResult<T> {
  const out = { ...theirs } as Record<string, unknown>;
  const conflicts: string[] = [];
  const b = (base ?? {}) as Record<string, unknown>;
  const m = mine as Record<string, unknown>;
  const t = theirs as Record<string, unknown>;
  for (const k of new Set([...Object.keys(m), ...Object.keys(t), ...Object.keys(b)])) {
    if (skip.includes(k)) continue;
    if (same(m[k], b[k])) out[k] = t[k];
    else if (same(t[k], b[k]) || same(m[k], t[k])) out[k] = m[k];
    else {
      out[k] = m[k];
      conflicts.push(label(k));
    }
    if (out[k] === undefined) delete out[k];
  }
  return { value: out as T, conflicts };
}

/** Three-way merge of a list of items with an id (activity lines, photos). */
function mergeList<T extends { id: string }>(base: T[], mine: T[], theirs: T[], merge: (b: T | undefined, m: T, t: T) => MergeResult<T>, name: (x: T) => string): MergeResult<T[]> {
  const B = new Map(base.map((x) => [x.id, x]));
  const M = new Map(mine.map((x) => [x.id, x]));
  const T = new Map(theirs.map((x) => [x.id, x]));
  const conflicts: string[] = [];
  const out: T[] = [];
  for (const t of theirs) {
    const m = M.get(t.id);
    const b = B.get(t.id);
    if (!m) {
      // deleted on my side: deleted if they did not change it, else kept (their change wins over my deletion)
      if (b && same(b, t)) continue;
      if (b) conflicts.push(`ligne « ${name(t)} » supprimée de votre côté mais modifiée par l’autre personne : conservée`);
      out.push(t);
      continue;
    }
    const r = merge(b, m, t);
    conflicts.push(...r.conflicts);
    out.push(r.value);
  }
  // lines only in my version: added by me (kept), or deleted by them
  mine.forEach((m, i) => {
    if (T.has(m.id)) return;
    const b = B.get(m.id);
    if (b && same(b, m)) return; // they deleted it, I did not touch it
    if (b) conflicts.push(`ligne « ${name(m)} » supprimée par l’autre personne mais modifiée de votre côté : conservée`);
    // insert after the line that precedes it in my version
    const prev = mine
      .slice(0, i)
      .reverse()
      .find((x) => out.some((o) => o.id === x.id));
    const at = prev ? out.findIndex((o) => o.id === prev.id) + 1 : 0;
    out.splice(at, 0, m);
  });
  return { value: out, conflicts };
}

const FIELD: Record<string, string> = {
  activite: 'activité',
  avancement: 'avancement',
  equipement: 'équipement',
  etat: 'état',
  obs: 'observations',
  phase: 'phase',
  nbr: 'NBR',
  moList: 'main-d’œuvre',
  mo: 'main-d’œuvre',
  qte: 'quantité',
  pieces: 'repères',
  depuis: 'en attente depuis',
};

export function mergeReports(base: DailyReport | undefined, mine: DailyReport, theirs: DailyReport): MergeResult<DailyReport> {
  const conflicts: string[] = [];
  const lineName = (a: Activity) => (a.activite || a.equipement || a.id).slice(0, 60);
  const acts = mergeList<Activity>(base?.activities ?? [], mine.activities, theirs.activities, (b, m, t) => mergeFields(b, m, t, (k) => `ligne « ${lineName(m)} » : ${FIELD[k] ?? k}`), lineName);
  const photos = mergeList<ReportPhoto>(
    base?.photos ?? [],
    mine.photos,
    theirs.photos,
    (b, m, t) => mergeFields(b, m, t, (k) => `photo : ${k}`),
    (p) => p.caption || 'photo',
  );
  const top = mergeFields(base, mine, theirs, (k) => ({ header: 'en-tête', effectif: 'effectif', next: 'travaux prévus', problems: 'problèmes', hse: 'HSE' })[k] ?? k, [
    'activities',
    'photos',
    'updatedAt',
    'createdAt',
  ]);
  conflicts.push(...acts.conflicts, ...photos.conflicts, ...top.conflicts);
  return {
    value: { ...top.value, activities: acts.value, photos: photos.value, createdAt: Math.min(mine.createdAt, theirs.createdAt), updatedAt: Math.max(mine.updatedAt, theirs.updatedAt) },
    conflicts,
  };
}

/** Short French summary of what changed between two versions of a report (history of the server). */
export function reportChanges(before: DailyReport | undefined, after: DailyReport | undefined): string[] {
  if (!before && after) return [`rapport créé (${after.activities.length} ligne(s))`];
  if (before && !after) return [`rapport supprimé (${before.activities.length} ligne(s))`];
  if (!before || !after) return [];
  const out: string[] = [];
  const B = new Map(before.activities.map((a) => [a.id, a]));
  const A = new Map(after.activities.map((a) => [a.id, a]));
  const name = (a: Activity) => `« ${(a.activite || a.equipement || 'ligne').slice(0, 50)} »`;
  for (const a of after.activities) {
    const b = B.get(a.id);
    if (!b) out.push(`ligne ajoutée ${name(a)}`);
    else if (!same(a, b)) {
      const f = Object.keys({ ...a, ...b }).filter((k) => !same((a as never)[k], (b as never)[k]));
      const detail = f.map((k) => (k === 'avancement' ? `avancement ${b.avancement ?? '—'} → ${a.avancement ?? '—'} %` : (FIELD[k] ?? k))).join(', ');
      out.push(`ligne modifiée ${name(a)} : ${detail}`);
    }
  }
  for (const b of before.activities) if (!A.has(b.id)) out.push(`ligne supprimée ${name(b)}`);
  const ph = after.photos.length - before.photos.length;
  if (ph) out.push(`${ph > 0 ? '+' : ''}${ph} photo(s)`);
  for (const k of ['header', 'effectif', 'next', 'problems', 'hse'] as const)
    if (!same(before[k], after[k])) out.push(({ header: 'en-tête', effectif: 'effectif', next: 'travaux prévus', problems: 'problèmes', hse: 'HSE' } as const)[k] + ' modifié');
  return out;
}
