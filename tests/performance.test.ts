/**
 * Phase 4 — planning, forecast, costs, productivity.
 *   rules of the shared core on hand-made cases, then the REAL server on a temporary database:
 *   TEST F  the figures of the Pilotage page (hours, costs) are the ones of the reports, computed once;
 *   rights  the hourly rates and the costs are seen only by the administrator and the managers.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { Activity, DailyReport, ReportSettings } from '../src/features/reports/types.ts';
import { startServer } from './server.ts';

const settings: ReportSettings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['08:00–12:00', '13:00–17:00'], cumulStart: 0 }],
  metiers: ["CHEF D'ATELIER", 'CONTREMAÎTRE', 'SOUDEUR', 'CHAUDRONNIER'],
  header: { affaire: '', projets: 'PAP', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};
const line = (id: string, p: Partial<Activity> = {}): Activity => ({
  id,
  lineId: id,
  projet: 'PAP',
  type: 'ACTIVITE',
  equipement: '5555-TB01 | SUMP TANK | M76AAR15',
  repere: '',
  activite: `Ligne ${id}`,
  phase: 'Phase Soudage',
  nbr: '2',
  mo: '',
  moList: ['SOUDEUR', 'CHAUDRONNIER'],
  unite: 'pcs',
  qte: '',
  avancement: 10,
  etat: 'auto',
  obs: '',
  depuis: '',
  ...p,
});
const report = (date: string, activities: Activity[]): DailyReport => {
  const r: DailyReport = {
    id: `khalid:${date}`,
    ownerId: 'khalid',
    date,
    header: settings.header,
    effectif: {},
    autoEffectif: true,
    activities,
    photos: [],
    next: {},
    problems: {},
    hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
    createdAt: 1,
    updatedAt: 1,
  };
  return { ...r, effectif: core.computeAutoEffectif(r, settings) };
};
const rates: core.CostSettings = { currency: 'MAD', rates: { SOUDEUR: 50, CHAUDRONNIER: 40, "CHEF D'ATELIER": 80 }, budgets: { PAP: 100000 } };

describe('planning and forecast (rules)', () => {
  test('planned share: straight line from the start to the end', () => {
    const p = { start: '2026-11-01', end: '2026-12-01' };
    assert.equal(core.plannedAt(p, '2026-10-15'), 0);
    assert.equal(core.plannedAt(p, '2026-11-16'), 0.5);
    assert.equal(core.plannedAt(p, '2026-12-20'), 1);
    assert.equal(core.plannedAt({ start: '2026-11-01' }, '2026-11-16'), null);
  });
  test('forecast at the pace of the last weeks; nil pace = no date; done = done', () => {
    const s = [
      { date: '2026-11-05', value: 0.2 },
      { date: '2026-11-12', value: 0.3 },
      { date: '2026-11-19', value: 0.4 },
    ];
    const f = core.forecast(s);
    assert.ok(Math.abs(f.perDay! - 0.1 / 7) < 1e-9);
    assert.equal(f.date, '2026-12-31'); // 60 % left at 10 points a week = 42 days after 19/11
    assert.equal(core.forecast([s[0], { date: '2026-11-12', value: 0.2 }]).date, null);
    assert.equal(core.forecast([{ date: '2026-11-12', value: 1 }]).done, true);
  });
  test('schedule status: late when the forecast ends more than a week after the plan', () => {
    const series = [
      { date: '2026-11-05', value: 0.2 },
      { date: '2026-11-12', value: 0.3 },
      { date: '2026-11-19', value: 0.4 },
    ];
    assert.equal(core.schedule({ start: '2026-10-01', end: '2026-12-10' }, series, '2026-11-20').status, 'en retard');
    assert.equal(core.schedule({ start: '2026-10-01', end: '2027-01-31' }, series, '2026-11-20').status, 'en avance');
    assert.equal(core.schedule(undefined, series, '2026-11-20').status, 'sans planning');
  });
  test('fabrication = mean of the stages followed', () => {
    const st = { cutting: 1, bevelling: null, bending: null, assembly: 0.5, welding: 0.5, ndt: 0, painting: 0 };
    assert.equal(core.fabricationOf(st), 0.4);
  });
});

describe('labour cost (rules)', () => {
  test('cost of a line = its workers × day hours × rate of their trade; trades without rate are reported', () => {
    const c = core.lineCost(line('a', { nbr: '3', moList: ['SOUDEUR', 'SOUDEUR', 'MEULEUR'] }), settings, rates);
    assert.equal(c.amount, 2 * 8 * 50);
    assert.equal(c.hours, 24);
    assert.equal(c.hoursWithoutRate, 8);
  });
  test('project cost = its effectif (chef + contremaître + workers) — the tanks never add up to more', () => {
    const r = report('2026-11-24', [line('a'), line('b', { equipement: '' })]);
    const project = core.projectDayCost(r, settings, rates, 'PAP');
    // effectif: 2 soudeurs, 2 chaudronniers, chef, contremaître (no rate) → 6 people × 8 h
    assert.equal(project.hours, 6 * 8);
    assert.equal(project.amount, 2 * 8 * 50 + 2 * 8 * 40 + 8 * 80);
    assert.equal(project.hoursWithoutRate, 8);
    const lines = r.activities.map((a) => core.lineCost(a, settings, rates).amount).reduce((s, x) => s + x, 0);
    assert.ok(lines <= project.amount);
  });
  test('estimate at completion from the spent cost and the progress', () => {
    assert.equal(core.estimateAtCompletion(5000, 0.5), 10000);
    assert.equal(core.estimateAtCompletion(5000, 0), null);
  });
});

describe('Pilotage through the real server', () => {
  let srv: Awaited<ReturnType<typeof startServer>>;
  before(async () => {
    srv = await startServer();
    const a = srv.admin;
    await a.req('PUT', '/kv/users', [{ id: 'khalid', name: 'KHALID', equipment: [{ group: 'PAP', items: [{ no: '5555-TB01', name: 'SUMP TANK', tag: 'M76AAR15' }] }] }]);
    await a.req('PUT', '/kv/reportSettings:khalid', settings);
    await a.req('PUT', '/kv/report:khalid:2026-11-24', report('2026-11-24', [line('a1', { nbr: '3', moList: ['SOUDEUR', 'SOUDEUR', 'CHAUDRONNIER'] })]));
    await a.req('PUT', '/kv/report:khalid:2026-11-25', report('2026-11-25', [line('a2')]));
    await a.req('PUT', '/kv/costSettings', rates);
    await a.req('PUT', '/kv/planning', {
      projects: { PAP: { start: '2026-11-01', end: '2027-02-28', hoursBudget: 1000 } },
      tanks: { 'PAP:5555-TB01:M76AAR15': { start: '2026-11-15', end: '2026-12-31', hoursBudget: 200 } },
    });
  });
  after(() => srv.stop());

  test('TEST F — hours and costs of the Pilotage page = the reports, computed once', async () => {
    const p = (await srv.admin.req<core.Performance & { seesCosts: boolean }>('GET', '/performance')).data;
    const pap = p.projects.find((x) => x.project === 'PAP')!;
    const reports = (await srv.admin.req<[string, DailyReport][]>('GET', '/kv?prefix=report%3Akhalid%3A')).data.map(([, r]) => r);
    const hours = reports.reduce((s, r) => s + core.dayHours(r, settings), 0);
    assert.equal(pap.hours, hours); // same as the Effectif & heures view
    assert.equal(pap.hoursBudget, 1000);
    assert.equal(
      pap.cost!.amount,
      reports.reduce((s, r) => s + core.projectDayCost(r, settings, rates, 'PAP').amount, 0),
    );
    assert.equal(pap.costBudget, 100000);
    const week = p.weeks.find((w) => w.project === 'PAP' && w.week === '2026-W48')!;
    assert.equal(week.hours, hours);
    const tb01 = p.tanks.find((t) => t.id === 'PAP:5555-TB01:M76AAR15')!;
    assert.equal(tb01.hours, (3 + 2) * 8);
    assert.equal(tb01.cost!.amount, (2 * 50 + 40) * 8 + (50 + 40) * 8);
    assert.equal(tb01.plan!.hoursBudget, 200);
    assert.equal(p.currency, 'MAD');
    assert.deepEqual(p.missingRates, ['CONTREMAÎTRE']);
  });

  test('rights — rates and costs only for the administrator and the managers', async () => {
    const user = await srv.account('chef.equipe', 'user', 'khalid');
    const manager = await srv.account('manager', 'manager', 'khalid');
    const u = (await user.req<core.Performance & { seesCosts: boolean }>('GET', '/performance')).data;
    assert.equal(u.seesCosts, false);
    assert.equal(u.currency, null);
    assert.ok(u.projects.every((x) => x.cost === null && x.costBudget === null && x.costAtCompletion === null));
    assert.ok(u.tanks.every((t) => t.cost === null && t.costPerKg === null));
    assert.equal(u.projects.find((x) => x.project === 'PAP')!.hours > 0, true); // hours stay visible
    assert.equal((await user.req('GET', '/kv/costSettings')).status, 403);
    const all = (await user.req<[string, unknown][]>('GET', '/kv')).data;
    assert.ok(!all.some(([k]) => k === 'costSettings'), 'not in the full listing either');
    const m = (await manager.req<core.Performance & { seesCosts: boolean }>('GET', '/performance')).data;
    assert.equal(m.seesCosts, true);
    assert.equal((await manager.req('GET', '/kv/costSettings')).status, 200);
  });

  test('changing a rate is in the history, with the previous value', async () => {
    const manager = await srv.account('manager2', 'manager', 'khalid', true);
    assert.equal((await manager.req('PUT', '/kv/costSettings', { ...rates, rates: { ...rates.rates, SOUDEUR: 55 } })).status, 200);
    const h = (await srv.admin.req<{ id: number; key: string; account_name: string }[]>('GET', '/audit?key=costSettings&days=1')).data;
    assert.equal(h[0].account_name, 'manager2');
    const e = (await srv.admin.req<{ before: core.CostSettings }>('GET', `/audit/${h[0].id}`)).data;
    assert.equal(e.before.rates.SOUDEUR, 50);
  });
});
