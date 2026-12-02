/** Backup, check and restore (scripts/backup-core.mjs) with the in-memory cloud. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
// @ts-ignore plain JavaScript module
import { backup, check, listSnapshots, restore } from '../scripts/backup-core.mjs';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const folders: string[] = [];
const folder = () => (folders.push(mkdtempSync(path.join(tmpdir(), 'cp-bak-'))), folders.at(-1)!);
after(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));
const jpeg = (n: number) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, n])], { type: 'image/jpeg' });
const report = (date: string) => ({ id: `khalid:${date}`, ownerId: 'khalid', date, z: 1, a: 2 });

async function cloud() {
  const m = memory();
  m.t('workspaces').push({ id: 'w' });
  m.t('profiles').push({ id: 'u' });
  const app = createCloudStore(m.backend, { workspace: 'w', user: 'u', canWrite: true, space: () => 'khalid' });
  for (const d of ['2026-11-26', '2026-11-27']) await app.kvSet(`report:khalid:${d}`, report(d));
  await app.kvSet('planning', { p: 1 });
  await app.putBlobs([['rp:1', jpeg(1)], ['rp:2', jpeg(1)], ['rp:3', jpeg(3)]]);
  let downloads = 0;
  const backend = { ...m.backend, download: (p: string) => (downloads++, m.backend.download(p)) };
  return { m, app, backend, downloads: () => downloads };
}
const at = (day: string) => new Date(`${day}T12:00:00`);

describe('cloud backup', () => {
  test('complete, checked, images stored once and downloaded only the first time', async () => {
    const c = await cloud();
    const dir = folder();
    const first = await backup(c.backend, dir, { now: at('2026-12-01') });
    assert.deepEqual([first.counts.reports, first.counts.files, first.images, first.downloaded], [2, 3, 2, 2]);
    const second = await backup(c.backend, dir, { now: at('2026-12-02') });
    assert.equal(second.downloaded, 0);
    assert.equal(c.downloads(), 2);
    assert.deepEqual(check(dir).failures, []);
  });

  test('a damaged image is detected; a failed download leaves no snapshot', async () => {
    const c = await cloud();
    const dir = folder();
    await backup(c.backend, dir, { now: at('2026-12-01') });
    const sub = readdirSync(path.join(dir, 'objects'))[0];
    writeFileSync(path.join(dir, 'objects', sub, readdirSync(path.join(dir, 'objects', sub))[0]), 'oops');
    assert.match(check(dir).failures.join(), /damaged/);
    const other = folder();
    await assert.rejects(backup({ ...c.backend, download: async () => undefined }, other, { retry: { wait: async () => {} } }), /introuvable/);
    assert.deepEqual(listSnapshots(other), []);
  });

  test('a request refused by a busy server is tried again', async () => {
    const c = await cloud();
    let refusals = 3;
    const busy = { ...c.backend, download: async (p: string) => (refusals-- > 0 ? Promise.reject(new Error('Too many connections')) : c.backend.download(p)) };
    const waits: number[] = [];
    const r = await backup(busy, folder(), { retry: { wait: async (ms: number) => void waits.push(ms) } });
    assert.equal(r.downloaded, 2);
    assert.equal(waits.length, 3);
  });

  test('restore puts back only what is missing and never changes what exists', async () => {
    const c = await cloud();
    const dir = folder();
    await backup(c.backend, dir);
    await c.app.kvSet('report:khalid:2026-11-26', undefined);
    await c.app.deleteBlobs(['rp:3']);
    await c.app.kvSet('report:khalid:2026-11-27', { ...report('2026-11-27'), z: 99 });
    const dry = await restore(c.backend, dir);
    assert.deepEqual([dry.missing.reports, dry.missing.files], [1, 1]);
    assert.equal(c.m.t('reports').length, 1, 'a dry run writes nothing');
    await restore(c.backend, dir, { apply: true });
    assert.equal(JSON.stringify(await c.app.kvGet('report:khalid:2026-11-26')), JSON.stringify(report('2026-11-26')));
    assert.equal((await c.app.getBlob('rp:3'))?.size, 4);
    assert.equal((await c.app.kvGet<{ z: number }>('report:khalid:2026-11-27'))!.z, 99);
    c.m.t('workspaces')[0].id = 'other';
    await assert.rejects(restore(c.backend, dir), /autre espace/);
  });

  test('old snapshots are removed, one per month kept; nothing is removed when the content suddenly shrinks', async () => {
    const c = await cloud();
    const dir = folder();
    await backup(c.backend, dir, { now: at('2026-10-15') });
    for (let d = 1; d <= 20; d++) await backup(c.backend, dir, { now: at(`2026-12-${String(d).padStart(2, '0')}`) });
    const kept = listSnapshots(dir);
    assert.equal(kept.length, 15);
    assert.ok(kept[0].startsWith('2026-10-15'));
    await c.app.kvSet('report:khalid:2026-11-26', undefined);
    const r = await backup(c.backend, dir, { now: at('2026-12-21') });
    assert.deepEqual([r.shrunk, r.removed], [['reports'], []]);
    assert.equal(listSnapshots(dir).length, 16);
    assert.deepEqual(check(dir, kept[0]).failures, [], 'images of old snapshots are still there');
    assert.equal(createHash('sha256').update('x').digest('hex').length, 64);
  });
});
