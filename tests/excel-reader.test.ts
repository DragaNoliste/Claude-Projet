/**
 * Excel reader (Avancement): formula engine and the real weekly follow-up files.
 * The strongest check: wherever SUPERVISOR holds a valid value, the reader's recalculation from the
 * part lines must give the same number as Excel did.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { evalSumifs, parseSumifs, readSheet, shiftFormula } from '../src/features/progress/engine.ts';
import { readProgressWorkbook } from '../src/features/progress/reader.ts';
import { xlsm } from './helpers.ts';

describe('formula engine', () => {
  test('shared formulas are shifted like Excel does ($ = fixed)', () => {
    assert.equal(shiftFormula('=+N10/M10', 3, 0), '=+N13/M13');
    assert.equal(shiftFormula('=SUMIFS(SYNTHESE_DATA!$J:$J,SYNTHESE_DATA!$A:$A,$U27)', 2, 0), '=SUMIFS(SYNTHESE_DATA!$J:$J,SYNTHESE_DATA!$A:$A,$U29)');
    assert.equal(shiftFormula("='WEAK B10'!C10", 1, 1), "='WEAK B10'!D11"); // the sheet name is not a reference
  });
  test('SUMIFS is read and recalculated (wildcards, cell criteria, numbers, errors left out)', () => {
    const xml = [
      ['B2', 's', 0],
      ['M2', '', 100],
      ['N2', '', 40],
      ['B3', 's', 0],
      ['M3', '', 50],
      ['N3', 'e', '#REF!'],
      ['M4', '', 999],
      ['N4', '', 999], // no tag: not counted
    ]
      .map(([r, t, v]) => `<c r="${r}"${t ? ` t="${t === 'e' ? 'e' : 's'}"` : ''}><v>${v}</v></c>`)
      .join('');
    const sheet = readSheet('T1', `<sheetData><row>${xml}</row></sheetData>`, ['V-55TB01']);
    const f = parseSumifs("IF($D17=0,0,MIN(1,SUMIFS('T1'!$N:$N,'T1'!$B:$B,\"?*\")/1000/$D17))")!;
    assert.equal(f.sum.sheet, 'T1');
    const r = evalSumifs(f, sheet, () => sheet)!;
    assert.equal(r.sum, 40);
    assert.deepEqual(r.rows, [2, 3]);
    assert.deepEqual(r.errors, [3]);
  });
});

const W48 = {
  PAP: 'WEEK 5/Suivi_DAvancement_PAP-W48.xlsm',
  PAT: 'WEEK 5/suivi_davancement_PAT-_W48.xlsm',
  SMP: 'WEEK 5/suivi_davancement_SMP-_W48.xlsm',
};

describe('real weekly files (W48)', () => {
  for (const [code, rel] of Object.entries(W48)) {
    const file = xlsm(rel);
    test(`${code}: SUPERVISOR values = recalculation from the part lines`, { skip: !file && `${rel} not found (set CP_XLSM_DIR)` }, async () => {
      const s = await readProgressWorkbook(file!, 'test');
      assert.equal(s.code, code);
      assert.equal(s.week, '2026-W48');
      assert.equal(s.engine, 2);
      assert.ok(s.tanks.length > 0);
      // no figure of SUPERVISOR disagrees with the recalculation ("non à jour" diagnostic)
      assert.ok(!s.diagnostics!.some((d) => /non à jour/.test(d.title)), JSON.stringify(s.diagnostics!.filter((d) => /non à jour/.test(d.title))));
      for (const t of s.tanks) {
        for (const v of [...Object.values(t.stages), t.delivered]) assert.ok(v === null || (v >= 0 && v <= 1), `${t.code} value out of 0–100 %`);
        assert.ok(t.weight > 0, `${t.code} weight`);
        // welding is never above assembly when it comes from the WELDING sheets
        if (t.source?.welding === 'weld') assert.ok(t.stages.welding! <= (t.stages.assembly ?? 1) + 1e-9, `${t.code} welding > assembly`);
      }
      assert.ok(Math.abs(s.deliveredT - s.tanks.reduce((x, t) => x + t.deliveredT, 0)) < 1e-6);
    });
  }

  const pap = xlsm(W48.PAP);
  test('PAP: the deleted Soudage column is explained and worked around', { skip: !pap && 'PAP W48 not found' }, async () => {
    const s = await readProgressWorkbook(pap!, 'test');
    assert.equal(s.tanks.length, 50);
    const ref = s.diagnostics!.find((d) => /Soudage/.test(d.title) && /#REF!/.test(d.title));
    assert.ok(ref, 'diagnostic of the #REF! welding column');
    assert.match(ref!.detail, /colonne supprimée/);
    assert.ok(
      s.diagnostics!.some((d) => /total soudé incomplet/.test(d.title)),
      'WELDING subtotal check',
    );
    assert.ok(s.issues.length === 0, 'no tank left without welding');
    const tm01 = s.tanks.find((t) => t.code === 'TM01')!;
    assert.equal(tm01.source?.welding, 'weld');
    assert.ok(tm01.weld && tm01.weld.total > 300 && tm01.weld.total < 320, 'TM01 weld length (m)');
  });

  const old = xlsm("WEEK 2/Suivi D'Avancement PAP-W2.xlsm");
  test('old file without SUPERVISOR is read from the tank sheets', { skip: !old && 'PAP W2 not found' }, async () => {
    const s = await readProgressWorkbook(old!, 'test');
    assert.equal(s.code, 'PAP');
    assert.ok(s.tanks.length >= 45);
    assert.ok(
      s.tanks.every((t) => /^[A-Z]{2}\d{2}$/.test(t.code)),
      'only real tank codes (no total line)',
    );
  });
});
