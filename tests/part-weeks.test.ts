/**
 * Weekly close, week-against-week comparison and monthly total of the part-by-part progress (src/core/partweeks.ts).
 * In-memory store only.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { PartLine, TankPartsDoc } from '../src/core/index.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const part = (id: string, kg: number): PartLine => ({ id, rep: id.toUpperCase(), des: '', section: 'Shell', qty: 1, kg, stages: core.emptyStages(), delivered: 0 });
const tank = (code: string, kgs: number[]): TankPartsDoc => ({ v: 1, project: 'PAP', code, clientTag: '', name: `Tank ${code}`, group: 'G', drawing: '', parts: kgs.map((k, i) => part(`p${i}`, k)) });
const store = () => createCloudStore(memory().backend, { workspace: 'w', user: 'u', canWrite: true, space: () => null });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

describe('weeks and months', () => {
  test('ISO week of a date and monday of a week', () => {
    assert.equal(core.weekOfDate('2026-11-30'), '2026-W49');
    assert.equal(core.weekOfDate('2027-01-01'), '2026-W53');
    assert.equal(core.weekMonday('2026-W48'), '2026-11-23');
    assert.equal(core.weekMonday('2026-W01'), '2025-12-29');
    assert.ok(core.isWeekId('2026-W48') && !core.isWeekId('2026-W54') && !core.isWeekId('W48'));
  });
  test('a week counts in the month of its Thursday', () => {
    assert.equal(core.monthOfWeek('2026-W48'), '2026-11'); // Thursday 26 November
    assert.equal(core.monthOfWeek('2026-W49'), '2026-12'); // Monday 30 November, Thursday 3 December
    assert.equal(core.monthOfWeek('2026-W01'), '2026-01'); // Thursday 1 January 2026
  });
});

describe('closing a week', () => {
  test('freezes the figures with the weights of that week, later changes do not rewrite it', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('A', [100]), tank('B', [300])]);
    await core.updateTank(kv, 'PAP', 'A', (p) => ({ ok: true, parts: core.setStage(p, ['p0'], 'welding', 1) }));
    const r = await core.closeWeek(kv, 'PAP', '2026-W48', 'Khalid', { now: new Date('2026-11-28T10:00:00Z') });
    assert.ok(r.ok);
    if (!r.ok) return;
    near(r.snapshot.total.fabrication, (100 * 0.45) / 400);
    assert.equal(r.snapshot.closedBy, 'Khalid');
    // progress and weights change afterwards
    await core.updateTank(kv, 'PAP', 'B', (p) => ({ ok: true, parts: core.setSectionStage(p, 'Shell', 'cutting', 1) }));
    await core.saveWeights(kv, 'PAP', { cutting: 100, bevelling: 0, bending: 0, assembly: 0, welding: 0, ndt: 0, painting: 0 });
    const frozen = (await core.listWeeks(kv, 'PAP'))[0];
    near(frozen.total.fabrication, (100 * 0.45) / 400);
    assert.deepEqual(frozen.weights, core.DEFAULT_STAGE_WEIGHTS);
  });
  test('a closed week is refused a second time unless replaced on purpose; bad week and empty project refused', async () => {
    const kv = store();
    assert.ok(!(await core.closeWeek(kv, 'PAP', '2026-W48', 'x')).ok); // nothing to close yet
    await core.seedTanks(kv, [tank('A', [10])]);
    assert.ok((await core.closeWeek(kv, 'PAP', '2026-W48', 'x')).ok);
    const again = await core.closeWeek(kv, 'PAP', '2026-W48', 'x');
    assert.ok(!again.ok && /déjà clôturée/.test(again.error));
    assert.ok((await core.closeWeek(kv, 'PAP', '2026-W48', 'x', { replace: true })).ok);
    assert.ok(!(await core.closeWeek(kv, 'PAP', 'W48', 'x')).ok);
    assert.equal((await core.listWeeks(kv, 'PAP')).length, 1);
    assert.equal((await core.listWeeks(kv, 'SMP')).length, 0);
  });
});

describe('comparison and month', () => {
  const closeAfter = async (kv: ReturnType<typeof store>, week: string, edit?: () => Promise<unknown>) => {
    await edit?.();
    const r = await core.closeWeek(kv, 'PAP', week, 'x');
    assert.ok(r.ok);
  };
  test('two weeks: change per tank, total and stage; a tank added in between counts from 0', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('A', [100]), tank('B', [100])]);
    await closeAfter(kv, '2026-W47');
    await closeAfter(kv, '2026-W48', async () => {
      await core.updateTank(kv, 'PAP', 'A', (p) => ({ ok: true, parts: core.setSectionStage(p, 'Shell', 'welding', 1) }));
      await core.seedTanks(kv, [tank('C', [200])]);
    });
    const [w47, w48] = await core.listWeeks(kv, 'PAP');
    const c = core.compareWeeks(w47, w48);
    assert.ok(c.sameWeights);
    near(c.total.fabricatedKg, 100 * 0.45);
    near(c.total.kg, 200);
    const a = c.tanks.find((t) => t.code === 'A')!;
    near(a.fabrication, 0.45);
    const added = c.tanks.find((t) => t.code === 'C')!;
    assert.equal(added.from, null);
    near(c.stages.welding!, (100 * 1) / 400 - 0);
  });
  test('different weights between the weeks are flagged', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('A', [10])]);
    await closeAfter(kv, '2026-W47');
    await core.saveWeights(kv, 'PAP', { cutting: 50, bevelling: 0, bending: 0, assembly: 0, welding: 50, ndt: 0, painting: 0 });
    await closeAfter(kv, '2026-W48');
    const [a, b] = await core.listWeeks(kv, 'PAP');
    assert.equal(core.compareWeeks(a, b).sameWeights, false);
  });
  test('monthly total: last closed week of the month minus the last one before it', async () => {
    const kv = store();
    await core.seedTanks(kv, [tank('A', [100])]);
    const set = (v: number) => () => core.updateTank(kv, 'PAP', 'A', (p) => ({ ok: true, parts: core.setSectionStage(p, 'Shell', 'welding', v) }));
    await closeAfter(kv, '2026-W44', set(0.2)); // October
    await closeAfter(kv, '2026-W47', set(0.4)); // November
    await closeAfter(kv, '2026-W48', set(0.6)); // November (last)
    await closeAfter(kv, '2026-W49', set(1)); // December (Thursday 3 December)
    const m = core.monthlyProgress(await core.listWeeks(kv, 'PAP'));
    assert.deepEqual(m.map((x) => x.month), ['2026-10', '2026-11', '2026-12']);
    assert.equal(m[0].fabrication, null); // first month with data: no earlier week to compare to
    assert.deepEqual(m[1].weeks, ['2026-W47', '2026-W48']);
    near(m[1].fabrication!, (0.6 - 0.2) * 0.45); // end W48 minus end of October (W44)
    near(m[2].fabrication!, (1 - 0.6) * 0.45);
    near(m[1].fabricatedKg!, 100 * (0.6 - 0.2) * 0.45);
  });
});

describe('manager dashboard figures', () => {
  const snap = (week: string, fab: number, del: number, weights = core.DEFAULT_STAGE_WEIGHTS): core.WeekSnapshot => ({
    v: 1,
    project: 'P',
    week,
    closedAt: '2026-01-01T00:00:00.000Z',
    closedBy: 'x',
    weights,
    tanks: [],
    total: { parts: 1, kg: 1000, fabrication: fab, delivered: del, fabricatedKg: fab * 1000, deliveredKg: del * 1000, stages: { cutting: fab, bevelling: fab, bending: fab, assembly: fab, welding: fab, ndt: fab, painting: fab } } as core.WeekSnapshot['total'],
  });
  test('weeklySeries: first week has no gain, later ones do, a weight change is flagged', () => {
    const s = core.weeklySeries([snap('2026-W03', 0.4, 0.1), snap('2026-W01', 0.2, 0), snap('2026-W02', 0.3, 0.05, { ...core.DEFAULT_STAGE_WEIGHTS, welding: 40, ndt: 10 })]);
    assert.deepEqual(s.map((p) => p.week), ['2026-W01', '2026-W02', '2026-W03']);
    assert.equal(s[0].gain, null);
    assert.ok(Math.abs((s[1].gain as number) - 0.1) < 1e-9);
    assert.equal(s[1].comparable, false);
    assert.equal(s[2].comparable, false);
  });
  test('stageRows: share and change since the previous week', () => {
    const rows = core.stageRows(snap('2026-W02', 0.5, 0), snap('2026-W01', 0.3, 0));
    assert.ok(Math.abs((rows[0].gain as number) - 0.2) < 1e-9);
    assert.equal(core.stageRows(snap('2026-W02', 0.5, 0), null)[0].gain, null);
  });
  test('paceForecast: average of the last months, nothing when there is no pace or it is finished', () => {
    const m = (fabrication: number | null) => ({ fabrication }) as core.MonthProgress;
    const f = core.paceForecast([m(null), m(0.1), m(0.2)], 0.7);
    assert.ok(Math.abs((f.perMonth as number) - 0.15) < 1e-9);
    assert.ok(Math.abs((f.monthsLeft as number) - 2) < 1e-9);
    assert.equal(core.paceForecast([m(null)], 0.2).perMonth, null);
    assert.equal(core.paceForecast([m(0.1)], 1).monthsLeft, null);
  });
});
