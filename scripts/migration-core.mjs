/**
 * Import of the local database into the cloud (migration phase 4), independent of the connection: it works on the
 * "Backend" of the cloud storage (Supabase in scripts/migrate-to-cloud.mjs, in memory in the tests).
 *
 *   plan()    compares the frozen local database with the cloud and says what would be done (writes nothing)
 *   apply()   does it; running it again does only what is still missing
 *   verify()  compares everything again, images by checksum
 *
 * Rules that protect existing data:
 *   - the local database is only read;
 *   - an item changed by a person in the cloud (it has an author) is never overwritten: reported as a conflict;
 *   - nothing is removed from the cloud except the items of the approved removal list, and only if they do not
 *     exist in the local database;
 *   - other cloud items unknown locally are kept and reported.
 */
import { createHash } from 'node:crypto';
import { imageType } from '../src/cloud/store.ts';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const iso = (ms) => new Date(ms).toISOString();
const PERSONAL = /^(currentUserId|lastProjectId(:.*)?|defaultStyle|templates)$/;
const LEGACY_SPACE = 'khalid';
const parseBefore = (text) => (text === null || text === undefined || text === '' ? null : JSON.parse(text));

/** Reads the local database (a node:sqlite DatabaseSync opened read only). */
export function readSource(db) {
  const kv = db.prepare('select key, value, updated from kv order by key').all();
  const projects = db.prepare('select id, data, updated from projects order by id').all();
  const blobs = db.prepare('select key, type, size from blobs order by key').all();
  const getBlob = db.prepare('select data from blobs where key = ?');
  return {
    kv: kv.map((r) => ({ key: r.key, value: JSON.parse(r.value), updated: r.updated })),
    projects: projects.map((r) => ({ id: r.id, data: JSON.parse(r.data), updated: r.updated })),
    blobs: blobs.map((r) => ({ key: r.key, type: r.type })),
    bytes: (key) => Buffer.from(getBlob.get(key).data),
    accounts: db.prepare('select id, name, role from accounts').all(),
    links: db.prepare('select kind, key, tank_id from tank_links').all(),
    history: db.prepare('select id, key, value, replaced from kv_history order by id').all(),
    audit: db.prepare('select at, last_at, account_id, account_name, kind, key, action, before, summary, saves from audit_log order by id').all(),
  };
}

/** The rows the cloud must contain, from the local data. */
function wanted(source, ws, adminId, problems) {
  const spaces = source.kv.find((r) => r.key === 'users')?.value ?? [];
  const known = new Set(spaces.map((s) => s.id));
  const needSpace = (space, what) => {
    if (space !== null && !known.has(space)) problems.push(`${what}: espace inconnu « ${space} »`);
    return space;
  };
  const rows = { spaces: [], reports: [], photo_projects: [], documents: [], cost_settings: [], user_settings: [], tank_links: [] };
  for (const s of spaces) rows.spaces.push({ workspace_id: ws, id: s.id, name: s.name, data: s });
  /** image key → spaces whose content uses it */
  const used = new Map();
  const use = (key, space) => used.set(key, (used.get(key) ?? new Set()).add(space));

  for (const { key, value, updated } of source.kv) {
    if (key === 'users') continue;
    const report = /^report:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (report) {
      const [, space, date] = report;
      needSpace(space, key);
      rows.reports.push({ workspace_id: ws, id: `${space}:${date}`, space_id: space, report_date: date, data: value, version: updated });
      for (const ph of value.photos ?? []) for (const s of ['', ':o', ':t']) use(`rp:${ph.id}${s}`, space);
    } else if (key.startsWith('report:')) problems.push(`rapport mal identifié : ${key}`);
    else if (key === 'costSettings') rows.cost_settings.push({ workspace_id: ws, data: value, version: updated });
    else if (PERSONAL.test(key)) rows.user_settings.push({ workspace_id: ws, user_id: adminId, key, value });
    else {
      const settings = /^reportSettings:(.+)$/.exec(key);
      rows.documents.push({ workspace_id: ws, key, space_id: settings ? needSpace(settings[1], key) : null, data: value, version: updated });
    }
  }
  for (const p of source.projects) {
    const space = needSpace(p.data.ownerId || LEGACY_SPACE, `projet ${p.id}`);
    rows.photo_projects.push({ workspace_id: ws, id: p.id, space_id: space, data: p.data, version: p.updated });
    for (const ph of p.data.photos ?? []) for (const s of ['orig', 'prev', 'thumb']) use(`${ph.id}:${s}`, space);
  }
  for (const l of source.links) rows.tank_links.push({ workspace_id: ws, kind: l.kind, key: l.key, tank_id: l.tank_id });

  const files = source.blobs.map(({ key, type }) => {
    const bytes = source.bytes(key);
    // used by one space → that space; by several or by none → shared
    const owners = used.get(key);
    const space = owners?.size === 1 ? [...owners][0] : null;
    let mime;
    try {
      mime = imageType(bytes.subarray(0, 12), type);
    } catch {
      problems.push(`image illisible : ${key}`);
      mime = null;
    }
    const sha256 = sha(bytes);
    return { workspace_id: ws, key, space_id: space, storage_path: `${ws}/${space ?? 'shared'}/${sha256}`, sha256, size: bytes.length, mime };
  });
  return { rows, files };
}

const IDENTITY = {
  spaces: ['workspace_id', 'id'],
  reports: ['workspace_id', 'id'],
  photo_projects: ['workspace_id', 'id'],
  documents: ['workspace_id', 'key'],
  cost_settings: ['workspace_id'],
  user_settings: ['workspace_id', 'user_id', 'key'],
  tank_links: ['workspace_id', 'kind', 'key'],
};
const idOf = (table, r) => IDENTITY[table].slice(1).map((c) => r[c]).join(' | ') || '(unique)';
const content = (table, r) => (table === 'user_settings' ? r.value : table === 'tank_links' ? r.tank_id : r.data);
/** changed by a person in the cloud: never overwritten by the import */
const editedThere = (table, r) => (table === 'spaces' ? Object.keys(r.data ?? {}).length > 0 : table === 'user_settings' ? true : !!r.updated_by);

export async function plan(source, backend, removals = { reports: [], photo_projects: [], maxImages: 0 }) {
  const problems = [];
  const workspaces = await backend.select('workspaces', {});
  if (workspaces.length !== 1) throw new Error(`Un seul espace de travail attendu, ${workspaces.length} trouvé(s).`);
  const ws = workspaces[0].id;
  const members = await backend.select('memberships', { eq: { workspace_id: ws } });
  const admins = members.filter((m) => m.role === 'admin' && m.active);
  if (!admins.length) throw new Error('Aucun administrateur dans le cloud.');
  const adminId = admins[0].user_id;
  const { rows, files } = wanted(source, ws, adminId, problems);

  const tables = {};
  const unexpected = [];
  const remove = { reports: [], photo_projects: [], files: [] };
  const testImages = new Set();
  const testPaths = new Set();
  for (const table of Object.keys(IDENTITY)) {
    const there = new Map((await backend.select(table, { eq: { workspace_id: ws } })).map((r) => [idOf(table, r), r]));
    const t = (tables[table] = { local: rows[table].length, create: [], update: [], identical: 0, conflict: [] });
    for (const r of rows[table]) {
      const id = idOf(table, r);
      const old = there.get(id);
      there.delete(id);
      if (!old) t.create.push(r);
      else if (same(content(table, old), content(table, r)) && (table !== 'spaces' || old.name === r.name)) t.identical++;
      // a "last opened project" that points to an approved test project belongs to that test: replaced
      else if (editedThere(table, old) && !(table === 'user_settings' && removals.photo_projects?.includes(old.value))) t.conflict.push(id);
      else t.update.push(r);
    }
    for (const [id, r] of there) {
      if (removals[table]?.includes(r.id)) {
        remove[table].push(r.id);
        for (const ph of r.data.photos ?? [])
          for (const k of table === 'reports' ? [`rp:${ph.id}`, `rp:${ph.id}:o`, `rp:${ph.id}:t`] : [`${ph.id}:orig`, `${ph.id}:prev`, `${ph.id}:thumb`]) testImages.add(k);
      } else unexpected.push(`${table}: ${id}`);
    }
  }

  const cloudFiles = new Map((await backend.select('files', { eq: { workspace_id: ws } })).map((r) => [r.key, r]));
  const present = new Set([...cloudFiles.values()].map((r) => r.storage_path));
  const f = { local: files.length, create: [], update: [], identical: 0, conflict: [], upload: new Map(), bytes: 0, distinctBytes: 0 };
  const distinct = new Map();
  for (const row of files) {
    distinct.set(row.storage_path, row.size);
    f.bytes += row.size;
    const old = cloudFiles.get(row.key);
    cloudFiles.delete(row.key);
    if (old && old.sha256 === row.sha256 && old.storage_path === row.storage_path) f.identical++;
    else if (old && old.created_by) f.conflict.push(row.key);
    else {
      (old ? f.update : f.create).push(row);
      if (!present.has(row.storage_path)) f.upload.set(row.storage_path, row);
    }
  }
  f.distinctBytes = [...distinct.values()].reduce((s, n) => s + n, 0);
  for (const [key, r] of cloudFiles) {
    if (testImages.has(key)) {
      remove.files.push(key);
      testPaths.add(r.storage_path);
    } else unexpected.push(`files: ${key}`);
  }
  if (remove.files.length > removals.maxImages) problems.push(`${remove.files.length} images à retirer, ${removals.maxImages} approuvées : rien ne sera retiré tant que la liste n’est pas revue.`);

  // history of the local changes: added once (recognised by item, time and author)
  const admin = new Set(source.accounts.filter((a) => a.role === 'admin').map((a) => a.id));
  const seen = new Set((await backend.select('audit_log', { eq: { workspace_id: ws } })).map((r) => `${r.key}|${Date.parse(r.at)}|${r.legacy_account_id ?? ''}`));
  const audit = source.audit
    .filter((a) => !seen.has(`${a.key}|${a.at}|${a.account_id ?? ''}`))
    .map((a) => ({
      workspace_id: ws,
      at: iso(a.at),
      last_at: iso(a.last_at),
      user_id: admin.has(a.account_id) ? adminId : null,
      user_name: a.account_name,
      legacy_account_id: a.account_id,
      kind: a.kind,
      key: a.key,
      action: a.action,
      before: parseBefore(a.before),
      summary: a.summary,
      saves: a.saves,
    }));
  const keptVersions = new Set((await backend.select('document_history', { eq: { workspace_id: ws } })).map((r) => `${r.key}|${Date.parse(r.replaced_at)}`));
  const history = source.history.filter((h) => !keptVersions.has(`${h.key}|${h.replaced}`)).map((h) => ({ workspace_id: ws, key: h.key, data: JSON.parse(h.value), replaced_at: iso(h.replaced) }));

  return { workspace: ws, members: members.length, accountsLocal: source.accounts.length, tables, files: f, audit, history, remove, testPaths: [...testPaths], unexpected, problems };
}

/** A short readable account of a plan (no content, no personal data). */
export function describePlan(p) {
  const mb = (n) => `${(n / 1e6).toFixed(1)} Mo`;
  const lines = ['élément              local   à créer  à mettre à jour  identiques  conflits'];
  for (const [name, t] of [...Object.entries(p.tables), ['files (images)', p.files]])
    lines.push(`${name.padEnd(18)}${String(t.local).padStart(8)}${String(t.create.length).padStart(10)}${String(t.update.length).padStart(17)}${String(t.identical).padStart(12)}${String(t.conflict.length).padStart(10)}`);
  lines.push(`history entries to add: ${p.audit.length}; previous versions to add: ${p.history.length}`);
  lines.push(`images: ${mb(p.files.bytes)} in ${p.files.local} keys, ${mb(p.files.distinctBytes)} once duplicates are stored once; to upload: ${p.files.upload.size} file(s), ${mb([...p.files.upload.values()].reduce((s, r) => s + r.size, 0))}`);
  lines.push(`to remove (approved test items): ${p.remove.reports.length} report(s), ${p.remove.photo_projects.length} photo project(s), ${p.remove.files.length} image(s)`);
  for (const id of [...p.remove.reports, ...p.remove.photo_projects]) lines.push(`  - ${id}`);
  lines.push(`accounts: ${p.accountsLocal} local (not imported), ${p.members} member(s) in the cloud`);
  const conflicts = Object.entries({ ...p.tables, files: p.files }).flatMap(([n, t]) => t.conflict.map((c) => `${n}: ${c}`));
  for (const [title, list] of [
    ['CONFLICTS (changed in the cloud, will NOT be overwritten)', conflicts],
    ['UNKNOWN IN THE LOCAL DATABASE (kept as they are)', p.unexpected],
    ['PROBLEMS', p.problems],
  ]) {
    lines.push(`${title}: ${list.length}`);
    for (const x of list.slice(0, 30)) lines.push(`  - ${x}`);
  }
  return lines.join('\n');
}

/** Runs `n` tasks at a time. */
async function pool(items, n, task) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await task(items[next++]);
    }),
  );
}

export async function apply(source, backend, p, log = () => {}) {
  if (p.problems.length) throw new Error('Des problèmes sont signalés : l’import est refusé.');
  const ws = { workspace_id: p.workspace };
  // 1. approved test items
  if (p.remove.reports.length) await backend.remove('reports', { eq: ws, in: ['id', p.remove.reports] });
  if (p.remove.photo_projects.length) await backend.remove('photo_projects', { eq: ws, in: ['id', p.remove.photo_projects] });
  if (p.remove.files.length) {
    await backend.remove('files', { eq: ws, in: ['key', p.remove.files] });
    const still = new Set((p.testPaths.length ? await backend.select('files', { eq: ws, in: ['storage_path', p.testPaths] }) : []).map((r) => r.storage_path));
    const unused = p.testPaths.filter((x) => !still.has(x));
    if (unused.length) await backend.removeFiles(unused);
  }
  log('test items removed');
  // 2. spaces first (everything else belongs to one), then the documents
  for (const table of Object.keys(IDENTITY)) {
    const list = [...p.tables[table].create, ...p.tables[table].update];
    await pool(list, table === 'spaces' ? 1 : 4, (row) => backend.upsert(table, row, IDENTITY[table]));
    if (list.length) log(`${table}: ${list.length}`);
  }
  // 3. images: file first, index second, so that an interrupted import never leaves a key without its file
  let done = 0;
  const uploads = [...p.files.upload.values()];
  const byKey = new Map(source.blobs.map((b) => [b.key, b]));
  await pool(uploads, 4, async (row) => {
    if (!byKey.has(row.key)) throw new Error(`image absente : ${row.key}`);
    await backend.upload(row.storage_path, new Blob([source.bytes(row.key)], { type: row.mime }), row.mime);
    if (++done % 100 === 0 || done === uploads.length) log(`images uploaded: ${done} / ${uploads.length}`);
  });
  const rows = [...p.files.create, ...p.files.update];
  done = 0;
  await pool(rows, 6, async (row) => {
    await backend.upsert('files', row, ['workspace_id', 'key']);
    if (++done % 250 === 0 || done === rows.length) log(`image index: ${done} / ${rows.length}`);
  });
  // 4. history, in order
  for (const row of p.history) await backend.insert('document_history', row);
  for (const row of p.audit) await backend.insert('audit_log', row);
  log(`history: ${p.audit.length} entries, ${p.history.length} versions`);
}

/** After the import: everything local is in the cloud, identical; every stored image has the right checksum. */
export async function verify(source, backend, removals, log = () => {}) {
  const p = await plan(source, backend, removals);
  const failures = [...p.problems];
  for (const [name, t] of Object.entries({ ...p.tables, files: p.files })) {
    for (const r of [...t.create, ...t.update]) failures.push(`${name}: missing or different: ${r.key ?? r.id}`);
    for (const id of t.conflict) failures.push(`${name}: different (changed in the cloud): ${id}`);
  }
  if (p.audit.length) failures.push(`history entries missing: ${p.audit.length}`);
  for (const id of [...p.remove.reports, ...p.remove.photo_projects, ...p.remove.files]) failures.push(`test item still there: ${id}`);

  const files = await backend.select('files', { eq: { workspace_id: p.workspace } });
  const paths = [...new Map(files.map((r) => [r.storage_path, r])).values()];
  let checked = 0;
  await pool(paths, 4, async (r) => {
    const data = await backend.download(r.storage_path);
    if (!data) failures.push(`file missing: ${r.key}`);
    else if (sha(Buffer.from(await data.arrayBuffer())) !== r.sha256) failures.push(`file content differs: ${r.key}`);
    if (++checked % 100 === 0 || checked === paths.length) log(`files checked: ${checked} / ${paths.length}`);
  });
  const counts = Object.fromEntries(Object.entries({ ...p.tables, files: p.files }).map(([n, t]) => [n, { local: t.local, identical: t.identical }]));
  return { failures, counts, storedFiles: paths.length, unexpected: p.unexpected };
}
