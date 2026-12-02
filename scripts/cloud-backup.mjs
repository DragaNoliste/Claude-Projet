/**
 * Backup of the cloud data to Sauvegardes\cloud on this PC. Rules: scripts/backup-core.mjs.
 *
 *   npm run backup:cloud                    take a backup (reads the cloud only)
 *   npm run backup:cloud -- --if-older 20   only if the last one is older than 20 hours (scheduled task)
 *   npm run backup:check                    check the last backup
 *   npm run backup:restore                  show what is missing in the cloud compared with the last backup
 *   npm run backup:restore -- --apply       put the missing items back (nothing existing is changed)
 *
 * Needs .env.local and a secret key in .env.backup.local (or .env.migration.local).
 */
import { existsSync, mkdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { supabaseBackend } from '../src/cloud/backend.ts';
import { backup, check, listSnapshots, readSnapshot, restore } from './backup-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const folder = path.join(root, 'Sauvegardes', 'cloud');
const args = process.argv.slice(2);
const mode = args[0] && !args[0].startsWith('--') ? args[0] : 'backup';
const log = (text) => console.log(`  ${text}`);
/** one line per backup, success or failure */
const journal = (text) => {
  mkdirSync(folder, { recursive: true });
  appendFileSync(path.join(folder, 'journal.txt'), `${new Date().toLocaleString('fr-FR')}  ${text}\n`);
};
const stop = (text) => {
  console.error(text);
  if (mode === 'backup') journal(`ÉCHEC : ${text}`);
  process.exit(1);
};

try {
  if (mode === 'check') {
    const r = check(folder);
    console.log(`Backup ${r.name}: ${r.counts.reports} reports, ${r.counts.photo_projects} photo projects, ${r.counts.documents} documents, ${r.images} images.`);
    console.log(r.failures.length ? `FAILED:\n${r.failures.slice(0, 50).join('\n')}` : 'Complete and readable.');
    process.exit(r.failures.length ? 1 : 0);
  }

  const hours = args.includes('--if-older') ? Number(args[args.indexOf('--if-older') + 1]) : 0;
  const last = listSnapshots(folder).at(-1);
  if (mode === 'backup' && hours && last && Date.now() - Date.parse(readSnapshot(folder, last).takenAt) < hours * 3600000) process.exit(0);

  for (const f of ['.env.local', '.env.backup.local']) if (existsSync(f)) process.loadEnvFile(f);
  if (!process.env.SUPABASE_SECRET_KEY && existsSync('.env.migration.local')) process.loadEnvFile('.env.migration.local');
  const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/(rest\/v1)?\/?$/, '');
  const key = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url || !key.startsWith('sb_secret_')) stop('Missing address (.env.local) or secret key (.env.backup.local).');
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const backend = supabaseBackend(client);

  if (mode === 'restore') {
    const apply = args.includes('--apply');
    const r = await restore(backend, folder, { apply, log });
    console.log(`Backup ${r.name}. ${apply ? 'Restored' : 'Missing in the cloud'}:`);
    for (const [t, n] of Object.entries(r.missing)) console.log(`  ${t.padEnd(16)} ${n}`);
    for (const s of r.skipped) console.log(`  skipped: ${s}`);
    if (!apply) console.log('Nothing was written. To put the missing items back: npm run backup:restore -- --apply');
    process.exit(0);
  }

  const { data, error } = await client.auth.admin.listUsers({ perPage: 1000 });
  if (error) throw new Error(error.message);
  const accounts = data.users.map((u) => ({ id: u.id, email: u.email, created_at: u.created_at }));
  const r = await backup(backend, folder, { accounts, log });
  const checked = check(folder, r.name);
  if (checked.failures.length) stop(`Backup ${r.name} is incomplete: ${checked.failures[0]}`);
  const line = `OK ${r.name} : ${r.counts.reports} rapports, ${r.counts.photo_projects} projets, ${r.counts.documents} documents, ${r.images} images (${r.downloaded} téléchargées)`;
  console.log(line);
  if (r.shrunk.length) {
    const warning = `ATTENTION : beaucoup moins d’éléments qu’à la sauvegarde précédente (${r.shrunk.join(', ')}). Aucune ancienne sauvegarde n’a été supprimée.`;
    console.log(warning);
    journal(warning);
  }
  journal(line);
} catch (e) {
  stop(e.message);
}
