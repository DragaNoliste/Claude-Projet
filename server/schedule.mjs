/**
 * Schedule API (/api/schedule…): the planning of a project (Primavera style). Local mode only.
 *
 *   GET  /api/schedule                      projects that have a schedule: { project, updated, pending }
 *   GET  /api/schedule/<project>            { doc, updated } (doc = null when none yet)
 *   PUT  /api/schedule/<project>            administrator / manager: save the whole plan { doc, base }
 *                                           (base = "updated" of the version the change was made on, "new" = first save)
 *   POST /api/schedule/<project>/declare    anybody who may edit: { id, change } a real start / finish / progress;
 *                                           waits "to confirm" unless the author is a manager / the administrator
 *   POST /api/schedule/<project>/decide     administrator / manager: { id, decision: "confirm" | "reject", reason }
 *
 * The plan is one kv document `schedule:<project>` (no new table: nothing to migrate). Every change goes through the
 * audit log (who, when, value before) and the live events. Site accounts are refused by api.mjs before reaching this file.
 * The generic /api/kv route refuses `schedule:` writes (see api.mjs), so these rules cannot be bypassed.
 */
import * as core from '../src/core/index.ts';
import { q, tx } from './database.mjs';
import { record } from './audit.mjs';
import { publish } from './events.mjs';
import { json, send } from './http.mjs';

const PREFIX = 'schedule:';
const manager = (me) => me.role === 'admin' || me.role === 'manager';
const parse = (v) => {
  try {
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
};

/** Saves a new version of the plan (audit + live event). Returns the new "updated". */
function save(me, client, key, cur, doc) {
  const value = JSON.stringify(doc);
  const updated = Math.max(Date.now(), (cur?.updated ?? 0) + 1);
  tx(() => {
    record(me, 'kv', key, cur?.value ?? null, value);
    q.kvPut.run(key, value, updated);
  });
  publish({ type: 'kv', key, action: cur ? 'update' : 'create', by: me.name, byId: me.id, at: Date.now(), client, updated });
  return updated;
}

export async function schedule(req, res, me, parts) {
  const m = req.method;
  const [project, action] = parts;
  const client = String(req.headers['x-client'] ?? '');

  if (!project) {
    if (m !== 'GET') return send(res, 405, { error: 'Méthode non prise en charge.' });
    const rows = q.kvPrefixVersions.all(PREFIX, PREFIX + '￿').map((r) => {
      const d = parse(r.value);
      return { project: d?.project ?? r.key.slice(PREFIX.length), updated: r.updated, pending: d ? core.pendingConfirmations(d).length : 0 };
    });
    return send(res, 200, rows);
  }

  const key = PREFIX + core.keyPart(project);
  const cur = q.kvRow.get(key);

  if (m === 'GET' && !action) return send(res, 200, { doc: parse(cur?.value), updated: cur?.updated ?? null });

  if (m === 'PUT' && !action) {
    if (!manager(me)) return send(res, 403, { error: 'Seuls l’administrateur et les managers modifient le planning.' });
    const body = await json(req);
    const clean = core.sanitizeSchedule(body?.doc, project);
    if (!clean.ok) return send(res, 400, { error: clean.error });
    const base = body?.base;
    if (base !== undefined && (base === 'new' ? !!cur : !cur || String(cur.updated) !== String(base))) {
      // someone else saved in between: an expected answer, the page shows their version
      return send(res, 200, { conflict: true, updated: cur?.updated ?? null, doc: parse(cur?.value) });
    }
    // a plan saved by someone else keeps its pending declarations: the client cannot confirm by editing the plan
    const before = parse(cur?.value);
    const doc = manager(me) ? clean.doc : before;
    return send(res, 200, { ok: true, updated: save(me, client, key, cur, doc) });
  }

  if (m === 'POST' && action === 'declare') {
    if (!cur) return send(res, 404, { error: 'Pas de planning pour ce projet.' });
    const b = await json(req);
    const now = new Date().toISOString();
    const r = core.declareProgress(parse(cur.value), String(b?.id ?? ''), b?.change ?? {}, me.name, now, manager(me));
    if (!r.ok) return send(res, 400, { error: r.error });
    return send(res, 200, { ok: true, doc: r.doc, updated: r.doc === parse(cur.value) ? cur.updated : save(me, client, key, cur, r.doc) });
  }

  if (m === 'POST' && action === 'decide') {
    if (!manager(me)) return send(res, 403, { error: 'Seuls l’administrateur et les managers confirment.' });
    if (!cur) return send(res, 404, { error: 'Pas de planning pour ce projet.' });
    const b = await json(req);
    const decision = b?.decision === 'reject' ? 'reject' : b?.decision === 'confirm' ? 'confirm' : null;
    if (!decision) return send(res, 400, { error: 'Décision inconnue.' });
    const r = core.decideConfirmation(parse(cur.value), String(b?.id ?? ''), decision, me.name, new Date().toISOString(), String(b?.reason ?? '').slice(0, 300));
    if (!r.ok) return send(res, 400, { error: r.error });
    return send(res, 200, { ok: true, doc: r.doc, updated: save(me, client, key, cur, r.doc) });
  }

  return send(res, 404, { error: 'Route inconnue.' });
}
