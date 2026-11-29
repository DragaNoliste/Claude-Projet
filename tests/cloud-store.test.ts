/** The cloud storage engine against an in-memory Backend (no network). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createCloudStore, imageType, type CloudContext } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const context = (c: Partial<CloudContext> = {}): CloudContext => ({ workspace: 'w', user: 'u', canWrite: true, space: () => 'khalid', ...c });
const jpeg = (n: number) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, n])], { type: 'application/octet-stream' });
const report = (date: string, note = '') => ({ id: `khalid:${date}`, ownerId: 'khalid', date, note });

describe('cloud store: documents', () => {
  test('each key goes to its table and comes back unchanged (key order kept)', async () => {
    const m = memory();
    const s = createCloudStore(m.backend, context());
    const doc = { zeta: 1, alpha: [2, { b: 1, a: 2 }] };
    for (const key of ['report:khalid:2026-11-27', 'planning', 'reportSettings:najib', 'costSettings', 'defaultStyle']) await s.kvSet(key, doc);
    assert.equal(m.t('reports')[0].space_id, 'khalid');
    assert.equal(m.t('reports')[0].report_date, '2026-11-27');
    assert.deepEqual(m.t('documents').map((r) => [r.key, r.space_id]), [['planning', null], ['reportSettings:najib', 'najib']]);
    assert.equal(m.t('cost_settings').length, 1);
    assert.equal(m.t('user_settings')[0].user_id, 'u');
    assert.equal(JSON.stringify(await s.kvGet('planning')), JSON.stringify(doc));
    assert.equal(await s.kvGet('missing'), undefined);
  });
  test('prefix listing returns the same keys as the local database', async () => {
    const s = createCloudStore(memory().backend, context());
    await s.kvSet('report:khalid:2026-11-27', report('2026-11-27'));
    await s.kvSet('report:najib:2026-11-27', report('2026-11-27'));
    await s.kvSet('progress:5555:S47', { week: 47 });
    await s.kvSet('reportSettings:khalid', { a: 1 });
    assert.deepEqual((await s.kvPrefix('report:khalid:')).map(([k]) => k), ['report:khalid:2026-11-27']);
    assert.deepEqual((await s.kvPrefix('progress:')).map(([k]) => k), ['progress:5555:S47']);
    assert.deepEqual((await s.kvPrefix('reportSettings:')).map(([k]) => k), ['reportSettings:khalid']);
    assert.equal((await s.readAll('kv')).length, 4); // no "users" entry while there is no space
  });
  test('deleting removes the item', async () => {
    const m = memory();
    const s = createCloudStore(m.backend, context());
    await s.kvSet('planning', { a: 1 });
    await s.kvSet('planning', undefined);
    assert.equal(m.t('documents').length, 0);
  });
  test('personal settings belong to the person', async () => {
    const m = memory();
    await createCloudStore(m.backend, context({ user: 'one' })).kvSet('templates', [1]);
    assert.equal(await createCloudStore(m.backend, context({ user: 'two' })).kvGet('templates'), undefined);
  });
});

describe('cloud store: two people on the same report', () => {
  test('saving on an old version is reported as a conflict, nothing is lost', async () => {
    const m = memory();
    const a = createCloudStore(m.backend, context());
    const b = createCloudStore(m.backend, context({ user: 'v' }));
    const key = 'report:khalid:2026-11-27';
    const first = await a.saveVersioned(key, report('2026-11-27', 'a'), 'new');
    assert.ok(first.ok);
    const again = await b.saveVersioned(key, report('2026-11-27', 'b'), 'new');
    assert.equal(again.ok, false);
    const second = await b.saveVersioned(key, report('2026-11-27', 'b'), first.updated);
    assert.ok(second.ok && second.updated > first.updated);
    const late = await a.saveVersioned(key, report('2026-11-27', 'a2'), first.updated);
    assert.equal(late.ok, false);
    assert.equal(!late.ok && (late.conflict.value as unknown as { note: string }).note, 'b');
    assert.equal((await a.getVersioned<{ note: string }>(key)).value?.note, 'b');
  });
  test('saving the very same content again is not a conflict', async () => {
    const s = createCloudStore(memory().backend, context());
    const key = 'report:khalid:2026-11-27';
    await s.saveVersioned(key, report('2026-11-27', 'x'), 'new');
    assert.ok((await s.saveVersioned(key, report('2026-11-27', 'x'), 1)).ok);
  });
});

describe('cloud store: images', () => {
  test('the real type is detected; identical images are stored once and kept while one key uses them', async () => {
    const m = memory();
    const s = createCloudStore(m.backend, context());
    await s.putBlobs([['rp:1', jpeg(1)], ['rp:2', jpeg(1)]]);
    assert.equal(m.files.size, 1);
    assert.equal(m.t('files')[0].mime, 'image/jpeg');
    assert.match(String(m.t('files')[0].storage_path), /^w\/khalid\/[0-9a-f]{64}$/);
    await s.deleteBlobs(['rp:1']);
    assert.equal(m.files.size, 1);
    assert.equal((await s.getBlob('rp:2'))?.size, 4);
    await s.deleteBlobs(['rp:2']);
    assert.equal(m.files.size, 0);
    assert.equal(await s.getBlob('rp:2'), undefined);
  });
  test('a replaced image stays in its space and the old file is removed', async () => {
    const m = memory();
    let space = 'khalid';
    const s = createCloudStore(m.backend, context({ space: () => space }));
    await s.putBlobs([['p:prev', jpeg(1)]]);
    space = 'najib';
    await s.putBlobs([['p:prev', jpeg(2)]]);
    assert.equal(m.t('files')[0].space_id, 'khalid');
    assert.equal(m.files.size, 1);
  });
  test('a backup contains every key and downloads each stored image once', async () => {
    const m = memory();
    let downloads = 0;
    const s = createCloudStore({ ...m.backend, download: (p) => (downloads++, m.backend.download(p)) }, context());
    await s.putBlobs([['rp:1', jpeg(1)], ['rp:2', jpeg(1)], ['rp:3', jpeg(3)]]);
    assert.deepEqual((await s.readAll<Blob>('blobs')).map(([k, b]) => [k, b.size, b.type]), [['rp:1', 4, 'image/jpeg'], ['rp:2', 4, 'image/jpeg'], ['rp:3', 4, 'image/jpeg']]);
    assert.equal(downloads, 2);
  });
  test('something that is not an image is refused', () => {
    assert.throws(() => imageType(new Uint8Array([1, 2, 3, 4]), 'text/html'));
  });
});

describe('cloud store: spaces, projects and read-only accounts', () => {
  test('spaces without lists are still returned; only changed spaces are written', async () => {
    const m = memory();
    m.t('spaces').push({ workspace_id: 'w', id: 'khalid', name: 'KHALID', data: {} }, { workspace_id: 'w', id: 'najib', name: 'NAJIB', data: {} });
    const s = createCloudStore(m.backend, context());
    const list = (await s.kvGet<{ id: string; name: string; equipment: unknown[] }[]>('users'))!;
    assert.deepEqual(list.map((u) => [u.id, u.equipment.length]), [['khalid', 0], ['najib', 0]]);
    await s.kvSet('users', list);
    assert.equal(m.t('spaces')[0].version, undefined, 'nothing rewritten');
    await s.kvSet('users', [list[0], { ...list[1], equipment: [{ group: 'PAP', items: [] }] }]);
    assert.equal(m.t('spaces')[0].version, undefined);
    assert.ok(m.t('spaces')[1].version);
  });
  test('a photo project without owner goes to KHALID, like in the local database', async () => {
    const m = memory();
    await createCloudStore(m.backend, context()).putProject({ id: 'p1', photos: [] } as never);
    assert.equal(m.t('photo_projects')[0].space_id, 'khalid');
  });
  test('a viewer writes nothing shared, only personal settings', async () => {
    const m = memory();
    const s = createCloudStore(m.backend, context({ canWrite: false }));
    await s.kvSet('planning', { a: 1 });
    await s.putBlobs([['rp:1', jpeg(1)]]);
    await s.putProject({ id: 'p1', photos: [] } as never);
    await s.saveVersioned('report:khalid:2026-11-27', report('2026-11-27'), 'new');
    await s.kvSet('templates', [1]);
    assert.equal(m.t('documents').length + m.t('files').length + m.t('photo_projects').length + m.t('reports').length + m.files.size, 0);
    assert.equal(m.t('user_settings').length, 1);
  });
});
