/**
 * Live updates in the cloud (Supabase Realtime): changes made elsewhere are passed to the open pages, like the
 * local server's. The changes written by this tab are recognised and ignored.
 */
import type { LiveEvent } from '../shared/live.ts';
import type { Backend, Row } from './store.ts';

export const LIVE_TABLES = ['reports', 'photo_projects', 'documents', 'cost_settings', 'tank_links', 'spaces'] as const;

export interface Change {
  table: string;
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  /** the row after the change (empty for a deletion) */
  new: Row;
  /** identifiers of a deleted row */
  old: Row;
}

/** Application key of a changed row. */
export function keyOf(table: string, r: Row): string {
  if (table === 'reports') return `report:${r.id}`;
  if (table === 'photo_projects') return `project:${r.id}`;
  if (table === 'cost_settings') return 'costSettings';
  if (table === 'tank_links') return `link:${r.kind}:${r.key}`;
  if (table === 'spaces') return 'users';
  return String(r.key);
}

/** Remembers what this tab writes, so that its own changes are not announced to it. */
export function createEcho() {
  const mine = new Set<string>();
  const mark = (table: string, r: Row, what: unknown) => mine.add(`${keyOf(table, r)}@${what}`);
  return {
    track(backend: Backend): Backend {
      const written = (table: string, r: Row) => void mark(table, r, r.version ?? 'saved');
      return {
        ...backend,
        insert: async (t, row) => {
          const r = await backend.insert(t, row);
          if (r) written(t, r);
          return r;
        },
        update: async (t, eq, patch) => {
          const rows = await backend.update(t, eq, patch);
          rows.forEach((r) => written(t, r));
          return rows;
        },
        upsert: async (t, row, identity) => {
          const r = await backend.upsert(t, row, identity);
          written(t, r);
          return r;
        },
        remove: async (t, filter) => {
          if (filter.eq) mark(t, filter.eq, 'deleted');
          await backend.remove(t, filter);
        },
      };
    },
    /** null = this tab's own change, or another workspace */
    event(c: Change, workspace: string, now = Date.now()): LiveEvent | null {
      const deleted = c.eventType === 'DELETE';
      const row = deleted ? c.old : c.new;
      if (row.workspace_id !== workspace) return null;
      const key = keyOf(c.table, row);
      if (deleted ? mine.delete(`${key}@deleted`) : mine.has(`${key}@${row.version ?? 'saved'}`)) return null;
      return {
        type: c.table === 'photo_projects' ? 'project' : c.table === 'tank_links' ? 'link' : 'kv',
        key,
        action: deleted ? 'delete' : c.eventType === 'INSERT' ? 'create' : 'update',
        byId: (row.updated_by as string) ?? undefined,
        at: now,
        updated: deleted ? null : Number(row.version ?? 0) || null,
      };
    },
  };
}
