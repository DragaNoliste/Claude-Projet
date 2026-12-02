/**
 * Storage of the progress entered part by part (shared core: browser + server).
 *
 * One document PER TANK (not one per project): two people entering progress on two different tanks never collide,
 * and a save only rewrites one tank. Keys (they go to the existing `documents` table, with versions, history and live
 * updates, so no new table is needed):
 *
 *   partprogress:<project>:<tank code>  → TankPartsDoc   (the parts of one tank and their progress)
 *   partweights:<project>               → WeightsDoc     (stage weights of the project)
 *
 * Everything goes through a small "VersionedKv" (what the cloud engine already offers), so the same code runs on the
 * cloud store, on the local server and on the in-memory store of the tests.
 */
import { weightsError, usableWeights, type PartLine, type StageWeights } from './partprogress.ts';

export interface TankPartsDoc {
  /** format of the document, to migrate it one day */
  v: 1;
  project: string;
  /** identifies the tank inside the project: the title of its block in the follow-up, e.g. "FSA Seal Tank A1" */
  code: string;
  /** client tag, e.g. "V-55TM01" (informative: may be empty) */
  clientTag: string;
  name: string;
  /** family of tanks it was filed under in the Excel follow-up (sheet name), e.g. "FSA SEAL TANK" */
  group: string;
  drawing: string;
  parts: PartLine[];
  /** where the parts were loaded from (never changes afterwards) */
  source?: { file: string; loadedAt: string };
}

export interface WeightsDoc {
  v: 1;
  weights: StageWeights;
}

/** What the storage needs: the three versioned operations of the cloud engine. */
export interface VersionedKv {
  getVersioned<T>(key: string): Promise<{ value: T | undefined; updated: number }>;
  listVersioned<T>(prefix: string): Promise<[string, T, number][]>;
  saveVersioned(key: string, value: unknown, base: number | 'new' | null): Promise<{ ok: true; updated: number } | { ok: false; conflict: unknown }>;
}

/** Same idea as the tank identifiers elsewhere: letters and digits, one dash between words, no ":" (the key separator). */
export const keyPart = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || '-';

export const partsKey = (project: string, code: string) => `partprogress:${keyPart(project)}:${keyPart(code)}`;
export const partsPrefix = (project: string) => `partprogress:${keyPart(project)}:`;
export const weightsKey = (project: string) => `partweights:${keyPart(project)}`;

const DOC_FIELDS = ['project', 'code', 'clientTag', 'name', 'group', 'drawing'] as const;
const PART_FIELDS = ['rep', 'des', 'section', 'qty', 'kg', 'tag', 'drawing', 'type', 'material'] as const;
const same = (a: unknown, b: unknown) => (a ?? '') === (b ?? '');

/**
 * Tells whether a change of a tank document touches its STRUCTURE (a tank created or deleted, a part added, removed
 * or its identity / weight edited) rather than only the progress (stages, delivered, notes). The server uses it to
 * keep part creation, edit and deletion for the administrator and the accounts he gave that right to; ticking
 * progress stays open to everyone who may edit. Returns a short description of the first structural change, or
 * null when there is none. Anything that cannot be read as a tank document counts as structural (never silently open).
 */
export function structureChange(before: unknown, after: unknown): string | null {
  const ok = (d: unknown): d is TankPartsDoc => !!d && typeof d === 'object' && Array.isArray((d as TankPartsDoc).parts);
  if (before === null || before === undefined) return after === null || after === undefined ? null : 'création d’un réservoir';
  if (after === null || after === undefined) return 'suppression d’un réservoir';
  if (!ok(before) || !ok(after)) return 'document illisible';
  for (const f of DOC_FIELDS) if (!same(before[f], after[f])) return `modification du réservoir (${f})`;
  const old = new Map(before.parts.map((p) => [p.id, p]));
  const seen = new Set<string>();
  for (const p of after.parts) {
    const o = old.get(p.id);
    if (!o) return `ajout de la pièce ${p.rep}`;
    seen.add(p.id);
    for (const f of PART_FIELDS) if (!same(o[f], p[f])) return `modification de la pièce ${o.rep} (${f})`;
  }
  for (const o of before.parts) if (!seen.has(o.id)) return `suppression de la pièce ${o.rep}`;
  return null;
}

export interface LoadedTank {
  doc: TankPartsDoc;
  /** version to give back when saving */
  version: number;
}

export async function loadTank(kv: VersionedKv, project: string, code: string): Promise<LoadedTank | null> {
  const { value, updated } = await kv.getVersioned<TankPartsDoc>(partsKey(project, code));
  return value ? { doc: value, version: updated } : null;
}

/** Every tank of a project, in the order of their tags. */
export async function listTanks(kv: VersionedKv, project: string): Promise<LoadedTank[]> {
  const rows = await kv.listVersioned<TankPartsDoc>(partsPrefix(project));
  return rows.map(([, doc, version]) => ({ doc, version })).sort((a, b) => a.doc.code.localeCompare(b.doc.code,'en', { numeric: true }));
}

/**
 * Changes the parts of one tank without overwriting someone else's change made at the same time: reads the tank with
 * its version, applies `fn`, saves on that version; if someone saved in between, reads again and re-applies `fn` on
 * their version (up to 4 times). `fn` returns the new parts, or an error text (nothing is saved then).
 */
export async function updateTank(
  kv: VersionedKv,
  project: string,
  code: string,
  fn: (parts: readonly PartLine[], doc: TankPartsDoc) => { ok: true; parts: PartLine[] } | { ok: false; error: string },
): Promise<{ ok: true; doc: TankPartsDoc } | { ok: false; error: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await loadTank(kv, project, code);
    if (!cur) return { ok: false, error: `Réservoir introuvable : ${code}.` };
    const next = fn(cur.doc.parts, cur.doc);
    if (!next.ok) return next;
    const doc: TankPartsDoc = { ...cur.doc, parts: next.parts };
    const r = await kv.saveVersioned(partsKey(project, code), doc, cur.version || 'new');
    if (r.ok) return { ok: true, doc };
  }
  return { ok: false, error: 'Modifications simultanées répétées, réessayez.' };
}

export interface SeedReport {
  created: string[];
  /** tanks that already exist: left exactly as they are (the progress entered since must never be overwritten) */
  kept: string[];
}

/** Creates the tanks that do not exist yet. An existing tank is NEVER touched. */
export async function seedTanks(kv: VersionedKv, docs: readonly TankPartsDoc[]): Promise<SeedReport> {
  const report: SeedReport = { created: [], kept: [] };
  for (const doc of docs) {
    const key = partsKey(doc.project, doc.code);
    // look first: the store treats a save of identical content as a success, which would hide that the tank exists
    if ((await kv.getVersioned<TankPartsDoc>(key)).value) {
      report.kept.push(doc.code);
      continue;
    }
    // 'new' still guards against someone creating it between the look and the save
    const r = await kv.saveVersioned(key, doc, 'new');
    (r.ok ? report.created : report.kept).push(doc.code);
  }
  return report;
}

/** Stage weights of the project; the defaults when none was saved or the saved ones are damaged. */
export async function loadWeights(kv: VersionedKv, project: string): Promise<{ weights: StageWeights; custom: boolean; version: number }> {
  const { value, updated } = await kv.getVersioned<WeightsDoc>(weightsKey(project));
  const custom = !!value && weightsError(value.weights) === null;
  return { weights: usableWeights(value?.weights), custom, version: updated };
}

/** Saves the weights of a project (refused when they do not total 100 %). */
export async function saveWeights(kv: VersionedKv, project: string, weights: StageWeights): Promise<{ ok: true } | { ok: false; error: string }> {
  const err = weightsError(weights);
  if (err) return { ok: false, error: err };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { updated } = await kv.getVersioned<WeightsDoc>(weightsKey(project));
    const r = await kv.saveVersioned(weightsKey(project), { v: 1, weights: { ...weights } } satisfies WeightsDoc, updated || 'new');
    if (r.ok) return { ok: true };
  }
  return { ok: false, error: 'Modifications simultanées répétées, réessayez.' };
}
