/**
 * Backup of the cloud data to this PC (migration phase 7), on the "Backend" of the cloud storage.
 *
 *   <folder>/snapshots/<date_time>/data.json   every table and the list of accounts (no password)
 *   <folder>/objects/<ab>/<sha256>             every image, stored once whatever the number of snapshots
 *
 *   backup()   reads the cloud (never writes to it) and downloads only the images this PC does not have yet
 *   check()    every image of a snapshot is present with the right content
 *   restore()  puts back what is MISSING in the cloud; what exists there is never changed or removed
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const sha = (data) => createHash('sha256').update(data).digest('hex');
/** tables in the order a restore needs them, with the columns identifying a row */
export const TABLES = {
  spaces: ['workspace_id', 'id'],
  reports: ['workspace_id', 'id'],
  photo_projects: ['workspace_id', 'id'],
  documents: ['workspace_id', 'key'],
  cost_settings: ['workspace_id'],
  user_settings: ['workspace_id', 'user_id', 'key'],
  tank_links: ['workspace_id', 'kind', 'key'],
  files: ['workspace_id', 'key'],
};
/** saved for the record; not restored */
const RECORD_ONLY = ['memberships', 'document_history', 'audit_log'];
const KEEP_LAST = 14;
const KEEP_MONTHS = 6;

const two = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
const objectFile = (folder, hash) => path.join(folder, 'objects', hash.slice(0, 2), hash);
export const listSnapshots = (folder) => {
  const dir = path.join(folder, 'snapshots');
  return existsSync(dir) ? readdirSync(dir).filter((n) => !n.endsWith('.tmp') && existsSync(path.join(dir, n, 'data.json'))).sort() : [];
};
export const readSnapshot = (folder, name) => JSON.parse(readFileSync(path.join(folder, 'snapshots', name, 'data.json'), 'utf8'));

/** The free plan sometimes refuses a request when it is busy: wait and try again before giving up. */
export async function patient(task, { tries = 7, delay = 1000, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (e) {
      if (attempt >= tries) throw e;
      await wait(delay * 2 ** (attempt - 1));
    }
  }
}

async function pool(items, n, task) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await task(items[next++]);
    }),
  );
}

const oneWorkspace = async (backend) => {
  const w = await backend.select('workspaces', {});
  if (w.length !== 1) throw new Error(`Un seul espace de travail attendu, ${w.length} trouvé(s).`);
  return w[0];
};

export async function backup(backend, folder, { accounts = [], now = new Date(), log = () => {}, retry = {} } = {}) {
  const workspace = await patient(() => oneWorkspace(backend), retry);
  const tables = {};
  for (const t of [...Object.keys(TABLES), ...RECORD_ONLY]) tables[t] = await patient(() => backend.select(t, { eq: { workspace_id: workspace.id } }), retry);
  tables.profiles = await patient(() => backend.select('profiles', {}), retry);

  // images: by content, only those not already here
  const wanted = [...new Map(tables.files.map((f) => [f.sha256, f])).values()];
  const missing = wanted.filter((f) => !existsSync(objectFile(folder, f.sha256)) || statSync(objectFile(folder, f.sha256)).size !== Number(f.size));
  let done = 0;
  await pool(missing, 3, async (f) => {
    const blob = await patient(() => backend.download(f.storage_path), retry);
    if (!blob) throw new Error(`image introuvable dans le cloud : ${f.key}`);
    const data = Buffer.from(await blob.arrayBuffer());
    if (sha(data) !== f.sha256) throw new Error(`image reçue abîmée : ${f.key}`);
    const file = objectFile(folder, f.sha256);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, data);
    renameSync(`${file}.tmp`, file);
    if (++done % 100 === 0 || done === missing.length) log(`images downloaded: ${done} / ${missing.length}`);
  });

  // written aside and renamed at the end: an interrupted backup is never taken for a complete one
  const previous = listSnapshots(folder).at(-1);
  let name = stampOf(now);
  while (existsSync(path.join(folder, 'snapshots', name))) name += 'b';
  const tmp = path.join(folder, 'snapshots', `${name}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const counts = Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.length]));
  writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ takenAt: now.toISOString(), workspace, counts, accounts, tables }));
  renameSync(tmp, path.join(folder, 'snapshots', name));

  // content that suddenly shrank (mass deletion, rights problem): keep every older snapshot
  const before = previous ? readSnapshot(folder, previous).counts : null;
  const shrunk = before ? ['reports', 'photo_projects', 'documents', 'files'].filter((t) => counts[t] < before[t] * 0.8) : [];
  const removed = shrunk.length ? [] : prune(folder);
  return { name, counts, downloaded: missing.length, images: wanted.length, shrunk, removed };
}

/** Keeps the latest snapshots and the last one of each recent month; then drops the images nothing refers to. */
export function prune(folder) {
  const all = listSnapshots(folder);
  const monthly = new Map(all.map((n) => [n.slice(0, 7), n])); // last of each month
  const keep = new Set([...all.slice(-KEEP_LAST), ...[...monthly.values()].slice(-KEEP_MONTHS)]);
  const removed = all.filter((n) => !keep.has(n));
  if (!removed.length) return removed;
  for (const n of removed) rmSync(path.join(folder, 'snapshots', n), { recursive: true, force: true });
  const used = new Set([...keep].flatMap((n) => readSnapshot(folder, n).tables.files.map((f) => f.sha256)));
  const objects = path.join(folder, 'objects');
  if (existsSync(objects))
    for (const sub of readdirSync(objects)) for (const file of readdirSync(path.join(objects, sub))) if (!used.has(file)) rmSync(path.join(objects, sub, file));
  return removed;
}

export function check(folder, name = listSnapshots(folder).at(-1)) {
  if (!name) throw new Error('Aucune sauvegarde.');
  const data = readSnapshot(folder, name);
  const failures = [];
  for (const [t, n] of Object.entries(data.counts)) if (data.tables[t]?.length !== n) failures.push(`table ${t}: ${data.tables[t]?.length} lines instead of ${n}`);
  const checked = new Set();
  for (const f of data.tables.files) {
    if (checked.has(f.sha256)) continue;
    checked.add(f.sha256);
    const file = objectFile(folder, f.sha256);
    if (!existsSync(file)) failures.push(`image missing: ${f.key}`);
    else if (sha(readFileSync(file)) !== f.sha256) failures.push(`image damaged: ${f.key}`);
  }
  return { name, takenAt: data.takenAt, counts: data.counts, images: checked.size, failures };
}

export async function restore(backend, folder, { name = listSnapshots(folder).at(-1), apply = false, log = () => {} } = {}) {
  const verified = check(folder, name);
  if (verified.failures.length) throw new Error(`Sauvegarde incomplète : ${verified.failures[0]}`);
  const data = readSnapshot(folder, name);
  const workspace = await oneWorkspace(backend);
  if (workspace.id !== data.workspace.id) throw new Error('Cette sauvegarde vient d’un autre espace de travail.');
  const people = new Set((await backend.select('profiles', {})).map((p) => p.id));
  const report = { name, missing: {}, skipped: [] };
  for (const [table, identity] of Object.entries(TABLES)) {
    const key = (r) => identity.map((c) => r[c]).join('|');
    const there = new Set((await backend.select(table, { eq: { workspace_id: workspace.id } })).map(key));
    let rows = data.tables[table].filter((r) => !there.has(key(r)));
    if (table === 'user_settings') {
      report.skipped.push(...rows.filter((r) => !people.has(r.user_id)).map((r) => `settings of a deleted account: ${r.key}`));
      rows = rows.filter((r) => people.has(r.user_id));
    }
    report.missing[table] = rows.length;
    if (!apply) continue;
    for (const r of rows) {
      const row = { ...r };
      // an author whose account was deleted since cannot be referred to
      for (const c of ['updated_by', 'created_by']) if (row[c] && !people.has(row[c])) row[c] = null;
      if (table === 'files') await backend.upload(row.storage_path, new Blob([readFileSync(objectFile(folder, row.sha256))], { type: row.mime }), row.mime);
      await backend.insert(table, row);
    }
    if (rows.length) log(`${table}: ${rows.length} restored`);
  }
  return report;
}
