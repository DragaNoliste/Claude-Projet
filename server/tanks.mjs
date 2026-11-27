/**
 * Tanks API (/api/tanks…) — one identity per tank across every module (phase 2).
 *
 *   GET  /api/tanks                list of tanks with their figures (+ links to review, for the administrator)
 *   GET  /api/tanks/<id>           one tank: follow-up weeks, reports vs follow-up file, report lines, parts, photos
 *   PUT  /api/tanks/links          administrator: { kind: 'line' | 'excel', key, tankId | null | 'auto' }
 *   GET  /api/tanks/history?key=   administrator / manager: previous versions of a parts list / follow-up file
 *
 * Every figure is computed by the shared core (src/core/tanks.ts) from the stored documents: nothing is copied.
 * Rights: managers and the administrator see the lines of every space (read only); a "user" account with an
 * assigned space only sees the lines of that space.
 */
import * as core from '../src/core/index.ts';
import { q, tx } from './database.mjs';
import { record } from './audit.mjs';
import { publish } from './events.mjs';
import { json, send } from './http.mjs';

const parse = (v) => {
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

/** Documents visible to this account, then the core's tank data. */
export function load(me) {
  const space = me.role === 'user' && me.profile ? me.profile : null;
  const kv = (prefix) =>
    q.kvPrefix
      .all(prefix, prefix + '￿')
      .map((r) => [r.key, parse(r.value)])
      .filter(([, v]) => v);
  const users = parse(q.kvGet.get('users')?.value ?? '[]') ?? [];
  const settings = Object.fromEntries(kv('reportSettings:').map(([k, v]) => [k.split(':')[1], v]));
  const reports = kv('report:').map(([, v]) => v);
  const reportSpaces = Object.keys(settings)
    .filter((id) => !space || id === space)
    .map((id) => ({ id, settings: settings[id], reports: reports.filter((r) => r.ownerId === id).sort((a, b) => a.date.localeCompare(b.date)) }));
  const photoProjects = q.projList
    .all()
    .map((r) => parse(r.data))
    .filter((p) => p && (!space || (p.ownerId || 'khalid') === space))
    .map((p) => ({ id: p.id, name: p.name ?? '', designation: p.designation ?? '', photos: p.photos?.length ?? 0, ownerId: p.ownerId }));
  const links = { line: {}, excel: {} };
  for (const l of q.linksAll.all()) if (links[l.kind]) links[l.kind][l.key] = l.tank_id;
  const data = core.tankData({
    spaces: users,
    snapshots: kv('progress:').map(([, v]) => v),
    reportSpaces,
    nomenclatures: kv('nomenclature:').map(([, v]) => v),
    photoProjects,
    links,
  });
  return Object.assign(data, { reportSpaces });
}

export async function tanks(req, res, me, parts) {
  const m = req.method;
  const [id] = parts;
  const admin = me.role === 'admin';

  if (m === 'GET' && !id) {
    const d = load(me);
    return send(res, 200, {
      tanks: core.tankSummaries(d),
      // what the matching could not place: shown to the administrator for review
      review: admin ? core.unmatched(d) : null,
      spaces: [...new Set(d.lines.map((l) => l.space))],
    });
  }

  // Tank of an equipment text (activity line, photo project) or of a follow-up tank: used by the links between pages.
  if (m === 'GET' && id === 'resolve') {
    const url = new URL(req.url, 'http://localhost');
    const d = load(me);
    const excel = url.searchParams.get('excel');
    const tid = excel ? (d.reg.excel.get(excel)?.id ?? null) : core.matchEquipment(d.reg, url.searchParams.get('projet') ?? '', url.searchParams.get('equipement') ?? '', d.links);
    return send(res, 200, { id: tid });
  }

  if (m === 'GET' && id === 'history') {
    if (me.role === 'user') return send(res, 403, { error: 'Réservé aux managers et à l’administrateur.' });
    const url = new URL(req.url, 'http://localhost');
    const key = url.searchParams.get('key') ?? '';
    const vid = url.searchParams.get('id');
    if (vid) {
      const h = q.histGet.get(Number(vid));
      return send(res, 200, h ? { key: h.key, replaced: h.replaced, value: parse(h.value) } : null);
    }
    return send(res, 200, q.histList.all(key));
  }

  if (m === 'PUT' && id === 'links') {
    if (!admin) return send(res, 403, { error: 'Réservé à l’administrateur.' });
    const b = await json(req);
    if (!b || !['line', 'excel'].includes(b.kind) || typeof b.key !== 'string' || !b.key) return send(res, 400, { error: 'Lien invalide.' });
    const before = q.linksAll.all().find((l) => l.kind === b.kind && l.key === b.key);
    tx(() => {
      record(me, 'link', `link:${b.kind}:${b.key}`, before ? JSON.stringify(before.tank_id) : null, b.tankId === 'auto' ? null : JSON.stringify(b.tankId ?? null));
      if (b.tankId === 'auto') q.linkDel.run(b.kind, b.key);
      else q.linkPut.run(b.kind, b.key, b.tankId ?? null, me.id, Date.now());
    });
    publish({ type: 'link', key: `link:${b.kind}:${b.key}`, action: 'update', by: me.name, byId: me.id, at: Date.now(), client: String(req.headers['x-client'] ?? '') });
    return send(res, 200, { ok: true });
  }

  if (m === 'GET' && id) {
    const d = load(me);
    const t = core.tankDetail(d, id);
    if (!t) return send(res, 404, { error: 'Réservoir inconnu.' });
    const nom = d.nomenclatures.find((n) => core.normText(n.project) === core.normText(t.project));
    return send(res, 200, {
      ...t,
      nomenclature: nom ? { file: nom.file, importedAt: nom.importedAt, versions: q.histList.all(`nomenclature:${nom.project}`).length } : null,
    });
  }

  return send(res, 405, { error: 'Méthode non prise en charge.' });
}
