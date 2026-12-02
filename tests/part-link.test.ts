/**
 * Link between the daily reports and the part progress (src/core/partlink.ts). Rules agreed with the workshop:
 * only raises, only reports since the start date, unambiguous matches only, applied / ignored never come back.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { PartLine, ReportLine, TankPartsDoc } from '../src/core/index.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const part = (id: string, rep: string, section: string, kg = 100, stages: Partial<PartLine['stages']> = {}, des = ''): PartLine => ({ id, rep, des, section, qty: 1, kg, stages: { ...core.emptyStages(), ...stages }, delivered: 0 });
const tank = (code: string, clientTag: string, parts: PartLine[]): TankPartsDoc => ({ v: 1, project: 'PAP', code, clientTag, name: code, group: 'G', drawing: '', parts });
const T1 = () => tank('FSA Seal Tank A1', 'V-55TM01', [part('a', '1A', 'Shell'), part('b', '1B', 'Shell'), part('n', 'N1', 'Nozzles')]);
const T2 = () => tank('FSA Seal Tank B2', 'V-55TM02', [part('a', '1A', 'Shell')]);
const line = (over: Partial<ReportLine> = {}): ReportLine => ({
  reportId: 'khalid:2026-12-02',
  date: '2026-12-02',
  id: 'l1',
  projet: 'PAP',
  equipement: '5555-TM01 | V-55TM01 | SEAL TANK',
  phase: 'Phase Assemblage',
  activite: 'Assemblage virole',
  avancement: 100,
  pieces: [{ rep: '1A' }, { rep: '1B' }],
  ...over,
});
const link = (over: Partial<core.LinkDoc> = {}) => ({ project: 'PAP', since: '2026-12-01', done: [] as string[], ...over });
const store = () => createCloudStore(memory().backend, { workspace: 'w', user: 'u', canWrite: true, space: () => null });
const sug = (tanks: TankPartsDoc[], lines: ReportLine[], l = link()) => core.suggestFromReports(tanks, lines, l);

describe('what a report line proposes', () => {
  test('a finished assembly line raises the assembly of its parts to 100 %', () => {
    const r = sug([T1(), T2()], [line()]);
    assert.deepEqual(r.suggestions.map((s) => [s.tankCode, s.rep, s.stage, s.from, s.to]), [
      ['FSA Seal Tank A1', '1A', 'assembly', 0, 1],
      ['FSA Seal Tank A1', '1B', 'assembly', 0, 1],
    ]);
    assert.deepEqual(r.notRecognised, []);
  });
  test('every stage is a check box: it needs 100 %, welding included', () => {
    assert.deepEqual(sug([T1()], [line({ avancement: 60 })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ phase: 'Phase Soudage', activite: 'Soudure virole', avancement: 60 })]).suggestions, []);
    const w = sug([T1()], [line({ phase: 'Phase Soudage', activite: 'Soudure virole', avancement: 100 })]).suggestions;
    assert.deepEqual(w.map((s) => [s.stage, s.to]), [['welding', 1], ['welding', 1]]);
  });
  test('part of the quantity only: no done stage, welding included', () => {
    const half = [{ rep: '1A', qty: 1, qtyMax: 2 }];
    assert.deepEqual(sug([T1()], [line({ pieces: half })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ phase: 'Phase Soudage', activite: 'Soudure', avancement: 100, pieces: half })]).suggestions, []);
  });
  test('only raises: a value already there, or higher, is left alone', () => {
    const t = T1();
    t.parts[0].stages.assembly = 1;
    t.parts[1].stages.welding = 0.8;
    assert.deepEqual(sug([t], [line()]).suggestions.map((s) => s.rep), ['1B']);
    assert.deepEqual(sug([t], [line({ phase: 'Phase Soudage', activite: 'Soudure', avancement: 50, pieces: [{ rep: '1B' }] })]).suggestions, []);
  });
  test('delivery, other work, free parts and lines without progress are never used', () => {
    assert.deepEqual(sug([T1()], [line({ phase: '', activite: 'Livraison virole' })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ phase: '', activite: 'Meulage et nettoyage' })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ pieces: [{ rep: 'ZZ', free: true }] })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ avancement: null })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ pieces: [] })]).suggestions, []);
  });
  test('reports before the start date and other projects are ignored', () => {
    assert.deepEqual(sug([T1()], [line({ date: '2026-11-30' })]).suggestions, []);
    assert.deepEqual(sug([T1()], [line({ projet: 'SMP' })]).suggestions, []);
    assert.equal(sug([T1()], [line({ projet: 'pap' })]).suggestions.length, 2);
  });
  test('one suggestion only when two lines name the same part and stage (an unfinished line adds nothing)', () => {
    const r = sug([T1()], [line({ id: 'x', date: '2026-12-02', phase: 'Phase Soudage', activite: 'Soudure', avancement: 100, pieces: [{ rep: '1A' }] }), line({ id: 'y', date: '2026-12-03', reportId: 'khalid:2026-12-03', phase: 'Phase Soudage', activite: 'Soudure', avancement: 70, pieces: [{ rep: '1A' }] })]);
    assert.deepEqual(r.suggestions.map((s) => s.to), [1]);
  });
  test('suggestions already applied or ignored do not come back', () => {
    const first = sug([T1()], [line()]).suggestions;
    const again = sug([T1()], [line()], link({ done: [first[0].id] }));
    assert.deepEqual(again.suggestions.map((s) => s.rep), ['1B']);
  });
});

describe('recognising the tank and the parts', () => {
  test('by the tag in the equipment text, or the tank chosen by hand', () => {
    assert.equal(sug([T1(), T2()], [line({ equipement: 'v-55 tm02 / seal', pieces: [{ rep: '1A' }] })]).suggestions[0].tankCode, 'FSA Seal Tank B2');
    assert.equal(sug([T1(), T2()], [line({ equipement: '???', tank: 'FSA Seal Tank B2|x', pieces: [{ rep: '1A' }] })]).suggestions[0].tankCode, 'FSA Seal Tank B2');
  });
  test('never guessed: unknown tank, two tanks, unknown or duplicated repère are listed with the reason', () => {
    assert.match(sug([T1()], [line({ equipement: 'M-99' })]).notRecognised[0].reason, /réservoir non reconnu/);
    assert.match(sug([T1()], [line({ equipement: '' })]).notRecognised[0].reason, /aucun équipement/);
    assert.match(sug([T1(), tank('Autre', 'V-55TM01', [])], [line()]).notRecognised[0].reason, /plusieurs réservoirs/);
    assert.match(sug([T1()], [line({ pieces: [{ rep: 'QQ' }] })]).notRecognised[0].reason, /« QQ » introuvable/);
    const dup = tank('FSA Seal Tank A1', 'V-55TM01', [part('a', 'P1', 'Shell', 10, {}, 'Plate'), part('b', 'P1', 'Roof', 10, {}, 'Cone')]);
    assert.match(sug([dup], [line({ pieces: [{ rep: 'P1' }] })]).notRecognised[0].reason, /plusieurs parties/);
    assert.equal(sug([dup], [line({ pieces: [{ rep: 'P1', des: 'cone' }] })]).suggestions[0].section, 'Roof');
  });
  test('a short code is never searched inside the equipment text', () => {
    const short = tank('1A', '', [part('a', '1A', 'Shell')]);
    assert.match(sug([short], [line({ equipement: 'Tank 1A of the plant' })]).notRecognised[0].reason, /non reconnu/);
  });
});

describe('storage and application', () => {
  test('a project is manual until someone chooses; the choice and the start date persist', async () => {
    const kv = store();
    assert.equal((await core.loadLink(kv, 'PAP', '2026-12-02')).doc.mode, 'manual');
    await core.updateLink(kv, 'PAP', '2026-12-02', (d) => ({ ...d, mode: 'suggest', since: '2026-12-05' }));
    const d = (await core.loadLink(kv, 'PAP', '2026-12-09')).doc;
    assert.deepEqual([d.mode, d.since], ['suggest', '2026-12-05']);
    assert.equal(core.linkKey('PAP'), 'partlink:pap');
  });
  test('a damaged stored document falls back to manual', async () => {
    const kv = store();
    await kv.saveVersioned(core.linkKey('PAP'), { v: 1, mode: 'weird' }, 'new');
    assert.equal((await core.loadLink(kv, 'PAP', '2026-12-02')).doc.mode, 'manual');
  });
  test('applying raises the stage, remembers the suggestions, and never lowers a value entered meanwhile', async () => {
    const kv = store();
    await core.seedTanks(kv, [T1()]);
    const s = sug([T1()], [line()]).suggestions;
    // someone enters 100 % of assembly on 1B by hand before the confirmation
    await core.updateTank(kv, 'PAP', 'FSA Seal Tank A1', (p) => ({ ok: true, parts: core.setStage(p, ['b'], 'assembly', 1) }));
    const r = await core.applySuggestions(kv, 'PAP', '2026-12-02', s, 'Khalid', '2026-12-02T08:00:00Z');
    assert.deepEqual(r, { applied: 1, failed: [] });
    const t = (await core.loadTank(kv, 'PAP', 'FSA Seal Tank A1'))!.doc;
    assert.deepEqual(t.parts.map((p) => p.stages.assembly), [1, 1, 0]);
    const l = (await core.loadLink(kv, 'PAP', '2026-12-02')).doc;
    assert.deepEqual(l.done.sort(), s.map((x) => x.id).sort());
    assert.deepEqual(l.last, { at: '2026-12-02T08:00:00Z', by: 'Khalid', count: 1 });
  });
  test('a part lowered by hand after an automatic application is not raised again', async () => {
    const kv = store();
    await core.seedTanks(kv, [T1()]);
    const first = sug([T1()], [line()]).suggestions;
    await core.applySuggestions(kv, 'PAP', '2026-12-02', first, 'auto', 'x');
    await core.updateTank(kv, 'PAP', 'FSA Seal Tank A1', (p) => ({ ok: true, parts: core.setStage(p, ['a'], 'assembly', 0) }));
    const now = (await core.loadTank(kv, 'PAP', 'FSA Seal Tank A1'))!.doc;
    const done = (await core.loadLink(kv, 'PAP', '2026-12-02')).doc.done;
    assert.deepEqual(sug([now], [line()], link({ done })).suggestions, []);
  });
  test('ignoring remembers without touching the progress; an unknown tank is reported as failed', async () => {
    const kv = store();
    await core.seedTanks(kv, [T1()]);
    const s = sug([T1()], [line()]).suggestions;
    await core.ignoreSuggestions(kv, 'PAP', '2026-12-02', [s[0].id]);
    assert.equal((await core.loadTank(kv, 'PAP', 'FSA Seal Tank A1'))!.doc.parts[0].stages.assembly, 0);
    assert.deepEqual((await core.loadLink(kv, 'PAP', '2026-12-02')).doc.done, [s[0].id]);
    const ghost = await core.applySuggestions(kv, 'PAP', '2026-12-02', [{ ...s[1], tankCode: 'Nope' }], 'x', 'y');
    assert.equal(ghost.applied, 0);
    assert.match(ghost.failed[0], /Nope/);
  });
  test('the list of remembered suggestions is capped', async () => {
    const kv = store();
    const ids = Array.from({ length: core.DONE_CAP + 50 }, (_, i) => `id${i}`);
    await core.ignoreSuggestions(kv, 'PAP', '2026-12-02', ids);
    const d = (await core.loadLink(kv, 'PAP', '2026-12-02')).doc.done;
    assert.equal(d.length, core.DONE_CAP);
    assert.equal(d[d.length - 1], `id${core.DONE_CAP + 49}`);
  });
});
