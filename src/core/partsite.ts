/**
 * Site follow-up of the parts (shared core: browser + server): what the people on site record about each part —
 * received (approved with a name and a date, backed by a Bon de réception), installed, and a blockage note.
 *
 * Kept in a SEPARATE document from the parts and their progress, so the site role only ever writes these keys
 * (the server and the database rules allow it nothing else):
 *
 *   partsite:<project>:<tank code>   → SiteDoc     (per part id: received / installed / blocked)
 *   partreceipt:<project>:<doc id>   → ReceiptDoc  (a Bon de réception: PDF or Excel, one document can cover several parts)
 *   receipt:<project>:<doc id>       → the file itself (blob store)
 *
 * Rules: a part is received only with at least one Bon de réception attached; it can be installed only once received;
 * a received part that is installed cannot be un-received first. Pure functions: nothing mutates its input.
 */
import { keyPart, type VersionedKv } from './partstore.ts';
import { clamp01, type PartLine } from './partprogress.ts';

export interface SiteEntry {
  /** approved by the site person: who, when, and the Bon(s) de réception that prove it */
  received?: { by: string; at: string; docs: string[] };
  installed?: { by: string; at: string };
  /** what blocks the part on site (author + date); absent = nothing blocks it */
  blocked?: { text: string; by: string; at: string };
}

export interface SiteDoc {
  v: 1;
  project: string;
  code: string;
  /** by part id (the `id` of the line in the tank document) */
  entries: Record<string, SiteEntry>;
}

export interface ReceiptDoc {
  v: 1;
  id: string;
  project: string;
  /** original file name */
  name: string;
  type: string;
  size: number;
  by: string;
  at: string;
}

export const siteKey = (project: string, code: string) => `partsite:${keyPart(project)}:${keyPart(code)}`;
export const siteKeyPrefix = (project: string) => `partsite:${keyPart(project)}:`;
export const receiptKey = (project: string, id: string) => `partreceipt:${keyPart(project)}:${id}`;
export const receiptPrefix = (project: string) => `partreceipt:${keyPart(project)}:`;
/** key of the file itself in the blob store */
export const receiptBlobKey = (project: string, id: string) => `receipt:${keyPart(project)}:${id}`;

export const emptySite = (project: string, code: string): SiteDoc => ({ v: 1, project, code, entries: {} });

// ------------------------------------------------------------------ the Bon de réception file

export const RECEIPT_MAX_BYTES = 15 * 1024 * 1024;
const RECEIPT_EXT = /\.(pdf|xlsx|xlsm|xls)$/i;

/** null when the file can be filed as a Bon de réception, otherwise why not (French). */
export function receiptFileError(name: string, size: number): string | null {
  if (!RECEIPT_EXT.test(name.trim())) return 'Le bon de réception doit être un fichier PDF ou Excel (.pdf, .xlsx, .xls).';
  if (!Number.isFinite(size) || size <= 0) return 'Le fichier est vide.';
  if (size > RECEIPT_MAX_BYTES) return 'Le fichier dépasse 15 Mo.';
  return null;
}

// ------------------------------------------------------------------ entry operations (never mutate)

export type SiteResult = { ok: true; doc: SiteDoc } | { ok: false; error: string };

const put = (doc: SiteDoc, id: string, entry: SiteEntry): SiteDoc => {
  const entries = { ...doc.entries };
  if (entry.received || entry.installed || entry.blocked) entries[id] = entry;
  else delete entries[id];
  return { ...doc, entries };
};
const missing = (parts: readonly PartLine[], ids: readonly string[]) => ids.find((i) => !parts.some((p) => p.id === i));

/** Approves the reception of parts, backed by one or more Bon(s) de réception. Date `at` is an ISO string. */
export function markReceived(doc: SiteDoc, parts: readonly PartLine[], ids: readonly string[], docs: readonly string[], by: string, at: string): SiteResult {
  if (!by.trim()) return { ok: false, error: 'Le nom de la personne qui valide est obligatoire.' };
  if (!ids.length) return { ok: false, error: 'Aucune pièce choisie.' };
  if (!docs.length) return { ok: false, error: 'Joignez au moins un bon de réception (PDF ou Excel).' };
  if (missing(parts, ids)) return { ok: false, error: 'Pièce introuvable.' };
  let next = doc;
  for (const id of ids) {
    const cur = next.entries[id] ?? {};
    const all = [...new Set([...(cur.received?.docs ?? []), ...docs])];
    next = put(next, id, { ...cur, received: { by: by.trim(), at, docs: all } });
  }
  return { ok: true, doc: next };
}

/** Takes back the reception of parts (refused while they are installed). */
export function unmarkReceived(doc: SiteDoc, ids: readonly string[]): SiteResult {
  let next = doc;
  for (const id of ids) {
    const cur = next.entries[id];
    if (!cur?.received) continue;
    if (cur.installed) return { ok: false, error: 'Cette pièce est posée : annulez d’abord la pose.' };
    const { received: _r, ...rest } = cur;
    next = put(next, id, rest);
  }
  return { ok: true, doc: next };
}

/** Marks parts installed (or not). Installing needs the part to be received. */
export function setInstalled(doc: SiteDoc, parts: readonly PartLine[], ids: readonly string[], on: boolean, by: string, at: string): SiteResult {
  if (!by.trim()) return { ok: false, error: 'Le nom de la personne est obligatoire.' };
  if (missing(parts, ids)) return { ok: false, error: 'Pièce introuvable.' };
  let next = doc;
  for (const id of ids) {
    const cur = next.entries[id] ?? {};
    if (on && !cur.received) {
      const p = parts.find((x) => x.id === id);
      return { ok: false, error: `« ${p?.rep ?? id} » n’est pas reçue : validez d’abord la réception.` };
    }
    if (on) next = put(next, id, { ...cur, installed: { by: by.trim(), at } });
    else {
      const { installed: _i, ...rest } = cur;
      next = put(next, id, rest);
    }
  }
  return { ok: true, doc: next };
}

/** Sets the blockage note of a part (an empty text clears it). */
export function setBlocked(doc: SiteDoc, parts: readonly PartLine[], id: string, text: string, by: string, at: string): SiteResult {
  if (missing(parts, [id])) return { ok: false, error: 'Pièce introuvable.' };
  const t = text.trim();
  const cur = doc.entries[id] ?? {};
  if (!t) {
    const { blocked: _b, ...rest } = cur;
    return { ok: true, doc: put(doc, id, rest) };
  }
  if (!by.trim()) return { ok: false, error: 'Le nom de la personne est obligatoire.' };
  return { ok: true, doc: put(doc, id, { ...cur, blocked: { text: t, by: by.trim(), at } }) };
}

/** Entries of parts that no longer exist in the tank are dropped (a part id never comes back). */
export function pruneSite(doc: SiteDoc, parts: readonly PartLine[]): SiteDoc {
  const ids = new Set(parts.map((p) => p.id));
  return { ...doc, entries: Object.fromEntries(Object.entries(doc.entries).filter(([id]) => ids.has(id))) };
}

export interface SiteFigures {
  parts: number;
  kg: number;
  receivedParts: number;
  receivedKg: number;
  installedParts: number;
  installedKg: number;
  blockedParts: number;
  /** shares of the weight, 0..1 */
  received: number;
  installed: number;
}

/** Received / installed / blocked totals of a group of parts, weighted by kg like the rest of the progress. */
export function siteFigures(parts: readonly PartLine[], doc: SiteDoc | null | undefined): SiteFigures {
  const f: SiteFigures = { parts: parts.length, kg: 0, receivedParts: 0, receivedKg: 0, installedParts: 0, installedKg: 0, blockedParts: 0, received: 0, installed: 0 };
  for (const p of parts) {
    f.kg += p.kg;
    const e = doc?.entries[p.id];
    if (e?.received) {
      f.receivedParts++;
      f.receivedKg += p.kg;
    }
    if (e?.installed) {
      f.installedParts++;
      f.installedKg += p.kg;
    }
    if (e?.blocked) f.blockedParts++;
  }
  f.received = f.kg ? clamp01(f.receivedKg / f.kg) : 0;
  f.installed = f.kg ? clamp01(f.installedKg / f.kg) : 0;
  return f;
}

// ------------------------------------------------------------------ storage

export async function loadSite(kv: VersionedKv, project: string, code: string): Promise<{ doc: SiteDoc; version: number }> {
  const { value, updated } = await kv.getVersioned<SiteDoc>(siteKey(project, code));
  return { doc: value ?? emptySite(project, code), version: updated };
}

/** Every site document of a project, by tank code. */
export async function listSites(kv: VersionedKv, project: string): Promise<Map<string, SiteDoc>> {
  const rows = await kv.listVersioned<SiteDoc>(siteKeyPrefix(project));
  return new Map(rows.map(([, d]) => [d.code, d]));
}

/**
 * Changes the site document of one tank, retrying on top of someone else's simultaneous change (two people on site
 * can work on the same tank). `fn` receives the current document and returns the new one, or an error (nothing saved).
 */
export async function updateSite(kv: VersionedKv, project: string, code: string, fn: (doc: SiteDoc) => SiteResult): Promise<SiteResult> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await loadSite(kv, project, code);
    const next = fn(cur.doc);
    if (!next.ok) return next;
    const r = await kv.saveVersioned(siteKey(project, code), next.doc, cur.version || 'new');
    if (r.ok) return next;
  }
  return { ok: false, error: 'Modifications simultanées répétées, réessayez.' };
}

export async function listReceipts(kv: VersionedKv, project: string): Promise<ReceiptDoc[]> {
  const rows = await kv.listVersioned<ReceiptDoc>(receiptPrefix(project));
  return rows.map(([, d]) => d).sort((a, b) => b.at.localeCompare(a.at));
}

export async function saveReceipt(kv: VersionedKv, doc: ReceiptDoc): Promise<{ ok: true } | { ok: false; error: string }> {
  const err = receiptFileError(doc.name, doc.size);
  if (err) return { ok: false, error: err };
  const r = await kv.saveVersioned(receiptKey(doc.project, doc.id), doc, 'new');
  return r.ok ? { ok: true } : { ok: false, error: 'Ce bon de réception existe déjà.' };
}
