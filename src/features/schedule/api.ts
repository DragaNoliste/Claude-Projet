/**
 * Calls to /api/schedule (local server) and the figures the schedule reads from the other modules:
 * real progress of each tank (part-by-part, same numbers as the Avancement page) and the real crew of the daily reports.
 */
import { SESSION_LOST, versionedKv } from '../../shared/db';
import { autoProgress, figuresOf, listTanks, loadWeights, peopleOf, type ScheduleDoc } from '../../core';
import type { DailyReport } from '../reports/types';

export interface Stored {
  doc: ScheduleDoc | null;
  updated: number | null;
}
export interface SaveOk {
  ok: true;
  updated: number;
}
export interface Conflict {
  conflict: true;
  doc: ScheduleDoc | null;
  updated: number | null;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/schedule${path}`, { method, cache: 'no-store', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status === 401) window.dispatchEvent(new Event(SESSION_LOST));
  const d = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok) throw new Error(d?.error || `Serveur : ${r.status}`);
  return d as T;
}
const enc = encodeURIComponent;

export const getSchedule = (project: string) => call<Stored>('GET', `/${enc(project)}`);
export const saveSchedule = (project: string, doc: ScheduleDoc, base: number | 'new') => call<SaveOk | Conflict>('PUT', `/${enc(project)}`, { doc, base });
export const declareOnServer = (project: string, id: string, change: object) => call<{ ok: true; doc: ScheduleDoc; updated: number }>('POST', `/${enc(project)}/declare`, { id, change });
export const decideOnServer = (project: string, id: string, decision: 'confirm' | 'reject', reason = '') => call<{ ok: true; doc: ScheduleDoc; updated: number }>('POST', `/${enc(project)}/decide`, { id, decision, reason });
export const listSchedules = () => call<{ project: string; updated: number; pending: number }[]>('GET', '');

/** Tanks of a project with the figures the schedule needs (weight, real progress per stage, delivered share). */
export async function loadTankFigures(project: string) {
  const [tanks, w] = await Promise.all([listTanks(versionedKv, project), loadWeights(versionedKv, project)]);
  const byCode = new Map(tanks.map((t) => [t.doc.code, { name: t.doc.name, kg: t.doc.parts.reduce((s, p) => s + p.kg, 0), fig: figuresOf(t.doc.parts, w.weights), parts: t.doc.parts.length, delivered: t.doc.parts.filter((p) => p.delivered >= 1).length }]));
  return byCode;
}
export type TankFigs = Awaited<ReturnType<typeof loadTankFigures>>;

export const autoFor = (doc: ScheduleDoc, figs: TankFigs) => autoProgress(doc, (code) => figs.get(code)?.fig ?? null);

/** Real crew per date from the daily reports (people on the project that day). `null` when the reports cannot be read. */
export async function loadActualCrew(project: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const rows = await versionedKv.listVersioned<DailyReport>('report:');
    for (const [, r] of rows) {
      if (!r?.date || !r.effectif) continue;
      const names = Object.values(r.effectif).flatMap((row) => Object.keys(row));
      const name = names.find((n) => n.toLowerCase() === project.toLowerCase());
      if (!name) continue;
      out.set(r.date, (out.get(r.date) ?? 0) + peopleOf(r, name));
    }
  } catch {
    /* no reports available: the histogram only shows the plan */
  }
  return out;
}
