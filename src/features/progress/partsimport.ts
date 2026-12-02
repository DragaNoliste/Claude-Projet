/**
 * Initial load of the parts, from the weekly PAP follow-up workbook (tank sheets). The workbook is only READ.
 *
 * Layout of a tank sheet (checked on W48 Rev03): header around row 6 ("POS MARK N°" in column E); then, for each
 * tank of the sheet, a tank title row, section title rows (SHELL, BOTTOM…) and one row per part:
 *   A tank name · B tag · C drawing · D section · E mark · F designation · L quantity · M weight (kg)
 *   O cutting · Q bevelling · S bending · U assembly · V welding · X NDT · Z painting (shares 0..1) · AB delivered kg
 *   AD notes (remarks written on the line)
 * A sheet holds several tanks (e.g. the 12 FSA seal tanks). A tank is the block under its TITLE row (text in column A
 * only, with the tank's subtotal in M); the tag of column B is NOT used to tell tanks apart because the file carries
 * sub-assembly tags there (floor, nozzles, baffles) and a few slips. Each tank's loaded weight is checked against the
 * subtotal on its title row; a difference is reported in `issues`.
 *
 * The workbook's own total (column AA) is NOT read: the app recalculates it from the stage shares, because in the
 * real file some of those cells were typed over by hand and are wrong.
 */
import { STAGES, clamp01, type StageKey, type TankPartsDoc } from '../../core/index.ts';

const STAGE_COLS: Record<StageKey, number> = { cutting: 15, bevelling: 17, bending: 19, assembly: 21, welding: 22, ndt: 24, painting: 26 };
const COL = { name: 1, tag: 2, drawing: 3, section: 4, rep: 5, des: 6, type: 7, material: 8, qty: 12, kg: 13, deliveredKg: 28, note: 30 };
const LAST_ROW = 3000; // two sheets of the real file declare a million empty rows

export interface PartsIssue {
  sheet: string;
  row: number;
  /** what was found, French */
  text: string;
}

export interface PartsLoad {
  tanks: TankPartsDoc[];
  issues: PartsIssue[];
  /** part lines read, and their total weight */
  lines: number;
  kg: number;
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object' && 'result' in v) return num((v as { result: unknown }).result);
  return null;
};
const isErr = (v: unknown) => !!v && typeof v === 'object' && 'result' in v && !!(v as { result: unknown }).result && typeof (v as { result: unknown }).result === 'object' && 'error' in ((v as { result: object }).result);
const str = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v).trim();
  if ('result' in v) return str((v as { result: unknown }).result);
  if ('richText' in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('').trim();
  if ('text' in v) return str((v as { text: unknown }).text);
  return '';
};

/** Reads the tank sheets of the workbook (bytes) into one document per tank. */
export async function readPartsWorkbook(bytes: ArrayBuffer | Uint8Array, project: string, file: string, now = new Date()): Promise<PartsLoad> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as ArrayBuffer);
  const out: PartsLoad = { tanks: [], issues: [], lines: 0, kg: 0 };
  const codes = new Set<string>();
  const at = now.toISOString();

  for (const ws of wb.worksheets) {
    // a tank sheet has its column titles in the first rows; the dashboards and data sheets do not
    const isHeader = (r: number) => /POS\s*MARK/i.test(str(ws.getRow(r).getCell(COL.rep).value));
    let header = 0;
    for (let r = 1; r <= 12 && !header; r++) if (isHeader(r)) header = r;
    if (!header) continue;
    const sheet = ws.name.trim();
    const last = Math.min(ws.rowCount, LAST_ROW);
    // (assigned inside close/open below, hence the casts: TypeScript does not follow assignments made in functions)
    let doc = null as TankPartsDoc | null;
    let declared = null as { kg: number; row: number } | null;
    const tags = new Map<string, number>();
    /** title rows met since the last part (the column titles repeated inside the sheet are ignored) */
    let titles: { text: string; kg: number | null; row: number }[] = [];
    /** closes the tank being read: its client tag, and its weight against the subtotal written on its title row */
    const close = () => {
      if (!doc) return;
      const best = [...tags.entries()].sort((a, b) => b[1] - a[1])[0];
      doc.clientTag = best ? best[0] : '';
      const kg = doc.parts.reduce((s, p) => s + p.kg, 0);
      if (declared && Math.abs(kg - declared.kg) > 1) out.issues.push({ sheet, row: declared.row, text: `« ${doc.code} » : les pièces lues pèsent ${Math.round(kg)} kg, le sous-total du fichier indique ${Math.round(declared.kg)} kg.` });
      doc = null;
      declared = null;
      tags.clear();
    };
    const open = (title: string, kg: number | null, row: number) => {
      close();
      let code = title;
      if (codes.has(code)) code = `${title} (${sheet})`;
      codes.add(code);
      doc = { v: 1, project, code, clientTag: '', name: title, group: sheet, drawing: '', parts: [], source: { file, loadedAt: at } };
      out.tanks.push(doc);
      declared = kg !== null && kg > 0 ? { kg, row } : null;
    };
    for (let r = header + 1; r <= last; r++) {
      if (isHeader(r)) continue;
      const row = ws.getRow(r);
      const rep = str(row.getCell(COL.rep).value);
      const tag = str(row.getCell(COL.tag).value);
      const title = str(row.getCell(COL.name).value);
      let kg = num(row.getCell(COL.kg).value);
      if (!(rep && tag && rep !== tag)) {
        // not a part: a title (some text) or an empty row
        if (title || rep) titles.push({ text: title || rep, kg, row: r });
        continue;
      }
      // before a part, the last title is its section and the one above is its tank (higher ones: sheet total, family).
      // A title with no weight of its own bigger than the next one's is a section left empty, not a tank.
      // (a title written twice in a row in the file counts once)
      titles = titles.filter((t, i) => i === 0 || t.text !== titles[i - 1].text || Math.abs((t.kg ?? 0) - (titles[i - 1].kg ?? 0)) > 1);
      if (titles.length >= 2) {
        const [tankTitle, section] = titles.slice(-2);
        const plausible = (tankTitle.kg ?? 0) > 0 && (tankTitle.kg ?? 0) >= (section.kg ?? 0) - 0.5;
        if (plausible || !doc) open(tankTitle.text, tankTitle.kg, tankTitle.row);
      }
      titles = [];
      if (kg === null || kg <= 0) {
        out.issues.push({ sheet, row: r, text: `Repère « ${rep} » (${tag}) ignoré : poids ${kg === null ? 'manquant' : 'nul'}.` });
        continue;
      }
      let qty = num(row.getCell(COL.qty).value);
      if (qty === null) {
        out.issues.push({ sheet, row: r, text: `Repère « ${rep} » : quantité illisible, mise à 1.` });
        qty = 1;
      }
      if (!doc) {
        // parts before any tank title: one tank for the sheet, named after it
        open(sheet, null, r);
        out.issues.push({ sheet, row: r, text: 'Pièces sans titre de réservoir : rangées sous le nom de la feuille.' });
      }
      const d = doc as TankPartsDoc;
      if (tag) tags.set(tag, (tags.get(tag) ?? 0) + 1);
      if (!d.drawing) d.drawing = str(row.getCell(COL.drawing).value);
      const stages = Object.fromEntries(
        STAGES.map((s) => {
          const v = row.getCell(STAGE_COLS[s.key]).value;
          if (isErr(v)) out.issues.push({ sheet, row: r, text: `Repère « ${rep} » : étape « ${s.label} » en erreur dans Excel, mise à 0 %.` });
          return [s.key, clamp01(num(v) ?? 0)];
        }),
      ) as Record<StageKey, number>;
      const note = str(row.getCell(COL.note).value);
      // traceability columns of the line: Tag N° (B), shop drawing N° (C), TYPE (G), MAT (H); a tag that only repeats the tank name is no tag
      const lineTag = tag && tag !== d.code ? tag : '';
      const ident = { tag: lineTag, drawing: str(row.getCell(COL.drawing).value), type: str(row.getCell(COL.type).value), material: str(row.getCell(COL.material).value) };
      d.parts.push({
        id: `r${d.parts.length + 1}`,
        ...(note ? { note } : {}),
        ...Object.fromEntries(Object.entries(ident).filter(([, v]) => v)),
        rep,
        des: str(row.getCell(COL.des).value),
        section: str(row.getCell(COL.section).value) || '—',
        qty,
        kg,
        stages,
        delivered: clamp01((num(row.getCell(COL.deliveredKg).value) ?? 0) / kg),
      });
      out.lines++;
      out.kg += kg;
    }
    close();
  }
  const empty = out.tanks.filter((t) => !t.parts.length);
  for (const t of empty) out.issues.push({ sheet: t.group, row: 0, text: `« ${t.code} » n’a aucune pièce : non chargé.` });
  out.tanks = out.tanks.filter((t) => t.parts.length);
  return out;
}
