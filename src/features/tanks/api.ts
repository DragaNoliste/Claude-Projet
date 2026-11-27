/** Calls to /api/tanks (figures computed on the server by the shared core). */
import { SESSION_LOST } from '../../shared/db';
import type { MatchHow, TankDetail, TankSummary } from '../../core';

export interface ReviewItems {
  lines: { key: string; projet: string; equipement: string; count: number }[];
  excel: { key: string; project: string; code: string; group: string; how: MatchHow; id: string }[];
}
export interface TankList {
  tanks: TankSummary[];
  review: ReviewItems | null;
  spaces: string[];
}
export type TankPage = TankDetail & { nomenclature: { file: string; importedAt: number; versions: number } | null };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/tanks${path}`, { cache: 'no-store', ...init });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data as { error?: string } | null)?.error || `Serveur : ${r.status}`);
  return data as T;
}

export const tanksApi = {
  list: () => call<TankList>(''),
  get: (id: string) => call<TankPage>(`/${encodeURIComponent(id)}`),
  resolve: (q: { projet?: string; equipement?: string; excelKey?: string }) =>
    call<{ id: string | null }>(`/resolve?${new URLSearchParams(q.excelKey ? { excel: q.excelKey } : { projet: q.projet ?? '', equipement: q.equipement ?? '' })}`),
  link: (kind: 'line' | 'excel', key: string, tankId: string | null | 'auto') =>
    call<{ ok: true }>('/links', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, key, tankId }) }),
};
