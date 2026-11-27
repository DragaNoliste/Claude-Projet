/**
 * Parts lists (nomenclatures) of the tanks, read from the weekly follow-up workbooks (.xlsm):
 *  - PAP: the SYNTHESE_DATA sheet (one line per part, all tanks);
 *  - PAT / SMP: one sheet per tank (POS MARK N°, DESIGNATION, Quantity, Poids).
 * Used by the activity lines: the "Repère" dropdown and the weight of the chosen parts.
 */
import JSZip from 'jszip';
import { sharedStrings, sheetCells, workbookSheets } from './parse.ts';

export interface Part {
  /** repère / POS MARK, e.g. "1A", "N13", "V1-1" */
  rep: string;
  des: string;
  /** section: Virole, Fond, Toit, Accessoires… */
  part: string;
  qty: number;
  /** weight of the line in kg (quantity included) */
  kg: number;
}
export interface Tank {
  /** code used in the follow-up file: TD01, M18AAR01, 440T1R16 */
  code: string;
  name: string;
  /** shop drawing number, e.g. M76AAR03 (matches the equipment list) */
  drawing: string;
  parts: Part[];
}
export interface Nomenclature {
  project: string;
  file: string;
  importedAt: number;
  tanks: Tank[];
}

export const NOMENCLATURE_KEY = 'nomenclature:';
/** Sheets bigger than this are skipped (some workbooks hold sheets of a million empty formula rows). */
const MAX_SHEET = 25 * 1024 * 1024;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const drawingOf = (plan: string) => plan.split('/')[0].trim().toUpperCase();

/** Reads the parts lists of a follow-up workbook. Returns null when the file has none. */
export async function readNomenclature(file: File, project: string): Promise<Nomenclature | null> {
  const zip = await JSZip.loadAsync(file);
  const sheets = await workbookSheets(zip);
  const shared = await sharedStrings(zip);
  const tanks = new Map<string, Tank>();
  const add = (code: string, name: string, plan: string, p: Part) => {
    const key = `${code}|${norm(name)}`;
    let t = tanks.get(key);
    if (!t) tanks.set(key, (t = { code, name: name.trim(), drawing: drawingOf(plan), parts: [] }));
    if (!t.drawing && plan) t.drawing = drawingOf(plan);
    t.parts.push(p);
  };

  const synth = sheets.find((s) => /^SYNTHESE_DATA$/i.test(s.name.trim()));
  if (synth) {
    // One line per part for all tanks: Projet | Tank | Plan | Position | Partie | Repère | Désignation | Qté | Poids (kg)
    const { txt, at, maxRow } = sheetCells((await zip.file(synth.path)?.async('string')) ?? '', shared);
    const col = (re: RegExp) => Array.from({ length: 30 }, (_, i) => i + 1).find((c) => re.test(norm(txt(c, 1)))) ?? 0;
    const C = { name: col(/^PROJET/), code: col(/^TANK/), plan: col(/^PLAN/), part: col(/^PARTIE/), rep: col(/^REPERE/), des: col(/^DESIGNATION/), qty: col(/^QTE/), kg: col(/^POIDS/) };
    for (let r = 2; r <= maxRow; r++) {
      const rep = txt(C.rep, r);
      const kg = at(C.kg, r);
      if (!rep || typeof kg !== 'number' || !txt(C.code, r)) continue;
      add(txt(C.code, r), txt(C.name, r), txt(C.plan, r), { rep, des: txt(C.des, r), part: txt(C.part, r), qty: Number(at(C.qty, r)) || 1, kg });
    }
  } else {
    for (const s of sheets) {
      if (s.size > MAX_SHEET || /SUPERVISOR|TANK CARD|DASHBOARD|DATA_|WELDING|SYNTHESE|FABRICATION|^FEUIL/i.test(s.name)) continue;
      const { txt, at, maxRow } = sheetCells((await zip.file(s.path)?.async('string')) ?? '', shared);
      // Header row: TANK NO | Tag N° | SHOP DRAWING N° | Position Description | POS MARK N° | DESIGNATION | … | Quantity | Poids
      let h = -1;
      for (let r = 1; r <= 20 && h < 0; r++) if (Array.from({ length: 12 }, (_, i) => norm(txt(i + 1, r))).some((t) => /^POS\s*MARK/.test(t))) h = r;
      if (h < 0) continue;
      const col = (re: RegExp) => Array.from({ length: 40 }, (_, i) => i + 1).find((c) => re.test(norm(txt(c, h)))) ?? 0;
      const C = {
        name: col(/^TANK NO/) || 1,
        plan: col(/^SHOP DRAWING/),
        part: col(/^POSITION/),
        rep: col(/^POS\s*MARK/),
        des: col(/^DESIGNATION/),
        qty: col(/^QUANTIT/),
        kg: col(/^POIDS|^TOTAL WEIGHT/) || 13,
      };
      const rows: { name: string; plan: string; p: Part }[] = [];
      for (let r = h + 1; r <= maxRow; r++) {
        const rep = txt(C.rep, r);
        const kg = at(C.kg, r);
        if (!rep || typeof kg !== 'number' || !txt(C.plan, r)) continue;
        rows.push({ name: txt(C.name, r), plan: txt(C.plan, r), p: { rep, des: txt(C.des, r), part: txt(C.part, r), qty: Number(at(C.qty, r)) || 1, kg } });
      }
      // One sheet = one tank: its name is the most frequent one (some copied lines keep another tank's name).
      const count = new Map<string, number>();
      rows.forEach((x) => x.name && count.set(x.name, (count.get(x.name) ?? 0) + 1));
      const name = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? s.name;
      rows.forEach((x) => add(s.name.trim(), name, x.plan, x.p));
    }
  }
  if (!tanks.size) return null;
  return { project, file: file.name, importedAt: Date.now(), tanks: [...tanks.values()] };
}

/** Tank of an activity line: the drawing number (M76AAR03) or the code (TD01, 440T1R16) found in the equipment text. */
export function findTank(n: Nomenclature | undefined, equipement: string, chosen?: string): Tank | undefined {
  if (!n) return undefined;
  if (chosen) {
    const t = n.tanks.find((x) => tankKey(x) === chosen);
    if (t) return t;
  }
  const e = norm(equipement);
  const single = n.tanks.length === 1 ? n.tanks[0] : undefined;
  if (!e) return single;
  const tokens = e.split(/[\s|/]+/);
  const byDrawing = (list: Tank[]) => list.find((t) => t.drawing && tokens.includes(t.drawing));
  const byName = (list: Tank[]) => list.find((t) => t.name && e.includes(norm(t.name)));
  // 1. the code (TD01 in "5555-TD01", M18AAR01, 440T1R16); several tanks with that code → name, then drawing
  const byCode = n.tanks.filter((t) => tokens.some((k) => k === t.code || k.endsWith('-' + t.code)) || (t.code.length >= 6 && e.includes(t.code)));
  if (byCode.length === 1) return byCode[0];
  if (byCode.length > 1) return byName(byCode) ?? byDrawing(byCode) ?? byCode[0];
  // 2. the drawing number, 3. the tank name (the follow-up file may use another code), 4. the only tank of the project
  return byDrawing(n.tanks) ?? byName(n.tanks) ?? single;
}
/** Unique key of a tank (two PAP tanks share the code TG01). */
export const tankKey = (t: Tank) => `${t.code}|${t.name}`;
