/**
 * Phase 1 - data integrity: the reconciliation rules (read-only) on hand-made cases.
 *   equipment Excel vs part-by-part, man-hours (copied day, stale automatic effectif), cost readiness, dates.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { Activity, DailyReport, ReportSettings } from '../src/features/reports/types.ts';

const side = (code: string, name: string, tonnes: number) => ({ code, name, tonnes });

describe('equipment reconciliation', () => {
  const excel = [side('TA01', 'Gypsum 01', 8.8), side('TA02', 'Gypsum 02', 8.8), side('TA03', 'Gypsum 03', 8.8), side('TG01', 'Product Acid', 58.9)];
  const parts = [side('V-55TA01', 'Gypsum 01', 8.8), side('V-55TA02', 'Gypsum 02', 8.8), side('V-55TA02', 'Gypsum 03', 8.8), side('V-55TE01', 'Product Acid', 59.1), side('55TH02', 'FSA', 198.4)];
  const r = core.reconcileEquipment(excel, parts);

  test('the key is the last 4 letters/digits, so "V-55TA01" and "TA01" pair up', () => {
    assert.equal(core.equipmentKey('V-55TA01'), 'TA01');
    assert.equal(core.equipmentKey('ta01'), 'TA01');
  });
  test('totals and gap', () => {
    assert.equal(r.excel.count, 4);
    assert.equal(r.parts.count, 5);
    assert.equal(r.gap.count, 1);
    assert.ok(Math.abs(r.gap.tonnes - (parts.reduce((t, x) => t + x.tonnes, 0) - excel.reduce((t, x) => t + x.tonnes, 0))) < 1e-9);
  });
  test('the explained tonnes always add up to the gap', () => {
    assert.ok(Math.abs(r.explained.totalT - r.gap.tonnes) < 1e-9);
  });
  test('a tag used twice is reported, never merged', () => {
    assert.deepEqual(r.duplicateKeys.map((d) => `${d.side}:${d.key}`), ['parts:TA02']);
    assert.equal(r.matched.length, 2 + 0); // TA01 and one TA02; the second TA02 stays on its own
    assert.equal(r.onlyParts.length, 3); // second TA02, TE01, TH02
    assert.equal(r.onlyExcel.length, 2); // TA03, TG01
  });
  test('nothing in the inputs is changed', () => {
    assert.equal(excel.length, 4);
    assert.equal(parts[2].code, 'V-55TA02');
  });
});

const settings: ReportSettings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['08:00–12:00', '13:00–17:00'], cumulStart: 0 }],
  metiers: ["CHEF D'ATELIER", 'CONTREMAÎTRE', 'SOUDEUR', 'CHAUDRONNIER'],
  header: { affaire: '', projets: 'PAP', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};
const act = (id: string, moList = ['SOUDEUR', 'CHAUDRONNIER']): Activity => ({
  id, lineId: id, projet: 'PAP', type: 'ACTIVITE', equipement: '5555-TB01', repere: '', activite: `Ligne ${id}`, phase: 'Phase Soudage',
  nbr: String(moList.length), mo: '', moList, unite: 'pcs', qte: '', avancement: 10, etat: 'auto', obs: '', depuis: '',
});
const rep = (date: string, activities: Activity[], auto = true): DailyReport => {
  const r: DailyReport = {
    id: `khalid:${date}`, ownerId: 'khalid', date, header: settings.header, effectif: {}, autoEffectif: auto, activities, photos: [], next: {}, problems: {},
    hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' }, createdAt: 1, updatedAt: 1,
  };
  return { ...r, effectif: core.computeAutoEffectif(r, settings) };
};
const inp = (r: DailyReport) => ({ space: 'khalid', report: r, settings });

describe('man-hours reconciliation', () => {
  test('a day copied from the previous one is detected and counted once in "without duplicates"', () => {
    const a = rep('2026-11-02', [act('a')]);
    const b = { ...rep('2026-11-03', [act('a')]) }; // same activities, same effectif
    const h = core.reconcileHours([inp(a), inp(b)]);
    assert.equal(h.reports[1].duplicateOf, '2026-11-02');
    assert.equal(h.total.hours, h.reports[0].hours * 2);
    assert.equal(h.total.hoursWithoutDuplicates, h.reports[0].hours);
  });
  test('two different days are not duplicates', () => {
    const h = core.reconcileHours([inp(rep('2026-11-02', [act('a')])), inp(rep('2026-11-03', [act('b')]))]);
    assert.ok(h.reports.every((r) => !r.duplicateOf));
  });
  test('an empty day is never called a duplicate', () => {
    const h = core.reconcileHours([inp(rep('2026-11-02', [])), inp(rep('2026-11-03', []))]);
    assert.ok(h.reports.every((r) => !r.duplicateOf));
  });
  test('an automatic report whose stored effectif differs from its activities is flagged stale', () => {
    const r = rep('2026-11-04', [act('a')]);
    const stale: DailyReport = { ...r, effectif: { ...r.effectif, SOUDEUR: { PAP: [9, 9] } } };
    const h = core.reconcileHours([inp(r), inp(stale)]);
    assert.equal(h.reports.find((x) => x.date === '2026-11-04' && !x.stale) !== undefined, true);
    assert.equal(core.reconcileHours([inp(stale)]).reports[0].stale, true);
    assert.equal(core.reconcileHours([inp(r)]).reports[0].stale, false);
  });
  test('a manual report (autoEffectif false) is never stale', () => {
    const r = rep('2026-11-04', [act('a')], false);
    const manual: DailyReport = { ...r, effectif: { SOUDEUR: { PAP: [9, 9] } } };
    assert.equal(core.reconcileHours([inp(manual)]).reports[0].stale, false);
  });
  test('weekly total = sum of the days of the ISO week, per space', () => {
    const h = core.reconcileHours([inp(rep('2026-11-02', [act('a')])), inp(rep('2026-11-03', [act('b')])), inp(rep('2026-11-09', [act('c')]))]);
    assert.equal(h.weeks.length, 2);
    assert.equal(h.weeks[0].days, 2);
    assert.equal(h.weeks[0].hours, h.reports[0].hours + h.reports[1].hours);
  });
  test('Sundays are flagged', () => {
    assert.equal(core.reconcileHours([inp(rep('2026-11-01', [act('a')]))]).reports[0].sunday, true);
  });
});

describe('cost readiness', () => {
  const r = rep('2026-11-02', [act('a')]);
  test('no rate at all: nothing is priced and the amount is not complete', () => {
    const c = core.costReadiness([inp(r)], { currency: '', rates: {} });
    assert.equal(c.complete, false);
    assert.equal(c.pricedShare, 0);
    assert.ok(c.tradesWithoutRate.some((x) => x.trade === 'SOUDEUR'));
    assert.deepEqual(c.projectsWithoutBudget, ['PAP']);
  });
  test('every worked trade priced + a budget: complete', () => {
    const rates = Object.fromEntries(settings.metiers.map((m) => [m, 10]));
    const c = core.costReadiness([inp(r)], { currency: 'MAD', rates, budgets: { PAP: 1000 } });
    assert.equal(c.complete, true);
    assert.equal(c.pricedShare, 1);
    assert.deepEqual(c.projectsWithoutBudget, []);
  });
  test('a rate of 0 counts as missing', () => {
    const c = core.costReadiness([inp(r)], { currency: 'MAD', rates: { SOUDEUR: 0 } });
    assert.ok(c.tradesWithoutRate.some((x) => x.trade === 'SOUDEUR'));
  });
  test('the hours without rate match the cost rule of costs.ts (project day cost)', () => {
    const c = core.costReadiness([inp(r)], { currency: 'MAD', rates: { SOUDEUR: 50 } });
    const day = core.projectDayCost(r, settings, { currency: 'MAD', rates: { SOUDEUR: 50 } }, 'PAP');
    assert.equal(c.hoursWithoutRate, day.hoursWithoutRate);
  });
});

describe('date audit', () => {
  test('dates only in another store: the dashboard cannot see them', () => {
    const a = core.dateAudit(['PAP'], core.emptyPlanning(), { PAP: { start: '2026-09-01', end: '2027-03-31', contractEnd: '2027-03-31' } });
    assert.equal(a[0].dashboardShowsDates, false);
    assert.ok(a[0].issues[0].includes('absentes'));
  });
  test('both stores with different ends: the gap is reported in days', () => {
    const planning = { tanks: {}, projects: { PAP: { start: '2026-09-01', end: '2027-03-01' } } };
    const a = core.dateAudit(['PAP'], planning, { PAP: { contractEnd: '2027-03-31' } });
    assert.equal(a[0].dashboardShowsDates, true);
    assert.equal(a[0].endGapDays, 30);
  });
  test('no date anywhere is said plainly', () => {
    assert.ok(core.dateAudit(['PAT'], core.emptyPlanning())[0].issues[0].includes('Aucune'));
  });
});