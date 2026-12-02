/**
 * Excel export of the part progress (src/features/progress/partsexport.ts): the file keeps the layout of the weekly
 * follow-up workbook and is read back by the importer without loss. Also run on the real W48 file when it is present.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import * as core from '../src/core/index.ts';
import type { PartLine, TankPartsDoc } from '../src/core/index.ts';
import { buildPartsWorkbook, exportFileName } from '../src/features/progress/partsexport.ts';
import { readPartsWorkbook } from '../src/features/progress/partsimport.ts';
import { XLSM_DIR } from './helpers.ts';

const W = core.DEFAULT_STAGE_WEIGHTS;
const part = (id: string, rep: string, section: string, kg: number, stages: Partial<PartLine['stages']> = {}, extra: Partial<PartLine> = {}): PartLine => ({
  id, rep, des: `Des ${rep}`, section, qty: 2, kg, stages: { ...core.emptyStages(), ...stages }, delivered: 0, ...extra,
});
const tanks: TankPartsDoc[] = [
  { v: 1, project: 'PAP', code: 'FSA Seal Tank A1', clientTag: 'V-55TM01', name: 'FSA Seal Tank A1', group: 'FSA SEAL TANK', drawing: 'M73-01', parts: [
    part('p1', '1A', 'SHELL', 1200, { cutting: 1, assembly: 1, welding: 0.6 }, { delivered: 0.5, note: 'CHECK: quantity' }),
    part('p2', '1B', 'SHELL', 800, { cutting: 1 }),
    part('p3', 'N1', 'NOZZLES', 150, {}),
  ] },
  { v: 1, project: 'PAP', code: 'FSA Seal Tank B2', clientTag: '', name: 'FSA Seal Tank B2', group: 'FSA SEAL TANK', drawing: '', parts: [part('q1', 'R1', 'ROOF', 500, { cutting: 1, ndt: 1 })] },
  { v: 1, project: 'PAP', code: 'Sump / Tank: 7', clientTag: 'V-77', name: 'Sump', group: 'Sump: Tank/7 [x]', drawing: 'D', parts: [part('s1', 'S1', 'SHELL', 300, { painting: 1 }, { delivered: 1 })] },
];

const bytesToWb = async (b: Uint8Array) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(b as unknown as ArrayBuffer);
  return wb;
};

describe('export layout', () => {
  test('a summary sheet first, then one valid sheet per family; formulas carry their result', async () => {
    const wb = await bytesToWb(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks, now: new Date('2026-12-02T10:00:00Z'), weekLabel: 'Semaine 49' }));
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Synthèse', 'FSA SEAL TANK', 'Sump Tank 7 x']);
    const ws = wb.getWorksheet('FSA SEAL TANK')!;
    assert.equal(ws.getCell('E6').value, 'POS MARK N°');
    // weights row, as in the original
    assert.deepEqual(['O4', 'Q4', 'S4', 'U4', 'V4', 'X4', 'Z4'].map((a) => ws.getCell(a).value), [0.1, 0.05, 0.05, 0.25, 0.45, 0.05, 0.05]);
    const res = (a: string) => (ws.getCell(a).value as { result: number }).result;
    // row 5 family total, row 7 first tank, row 8 its first section, row 9 first part
    assert.equal(res('M5'), 1200 + 800 + 150 + 500);
    assert.equal(ws.getCell('A7').value, 'FSA Seal Tank A1');
    assert.equal(ws.getCell('A8').value, 'SHELL');
    assert.equal(ws.getCell('E9').value, '1A');
    assert.equal(ws.getCell('O9').value, 1);
    assert.equal(ws.getCell('V9').value, 0.6);
    // part fabrication = 10 % + 25 % + 45 % × 0.6 = 62 %
    assert.ok(Math.abs(res('AA9') - 0.62) < 1e-9);
    assert.equal(ws.getCell('AB9').value, 600);
    assert.ok(Math.abs(res('AC9') - 0.5) < 1e-9);
    assert.equal(ws.getCell('AD9').value, 'CHECK: quantity');
    const f = (ws.getCell('AA9').value as { formula: string }).formula;
    assert.match(f, /^O9\*\$O\$4\+Q9\*\$Q\$4/);
    // the tank and family fabrication agree with the application's own calculation
    const fig = core.figuresOf(tanks[0].parts, W);
    assert.ok(Math.abs(res('AA7') - fig.fabrication) < 1e-9);
    const all = core.figuresOf([...tanks[0].parts, ...tanks[1].parts], W);
    assert.ok(Math.abs(res('AA5') - all.fabrication) < 1e-9);
    assert.equal(ws.views[0].state, 'frozen');
  });
  test('summary sheet: one line per tank and the totals', async () => {
    const wb = await bytesToWb(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks }));
    const s = wb.getWorksheet('Synthèse')!;
    assert.equal(s.getCell('B5').value, 'FSA Seal Tank A1');
    assert.equal(s.getCell('E5').value, 2.15);
    const total = core.figuresOf(tanks.flatMap((t) => t.parts), W);
    assert.ok(Math.abs((s.getCell('F8').value as number) - total.fabrication) < 1e-9);
    assert.equal(s.getCell('A8').value, 'TOTAL');
  });
  test('site columns: received, installed, blockage, with the names of the Bon(s)', async () => {
    const site: core.SiteDoc = { v: 1, project: 'PAP', code: 'FSA Seal Tank A1', entries: {
      p1: { received: { by: 'Ali', at: '2026-12-02T09:00:00Z', docs: ['r1'] }, installed: { by: 'Omar', at: '2026-12-03T09:00:00Z' } },
      p3: { blocked: { text: 'Crane', by: 'Ali', at: '2026-12-02T09:00:00Z' } },
    } };
    const receipts: core.ReceiptDoc[] = [{ v: 1, id: 'r1', project: 'PAP', name: 'BR-001.pdf', type: 'application/pdf', size: 5, by: 'Ali', at: '2026-12-02T09:00:00Z' }];
    const wb = await bytesToWb(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks, sites: new Map([[site.code, site]]), receipts }));
    const ws = wb.getWorksheet('FSA SEAL TANK')!;
    assert.deepEqual(['AE9', 'AG9'].map((a) => ws.getCell(a).value), ['Ali', 'Bon de réception : BR-001.pdf']);
    assert.match(String(ws.getCell('AH9').value), /Omar/);
    assert.match(String(ws.getCell('AI12').value), /Crane — Ali/);
    const s = wb.getWorksheet('Synthèse')!;
    assert.equal(s.getCell('J5').value, 1); // one blocked part in tank A1
  });
  test('file name is safe', () => {
    assert.equal(exportFileName('PAP', new Date('2026-12-02T10:00:00')), 'Suivi_Avancement_PAP_2026-12-02.xlsx');
    assert.match(exportFileName('A/B: c'), /^Suivi_Avancement_A-B-c_/);
  });
});

describe('round trip through the importer', () => {
  const same = (a: PartLine, b: PartLine) => {
    assert.equal(b.rep, a.rep);
    assert.equal(b.section, a.section);
    assert.equal(b.qty, a.qty);
    assert.ok(Math.abs(b.kg - a.kg) < 1e-6);
    for (const s of core.STAGES) assert.ok(Math.abs(b.stages[s.key] - a.stages[s.key]) < 1e-9, `${a.rep} ${s.key}`);
    assert.ok(Math.abs(b.delivered - a.delivered) < 1e-6, `${a.rep} delivered`);
    assert.equal(b.note, a.note);
  };
  test('what is exported is read back identically, with no remark', async () => {
    const bytes = await buildPartsWorkbook({ project: 'PAP', weights: W, tanks });
    const back = await readPartsWorkbook(bytes, 'PAP', 'export.xlsx');
    assert.deepEqual(back.issues, []);
    assert.equal(back.lines, 5);
    assert.deepEqual(back.tanks.map((t) => t.code), tanks.map((t) => t.code));
    for (const [i, t] of tanks.entries()) {
      assert.equal(back.tanks[i].group, t === tanks[2] ? 'Sump Tank 7 x' : 'FSA SEAL TANK');
      assert.equal(back.tanks[i].parts.length, t.parts.length);
      t.parts.forEach((p, j) => same(p, back.tanks[i].parts[j]));
    }
    // a tank without client tag comes back tagged with its own code
    assert.equal(back.tanks[1].clientTag, 'FSA Seal Tank B2');
    assert.equal(back.tanks[0].clientTag, 'V-55TM01');
    assert.equal(back.tanks[0].drawing, 'M73-01');
  });
  test('tag, shop drawing, type and material go to columns B, C, G, H and come back', async () => {
    const t: TankPartsDoc[] = [{ ...tanks[0], parts: [part('p1', '1A', 'SHELL', 100, {}, { tag: 'V-55TA01', drawing: 'M73-R11', type: 'Sheet', material: 'SA283GR C' }), part('p2', '1B', 'SHELL', 50)] }];
    const bytes = await buildPartsWorkbook({ project: 'PAP', weights: W, tanks: t });
    const ws = (await bytesToWb(bytes)).getWorksheet('FSA SEAL TANK')!;
    assert.deepEqual(['B9', 'C9', 'G9', 'H9'].map((a) => ws.getCell(a).value), ['V-55TA01', 'M73-R11', 'Sheet', 'SA283GR C']);
    assert.deepEqual(['B10', 'C10'].map((a) => ws.getCell(a).value), ['V-55TM01', 'M73-01'], 'a part without its own tag shows the tank tag and drawing');
    const back = (await readPartsWorkbook(bytes, 'PAP', 'x.xlsx')).tanks[0].parts;
    assert.deepEqual([back[0].tag, back[0].drawing, back[0].type, back[0].material], ['V-55TA01', 'M73-R11', 'Sheet', 'SA283GR C']);
  });
  test('traceability: last change per part, author and references on the summary', async () => {
    const t: TankPartsDoc[] = [{ ...tanks[0], parts: [{ ...part('p1', '1A', 'SHELL', 100), upd: { by: 'Karim', at: '2026-12-01T09:00:00.000Z' } }, part('p2', '1B', 'SHELL', 50)] }];
    const wb = await bytesToWb(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks: t, by: 'Admin' }));
    const ws = wb.getWorksheet('FSA SEAL TANK')!;
    assert.match(String(ws.getCell('AJ6').value), /Dernière modification/);
    assert.match(String(ws.getCell('AJ9').value), /^Karim · /);
    assert.equal(ws.getCell('AJ10').value, null);
    const texts: string[] = [];
    wb.getWorksheet('Synthèse')!.eachRow((r) => texts.push(String(r.getCell(1).value ?? '')));
    assert.ok(texts.some((x) => x.startsWith('Établi par : Admin')));
    assert.ok(texts.some((x) => x.includes('EN ISO 3834')));
    const back = (await readPartsWorkbook(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks: t }), 'PAP', 'x.xlsx')).tanks[0].parts;
    assert.equal(back.length, 2);
  });
  test('an empty project exports a summary only and never fails', async () => {
    const back = await readPartsWorkbook(await buildPartsWorkbook({ project: 'PAP', weights: W, tanks: [] }), 'PAP', 'x.xlsx');
    assert.deepEqual([back.tanks.length, back.lines], [0, 0]);
  });
});

const FILE = path.join(XLSM_DIR, 'WEEK48/Suivi_DAvancement_PAP-W48-Rev03.xlsm');
describe('real W48 file → export → import', { skip: !existsSync(FILE) && `${FILE} not found (set CP_XLSM_DIR)` }, () => {
  test('all the tanks and parts survive, with the same figures', { timeout: 120_000 }, async () => {
    const { readFileSync } = await import('node:fs');
    const first = await readPartsWorkbook(readFileSync(FILE), 'PAP', 'W48');
    const bytes = await buildPartsWorkbook({ project: 'PAP', weights: W, tanks: first.tanks });
    const second = await readPartsWorkbook(bytes, 'PAP', 'export');
    assert.deepEqual(second.issues, [], 'the exported file raises no remark');
    assert.equal(second.tanks.length, first.tanks.length);
    assert.equal(second.lines, first.lines);
    assert.ok(Math.abs(second.kg - first.kg) < 1);
    const a = core.figuresOf(first.tanks.flatMap((t) => t.parts), W);
    const b = core.figuresOf(second.tanks.flatMap((t) => t.parts), W);
    assert.ok(Math.abs(a.fabrication - b.fabrication) < 1e-9);
    assert.ok(Math.abs(a.deliveredKg - b.deliveredKg) < 1);
  });
});
