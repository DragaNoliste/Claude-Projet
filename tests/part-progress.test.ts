/**
 * Progress entered part by part (src/core/partprogress.ts), on small hand-made cases.
 * Rules agreed with the workshop; a failure means a rule changed.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { PartLine } from '../src/core/index.ts';

const W = core.DEFAULT_STAGE_WEIGHTS;
const part = (id: string, section: string, kg: number, stages: Partial<PartLine['stages']> = {}, delivered = 0): PartLine => ({
  id,
  rep: id.toUpperCase(),
  des: `Part ${id}`,
  section,
  qty: 1,
  kg,
  stages: { ...core.emptyStages(), ...stages },
  delivered,
});
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

describe('stage weights', () => {
  test('default weights are the ones of the PAP follow-up file and total 100 %', () => {
    assert.deepEqual(W, { cutting: 10, bevelling: 5, bending: 5, assembly: 25, welding: 45, ndt: 5, painting: 5 });
    assert.equal(core.weightsError(W), null);
  });
  test('weights must total 100 %, be complete and stay between 0 and 100', () => {
    assert.match(core.weightsError({ ...W, welding: 50 })!, /100 %/);
    assert.match(core.weightsError({ ...W, welding: -5, cutting: 60 })!, /entre 0 et 100/);
    const { ndt: _ndt, ...missing } = W;
    assert.match(core.weightsError(missing)!, /CND/);
    assert.match(core.weightsError(null)!, /Aucune/);
  });
  test('a damaged stored value falls back to the default weights', () => {
    assert.deepEqual(core.usableWeights({ ...W, welding: 99 }), W);
    const custom = { cutting: 20, bevelling: 0, bending: 0, assembly: 30, welding: 40, ndt: 10, painting: 0 };
    assert.deepEqual(core.usableWeights(custom), custom);
  });
});

describe('progress of a part, a section and a tank', () => {
  test('a part fully welded and assembled is 70 % fabricated with the default weights', () => {
    near(core.partFabrication(part('a', 'Virole', 100, { assembly: 1, welding: 1 }), W), 0.7);
  });
  test('the same part follows the weights of another project', () => {
    const p = part('a', 'Virole', 100, { assembly: 1, welding: 1 });
    const other = { cutting: 10, bevelling: 0, bending: 0, assembly: 50, welding: 30, ndt: 10, painting: 0 };
    near(core.partFabrication(p, other), 0.8);
  });
  test('progress of a group is weighted by the weight in kg', () => {
    const parts = [part('a', 'Virole', 300, { cutting: 1 }), part('b', 'Virole', 100, { cutting: 0.5 })];
    const f = core.figuresOf(parts, W);
    assert.equal(f.kg, 400);
    near(f.stages.cutting, (300 + 50) / 400);
    near(f.fabrication, ((300 * 0.1 + 100 * 0.05) / 400));
    near(f.fabricatedKg, 300 * 0.1 + 100 * 0.05);
  });
  test('delivered share and kg', () => {
    const f = core.figuresOf([part('a', 'Fond', 200, {}, 1), part('b', 'Fond', 200, {}, 0.5)], W);
    near(f.delivered, 0.75);
    near(f.deliveredKg, 300);
  });
  test('a group without weight has no stage share and 0 progress', () => {
    const f = core.figuresOf([], W);
    assert.equal(f.stages.welding, null);
    assert.equal(f.fabrication, 0);
  });
  test('sections come in order of first appearance', () => {
    const parts = [part('a', 'Fond', 10), part('b', 'Virole', 10), part('c', 'Fond', 10)];
    const s = core.sectionsOf(parts, W);
    assert.deepEqual(s.map((x) => x.section), ['Fond', 'Virole']);
    assert.equal(s[0].figures.parts, 2);
  });
  test('the figures feed the existing tank status and weighted stage', () => {
    const none = core.toTankProgress(core.figuresOf([part('a', 'Fond', 1000)], W));
    assert.equal(core.computeStatus(none), 'NON DÉMARRÉ');
    const started = core.toTankProgress(core.figuresOf([part('a', 'Fond', 1000, { cutting: 1 })], W));
    assert.equal(core.computeStatus(started), 'EN FABRICATION');
    assert.equal(started.weight, 1); // tonnes
    near(core.weightedStage([started, none], 'cutting'), 0.5);
    const done = core.toTankProgress(core.figuresOf([part('a', 'Fond', 1000, {}, 1)], W));
    assert.equal(core.computeStatus(done), 'TERMINÉ');
  });
});

describe('entry operations', () => {
  const base = [part('a', 'Virole', 10), part('b', 'Virole', 10), part('c', 'Fond', 10)];
  test('set one stage of some parts; other parts and the input are left untouched', () => {
    const out = core.setStage(base, ['a', 'c'], 'welding', 1);
    assert.equal(out[0].stages.welding, 1);
    assert.equal(out[1].stages.welding, 0);
    assert.equal(out[2].stages.welding, 1);
    assert.equal(base[0].stages.welding, 0);
  });
  test('set a stage of a whole section (the shortcut)', () => {
    const out = core.setSectionStage(base, 'Virole', 'assembly', 0.6);
    assert.deepEqual(out.map((p) => p.stages.assembly), [0.6, 0.6, 0]);
  });
  test('values are kept between 0 and 100 %', () => {
    assert.equal(core.setStage(base, ['a'], 'cutting', 1.7)[0].stages.cutting, 1);
    assert.equal(core.setStage(base, ['a'], 'cutting', -2)[0].stages.cutting, 0);
    assert.equal(core.setStage(base, ['a'], 'cutting', Number.NaN)[0].stages.cutting, 0);
  });
  test('delivered is set like a stage', () => {
    assert.equal(core.setSectionStage(base, 'Fond', 'delivered', 1)[2].delivered, 1);
  });
  test('adding a part: starts at 0 %, trimmed, checked', () => {
    const r = core.addPart(base, { rep: ' N20 ', des: ' Nozzle ', section: 'Toit', qty: 2, kg: 55 }, 'new1');
    assert.ok(r.ok);
    if (!r.ok) return;
    const added = r.parts[r.parts.length - 1];
    assert.deepEqual([added.id, added.rep, added.des, added.section, added.qty, added.kg, added.delivered], ['new1', 'N20', 'Nozzle', 'Toit', 2, 55, 0]);
    assert.equal(core.partFabrication(added, W), 0);
    assert.equal(base.length, 3);
  });
  test('adding refuses missing or wrong fields and a repère already in the section', () => {
    const bad = (input: Partial<core.PartInput>, re: RegExp) => {
      const r = core.addPart(base, { rep: 'X', des: '', section: 'Toit', qty: 1, kg: 5, ...input }, 'n');
      assert.ok(!r.ok);
      if (!r.ok) assert.match(r.error, re);
    };
    bad({ rep: ' ' }, /repère est obligatoire/);
    bad({ section: '' }, /partie/);
    bad({ qty: 0 }, /quantité/);
    bad({ qty: 1.5 }, /quantité/);
    bad({ kg: 0 }, /poids/);
    bad({ kg: Number.NaN }, /poids/);
    bad({ rep: 'a', section: 'virole' }, /existe déjà/);
    // same repère in another section is allowed (Excel files repeat marks across sections)
    assert.ok(core.addPart(base, { rep: 'A', des: '', section: 'Toit', qty: 1, kg: 5 }, 'n2').ok);
    assert.ok(!core.addPart(base, { rep: 'Z', des: '', section: 'Toit', qty: 1, kg: 5 }, 'a').ok); // id already used
  });
  test('editing keeps the progress and refuses a repère used by another part of the same section', () => {
    const progressed = core.setStage(base, ['a'], 'welding', 1);
    const r = core.editPart(progressed, 'a', { kg: 25, des: 'Plate' });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.parts[0].kg, 25);
    assert.equal(r.parts[0].stages.welding, 1);
    const clash = core.editPart(progressed, 'a', { rep: 'B' });
    assert.ok(!clash.ok);
    assert.ok(core.editPart(progressed, 'a', { section: 'Fond' }).ok);
    assert.ok(!core.editPart(progressed, 'missing', { kg: 1 }).ok);
    assert.ok(!core.editPart(progressed, 'a', { kg: -1 }).ok);
  });
  test('every stage is done / not done, welding included; delivered is not a stage', () => {
    assert.deepEqual([...core.BINARY_STAGES].sort(), ['assembly', 'bending', 'bevelling', 'cutting', 'ndt', 'painting', 'welding']);
    assert.ok(core.isBinaryStage('cutting') && core.isBinaryStage('welding') && !core.isBinaryStage('delivered'));
    // a value in between kept from an old file is still counted
    near(core.partFabrication(part('a', 'S', 10, { cutting: 0.5 }), W), 0.05);
  });
  test('delivered weight in kg: share = kg / weight, kept between 0 and the weight of the line', () => {
    const p = [part('a', 'S', 200), part('b', 'S', 50)];
    near(core.setDeliveredKg(p, 'a', 50)[0].delivered, 0.25);
    assert.equal(core.setDeliveredKg(p, 'a', 999)[0].delivered, 1);
    assert.equal(core.setDeliveredKg(p, 'a', -5)[0].delivered, 0);
    assert.equal(core.setDeliveredKg(p, 'a', Number.NaN)[0].delivered, 0);
    assert.equal(core.setDeliveredKg(p, 'a', 100)[1].delivered, 0); // other lines untouched
  });
  test('remark of a line: kept trimmed, removed when emptied, other lines untouched', () => {
    const p = [part('a', 'S', 1), part('b', 'S', 1)];
    const one = core.setNote(p, 'a', '  CHECK: quantity  ');
    assert.equal(one[0].note, 'CHECK: quantity');
    assert.equal(one[1].note, undefined);
    assert.ok(!('note' in core.setNote(one, 'a', '   ')[0]));
    assert.equal(p[0].note, undefined);
  });
  test('editing an existing line whose repère already repeats in the file is still possible', () => {
    const dup = [part('a', 'Virole', 10), { ...part('b', 'Virole', 10), rep: 'A' }];
    assert.ok(core.editPart(dup, 'b', { kg: 12 }).ok);
  });
});

describe('identity fields (tag, shop drawing, type, material)', () => {
  const base = [part('a', 'Shell', 100), part('b', 'Shell', 50), part('c', 'Bottom', 80)];
  test('a new part keeps them, trimmed; empty ones are not stored', () => {
    const r = core.addPart(base, { rep: 'X1', des: 'd', section: 'Shell', qty: 1, kg: 10, tag: ' V-55 ', drawing: 'M73-01', type: 'Sheet', material: '' }, 'x');
    assert.ok(r.ok);
    const p = r.ok ? r.parts[3] : null;
    assert.deepEqual([p?.tag, p?.drawing, p?.type, 'material' in (p ?? {})], ['V-55', 'M73-01', 'Sheet', false]);
  });
  test('editing a part changes them and keeps its progress', () => {
    const progressed = core.setStage(base, ['a'], 'cutting', 1);
    const r = core.editPart(progressed, 'a', { tag: 'V-1', material: 'SA283GR C' });
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual([r.parts[0].tag, r.parts[0].material, r.parts[0].stages.cutting], ['V-1', 'SA283GR C', 1]);
  });
  test('completeIdentity fills only empty fields of matching parts and never touches progress', () => {
    const mine = [{ ...part('a', 'Shell', 100, { welding: 1 }), tag: 'KEEP' }, part('b', 'Shell', 50), part('c', 'Bottom', 80)];
    const src = [
      { ...part('s1', 'shell', 1), rep: 'A', tag: 'OTHER', drawing: 'D1', type: 'Sheet', material: 'M1' },
      { ...part('s2', 'Shell', 1), rep: 'B', tag: 'T2', type: 'Plate' },
      { ...part('s3', 'Roof', 1), rep: 'C', tag: 'NO' },
    ];
    const r = core.completeIdentity(mine, src);
    assert.equal(r.filled, 2);
    assert.deepEqual([r.parts[0].tag, r.parts[0].drawing, r.parts[0].material, r.parts[0].stages.welding, r.parts[0].kg], ['KEEP', 'D1', 'M1', 1, 100]);
    assert.deepEqual([r.parts[1].tag, r.parts[1].type], ['T2', 'Plate']);
    assert.equal(r.parts[2].tag, undefined);
    assert.equal(mine[1].tag, undefined, 'the input is not mutated');
  });
});

describe('traceability stamps (ISO 9001 §8.5.2)', () => {
  const stamp = { by: 'Karim', at: '2026-12-02T08:00:00.000Z' };
  test('only the lines that really changed get the stamp', () => {
    const parts = [part('a', 'Shell', 100), part('b', 'Shell', 50, { cutting: 1 })];
    const out = core.setStage(parts, ['a', 'b'], 'cutting', 1, stamp);
    assert.deepEqual(out[0].upd, stamp);
    assert.equal(out[1], parts[1]); // already at 100 %: same line, no stamp, no noise
  });
  test('a stamped edit does not count as a structural change', () => {
    const before = { v: 1, project: 'P', code: 'T', clientTag: '', name: 'T', group: 'G', drawing: '', parts: [part('a', 'Shell', 100)] } as unknown as core.TankPartsDoc;
    const after = { ...before, parts: core.setStage(before.parts, ['a'], 'cutting', 1, stamp) } as core.TankPartsDoc;
    assert.equal(core.structureChange(before, after), null);
  });
  test('stamp on add, edit and note', () => {
    const added = core.addPart([], { rep: 'X1', des: 'Plate', section: 'Shell', qty: 1, kg: 10 }, 'x1', stamp);
    assert.ok(added.ok && added.parts[0].upd?.by === 'Karim');
    const noted = core.setNote(added.ok ? added.parts : [], 'x1', 'à vérifier', stamp);
    assert.equal(noted[0].note, 'à vérifier');
    assert.deepEqual(noted[0].upd, stamp);
  });
});
