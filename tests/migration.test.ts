/** The import (scripts/migration-core.mjs) from a small SQLite database into the in-memory cloud. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
// @ts-ignore plain JavaScript module
import { apply, plan, readSource, verify } from '../scripts/migration-core.mjs';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'cp-mig-'));
const open: DatabaseSync[] = [];
after(() => {
  open.forEach((d) => d.close());
  rmSync(dir, { recursive: true, force: true });
});
const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, n]);
const at = Date.parse('2026-11-27T10:00:00Z');
const report = { id: 'khalid:2026-11-27', ownerId: 'khalid', date: '2026-11-27', z: 1, a: 2, photos: [{ id: 'r1' }], activities: [] };

function localDatabase() {
  const db = new DatabaseSync(path.join(dir, `${Math.random().toString(36).slice(2)}.db`));
  open.push(db);
  db.exec(`CREATE TABLE projects (id TEXT, data TEXT, updated INTEGER); CREATE TABLE kv (key TEXT, value TEXT, updated INTEGER);
    CREATE TABLE blobs (key TEXT, type TEXT, size INTEGER, data BLOB); CREATE TABLE accounts (id TEXT, name TEXT, role TEXT);
    CREATE TABLE tank_links (kind TEXT, key TEXT, tank_id TEXT); CREATE TABLE kv_history (id INTEGER, key TEXT, value TEXT, replaced INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, at INTEGER, last_at INTEGER, account_id TEXT, account_name TEXT, kind TEXT, key TEXT, action TEXT, before TEXT, summary TEXT, saves INTEGER)`);
  const kv = db.prepare('insert into kv values (?, ?, ?)');
  kv.run('users', JSON.stringify([{ id: 'khalid', name: 'KHALID' }, { id: 'najib', name: 'NAJIB' }]), at);
  kv.run('report:khalid:2026-11-27', JSON.stringify(report), at);
  kv.run('reportSettings:najib', JSON.stringify({ x: 1 }), at);
  kv.run('progress:5555:S47', JSON.stringify({ week: 47 }), at);
  kv.run('costSettings', JSON.stringify({ rates: {} }), at);
  kv.run('lastProjectId:khalid', JSON.stringify('p1'), at);
  db.prepare('insert into projects values (?, ?, ?)').run('p1', JSON.stringify({ id: 'p1', photos: [{ id: 'ph' }] }), at);
  const blob = db.prepare('insert into blobs values (?, ?, ?, ?)');
  // the same picture under two keys of one space, one picture used by nothing
  for (const [key, n] of [['rp:r1', 1], ['rp:r1:o', 1], ['ph:orig', 2], ['lost', 3]] as const) blob.run(key, 'application/octet-stream', 4, jpeg(n));
  db.prepare('insert into accounts values (?, ?, ?)').run('old-admin', 'Khalid', 'admin');
  db.prepare('insert into tank_links values (?, ?, ?)').run('line', 'k', null);
  const audit = db.prepare('insert into audit_log values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)');
  audit.run(1, at, at, 'old-admin', 'Khalid', 'kv', 'planning', 'update', '{"a":1}', 'modifié');
  audit.run(2, at + 1000, at + 1000, 'someone', 'Autre', 'link', 'link:line:k', 'create', null, 'créé');
  return db;
}

function cloud() {
  const m = memory();
  m.t('workspaces').push({ id: 'w' });
  m.t('memberships').push({ workspace_id: 'w', user_id: 'boss', role: 'admin', active: true });
  m.t('spaces').push({ workspace_id: 'w', id: 'khalid', name: 'KHALID', data: {} }, { workspace_id: 'w', id: 'najib', name: 'NAJIB', data: {} });
  // the test items made while building the cloud version
  m.t('reports').push({ workspace_id: 'w', id: 'khalid:2026-11-29', space_id: 'khalid', data: { photos: [{ id: 'test' }] }, updated_by: 'boss' });
  m.t('files').push({ workspace_id: 'w', key: 'rp:test', storage_path: 'w/khalid/test', sha256: 'x', created_by: 'boss' });
  m.files.set('w/khalid/test', new Blob([jpeg(9)]));
  return m;
}
const removals = { reports: ['khalid:2026-11-29'], photo_projects: [], maxImages: 3 };

describe('import of the local database', () => {
  test('the dry run writes nothing and lists what will happen', async () => {
    const m = cloud();
    // (the in-memory backend creates an empty list when a table is first read: only rows count)
    const rows = () => JSON.stringify(Object.entries(m.tables).filter(([, v]) => v.length));
    const before = rows();
    const p = await plan(readSource(localDatabase()), m.backend, removals);
    assert.equal(rows(), before);
    assert.equal(m.files.size, 1);
    assert.deepEqual([p.tables.reports.create.length, p.tables.spaces.update.length, p.files.create.length, p.files.upload.size], [1, 2, 4, 3]);
    assert.deepEqual([p.remove.reports, p.remove.files, p.unexpected, p.problems], [['khalid:2026-11-29'], ['rp:test'], [], []]);
  });

  test('import: everything arrives unchanged, test items removed, validation passes, a second run does nothing', async () => {
    const m = cloud();
    const source = readSource(localDatabase());
    await apply(source, m.backend, await plan(source, m.backend, removals));
    assert.equal(JSON.stringify(m.t('reports')[0].data), JSON.stringify(report), 'same content, same key order');
    assert.deepEqual([m.t('reports').length, m.t('reports')[0].id, m.files.has('w/khalid/test'), m.files.size], [1, 'khalid:2026-11-27', false, 3]);
    assert.deepEqual(
      m.t('files').map((f) => [f.key, f.space_id, f.mime]).sort(),
      [['lost', null, 'image/jpeg'], ['ph:orig', 'khalid', 'image/jpeg'], ['rp:r1', 'khalid', 'image/jpeg'], ['rp:r1:o', 'khalid', 'image/jpeg']],
    );
    assert.deepEqual([m.t('audit_log').length - 1, m.t('audit_log')[0].user_id, m.t('user_settings')[0].user_id, m.t('documents').length], [1, 'boss', 'boss', 2]);
    // the cloud application reads it like the local one
    const app = createCloudStore(m.backend, { workspace: 'w', user: 'boss', canWrite: true, space: () => 'khalid' });
    assert.equal((await app.getBlob('rp:r1'))?.size, 4);
    assert.deepEqual(await app.kvGet('report:khalid:2026-11-27'), report);

    const check = await verify(source, m.backend, removals);
    assert.deepEqual(check.failures, []);
    const again = await plan(source, m.backend, removals);
    assert.deepEqual([Object.values(again.tables).flatMap((t: any) => [...t.create, ...t.update, ...t.conflict]), again.files.create.length, again.audit.length], [[], 0, 0]);
  });

  test('work done in the cloud is never overwritten or removed', async () => {
    const m = cloud();
    const source = readSource(localDatabase());
    m.t('reports').push({ workspace_id: 'w', id: 'khalid:2026-11-27', space_id: 'khalid', data: { edited: true }, updated_by: 'boss' });
    m.t('photo_projects').push({ workspace_id: 'w', id: 'new-there', data: { photos: [] }, updated_by: 'boss' });
    const p = await plan(source, m.backend, removals);
    assert.deepEqual([p.tables.reports.conflict, p.unexpected], [['khalid:2026-11-27'], ['photo_projects: new-there']]);
    await apply(source, m.backend, p);
    assert.deepEqual(m.t('reports').find((r) => r.id === 'khalid:2026-11-27')!.data, { edited: true });
    assert.equal(m.t('photo_projects').some((r) => r.id === 'new-there'), true);
  });

  test('a "last opened" pointer to a removed test project is replaced, any other personal setting is kept', async () => {
    const source = readSource(localDatabase());
    const list = { ...removals, photo_projects: ['blank'] };
    for (const [value, conflicts, updates] of [['blank', 0, 1], ['chosen-by-me', 1, 0]] as const) {
      const m = cloud();
      m.t('user_settings').push({ workspace_id: 'w', user_id: 'boss', key: 'lastProjectId:khalid', value });
      const p = await plan(source, m.backend, list);
      assert.deepEqual([p.tables.user_settings.conflict.length, p.tables.user_settings.update.length], [conflicts, updates]);
    }
  });

  test('a damaged or missing file is caught by the validation, and problems block the import', async () => {
    const m = cloud();
    const source = readSource(localDatabase());
    await apply(source, m.backend, await plan(source, m.backend, removals));
    const path0 = String(m.t('files')[0].storage_path);
    m.files.set(path0, new Blob([jpeg(7)]));
    assert.match((await verify(source, m.backend, removals)).failures.join(), /content differs/);
    const blocked = cloud();
    const p = await plan(source, blocked.backend, { ...removals, maxImages: 0 });
    await assert.rejects(apply(source, blocked.backend, p), /refusé/);
    assert.equal(blocked.t('files').length, 1, 'nothing removed');
  });
});
