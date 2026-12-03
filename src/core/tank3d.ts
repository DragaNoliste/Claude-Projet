/**
 * 3D tank (shared core, pure: no three.js, no DOM). The viewer in src/features/tank3d only draws what is computed here.
 *
 *   - A parametric tank (diameter, height, courses, roof, rim, accessories) from a "geometry sheet" (stored, edited by the
 *     administrator). A missing value is deduced from the parts and the weights, and marked "estimé".
 *   - Each part (repère) of the tank becomes ONE element: classified by its section and designation (shell plate, bottom plate,
 *     roof, rim angle, nozzle, manway, ladder, platform, baffle), with a manual override for the parts the rules get wrong.
 *   - Delivery dates of the parts (stamp of the part, else the weekly snapshots, else the last known date) drive the animation;
 *     the delivered share at a date is weighted by kg exactly like partprogress.ts (the Avancement page).
 */
import { addDays } from './dates.ts';
import { figuresOf, type PartLine, type StageWeights } from './partprogress.ts';
import { STAGES, type StageKey } from './progress.ts';
import { keyPart } from './partstore.ts';
import type { WeekSnapshot } from './partweeks.ts';
import { weekMonday } from './partweeks.ts';

export type RoofType = 'open' | 'cone' | 'dome' | 'floating';
export type ElementKind = 'bottom' | 'shell' | 'roof' | 'rim' | 'nozzle' | 'manway' | 'ladder' | 'platform' | 'baffle';
export const ELEMENT_KINDS: readonly ElementKind[] = ['bottom', 'shell', 'roof', 'rim', 'nozzle', 'manway', 'ladder', 'platform', 'baffle'];
export const KIND_LABEL: Record<ElementKind, string> = { bottom: 'Fond', shell: 'Virole', roof: 'Toit', rim: 'Cornière de rive', nozzle: 'Piquage', manway: 'Trou d’homme', ladder: 'Échelle à crinoline', platform: 'Plateforme', baffle: 'Chicane' };
/** assembly order on screen when the dates are equal: bottom → shell → roof → rim → accessories */
const RANK: Record<ElementKind, number> = { bottom: 0, shell: 1, rim: 2, roof: 3, ladder: 4, platform: 5, manway: 6, nozzle: 7, baffle: 8 };

// ------------------------------------------------------------------ geometry sheet
export interface Course {
  /** height of the course, m */
  h: number;
  /** thickness, mm */
  t: number;
}
export interface TankParams {
  /** inside diameter, m */
  diameter: number;
  /** from bottom to top, m: the sum of the courses */
  courses: Course[];
  roof: RoofType;
  /** stagger of the vertical joints from one course to the next (0..1 of a plate) */
  stagger: number;
  /** nozzle size when the part gives none, DN mm */
  nozzleDn: number;
}
export interface GeoDoc {
  v: 1;
  project: string;
  code: string;
  /** only the values somebody typed: everything else is deduced */
  params: Partial<TankParams>;
  /** part id → element kind, or 'none' (hide the part): corrections of the automatic linking */
  kinds: Record<string, ElementKind | 'none'>;
  by?: string;
  at?: string;
}
export const geoKey = (project: string, code: string) => `tankgeo:${keyPart(project)}:${keyPart(code)}`;
export const emptyGeo = (project: string, code: string): GeoDoc => ({ v: 1, project, code, params: {}, kinds: {} });

const STEEL_KG_M3 = 7850;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// ------------------------------------------------------------------ classification of the parts
/** Element kind of a part from its section and designation; null = nothing to draw. */
export function classifyPart(p: Pick<PartLine, 'section' | 'des' | 'rep'>): ElementKind {
  const sec = norm(p.section);
  const d = norm(`${p.des} ${p.rep}`);
  const t = `${sec} ${d}`;
  if (/chicane|baffle/.test(t)) return 'baffle';
  if (/trou d.?homme|manway|manhole|\bmh\b|\bm\d{1,2}\b/.test(d)) return 'manway';
  if (/echelle|ladder|crinoline/.test(t)) return 'ladder';
  if (/plateforme|platform|walkway|passerelle|garde.?corps|handrail/.test(t)) return 'platform';
  if (/corniere|rim|wind girder|angle de rive|top angle/.test(t)) return 'rim';
  if (/piquage|nozzle|bride|flange|\bn\d{1,2}\b|raccord/.test(t)) return 'nozzle';
  if (/toit|roof|dome|couvercle|cover/.test(sec) || /toit|roof|dome/.test(d)) return 'roof';
  if (/fond|bottom|plancher|annulaire|annular|base/.test(sec) || /fond|bottom/.test(d)) return 'bottom';
  if (/virole|shell|course|robe/.test(sec) || /virole|shell|course/.test(d)) return 'shell';
  if (/access/.test(sec)) return 'nozzle';
  return 'shell';
}

export interface Element3D {
  id: string;
  partId: string;
  rep: string;
  label: string;
  kind: ElementKind;
  /** index among the elements of the same kind */
  index: number;
  count: number;
  kg: number;
  /** assembly rank (kind rank, then position in the parts list) */
  order: number;
  /** placement, in metres and radians (y up, angle counter-clockwise seen from above) */
  place: Placement;
}
export type Placement =
  | { shape: 'sector'; r0: number; r1: number; y: number; a0: number; a1: number }
  | { shape: 'wall'; r: number; y0: number; y1: number; a0: number; a1: number }
  | { shape: 'ring'; r: number; y: number; a0: number; a1: number; width: number }
  | { shape: 'cone'; r: number; y: number; h: number; a0: number; a1: number }
  | { shape: 'dome'; r: number; y: number; h: number; a0: number; a1: number }
  | { shape: 'pipe'; angle: number; y: number; radius: number; length: number; flange: boolean }
  | { shape: 'ladder'; angle: number; y0: number; y1: number }
  | { shape: 'platform'; r: number; y: number; a0: number; a1: number; width: number }
  | { shape: 'baffle'; angle: number; y0: number; y1: number; length: number };

export interface Model {
  params: TankParams;
  /** names of the values that were deduced, not typed ("diamètre", "hauteur"…) */
  estimated: string[];
  height: number;
  elements: Element3D[];
  /** parts that are not drawn (hidden by the administrator) */
  hidden: PartLine[];
}

/** Dimensions of the tank: the typed ones, else deduced from the weight of the shell parts. */
export function resolveParams(parts: readonly PartLine[], geo: Partial<TankParams> = {}, kinds: Record<string, ElementKind | 'none'> = {}): { params: TankParams; estimated: string[] } {
  const estimated: string[] = [];
  const shellKg = parts.filter((p) => (kinds[p.id] ?? classifyPart(p)) === 'shell').reduce((s, p) => s + p.kg * Math.max(1, p.qty), 0);
  const totalKg = parts.reduce((s, p) => s + p.kg, 0);
  const th = geo.courses?.length ? geo.courses.reduce((s, c) => s + c.t, 0) / geo.courses.length : 10;
  // shell area from weight (m²), height/diameter ~ 0.8 for a tank of unknown size
  const area = Math.max(20, (shellKg || totalKg * 0.5) / (STEEL_KG_M3 * (th / 1000)));
  let diameter = geo.diameter;
  let courses = geo.courses;
  if (!diameter && courses?.length) {
    const hh = courses.reduce((s, c) => s + c.h, 0);
    diameter = clamp(area / (Math.PI * hh), 2, 90);
    estimated.push('diamètre');
  } else if (!diameter) {
    diameter = clamp(Math.sqrt(area / (0.8 * Math.PI)), 2, 90);
    estimated.push('diamètre');
  }
  if (!courses?.length) {
    const hh = clamp(area / (Math.PI * diameter), 1.8, 40);
    const n = Math.max(1, Math.round(hh / 1.8));
    courses = Array.from({ length: n }, () => ({ h: hh / n, t: th }));
    estimated.push('hauteur et viroles');
  }
  const hasRoof = parts.some((p) => (kinds[p.id] ?? classifyPart(p)) === 'roof');
  let roof = geo.roof;
  if (!roof) {
    roof = hasRoof ? 'cone' : 'open';
    estimated.push('type de toit');
  } else if (roof === 'open' && hasRoof) {
    roof = 'cone';
    estimated.push('type de toit');
  }
  return { params: { diameter, courses, roof, stagger: geo.stagger ?? 0.5, nozzleDn: geo.nozzleDn ?? 150 }, estimated };
}

const TAU = Math.PI * 2;

/** The 3D model of a tank: one element per part, placed on the parametric tank. */
export function buildModel(parts: readonly PartLine[], geo: Partial<GeoDoc> = {}): Model {
  const kinds = geo.kinds ?? {};
  const { params, estimated } = resolveParams(parts, geo.params, kinds);
  const R = params.diameter / 2;
  const H = params.courses.reduce((s, c) => s + c.h, 0);
  const hidden: PartLine[] = [];
  const by = new Map<ElementKind, PartLine[]>();
  parts.forEach((p) => {
    const k = kinds[p.id] ?? classifyPart(p);
    if (k === 'none') {
      hidden.push(p);
      return;
    }
    by.set(k, [...(by.get(k) ?? []), p]);
  });
  const els: Element3D[] = [];
  const add = (kind: ElementKind, p: PartLine, i: number, n: number, place: Placement) => els.push({ id: `${kind}:${i}`, partId: p.id, rep: p.rep, label: `${p.rep} · ${p.des}`, kind, index: i, count: n, kg: p.kg * Math.max(1, p.qty), order: RANK[kind] * 10000 + parts.indexOf(p), place });

  const bottom = by.get('bottom') ?? [];
  bottom.forEach((p, i) => add('bottom', p, i, bottom.length, { shape: 'sector', r0: 0, r1: R, y: 0, a0: (i / bottom.length) * TAU, a1: ((i + 1) / bottom.length) * TAU }));

  const shell = by.get('shell') ?? [];
  if (shell.length) {
    const per = Math.max(1, Math.ceil(shell.length / params.courses.length));
    shell.forEach((p, i) => {
      const c = Math.min(params.courses.length - 1, Math.floor(i / per));
      const j = i % per;
      const inCourse = Math.min(per, shell.length - c * per);
      const y0 = params.courses.slice(0, c).reduce((s, x) => s + x.h, 0);
      const off = (c % 2) * params.stagger * (TAU / inCourse);
      add('shell', p, i, shell.length, { shape: 'wall', r: R, y0, y1: y0 + params.courses[c].h, a0: off + (j / inCourse) * TAU, a1: off + ((j + 1) / inCourse) * TAU });
    });
  }

  const roofParts = by.get('roof') ?? [];
  const rh = params.roof === 'dome' ? R * 0.2 : params.roof === 'floating' ? 0 : R * 0.1;
  const roofY = params.roof === 'floating' ? H * 0.8 : H;
  roofParts.forEach((p, i) =>
    add('roof', p, i, roofParts.length, params.roof === 'dome' ? { shape: 'dome', r: R, y: H, h: rh, a0: (i / roofParts.length) * TAU, a1: ((i + 1) / roofParts.length) * TAU } : params.roof === 'floating' ? { shape: 'sector', r0: 0, r1: R * 0.98, y: roofY, a0: (i / roofParts.length) * TAU, a1: ((i + 1) / roofParts.length) * TAU } : { shape: 'cone', r: R, y: H, h: rh, a0: (i / roofParts.length) * TAU, a1: ((i + 1) / roofParts.length) * TAU }),
  );

  const rim = by.get('rim') ?? [];
  rim.forEach((p, i) => add('rim', p, i, rim.length, { shape: 'ring', r: R, y: H, a0: (i / rim.length) * TAU, a1: ((i + 1) / rim.length) * TAU, width: 0.08 }));

  const nozzles = by.get('nozzle') ?? [];
  nozzles.forEach((p, i) => {
    const dn = parseDn(p.des) ?? params.nozzleDn;
    const frac = (i * 0.381966) % 1; // golden spread: nozzles never pile up
    add('nozzle', p, i, nozzles.length, { shape: 'pipe', angle: (i * 2.399963) % TAU, y: clamp(H * (0.12 + 0.72 * frac), 0.3, Math.max(0.4, H - 0.3)), radius: dn / 2000, length: 0.35 + dn / 1500, flange: true });
  });
  const manways = by.get('manway') ?? [];
  manways.forEach((p, i) => add('manway', p, i, manways.length, { shape: 'pipe', angle: 0.35 + i * 1.2, y: Math.min(0.9 + i * 0.1, H * 0.4), radius: (parseDn(p.des) ?? 600) / 2000, length: 0.3, flange: true }));
  (by.get('ladder') ?? []).forEach((p, i, a) => add('ladder', p, i, a.length, { shape: 'ladder', angle: 3.5 + i * 0.5, y0: 0, y1: H }));
  (by.get('platform') ?? []).forEach((p, i, a) => add('platform', p, i, a.length, { shape: 'platform', r: R, y: H, a0: 3.1 + i * 0.7, a1: 3.9 + i * 0.7, width: 1.0 }));
  (by.get('baffle') ?? []).forEach((p, i, a) => add('baffle', p, i, a.length, { shape: 'baffle', angle: (i / a.length) * Math.PI, y0: 0.1, y1: Math.max(0.5, H * 0.7), length: R * 1.6 }));

  els.sort((a, b) => a.order - b.order);
  return { params, estimated, height: H, elements: els, hidden };
}

/** "DN 150", "DN150", "Ø 200" in a designation. */
export function parseDn(text: string): number | null {
  const m = /(?:dn|ø|diam(?:etre)?\.?)\s*(\d{2,4})/i.exec(text);
  return m ? Number(m[1]) : null;
}

// ------------------------------------------------------------------ delivery dates
export type DateSource = 'tampon' | 'semaine' | 'estimé';
export interface Delivery {
  partId: string;
  /** YYYY-MM-DD; null = not delivered */
  date: string | null;
  source: DateSource | null;
}
const isoDay = (at: string) => at.slice(0, 10);

/**
 * Delivery date of each part. 1) the stamp of the part (its last change: who and when) when it is delivered; 2) otherwise the
 * weekly snapshots of the tank: parts are given to the weeks in assembly order until the delivered weight of the week is
 * reached; 3) otherwise the last known date. `fallback` = last known date (today, or the last closed week).
 */
export function deliveryDates(parts: readonly PartLine[], tankCode: string, snapshots: readonly WeekSnapshot[], fallback: string): Delivery[] {
  const out = new Map<string, Delivery>();
  const rest: PartLine[] = [];
  for (const p of parts) {
    if (p.delivered < 0.999) out.set(p.id, { partId: p.id, date: null, source: null });
    else if (p.upd?.at) out.set(p.id, { partId: p.id, date: isoDay(p.upd.at), source: 'tampon' });
    else rest.push(p);
  }
  const weeks = [...snapshots].sort((a, b) => a.week.localeCompare(b.week)).map((w) => ({ week: w.week, kg: w.tanks.find((t) => t.code === tankCode)?.deliveredKg ?? 0 }));
  const order = [...rest].sort((a, b) => RANK[classifyPart(a)] - RANK[classifyPart(b)] || parts.indexOf(a) - parts.indexOf(b));
  let cum = 0;
  let w = 0;
  for (const p of order) {
    cum += p.kg * Math.max(1, p.qty);
    while (w < weeks.length && weeks[w].kg < cum - 1e-6) w++;
    out.set(p.id, w < weeks.length ? { partId: p.id, date: addDays(weekMonday(weeks[w].week), 5), source: 'semaine' } : { partId: p.id, date: fallback, source: 'estimé' });
  }
  return parts.map((p) => out.get(p.id)!);
}

/** Remaining parts get dates spread between `from` and the planned end of the delivery (forecast mode). */
export function forecastDates(_parts: readonly PartLine[], deliveries: readonly Delivery[], from: string, to: string): Delivery[] {
  const remaining = deliveries.filter((d) => d.date === null);
  const n = remaining.length;
  if (!n) return [...deliveries];
  const days = Math.max(1, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000));
  const rank = new Map(remaining.map((d, i) => [d.partId, i]));
  return deliveries.map((d) => (d.date === null ? { partId: d.partId, date: addDays(from, Math.max(1, Math.round(((rank.get(d.partId)! + 1) / n) * days))), source: 'estimé' as const } : d));
}

export type PartState = 'delivered' | 'fabricating' | 'pending';
export interface Snapshot3D {
  date: string;
  /** state of each part at the date */
  states: Map<string, PartState>;
  deliveredShare: number;
  deliveredParts: number;
  total: number;
}

/** What is delivered at a date. The share is weighted by kg like partprogress.ts (identical at the end of the timeline). */
export function stateAt(parts: readonly PartLine[], deliveries: readonly Delivery[], date: string): Snapshot3D {
  const at = new Map(deliveries.map((d) => [d.partId, d]));
  const states = new Map<string, PartState>();
  let kg = 0;
  let del = 0;
  let n = 0;
  for (const p of parts) {
    kg += p.kg;
    const d = at.get(p.id);
    if (d?.date && d.date <= date) {
      states.set(p.id, 'delivered');
      del += p.kg * (p.delivered >= 0.999 ? p.delivered : 1); // a part forecast for this date counts as whole
      n++;
    } else {
      if (d && d.date === null) del += p.kg * p.delivered; // partly delivered, no date: counted like the Avancement page
      states.set(p.id, Object.values(p.stages).some((v) => v > 0) ? 'fabricating' : 'pending');
    }
  }
  return { date, states, deliveredShare: kg ? del / kg : 0, deliveredParts: n, total: parts.length };
}

/** First and last date of the timeline, and the ISO weeks in between (for the clickable time bar). */
export function timelineSpan(deliveries: readonly Delivery[], fallback: string): { from: string; to: string; dates: string[] } {
  const ds = deliveries.map((d) => d.date).filter((d): d is string => !!d).sort();
  const from = ds[0] ?? fallback;
  const to = ds.length ? (ds[ds.length - 1] > fallback ? ds[ds.length - 1] : fallback) : fallback;
  const dates: string[] = [];
  for (let d = from; d <= to && dates.length < 800; d = addDays(d, 1)) dates.push(d);
  return { from, to, dates };
}

// ------------------------------------------------------------------ stages (colour of a part in fabrication)
export const STAGE_ORDER = STAGES.map((s) => s.key) as StageKey[];
/** The stage a part is in: the first one not complete (the one being worked on), null when all are complete. */
export function currentStageOf(p: PartLine): StageKey | null {
  for (const k of STAGE_ORDER) if ((p.stages[k] ?? 0) < 0.999) return k;
  return null;
}
/** The stage of the tank being worked on: the first stage (in workshop order) that is started but not finished by weight. */
export function currentStageOfTank(parts: readonly PartLine[], w: StageWeights): StageKey | null {
  const f = figuresOf(parts, w);
  for (const k of STAGE_ORDER) {
    const v = f.stages[k];
    if (v !== null && v > 0 && v < 0.999) return k;
  }
  for (const k of STAGE_ORDER) {
    const v = f.stages[k];
    if (v !== null && v < 0.999) return k;
  }
  return null;
}

// ------------------------------------------------------------------ finding the parts of a tank
/** The part-by-part document of a tank of the tank pages: by client tag, then by name, then by number. */
export function findPartsDoc<T extends { code: string; name: string; clientTag: string }>(docs: readonly T[], tank: { tag?: string; name?: string; no?: string }): T | null {
  const same = (a: string | undefined, b: string | undefined) => !!a && !!b && norm(a).replace(/\s+/g, '') === norm(b).replace(/\s+/g, '');
  const exact = docs.find((d) => same(d.clientTag, tank.tag)) ?? docs.find((d) => same(d.name, tank.name)) ?? docs.find((d) => same(d.code, tank.no) || same(d.code, tank.name));
  if (exact) return exact;
  // last resort: the tank number "5555-TC01" ends like the equipment tag "V-55TC01", and the name starts the same
  const tail = norm(tank.no?.split('-').pop() ?? '').replace(/\s+/g, '');
  const name = norm(tank.name ?? '').replace(/\s+/g, '');
  if (tail.length < 3 || !name) return null;
  const hits = docs.filter((d) => norm(d.clientTag).replace(/\s+/g, '').endsWith(tail) && norm(d.name).replace(/\s+/g, '').startsWith(name));
  return hits.length === 1 ? hits[0] : null;
}

/** Parts that could not be linked to an element (for the administrator's list). */
export const hiddenParts = (m: Model) => m.hidden;
/** Share of the weight that is drawn. */
export const linkedShare = (parts: readonly PartLine[], m: Model) => {
  const tot = parts.reduce((s, p) => s + p.kg, 0);
  const shown = new Set(m.elements.map((e) => e.partId));
  return tot ? parts.filter((p) => shown.has(p.id)).reduce((s, p) => s + p.kg, 0) / tot : 1;
};

// ------------------------------------------------------------------ colours, four states, positions (legend, missing markers)
/** Distinct, stable colour of the part number `index` (golden angle on the hue), as #rrggbb. */
export function partColor(index: number): string {
  const h = ((index * 137.508) % 360) / 360;
  const s = 0.7;
  const l = 0.55;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Centre of an element in scene metres: x east, y up, z south (a point at angle a, radius r is (r·cos a, y, −r·sin a)). */
export function placeCenter(p: Placement, radius: number): [number, number, number] {
  const at = (r: number, a: number, y: number): [number, number, number] => [r * Math.cos(a), y, -r * Math.sin(a)];
  switch (p.shape) {
    case 'sector':
      return at((p.r0 + p.r1) / 2, (p.a0 + p.a1) / 2, p.y);
    case 'wall':
      return at(p.r, (p.a0 + p.a1) / 2, (p.y0 + p.y1) / 2);
    case 'ring':
    case 'platform':
      return at(p.r, (p.a0 + p.a1) / 2, p.y);
    case 'cone':
    case 'dome':
      return [0, p.y + p.h / 2, 0];
    case 'pipe':
      return at(radius + p.length / 2, p.angle, p.y);
    case 'ladder':
      return at(radius + 0.3, p.angle, (p.y0 + p.y1) / 2);
    case 'baffle':
      return [0, (p.y0 + p.y1) / 2, 0];
  }
}

export type PartStatus = 'livre' | 'partiel' | 'manque' | 'avenir';
export interface StatusSnapshot {
  status: Map<string, PartStatus>;
  counts: Record<PartStatus, number>;
  /** share of the quantity delivered (sum of qty × delivered) */
  qtyShare: number;
  /** share of the number of parts fully delivered */
  partShare: number;
}

/**
 * The four states of a part at a date:
 *  LIVRÉ (delivered by that date, or forecast by it), PARTIEL (partly delivered, from `partialFrom`),
 *  À VENIR (not delivered, its planned date `due` is still ahead), MANQUE (not delivered and the planned date is past or unknown).
 */
export function statusAt(parts: readonly PartLine[], deliveries: readonly Delivery[], date: string, opts: { due: string | null; partialFrom?: string }): StatusSnapshot {
  const at = new Map(deliveries.map((d) => [d.partId, d]));
  const status = new Map<string, PartStatus>();
  const counts: Record<PartStatus, number> = { livre: 0, partiel: 0, manque: 0, avenir: 0 };
  let qty = 0;
  let got = 0;
  for (const p of parts) {
    const d = at.get(p.id);
    const q = p.qty || 1;
    qty += q;
    let s: PartStatus;
    if (d?.date && d.date <= date) {
      s = 'livre';
      got += q;
    } else if (p.delivered > 0 && p.delivered < 0.999 && date >= (opts.partialFrom ?? '0000-00-00')) {
      s = 'partiel';
      got += q * p.delivered;
    } else s = opts.due && opts.due > date ? 'avenir' : 'manque';
    status.set(p.id, s);
    counts[s]++;
  }
  return { status, counts, qtyShare: qty ? got / qty : 0, partShare: parts.length ? counts.livre / parts.length : 0 };
}
