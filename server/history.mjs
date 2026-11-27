/**
 * History of the changes and automatic backups (phase 3).
 *
 *   GET  /api/audit?key=report:khalid:&account=&days=30&limit=300   list (administrator, manager)
 *   GET  /api/audit/<id>                                              one entry with the value BEFORE (administrator, manager)
 *   POST /api/audit/<id>/restore                                      administrator: put that value back (itself recorded)
 *   GET  /api/backups                                                 administrator: automatic backups on disk
 */
import { q, tx } from './database.mjs';
import { send } from './http.mjs';
import { record } from './audit.mjs';
import { publish } from './events.mjs';
import { listBackups } from './backup.mjs';

const parse = (v) => {
  try {
    return v ? JSON.parse(v) : null;
  } catch {
    return v;
  }
};

export function history(req, res, me, kind, parts, url) {
  const m = req.method;
  if (me.role === 'user') return send(res, 403, { error: 'Réservé aux managers et à l’administrateur.' });

  if (kind === 'backups') {
    if (me.role !== 'admin') return send(res, 403, { error: 'Réservé à l’administrateur.' });
    return send(res, 200, listBackups());
  }

  const [id, action] = parts;
  if (m === 'GET' && !id) {
    const key = url.searchParams.get('key') ?? '';
    const account = url.searchParams.get('account') ?? '';
    const days = Number(url.searchParams.get('days') || 30);
    const limit = Math.min(1000, Number(url.searchParams.get('limit') || 300));
    return send(res, 200, q.auditList.all(key, key, account, account, Date.now() - days * 86400000, limit));
  }
  const entry = q.auditGet.get(Number(id));
  if (!entry) return send(res, 404, { error: 'Entrée inconnue.' });
  if (m === 'GET' && !action) return send(res, 200, { ...entry, before: parse(entry.before) });

  if (m === 'POST' && action === 'restore') {
    if (me.role !== 'admin') return send(res, 403, { error: 'Réservé à l’administrateur.' });
    const value = entry.before;
    const updated = Date.now();
    tx(() => {
      if (entry.key.startsWith('project:')) {
        const pid = entry.key.slice(8);
        record(me, 'restore', entry.key, q.projGet.get(pid)?.data ?? null, value);
        if (value === null) q.projDel.run(pid);
        else q.projPut.run(pid, value, updated);
      } else {
        const cur = q.kvRow.get(entry.key);
        if (cur) q.histPut.run(entry.key, cur.value, updated, me.id);
        record(me, 'restore', entry.key, cur?.value ?? null, value);
        if (value === null) q.kvDel.run(entry.key);
        else q.kvPut.run(entry.key, value, Math.max(updated, (cur?.updated ?? 0) + 1));
      }
    });
    publish({ type: entry.key.startsWith('project:') ? 'project' : 'kv', key: entry.key, action: 'restore', by: me.name, byId: me.id, at: updated, client: '' });
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: 'Méthode non prise en charge.' });
}
