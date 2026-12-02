/**
 * Accounts and sessions: login, logout, first administrator, password change (/api/auth/…)
 * and the administration of accounts (/api/accounts, administrator only).
 * Passwords are hashed with scrypt; sessions are an HttpOnly cookie valid 30 days.
 */
import crypto from 'node:crypto';
import { q } from './database.mjs';
import { json, refuse, send } from './http.mjs';
import { atServerPc, clientIp, isHttps } from './net.mjs';

/** Login forms are small: nobody may send a large body without being signed in. */
const SMALL = 10 * 1024;

const SESSION_DAYS = 30;
const COOKIE = 'ipa_session';
const ROLES = ['admin', 'manager', 'user', 'site'];
const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') });
const checkPassword = (password, acc) => {
  const h = Buffer.from(crypto.scryptSync(password, acc.salt, 64).toString('hex'));
  const ref = Buffer.from(acc.hash);
  return h.length === ref.length && crypto.timingSafeEqual(h, ref);
};
const publicAccount = (a) => ({
  id: a.id,
  username: a.username,
  name: a.name,
  role: a.role,
  canEdit: a.role === 'admin' || a.role === 'site' || !!a.can_edit,
  /** may create, edit and delete parts (the administrator always; given by him to others) */
  canParts: a.role === 'admin' || (a.role !== 'site' && !!a.can_parts && !!a.can_edit),
  profile: a.profile || null,
  active: !!a.active,
  created: a.created,
  lastLogin: a.last_login || null,
});
const cookieOf = (req) =>
  Object.fromEntries(
    (req.headers.cookie || '')
      .split(/;\s*/)
      .filter(Boolean)
      .map((c) => [c.slice(0, c.indexOf('=')), decodeURIComponent(c.slice(c.indexOf('=') + 1))]),
  )[COOKIE];
/** The signed-in account of a request (undefined when not signed in). */
export const sessionAccount = (req) => {
  const t = cookieOf(req);
  return t ? q.sesGet.get(t, Date.now()) : undefined;
};
/** Session cookie; "Secure" (sent over HTTPS only) when the visitor comes through HTTPS. */
const cookie = (req, value, age) => `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${isHttps(req) ? '; Secure' : ''}`;
const startSession = (req, res, acc) => {
  const token = crypto.randomBytes(32).toString('base64url');
  q.sesPut.run(token, acc.id, Date.now() + SESSION_DAYS * 86400000);
  q.accLogin.run(Date.now(), acc.id);
  res.setHeader('Set-Cookie', cookie(req, token, SESSION_DAYS * 86400));
};
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 200;
const cleanUser = (u) => String(u || '').trim();

// Brute-force protection: 8 failed logins per visitor address → 5 minutes pause. An account attacked from many
// addresses is paused too (50 failures), so that guessing cannot be spread out.
const PAUSE = 5 * 60000;
const failures = new Map();
const blocked = (key, max) => {
  const f = failures.get(key);
  return !!f && f.n >= max && Date.now() - f.at < PAUSE;
};
const fail = (key) => {
  if (failures.size > 5000) for (const [k, f] of failures) if (Date.now() - f.at >= PAUSE) failures.delete(k);
  const f = failures.get(key);
  failures.set(key, { n: f && Date.now() - f.at < PAUSE ? f.n + 1 : 1, at: Date.now() });
};
/** Checked when the user name does not exist, so that the answer takes the same time. */
const nobody = hashPassword(crypto.randomBytes(24).toString('hex'));

export async function auth(req, res, action) {
  const m = req.method;
  const me = sessionAccount(req);
  if (action === 'status' && m === 'GET') return send(res, 200, { setupNeeded: q.accCount.get().n === 0, setupAllowed: atServerPc(req), user: me ? publicAccount(me) : null });

  if (action === 'setup' && m === 'POST') {
    // First start: the person sitting at the server PC creates the administrator account.
    if (q.accCount.get().n > 0) return refuse(res, { error: 'Le compte administrateur existe déjà.' });
    if (!atServerPc(req)) return send(res, 403, { error: 'Le premier compte doit être créé sur le PC serveur (http://localhost:5173).' });
    const b = await json(req, SMALL);
    const username = cleanUser(b?.username);
    if (!username || !validPassword(b?.password)) return refuse(res, { error: 'Identifiant et mot de passe (8 caractères minimum) obligatoires.' });
    const { salt, hash } = hashPassword(b.password);
    const id = crypto.randomUUID();
    q.accInsert.run(id, username, cleanUser(b.name) || username.toUpperCase(), 'admin', 1, 1, b.profile || null, salt, hash, Date.now());
    startSession(req, res, q.accById.get(id));
    return send(res, 200, { user: publicAccount(q.accById.get(id)) });
  }

  if (action === 'login' && m === 'POST') {
    const ip = `ip:${clientIp(req)}`;
    const b = await json(req, SMALL);
    const name = `user:${cleanUser(b?.username).toLowerCase()}`;
    if (blocked(ip, 8) || blocked(name, 50)) return refuse(res, { error: 'Trop de tentatives. Réessayez dans 5 minutes.' });
    const acc = q.accByName.get(cleanUser(b?.username));
    const password = typeof b?.password === 'string' ? b.password.slice(0, 200) : '';
    const ok = checkPassword(password, acc ?? nobody);
    if (!acc || !acc.active || !ok) {
      fail(ip);
      fail(name);
      return refuse(res, { error: 'Identifiant ou mot de passe incorrect.' });
    }
    failures.delete(ip);
    failures.delete(name);
    q.sesPurge.run(Date.now());
    startSession(req, res, acc);
    return send(res, 200, { user: publicAccount(q.accById.get(acc.id)) });
  }

  if (action === 'logout' && m === 'POST') {
    const t = cookieOf(req);
    if (t) q.sesDel.run(t);
    res.setHeader('Set-Cookie', cookie(req, '', 0));
    return send(res, 200, { ok: true });
  }

  if (action === 'password' && m === 'POST') {
    if (!me) return send(res, 401, { error: 'Session expirée.' });
    const b = await json(req, SMALL);
    if (typeof b?.current !== 'string' || !checkPassword(b.current, me)) return refuse(res, { error: 'Mot de passe actuel incorrect.' });
    if (!validPassword(b?.next)) return refuse(res, { error: 'Nouveau mot de passe : 8 caractères minimum.' });
    const { salt, hash } = hashPassword(b.next);
    q.accPassword.run(salt, hash, me.id);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'unknown endpoint' });
}

/** Administration of accounts (administrator only). */
export async function accounts(req, res, me, id) {
  const m = req.method;
  if (m === 'GET' && !id) return send(res, 200, q.accList.all().map(publicAccount));
  const b = m === 'POST' || m === 'PUT' ? await json(req) : null;
  const role = ROLES.includes(b?.role) ? b.role : 'user';

  if (m === 'POST' && !id) {
    const username = cleanUser(b?.username);
    if (!username || !/^[\p{L}\p{N}._-]{2,40}$/u.test(username)) return refuse(res, { error: 'Identifiant invalide (2 à 40 lettres, chiffres, . _ -).' });
    if (q.accByName.get(username)) return refuse(res, { error: `L’identifiant « ${username} » existe déjà.` });
    if (!validPassword(b?.password)) return refuse(res, { error: 'Mot de passe : 8 caractères minimum.' });
    const { salt, hash } = hashPassword(b.password);
    const nid = crypto.randomUUID();
    q.accInsert.run(nid, username, cleanUser(b.name) || username.toUpperCase(), role, role === 'admin' || role === 'site' || b.canEdit ? 1 : 0, role === 'admin' || (role !== 'site' && b.canParts) ? 1 : 0, b.profile || null, salt, hash, Date.now());
    return send(res, 200, publicAccount(q.accById.get(nid)));
  }

  const acc = id && q.accById.get(id);
  if (!acc) return send(res, 404, { error: 'Compte introuvable.' });
  const lastAdmin = acc.role === 'admin' && acc.active && q.admins.get().n <= 1;

  if (m === 'PUT') {
    const active = b.active === undefined ? !!acc.active : !!b.active;
    if (lastAdmin && (role !== 'admin' || !active)) return refuse(res, { error: 'Il faut garder au moins un administrateur actif.' });
    if (b.password && !validPassword(b.password)) return refuse(res, { error: 'Mot de passe : 8 caractères minimum.' });
    const profile = 'profile' in b ? b.profile || null : acc.profile;
    const canParts = role === 'admin' ? 1 : role === 'site' ? 0 : 'canParts' in b ? (b.canParts ? 1 : 0) : acc.can_parts ? 1 : 0; // an older client that does not send it changes nothing
    q.accUpdate.run(cleanUser(b.name) || acc.name, role, role === 'admin' || role === 'site' || b.canEdit ? 1 : 0, canParts, profile, active ? 1 : 0, acc.id);
    if (b.password) {
      const { salt, hash } = hashPassword(b.password);
      q.accPassword.run(salt, hash, acc.id);
    }
    if (!active || b.password) if (acc.id !== me.id) q.sesDelAccount.run(acc.id); // disconnect the account
    return send(res, 200, publicAccount(q.accById.get(acc.id)));
  }
  if (m === 'DELETE') {
    if (acc.id === me.id) return refuse(res, { error: 'Vous ne pouvez pas supprimer votre propre compte.' });
    if (lastAdmin) return refuse(res, { error: 'Il faut garder au moins un administrateur actif.' });
    q.sesDelAccount.run(acc.id);
    q.accDelete.run(acc.id);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'unknown endpoint' });
}
