/**
 * The change history: from the local server (/api/audit) or, in the cloud version, from the database
 * (cloud/history.ts).
 */
import { SESSION_LOST } from '../../shared/db';

export interface Entry {
  id: number;
  at: number;
  last_at: number;
  account_name: string | null;
  kind: string;
  key: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  summary: string | null;
  saves: number;
  has_before: number;
}
export interface HistoryApi {
  list(keyPrefix: string, days: number): Promise<Entry[]>;
  /** the item as it was before that change */
  before(id: number): Promise<unknown>;
  /** the item as it is now (null = no longer exists) */
  current(key: string): Promise<unknown>;
  restore(id: number): Promise<void>;
}

export async function serverGet<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/${path}`, { cache: 'no-store', ...init });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d as { error?: string } | null)?.error || `Serveur : ${r.status}`);
  return d as T;
}

const server: HistoryApi = {
  list: (keyPrefix, days) => serverGet<Entry[]>(`audit?key=${encodeURIComponent(keyPrefix)}&days=${days}&limit=400`),
  before: async (id) => (await serverGet<{ before: unknown }>(`audit/${id}`)).before,
  current: (key) => serverGet<unknown>(`kv/${encodeURIComponent(key)}`),
  restore: async (id) => void (await serverGet(`audit/${id}/restore`, { method: 'POST' })),
};

export let historyApi: HistoryApi = server;
export function setHistoryApi(api: HistoryApi | null) {
  historyApi = api ?? server;
}
