/**
 * 3D tank core (src/core/tank3d.ts): linking of the parts to elements, delivery timeline, and the delivered share that
 * must be identical to partprogress.ts (the Avancement page).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { PartLine, WeekSnapshot } from '../src/core/index.ts';

const W = core.DEFAULT_STAGE_WEIGHTS;
const part = (id: string, section: string, des: string, kg: number, extra: Partial<PartLine> = {}): PartLine => ({ id, rep: id.toUpperCase(), des, section, qty: 1, kg, stages: core.emptyStages(), delivered: 0, ...extra });
const tank: PartLine[] = [
  part('f1', 'Bottom', 'Tôle de fond', 400),
  part('f2', 'Bottom', 'Tôle de fond', 400),
  part('s1', 'Shell', 'Virole 1 tôle 1', 600),
  part('s2', 'Shell', 'Virole 1 tôle 2', 600),
  part('s3', 'Shell', 'Virole 2 tôle 1', 600),
  part('s4', 'Shell', 'Virole 2 tôle 2', 600),
  part('r1', 'Roof', 'Tôle de toit', 300),
  part('c1', 'Accessories', 'Cornière de rive', 100),
  part('n1', 'Accessories', 'Piquage N1 DN 200', 80),
  part('m1', 'Accessories', 'Trou d’homme M1 DN 600', 120),
  part('l1', 'Accessories', 'Échelle à crinoline', 150),
  part('b1', 'Baffle', 'Chicane', 90),
];

describe('classification of the parts', () => {
  test('section and designation give the element kind', () => {
    const kinds = tank.map((p) => core.classifyPart(p));
    assert.deepEqual(kinds, ['bottom', 'bottom', 'shell', 'shell', 'shell', 'shell', 'roof', 'rim', 'nozzle', 'manway', 'ladder', 'baffle']);
  });
  test('accents and capitals do not matter; platform, nozzle by number', () => {
    assert.equal(core.classifyPart({ section: 'ACCESSOIRES', des: 'PLATEFORME', rep: 'P1' }), 'platform');
    assert.equal(core.classifyPart({ section: 'Accessories', des: 'Bride', rep: 'N5' }), 'nozzle');
    assert.equal(core.classifyPart({ section: 'Weird', des: 'x', rep: 'x' }), 'shell');
  });
  test('DN is read from the designation', () => {
    assert.equal(core.parseDn('Piquage DN150'), 150);
    assert.equal(core.parseDn('Ø 200'), 200);
    assert.equal(core.parseDn('plaque'), null);
  });
});

describe('model', () => {
  test('one element per part, none lost, deduced values marked estimated', () => {
    const m = core.buildModel(tank);
    assert.equal(m.elements.length, tank.length);
    assert.ok(new Set(m.elements.map((e) => e.partId)).size === tank.length);
    assert.ok(m.estimated.includes('diamètre') && m.estimated.includes('type de toit'));
    assert.equal(m.params.roof, 'cone');
    assert.equal(core.linkedShare(tank, m), 1);
  });
  test('assembly order: bottom, shell, rim, roof, accessories (when dates are equal)', () => {
    const kinds = core.buildModel(tank).elements.map((e) => e.kind);
    assert.deepEqual(kinds.slice(0, 6), ['bottom', 'bottom', 'shell', 'shell', 'shell', 'shell']);
    assert.ok(kinds.indexOf('rim') < kinds.indexOf('roof') && kinds.indexOf('roof') < kinds.indexOf('nozzle'));
  });
  test('shell plates spread on the courses with the joints staggered', () => {
    const m = core.buildModel(tank, { params: { diameter: 10, courses: [{ h: 2, t: 10 }, { h: 2, t: 10 }] } });
    const shells = m.elements.filter((e) => e.kind === 'shell').map((e) => e.place as Extract<core.Placement, { shape: 'wall' }>);
    assert.equal(shells[0].y0, 0);
    assert.equal(shells[2].y0, 2);
    assert.ok(shells[2].a0 > shells[0].a0); // second course shifted
    assert.ok(Math.abs(shells[1].a1 - shells[0].a0 - Math.PI * 2) < 1e-9);
    assert.equal(m.height, 4);
    assert.ok(!m.estimated.includes('diamètre') && !m.estimated.includes('hauteur et viroles'));
  });
  test('typed values win; a roof part with an "open" roof opens it as a cone (estimated)', () => {
    const m = core.buildModel(tank, { params: { roof: 'open', diameter: 12 } });
    assert.equal(m.params.roof, 'cone');
    assert.equal(m.params.diameter, 12);
  });
  test('an override re-classifies a part, "none" hides it', () => {
    const m = core.buildModel(tank, { kinds: { n1: 'manway', b1: 'none' } });
    assert.equal(m.elements.find((e) => e.partId === 'n1')!.kind, 'manway');
    assert.equal(m.elements.length, tank.length - 1);
    assert.deepEqual(m.hidden.map((p) => p.id), ['b1']);
    assert.ok(core.linkedShare(tank, m) < 1);
  });
  test('no parts: no crash', () => {
    const m = core.buildModel([]);
    assert.equal(m.elements.length, 0);
    assert.ok(m.params.diameter >= 2);
  });
});

describe('colours, four states, positions', () => {
  test('colours: stable, distinct, well formed', () => {
    const cs = Array.from({ length: 60 }, (_, i) => core.partColor(i));
    assert.ok(cs.every((c) => /^#[0-9a-f]{6}$/.test(c)));
    assert.equal(new Set(cs).size, 60);
    assert.equal(core.partColor(7), core.partColor(7));
  });
  test('centre of an element: a point at angle a, radius r is (r·cos a, y, −r·sin a)', () => {
    const [x, y, z] = core.placeCenter({ shape: 'wall', r: 5, y0: 0, y1: 2, a0: 0, a1: Math.PI / 2 }, 5);
    assert.ok(Math.abs(x - 5 * Math.cos(Math.PI / 4)) < 1e-9 && Math.abs(z + 5 * Math.sin(Math.PI / 4)) < 1e-9);
    assert.equal(y, 1);
    assert.deepEqual(core.placeCenter({ shape: 'cone', r: 5, y: 10, h: 2, a0: 0, a1: 6 }, 5), [0, 11, 0]);
  });
  const st = (d: string) => ({ by: 'A', at: `${d}T08:00:00.000Z` });
  const ps = [
    part('a', 'Shell', 'x', 100, { qty: 2, delivered: 1, upd: st('2026-11-02') }),
    part('b', 'Shell', 'x', 100, { qty: 4, delivered: 0.5 }),
    part('c', 'Shell', 'x', 100, { qty: 1 }),
    part('d', 'Shell', 'x', 100, { qty: 1 }),
  ];
  test('livré / partiel / à venir / manque, and the shares', () => {
    const del = core.deliveryDates(ps, 'T', [], '2026-12-01');
    const a = core.statusAt(ps, del, '2026-12-01', { due: '2026-12-31', partialFrom: '2026-12-01' });
    assert.deepEqual([...a.status.values()], ['livre', 'partiel', 'avenir', 'avenir']);
    assert.equal(a.partShare, 0.25);
    assert.equal(a.qtyShare, (2 + 4 * 0.5) / 8);
    const b = core.statusAt(ps, del, '2026-12-01', { due: null, partialFrom: '2026-12-01' });
    assert.equal(b.counts.manque, 2);
    const c = core.statusAt(ps, del, '2026-11-20', { due: '2026-11-10', partialFrom: '2026-12-01' });
    assert.deepEqual([...c.status.values()], ['livre', 'manque', 'manque', 'manque']);
  });
});

describe('timeline and delivered share', () => {
  const stamp = (d: string) => ({ by: 'Ali', at: `${d}T08:00:00.000Z` });
  const delivered = tank.map((p) => (['f1', 'f2', 's1', 's2'].includes(p.id) ? { ...p, delivered: 1, upd: p.id.startsWith('f') ? stamp('2026-11-02') : p.id === 's1' ? stamp('2026-11-10') : undefined } : p));
  const snap = (week: string, deliveredKg: number): WeekSnapshot => ({ v: 1, project: 'P', week, closedAt: '', closedBy: '', weights: W, tanks: [{ code: 'T1', name: 'T1', group: '', ...core.figuresOf([], W), deliveredKg }], total: core.figuresOf([], W) });
  test('the stamp is the date; otherwise the weekly snapshots; otherwise the fallback', () => {
    const d = core.deliveryDates(delivered, 'T1', [snap('2026-W46', 1800)], '2026-12-01');
    const by = Object.fromEntries(d.map((x) => [x.partId, x]));
    assert.deepEqual([by.f1.date, by.f1.source], ['2026-11-02', 'tampon']);
    assert.equal(by.s1.date, '2026-11-10');
    assert.equal(by.s2.source, 'semaine'); // no stamp: the week that reached the weight
    assert.equal(by.s2.date, '2026-11-14'); // Saturday of W46
    assert.equal(by.r1.date, null);
    const lone = core.deliveryDates([{ ...delivered[3] }], 'T1', [], '2026-12-01');
    assert.deepEqual([lone[0].date, lone[0].source], ['2026-12-01', 'estimé']);
  });
  test('delivered share at the end = partprogress figuresOf(...).delivered, to the bit', () => {
    const d = core.deliveryDates(delivered, 'T1', [], '2026-12-01');
    const end = core.stateAt(delivered, d, '2099-01-01');
    assert.equal(end.deliveredShare, core.figuresOf(delivered, W).delivered);
    assert.equal(end.deliveredParts, 4);
  });
  test('a partly delivered part counts as on the Avancement page; a forecast part counts whole', () => {
    const mixed = delivered.map((p) => (p.id === 'r1' ? { ...p, delivered: 0.5 } : p));
    const d = core.deliveryDates(mixed, 'T1', [], '2026-12-01');
    assert.equal(core.stateAt(mixed, d, '2099-01-01').deliveredShare, core.figuresOf(mixed, W).delivered);
    const f = core.forecastDates(mixed, d, '2026-12-01', '2026-12-31');
    assert.equal(core.stateAt(mixed, f, '2099-01-01').deliveredShare, 1);
  });
  test('the share grows with the date and states follow the stages', () => {
    const withStage = delivered.map((p) => (p.id === 'r1' ? { ...p, stages: { ...core.emptyStages(), cutting: 1 } } : p));
    const d = core.deliveryDates(withStage, 'T1', [], '2026-12-01');
    const a = core.stateAt(withStage, d, '2026-11-05');
    const b = core.stateAt(withStage, d, '2026-12-01');
    assert.ok(a.deliveredShare < b.deliveredShare);
    assert.equal(a.states.get('f1'), 'delivered');
    assert.equal(a.states.get('r1'), 'fabricating');
    assert.equal(a.states.get('b1'), 'pending');
    assert.equal(core.stateAt([], [], '2026-01-01').deliveredShare, 0);
  });
  test('span covers the dates; forecast spreads the remaining parts up to the planned end', () => {
    const d = core.deliveryDates(delivered, 'T1', [], '2026-12-01');
    const span = core.timelineSpan(d, '2026-12-01');
    assert.equal(span.from, '2026-11-02');
    assert.equal(span.to, '2026-12-01');
    const f = core.forecastDates(delivered, d, '2026-12-01', '2026-12-31');
    const rest = f.filter((x) => x.source === 'estimé' && x.date! > '2026-12-01');
    assert.equal(rest.length, 8);
    assert.equal(Math.max(...rest.map((x) => x.date!.localeCompare('2026-12-31'))), 0);
  });
  test('current stage of the tank: the first started and not finished', () => {
    const ps = [part('a', 'Shell', 'x', 100, { stages: { ...core.emptyStages(), cutting: 1, bevelling: 0.5 } })];
    assert.equal(core.currentStageOfTank(ps, W), 'bevelling');
    assert.equal(core.currentStageOf(ps[0]), 'bevelling');
  });
  test('finding the parts of a tank: tag, then name, then number', () => {
    const docs = [{ code: 'T1', name: 'FSA Seal Tank A1', clientTag: 'V-55TM01' }, { code: 'T2', name: 'Other', clientTag: 'V-2' }];
    assert.equal(core.findPartsDoc(docs, { tag: 'v-55 tm01' })!.code, 'T1');
    assert.equal(core.findPartsDoc(docs, { name: 'other' })!.code, 'T2');
    assert.equal(core.findPartsDoc(docs, { tag: 'nope', name: 'nope', no: 'zz' }), null);
    const wash = [{ code: 'WASH WATER TANK 01', name: 'WASH WATER TANK 01', clientTag: 'V-55TC01' }, { code: 'WASH WATER TANK 02', name: 'WASH WATER TANK 02', clientTag: 'V-55TC02' }];
    assert.equal(core.findPartsDoc(wash, { tag: 'M76AAR06', name: 'Wash Water Tank', no: '5555-TC01' })!.code, 'WASH WATER TANK 01');
    assert.equal(core.findPartsDoc(wash, { tag: 'x', name: 'Other Tank', no: '5555-TC01' }), null);
  });
  test('geometry sheet key is stable and safe', () => {
    assert.equal(core.geoKey('PAP', 'FSA Seal Tank A1'), core.geoKey('pap', 'fsa seal tank a1'));
  });
});
