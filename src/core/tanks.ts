/**
 * Tanks — one identity shared by every module (shared core, browser + server).
 *
 * The physical tanks are the lines of the equipment lists ("5555-TB01 | SUMP TANK | M76AAR15").
 * Every other source is MATCHED to them, never copied:
 *   - weekly Excel follow-up (PAP: TB01 = end of the number; SMP: M18AAR01 = client tag; PAT: the only tank),
 *   - parts lists (nomenclatures),
 *   - activity lines of the daily reports (equipment text),
 *   - photo projects ("PAP-M76CAR06" or the equipment text).
 * The registry is recalculated from the data each time: only the links chosen by hand by the administrator
 * are stored (TankLinks), so there is no second copy of the equipment lists.
 */
import type { Activity, DailyReport, ReportSettings, Status } from '../features/reports/types.ts';
import type { EquipmentGroup } from '../features/spaces/projectList.ts';
import type { ProgressSnapshot, Section, Tank as ExcelTank } from '../features/progress/parse.ts';
import type { Nomenclature, Part } from '../features/progress/nomenclature.ts';
import { isFilled, moText, moSlots, splitEquip, statusOf } from './activities.ts';
import { isoWeekOf } from './dates.ts';
import { lineHours } from './manpower.ts';
import { PROGRESS_KEYS, stageOfLine, type ProgressKey, type StageKey, type TankStatus } from './progress.ts';
import { lineKg, piecesQtyText, workedAll } from './weight.ts';

// ------------------------------------------------------------------ identity and text matching
/** Upper case, no accents, single spaces. */
export const normText = (s: string) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
const STOP = new Set(['TANK', 'TANKS', 'BAC', 'RESERVOIR', 'THE', 'OF', 'DE', 'DU', 'LA', 'LE']);
const words = (s: string) =>
  new Set(
    normText(s)
      .split(' ')
      .filter((w) => w && !STOP.has(w)),
  );
/** Same kind of equipment? ("Weak Clarifier Overflow" ≈ "WEAK CLARIFIER OVERFLOW TANK"; "Product Acid Pumping" ≠ "Strong Acid Aging") */
export function sameName(a: string, b: string) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  const inter = [...x].filter((w) => y.has(w)).length;
  return inter / Math.min(x.size, y.size) >= 0.99 || inter / new Set([...x, ...y]).size >= 0.6;
}
const slug = (s: string) => normText(s).replace(/ /g, '-');

export interface TankRef {
  /** stable identifier, e.g. "PAP:5555-TB01:M76AAR15" */
  id: string;
  /** project / list group: PAP, SMP, PAT, CHEMITECS… */
  project: string;
  /** client number "5555-TB01" */
  no: string;
  name: string;
  /** client tag "M76AAR15" */
  tag: string;
  /** spaces whose equipment list holds it */
  spaces: string[];
  /** 'list' = equipment list; 'excel' = only in a follow-up file (not matched to the list) */
  source: 'list' | 'excel';
}

/** Links chosen by hand (administrator): key → tank id, or null = "belongs to no tank". */
export interface TankLinks {
  line?: Record<string, string | null>;
  excel?: Record<string, string | null>;
}
export const lineLinkKey = (projet: string, equipement: string) => `${normText(projet)}|${normText(equipement)}`;
export const excelLinkKey = (project: string, t: Pick<ExcelTank, 'code' | 'group'>) => `${normText(project)}|${normText(t.code)}|${normText(t.group)}`;

export const tankId = (project: string, no: string, tag: string, name: string) => `${slug(project)}:${slug(no) || '-'}:${slug(tag || name) || '-'}`;

/** How a follow-up tank was matched to the list. */
export type MatchHow = 'manual' | 'code' | 'tag' | 'single' | 'none';

export interface Registry {
  tanks: TankRef[];
  byId: Map<string, TankRef>;
  /** Excel tank (project | code | family) → tank id + how */
  excel: Map<string, { id: string; how: MatchHow }>;
}

export interface RegistryInput {
  spaces: { id: string; equipment?: EquipmentGroup[] }[];
  /** all imported weekly snapshots (every week) */
  snapshots: ProgressSnapshot[];
  links?: TankLinks;
}

/** The tanks of the equipment lists + the follow-up tanks that match none of them. */
export function buildRegistry({ spaces, snapshots, links = {} }: RegistryInput): Registry {
  const byId = new Map<string, TankRef>();
  for (const sp of spaces)
    for (const g of sp.equipment ?? [])
      for (const it of g.items) {
        const id = tankId(g.group, it.no, it.tag, it.name);
        const t = byId.get(id) ?? { id, project: g.group.trim(), no: it.no.trim(), name: it.name.trim(), tag: it.tag.trim(), spaces: [], source: 'list' as const };
        if (!t.spaces.includes(sp.id)) t.spaces.push(sp.id);
        byId.set(id, t);
      }
  const listOf = (project: string) => [...byId.values()].filter((t) => t.source === 'list' && normText(t.project) === normText(project));

  const excel = new Map<string, { id: string; how: MatchHow }>();
  const projects = [...new Set(snapshots.map((s) => s.code))];
  for (const p of projects) {
    // every tank of this project seen in any week (codes and families do not change between weeks)
    const seen = new Map<string, ExcelTank>();
    for (const s of snapshots.filter((x) => x.code === p)) for (const t of s.tanks) seen.set(excelLinkKey(p, t), t);
    const list = listOf(p);
    for (const [key, t] of seen) {
      const manual = links.excel?.[key];
      if (manual !== undefined) {
        if (manual && byId.has(manual)) excel.set(key, { id: manual, how: 'manual' });
        else excel.set(key, { id: ensureExcelOnly(byId, p, t), how: 'manual' });
        continue;
      }
      const code = normText(t.code);
      const one = (l: TankRef[]) => (l.length === 1 ? l[0] : undefined);
      const byCode = one(list.filter((x) => normText(x.no).split(' ').pop() === code && sameName(x.name, t.group || t.name)));
      const byTag = one(list.filter((x) => normText(x.tag) === code));
      const single = list.length === 1 && seen.size === 1 ? list[0] : undefined;
      const hit = byCode ? { id: byCode.id, how: 'code' as const } : byTag ? { id: byTag.id, how: 'tag' as const } : single ? { id: single.id, how: 'single' as const } : null;
      excel.set(key, hit ?? { id: ensureExcelOnly(byId, p, t), how: 'none' });
    }
  }
  const tanks = [...byId.values()].sort((a, b) => a.project.localeCompare(b.project) || a.no.localeCompare(b.no) || a.tag.localeCompare(b.tag));
  return { tanks, byId, excel };
}

function ensureExcelOnly(byId: Map<string, TankRef>, project: string, t: ExcelTank) {
  const id = `${slug(project)}:XLS:${slug(t.code)}:${slug(t.group || t.name)}`;
  if (!byId.has(id)) byId.set(id, { id, project, no: t.code, name: t.group || t.name, tag: '', spaces: [], source: 'excel' });
  return id;
}

/**
 * Tank of an equipment text (activity line, photo project). Order: manual link; same number + tag + name;
 * same number in the project's list; same tag; "PAP-M76CAR06" (project-tag); the only tank of the project.
 */
export function matchEquipment(reg: Registry, projet: string, equipement: string, links: TankLinks = {}): string | null {
  const manual = links.line?.[lineLinkKey(projet, equipement)];
  if (manual !== undefined) return manual && reg.byId.has(manual) ? manual : null;
  const text = equipement.trim();
  if (!text) return null;
  const list = reg.tanks.filter((t) => t.source === 'list');
  const inProject = projet ? list.filter((t) => normText(t.project) === normText(projet)) : list;
  const one = (l: TankRef[]) => (l.length === 1 ? l[0].id : null);
  const e = splitEquip(text);
  if (text.includes('|')) {
    const full = one(list.filter((t) => normText(t.no) === normText(e.no) && normText(t.tag) === normText(e.tag) && normText(t.name) === normText(e.name)));
    if (full) return full;
    const no = one(inProject.filter((t) => normText(t.no) === normText(e.no)));
    if (no) return no;
    const tag = one(inProject.filter((t) => normText(t.tag) === normText(e.tag)));
    if (tag) return tag;
  } else {
    // photo projects: "PAP-M76CAR06", "SMP-M18AAR02"
    const m = /^([A-Za-z ]+)-(.+)$/.exec(text);
    const proj = m ? list.filter((t) => normText(t.project) === normText(m[1])) : inProject;
    const code = normText(m ? m[2] : text);
    const hit = one(proj.filter((t) => normText(t.tag) === code)) ?? one(proj.filter((t) => normText(t.no) === code || normText(t.no).endsWith(' ' + code)));
    if (hit) return hit;
  }
  return projet && inProject.length === 1 ? inProject[0].id : null;
}

// ------------------------------------------------------------------ activity per tank
export interface SpaceData {
  id: string;
  settings: ReportSettings;
  reports: DailyReport[];
}

export interface TankLine {
  space: string;
  date: string;
  /** ISO week "2026-W48" */
  week: string;
  reportId: string;
  activityId: string;
  type: Activity['type'];
  projet: string;
  equipement: string;
  activite: string;
  phase: string;
  /** workshop stage of the line (phase or text), null = other work */
  stage: ProgressKey | null;
  avancement: number | null;
  status: Status;
  mo: string;
  people: number;
  hours: number;
  /** weight of the chosen repères (kg) and weight worked that day (kg) */
  kg: number;
  worked: number;
  pieces: string;
  photos: string[];
  depuis: string;
}

const weekOf = (iso: string) => {
  const w = isoWeekOf(iso);
  return `${w.year}-W${String(w.week).padStart(2, '0')}`;
};

/** Every activity line of every visible report, with its tank (lines of no known tank: tankId null). */
export function tankLines(reg: Registry, spaces: SpaceData[], links: TankLinks = {}) {
  const out: (TankLine & { tankId: string | null })[] = [];
  for (const sp of spaces) {
    const worked = workedAll(sp.reports);
    for (const r of sp.reports) {
      const w = new Map((worked.get(r.date) ?? []).map((l) => [l.a.id, l.worked]));
      for (const a of r.activities) {
        if (!isFilled(a)) continue;
        out.push({
          tankId: matchEquipment(reg, a.projet, a.equipement, links),
          space: sp.id,
          date: r.date,
          week: weekOf(r.date),
          reportId: r.id,
          activityId: a.id,
          type: a.type,
          projet: a.projet,
          equipement: a.equipement,
          activite: a.activite,
          phase: a.phase ?? '',
          stage: a.type === 'ACTIVITE' ? stageOfLine(a) : null,
          avancement: a.avancement,
          status: statusOf(a),
          mo: moText(moSlots(a, sp.settings.metiers)) || a.mo,
          people: Math.max(0, parseInt(a.nbr, 10) || 0),
          hours: lineHours(a, sp.settings),
          kg: lineKg(a),
          worked: w.get(a.id) ?? 0,
          pieces: piecesQtyText(a) || a.repere,
          photos: r.photos.filter((p) => p.activityId === a.id).map((p) => p.id),
          depuis: a.depuis,
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ per tank: summary and detail
export interface ExcelWeek {
  week: string;
  file: string;
  weight: number;
  stages: Record<StageKey, number | null>;
  delivered: number;
  status: TankStatus;
  sections?: Section[];
  weld?: { total: number; done: number };
  /** how values were obtained (welding from the WELDING sheets or deduced) */
  source?: ExcelTank['source'];
}

export interface TankSummary extends TankRef {
  /** latest weekly follow-up figures (null = no follow-up file for this tank) */
  excel: (ExcelWeek & { code: string; how: MatchHow }) | null;
  lines: number;
  days: number;
  firstDate: string | null;
  lastDate: string | null;
  /** current waiting items (latest report of each space) */
  waiting: number;
  hours: number;
  /** kg worked (repères × progress gained) */
  workedKg: number;
  /** productivity: kg worked ÷ hours, on the lines that have repères (same lines on both sides) */
  kgPerHour: number | null;
  photos: number;
  spacesWithLines: string[];
}

export interface CompareRow {
  week: string;
  key: ProgressKey;
  /** tonnes gained in the follow-up file that week (null = previous week unknown) */
  excelT: number | null;
  /** tonnes worked in the daily reports (repères × progress), and number of lines of that stage */
  reportT: number;
  reportLines: number;
  /** excel-only: the file progressed, no line declared; reports-only: lines declared, the file did not move */
  flag: 'ok' | 'excel-only' | 'reports-only';
}

export interface TankDetail extends TankSummary {
  weeks: ExcelWeek[];
  compare: CompareRow[];
  lines: number;
  history: TankLine[];
  parts: (Part & { id: string; lines: number; qtyWorked: number; lastDate: string | null; maxProgress: number | null })[];
  photoProjects: { id: string; name: string; photos: number }[];
}

export interface PhotoProjectRef {
  id: string;
  name: string;
  designation: string;
  photos: number;
  ownerId?: string;
}

export interface TankData {
  reg: Registry;
  lines: (TankLine & { tankId: string | null })[];
  snapshots: ProgressSnapshot[];
  nomenclatures: Nomenclature[];
  photoProjects: PhotoProjectRef[];
  links: TankLinks;
}

/** Everything needed by the Tank pages, from the stored documents. */
export function tankData(input: RegistryInput & { reportSpaces: SpaceData[]; nomenclatures: Nomenclature[]; photoProjects: PhotoProjectRef[] }): TankData {
  const links = input.links ?? {};
  const reg = buildRegistry(input);
  return { reg, lines: tankLines(reg, input.reportSpaces, links), snapshots: input.snapshots, nomenclatures: input.nomenclatures, photoProjects: input.photoProjects, links };
}

/** Weekly follow-up of one tank, oldest first. */
export function excelWeeks(d: TankData, id: string): (ExcelWeek & { code: string; how: MatchHow })[] {
  const out: (ExcelWeek & { code: string; how: MatchHow })[] = [];
  for (const s of [...d.snapshots].sort((a, b) => a.week.localeCompare(b.week)))
    for (const t of s.tanks) {
      const m = d.reg.excel.get(excelLinkKey(s.code, t));
      if (m?.id !== id) continue;
      out.push({
        week: s.week,
        file: s.file,
        code: t.code,
        how: m.how,
        weight: t.weight,
        stages: t.stages,
        delivered: t.delivered,
        status: t.status,
        sections: t.sections,
        weld: t.weld,
        source: t.source,
      });
    }
  return out;
}

export function tankSummaries(d: TankData): TankSummary[] {
  const byTank = new Map<string, TankLine[]>();
  for (const l of d.lines) if (l.tankId) byTank.set(l.tankId, [...(byTank.get(l.tankId) ?? []), l]);
  const lastReport = new Map<string, string>();
  for (const l of d.lines) if ((lastReport.get(l.space) ?? '') < l.date) lastReport.set(l.space, l.date);
  return d.reg.tanks.map((t) => {
    const lines = byTank.get(t.id) ?? [];
    const acts = lines.filter((l) => l.type === 'ACTIVITE');
    const withKg = acts.filter((l) => l.kg > 0);
    const kgHours = withKg.reduce((s, l) => s + l.hours, 0);
    const dates = [...new Set(acts.map((l) => l.date))].sort();
    const weeks = excelWeeks(d, t.id);
    return {
      ...t,
      excel: weeks[weeks.length - 1] ?? null,
      lines: acts.length,
      days: dates.length,
      firstDate: dates[0] ?? null,
      lastDate: dates[dates.length - 1] ?? null,
      waiting: lines.filter((l) => l.type === 'ATTENTE' && lastReport.get(l.space) === l.date).length,
      hours: acts.reduce((s, l) => s + l.hours, 0),
      workedKg: acts.reduce((s, l) => s + l.worked, 0),
      kgPerHour: kgHours > 0 ? withKg.reduce((s, l) => s + l.worked, 0) / kgHours : null,
      photos: lines.reduce((s, l) => s + l.photos.length, 0) + d.photoProjects.filter((p) => matchEquipment(d.reg, '', p.name, d.links) === t.id).reduce((s, p) => s + p.photos, 0),
      spacesWithLines: [...new Set(lines.map((l) => l.space))],
    };
  });
}

/** Parts list of a tank: the nomenclature tank of its follow-up code (and family), else of its tag / number. */
function partsOf(d: TankData, t: TankRef, code: string | null): Part[] {
  const n = d.nomenclatures.find((x) => normText(x.project) === normText(t.project));
  if (!n) return [];
  const exact = code ? n.tanks.filter((x) => normText(x.code) === normText(code)) : [];
  const pick = exact.length > 1 ? (exact.find((x) => sameName(x.name, t.name)) ?? exact[0]) : exact[0];
  const alt = pick ?? n.tanks.find((x) => normText(x.code) === normText(t.tag) || normText(x.code) === normText(t.no).split(' ').pop());
  return alt?.parts ?? (n.tanks.length === 1 ? n.tanks[0].parts : []);
}

/** Stable identifier of a part of a tank (repère + designation + its rank when the list repeats it). */
export const componentId = (tank: string, p: Pick<Part, 'rep' | 'des'>, rank = 0) => `${tank}#${slug(p.rep)}#${slug(p.des)}${rank ? `#${rank + 1}` : ''}`;

export function tankDetail(d: TankData, id: string): TankDetail | null {
  const t = d.reg.byId.get(id);
  if (!t) return null;
  const sum = tankSummaries(d).find((x) => x.id === id)!;
  const weeks = excelWeeks(d, id);
  const history = d.lines.filter((l) => l.tankId === id).sort((a, b) => b.date.localeCompare(a.date) || a.space.localeCompare(b.space));
  const acts = history.filter((l) => l.type === 'ACTIVITE');

  // daily reports vs follow-up file, per week and stage
  const compare: CompareRow[] = [];
  const reportWeeks = new Set(acts.map((l) => l.week));
  const allWeeks = [...new Set([...weeks.map((w) => w.week), ...reportWeeks])].sort();
  for (const wk of allWeeks) {
    const cur = weeks.find((w) => w.week === wk);
    const prev = [...weeks].reverse().find((w) => w.week < wk);
    for (const key of PROGRESS_KEYS) {
      const v = (w?: ExcelWeek) => (w ? (key === 'delivered' ? w.delivered : w.stages[key]) : null);
      const a = v(cur);
      const b = v(prev);
      const excelT = cur && prev && a !== null && b !== null ? (a - b) * cur.weight : null;
      const ls = acts.filter((l) => l.week === wk && l.stage === key);
      const reportT = ls.reduce((s, l) => s + l.worked, 0) / 1000;
      if (excelT === null && !ls.length) continue;
      const moved = excelT !== null && excelT > Math.max(0.05, (cur?.weight ?? 0) * 0.005);
      const flag = moved && !ls.length ? 'excel-only' : ls.length && excelT !== null && !moved ? 'reports-only' : 'ok';
      compare.push({ week: wk, key, excelT, reportT, reportLines: ls.length, flag });
    }
  }

  // parts list with what the reports say about each part
  const parts = partsOf(d, t, sum.excel?.code ?? null);
  const seen = new Map<string, number>();
  const partRows = parts.map((p) => {
    const k = `${slug(p.rep)}#${slug(p.des)}`;
    const rank = seen.get(k) ?? 0;
    seen.set(k, rank + 1);
    const mine = acts.filter((l) => l.pieces.split(/,\s*/).some((x) => normText(x.replace(/\s*×\d+$/, '')) === normText(p.rep)));
    const qty = mine.reduce((s, l) => s + (Number(new RegExp(`(?:^|,\\s*)${p.rep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*×(\\d+)`).exec(l.pieces)?.[1]) || 1), 0);
    return {
      ...p,
      id: componentId(id, p, rank),
      lines: mine.length,
      qtyWorked: qty,
      lastDate: mine[0]?.date ?? null,
      maxProgress: mine.length ? Math.max(...mine.map((l) => l.avancement ?? 0)) : null,
    };
  });

  return {
    ...sum,
    weeks,
    compare,
    history,
    parts: partRows,
    photoProjects: d.photoProjects.filter((p) => matchEquipment(d.reg, '', p.name, d.links) === id).map((p) => ({ id: p.id, name: p.name, photos: p.photos })),
  };
}

/** Texts and follow-up tanks the matching could not place, for the administrator's review. */
export function unmatched(d: TankData) {
  const lines = new Map<string, { key: string; projet: string; equipement: string; count: number }>();
  for (const l of d.lines)
    if (!l.tankId && l.equipement.trim()) {
      const key = lineLinkKey(l.projet, l.equipement);
      const x = lines.get(key) ?? { key, projet: l.projet, equipement: l.equipement, count: 0 };
      x.count++;
      lines.set(key, x);
    }
  const excel: { key: string; project: string; code: string; group: string; how: MatchHow; id: string }[] = [];
  const seen = new Set<string>();
  for (const s of d.snapshots)
    for (const t of s.tanks) {
      const key = excelLinkKey(s.code, t);
      const m = d.reg.excel.get(key);
      if (seen.has(key) || !m || (m.how !== 'none' && m.how !== 'single')) continue;
      seen.add(key);
      excel.push({ key, project: s.code, code: t.code, group: t.group, how: m.how, id: m.id });
    }
  return { lines: [...lines.values()].sort((a, b) => b.count - a.count), excel };
}
