/**
 * Schedule core (src/core/schedule.ts, calendar.ts): critical path, floats, links with lag, calendar and holidays,
 * loops, baseline, data date, confirmation. Hand-made small cases; a failure means a scheduling rule changed.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { Activity, ScheduleDoc } from '../src/core/index.ts';

// 2026-12-07 is a Monday. Default calendar: Monday to Saturday.
const act = (id: string, duration: number, deps: Activity['deps'] = [], extra: Partial<Activity> = {}): Activity => ({ id, code: id, name: id, tank: 'T', duration, deps, crew: 2, ...extra });
const doc = (activities: Activity[], extra: Partial<ScheduleDoc> = {}): ScheduleDoc => ({ v: 1, project: 'P', calendar: { ...core.DEFAULT_CALENDAR }, projectStart: '2026-12-07', activities, log: [], ...extra });
const run = (d: ScheduleDoc, o?: core.ComputeOptions) => {
  const r = core.computeSchedule(d, o);
  assert.ok(r.ok, r.ok ? '' : r.error);
  return r as Extract<core.ScheduleResult, { ok: true }>;
};
const FS = (from: string, lag = 0) => ({ from, type: 'FS' as const, lag });

describe('working calendar', () => {
  test('Monday to Saturday by default: Sunday is skipped', () => {
    assert.equal(core.addWorkdays(core.DEFAULT_CALENDAR, '2026-12-12', 1), '2026-12-14'); // Saturday + 1 = Monday
    assert.equal(core.isWorkday(core.DEFAULT_CALENDAR, '2026-12-13'), false);
  });
  test('a holiday is skipped, a day off counts as the next working day', () => {
    const cal = { workDays: [1, 2, 3, 4, 5, 6], holidays: ['2026-12-08'] };
    assert.equal(core.addWorkdays(cal, '2026-12-07', 1), '2026-12-09');
    assert.equal(core.nextWorkday(cal, '2026-12-08'), '2026-12-09');
    assert.equal(core.workdaysBetween(cal, '2026-12-07', '2026-12-09'), 1);
  });
  test('an empty or broken calendar falls back to the default', () => {
    assert.deepEqual(core.cleanCalendar({ workDays: [], holidays: ['not a date'] }), { workDays: [1, 2, 3, 4, 5, 6], holidays: [] });
  });
});

describe('critical path', () => {
  test('finish-to-start chain: dates, critical, no float', () => {
    const r = run(doc([act('A', 3), act('B', 2, [FS('A')])]));
    assert.equal(r.byId.get('A')!.start, '2026-12-07');
    assert.equal(r.byId.get('A')!.finish, '2026-12-09');
    assert.equal(r.byId.get('B')!.start, '2026-12-10');
    assert.equal(r.byId.get('B')!.finish, '2026-12-11');
    assert.equal(r.finish, '2026-12-11');
    assert.ok(r.rows.every((x) => x.critical && x.totalFloat === 0));
  });
  test('a parallel shorter branch has total and free float', () => {
    const r = run(doc([act('A', 5), act('B', 2), act('C', 1, [FS('A'), FS('B')])]));
    const b = r.byId.get('B')!;
    assert.equal(b.totalFloat, 3);
    assert.equal(b.freeFloat, 3);
    assert.equal(b.critical, false);
    assert.equal(r.byId.get('A')!.critical, true);
    assert.equal(r.byId.get('C')!.start, '2026-12-12');
  });
  test('lag (working days) and lead', () => {
    const r = run(doc([act('A', 2), act('B', 2, [FS('A', 2)]), act('C', 2, [FS('A', -1)])]));
    assert.equal(r.byId.get('B')!.start, '2026-12-11'); // A ends Tue 8, +1 +2 working days
    assert.equal(r.byId.get('C')!.start, '2026-12-08'); // overlaps the last day of A
  });
  test('start-to-start, finish-to-finish, start-to-finish', () => {
    const ss = run(doc([act('A', 4), act('B', 2, [{ from: 'A', type: 'SS', lag: 1 }])]));
    assert.equal(ss.byId.get('B')!.start, '2026-12-08');
    const ff = run(doc([act('A', 4), act('B', 2, [{ from: 'A', type: 'FF', lag: 0 }])]));
    assert.equal(ff.byId.get('B')!.finish, ff.byId.get('A')!.finish);
    assert.equal(ff.byId.get('B')!.start, '2026-12-09');
    const sf = run(doc([act('A', 4, [], { startNoEarlier: '2026-12-14' }), act('B', 2, [{ from: 'A', type: 'SF', lag: 0 }])]));
    assert.equal(sf.byId.get('B')!.finish, sf.byId.get('A')!.start);
  });
  test('a milestone has no duration and follows its predecessor', () => {
    const r = run(doc([act('A', 3), act('M', 0, [FS('A')], { milestone: true })]));
    const m = r.byId.get('M')!;
    assert.equal(m.start, m.finish);
    assert.equal(m.start, '2026-12-09');
  });
  test('a start-no-earlier constraint pushes the activity', () => {
    const r = run(doc([act('A', 2, [], { startNoEarlier: '2026-12-10' })]));
    assert.equal(r.byId.get('A')!.start, '2026-12-10');
  });
  test('a holiday lengthens the chain', () => {
    const r = run(doc([act('A', 3)], { calendar: { workDays: [1, 2, 3, 4, 5, 6], holidays: ['2026-12-08'] } }));
    assert.equal(r.finish, '2026-12-10');
  });
});

describe('dependency loops and bad links', () => {
  test('a loop gives a clear message and no crash', () => {
    const r = core.computeSchedule(doc([act('A', 1, [FS('C')]), act('B', 1, [FS('A')]), act('C', 1, [FS('B')])]));
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.match(r.error, /Boucle de dépendances/);
      assert.ok(r.cycle.length >= 3);
    }
  });
  test('an unknown predecessor or a self link is ignored with a warning', () => {
    const r = run(doc([act('A', 2, [FS('ZZ'), FS('A')])]));
    assert.equal(r.warnings.length, 2);
    assert.equal(r.finish, '2026-12-08');
  });
  test('duplicate ids are refused', () => {
    assert.equal(core.computeSchedule(doc([act('A', 1), act('A', 1)])).ok, false);
  });
  test('an empty schedule is fine', () => {
    assert.equal(run(doc([])).rows.length, 0);
  });
});

describe('progress, data date and reschedule', () => {
  test('stage-linked progress wins over the manual one, and the real dates are kept', () => {
    const a = act('A', 4, [], { stage: 'welding', progress: 0.1 });
    const r = run(doc([a]), { auto: { A: 0.6 } });
    assert.equal(r.byId.get('A')!.progress, 0.6);
    assert.equal(r.byId.get('A')!.auto, true);
    assert.equal(run(doc([{ ...a, stage: undefined }]), { auto: { A: 0.6 } }).byId.get('A')!.progress, 0.1);
  });
  test('autoProgress reads the stage share of the tank (and the delivered share)', () => {
    const d = doc([act('A', 1, [], { stage: 'welding' }), act('B', 1, [], { stage: 'delivery' }), act('C', 1)]);
    const out = core.autoProgress(d, () => ({ stages: { welding: 0.45 }, delivered: 0.2 }));
    assert.deepEqual(out, { A: 0.45, B: 0.2 });
  });
  test('an activity that should have started moves to the data date; the successors follow', () => {
    const r = run(doc([act('A', 2), act('B', 2, [FS('A')])]), { dataDate: '2026-12-14' });
    assert.equal(r.byId.get('A')!.start, '2026-12-14');
    assert.equal(r.byId.get('A')!.status, 'late');
    assert.equal(r.byId.get('B')!.start, '2026-12-16');
  });
  test('started and behind: the remaining work runs from the data date', () => {
    const a = act('A', 4, [], { actualStart: '2026-12-07', progress: 0.25 });
    const r = run(doc([a]), { dataDate: '2026-12-14' });
    assert.equal(r.byId.get('A')!.start, '2026-12-07');
    assert.equal(r.byId.get('A')!.finish, '2026-12-16'); // 3 working days left from Monday the 14th
    assert.equal(r.byId.get('A')!.status, 'doing');
  });
  test('a finished activity keeps its actual dates and is not critical', () => {
    const r = run(doc([act('A', 3, [], { actualStart: '2026-12-07', actualFinish: '2026-12-08' }), act('B', 1, [FS('A')])]));
    assert.equal(r.byId.get('A')!.finish, '2026-12-08');
    assert.equal(r.byId.get('A')!.status, 'done');
    assert.equal(r.byId.get('A')!.critical, false);
    assert.equal(r.byId.get('B')!.start, '2026-12-09');
  });
});

describe('baseline and delays', () => {
  test('the baseline freezes the dates; a later change shows as a slip', () => {
    const d0 = doc([act('A', 3), act('B', 2, [FS('A')])], { contractEnd: '2026-12-11' });
    const r0 = run(d0);
    const saved = core.saveBaseline(d0, r0.rows, 'Chef', '2026-12-01T10:00:00Z');
    assert.equal(saved.baseline!.dates.B.finish, '2026-12-11');
    assert.equal(saved.log.length, 1);
    const later = { ...saved, activities: saved.activities.map((a) => (a.id === 'A' ? { ...a, duration: 5 } : a)) };
    const r1 = run(later);
    assert.equal(r1.byId.get('B')!.slip, 2);
    assert.equal(r1.delayToBaseline, 2);
    assert.equal(r1.byId.get('B')!.baseFinish, '2026-12-11');
  });
  test('delay against the contract date, in calendar days', () => {
    const r = run(doc([act('A', 3)], { contractEnd: '2026-12-07' }));
    assert.equal(r.delayToContract, 2);
    assert.equal(run(doc([act('A', 3)], { contractEnd: '2026-12-20' })).delayToContract, -11);
  });
});

describe('confirmation', () => {
  const base = doc([act('A', 3, [], { progress: 0.1 })]);
  test('a declaration by an operator waits to be confirmed; the claim keeps the previous values', () => {
    const r = core.declareProgress(base, 'A', { actualStart: '2026-12-07', progress: 0.3 }, 'Ali', '2026-12-08T08:00:00Z', false);
    assert.ok(r.ok);
    if (!r.ok) return;
    const a = r.doc.activities[0];
    assert.equal(a.confirm!.state, 'pending');
    assert.equal(a.actualStart, '2026-12-07');
    assert.equal(a.confirm!.claim!.before.progress, 0.1);
    assert.equal(core.pendingConfirmations(r.doc).length, 1);
    assert.match(r.doc.log[0].what, /à confirmer/);
  });
  test('a manager is confirmed at once', () => {
    const r = core.declareProgress(base, 'A', { actualStart: '2026-12-07' }, 'Chef', 'x', true);
    assert.ok(r.ok && r.doc.activities[0].confirm!.state === 'confirmed' && core.pendingConfirmations(r.doc).length === 0);
  });
  test('confirm, and reject (previous values back, reason kept, who and when logged)', () => {
    const d = (core.declareProgress(base, 'A', { actualStart: '2026-12-07', actualFinish: '2026-12-09' }, 'Ali', 'x', false) as { doc: ScheduleDoc }).doc;
    const ok = core.decideConfirmation(d, 'A', 'confirm', 'Chef', 'y');
    assert.ok(ok.ok && ok.doc.activities[0].confirm!.state === 'confirmed' && ok.doc.activities[0].actualFinish === '2026-12-09');
    const no = core.decideConfirmation(d, 'A', 'reject', 'Chef', 'y', 'pas terminé');
    assert.ok(no.ok);
    if (no.ok) {
      const a = no.doc.activities[0];
      assert.equal(a.actualStart, undefined);
      assert.equal(a.actualFinish, undefined);
      assert.equal(a.progress, 0.1);
      assert.equal(a.confirm!.state, 'rejected');
      assert.equal(a.confirm!.reason, 'pas terminé');
      assert.match(no.doc.log.at(-1)!.what, /rejeté.*Ali/);
    }
    assert.equal(core.decideConfirmation(base, 'A', 'confirm', 'Chef', 'y').ok, false); // nothing pending
  });
  test('invalid declarations are refused', () => {
    assert.equal(core.declareProgress(base, 'A', { actualStart: '2026-12-09', actualFinish: '2026-12-07' }, 'a', 'x', true).ok, false);
    assert.equal(core.declareProgress(base, 'A', { actualFinish: '2026-12-07' }, 'a', 'x', true).ok, false);
    assert.equal(core.declareProgress(base, 'A', { progress: 1.5 }, 'a', 'x', true).ok, false);
    assert.equal(core.declareProgress(base, 'ZZ', { progress: 0.5 }, 'a', 'x', true).ok, false);
  });
  test('declaring the same values again changes nothing', () => {
    const r = core.declareProgress(base, 'A', { progress: 0.1 }, 'Ali', 'x', false);
    assert.ok(r.ok && r.doc === base);
  });
});

describe('default model, curves, histogram, validation', () => {
  const tanks = [{ code: 'T1', name: 'Tank 1', kg: 20000 }, { code: 'T2', name: 'Tank 2', kg: 5000 }];
  test('eight linked workshop activities per tank, scaled by weight, no loop', () => {
    const d = core.defaultSchedule('P', tanks, '2026-12-07');
    assert.equal(d.activities.length, 16);
    const r = run(d);
    const t1 = d.activities.filter((a) => a.tank === 'T1');
    const t2 = d.activities.filter((a) => a.tank === 'T2');
    assert.ok(t1.reduce((s, a) => s + a.duration, 0) > t2.reduce((s, a) => s + a.duration, 0));
    assert.equal(t1[0].stage, 'cutting');
    assert.equal(t1[7].stage, 'delivery');
    assert.equal(r.byId.get(t1[7].id)!.critical, true);
  });
  test('planned curve: 0 before, 1 after, rising between', () => {
    const d = doc([act('A', 4), act('B', 4, [FS('A')])]);
    const r = run(d);
    const c = core.plannedCurve(d, r.rows, ['2026-12-01', '2026-12-10', '2026-12-30']);
    assert.equal(c[0], 0);
    assert.ok(c[1] > 0.4 && c[1] < 0.9);
    assert.equal(c[2], 1);
  });
  test('planned crew per working day', () => {
    const d = doc([act('A', 2, [], { crew: 3 }), act('B', 2, [], { crew: 4 })]);
    const h = core.plannedCrew(d, run(d).rows, '2026-12-07', '2026-12-09');
    assert.deepEqual(h, [{ date: '2026-12-07', crew: 7 }, { date: '2026-12-08', crew: 7 }, { date: '2026-12-09', crew: 0 }]);
  });
  test('overall progress is weighted by duration × crew', () => {
    const d = doc([act('A', 2, [], { crew: 1, progress: 1 }), act('B', 6, [], { crew: 1, progress: 0 })]);
    assert.equal(core.overallProgress(d, run(d).rows), 0.25);
  });
  test('dragging a bar sets the earliest start on a working day', () => {
    const moved = core.moveActivity(doc([act('A', 2)]), 'A', '2026-12-13', 'Chef', 'x'); // a Sunday
    assert.equal(moved.activities[0].startNoEarlier, '2026-12-14');
    assert.equal(run(moved).byId.get('A')!.start, '2026-12-14');
  });
  test('sanitize: keeps good data, drops bad links and dates, refuses garbage', () => {
    const d = core.defaultSchedule('P', tanks, '2026-12-07');
    const dirty = { ...d, contractEnd: 'soon', activities: [{ ...d.activities[0], deps: [{ from: 'x', type: 'ZZ', lag: 0 }], startNoEarlier: 'tomorrow', duration: -4 }, ...d.activities.slice(1)] };
    const r = core.sanitizeSchedule(dirty, 'P');
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.doc.contractEnd, undefined);
      assert.equal(r.doc.activities[0].deps.length, 0);
      assert.equal(r.doc.activities[0].startNoEarlier, undefined);
      assert.equal(r.doc.activities[0].duration, 0);
    }
    assert.equal(core.sanitizeSchedule(null, 'P').ok, false);
    assert.equal(core.sanitizeSchedule({ ...d, projectStart: 'x' }, 'P').ok, false);
    assert.equal(core.sanitizeSchedule({ ...d, activities: [d.activities[0], d.activities[0]] }, 'P').ok, false);
  });
});
