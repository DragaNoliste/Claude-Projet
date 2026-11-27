/**
 * NON-REGRESSION: the shared core (src/core) must give exactly the same results as the code of v2.6.0
 * (frozen copy in tests/reference), on every real report and every weekly snapshot of the database.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import * as ref from './reference/logic-2.6.0.ts';
import * as refProgress from './reference/parse-2.6.0.ts';
import { loadRealData, plain } from './helpers.ts';

const data = loadRealData();
const skip = !data || !data.spaces.length ? 'no database with reports (set CP_DB)' : false;

describe('core = v2.6.0 on the real reports', { skip }, () => {
  for (const sp of data?.spaces ?? []) {
    const { settings: s, reports } = sp;
    const acts = reports.flatMap((r) => r.activities);

    test(`${sp.id}: activity status, summary, trades (${acts.length} lines)`, () => {
      for (const a of acts) {
        assert.equal(core.statusOf(a), ref.statusOf(a), `statusOf ${a.id}`);
        assert.equal(core.isFilled(a), ref.isFilled(a));
        assert.equal(core.phaseText(a), ref.phaseText(a));
        assert.deepEqual(core.splitEquip(a.equipement), ref.splitEquip(a.equipement));
        const slots = core.moSlots(a, s.metiers);
        assert.deepEqual(slots, ref.moSlots(a, s.metiers), `moSlots ${a.id}`);
        assert.deepEqual(core.moGroups(slots), ref.moGroups(slots));
        assert.deepEqual(core.fromGroups(core.moGroups(slots)), ref.fromGroups(ref.moGroups(slots)));
        assert.equal(core.moText(slots), ref.moText(slots));
        assert.deepEqual(plain(core.startWaiting(a)), plain(ref.startWaiting(a)));
        assert.deepEqual(plain(core.blockActivity(a)), plain(ref.blockActivity(a)));
        for (const m of s.metiers) assert.equal(core.matchMetier(m.toLowerCase(), s.metiers), ref.matchMetier(m.toLowerCase(), s.metiers));
      }
      for (const r of reports) for (const p of s.reportProjects) assert.deepEqual(core.projectSummary(r, p), ref.projectSummary(r, p), `${r.date} ${p}`);
    });

    test(`${sp.id}: effectif and man-hours (${reports.length} reports)`, () => {
      for (const r of reports) {
        for (const p of s.effectifProjects) {
          assert.equal(core.hoursOf(r, s, p.name), ref.hoursOf(r, s, p.name), `hours ${r.date} ${p.name}`);
          assert.equal(core.peopleOf(r, p.name), ref.peopleOf(r, p.name));
          assert.equal(core.persons(r, p.name, 0), ref.persons(r, p.name, 0));
          assert.equal(core.persons(r, p.name, 1), ref.persons(r, p.name, 1));
          assert.equal(core.cumulHours(reports, s, p.name, r.date), ref.cumulHours(reports, s, p.name, r.date));
        }
        assert.equal(core.dayHours(r, s), ref.dayHours(r, s));
        assert.equal(core.dayPeople(r, s), ref.dayPeople(r, s));
        for (const m of s.metiers) {
          assert.equal(core.metierHours(r, s, m), ref.metierHours(r, s, m));
          assert.equal(core.metierPeople(r, m), ref.metierPeople(r, m));
        }
        assert.deepEqual(core.computeAutoEffectif(r, s), ref.computeAutoEffectif(r, s), `effectif ${r.date}`);
      }
      assert.deepEqual(core.emptyEffectif(s), ref.emptyEffectif(s));
    });

    test(`${sp.id}: repères weight and weight worked`, () => {
      for (const a of acts) {
        assert.equal(core.lineKg(a), ref.lineKg(a));
        assert.equal(core.piecesText(a), ref.piecesText(a));
        assert.equal(core.piecesQtyText(a), ref.piecesQtyText(a));
        assert.equal(core.piecesQty(a), ref.piecesQty(a));
        assert.equal(core.withFreeNote(a.obs, a.pieces ?? []), ref.withFreeNote(a.obs, a.pieces ?? []));
        for (const p of a.pieces ?? []) for (const n of [1, 2, 5, 1000]) assert.deepEqual(core.withQty(p, n), ref.withQty(p, n));
      }
      const mine = core.workedAll(reports);
      const theirs = ref.workedAll(reports);
      assert.deepEqual([...mine.keys()], [...theirs.keys()]);
      const strip = (m: Map<string, core.WorkedLine[]>) => [...m].map(([d, l]) => [d, l.map((x) => [x.a.id, x.kg, x.from, x.to, x.worked])]);
      assert.deepEqual(strip(mine), strip(theirs));
    });

    test(`${sp.id}: waiting items carried to the next report`, () => {
      for (let i = 1; i < reports.length; i++) {
        const a = core.carryWaiting(reports[i - 1], reports[i].date);
        const b = ref.carryWaiting(reports[i - 1], reports[i].date);
        // new ids are random: compare everything else, and that photos follow their line
        const shape = (w: typeof a) => ({
          acts: w.activities.map(({ id: _id, ...x }) => plain(x)),
          photos: w.photos.map((p) => ({ ...plain({ ...p, activityId: undefined }), line: w.activities.findIndex((x) => x.id === p.activityId) })),
        });
        assert.deepEqual(shape(a), shape(b), reports[i].date);
      }
    });

    test(`${sp.id}: dates and weeks`, () => {
      for (const r of reports) {
        const d = r.date;
        for (const f of ['mondayOf', 'isoWeek', 'frShort', 'frLong', 'frDate', 'sheetName'] as const) assert.equal(core[f](d), ref[f](d), `${f} ${d}`);
        for (const n of [-8, -1, 0, 1, 6, 40]) assert.equal(core.addDays(d, n), ref.addDays(d, n));
        assert.equal(core.toISO(core.fromISO(d)), ref.toISO(ref.fromISO(d)));
        assert.deepEqual(core.weekDays(core.mondayOf(d)), ref.weekDays(ref.mondayOf(d)));
        assert.deepEqual(core.isoWeekOf(d), refProgress.isoWeekOf(d));
      }
    });
  }
});

describe('core = v2.6.0 on the weekly snapshots', { skip: !data?.snapshots.length ? 'no progress snapshot' : false }, () => {
  test('tank status, weighted stages, week labels', () => {
    const snaps = data!.snapshots;
    const keys = [...core.STAGES.map((s) => s.key), 'delivered' as const];
    for (const s of snaps) {
      for (const t of s.tanks) assert.equal(core.computeStatus(t), refProgress.computeStatus(t), `${s.code} ${t.code}`);
      for (const k of keys) assert.equal(core.weightedStage(s.tanks, k), refProgress.weightedStage(s.tanks, k), `${s.code} ${s.week} ${k}`);
      assert.equal(core.weekLabel(s.week), refProgress.weekLabel(s.week));
    }
    const all = snaps.flatMap((s) => s.tanks);
    for (const k of keys) assert.equal(core.weightedStage(all, k), refProgress.weightedStage(all, k));
    assert.deepEqual(core.STATUS_ORDER, refProgress.STATUS_ORDER);
    assert.deepEqual(
      core.STAGES.map((s) => [s.key, s.label, String(s.src)]),
      refProgress.STAGES.map((s) => [s.key, s.label, String(s.src)]),
    );
  });
});
