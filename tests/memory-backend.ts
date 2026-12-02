/** An in-memory Backend that behaves like the cloud database for the tests (no network). */
import assert from 'node:assert/strict';
import type { Backend, Filter, Row } from '../src/cloud/store.ts';

export function memory() {
  const tables: Record<string, Row[]> = {};
  const files = new Map<string, Blob>();
  const calls: [string, Row][] = [];
  const identity: Record<string, string[]> = {
    reports: ['workspace_id', 'id'],
    photo_projects: ['workspace_id', 'id'],
    documents: ['workspace_id', 'key'],
    cost_settings: ['workspace_id'],
    user_settings: ['workspace_id', 'user_id', 'key'],
    spaces: ['workspace_id', 'id'],
    files: ['workspace_id', 'key'],
    tank_links: ['workspace_id', 'kind', 'key'],
    audit_log: ['id'],
    workspaces: ['id'],
    document_history: ['id'],
  };
  let clock = 1000;
  const t = (name: string) => (tables[name] ??= []);
  const match = (f: Filter) => (r: Row) =>
    Object.entries(f.eq ?? {}).every(([k, v]) => r[k] === v) &&
    (!f.prefix || String(r[f.prefix[0]]).startsWith(f.prefix[1])) &&
    (!f.in || f.in[1].includes(String(r[f.in[0]]))) &&
    (!f.gte || String(r[f.gte[0]]) >= f.gte[1]);
  // like the database: a new version at every write (trigger of migration 5); content kept as JSON text
  const stored = (row: Row) => ({ ...(JSON.parse(JSON.stringify(row)) as Row), version: ++clock });
  const find = (name: string, row: Row, cols = identity[name]) => t(name).find((r) => cols.every((c) => r[c] === row[c]));
  const backend: Backend = {
    select: async (n, f) => t(n).filter(match(f)).map((r) => structuredClone(r)),
    insert: async (n, row) => {
      // like the database, which numbers these rows itself
      if ((n === 'audit_log' || n === 'document_history') && row.id === undefined) row = { id: t(n).length + 1, ...row };
      if (find(n, row)) return null;
      t(n).push(stored(row));
      return t(n).at(-1)!;
    },
    update: async (n, eq, patch) => {
      const hit = t(n).filter(match({ eq }));
      for (const r of hit) Object.assign(r, stored(patch));
      return hit;
    },
    upsert: async (n, row, cols) => {
      assert.deepEqual(cols, identity[n], `identity of ${n}`);
      const old = find(n, row, cols);
      if (old) return Object.assign(old, stored(row));
      t(n).push(stored(row));
      return t(n).at(-1)!;
    },
    remove: async (n, f) => {
      tables[n] = t(n).filter((r) => !match(f)(r));
    },
    upload: async (path, data) => void (files.has(path) || files.set(path, data)),
    download: async (path) => files.get(path),
    removeFiles: async (paths) => paths.forEach((p) => files.delete(p)),
    call: async (name, args) => void calls.push([name, args]),
  };
  return { backend, tables, files, t, calls };
}
