/**
 * Storage layer. Interchangeable engines with the same API:
 *  - "cloud"   : Supabase (cloud build only, see cloud/store.ts);
 *  - "sqlite"  : the local server (server/) stores everything in data/annotator.db
 *                → data is permanent and shared by every device of the network;
 *  - "browser" : IndexedDB inside the browser (fallback when the app is not served by server/,
 *                e.g. `npm run dev`).
 * Content:
 *  - projects : ProjectRecord (metadata + per-photo text, no binaries)
 *  - blobs    : image binaries, keys "<photoId>:orig|:prev|:thumb", "rp:<id>[:o|:t]"
 *  - kv       : settings, users, lists, templates + daily reports under "report:<ownerId>:<yyyy-mm-dd>"
 */
import type { ProjectRecord } from '../features/photos/types';
import type { DailyReport } from '../features/reports/types';

type StoreName = 'projects' | 'blobs' | 'kv';

// ================================================================== Browser engine (IndexedDB)
const DB_NAME = 'industrial-photo-annotator';
// Version 1 on purpose: the Version 1 app can still open the same database.
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await openDB();
  const tx = d.transaction(store, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const result = await reqToPromise(fn(tx.objectStore(store)));
  await done;
  return result;
}

async function idbReadAll<T>(store: StoreName): Promise<[IDBValidKey, T][]> {
  const d = await openDB();
  return new Promise((resolve, reject) => {
    const out: [IDBValidKey, T][] = [];
    const tx = d.transaction(store, 'readonly');
    const req = tx.objectStore(store).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      out.push([c.primaryKey, c.value as T]);
      c.continue();
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbWriteAll(store: StoreName, entries: [IDBValidKey, unknown][]): Promise<void> {
  if (!entries.length) return;
  const d = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const [k, v] of entries) {
      if (s.keyPath) s.put(v);
      else s.put(v, k);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function idbDeleteKeys(store: StoreName, keys: IDBValidKey[]): Promise<void> {
  if (!keys.length) return;
  const d = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const k of keys) s.delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

interface Engine {
  getProject(id: string): Promise<ProjectRecord | undefined>;
  putProject(p: ProjectRecord): Promise<void>;
  listProjects(): Promise<ProjectRecord[]>;
  removeProject(id: string): Promise<void>;
  getBlob(key: string): Promise<Blob | undefined>;
  putBlobs(entries: [string, Blob][]): Promise<void>;
  deleteBlobs(keys: string[]): Promise<void>;
  kvGet<T>(key: string): Promise<T | undefined>;
  kvSet<T>(key: string, value: T): Promise<void>;
  kvPrefix<T>(prefix: string): Promise<[string, T][]>;
  readAll<T>(store: StoreName): Promise<[IDBValidKey, T][]>;
  writeAll(store: StoreName, entries: [IDBValidKey, unknown][]): Promise<void>;
}

const browser: Engine = {
  getProject: (id) => withStore('projects', 'readonly', (s) => s.get(id) as IDBRequest<ProjectRecord | undefined>),
  putProject: async (p) => void (await withStore('projects', 'readwrite', (s) => s.put(p))),
  listProjects: () => withStore('projects', 'readonly', (s) => s.getAll() as IDBRequest<ProjectRecord[]>),
  removeProject: async (id) => void (await withStore('projects', 'readwrite', (s) => s.delete(id))),
  getBlob: (key) => withStore('blobs', 'readonly', (s) => s.get(key) as IDBRequest<Blob | undefined>),
  putBlobs: (entries) => idbWriteAll('blobs', entries),
  deleteBlobs: (keys) => idbDeleteKeys('blobs', keys),
  kvGet: <T>(key: string) => withStore('kv', 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>),
  kvSet: async (key, value) => void (await withStore<unknown>('kv', 'readwrite', (s) => (value === undefined || value === null ? s.delete(key) : s.put(value, key)) as IDBRequest<unknown>)),
  kvPrefix: async <T>(prefix: string) => {
    const range = IDBKeyRange.bound(prefix, prefix + '￿');
    const d = await openDB();
    return new Promise<[string, T][]>((resolve, reject) => {
      const out: [string, T][] = [];
      const tx = d.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').openCursor(range);
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        out.push([String(c.primaryKey), c.value as T]);
        c.continue();
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
    });
  },
  readAll: idbReadAll,
  writeAll: idbWriteAll,
};

// ================================================================== SQLite engine (server/)
const enc = encodeURIComponent;
/** Read-only accounts: writes are skipped here (the server would refuse them anyway). */
let writeAllowed = true;
export function setWriteAccess(allowed: boolean) {
  writeAllowed = allowed;
}
/** Fired when the server says the session has ended (expired, account disabled…). */
export const SESSION_LOST = 'ipa-session-lost';
/** This browser tab: sent with every change, so that it ignores its own live events. */
export const CLIENT_ID = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
async function http(method: string, path: string, body?: BodyInit, type?: string): Promise<Response> {
  if (method !== 'GET' && !writeAllowed) return new Response(null, { status: 204 });
  const r = await fetch(`/api/${path}`, { method, body, headers: { 'X-Client': CLIENT_ID, ...(type ? { 'Content-Type': type } : {}) } });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  if (!r.ok && r.status !== 404) {
    let msg = '';
    try {
      msg = ((await r.json()) as { error?: string }).error ?? '';
    } catch {
      /* not JSON */
    }
    throw new Error(msg || `Serveur : ${r.status}`);
  }
  return r;
}
const getJSON = async <T>(path: string): Promise<T | undefined> => {
  const r = await http('GET', path);
  if (r.status === 404 || r.status === 204) return undefined;
  const v = (await r.json()) as T | null;
  return v === null ? undefined : v;
};
const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

const sqlite: Engine = {
  getProject: (id) => getJSON<ProjectRecord>(`projects/${enc(id)}`),
  putProject: async (p) => void (await http('PUT', `projects/${enc(p.id)}`, JSON.stringify(p), 'application/json')),
  listProjects: async () => (await getJSON<ProjectRecord[]>('projects')) ?? [],
  removeProject: async (id) => void (await http('DELETE', `projects/${enc(id)}`)),
  getBlob: async (key) => {
    const r = await http('GET', `blobs/${enc(key)}`);
    return r.status === 404 || r.status === 204 ? undefined : await r.blob();
  },
  putBlobs: async (entries) => {
    for (const [k, b] of entries) await http('PUT', `blobs/${enc(k)}`, b, b.type || 'application/octet-stream');
  },
  deleteBlobs: async (keys) => {
    if (keys.length) await http('POST', 'blobs/_delete', JSON.stringify(keys), 'application/json');
  },
  kvGet: (key) => getJSON(`kv/${enc(key)}`),
  kvSet: async (key, value) => {
    if (value === undefined || value === null) await http('DELETE', `kv/${enc(key)}`);
    else await http('PUT', `kv/${enc(key)}`, JSON.stringify(value), 'application/json');
  },
  kvPrefix: async (prefix) => (await getJSON(`kv?prefix=${enc(prefix)}`)) ?? [],
  readAll: async <T>(store: StoreName): Promise<[IDBValidKey, T][]> => {
    if (store === 'projects') return ((await getJSON<ProjectRecord[]>('projects')) ?? []).map((p) => [p.id, p as T]);
    if (store === 'kv') return (await getJSON<[string, T][]>('kv')) ?? [];
    const list = (await getJSON<[string, string, number][]>('blobs')) ?? [];
    const out: [IDBValidKey, T][] = [];
    for (const [k] of list) {
      const b = await sqlite.getBlob(k);
      if (b) out.push([k, b as T]);
    }
    return out;
  },
  writeAll: async (store, entries) => {
    if (store === 'projects') for (const c of chunks(entries, 100)) await http('POST', 'projects/_bulk', JSON.stringify(c.map(([, v]) => v)), 'application/json');
    else if (store === 'kv') for (const c of chunks(entries, 200)) await http('POST', 'kv/_bulk', JSON.stringify(c), 'application/json');
    else await sqlite.putBlobs(entries as [string, Blob][]);
  },
};

// ================================================================== Cloud engine (Supabase, cloud build only)
/** Same operations, plus versioned saves. Implemented in cloud/store.ts, which registers itself here. */
export interface CloudEngine extends Engine {
  getVersioned<T>(key: string): Promise<{ value: T | undefined; updated: number }>;
  listVersioned<T>(prefix: string): Promise<[string, T, number][]>;
  saveVersioned(key: string, value: unknown, base: number | 'new' | null): Promise<SaveResult>;
}
let cloud: CloudEngine | null = null;
/** Called after a cloud sign-in (null at sign-out). The local build never calls it. */
export function setCloudEngine(engine: CloudEngine | null) {
  cloud = engine;
  infoPromise = null;
}

// ================================================================== Engine selection
export interface StorageInfo {
  mode: 'sqlite' | 'browser' | 'cloud';
  auth?: boolean;
  file?: string;
  projects?: number;
  reports?: number;
  blobs?: number;
  bytes?: number;
}
let infoPromise: Promise<StorageInfo> | null = null;
export function storageInfo(refresh = false): Promise<StorageInfo> {
  if (cloud) return Promise.resolve({ mode: 'cloud', auth: true });
  if (!infoPromise || refresh) {
    infoPromise = (async () => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 2500);
        const r = await fetch('/api/health', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (r.ok && r.headers.get('content-type')?.includes('application/json')) {
          const h = await r.json();
          if (h?.storage === 'sqlite') return { mode: 'sqlite', ...h } as StorageInfo;
        }
      } catch {
        /* no server: browser storage */
      }
      return { mode: 'browser' } as StorageInfo;
    })();
  }
  return infoPromise;
}
const engine = async (): Promise<Engine> => cloud ?? ((await storageInfo()).mode === 'sqlite' ? sqlite : browser);

/** Backup helpers (current engine). */
export const backupDb = {
  readAll: async <T>(store: StoreName) => (await engine()).readAll<T>(store),
  writeAll: async (store: StoreName, entries: [IDBValidKey, unknown][]) => (await engine()).writeAll(store, entries),
};

export const db = {
  async getReport(id: string): Promise<DailyReport | undefined> {
    return (await engine()).kvGet<DailyReport>('report:' + id);
  },
  async putReport(r: DailyReport): Promise<void> {
    await (await engine()).kvSet('report:' + r.id, r);
  },
  async deleteReport(id: string): Promise<void> {
    await (await engine()).kvSet('report:' + id, undefined);
  },
  async listReports(ownerId: string): Promise<DailyReport[]> {
    const all = await (await engine()).kvPrefix<DailyReport>(`report:${ownerId}:`);
    return all
      .map(([, v]) => v)
      .filter((r) => r && r.ownerId === ownerId)
      .sort((a, b) => a.date.localeCompare(b.date));
  },
  /** Reports of a space with their version (server). Without the server: version 0 (no concurrent use). */
  async listReportsVersioned(ownerId: string): Promise<{ report: DailyReport; updated: number }[]> {
    if (cloud)
      return (await cloud.listVersioned<DailyReport>(`report:${ownerId}:`))
        .filter(([, v]) => v && v.ownerId === ownerId)
        .map(([, report, updated]) => ({ report, updated }))
        .sort((a, b) => a.report.date.localeCompare(b.report.date));
    if ((await storageInfo()).mode !== 'sqlite') return (await db.listReports(ownerId)).map((report) => ({ report, updated: 0 }));
    const rows = (await getJSON<[string, DailyReport, number][]>(`kv?prefix=${enc(`report:${ownerId}:`)}&versions=1`)) ?? [];
    return rows
      .filter(([, v]) => v && v.ownerId === ownerId)
      .map(([, report, updated]) => ({ report, updated }))
      .sort((a, b) => a.report.date.localeCompare(b.report.date));
  },
  /** One report and its version (server). */
  async getReportVersioned(id: string): Promise<{ report?: DailyReport; updated: number }> {
    if (cloud) {
      const { value, updated } = await cloud.getVersioned<DailyReport>('report:' + id);
      return { report: value, updated };
    }
    if ((await storageInfo()).mode !== 'sqlite') return { report: await db.getReport(id), updated: 0 };
    const r = await http('GET', `kv/${enc('report:' + id)}`);
    const v = (await r.json()) as DailyReport | null;
    return { report: v ?? undefined, updated: Number(r.headers.get('X-Updated') ?? 0) };
  },
  /**
   * Saves a report made on version `base` (null = no check, 'new' = must not exist yet).
   * Someone else saved in between → { conflict } with their version, nothing is written.
   */
  async saveReport(r: DailyReport, base: number | 'new' | null): Promise<SaveResult> {
    if (cloud) return cloud.saveVersioned('report:' + r.id, r, base);
    if ((await storageInfo()).mode !== 'sqlite') {
      await db.putReport(r);
      return { ok: true, updated: 0 };
    }
    if (!writeAllowed) return { ok: true, updated: 0 };
    const res = await fetch(`/api/kv/${enc('report:' + r.id)}`, {
      method: 'PUT',
      body: JSON.stringify(r),
      headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT_ID, ...(base !== null && base !== 0 ? { 'X-Base': String(base) } : {}) },
    });
    if (res.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
    const data = (await res.json().catch(() => ({}))) as { updated?: number; error?: string; value?: DailyReport | null; by?: string; at?: number };
    if ((data as { conflict?: boolean }).conflict) return { ok: false, conflict: { value: data.value ?? null, updated: data.updated ?? null, by: data.by, at: data.at } };
    if (!res.ok) throw new Error(data.error || `Serveur : ${res.status}`);
    return { ok: true, updated: data.updated ?? 0 };
  },
  async deleteKeys(keys: string[]): Promise<void> {
    await (await engine()).deleteBlobs(keys);
  },
  async getProject(id: string): Promise<ProjectRecord | undefined> {
    return (await engine()).getProject(id);
  },
  async putProject(p: ProjectRecord): Promise<void> {
    await (await engine()).putProject(p);
  },
  async listProjects(): Promise<ProjectRecord[]> {
    return (await (await engine()).listProjects()).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async deleteProject(p: ProjectRecord): Promise<void> {
    await (await engine()).removeProject(p.id);
    await db.deletePhotoBlobs(p.photos.map((ph) => ph.id));
  },
  async getBlob(key: string): Promise<Blob | undefined> {
    return (await engine()).getBlob(key);
  },
  async putBlobs(entries: [string, Blob][]): Promise<void> {
    await (await engine()).putBlobs(entries);
  },
  async deletePhotoBlobs(photoIds: string[]): Promise<void> {
    await db.deleteKeys(photoIds.flatMap((id) => ['orig', 'prev', 'thumb'].map((s) => `${id}:${s}`)));
  },
  async kvGet<T>(key: string): Promise<T | undefined> {
    return (await engine()).kvGet<T>(key);
  },
  async kvSet<T>(key: string, value: T): Promise<void> {
    await (await engine()).kvSet(key, value);
  },
  async kvPrefix<T>(prefix: string): Promise<[string, T][]> {
    return (await engine()).kvPrefix<T>(prefix);
  },
};

// ================================================================== Browser → SQLite transfer
/** What this browser still holds locally (IndexedDB), for the one-time transfer to SQLite. */
export async function browserDataSummary() {
  if (typeof indexedDB === 'undefined') return { projects: 0, reports: 0, images: 0 };
  const [p, kv, blobs] = await Promise.all([
    browser.listProjects(),
    browser.kvPrefix('report:'),
    openDB().then(
      (d) =>
        new Promise<number>((resolve) => {
          const r = d.transaction('blobs', 'readonly').objectStore('blobs').count();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => resolve(0);
        }),
    ),
  ]);
  return { projects: p.length, reports: kv.length, images: blobs };
}

/** Copy everything from this browser into the SQLite database (same keys are replaced). */
export async function transferBrowserToSqlite(progress?: (done: number, total: number) => void) {
  const [projects, kv] = await Promise.all([idbReadAll<ProjectRecord>('projects'), idbReadAll('kv')]);
  const keys = await openDB().then(
    (d) =>
      new Promise<IDBValidKey[]>((resolve, reject) => {
        const r = d.transaction('blobs', 'readonly').objectStore('blobs').getAllKeys();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }),
  );
  const total = keys.length + 2;
  let done = 0;
  for (const k of keys) {
    const b = await browser.getBlob(String(k));
    if (b) await sqlite.putBlobs([[String(k), b]]);
    progress?.(++done, total);
  }
  await sqlite.writeAll('projects', projects);
  progress?.(++done, total);
  await sqlite.writeAll(
    'kv',
    kv.map(([k, v]) => [String(k), v]),
  );
  progress?.(++done, total);
  await sqlite.kvSet('transfer:last', { at: new Date().toISOString(), projects: projects.length, kv: kv.length, images: keys.length });
}

/**
 * Versioned access to any key, whatever the engine (cloud, local server, browser storage): what the progress entry
 * part by part needs (core/partstore.ts). The browser-only fallback has no versions: it never reports a conflict.
 */
export const versionedKv = {
  async getVersioned<T>(key: string): Promise<{ value: T | undefined; updated: number }> {
    if (cloud) return cloud.getVersioned<T>(key);
    if ((await storageInfo()).mode !== 'sqlite') return { value: await browser.kvGet<T>(key), updated: 0 };
    const r = await http('GET', `kv/${enc(key)}`);
    if (r.status === 404 || r.status === 204) return { value: undefined, updated: 0 };
    const v = (await r.json()) as T | null;
    return { value: v ?? undefined, updated: Number(r.headers.get('X-Updated') ?? 0) };
  },
  async listVersioned<T>(prefix: string): Promise<[string, T, number][]> {
    if (cloud) return cloud.listVersioned<T>(prefix);
    if ((await storageInfo()).mode !== 'sqlite') return (await browser.kvPrefix<T>(prefix)).map(([k, v]) => [k, v, 0] as [string, T, number]);
    return (await getJSON<[string, T, number][]>(`kv?prefix=${enc(prefix)}&versions=1`)) ?? [];
  },
  async saveVersioned(key: string, value: unknown, base: number | 'new' | null): Promise<{ ok: true; updated: number } | { ok: false; conflict: unknown }> {
    if (cloud) return cloud.saveVersioned(key, value, base);
    if ((await storageInfo()).mode !== 'sqlite') {
      await browser.kvSet(key, value);
      return { ok: true, updated: 0 };
    }
    if (!writeAllowed) return { ok: true, updated: 0 };
    const res = await fetch(`/api/kv/${enc(key)}`, {
      method: 'PUT',
      body: JSON.stringify(value),
      headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT_ID, ...(base !== null && base !== 0 ? { 'X-Base': String(base) } : {}) },
    });
    if (res.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
    const data = (await res.json().catch(() => ({}))) as { updated?: number; error?: string; conflict?: boolean };
    if (data.conflict) return { ok: false, conflict: data };
    if (!res.ok) throw new Error(data.error || `Serveur : ${res.status}`);
    return { ok: true, updated: data.updated ?? 0 };
  },
};

export type SaveResult ={ ok: true; updated: number } | { ok: false; conflict: { value: DailyReport | null; updated: number | null; by?: string; at?: number } };

/**
 * Changes a shared setting without overwriting someone else's change made at the same time:
 * reads it with its version, applies `fn`, saves on that version; if someone saved in between, reads again and
 * re-applies `fn` on their version (up to 4 times). Server only.
 */
export async function kvUpdate<T>(key: string, fn: (cur: T | undefined) => T): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (cloud) {
      const { value, updated } = await cloud.getVersioned<T>(key);
      const next = fn(value);
      if ((await cloud.saveVersioned(key, next, updated || 'new')).ok) return next;
      continue;
    }
    const g = await fetch(`/api/kv/${encodeURIComponent(key)}`, { cache: 'no-store' });
    if (g.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
    if (!g.ok) throw new Error(((await g.json().catch(() => ({}))) as { error?: string }).error || `Serveur : ${g.status}`);
    const cur = ((await g.json()) as T | null) ?? undefined;
    const base = g.headers.get('X-Updated') ?? 'new';
    const next = fn(cur);
    const r = await fetch(`/api/kv/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify(next), headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT_ID, 'X-Base': base } });
    const d = (await r.json().catch(() => ({}))) as { conflict?: boolean; error?: string };
    if (!r.ok) throw new Error(d.error || `Serveur : ${r.status}`);
    if (!d.conflict) return next;
  }
  throw new Error('modifications simultanées répétées, réessayez');
}
