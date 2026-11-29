/**
 * The cloud storage engine: the same operations as the local engines of shared/db.ts, on the Supabase tables.
 * The application keeps its keys and documents; only the place where they are kept changes.
 *
 *   report:<space>:<date>        → reports            projects            → photo_projects
 *   users (spaces and lists)     → spaces             images (blobs)      → files + private bucket "photos"
 *   costSettings                 → cost_settings      personal settings   → user_settings (private)
 *   every other key              → documents
 *
 * It talks to a small "Backend" (cloud/backend.ts for Supabase, an in-memory one in the tests).
 */
import type { CloudEngine, SaveResult } from '../shared/db.ts';
import type { ProjectRecord } from '../features/photos/types.ts';
import type { DailyReport } from '../features/reports/types.ts';
import { DEFAULT_FORMAT } from '../features/spaces/projectList.ts';

export type Row = Record<string, unknown>;
export interface Filter {
  eq?: Row;
  /** column starts with the text */
  prefix?: [string, string];
  in?: [string, string[]];
  /** column is at least this value */
  gte?: [string, string];
}
export interface Backend {
  /** every matching row (all pages) */
  select(table: string, filter: Filter): Promise<Row[]>;
  /** null = a row with the same identity already exists */
  insert(table: string, row: Row): Promise<Row | null>;
  /** the rows actually changed (none when nothing matches or the rights refuse it) */
  update(table: string, eq: Row, patch: Row): Promise<Row[]>;
  upsert(table: string, row: Row, identity: string[]): Promise<Row>;
  remove(table: string, filter: Filter): Promise<void>;
  /** an existing file with the same path is kept (the path is made from the content) */
  upload(path: string, data: Blob, mime: string): Promise<void>;
  download(path: string): Promise<Blob | undefined>;
  removeFiles(paths: string[]): Promise<void>;
  /** a function of the database */
  call(name: string, args: Row): Promise<void>;
}

export interface CloudContext {
  workspace: string;
  user: string;
  /** false for a viewer: shared data is not written (the database refuses it anyway) */
  canWrite: boolean;
  /** space where a NEW image is stored; null = shared */
  space: () => string | null;
}

/** Settings that belong to one person. */
const PERSONAL = /^(currentUserId|lastProjectId(:.*)?|defaultStyle|templates)$/;
const LEGACY_SPACE = 'khalid'; // photo projects made before the spaces existed

interface Place {
  table: string;
  /** columns identifying the row, besides the workspace */
  id: Row;
  /** other columns written with it */
  extra: Row;
  /** column holding the content */
  column: 'data' | 'value';
}

const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Real type of an image, whatever the browser (or the old database) says. */
export function imageType(bytes: Uint8Array, declared: string): string {
  const [a, b, c, d] = bytes;
  if (a === 0xff && b === 0xd8 && c === 0xff) return 'image/jpeg';
  if (a === 0x89 && b === 0x50 && c === 0x4e && d === 0x47) return 'image/png';
  if (a === 0x47 && b === 0x49 && c === 0x46) return 'image/gif';
  if (a === 0x52 && b === 0x49 && c === 0x46 && d === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
  if (declared.startsWith('image/')) return declared;
  throw new Error('Fichier refusé : ce n’est pas une image reconnue.');
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export function createCloudStore(backend: Backend, ctx: CloudContext): CloudEngine {
  const ws = { workspace_id: ctx.workspace };

  const place = (key: string): Place => {
    const report = /^report:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (report) return { table: 'reports', id: { id: `${report[1]}:${report[2]}` }, extra: { space_id: report[1], report_date: report[2] }, column: 'data' };
    if (key.startsWith('report:')) throw new Error(`Rapport mal identifié : ${key}`);
    if (key === 'costSettings') return { table: 'cost_settings', id: {}, extra: {}, column: 'data' };
    if (PERSONAL.test(key)) return { table: 'user_settings', id: { user_id: ctx.user, key }, extra: {}, column: 'value' };
    const settings = /^reportSettings:(.+)$/.exec(key);
    return { table: 'documents', id: { key }, extra: { space_id: settings ? settings[1] : null }, column: 'data' };
  };
  const mayWrite = (p: Place) => ctx.canWrite || p.table === 'user_settings';
  const identity = (p: Place) => ['workspace_id', ...Object.keys(p.id)];
  const rowOf = async (p: Place) => (await backend.select(p.table, { eq: { ...ws, ...p.id } }))[0];
  const fullRow = (p: Place, value: unknown): Row => ({ ...ws, ...p.id, ...p.extra, [p.column]: value });

  // ---------------------------------------------------------------- spaces ("users" in the application)
  const readSpaces = async () => {
    const rows = await backend.select('spaces', { eq: ws });
    return rows
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((r) => ({ equipment: [], ...DEFAULT_FORMAT, ...(r.data as Row), id: String(r.id), name: String(r.name) }));
  };
  const writeSpaces = async (list: { id: string; name: string }[]) => {
    const before = await readSpaces();
    for (const s of list) {
      const old = before.find((o) => o.id === s.id);
      // only what changed: a person limited to one space may not rewrite the others
      if (old && JSON.stringify(old) === JSON.stringify({ ...old, ...s })) continue;
      await backend.upsert('spaces', { ...ws, id: s.id, name: s.name, data: s }, ['workspace_id', 'id']);
    }
    // the database refuses to remove a space that still has reports or projects
    for (const o of before) if (!list.some((s) => s.id === o.id)) await backend.remove('spaces', { eq: { ...ws, id: o.id } });
  };

  // ---------------------------------------------------------------- documents by key
  const kvRows = async (prefix: string): Promise<[string, unknown, number][]> => {
    const out: [string, unknown, number][] = [];
    if (prefix.startsWith('report:') || 'report:'.startsWith(prefix)) {
      const rest = prefix.startsWith('report:') ? prefix.slice(7) : '';
      const rows = await backend.select('reports', { eq: ws, ...(rest ? { prefix: ['id', rest] as [string, string] } : {}) });
      for (const r of rows) out.push([`report:${r.id}`, r.data, Number(r.version)]);
      if (prefix.startsWith('report:')) return out.sort((a, b) => a[0].localeCompare(b[0]));
    }
    const filter = prefix ? { prefix: ['key', prefix] as [string, string] } : {};
    for (const r of await backend.select('documents', { eq: ws, ...filter })) out.push([String(r.key), r.data, Number(r.version)]);
    for (const r of await backend.select('user_settings', { eq: { ...ws, user_id: ctx.user }, ...filter })) out.push([String(r.key), r.value, 0]);
    if ('costSettings'.startsWith(prefix)) for (const r of await backend.select('cost_settings', { eq: ws })) out.push(['costSettings', r.data, Number(r.version)]);
    if ('users'.startsWith(prefix)) {
      const spaces = await readSpaces();
      if (spaces.length) out.push(['users', spaces, 0]);
    }
    return out.sort((a, b) => a[0].localeCompare(b[0]));
  };

  const kvGet = async <T>(key: string): Promise<T | undefined> => {
    if (key === 'users') {
      const list = await readSpaces();
      return list.length ? (list as T) : undefined;
    }
    const p = place(key);
    return (await rowOf(p))?.[p.column] as T | undefined;
  };

  const kvSet = async (key: string, value: unknown) => {
    if (key === 'users') {
      if (ctx.canWrite && Array.isArray(value)) await writeSpaces(value as { id: string; name: string }[]);
      return;
    }
    const p = place(key);
    if (!mayWrite(p)) return;
    if (value === undefined || value === null) await backend.remove(p.table, { eq: { ...ws, ...p.id } });
    else await backend.upsert(p.table, fullRow(p, value), identity(p));
  };

  const getVersioned = async <T>(key: string) => {
    const p = place(key);
    const r = await rowOf(p);
    return { value: r?.[p.column] as T | undefined, updated: Number(r?.version ?? 0) };
  };

  const saveVersioned = async (key: string, value: unknown, base: number | 'new' | null): Promise<SaveResult> => {
    const p = place(key);
    if (!mayWrite(p)) return { ok: true, updated: 0 };
    if (base === null || base === 0) {
      const r = await backend.upsert(p.table, fullRow(p, value), identity(p));
      return { ok: true, updated: Number(r.version ?? 0) };
    }
    if (base === 'new') {
      const r = await backend.insert(p.table, fullRow(p, value));
      if (r) return { ok: true, updated: Number(r.version) };
    } else {
      const [r] = await backend.update(p.table, { ...ws, ...p.id, version: base }, { [p.column]: value });
      if (r) return { ok: true, updated: Number(r.version) };
    }
    // nothing written: someone saved in between, or the rights refuse it
    const cur = await rowOf(p);
    if (cur && Number(cur.version) === base) throw new Error('Modification refusée : vos droits ne le permettent pas.');
    if (cur && JSON.stringify(cur[p.column]) === JSON.stringify(value)) return { ok: true, updated: Number(cur.version) };
    const author = cur?.updated_by ? (await backend.select('profiles', { eq: { id: cur.updated_by } }))[0] : undefined;
    return {
      ok: false,
      conflict: {
        value: (cur?.[p.column] as DailyReport | undefined) ?? null,
        updated: cur ? Number(cur.version) : null,
        by: (author?.full_name as string) || undefined,
        at: cur?.updated_at ? Date.parse(String(cur.updated_at)) : undefined,
      },
    };
  };

  // ---------------------------------------------------------------- photo projects
  const listProjects = async () => (await backend.select('photo_projects', { eq: ws })).map((r) => r.data as ProjectRecord);
  const putProject = async (p: ProjectRecord) => {
    if (!ctx.canWrite) return;
    await backend.upsert('photo_projects', { ...ws, id: p.id, space_id: p.ownerId || LEGACY_SPACE, data: p }, ['workspace_id', 'id']);
  };

  // ---------------------------------------------------------------- images
  const fileRows = async (keys: string[]) => (await Promise.all(chunks(keys, 100).map((k) => backend.select('files', { eq: ws, in: ['key', k] })))).flat();

  /** Removes the stored files that no key points to any more (the same image may serve several keys). */
  const dropUnused = async (paths: string[]) => {
    const unused: string[] = [];
    for (const part of chunks([...new Set(paths)], 100)) {
      const used = new Set((await backend.select('files', { eq: ws, in: ['storage_path', part] })).map((r) => r.storage_path));
      unused.push(...part.filter((p) => !used.has(p)));
    }
    if (unused.length) await backend.removeFiles(unused);
  };

  const putBlobs = async (entries: [string, Blob][]) => {
    if (!ctx.canWrite) return;
    for (const [key, blob] of entries) {
      const bytes = await blob.arrayBuffer();
      const mime = imageType(new Uint8Array(bytes.slice(0, 12)), blob.type);
      const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes));
      const [old] = await fileRows([key]);
      const space = old ? (old.space_id as string | null) : ctx.space(); // an image stays in its space
      const storage_path = `${ctx.workspace}/${space ?? 'shared'}/${sha256}`;
      // file first, index second: an interrupted save never leaves a key pointing to nothing
      await backend.upload(storage_path, blob, mime);
      await backend.upsert('files', { ...ws, key, space_id: space, storage_path, sha256, size: bytes.byteLength, mime }, ['workspace_id', 'key']);
      if (old && old.storage_path !== storage_path) await dropUnused([String(old.storage_path)]);
    }
  };

  const getBlob = async (key: string) => {
    const [r] = await fileRows([key]);
    if (!r) return undefined;
    const data = await backend.download(String(r.storage_path));
    return data ? new Blob([data], { type: String(r.mime) }) : undefined;
  };

  const deleteBlobs = async (keys: string[]) => {
    if (!ctx.canWrite || !keys.length) return;
    const rows = await fileRows(keys);
    if (!rows.length) return;
    for (const part of chunks(rows.map((r) => String(r.key)), 100)) await backend.remove('files', { eq: ws, in: ['key', part] });
    await dropUnused(rows.map((r) => String(r.storage_path)));
  };

  return {
    getProject: async (id) => (await backend.select('photo_projects', { eq: { ...ws, id } }))[0]?.data as ProjectRecord | undefined,
    putProject,
    listProjects,
    removeProject: async (id) => {
      if (ctx.canWrite) await backend.remove('photo_projects', { eq: { ...ws, id } });
    },
    getBlob,
    putBlobs,
    deleteBlobs,
    kvGet,
    kvSet,
    kvPrefix: async <T>(prefix: string) => (await kvRows(prefix)).map(([k, v]) => [k, v as T] as [string, T]),
    readAll: async <T>(store: 'projects' | 'blobs' | 'kv'): Promise<[IDBValidKey, T][]> => {
      if (store === 'projects') return (await listProjects()).map((p) => [p.id, p as T]);
      if (store === 'kv') return (await kvRows('')).map(([k, v]) => [k, v as T]);
      const out: [IDBValidKey, T][] = [];
      // an image used by several keys is downloaded once (it counts in the monthly traffic)
      const got = new Map<string, Promise<Blob | undefined>>();
      for (const r of await backend.select('files', { eq: ws })) {
        const path = String(r.storage_path);
        if (!got.has(path)) got.set(path, backend.download(path));
        const data = await got.get(path);
        // a backup must be complete: stop rather than leave an image out
        if (!data) throw new Error(`Image introuvable : ${r.key}`);
        out.push([String(r.key), new Blob([data], { type: String(r.mime) }) as T]);
      }
      return out;
    },
    writeAll: async (store, entries) => {
      if (store === 'projects') for (const [, p] of entries) await putProject(p as ProjectRecord);
      else if (store === 'kv') for (const [k, v] of entries) await kvSet(String(k), v);
      else await putBlobs(entries.map(([k, v]) => [String(k), v as Blob]));
    },
    getVersioned,
    listVersioned: async <T>(prefix: string) => (await kvRows(prefix)).map(([k, v, version]) => [k, v as T, version] as [string, T, number]),
    saveVersioned,
  };
}
