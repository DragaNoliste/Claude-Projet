/** The cloud storage's Backend on Supabase (database rows and the private bucket "photos"). */
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { SESSION_LOST } from '../shared/db.ts'; // ".ts": the import script also runs this file in Node
import type { Backend, Filter, Row } from './store.ts';

const BUCKET = 'photos';
const PAGE = 1000;
/** stable order, needed to read page by page */
const ORDER: Record<string, string[]> = {
  reports: ['id'],
  photo_projects: ['id'],
  documents: ['key'],
  user_settings: ['key'],
  files: ['key'],
  spaces: ['id'],
  profiles: ['id'],
  cost_settings: ['workspace_id'],
  tank_links: ['kind', 'key'],
  document_history: ['id'],
  audit_log: ['id'],
};

function fail(error: PostgrestError, status?: number): never {
  if (status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_LOST));
  if (error.code === '42501') throw new Error('Modification refusée : vos droits ne le permettent pas.');
  if (error.code === '23503') throw new Error('Impossible : des données sont encore rattachées à cet élément.');
  throw new Error(`Base de données : ${error.message}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const where = (q: any, f: Filter) => {
  for (const [k, v] of Object.entries(f.eq ?? {})) q = v === null ? q.is(k, null) : q.eq(k, v);
  if (f.prefix) q = q.like(f.prefix[0], `${f.prefix[1].replace(/[\\%_]/g, '\\$&')}%`);
  if (f.in) q = q.in(f.in[0], f.in[1]);
  if (f.gte) q = q.gte(f.gte[0], f.gte[1]);
  return q;
};

export function supabaseBackend(client: SupabaseClient): Backend {
  const bucket = () => client.storage.from(BUCKET);
  return {
    async select(table, filter) {
      const out: Row[] = [];
      for (let from = 0; ; from += PAGE) {
        let q = where(client.from(table).select('*'), filter);
        for (const c of ORDER[table] ?? []) q = q.order(c);
        const { data, error, status } = await q.range(from, from + PAGE - 1);
        if (error) fail(error, status);
        out.push(...(data as Row[]));
        if (data.length < PAGE) return out;
      }
    },
    async insert(table, row) {
      const { data, error, status } = await client.from(table).insert(row).select().single();
      if (error?.code === '23505') return null; // already exists
      if (error) fail(error, status);
      return data as Row;
    },
    async update(table, eq, patch) {
      const { data, error, status } = await where(client.from(table).update(patch), { eq }).select();
      if (error) fail(error, status);
      return data as Row[];
    },
    async upsert(table, row, identity) {
      const { data, error, status } = await client.from(table).upsert(row, { onConflict: identity.join(',') }).select().single();
      if (error) fail(error, status);
      return data as Row;
    },
    async remove(table, filter) {
      const { error, status } = await where(client.from(table).delete(), filter);
      if (error) fail(error, status);
    },
    async upload(path, data, mime) {
      const { error } = await bucket().upload(path, data, { contentType: mime, upsert: false });
      if (!error) return;
      const code = String((error as { statusCode?: unknown }).statusCode ?? '');
      if (code === '409' || /already exists|duplicate/i.test(error.message)) return; // same content, already there
      throw new Error(`Envoi de l’image impossible : ${error.message}`);
    },
    async download(path) {
      // the free plan sometimes refuses a request when many images are read at once: wait and try again
      for (let attempt = 1; ; attempt++) {
        const { data, error } = await bucket().download(path);
        if (!error) return data;
        const status = (error as { originalError?: { status?: number } }).originalError?.status;
        if (status === 400 || status === 404 || /not found/i.test(error.message)) return undefined;
        if (attempt >= 4) throw new Error(`Lecture de l’image impossible : ${error.message}`);
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    },
    async call(name, args) {
      const { error, status } = await client.rpc(name, args);
      if (error) fail(error, status);
    },
    async removeFiles(paths) {
      const { error } = await bucket().remove(paths);
      if (error) throw new Error(`Suppression de l’image impossible : ${error.message}`);
    },
  };
}
