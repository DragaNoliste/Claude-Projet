/**
 * Migration step 4.1: a frozen copy of the local database, taken while the application may be running, with a
 * manifest (counts and checksums) used later to validate the import. The live database is only READ.
 *
 *   npm run migrate:freeze            → Sauvegardes/migration/<date_time>/{annotator.db, manifest.json}
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(root, process.env.DB || 'data/annotator.db');
const sha = (data) => createHash('sha256').update(data).digest('hex');
const stop = (text) => {
  console.error(text);
  process.exit(1);
};
if (!existsSync(source)) stop(`Database not found: ${source}`);

const now = new Date();
const two = (n) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
const dir = path.join(root, 'Sauvegardes', 'migration', stamp);
if (existsSync(dir)) stop(`Already exists: ${dir}`);
mkdirSync(dir, { recursive: true });
const copy = path.join(dir, 'annotator.db');

// VACUUM INTO writes a consistent copy and changes nothing in the source
const live = new DatabaseSync(source, { readOnly: true });
live.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
live.close();

const db = new DatabaseSync(copy, { readOnly: true });
const integrity = db.prepare('pragma integrity_check').get().integrity_check;
if (integrity !== 'ok') stop(`The copy failed its integrity check: ${integrity}`);

const tables = {};
for (const t of ['projects', 'kv', 'blobs', 'accounts', 'tank_links', 'kv_history', 'audit_log']) tables[t] = db.prepare(`select count(*) n from ${t}`).get().n;
const blobs = [];
const keys = new Set();
const contents = new Map();
for (const r of db.prepare('select key, type, size, data from blobs order by key').iterate()) {
  if (r.size !== r.data.length) stop(`Image with a wrong size: ${r.key}`);
  const h = sha(r.data);
  blobs.push([r.key, r.type, r.size, h]);
  keys.add(r.key);
  contents.set(h, r.size);
}
const kv = db.prepare('select key, value from kv order by key').all().map((r) => [r.key, sha(r.value)]);
const projects = db.prepare('select id, data from projects order by id').all();

// references: every photo of a project and every photo of a report must have its images
const missing = [];
for (const p of projects) for (const ph of JSON.parse(p.data).photos ?? []) if (!keys.has(`${ph.id}:orig`)) missing.push(`project ${p.id}: ${ph.id}:orig`);
const reports = {};
for (const r of db.prepare("select value from kv where key like 'report:%'").all()) {
  const report = JSON.parse(r.value);
  (reports[report.ownerId] ??= []).push(report.date);
  for (const ph of report.photos ?? []) if (!keys.has(`rp:${ph.id}`) && !keys.has(`rp:${ph.id}:o`)) missing.push(`report ${report.id}: rp:${ph.id}`);
}
for (const list of Object.values(reports)) list.sort();
db.close();

const total = (list) => list.reduce((s, n) => s + n, 0);
const summary = {
  takenAt: now.toISOString(),
  databaseBytes: statSync(copy).size,
  databaseSha256: sha(readFileSync(copy)),
  integrity,
  tables,
  imageBytes: total(blobs.map((b) => b[2])),
  distinctImages: contents.size,
  distinctImageBytes: total([...contents.values()]),
  reports: Object.fromEntries(Object.entries(reports).map(([s, d]) => [s, { count: d.length, first: d[0], last: d.at(-1) }])),
  missingImages: missing,
};
writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ summary, projects: projects.map((p) => [p.id, sha(p.data)]), kv, blobs }, null, 1));
console.log(JSON.stringify(summary, null, 1));
console.log(`\nFrozen copy: ${path.relative(root, dir)}`);
