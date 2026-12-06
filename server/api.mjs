/**
 * Data API (/api/…): health, projects, kv (reports, settings…), blobs (images).
 * Rights: signed-in account required; writing needs the "modification" right;
 * a "user" account with an assigned data space only sees / changes that space.
 */
import path from 'node:path';
import { DB_FILE, ROOT } from './config.mjs';
import { q, tx } from './database.mjs';
import { json, readBody, send } from './http.mjs';
import { accounts, auth, sessionAccount } from './auth.mjs';
import { tanks } from './tanks.mjs';
import { lastChange, record } from './audit.mjs';
import { publish, subscribe } from './events.mjs';
import { history } from './history.mjs';
import { performanceApi } from './performance.mjs';
import { schedule } from './schedule.mjs';
import { structureChange } from '../src/core/index.ts';

/** Parts (creation, identity, weight, deletion) are kept for the administrator and the accounts he gave that right to. */
const mayEditParts = (me) => me.role === 'admin' || (me.role !== 'site' && !!me.can_parts && !!me.can_edit);
const parse = (s) => {
  try {
    return s === null || s === undefined || s === '' ? null : JSON.parse(s);
  } catch {
    return Symbol('unreadable'); // not a document: counts as a structural change
  }
};
const PARTS_DENIED = 'Seul l’administrateur (ou un compte autorisé par lui) peut créer, modifier ou supprimer des pièces.';

/** Reference data whose previous version is kept on each overwrite (kv_history). */
const VERSIONED = /^(nomenclature|progress):/;
const keepVersion = (key, next, by) => {
  if (!VERSIONED.test(key)) return;
  const cur = q.kvGet.get(key);
  if (cur && cur.value !== next) q.histPut.run(key, cur.value, Date.now(), by);
};

const SITE_READ = /^(partprogress|partweights|partsite|partreceipt|journeycat|journeypart|journeyev):/;
const SITE_WRITE = /^(partsite|partreceipt|journeyev):/;
/** What a "site" account may call. Anything not listed is refused. */
const siteAllowed = (m, kind, key, url) => {
  if (kind === 'events') return m === 'GET';
  if (kind === 'kv') {
    if (m === 'GET') return key ? SITE_READ.test(key) : SITE_READ.test(url.searchParams.get('prefix') ?? '');
    return !!key && key !== '_bulk' && SITE_WRITE.test(key) && (m === 'PUT' || m === 'DELETE');
  }
  if (kind === 'blobs') return !!key && key !== '_delete' && /^receipt:/.test(key) && (m === 'GET' || m === 'PUT');
  return false;
};

export async function api(req, res, url) {
  const parts = url.pathname.split('/').slice(2).map(decodeURIComponent); // after /api/
  const [kind, key] = parts;
  const m = req.method;

  if (kind === 'health') return send(res, 200, { ok: true, storage: 'sqlite', auth: true, ...(sessionAccount(req) ? { file: path.relative(ROOT, DB_FILE), ...q.counts.get() } : {}) });
  if (kind === 'auth') return auth(req, res, key);

  // Everything else needs a signed-in account; writing needs the "modification" right.
  const me = sessionAccount(req);
  if (!me) return send(res, 401, { error: 'Connexion requise.' });
  if (kind === 'accounts') return me.role === 'admin' ? accounts(req, res, me, key) : send(res, 403, { error: 'Réservé à l’administrateur.' });
  if (m !== 'GET' && !(me.role === 'admin' || me.can_edit)) return send(res, 403, { error: 'Lecture seule : demandez le droit de modification à l’administrateur.' });

  /** the browser tab that made a change (it ignores its own live events) */
  const client = String(req.headers['x-client'] ?? '');

  // Site staff: only the parts follow-up. Reads progress, reads and writes the site columns and the receipt
  // documents (bon de réception); nothing else (no reports, costs, tanks, photos, history, restore).
  if (me.role === 'site' && !siteAllowed(m, kind, key, url)) return send(res, 403, { error: 'Accès réservé au suivi chantier.' });

  // Live updates (phase 3)
  if (kind === 'events' && m === 'GET') return subscribe(req, res, me);
  // History of the changes, automatic backups (phase 3)
  if (kind === 'audit' || kind === 'backups') return history(req, res, me, kind, parts.slice(1), url);

  // Performance: planning, forecast, hours, costs, productivity (phase 4)
  if (kind === 'performance') return performanceApi(req, res, me);

  // Planning (Primavera style, local mode): its own rights (declare / confirm), see schedule.mjs
  if (kind === 'schedule') return schedule(req, res, me, parts.slice(1));

  // Tanks: one identity per tank across reports, follow-up files, parts lists and photos (phase 2).
  if (kind === 'tanks') return tanks(req, res, me, parts.slice(1));

  // Data spaces (KHALID, NAJIB…): administrators and managers see every space; a "user" account with an
  // assigned space only receives — and can only change — the data of that space.
  const space = me.role === 'user' && me.profile ? me.profile : null;
  const outOfSpace = (k) => {
    const sm = /^(report|reportSettings|lastProjectId):([^:]+)/.exec(k);
    return !!space && !!sm && sm[2] !== space;
  };
  const projectSpace = (data) => {
    try {
      return JSON.parse(data)?.ownerId || 'khalid'; // projects made before the spaces existed belong to KHALID
    } catch {
      return null;
    }
  };
  const usersFor = (value) => {
    if (!space) return value;
    try {
      return JSON.stringify((JSON.parse(value) || []).filter((u) => u.id === space));
    } catch {
      return value;
    }
  };
  const denied = () => send(res, 403, { error: 'Cet espace de données ne vous est pas ouvert.' });
  // Hourly rates and money budgets: administrator and managers only (read and write)
  if (kind === 'kv' && key === 'costSettings' && me.role === 'user') return send(res, 403, { error: 'Réservé aux managers et à l’administrateur.' });
  if (space && key === '_bulk') return denied(); // restore / transfer: administrator only
  if (space && m !== 'GET' && kind === 'kv' && key === 'users') return denied(); // list of spaces

  if (kind === 'projects') {
    if (m === 'GET' && !key)
      return send(
        res,
        200,
        `[${q.projList
          .all()
          .filter((r) => !space || projectSpace(r.data) === space)
          .map((r) => r.data)
          .join(',')}]`,
      );
    if (m === 'GET') {
      const r = q.projGet.get(key);
      return send(res, 200, r && (!space || projectSpace(r.data) === space) ? r.data : 'null'); // missing = null (not an error)
    }
    if (m === 'PUT') {
      const body = (await readBody(req)).toString('utf8');
      const cur = q.projRow.get(key);
      if (space && (projectSpace(body) !== space || (cur && projectSpace(cur.data) !== space))) return denied();
      const updated = Math.max(Date.now(), (cur?.updated ?? 0) + 1);
      tx(() => {
        record(me, 'project', `project:${key}`, cur?.data ?? null, body);
        q.projPut.run(key, body, updated);
      });
      publish({ type: 'project', key: `project:${key}`, action: cur ? 'update' : 'create', by: me.name, byId: me.id, at: Date.now(), client, updated, space: projectSpace(body) });
      return send(res, 200, { ok: true, updated });
    }
    if (m === 'DELETE' && space) {
      const cur = q.projGet.get(key);
      if (cur && projectSpace(cur.data) !== space) return denied();
    }
    if (m === 'POST' && key === '_bulk') {
      const list = await json(req);
      tx(() =>
        list.forEach((p) => {
          const body = JSON.stringify(p);
          record(me, 'restore', `project:${p.id}`, q.projGet.get(p.id)?.data ?? null, body);
          q.projPut.run(p.id, body, p.updatedAt || Date.now());
        }),
      );
      publish({ type: 'project', key: 'project:*', action: 'restore', by: me.name, byId: me.id, at: Date.now(), client });
      return send(res, 200, { ok: true, count: list.length });
    }
    if (m === 'DELETE') {
      const cur = q.projGet.get(key);
      tx(() => {
        record(me, 'project', `project:${key}`, cur?.data ?? null, null);
        q.projDel.run(key);
      });
      publish({ type: 'project', key: `project:${key}`, action: 'delete', by: me.name, byId: me.id, at: Date.now(), client, space: cur ? projectSpace(cur.data) : null });
      return send(res, 200, { ok: true });
    }
  }

  if (kind === 'kv') {
    if (m === 'GET' && !key) {
      const prefix = url.searchParams.get('prefix');
      // ?versions=1 → [key, value, updated] (the version is sent back when saving, to detect a concurrent change)
      if (prefix && url.searchParams.get('versions'))
        return send(
          res,
          200,
          `[${q.kvPrefixVersions
            .all(prefix, prefix + '￿')
            .filter((r) => !outOfSpace(r.key))
            .map((r) => `[${JSON.stringify(r.key)},${r.value},${r.updated}]`)
            .join(',')}]`,
        );
      const rows = (prefix ? q.kvPrefix.all(prefix, prefix + '￿') : q.kvAll.all()).filter((r) => !outOfSpace(r.key) && !(me.role === 'user' && r.key === 'costSettings'));
      return send(res, 200, `[${rows.map((r) => `[${JSON.stringify(r.key)},${r.key === 'users' ? usersFor(r.value) : r.value}]`).join(',')}]`);
    }
    if (m === 'GET') {
      const r = outOfSpace(key) ? null : q.kvRow.get(key);
      if (r) res.setHeader('X-Updated', String(r.updated));
      return send(res, 200, r ? (key === 'users' ? usersFor(r.value) : r.value) : 'null'); // missing = null (not an error)
    }
    if (outOfSpace(key)) return denied();
    if (m === 'PUT' || m === 'DELETE') {
      const body = m === 'DELETE' ? '' : (await readBody(req)).toString('utf8');
      const value = body === '' || body === 'null' ? null : body;
      // Version check (optional): "X-Base" = version the change was made on ("new" = must not exist yet).
      const base = req.headers['x-base'];
      const cur = q.kvRow.get(key);
      if (key.startsWith('schedule:')) return send(res, 403, { error: 'Le planning se modifie par /api/schedule.' });
      if (key.startsWith('tankgeo:') && me.role !== 'admin') return send(res, 403, { error: 'La fiche de géométrie 3D est réservée à l’administrateur.' });
      if (key.startsWith('partprogress:') && !mayEditParts(me)) {
        const what = structureChange(parse(cur?.value), parse(value));
        if (what) return send(res, 403, { error: `${PARTS_DENIED} (${what})` });
      }
      if (base !== undefined && (base === 'new' ? !!cur : !cur || String(cur.updated) !== String(base))) {
        if (!(cur && value !== null && cur.value === value))
          // someone else saved in between: send back their version so that the page can merge
          // an expected answer (not an HTTP error): the browser console stays clean
          return send(res, 200, { conflict: true, updated: cur?.updated ?? null, value: cur ? JSON.parse(cur.value) : null, ...(lastChange(key) ?? {}) });
      }
      const updated = Math.max(Date.now(), (cur?.updated ?? 0) + 1);
      tx(() => {
        keepVersion(key, body, me.id);
        record(me, 'kv', key, cur?.value ?? null, value);
        if (value === null) q.kvDel.run(key);
        else q.kvPut.run(key, value, updated);
      });
      publish({ type: 'kv', key, action: value === null ? 'delete' : cur ? 'update' : 'create', by: me.name, byId: me.id, at: Date.now(), client, updated: value === null ? null : updated });
      return send(res, 200, { ok: true, updated: value === null ? null : updated });
    }
    if (m === 'POST' && key === '_bulk') {
      const entries = await json(req);
      if (entries.some(([k]) => String(k).startsWith('schedule:')) && me.role !== 'admin') return send(res, 403, { error: 'Le planning se modifie par /api/schedule.' });
      if (entries.some(([k]) => String(k).startsWith('tankgeo:')) && me.role !== 'admin') return send(res, 403, { error: 'La fiche de géométrie 3D est réservée à l’administrateur.' });
      if (!mayEditParts(me)) {
        const hit = entries.find(([k, v]) => String(k).startsWith('partprogress:') && structureChange(parse(q.kvRow.get(k)?.value), v ?? null));
        if (hit) return send(res, 403, { error: PARTS_DENIED });
      }
      tx(() =>
        entries.forEach(([k, v]) => {
          const body = v === null || v === undefined ? '' : JSON.stringify(v);
          const cur = q.kvRow.get(k);
          keepVersion(k, body, me.id);
          record(me, 'restore', k, cur?.value ?? null, body || null);
          if (!body) q.kvDel.run(k);
          else q.kvPut.run(k, body, Math.max(Date.now(), (cur?.updated ?? 0) + 1));
        }),
      );
      publish({ type: 'kv', key: '*', action: 'restore', by: me.name, byId: me.id, at: Date.now(), client });
      return send(res, 200, { ok: true, count: entries.length });
    }
  }

  if (kind === 'blobs') {
    if (m === 'GET' && !key)
      return space
        ? denied()
        : send(
            res,
            200,
            q.blobKeys.all().map((r) => [r.key, r.type, r.size]),
          );
    if (m === 'GET') {
      const r = q.blobGet.get(key);
      if (!r) {
        res.writeHead(204, { 'Cache-Control': 'no-store' }); // missing image = no content (not an error)
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': r.type || 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(Buffer.from(r.data));
    }
    if (m === 'PUT') {
      const body = await readBody(req);
      q.blobPut.run(key, req.headers['content-type'] || 'application/octet-stream', body.length, body);
      return send(res, 200, { ok: true });
    }
    if (m === 'POST' && key === '_delete') {
      const keys = await json(req);
      tx(() => keys.forEach((k) => q.blobDel.run(k)));
      return send(res, 200, { ok: true, count: keys.length });
    }
  }
  return send(res, 404, { error: 'unknown endpoint' });
}
