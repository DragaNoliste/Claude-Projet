/**
 * The Pilotage figures, computed by the shared core: by the local server (/api/performance) or, in the cloud
 * version, in the browser (cloud/figures.ts).
 */
import { SESSION_LOST } from '../../shared/db';
import type { Performance } from '../../core';

export type Perf = Performance & { seesCosts: boolean };

async function server(): Promise<Perf> {
  const r = await fetch('/api/performance', { cache: 'no-store' });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d as { error?: string } | null)?.error || `Serveur : ${r.status}`);
  return d as Perf;
}

let source = server;
/** The cloud version supplies its own (null = back to the server). */
export function setPerformanceSource(fn: (() => Promise<Perf>) | null) {
  source = fn ?? server;
}
export const getPerf = () => source();
