/**
 * Business rules of the shared core, on small hand-made cases (no database needed).
 * Each test states a rule agreed with the workshop; a failure means the rule changed.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { Activity, DailyReport, ReportSettings } from '../src/features/reports/types.ts';

const line = (p: Partial<Activity>): Activity => ({
  id: 'a1',
  lineId: 'L1',
  projet: 'PAP',
  type: 'ACTIVITE',
  equipement: '5555-TB01 | SUMP TANK | M76AAR15',
  repere: '',
  activite: 'Assemblage virole',
  nbr: '',
  mo: '',
  unite: 'pcs',
  qte: '',
  avancement: null,
  etat: 'auto',
  obs: '',
  depuis: '',
  ...p,
});
const report = (date: string, activities: Activity[], extra: Partial<DailyReport> = {}): DailyReport => ({
  id: `khalid:${date}`,
  ownerId: 'khalid',
  date,
  header: { affaire: '', projets: '', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  effectif: {},
  activities,
  photos: [],
  next: {},
  problems: {},
  hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const settings: ReportSettings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['08:00–12:00', '13:00–17:00'], cumulStart: 100 }],
  metiers: ["CHEF D'ATELIER", 'CONTREMAÎTRE', 'SOUDEUR', 'AIDE-SOUDEUR'],
  header: { affaire: '', projets: '', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};

describe('activity status', () => {
  test('100 % = TERMINÉ, > 0 = EN COURS, blocked wins, waiting items stay waiting', () => {
    assert.equal(core.statusOf(line({ avancement: 100 })), 'TERMINÉ');
    assert.equal(core.statusOf(line({ avancement: 40 })), 'EN COURS');
    assert.equal(core.statusOf(line({ avancement: 40, etat: 'BLOQUÉ' })), 'BLOQUÉ');
    assert.equal(core.statusOf(line({ obs: 'Bloqué : attente tôle' })), 'BLOQUÉ');
    assert.equal(core.statusOf(line({})), 'À RENSEIGNER');
    assert.equal(core.statusOf(line({ type: 'ATTENTE' })), 'EN ATTENTE');
    assert.equal(core.statusOf(line({ type: 'ATTENTE', obs: 'phase suivante' })), 'ATTENTE PHASE SUIVANTE');
  });
  test('a repère outside the parts list never blocks the line', () => {
    const obs = core.withFreeNote('', [{ rep: 'Z99', des: '', kg: 0, qty: 2, free: true }]);
    assert.equal(obs, 'Repère hors nomenclature : Z99 ×2');
    assert.equal(core.statusOf(line({ obs, avancement: 10 })), 'EN COURS');
  });
});

describe('trades and man-hours', () => {
  test('18 soudeurs + 2 aides are grouped, not 20 inputs', () => {
    const slots = core.moSlots(line({ nbr: '20', mo: '18 Soudeur + 2 Aide-soudeur' }), settings.metiers);
    assert.equal(slots.length, 20);
    assert.deepEqual(core.moGroups(slots), [
      { m: 'SOUDEUR', n: 18 },
      { m: 'AIDE-SOUDEUR', n: 2 },
    ]);
    assert.equal(core.moText(slots), '18 SOUDEUR + 2 AIDE-SOUDEUR');
  });
  test('automatic effectif: one person per trade + chef and contremaître when the project works', () => {
    const r = report('2026-11-26', [line({ nbr: '3', moList: ['SOUDEUR', 'SOUDEUR', 'AIDE-SOUDEUR'] })]);
    const e = core.computeAutoEffectif(r, settings);
    assert.deepEqual(e.SOUDEUR.PAP, [2, 2]);
    assert.deepEqual(e['AIDE-SOUDEUR'].PAP, [1, 1]);
    assert.deepEqual(e["CHEF D'ATELIER"].PAP, [1, 1]);
    assert.deepEqual(e['CONTREMAÎTRE'].PAP, [1, 1]);
    const withEff = { ...r, effectif: e };
    assert.equal(core.hoursOf(withEff, settings, 'PAP'), 5 * 4 + 5 * 4); // 5 people × (4 h + 4 h)
    assert.equal(core.cumulHours([withEff], settings, 'PAP', '2026-11-26'), 100 + 40); // starting cumulative hours + the day
  });
});

describe('repères and weight worked', () => {
  test('weight = unit weight × quantity, capped at the parts-list quantity', () => {
    const p = { rep: '1A', des: 'COURS PLAT', kg: 27367, qty: 27, qtyMax: 27 };
    assert.ok(Math.abs(core.withQty(p, 3).kg - 3040.78) < 0.01);
    assert.equal(core.withQty(p, 40).qty, 27);
    assert.equal(core.withQty(p, 0).qty, 1);
  });
  test('weight worked = weight × progress gained since the previous report (0 → 40 → 100 %)', () => {
    const pieces = [{ rep: '1A', des: '', kg: 6562.5 }];
    const d1 = report('2026-11-24', [line({ avancement: 40, pieces })]);
    const d2 = report('2026-11-25', [line({ id: 'a2', avancement: 100, pieces })]); // same lineId, new id (carried line)
    const w = core.workedAll([d2, d1]);
    assert.equal(w.get('2026-11-24')![0].worked, 2625);
    assert.equal(w.get('2026-11-25')![0].worked, 3937.5);
    assert.equal(w.get('2026-11-25')![0].from, 40);
  });
  test('progress going back never counts negative weight', () => {
    const pieces = [{ rep: '1A', des: '', kg: 1000 }];
    const w = core.workedAll([report('2026-11-24', [line({ avancement: 60, pieces })]), report('2026-11-25', [line({ avancement: 50, pieces })])]);
    assert.equal(w.get('2026-11-25')![0].worked, 0);
  });
});

describe('waiting items', () => {
  test('carried into the next report with the day count increased, photos follow', () => {
    const prev = report('2026-11-24', [line({ type: 'ATTENTE', depuis: '3 jours' })], {
      photos: [{ id: 'p1', activityId: 'a1', caption: '', width: 1, height: 1 }],
    });
    const { activities, photos } = core.carryWaiting(prev, '2026-11-26');
    assert.equal(activities[0].depuis, '5 jours');
    assert.equal(activities[0].lineId, 'L1');
    assert.equal(photos[0].id, 'p1'); // same stored image, not a copy
    assert.equal(photos[0].activityId, activities[0].id);
  });
  test('Démarrer turns it into an activity, Bloqué sends it back', () => {
    const started = core.startWaiting(line({ type: 'ATTENTE', obs: 'Bloqué' }));
    assert.equal(started.type, 'ACTIVITE');
    assert.equal(core.statusOf(started), 'EN COURS');
    assert.equal(core.blockActivity(started).type, 'ATTENTE');
  });
});

describe('fabrication progress', () => {
  const stages = (v: number | null) => Object.fromEntries(core.STAGES.map((s) => [s.key, v])) as Record<core.StageKey, number | null>;
  test('tank status from delivery and stages', () => {
    assert.equal(core.computeStatus({ stages: stages(1), delivered: 1 }), 'TERMINÉ');
    assert.equal(core.computeStatus({ stages: stages(1), delivered: 0.3 }), 'EN LIVRAISON');
    assert.equal(core.computeStatus({ stages: stages(0.1), delivered: 0 }), 'EN FABRICATION');
    assert.equal(core.computeStatus({ stages: stages(0), delivered: 0 }), 'NON DÉMARRÉ');
  });
  test('weighted by tank weight; a stage unknown for most of the weight is n.d. (null)', () => {
    const a = { weight: 300, stages: stages(1), delivered: 1 };
    const b = { weight: 100, stages: stages(0), delivered: 0 };
    assert.equal(core.weightedStage([a, b], 'delivered'), 0.75);
    assert.equal(core.weightedStage([{ ...a, stages: stages(null) }, b], 'welding'), null);
  });
});

describe('merging two versions of a report', () => {
  const base = report('2026-11-26', [line({ id: 'a', lineId: 'a', avancement: 10 }), line({ id: 'b', lineId: 'b', activite: 'Soudage' })]);
  test('changes on different lines and fields are all kept', () => {
    const mine = { ...base, activities: [{ ...base.activities[0], avancement: 50 }, base.activities[1], line({ id: 'c', lineId: 'c', activite: 'Nouvelle' })] };
    const theirs = { ...base, activities: [base.activities[0], { ...base.activities[1], obs: 'attente' }], hse: { ...base.hse, accidents: 1 } };
    const m = core.mergeReports(base, mine, theirs);
    assert.deepEqual(m.conflicts, []);
    assert.deepEqual(
      m.value.activities.map((a) => a.id),
      ['a', 'b', 'c'],
    );
    assert.equal(m.value.activities[0].avancement, 50);
    assert.equal(m.value.activities[1].obs, 'attente');
    assert.equal(m.value.hse.accidents, 1);
  });
  test('a line deleted on one side and untouched on the other is deleted; changed → kept and reported', () => {
    const mine = { ...base, activities: [base.activities[0]] }; // I delete b
    assert.deepEqual(
      core.mergeReports(base, mine, base).value.activities.map((a) => a.id),
      ['a'],
    );
    const theirs = { ...base, activities: [base.activities[0], { ...base.activities[1], avancement: 90 }] };
    const m = core.mergeReports(base, mine, theirs);
    assert.deepEqual(
      m.value.activities.map((a) => a.id),
      ['a', 'b'],
    );
    assert.equal(m.conflicts.length, 1);
  });
  test('same field changed differently: the version being saved wins, the conflict is reported', () => {
    const mine = { ...base, activities: [{ ...base.activities[0], avancement: 80 }, base.activities[1]] };
    const theirs = { ...base, activities: [{ ...base.activities[0], avancement: 70 }, base.activities[1]] };
    const m = core.mergeReports(base, mine, theirs);
    assert.equal(m.value.activities[0].avancement, 80);
    assert.equal(m.conflicts.length, 1);
  });
  test('summary of the changes for the history', () => {
    const after = { ...base, activities: [{ ...base.activities[0], avancement: 40 }, line({ id: 'c', lineId: 'c', activite: 'Peinture toit' })] };
    const c = core.reportChanges(base, after);
    assert.ok(c.some((x) => /avancement 10 → 40 %/.test(x)));
    assert.ok(c.some((x) => /ligne ajoutée « Peinture toit »/.test(x)));
    assert.ok(c.some((x) => /ligne supprimée « Soudage »/.test(x)));
  });
});

describe('monthly overview (4 weeks)', () => {
  const s = { ...settings };
  const eff = { SOUDEUR: { PAP: [2, 2] as [number, number] } };
  const l = (id: string, avancement: number) => line({ id, lineId: 'M1', avancement, pieces: [{ rep: '1A', des: '', kg: 1000 }] });
  const reports = [
    report('2026-11-02', [l('a', 40)], { effectif: eff }),
    report('2026-11-24', [l('b', 100)], { effectif: eff }),
    report('2026-10-26', [l('z', 10)], { effectif: eff }), // week 44: before the four weeks
  ];
  const snap = (week: string, deliveredT: number) => ({ code: 'PAP', week, deliveredT, tanks: [] }) as never;
  const m = core.monthOverview(reports, s, [snap('2026-W47', 100), snap('2026-W48', 130)], '2026-11-27');
  test('four weeks ending with the selected one', () => {
    assert.deepEqual(
      m.weeks.map((w) => w.week),
      [45, 46, 47, 48],
    );
    assert.equal(m.weeks[0].from, '2026-11-02');
    assert.equal(m.weeks[3].to, '2026-11-29');
  });
  test('totals: days, hours, a line over two weeks counts once, weight worked, delivered gain', () => {
    assert.equal(m.total.days, 2);
    assert.equal(m.total.hours, 2 * 16);
    assert.equal(m.total.activities, 1);
    assert.equal(m.total.done, 1);
    assert.equal(m.weeks[0].kg, 300); // 10 % → 40 % compared with the report of week 44
    assert.equal(m.total.kg, 900);
    assert.equal(m.weeks[3].deliveredT, 30);
    assert.equal(m.total.deliveredT, 30);
    assert.equal(m.weeks[1].deliveredT, null);
  });
});
