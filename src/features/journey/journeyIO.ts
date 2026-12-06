/**
 * Excel in and out for the part journey.
 *   - buildJourneyWorkbook: three sheets (Synthèse per equipment, Pièces × opérations, Historique of every entry, cancelled ones included).
 *   - readPartsList: a parts list typed in Excel (one line per part) becomes part cards.
 *   - draftsFromTanks: the tanks already loaded in the app (nomenclature) become part cards, without retyping.
 * Nothing is invented: a missing weight stays missing.
 */
import {
  doneByOp,
  journeyRollup,
  startOf,
  timing,
  type Catalogue,
  type JourneyEvent,
  type JourneyPart,
  type PartDraft,
  type TankPartsDoc,
} from '../../core/index.ts';

const NAVY = 'FF16233B';
const dayFr = (iso: string) => iso.split('-').reverse().join('/');
const label = (c: Catalogue, k: string) => c.ops.find((o) => o.key === k)?.label ?? k;

export interface JourneyExportInput {
  project: string;
  catalogue: Catalogue;
  parts: JourneyPart[];
  events: JourneyEvent[];
  today: string;
  by?: string;
}

export async function buildJourneyWorkbook(input: JourneyExportInput): Promise<Uint8Array> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Controle Production';
  const { project, catalogue, parts, events, today } = input;
  const head = (row: import('exceljs').Row) => {
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }));
  };

  // ------------------------------------------------------------ summary
  const sum = wb.addWorksheet('Synthèse');
  sum.addRow([`Parcours des pièces — projet ${project}`]).font = { bold: true, size: 14 };
  sum.addRow([`Exporté le ${dayFr(today)}${input.by ? ` par ${input.by}` : ''} · calculé par l’application à partir des saisies journalières`]);
  sum.addRow([]);
  head(sum.addRow(['Équipement', 'Pièces suivies', 'Pièces (qté)', 'Arrivées au bout du parcours', 'En attente', 'Plus longue attente (j)', 'Poids connu (kg)', 'Pièces avec poids', 'Avancement']));
  const roll = journeyRollup(parts, events, catalogue.ops, today);
  for (const r of roll) {
    const row = sum.addRow([r.equipment || 'TOTAL PROJET', r.parts, r.pieces, r.finished, r.waiting, r.longestWait, r.kg || null, r.kgCoverage, r.progress]);
    row.getCell(8).numFmt = '0%';
    row.getCell(9).numFmt = '0%';
    if (!r.equipment) row.font = { bold: true };
  }
  sum.addRow([]);
  sum.addRow(['L’avancement est pondéré par le poids quand toutes les pièces ont un poids connu, sinon par le nombre de pièces. Une pièce jamais travaillée n’est pas comptée « en attente ».']);
  sum.columns.forEach((c, i) => (c.width = i === 0 ? 24 : 16));

  // ------------------------------------------------------------ parts × operations
  const ps = wb.addWorksheet('Pièces');
  const used = [...new Set(parts.flatMap((p) => p.route))];
  const ordered = [...catalogue.ops.map((o) => o.key).filter((k) => used.includes(k)), ...used.filter((k) => !catalogue.ops.some((o) => o.key === k))];
  head(ps.addRow(['Équipement', 'Repère', 'Désignation', 'Qté', 'Poids pièce (kg)', 'Longueur (mm)', 'Largeur (mm)', 'Épaisseur (mm)', ...ordered.map((k) => label(catalogue, k)), 'Attente cumulée (j)', 'Attente en cours (j)']));
  for (const p of [...parts].sort((a, b) => a.equipment.localeCompare(b.equipment) || a.rep.localeCompare(b.rep, 'fr', { numeric: true }))) {
    const d = doneByOp(p, events);
    const t = timing(p, events, today, startOf(p, events, today));
    ps.addRow([
      p.equipment,
      p.rep,
      p.des,
      p.qty,
      p.unitKg ?? null,
      p.dims?.length ?? null,
      p.dims?.width ?? null,
      p.dims?.thickness ?? null,
      ...ordered.map((k) => (p.route.includes(k) ? `${d[k]} / ${p.qty}` : '—')), // "—": this operation is not on the part's route
      t.reduce((s, x) => s + x.waitedDays, 0),
      Math.max(0, ...t.map((x) => x.waitingNow)),
    ]);
  }
  ps.views = [{ state: 'frozen', xSplit: 3, ySplit: 1 }];
  ps.columns.forEach((c, i) => (c.width = i === 2 ? 28 : i < 2 ? 14 : 13));

  // ------------------------------------------------------------ history (nothing is deleted: cancelled entries are marked)
  const hs = wb.addWorksheet('Historique');
  head(hs.addRow(['Date', 'Équipement', 'Repère', 'Opération', 'Type', 'Quantité', 'Remarque', 'Saisi par', 'Annulée']));
  const byId = new Map(parts.map((p) => [p.id, p]));
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    const p = byId.get(e.partId);
    hs.addRow([dayFr(e.date), p?.equipment ?? '?', p?.rep ?? e.partId, label(catalogue, e.op), e.kind === 'hold' ? 'En attente' : 'Travail', e.kind === 'hold' ? null : e.qty, e.note ?? '', e.by ?? '', e.voided ? 'oui' : '']);
  }
  hs.columns.forEach((c, i) => (c.width = i === 6 ? 36 : 14));

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export const journeyFileName = (project: string, today: string) => `parcours-pieces-${project}-${today}.xlsx`;

// ------------------------------------------------------------------ parts list from Excel
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const COLS: Record<'equipment' | 'rep' | 'des' | 'qty' | 'unitKg' | 'length' | 'width' | 'thickness', RegExp> = {
  equipment: /^(equipement|equipment|tag|reservoir|tank|equip)$/,
  rep: /^(repere|rep|mark|pos|pos mark|position|marque|piece)$/,
  des: /^(designation|description|des|libelle|nom)$/,
  qty: /^(qte|qty|quantite|quantity|nb|nombre)$/,
  unitKg: /^(poids piece( kg)?|poids unitaire( kg)?|unit weight|kg piece|kg unit|poids kg|poids)$/,
  length: /^(longueur|longueur mm|length|long)$/,
  width: /^(largeur|largeur mm|width|larg)$/,
  thickness: /^(epaisseur|epaisseur mm|thickness|ep|ep mm|epais)$/,
};

const cellText = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v).trim();
  if ('result' in v) return cellText((v as { result: unknown }).result);
  if ('richText' in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('').trim();
  if ('text' in v) return cellText((v as { text: unknown }).text);
  return '';
};
const cellNum = (v: unknown): number | undefined => {
  const t = cellText(v).replace(/\s/g, '').replace(',', '.');
  const n = t === '' ? NaN : Number(t);
  return Number.isFinite(n) ? n : undefined;
};

export interface ListRead {
  drafts: PartDraft[];
  issues: string[];
}

/** First sheet with a recognisable header row (Équipement, Repère, Quantité at least). Columns are found by their title, in any order. */
export async function readPartsList(bytes: ArrayBuffer | Uint8Array): Promise<ListRead> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as ArrayBuffer);
  const out: ListRead = { drafts: [], issues: [] };
  for (const ws of wb.worksheets) {
    let header = 0;
    const col: Partial<Record<keyof typeof COLS, number>> = {};
    for (let r = 1; r <= Math.min(15, ws.rowCount) && !header; r++) {
      const found: Partial<Record<keyof typeof COLS, number>> = {};
      ws.getRow(r).eachCell((c, n) => {
        const t = norm(cellText(c.value));
        for (const k of Object.keys(COLS) as (keyof typeof COLS)[]) if (!(k in found) && COLS[k].test(t)) found[k] = n;
      });
      if (found.equipment && found.rep && found.qty) {
        header = r;
        Object.assign(col, found);
      }
    }
    if (!header) continue;
    const last = Math.min(ws.rowCount, 5000);
    for (let r = header + 1; r <= last; r++) {
      const row = ws.getRow(r);
      const equipment = cellText(row.getCell(col.equipment!).value);
      const rep = cellText(row.getCell(col.rep!).value);
      if (!equipment && !rep) continue; // empty line
      const qty = cellNum(row.getCell(col.qty!).value);
      out.drafts.push({
        equipment,
        rep,
        des: col.des ? cellText(row.getCell(col.des).value) : '',
        qty: qty === undefined ? NaN : qty,
        ...(col.unitKg ? { unitKg: cellNum(row.getCell(col.unitKg).value) } : {}),
        dims: {
          length: col.length ? cellNum(row.getCell(col.length).value) : undefined,
          width: col.width ? cellNum(row.getCell(col.width).value) : undefined,
          thickness: col.thickness ? cellNum(row.getCell(col.thickness).value) : undefined,
        },
      });
    }
    return out; // the first usable sheet only
  }
  out.issues.push('Aucune feuille avec les colonnes « Équipement », « Repère » et « Quantité » n’a été trouvée dans les 15 premières lignes.');
  return out;
}

// ------------------------------------------------------------------ parts already in the app
/** One draft per line of the tanks (nomenclature): the weight of the line includes the quantity, so the unit weight is kg ÷ qty. */
export function draftsFromTanks(tanks: TankPartsDoc[]): PartDraft[] {
  return tanks.flatMap((t) =>
    t.parts.map((p) => ({
      equipment: t.code,
      rep: p.rep,
      des: p.des,
      qty: Math.round(p.qty),
      ...(p.kg > 0 && p.qty > 0 ? { unitKg: p.kg / p.qty } : {}),
    })),
  );
}
