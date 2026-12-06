/**
 * Journey of a part: route per part, partial quantities per day, remaining quantity, waiting time, progress.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { JourneyEvent, JourneyPart } from '../src/core/journey.ts';

const cat = core.DEFAULT_OPERATIONS;
// shell A: 6000 x 1250 x 16, 5 pieces, goes to site as it is (no assembly / welding in the shop)
const shell: JourneyPart = {
  id: 'A',
  project: 'PAP',
  equipment: 'TA01',
  rep: 'A',
  des: 'Shell',
  qty: 5,
  dims: { length: 6000, width: 1250, thickness: 16 },
  route: ['cutting', 'bevelling', 'bending', 'ndt', 'sandblasting', 'painting', 'delivery', 'installation'],
};
// a part built in the shop: through sub-assembly, assembly and welding
const bracket: JourneyPart = { id: 'B', project: 'PAP', equipment: 'TA01', rep: 'B', des: 'Bracket', qty: 2, route: ['cutting', 'subassembly', 'assembly', 'welding', 'ndt'] };

let n = 0;
const ev = (partId: string, op: string, date: string, qty: number, extra: Partial<JourneyEvent> = {}): JourneyEvent => ({ id: `e${++n}`, partId, op, date, qty, kind: 'work', ...extra });

describe('route', () => {
  test('a valid route passes, an empty / unknown / duplicated one is explained', () => {
    assert.equal(core.routeError(shell.route, cat), null);
    assert.match(core.routeError([], cat)!, /vide/);
    assert.match(core.routeError(['cutting', 'laser'], cat)!, /inconnue/);
    assert.match(core.routeError(['cutting', 'cutting'], cat)!, /deux fois/);
  });
  test('plate weight is an estimate from the dimensions: 6000 x 1250 x 16 mm = 942 kg', () => {
    assert.equal(core.plateKg(shell.dims), 942);
    assert.equal(core.plateKg({ length: 6000 }), null);
  });
});

describe('quantities worked a little every day', () => {
  const events = [ev('A', 'cutting', '2026-11-02', 5), ev('A', 'bevelling', '2026-11-03', 3), ev('A', 'bevelling', '2026-11-04', 2), ev('A', 'bending', '2026-11-04', 4)];
  test('done / ready / upstream per operation', () => {
    const s = core.opStates(shell, events);
    assert.deepEqual(s[0], { op: 'cutting', done: 5, ready: 0, upstream: 0 });
    assert.deepEqual(s[1], { op: 'bevelling', done: 5, ready: 0, upstream: 0 });
    assert.deepEqual(s[2], { op: 'bending', done: 4, ready: 1, upstream: 0 });
    assert.deepEqual(s[3], { op: 'ndt', done: 0, ready: 4, upstream: 1 });
  });
  test('the quantity left bounds the next entry (the bug of the old report)', () => {
    assert.equal(core.maxRecordable(shell, events, 'bending'), 1);
    assert.equal(core.maxRecordable(shell, events, 'ndt'), 4);
    assert.equal(core.maxRecordable(shell, events, 'painting'), 0);
    assert.match(core.eventError(shell, events, { op: 'bending', qty: 2, kind: 'work' })!, /Il reste 1/);
    assert.equal(core.eventError(shell, events, { op: 'bending', qty: 1, kind: 'work' }), null);
    assert.match(core.eventError(shell, events, { op: 'welding', qty: 1, kind: 'work' })!, /ne fait pas partie/);
    assert.match(core.eventError(shell, events, { op: 'ndt', qty: 0, kind: 'work' })!, /supérieur à 0/);
  });
  test('a piece can not be counted twice, whatever the line or the day', () => {
    assert.equal(core.maxRecordable(shell, events, 'cutting'), 0);
    assert.match(core.eventError(shell, events, { op: 'cutting', qty: 1, kind: 'work' })!, /Il reste 0/);
  });
  test('a voided entry frees the quantity again', () => {
    const wrong = ev('A', 'cutting', '2026-11-02', 5, { voided: true });
    assert.equal(core.maxRecordable(shell, [wrong], 'cutting'), 5);
  });
});

describe('waiting time (on hold) and journey', () => {
  const events = [ev('A', 'cutting', '2026-11-02', 5), ev('A', 'bevelling', '2026-11-03', 3), ev('A', 'bevelling', '2026-11-06', 2)];
  const t = core.timing(shell, events, '2026-11-10', '2026-11-01');
  test('cutting waited from creation: 1 day x 5 pieces', () => assert.equal(t[0].waitedDays, 5));
  test('bevelling: 3 pieces waited 1 day, 2 pieces waited 4 days', () => assert.equal(t[1].waitedDays, 3 * 1 + 2 * 4));
  test('bending: all 5 pieces are still waiting, the oldest since 3 Nov for 3 pieces and 6 Nov for 2', () => {
    assert.equal(t[2].waitingPieces, 5);
    assert.equal(t[2].waitingNow, 7);
  });
  test('the day question: pieces ready for an operation and not answered that day', () => {
    const q = core.dayQuestions([shell], events, '2026-11-10', '2026-11-01');
    assert.deepEqual(q.map((x) => [x.op, x.pieces, x.since, x.days]), [['bending', 5, '2026-11-03', 7]]);
    const held = [...events, ev('A', 'bending', '2026-11-10', 0, { kind: 'hold', note: 'attente machine' })];
    assert.equal(core.dayQuestions([shell], held, '2026-11-10', '2026-11-01').length, 0);
    assert.equal(core.dayQuestions([shell], held, '2026-11-11', '2026-11-01').length, 1);
  });
  test('journey days of finished pieces only', () => {
    const all = [
      ev('B', 'cutting', '2026-11-02', 2),
      ev('B', 'subassembly', '2026-11-03', 2),
      ev('B', 'assembly', '2026-11-04', 2),
      ev('B', 'welding', '2026-11-05', 1),
      ev('B', 'ndt', '2026-11-09', 1),
    ];
    assert.deepEqual(core.journeyDays(bracket, all), [7]);
  });
});

describe('progress follows the part own route', () => {
  test('a part that skips welding is not penalised for it', () => {
    const done = ['cutting', 'bevelling', 'bending', 'ndt', 'sandblasting', 'painting', 'delivery', 'installation'].map((op) => ev('A', op, '2026-11-02', 5));
    assert.equal(core.partProgress(shell, done, cat), 1);
  });
  test('half the pieces through cutting only', () => {
    const p = core.partProgress(shell, [ev('A', 'cutting', '2026-11-02', 2)], cat);
    const total = shell.route.reduce((t, k) => t + cat.find((o) => o.key === k)!.weight, 0);
    assert.ok(Math.abs(p - (10 * 0.4) / total) < 1e-9);
  });
});

describe('catalogue, start day and untouched parts', () => {
  test('a damaged catalogue is completed with the defaults', () => {
    assert.equal(core.usableCatalogue(null).ops.length, core.DEFAULT_OPERATIONS.length);
    assert.equal(core.usableCatalogue({ ops: [] }).ops.length, core.DEFAULT_OPERATIONS.length);
    assert.equal(core.usableCatalogue({ ops: [{ key: 'machining', label: 'Usinage', kind: 'shop', weight: 5 }], templates: [] }).ops[0].key, 'machining');
  });
  test('start day: its own date, else its first entry, else today', () => {
    assert.equal(core.startOf({ ...shell, since: '2026-11-01' }, [], '2026-12-01'), '2026-11-01');
    assert.equal(core.startOf(shell, [ev('A', 'cutting', '2026-11-05', 1)], '2026-12-01'), '2026-11-05');
    assert.equal(core.startOf(shell, [], '2026-12-01'), '2026-12-01');
  });
  test('a part never worked on is not a daily question; once started it is', () => {
    assert.equal(core.dayQuestions([shell], [], '2026-11-10', '2026-11-01').length, 0);
    const q = core.dayQuestions([shell], [ev('A', 'cutting', '2026-11-02', 3)], '2026-11-10', (p) => (p.id === 'A' ? '2026-11-01' : ''));
    assert.deepEqual(q.map((x) => [x.op, x.pieces]).sort(), [['bevelling', 3], ['cutting', 2]]);
  });
  test('a route can be changed per part: the same operations in another order are valid', () => {
    assert.equal(core.routeError(['cutting', 'welding', 'bending'], cat), null);
  });
});

describe('roll-up and import', () => {
  const unit = (p: JourneyPart, kg?: number): JourneyPart => ({ ...p, ...(kg ? { unitKg: kg } : {}) });
  test('roll-up per equipment and total: pieces, finished, waiting, progress by pieces when a weight is missing', () => {
    const events = [ev('A', 'cutting', '2026-11-02', 5), ev('B', 'cutting', '2026-11-02', 2)];
    const r = core.journeyRollup([shell, bracket], events, cat, '2026-11-06');
    assert.equal(r.length, 2);
    const total = r[r.length - 1];
    assert.equal(total.equipment, '');
    assert.equal(total.parts, 2);
    assert.equal(total.pieces, 7);
    assert.equal(total.finished, 0);
    assert.equal(total.kgCoverage, 0);
    assert.equal(total.waiting, 7); // 5 shells wait for bevelling, 2 brackets wait for sub-assembly
    assert.equal(total.longestWait, 4);
    assert.ok(total.progress > 0 && total.progress < 1);
  });
  test('progress is weighted by kg only when every part has a unit weight', () => {
    const events = [ev('A', 'cutting', '2026-11-02', 5)];
    const noKg = core.journeyRollup([shell, bracket], events, cat, '2026-11-06').pop()!;
    const withKg = core.journeyRollup([unit(shell, 100), unit(bracket, 1)], events, cat, '2026-11-06').pop()!;
    assert.equal(withKg.kg, 502);
    assert.equal(withKg.kgCoverage, 1);
    assert.ok(withKg.progress > noKg.progress); // the heavy part, the one that moved, counts more
    const half = core.journeyRollup([unit(shell, 100), bracket], events, cat, '2026-11-06').pop()!;
    assert.equal(half.kgCoverage, 0.5);
  });
  test('a part never touched is not counted as waiting', () => {
    assert.equal(core.journeyRollup([shell], [], cat, '2026-11-06').pop()!.waiting, 0);
  });
  test('drafts become part cards: stable ids, issues explained, nothing invented', () => {
    const r = core.partsFromDrafts('PAP', [
      { equipment: 'TA01', rep: 'A', des: 'Shell', qty: 5, unitKg: 942, dims: { length: 6000, width: 1250, thickness: 16 } },
      { equipment: 'TA01', rep: 'A', des: 'duplicate', qty: 1 },
      { equipment: 'TA01', rep: 'C', des: 'bad qty', qty: 0 },
      { equipment: '', rep: 'D', des: 'no equipment', qty: 1 },
      { equipment: 'TA01', rep: 'E', des: 'plain', qty: 3 },
    ], ['cutting', 'delivery']);
    assert.deepEqual(r.parts.map((p) => p.id), ['ta01-a', 'ta01-e']);
    assert.equal(r.parts[0].unitKg, 942);
    assert.equal(r.parts[1].unitKg, undefined);
    assert.equal(r.parts[1].dims, undefined);
    assert.equal(r.issues.length, 3);
  });
});
describe('journey Excel', () => {
  test('export then re-import of the parts sheet gives the same parts; history keeps cancelled entries', async () => {
    const io = await import('../src/features/journey/journeyIO.ts');
    const parts = [{ ...shell, unitKg: 942 }, bracket];
    const events = [ev('A', 'cutting', '2026-11-02', 5), ev('A', 'bevelling', '2026-11-03', 2, { voided: true })];
    const bytes = await io.buildJourneyWorkbook({ project: 'PAP', catalogue: core.defaultCatalogue(), parts, events, today: '2026-11-06' });
    const read = await io.readPartsList(bytes);
    assert.deepEqual(read.issues, []);
    assert.equal(read.drafts.length, 2);
    const a = read.drafts.find((d) => d.rep === 'A')!;
    assert.equal(a.qty, 5);
    assert.equal(a.unitKg, 942);
    assert.deepEqual(a.dims, { length: 6000, width: 1250, thickness: 16 });
    assert.equal(read.drafts.find((d) => d.rep === 'B')!.unitKg, undefined);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const hist = wb.getWorksheet('Historique')!;
    assert.equal(hist.rowCount, 3);
    assert.equal(hist.getRow(3).getCell(9).value, 'oui');
  });
  test('a list without the required columns is explained, tanks give unit weights from line weights', async () => {
    const io = await import('../src/features/journey/journeyIO.ts');
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('x').addRow(['foo', 'bar']);
    const r = await io.readPartsList(new Uint8Array(await wb.xlsx.writeBuffer()));
    assert.equal(r.drafts.length, 0);
    assert.match(r.issues[0], /Aucune feuille/);
    const d = io.draftsFromTanks([{ v: 1, project: 'PAP', code: 'T1', clientTag: '', name: 'T1', group: 'g', drawing: '', parts: [{ id: 'r1', rep: 'A', des: 'Shell', section: 'S', qty: 4, kg: 400, stages: {}, delivered: 0 }] } as never]);
    assert.deepEqual(d, [{ equipment: 'T1', rep: 'A', des: 'Shell', qty: 4, unitKg: 100 }]);
  });
});