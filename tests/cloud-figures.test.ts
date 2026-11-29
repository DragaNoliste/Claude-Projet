/**
 * The cloud figures equal the local server's: the same data is entered in a real local server (temporary database)
 * and in the cloud store (in memory), then both answers are compared.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createCloudFigures } from '../src/cloud/figures.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';
import { startServer } from './server.ts';

const settings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['', ''], cumulStart: 0 }],
  metiers: ['Soudeur'],
  header: { affaire: '', projets: '', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};
const spaces = [
  { id: 'khalid', name: 'KHALID', projectFormat: '{groupe}-{tag}', designationFormat: '{nom}', niceCase: true, equipment: [{ group: 'PAP', items: [{ no: '5555-TB01', name: 'SUMP TANK', tag: 'M76AAR15' }] }] },
  { id: 'najib', name: 'NAJIB', projectFormat: '{groupe}-{no}', designationFormat: '{nom}', niceCase: true, equipment: [{ group: 'CHEMITECS', items: [{ no: '5553', name: 'ACID TOWER', tag: 'T1' }] }] },
];
const activity = { id: 'a1', projet: 'PAP', type: 'ACTIVITE', equipement: '5555-TB01 | SUMP TANK | M76AAR15', repere: '', activite: 'Soudage', nbr: '2', mo: 'Soudeur', moList: ['Soudeur', 'Soudeur'], unite: '', qte: '', avancement: 50, etat: 'auto', obs: '', depuis: '' };
const report = { id: 'khalid:2026-11-26', ownerId: 'khalid', date: '2026-11-26', header: settings.header, effectif: {}, autoEffectif: true, activities: [activity, { ...activity, id: 'a2', projet: 'ZZZ', equipement: 'inconnu' }], photos: [], next: {}, problems: {}, hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' }, createdAt: 1, updatedAt: 1 };
const docs: [string, unknown][] = [
  ['users', spaces],
  ['reportSettings:khalid', settings],
  ['report:khalid:2026-11-26', report],
  ['planning', { tanks: {}, projects: { PAP: { start: '2026-11-01', end: '2026-12-31' } } }],
  ['costSettings', { currency: 'MAD', rates: { Soudeur: 100 } }],
];

describe('cloud figures equal the local server', () => {
  let srv: Awaited<ReturnType<typeof startServer>>;
  const m = memory();
  const store = createCloudStore(m.backend, { workspace: 'w', user: 'u', canWrite: true, space: () => 'khalid' });
  const figures = createCloudFigures(store, m.backend, { workspace: 'w', role: 'admin', space: null });
  const plain = <T>(v: T) => JSON.parse(JSON.stringify(v)) as T;

  before(async () => {
    srv = await startServer();
    for (const [key, value] of docs) {
      assert.equal((await srv.admin.req('PUT', `/kv/${encodeURIComponent(key)}`, value)).status, 200);
      await store.kvSet(key, value);
    }
  });
  after(async () => srv.stop());

  test('tank list, tank page and performance', async () => {
    const list = (await srv.admin.req('GET', '/tanks')).data;
    assert.ok(list.tanks.length >= 2 && list.review.lines.length === 1, JSON.stringify({ tanks: list.tanks.map((t: { id: string }) => t.id), review: list.review }));
    assert.deepEqual(plain(await figures.tanks.list()), list);
    const id = list.tanks[0].id;
    assert.deepEqual(plain(await figures.tanks.get(id)), (await srv.admin.req('GET', `/tanks/${encodeURIComponent(id)}`)).data);
    const perf = (await srv.admin.req('GET', '/performance')).data;
    assert.equal(perf.seesCosts, true);
    assert.deepEqual(plain(await figures.performance()), perf);
  });

  test('a manual tank link changes both the same way, and "auto" removes it', async () => {
    const before = await figures.tanks.list();
    const key = before.review!.lines[0].key;
    const tankId = before.tanks[0].id;
    await figures.tanks.link('line', key, tankId);
    await srv.admin.req('PUT', '/tanks/links', { kind: 'line', key, tankId });
    assert.deepEqual(plain(await figures.tanks.list()), (await srv.admin.req('GET', '/tanks')).data);
    await figures.tanks.link('line', key, 'auto');
    assert.equal(m.t('tank_links').length, 0);
  });

  test('an account limited to a space gets no cost and cannot link tanks', async () => {
    const limited = createCloudFigures(store, m.backend, { workspace: 'w', role: 'user', space: 'najib' });
    const perf = await limited.performance();
    assert.equal(perf.seesCosts, false);
    await assert.rejects(limited.tanks.link('line', 'x', null));
  });
});
