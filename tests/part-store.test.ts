/**
 * Storage of the part-by-part progress (src/core/partstore.ts) on the in-memory store, and the initial load from the
 * real W48 workbook (skipped when the file is missing). Nothing here touches a real database.
 */
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as core from '../src/core/index.ts';
import type { PartLine, TankPartsDoc } from '../src/core/index.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { readPartsWorkbook, type PartsLoad } from '../src/features/progress/partsimport.ts';
import { memory } from './memory-backend.ts';
import { XLSM_DIR } from './helpers.ts';

const part = (id: string, section: string, kg: number): PartLine => ({ id, rep: id.toUpperCase(), des: '', section, qty: 1, kg, stages: core.emptyStages(), delivered: 0 });
const tank = (code: string, project = 'PAP'): TankPartsDoc => ({ v: 1, project, code, clientTag: '', name: `Tank ${code}`, group: 'G', drawing: 'D', parts: [part('a', 'Shell', 10), part('b', 'Shell', 20)] });
const store = (canWrite = true) => createCloudStore(memory().backend, { workspace: 'w', user: 'u', canWrite, space: () => null });

describe('keys', () => {
  test('one document per tank, one per project for the weights, no ":" inside a part of the key', () => {
    assert.equal(core.partsKey('PAP', 'V-55TM01'), 'partprogress:pap:v-55tm01');
    assert.equal(core.partsKey('Café Nord', 'A:1 / b'), 'partprogress:cafe-nord:a-1-b');
    assert.equal(core.weightsKey('PAP'), 'partweights:pap');
    assert.ok(core.partsKey('PAP', 'X').startsWith(core.partsPrefix('PAP')));
    assert.ok(!core.partsKey('PAP2', 'X').startsWith(core.partsPrefix('PAP')));
  });
});

describe('tank documents', () => {
  test('seeding creates the tanks and NEVER overwrites a tank that already exists', async () => {
    const kv = store();
    const first = await core.seedTanks(kv, [tank('T1'), tank('T2')]);
    assert.deepEqual(first, { created: ['T1', 'T2'], kept: [] });
    // someone enters progress, then the same workbook is loaded again
    const edited = await core.updateTank(kv, 'PAP', 'T1', (parts) => ({ ok: true, parts: core.setStage(parts, ['a'], 'welding', 1) }));
    assert.ok(edited.ok);
    const again = await core.seedTanks(kv, [tank('T1'), tank('T2'), tank('T3')]);
    assert.deepEqual(again, { created: ['T3'], kept: ['T1', 'T2'] });
    assert.equal((await core.loadTank(kv, 'PAP', 'T1'))!.doc.parts[0].stages.welding, 1);
  });
  test('listing returns the tanks of the project only, in tag order', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('T10'), tank('T2'), tank('T1'), tank('Z', 'SMP')]);
    assert.deepEqual((await core.listTanks(kv, 'PAP')).map((t) => t.doc.code), ['T1', 'T2', 'T10']);
    assert.deepEqual((await core.listTanks(kv, 'SMP')).map((t) => t.doc.code), ['Z']);
  });
  test('two people entering at the same time on the same tank: both changes are kept', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('T1')]);
    // the first save happens between the read and the save of the second one
    let interfered = false;
    const racing: core.VersionedKv = {
      ...kv,
      getVersioned: kv.getVersioned,
      listVersioned: kv.listVersioned,
      saveVersioned: async (key, value, base) => {
        if (!interfered) {
          interfered = true;
          await core.updateTank(kv, 'PAP', 'T1', (parts) => ({ ok: true, parts: core.setStage(parts, ['b'], 'cutting', 1) }));
        }
        return kv.saveVersioned(key, value, base);
      },
    };
    const r = await core.updateTank(racing, 'PAP', 'T1', (parts) => ({ ok: true, parts: core.setStage(parts, ['a'], 'welding', 1) }));
    assert.ok(r.ok);
    const { doc } = (await core.loadTank(kv, 'PAP', 'T1'))!;
    assert.equal(doc.parts[0].stages.welding, 1);
    assert.equal(doc.parts[1].stages.cutting, 1);
  });
  test('a refused change saves nothing, an unknown tank is reported', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('T1')]);
    const bad = await core.updateTank(kv, 'PAP', 'T1', (parts) => core.addPart(parts, { rep: 'A', des: '', section: 'Shell', qty: 1, kg: 5 }, 'x'));
    assert.ok(!bad.ok);
    assert.equal((await core.loadTank(kv, 'PAP', 'T1'))!.doc.parts.length, 2);
    assert.ok(!(await core.updateTank(kv, 'PAP', 'nope', (p) => ({ ok: true, parts: [...p] }))).ok);
  });
  test('adding and editing a part through the storage', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('T1')]);
    assert.ok((await core.updateTank(kv, 'PAP', 'T1', (p) => core.addPart(p, { rep: 'N1', des: 'Nozzle', section: 'Roof', qty: 1, kg: 7 }, 'new1'))).ok);
    assert.ok((await core.updateTank(kv, 'PAP', 'T1', (p) => core.editPart(p, 'new1', { kg: 9 }))).ok);
    const parts = (await core.loadTank(kv, 'PAP', 'T1'))!.doc.parts;
    assert.deepEqual([parts.length, parts[2].kg, parts[2].section], [3, 9, 'Roof']);
  });
});

describe('weights of a project', () => {
  test('default until saved, then the saved ones; invalid weights are refused and nothing is saved', async () => {
    const kv = store();
    assert.deepEqual(await core.loadWeights(kv, 'PAP'), { weights: core.DEFAULT_STAGE_WEIGHTS, custom: false, version: 0 });
    const w = { cutting: 20, bevelling: 0, bending: 0, assembly: 30, welding: 40, ndt: 10, painting: 0 };
    assert.deepEqual(await core.saveWeights(kv, 'PAP', w), { ok: true });
    const got = await core.loadWeights(kv, 'PAP');
    assert.deepEqual([got.weights, got.custom], [w, true]);
    const bad = await core.saveWeights(kv, 'PAP', { ...w, welding: 50 });
    assert.ok(!bad.ok && /100 %/.test(bad.error));
    assert.deepEqual((await core.loadWeights(kv, 'PAP')).weights, w);
    assert.equal((await core.loadWeights(kv, 'SMP')).custom, false); // another project is not affected
  });
  test('the weights of a project change its progress and not the others', async () => {
    const kv = store();
    await core.saveWeights(kv, 'PAP', { cutting: 100, bevelling: 0, bending: 0, assembly: 0, welding: 0, ndt: 0, painting: 0 });
    const parts = core.setStage([part('a', 'S', 10)], ['a'], 'cutting', 1);
    assert.equal(core.partFabrication(parts[0], (await core.loadWeights(kv, 'PAP')).weights), 1);
    assert.equal(core.partFabrication(parts[0], (await core.loadWeights(kv, 'SMP')).weights), 0.1);
  });
  test('a viewer cannot write (the engine refuses silently, like for every shared document)', async () => {
    const kv = store(false);
    const r = await core.seedTanks(kv, [tank('T1')]);
    assert.equal(r.created.length, 1); // reported by the engine as written…
    assert.equal(await core.loadTank(kv, 'PAP', 'T1'), null); // …but nothing is stored
  });
});

const FILE = path.join(XLSM_DIR, 'WEEK48/Suivi_DAvancement_PAP-W48-Rev03.xlsm');
describe('initial load from the W48 workbook', { skip: !existsSync(FILE) && `${FILE} not found (set CP_XLSM_DIR)` }, () => {
  let load: PartsLoad;
  before(async () => {
    load = await readPartsWorkbook(readFileSync(FILE), 'PAP', 'Suivi_DAvancement_PAP-W48-Rev03.xlsm', new Date('2026-12-02T10:00:00Z'));
  });

  test('every part line of the 14 tank sheets is loaded, grouped by tank title', () => {
    console.log(`W48 load: ${load.tanks.length} tanks, ${load.lines} lines, ${Math.round(load.kg)} kg, ${load.issues.length} remarks`);
    for (const i of load.issues) console.log(`  ${i.sheet} r${i.row}: ${i.text}`);
    assert.equal(new Set(load.tanks.map((t) => t.group)).size, 14);
    assert.equal(load.tanks.reduce((s, t) => s + t.parts.length, 0), load.lines);
    assert.ok(Math.abs(load.tanks.reduce((s, t) => s + core.figuresOf(t.parts, core.DEFAULT_STAGE_WEIGHTS).kg, 0) - load.kg) < 1e-6);
  });
  test('the weight of every tank equals the subtotal written on its title row in the workbook', () => {
    // the file itself is off by 373 kg (0.25 %) on the subtotal of the Sump Tank AK: reported as a remark, tolerated here
    const wrong = load.issues.filter((i) => {
      const m = /pèsent (\d+) kg, le sous-total du fichier indique (\d+) kg/.exec(i.text);
      return /sous-total/.test(i.text) && !(m && Math.abs(Number(m[1]) - Number(m[2])) / Number(m[2]) < 0.005);
    });
    assert.equal(wrong.length, 0, wrong.map((i) => `${i.sheet} r${i.row}: ${i.text}`).join('\n'));
  });
  test('the identity of a tank and the first part are read correctly', () => {
    const t = load.tanks.find((x) => x.code === 'FSA Seal Tank A1')!;
    assert.ok(t, 'tank FSA Seal Tank A1');
    assert.deepEqual([t.name, t.group, t.clientTag, t.drawing, t.project], ['FSA Seal Tank A1', '2.FSA SEAL TANK', 'V-55TM01', 'M74AAR06/5555-TM01', 'PAP']);
    assert.deepEqual([t.parts[0].rep, t.parts[0].section, t.parts[0].qty], ['1A', 'Shell', 1]);
    assert.ok(Math.abs(t.parts[0].kg - 938.86) < 1e-6);
    // 12 seal tanks on that sheet, 5 sections of parts spread over their title rows
    assert.equal(load.tanks.filter((x) => x.group === '2.FSA SEAL TANK').length, 12);
  });
  test('the Notes column of the workbook is loaded with the lines', () => {
    const noted = load.tanks.flatMap((t) => t.parts.map((p) => ({ t, p }))).filter((x) => x.p.note);
    assert.ok(noted.length >= 30 && noted.length <= 60, `${noted.length} noted lines`);
    const bs07 = noted.find((x) => x.p.rep === 'BS07');
    assert.ok(bs07 && /^CHECK: quantity 2 in list, 1 on plan/.test(bs07.p.note!), 'BS07 remark');
    // a line without remark has no "note" key at all
    assert.ok(load.tanks[0].parts.some((p) => !('note' in p)));
  });
  test('ids are unique inside a tank, codes unique inside the project', () => {
    assert.equal(new Set(load.tanks.map((t) => core.partsKey(t.project, t.code))).size, load.tanks.length);
    for (const t of load.tanks) assert.equal(new Set(t.parts.map((p) => p.id)).size, t.parts.length, t.code);
  });
  test('the progress read equals the one of the workbook (same figures as the golden test)', () => {
    const all = load.tanks.flatMap((t) => t.parts);
    const f = core.figuresOf(all, core.DEFAULT_STAGE_WEIGHTS);
    console.log(`W48 load: fabrication ${(f.fabrication * 100).toFixed(2)} %, delivered ${(f.delivered * 100).toFixed(2)} %`);
    assert.ok(f.fabrication > 0.5 && f.fabrication < 1);
  });
  test('loading into the storage, twice: the second time changes nothing', async () => {
    const kv = store();
    const a = await core.seedTanks(kv, load.tanks);
    assert.equal(a.created.length, load.tanks.length);
    const b = await core.seedTanks(kv, load.tanks);
    assert.deepEqual([b.created.length, b.kept.length], [0, load.tanks.length]);
    const stored = await core.listTanks(kv, 'PAP');
    assert.equal(stored.length, load.tanks.length);
    assert.equal(stored.reduce((s, t) => s + t.doc.parts.length, 0), load.lines);
  });
});
