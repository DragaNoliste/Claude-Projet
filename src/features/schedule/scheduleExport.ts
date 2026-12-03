/**
 * Excel export of the schedule (exceljs, loaded only when exporting): one "Planning" sheet (WBS, dates, float, progress,
 * baseline gap, status, who declared / confirmed) and one "Effectif" sheet (planned crew per working day). No money.
 */
import { frDate, type Row, type ScheduleDoc, type ScheduleResult } from '../../core/index.ts';

export interface ScheduleExportInput {
  doc: ScheduleDoc;
  result: Extract<ScheduleResult, { ok: true }>;
  tankName: (code: string) => string;
  planned: { date: string; crew: number }[];
  by: string;
  now: Date;
}
const NAVY = 'FF1E2A5E';
const STATUS: Record<Row['status'], string> = { todo: 'À faire', doing: 'En cours', done: 'Terminée', late: 'En retard' };
const CONFIRM = { pending: 'À confirmer', confirmed: 'Confirmé', rejected: 'Rejeté' } as const;

export const scheduleFileName = (project: string, now: Date) => `Planning-${project.replace(/[^A-Za-z0-9_-]+/g, '_')}-${now.toISOString().slice(0, 10)}.xlsx`;

export async function buildScheduleWorkbook(input: ScheduleExportInput): Promise<Uint8Array> {
  const { doc, result, tankName, planned, by, now } = input;
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = by;
  wb.created = now;
  const ws = wb.addWorksheet('Planning');
  ws.addRow([`Planning — projet ${doc.project}`]).font = { bold: true, size: 14 };
  ws.addRow([`Exporté le ${now.toLocaleDateString('fr-FR')} par ${by} · fin prévue ${frDate(result.finish)}${doc.contractEnd ? ` · fin contractuelle ${frDate(doc.contractEnd)}` : ''}${result.delayToContract !== null ? ` · écart ${result.delayToContract} j` : ''}`]);
  ws.addRow([doc.baseline ? `Référence du ${frDate(doc.baseline.savedAt.slice(0, 10))} (${doc.baseline.by})` : 'Pas de référence enregistrée']);
  ws.addRow([]);
  const head = ws.addRow(['Réservoir', 'Code', 'Activité', 'Durée (j)', 'Début', 'Fin', 'Marge totale (j)', 'Marge libre (j)', 'Critique', 'Avancement', 'Début réf.', 'Fin réf.', 'Écart fin / réf. (j)', 'Début réel', 'Fin réelle', 'État', 'Effectif prévu', 'Prédécesseurs', 'Confirmation']);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { wrapText: true, vertical: 'middle' };
  });
  const code = (id: string) => doc.activities.find((a) => a.id === id)?.code ?? id;
  for (const a of doc.activities) {
    const r = result.byId.get(a.id);
    if (!r) continue;
    const row = ws.addRow([
      a.tank ? tankName(a.tank) : 'Projet',
      a.code,
      a.name,
      a.milestone ? 0 : a.duration,
      r.start,
      r.finish,
      r.totalFloat,
      r.freeFloat,
      r.critical ? 'Oui' : '',
      r.progress,
      r.baseStart ?? '',
      r.baseFinish ?? '',
      r.slip ?? '',
      a.actualStart ?? '',
      a.actualFinish ?? '',
      a.confirm?.state === 'pending' ? 'À confirmer' : STATUS[r.status],
      a.milestone ? '' : a.crew,
      a.deps.map((d) => `${code(d.from)} ${d.type}${d.lag ? (d.lag > 0 ? `+${d.lag}` : d.lag) : ''}`).join(', '),
      a.confirm ? `${CONFIRM[a.confirm.state]}${a.confirm.claim ? ` · déclaré par ${a.confirm.claim.by} le ${a.confirm.claim.at.slice(0, 10)}` : ''}${a.confirm.decidedBy ? ` · décidé par ${a.confirm.decidedBy}` : ''}` : '',
    ]);
    row.getCell(10).numFmt = '0%';
    if (r.critical) row.getCell(9).font = { bold: true, color: { argb: 'FFE5532F' } };
  }
  [16, 16, 38, 9, 12, 12, 10, 10, 9, 11, 12, 12, 11, 12, 12, 13, 9, 26, 40].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.views = [{ state: 'frozen', ySplit: 5, xSplit: 3 }];
  ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: 19 } };

  const cs = wb.addWorksheet('Effectif');
  cs.addRow(['Jour ouvré', 'Effectif prévu']).font = { bold: true };
  for (const p of planned) cs.addRow([p.date, p.crew]);
  cs.getColumn(1).width = 14;
  cs.getColumn(2).width = 14;

  const lg = wb.addWorksheet('Historique');
  lg.addRow(['Date', 'Par', 'Activité', 'Modification']).font = { bold: true };
  for (const l of doc.log) lg.addRow([l.at.replace('T', ' ').slice(0, 16), l.by, l.id ? code(l.id) : '', l.what]);
  [18, 18, 14, 70].forEach((w, i) => (lg.getColumn(i + 1).width = w));
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
