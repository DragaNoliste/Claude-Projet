/**
 * Import of a frozen copy of the local database into Supabase (migration phase 4). Rules: scripts/migration-core.mjs.
 *
 *   npm run migrate:plan      compare and report only (nothing is written)
 *   npm run migrate:apply     import (can be run again: only what is missing is done)
 *   npm run migrate:verify    compare again, images downloaded and checked
 *
 * Keys: the project address from .env.local; the SECRET key from .env.migration.local (never committed, never
 * printed). Delete .env.migration.local when the migration is finished.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { supabaseBackend } from '../src/cloud/backend.ts';
import { apply, describePlan, plan, readSource, verify } from './migration-core.mjs';

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const mode = process.argv[2];
if (!['plan', 'apply', 'verify'].includes(mode)) stop('Use: plan, apply or verify.');

const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/(rest\/v1)?\/?$/, '');
const key = (process.env.SUPABASE_SECRET_KEY || '').trim();
if (!url) stop('VITE_SUPABASE_URL is missing (.env.local).');
if (!key.startsWith('sb_secret_')) stop('Put the SECRET key (sb_secret_...) after SUPABASE_SECRET_KEY= in .env.migration.local, then save.');

// the most recent frozen copy, checked against its manifest
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = path.join(root, 'Sauvegardes', 'migration');
const latest = existsSync(base) ? readdirSync(base).sort().at(-1) : null;
if (!latest) stop('No frozen copy: run "npm run migrate:freeze" first.');
const dir = path.join(base, latest);
const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const dbFile = path.join(dir, 'annotator.db');
if (createHash('sha256').update(readFileSync(dbFile)).digest('hex') !== manifest.summary.databaseSha256) stop('The frozen copy has changed since it was taken: take a new one.');
const removalsFile = path.join(dir, 'approved-removals.json');
const removals = existsSync(removalsFile) ? JSON.parse(readFileSync(removalsFile, 'utf8')) : { reports: [], photo_projects: [], maxImages: 0 };

const source = readSource(new DatabaseSync(dbFile, { readOnly: true }));
const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const backend = supabaseBackend(client);
const log = (text) => console.log(`  ${text}`);
const report = (name, text) => {
  writeFileSync(path.join(dir, name), text + '\n');
  console.log(`\nReport saved: ${path.relative(root, path.join(dir, name))}`);
};

console.log(`Frozen copy: ${latest}\n`);
try {
  if (mode === 'verify') {
    const r = await verify(source, backend, removals, log);
    const text = [
      `VALIDATION ${new Date().toISOString()}`,
      ...Object.entries(r.counts).map(([n, c]) => `${n.padEnd(18)} local ${c.local}, identical in the cloud ${c.identical}`),
      `stored image files checked: ${r.storedFiles}`,
      `cloud items unknown locally: ${r.unexpected.length}${r.unexpected.map((x) => `\n  - ${x}`).join('')}`,
      r.failures.length ? `FAILED: ${r.failures.length}\n${r.failures.slice(0, 100).map((x) => `  - ${x}`).join('\n')}` : 'RESULT: everything local is in the cloud and identical.',
    ].join('\n');
    console.log(`\n${text}`);
    report('validation.txt', text);
    process.exitCode = r.failures.length ? 1 : 0;
  } else {
    const p = await plan(source, backend, removals);
    const text = describePlan(p);
    console.log(text);
    if (mode === 'plan') {
      report('dry-run.txt', text);
      console.log('Nothing was written to the cloud.');
    } else {
      console.log('\nImporting...');
      await apply(source, backend, p, log);
      console.log('Import finished. Now run: npm run migrate:verify');
    }
  }
} catch (e) {
  stop(`\nStopped: ${e.message}\nNothing local was changed. The command can be run again.`);
}
