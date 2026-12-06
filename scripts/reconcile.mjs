/**
 * Reconciliation report (READ-ONLY). Opens a database file in read-only mode and prints what does not add up:
 * equipment Excel vs part-by-part, man-hours (duplicates, stale automatic effectif), costs readiness, project dates.
 *
 *   node --experimental-strip-types scripts/reconcile.mjs [path\to\annotator.db] [--json]
 *
 * Nothing is written, merged or deleted. Point it at a COPY of the database when in doubt.
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const json = args.includes('--json');
const file = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(root, 'data/annotator.db'));
const core = await import(pathToFileURL(path.join(root, 'src/core/reconcile.ts')).href);

const db = new DatabaseSync(file, { readOnly: true });
const kv = (like) => db.prepare('SELECT key, value FROM kv WHERE key LIKE ? ORDER BY key').all(like).map((r) => ({ key: r.key, v: JSON.parse(r.value) }));
const one = (key) => {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : null;
};

// ---- equipment, per project: latest weekly Excel file against the part documents
const snaps = kv('progress:%').map((x) => x.v);
const partDocs = kv('partprogress:%').map((x) => x.v);
const projects = [...new Set([...snaps.map((s) => s.code), ...partDocs.map((d) => d.project)])].sort();
const equipment = {};
for (const p of projects) {
  const mine = snaps.filter((s) => s.code === p).sort((a, b) => a.week.localeCompare(b.week));
  const last = mine[mine.length - 1];
  const excel = (last?.tanks ?? []).map((t) => ({ code: t.code, name: t.name, tonnes: t.weight }));
  const parts = partDocs.filter((d) => d.project === p).map((d) => ({ code: d.clientTag || d.code, name: d.name, tonnes: d.parts.reduce((s, x) => s + x.kg, 0) / 1000 }));
  equipment[p] = { week: last?.week ?? null, ...core.reconcileEquipment(excel, parts) };
}

// ---- hours, costs
const sets = Object.fromEntries(kv('reportSettings:%').map((x) => [x.key.split(':')[1], x.v]));
const input = kv('report:%').flatMap((x) => {
  const space = x.key.split(':')[1];
  return sets[space] ? [{ space, report: x.v, settings: sets[space] }] : [];
});
const hours = core.reconcileHours(input);
const costs = one('costSettings') ?? { currency: '', rates: {}, budgets: {} };
const readiness = core.costReadiness(input, costs);
const dates = core.dateAudit(projects, one('planning') ?? { tanks: {}, projects: {} });

const out = { database: file, equipment, hours, costs: readiness, dates };
if (json) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}
const t1 = (n) => (Math.round(n * 10) / 10).toLocaleString('fr-FR');
console.log(`# Rapport de réconciliation\nBase : ${file}\n`);
console.log('## 1. Équipements : suivi Excel contre suivi par pièce');
for (const [p, e] of Object.entries(equipment)) {
  console.log(`\n### ${p} (Excel ${e.week ?? 'aucun'})`);
  console.log(`Excel : ${e.excel.count} équipements, ${t1(e.excel.tonnes)} t | Pièces : ${e.parts.count} équipements, ${t1(e.parts.tonnes)} t | Écart : ${e.gap.count} équip., ${t1(e.gap.tonnes)} t`);
  console.log(`Explication : seulement pièces ${t1(e.explained.onlyPartsT)} t, seulement Excel −${t1(e.explained.onlyExcelT)} t, écarts de poids ${t1(e.explained.weightDifferencesT)} t = ${t1(e.explained.totalT)} t`);
  for (const x of e.onlyParts) console.log(`  - Seulement par pièce : ${x.code} ${x.name} (${t1(x.tonnes)} t)`);
  for (const x of e.onlyExcel) console.log(`  - Seulement Excel : ${x.code} ${x.name} (${t1(x.tonnes)} t)`);
  for (const d of e.duplicateKeys) console.log(`  - Repère en double (${d.side}) ${d.key} : ${d.names.join(' / ')}`);
  for (const m of e.matched.filter((x) => Math.abs(x.deltaT) > 0.05)) console.log(`  - Poids différent ${m.key} : Excel ${t1(m.excel.tonnes)} t, pièces ${t1(m.parts.tonnes)} t (${t1(m.deltaT)})`);
}
console.log('\n## 2. Heures');
console.log(`Total ${hours.total.hours} h ; sans les jours copiés : ${hours.total.hoursWithoutDuplicates} h`);
for (const r of hours.reports.filter((x) => x.duplicateOf || x.stale || x.sunday))
  console.log(`  - ${r.space} ${r.date} : ${r.hours} h${r.duplicateOf ? ` | copie exacte du ${r.duplicateOf}` : ''}${r.stale ? ` | effectif enregistré ≠ calcul automatique (${r.autoHours} h)` : ''}${r.sunday ? ' | dimanche' : ''}`);
console.log('\n## 3. Coûts');
console.log(`Heures valorisées : ${Math.round(readiness.pricedShare * 100)} % (${readiness.hoursWithoutRate} h sur ${readiness.totalHours} h sans taux)`);
for (const x of readiness.tradesWithoutRate) console.log(`  - Taux manquant : ${x.trade} (${x.hours} h)`);
console.log(`  - Projets sans budget : ${readiness.projectsWithoutBudget.join(', ') || 'aucun'}`);
console.log('\n## 4. Dates des projets');
for (const d of dates) console.log(`  - ${d.project} : ${d.dashboardShowsDates ? 'dates Pilotage présentes' : 'pas de dates Pilotage'}${d.issues.length ? ' | ' + d.issues.join(' ') : ''}`);