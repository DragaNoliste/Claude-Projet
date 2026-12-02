/**
 * Excel export of the part-by-part progress, in the layout of the weekly PAP follow-up workbook (tank sheets), so the
 * file can still be sent, filed or re-loaded (src/features/progress/partsimport.ts reads it back).
 *
 * One sheet per family of tanks (the sheet the tanks were loaded from), plus a "Synthèse" sheet in front. In a tank
 * sheet, as in the original: rows 1-4 titles and the stage weights of the project (O4, Q4, S4, U4, V4, X4, Z4), row 5 the
 * family total, row 6 the column titles ("POS MARK N°" in column E), then for each tank a title row, one title row per
 * section and one row per part:
 *   A tank · B tag · C drawing · D section · E mark · F designation · L quantity · M kg
 *   N/O cutting kg / share · P/Q bevelling · R/S bending · T/U assembly · V welding share · W/X NDT · Y/Z painting
 *   AA fabrication · AB delivered kg · AC delivered % · AD notes
 * and, after the notes, the site columns of this application: AE received by, AF received on, AG Bon(s) de réception,
 * AH installed on, AI blockage. Totals are live Excel formulas (with their current result stored, so a viewer that does
 * not recalculate shows the right numbers).
 *
 * Not kept by the application, hence left empty: type, material and dimensions (columns G to K).
 */
import { STAGES, figuresOf, kindLabel, partFabrication, siteFigures, type PartLine, type ReceiptDoc, type SiteDoc, type StageKey, type StageWeights, type TankPartsDoc } from '../../core/index.ts';

export interface ExportInput {
  project: string;
  weights: StageWeights;
  tanks: readonly TankPartsDoc[];
  /** site documents by tank code (optional) */
  sites?: ReadonlyMap<string, SiteDoc>;
  receipts?: readonly ReceiptDoc[];
  /** shown in the title row */
  now?: Date;
  weekLabel?: string;
  /** who produced the file (traceability line of the summary sheet) */
  by?: string;
}

/** column numbers */
const C = { name: 1, tag: 2, drawing: 3, section: 4, rep: 5, des: 6, type: 7, material: 8, qty: 12, kg: 13, fab: 27, delKg: 28, delPct: 29, note: 30, recBy: 31, recOn: 32, recDocs: 33, instOn: 34, block: 35, upd: 36 };
/** stage columns: kg done (not for welding) and share */
const SC: Record<StageKey, { kg?: number; share: number }> = {
  cutting: { kg: 14, share: 15 },
  bevelling: { kg: 16, share: 17 },
  bending: { kg: 18, share: 19 },
  assembly: { kg: 20, share: 21 },
  welding: { share: 22 },
  ndt: { kg: 23, share: 24 },
  painting: { kg: 25, share: 26 },
};
const HEADERS: [number, number, string][] = [
  [14, 15, 'Cutting & Preparation'],
  [16, 17, 'Chamfering & Beveling'],
  [18, 19, 'Bending'],
  [20, 21, 'Assembly'],
  [22, 22, 'Welding'],
  [23, 24, 'NDT Inspection'],
  [25, 26, 'Sandblasting & Painting'],
  [27, 27, 'Fabrication'],
  [28, 29, 'Total Weight delivered'],
];
const WIDTHS: Record<number, number> = { 1: 24, 2: 12, 3: 22, 4: 17, 5: 12, 6: 37, 7: 12, 8: 14, 9: 8, 10: 8, 11: 8, 12: 10, 13: 12, 30: 28, 31: 20, 32: 13, 33: 30, 34: 13, 35: 34 };
const SHARE_COLS = STAGES.map((s) => SC[s.key].share);
const NAVY = 'FF0F1B2D';
const TITLE_FILL = ['FFD9E2F3', 'FFE9EEF7', 'FFF4F6FB']; // family, tank, section

const addr = (col: number, row: number) => {
  let n = col;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return `${s}${row}`;
};
const L = (col: number) => addr(col, 1).replace(/\d+$/, '');

const safeSheet = (name: string, used: Set<string>) => {
  let base = name.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Feuille';
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 26)} ${i}`;
  used.add(n.toLowerCase());
  return n;
};

const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR');

/** Builds the workbook (bytes) for a project. */
export async function buildPartsWorkbook(input: ExportInput): Promise<Uint8Array> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Controle Production';
  const now = input.now ?? new Date();
  wb.created = now;
  const { weights, project } = input;
  const receiptName = new Map((input.receipts ?? []).map((r) => [r.id, `${kindLabel(r)} : ${r.name}`]));

  // ------------------------------------------------------------ summary sheet
  const sum = wb.addWorksheet('Synthèse');
  const used = new Set<string>(['synthèse']);
  sum.addRow([`Suivi d’avancement — projet ${project}`]).font = { bold: true, size: 14 };
  sum.addRow([`Exporté le ${now.toLocaleDateString('fr-FR')}${input.weekLabel ? ` · ${input.weekLabel}` : ''} · calculé par l’application à partir des pièces`]);
  sum.addRow([]);
  const head = sum.addRow(['Famille', 'Réservoir', 'Tag', 'Pièces', 'Poids (t)', 'Fabriqué', 'Livré', 'Reçu sur chantier', 'Posé', 'Pièces bloquées']);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }));
  const groups = new Map<string, TankPartsDoc[]>();
  for (const t of input.tanks) groups.set(t.group || 'Réservoirs', [...(groups.get(t.group || 'Réservoirs') ?? []), t]);
  const allParts: PartLine[] = [];
  for (const [g, list] of groups)
    for (const t of list) {
      allParts.push(...t.parts);
      const f = figuresOf(t.parts, weights);
      const s = siteFigures(t.parts, input.sites?.get(t.code));
      sum.addRow([g, t.code, t.clientTag, f.parts, f.kg / 1000, f.fabrication, f.delivered, s.received, s.installed, s.blockedParts]);
    }
  const tot = figuresOf(allParts, weights);
  const totSite = { received: 0, installed: 0, blocked: 0 };
  let recKg = 0;
  let instKg = 0;
  for (const t of input.tanks) {
    const s = siteFigures(t.parts, input.sites?.get(t.code));
    recKg += s.receivedKg;
    instKg += s.installedKg;
    totSite.blocked += s.blockedParts;
  }
  totSite.received = tot.kg ? recKg / tot.kg : 0;
  totSite.installed = tot.kg ? instKg / tot.kg : 0;
  const totalRow = sum.addRow(['TOTAL', '', '', tot.parts, tot.kg / 1000, tot.fabrication, tot.delivered, totSite.received, totSite.installed, totSite.blocked]);
  totalRow.font = { bold: true };
  sum.addRow([]);
  sum.addRow(['Pondération des étapes (projet)']).font = { bold: true };
  for (const s of STAGES) sum.addRow([s.label, weights[s.key] / 100]).getCell(2).numFmt = '0%';
  sum.addRow([]);
  sum.addRow(['Traçabilité']).font = { bold: true };
  sum.addRow([`Établi par : ${input.by || 'non précisé'} · le ${now.toLocaleDateString('fr-FR')}`]);
  sum.addRow(['Chaque pièce porte la dernière modification (qui, quand) ; les documents de réception remplacés ou retirés restent dans l’historique.']);
  sum.addRow([]);
  sum.addRow(['Référentiels de management (indicatifs)']).font = { bold: true };
  for (const t of [
    'ISO 9001 §8.5.2 — identification et traçabilité',
    'EN 1090-2 — exécution des structures (préparation, assemblage, soudage, traitement de surface)',
    'EN ISO 3834 — exigences de qualité en soudage',
    'EN ISO 17635 — contrôle non destructif des soudures',
    'EN ISO 12944 — protection contre la corrosion par peinture',
    'EN 10204 type 3.1 — certificat matière',
  ])
    sum.addRow([t]);
  [24, 28, 14, 9, 11, 11, 11, 17, 11, 15].forEach((w, i) => (sum.getColumn(i + 1).width = w));
  sum.eachRow((r, n) => {
    if (n >= 5) {
      r.getCell(5).numFmt = '#,##0.0';
      for (const c of [6, 7, 8, 9]) if (n <= 5 + input.tanks.length) r.getCell(c).numFmt = '0.0%';
    }
  });
  totalRow.getCell(5).numFmt = '#,##0.0';
  for (const c of [6, 7, 8, 9]) totalRow.getCell(c).numFmt = '0.0%';
  sum.views = [{ state: 'frozen', ySplit: 4 }];

  // ------------------------------------------------------------ one sheet per family
  for (const [group, tanks] of groups) {
    const ws = wb.addWorksheet(safeSheet(group, used));
    for (const [c, w] of Object.entries(WIDTHS)) ws.getColumn(Number(c)).width = w;
    for (let c = 14; c <= 29; c++) ws.getColumn(c).width = 11;

    ws.getCell('A1').value = `PROJECT TITLE: ${project} · ${group} · exporté le ${now.toLocaleDateString('fr-FR')}${input.weekLabel ? ` (${input.weekLabel})` : ''}`;
    ws.getCell('A1').font = { bold: true, size: 12 };
    // headers (rows 2-4) and the weights of the project (row 4, as in the original)
    for (const [a, b, label] of HEADERS) {
      ws.getCell(2, a).value = label;
      if (b > a) ws.mergeCells(2, a, 2, b);
      ws.getCell(3, a).value = b > a ? 'kg' : '%';
      if (b > a) ws.getCell(3, b).value = '%';
    }
    ws.getCell(3, C.kg).value = 'kg';
    ws.getCell(2, C.kg).value = 'Total Weight';
    ws.getCell(2, C.note).value = 'Notes';
    ws.getCell(2, C.recBy).value = 'Chantier (application)';
    ws.mergeCells(2, C.recBy, 2, C.upd);
    for (const s of STAGES) {
      const c = ws.getCell(4, SC[s.key].share);
      c.value = weights[s.key] / 100;
      c.numFmt = '0%';
    }
    ws.getCell(4, C.fab).value = { formula: `SUM(${SHARE_COLS.map((c) => addr(c, 4)).join(',')})`, result: STAGES.reduce((a, s) => a + weights[s.key] / 100, 0) };
    ws.getCell(4, C.fab).numFmt = '0%';
    for (let r = 2; r <= 3; r++)
      for (let c = 1; c <= C.upd; c++) {
        const cell = ws.getCell(r, c);
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      }

    // row 5: family total (filled after the tanks are placed), row 6: column titles
    const titles = ['TANK NO', 'Tag N°', 'SHOP DRAWING N°', 'Position Description', 'POS MARK N°', 'DESIGNATION', 'TYPE', 'MAT', 'Dimension', 'Dimension', 'Dimension', 'Quantity'];
    titles.forEach((t, i) => (ws.getCell(6, i + 1).value = t));
    ws.getCell(6, C.kg).value = 'Weight (kg)';
    for (const s of STAGES) {
      const { kg, share } = SC[s.key];
      if (kg) ws.getCell(6, kg).value = 'kg';
      ws.getCell(6, share).value = '%';
    }
    ws.getCell(6, C.fab).value = '%';
    ws.getCell(6, C.delKg).value = 'kg';
    ws.getCell(6, C.delPct).value = '%';
    ws.getCell(6, C.note).value = 'Notes';
    ['Reçu — validé par', 'Reçu le', 'Document(s) de réception (type : fichier)', 'Posé le', 'Blocage', 'Dernière modification (qui · quand)'].forEach((t, i) => (ws.getCell(6, C.recBy + i).value = t));
    for (let c = 1; c <= C.upd; c++) {
      const cell = ws.getCell(6, c);
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBFCBE4' } };
      cell.alignment = { horizontal: 'center', wrapText: true };
    }

    // writes the numbers of an aggregate row (family, tank or section): sums, shares, weighted shares
    const aggregate = (row: number, parts: readonly PartLine[], opts: { sumRows?: number[]; range?: [number, number] }) => {
      const f = figuresOf(parts, weights);
      const sumF = (col: number) => {
        const l = L(col);
        return opts.range ? `SUM(${l}${opts.range[0]}:${l}${opts.range[1]})` : `SUM(${(opts.sumRows ?? []).map((r) => `${l}${r}`).join(',')})`;
      };
      const weighted = (col: number) => {
        const l = L(col);
        const m = L(C.kg);
        return opts.range
          ? `IFERROR(SUMPRODUCT(${l}${opts.range[0]}:${l}${opts.range[1]},$${m}${opts.range[0]}:$${m}${opts.range[1]})/${m}${row},0)`
          : `IFERROR((${(opts.sumRows ?? []).map((r) => `${l}${r}*${m}${r}`).join('+')})/${m}${row},0)`;
      };
      ws.getCell(row, C.kg).value = { formula: sumF(C.kg), result: f.kg };
      for (const s of STAGES) {
        const { kg, share } = SC[s.key];
        const sh = f.stages[s.key] ?? 0;
        if (kg) {
          ws.getCell(row, kg).value = { formula: sumF(kg), result: sh * f.kg };
          ws.getCell(row, share).value = { formula: `IFERROR(${addr(kg, row)}/${addr(C.kg, row)},0)`, result: sh };
        } else ws.getCell(row, share).value = { formula: weighted(share), result: sh };
      }
      ws.getCell(row, C.fab).value = { formula: weighted(C.fab), result: f.fabrication };
      ws.getCell(row, C.delKg).value = { formula: sumF(C.delKg), result: f.deliveredKg };
      ws.getCell(row, C.delPct).value = { formula: `IFERROR(${addr(C.delKg, row)}/${addr(C.kg, row)},0)`, result: f.delivered };
      for (let c = 13; c <= C.delPct; c++) ws.getCell(row, c).numFmt = c === C.kg || c === C.delKg || STAGES.some((s) => SC[s.key].kg === c) ? '#,##0.0' : '0.0%';
    };
    const style = (row: number, level: number) => {
      for (let c = 1; c <= C.upd; c++) {
        const cell = ws.getCell(row, c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TITLE_FILL[level] } };
        cell.font = { bold: true };
      }
    };

    let row = 7;
    const tankRows: number[] = [];
    const groupParts: PartLine[] = [];
    for (const t of tanks) {
      const tankRow = row++;
      tankRows.push(tankRow);
      ws.getCell(tankRow, C.name).value = t.code;
      ws.mergeCells(tankRow, 1, tankRow, 12);
      style(tankRow, 1);
      const sections: { name: string; parts: PartLine[] }[] = [];
      for (const p of t.parts) {
        let s = sections.find((x) => x.name === p.section);
        if (!s) {
          s = { name: p.section, parts: [] };
          sections.push(s);
        }
        s.parts.push(p);
      }
      const sectionRows: number[] = [];
      const site = input.sites?.get(t.code);
      for (const sec of sections) {
        const secRow = row++;
        sectionRows.push(secRow);
        ws.getCell(secRow, C.name).value = sec.name;
        ws.mergeCells(secRow, 1, secRow, 12);
        style(secRow, 2);
        const first = row;
        for (const p of sec.parts) {
          const r = row++;
          ws.getCell(r, C.name).value = t.code;
          ws.getCell(r, C.tag).value = p.tag || t.clientTag || t.code;
          ws.getCell(r, C.drawing).value = p.drawing || t.drawing;
          ws.getCell(r, C.type).value = p.type ?? '';
          ws.getCell(r, C.material).value = p.material ?? '';
          ws.getCell(r, C.section).value = p.section;
          ws.getCell(r, C.rep).value = p.rep;
          ws.getCell(r, C.des).value = p.des;
          ws.getCell(r, C.qty).value = p.qty;
          ws.getCell(r, C.kg).value = p.kg;
          ws.getCell(r, C.kg).numFmt = '#,##0.0';
          for (const s of STAGES) {
            const { kg, share } = SC[s.key];
            const v = Math.min(1, Math.max(0, p.stages[s.key] ?? 0));
            ws.getCell(r, share).value = v;
            ws.getCell(r, share).numFmt = '0%';
            if (kg) {
              ws.getCell(r, kg).value = { formula: `${addr(C.kg, r)}*${addr(share, r)}`, result: p.kg * v };
              ws.getCell(r, kg).numFmt = '#,##0.0';
            }
          }
          ws.getCell(r, C.fab).value = {
            formula: STAGES.map((s) => `${addr(SC[s.key].share, r)}*$${L(SC[s.key].share)}$4`).join('+'),
            result: partFabrication(p, weights),
          };
          ws.getCell(r, C.fab).numFmt = '0%';
          ws.getCell(r, C.delKg).value = Math.round(Math.min(1, Math.max(0, p.delivered)) * p.kg * 1000) / 1000;
          ws.getCell(r, C.delKg).numFmt = '#,##0.0';
          ws.getCell(r, C.delPct).value = { formula: `IFERROR(${addr(C.delKg, r)}/${addr(C.kg, r)},0)`, result: Math.min(1, Math.max(0, p.delivered)) };
          ws.getCell(r, C.delPct).numFmt = '0%';
          if (p.note) ws.getCell(r, C.note).value = p.note;
          const e = site?.entries[p.id];
          if (e?.received) {
            ws.getCell(r, C.recBy).value = e.received.by;
            ws.getCell(r, C.recOn).value = day(e.received.at);
            ws.getCell(r, C.recDocs).value = e.received.docs.map((d) => receiptName.get(d) ?? d).join(', ');
          }
          if (e?.installed) {
            const ch = e.installed.changes ?? [];
            ws.getCell(r, C.instOn).value = `${day(e.installed.at)} (${e.installed.by})${ch.length ? ` · date corrigée ${ch.length} fois, dernière par ${ch[ch.length - 1].by}` : ''}`;
          }
          if (p.upd) ws.getCell(r, C.upd).value = `${p.upd.by} · ${day(p.upd.at)}`;
          if (e?.blocked) ws.getCell(r, C.block).value = `${e.blocked.text} — ${e.blocked.by}, ${day(e.blocked.at)}`;
        }
        aggregate(secRow, sec.parts, { range: [first, row - 1] });
      }
      aggregate(tankRow, t.parts, { sumRows: sectionRows });
      groupParts.push(...t.parts);
    }
    // family total, row 5
    ws.getCell(5, C.name).value = group;
    ws.mergeCells(5, 1, 5, 12);
    style(5, 0);
    aggregate(5, groupParts, { sumRows: tankRows });
    ws.views = [{ state: 'frozen', xSplit: 6, ySplit: 6 }];
  }

  // Excel recalculates every formula when the file is opened (the stored results are only for viewers that do not)
  wb.calcProperties = { fullCalcOnLoad: true };
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** File name of the export: Suivi_Avancement_<project>_<date>.xlsx */
export const exportFileName = (project: string, now = new Date()) => `Suivi_Avancement_${project.replace(/[^\p{L}\p{N}._-]+/gu, '-')}_${now.toLocaleDateString('sv-SE')}.xlsx`;
