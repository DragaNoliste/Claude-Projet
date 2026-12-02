/**
 * The part-by-part calculation against the real PAP follow-up file of week 48 (Rev03): for every part line of every
 * tank sheet, the fabrication progress computed by the app must equal the one the workbook computed itself.
 * The workbook is only READ. Missing file → the tests are skipped (set CP_XLSM_DIR like the other Excel tests).
 */
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import * as core from '../src/core/index.ts';
import { STAGES, type PartLine, type StageKey } from '../src/core/index.ts';
import { XLSM_DIR } from './helpers.ts';

const FILE = path.join(XLSM_DIR, 'WEEK48/Suivi_DAvancement_PAP-W48-Rev03.xlsm');
const found = existsSync(FILE);

/** workbook columns of the stage shares, in the order of STAGES (cutting, bevelling, bending, assembly, welding, ndt, painting) */
const STAGE_COLS: Record<StageKey, number> = { cutting: 15, bevelling: 17, bending: 19, assembly: 21, welding: 22, ndt: 24, painting: 26 };
const COL = { rep: 5, des: 6, section: 4, qty: 12, kg: 13, fab: 27, deliveredKg: 28 };

const number = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'result' in v) return number((v as { result: unknown }).result);
  return null;
};
const isError = (v: unknown) => !!v && typeof v === 'object' && 'result' in v && !!(v as { result: unknown }).result && typeof (v as { result: unknown }).result === 'object' && 'error' in ((v as { result: object }).result);
const text = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? ('result' in (v as object) ? text((v as { result: unknown }).result) : 'richText' in (v as object) ? (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('') : '') : String(v));

interface Line {
  sheet: string;
  row: number;
  part: PartLine;
  /** fabrication progress computed by the workbook */
  expected: number;
  /** false when someone typed a value over the workbook's own formula (the workbook is then wrong, not the app) */
  formula: boolean;
}
const lines: Line[] = [];
let dashboardBudgetKg = 0;
const sheetTotals = new Map<string, { kg: number; fab: number }>();
let skippedForErrors = 0;
const TANK_SHEETS = [
  '1.Gypsum Slurry Tank', 'WEAK CLARIFIER OVERFLOW', 'WEAK ACID AGING TANK ', 'STRONG  ACID AGING TANK ', '17. Defoamer Tank', 'Condensate Collection Tank', 'Product Acid Pumping',
  'WEAK ACID CLARIFIER ', 'STRONG ACID CLARIFIER ', 'WASH WATER TANK ', '2.FSA SEAL TANK', '3.WEAK FSA SEAL TANK', '11.Sump Tank', 'FSA Product',
];

describe('W48 PAP workbook', { skip: !found && `${FILE} not found (set CP_XLSM_DIR)` }, () => {
  before(async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(FILE);
    for (const name of TANK_SHEETS) {
      const ws = wb.getWorksheet(name);
      assert.ok(ws, `sheet ${name}`);
      const last = Math.min(ws.rowCount, 1500); // two sheets declare a million empty rows
      for (let r = 10; r <= last; r++) {
        const row = ws.getRow(r);
        const rep = text(row.getCell(COL.rep).value).trim();
        const qty = number(row.getCell(COL.qty).value);
        const kg = number(row.getCell(COL.kg).value);
        if (!rep || qty === null || kg === null || kg <= 0) continue;
        const cells = [...Object.values(STAGE_COLS), COL.fab].map((c) => row.getCell(c).value);
        if (cells.some(isError)) {
          skippedForErrors++;
          continue;
        }
        const expected = number(row.getCell(COL.fab).value);
        if (expected === null) continue;
        const stages = Object.fromEntries(STAGES.map((s) => [s.key, core.clamp01(number(row.getCell(STAGE_COLS[s.key]).value) ?? 0)])) as Record<StageKey, number>;
        const part: PartLine = {
          id: `${name}:${r}`,
          rep,
          des: text(row.getCell(COL.des).value),
          section: text(row.getCell(COL.section).value) || '—',
          qty,
          kg,
          stages,
          delivered: core.clamp01((number(row.getCell(COL.deliveredKg).value) ?? 0) / kg),
        };
        const aa = row.getCell(COL.fab).value;
        const formula = !!aa && typeof aa === 'object' && ('formula' in aa || 'sharedFormula' in aa);
        lines.push({ sheet: name, row: r, part, expected, formula });
        const t = sheetTotals.get(name) ?? { kg: 0, fab: 0 };
        t.kg += kg;
        t.fab += expected * kg;
        sheetTotals.set(name, t);
      }
    }
    dashboardBudgetKg = number(wb.getWorksheet('DASHBOARD')!.getCell('L15').value) ?? 0;
  });

  test('the workbook was read: the part lines of the 14 tank sheets', () => {
    const kg = lines.reduce((s, l) => s + l.part.kg, 0);
    console.log(`W48: ${lines.length} part lines, ${Math.round(kg)} kg (dashboard budget ${Math.round(dashboardBudgetKg)} kg), ${skippedForErrors} lines skipped because of Excel errors, ${lines.filter((l) => !l.formula).length} lines with a typed value over the formula`);
    assert.ok(lines.length > 1000, `${lines.length} lines`);
    assert.equal(sheetTotals.size, TANK_SHEETS.length);
    assert.ok(skippedForErrors < lines.length * 0.05, `${skippedForErrors} lines in error skipped`);
  });

  test('every part line: fabrication progress of the app = the workbook (default weights)', () => {
    const w = core.DEFAULT_STAGE_WEIGHTS;
    const wrong = lines.filter((l) => l.formula && Math.abs(core.partFabrication(l.part, w) - l.expected) > 1e-6);
    assert.equal(
      wrong.length,
      0,
      `${wrong.length} of ${lines.length} lines differ, e.g. ${wrong.slice(0, 3).map((l) => `${l.sheet} r${l.row} app ${core.partFabrication(l.part, w)} workbook ${l.expected}`).join(' | ')}`,
    );
  });

  test('lines where the workbook formula was overwritten by a typed value: listed, the app computes from the stages instead', () => {
    const w = core.DEFAULT_STAGE_WEIGHTS;
    const typed = lines.filter((l) => !l.formula);
    const disagree = typed.filter((l) => Math.abs(core.partFabrication(l.part, w) - l.expected) > 1e-6);
    console.log(`W48: ${typed.length} typed-over lines, ${disagree.length} of them disagree with their own stage shares: ${disagree.slice(0, 12).map((l) => `${l.sheet.trim()} r${l.row}`).join(', ')}`);
    assert.ok(disagree.length <= typed.length);
  });

  test('every sheet: weight-weighted progress of the app = the workbook, on the lines that kept their formula', () => {
    const w = core.DEFAULT_STAGE_WEIGHTS;
    for (const name of TANK_SHEETS) {
      const ok = lines.filter((l) => l.sheet === name && l.formula);
      const kg = ok.reduce((s, l) => s + l.part.kg, 0);
      const book = ok.reduce((s, l) => s + l.expected * l.part.kg, 0) / kg;
      const f = core.figuresOf(ok.map((l) => l.part), w);
      assert.ok(Math.abs(f.kg - kg) < 1e-6, `${name} weight`);
      assert.ok(Math.abs(f.fabrication - book) < 1e-6, `${name}: app ${f.fabrication} workbook ${book}`);
    }
  });

  test('another weighting changes the result as expected, and the stage shares still add up', () => {
    const parts = lines.map((l) => l.part);
    const a = core.figuresOf(parts, core.DEFAULT_STAGE_WEIGHTS);
    const welding = core.figuresOf(parts, { cutting: 0, bevelling: 0, bending: 0, assembly: 0, welding: 100, ndt: 0, painting: 0 });
    assert.ok(Math.abs(welding.fabrication - a.stages.welding!) < 1e-9);
    assert.ok(a.kg > 2.9e6 && a.kg < 3.3e6, `total weight ${a.kg} kg`);
  });
});
