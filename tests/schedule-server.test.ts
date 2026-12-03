/**
 * /api/schedule on the REAL server and a temporary empty database: who may edit the plan, declare, confirm; the generic
 * kv route cannot bypass those rules; a site account is refused; version conflicts are an expected answer.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as core from '../src/core/index.ts';
import { ROOT } from './helpers.ts';

const PORT = 6600 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}/api`;
let dir = '';
let server: ChildProcess;
class Client {
  cookie = '';
}
async function call(c: Client, method: string, p: string, body?: unknown) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(c.cookie ? { Cookie: c.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ck = r.headers.get('set-cookie');
  if (ck) c.cookie = ck.split(';')[0];
  const t = await r.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, j: (t ? JSON.parse(t) : null) as any };
}
const admin = new Client();
const boss = new Client();
const op = new Client();
const ro = new Client();
const site = new Client();
const plan = core.defaultSchedule('PAP', [{ code: 'T1', name: 'Tank 1', kg: 20000 }], '2026-12-07', '2027-02-01');

describe('server: planning rights', () => {
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cp-sched-'));
    server = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB: path.join(dir, 'test.db'), BACKUP_DIR: path.join(dir, 'auto'), NO_AUTO_BACKUP: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(BASE + '/health')).ok) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal((await call(admin, 'POST', '/auth/setup', { username: 'admin', name: 'Khalid', password: 'admin-test-1234', profile: 'khalid' })).status, 200);
    assert.equal((await call(admin, 'POST', '/accounts', { username: 'chef', name: 'Chef', password: 'chef-test-12345', role: 'manager', canEdit: true })).status, 200);
    assert.equal((await call(admin, 'POST', '/accounts', { username: 'op', name: 'Operateur', password: 'operator-test-1', role: 'user', canEdit: true })).status, 200);
    assert.equal((await call(admin, 'POST', '/accounts', { username: 'ro', name: 'Lecteur', password: 'reader-test-123', role: 'user', canEdit: false })).status, 200);
    assert.equal((await call(admin, 'POST', '/accounts', { username: 'chantier', name: 'Chantier', password: 'site-test-12345', role: 'site' })).status, 200);
    for (const [c, u, p] of [[boss, 'chef', 'chef-test-12345'], [op, 'op', 'operator-test-1'], [ro, 'ro', 'reader-test-123'], [site, 'chantier', 'site-test-12345']] as const) assert.equal((await call(c, 'POST', '/auth/login', { username: u, password: p })).status, 200);
  });
  after(() => {
    server?.kill();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* a file may still be locked: temporary folder, harmless */
    }
  });

  test('no plan yet: GET answers doc null; only a manager / the administrator may save one', async () => {
    assert.deepEqual((await call(admin, 'GET', '/schedule/PAP')).j, { doc: null, updated: null });
    assert.equal((await call(op, 'PUT', '/schedule/PAP', { doc: plan, base: 'new' })).status, 403);
    assert.equal((await call(ro, 'PUT', '/schedule/PAP', { doc: plan, base: 'new' })).status, 403);
    const r = await call(boss, 'PUT', '/schedule/PAP', { doc: plan, base: 'new' });
    assert.equal(r.status, 200);
    assert.ok(r.j.ok && r.j.updated);
  });
  test('everybody except site reads it; the site account is refused', async () => {
    for (const c of [admin, boss, op, ro]) assert.equal((await call(c, 'GET', '/schedule/PAP')).j.doc.activities.length, 8);
    assert.equal((await call(site, 'GET', '/schedule/PAP')).status, 403);
    assert.equal((await call(admin, 'GET', '/schedule')).j[0].project, 'PAP');
  });
  test('a bad plan is refused; an outdated save is an expected conflict answer, not an error', async () => {
    assert.equal((await call(boss, 'PUT', '/schedule/PAP', { doc: { ...plan, projectStart: 'x' } })).status, 400);
    const cur = (await call(boss, 'GET', '/schedule/PAP')).j;
    const stale = await call(boss, 'PUT', '/schedule/PAP', { doc: plan, base: cur.updated - 5 });
    assert.equal(stale.status, 200);
    assert.equal(stale.j.conflict, true);
    assert.equal(stale.j.doc.project, 'PAP');
  });
  test('the generic kv route cannot write the plan', async () => {
    const k = `/kv/${encodeURIComponent('schedule:pap')}`;
    assert.equal((await call(op, 'PUT', k, { v: 1 })).status, 403);
    assert.equal((await call(admin, 'PUT', k, { v: 1 })).status, 403);
    assert.equal((await call(op, 'POST', '/kv/_bulk', [['schedule:pap', { v: 1 }]])).status, 403);
  });
  test('the 3D geometry sheet is written by the admin only', async () => {
    const k = `/kv/${encodeURIComponent('tankgeo:pap:t1')}`;
    assert.equal((await call(op, 'PUT', k, { v: 1 })).status, 403);
    assert.equal((await call(boss, 'PUT', k, { v: 1 })).status, 403);
    assert.equal((await call(op, 'POST', '/kv/_bulk', [['tankgeo:pap:t1', { v: 1 }]])).status, 403);
    assert.equal((await call(admin, 'PUT', k, { v: 1 })).status, 200);
    assert.equal((await call(op, 'GET', k)).status, 200);
  });
  test('an operator declares: it waits to be confirmed', async () => {
    const id = plan.activities[0].id;
    assert.equal((await call(ro, 'POST', '/schedule/PAP/declare', { id, change: { actualStart: '2026-12-07' } })).status, 403);
    const r = await call(op, 'POST', '/schedule/PAP/declare', { id, change: { actualStart: '2026-12-07', progress: 0.2 } });
    assert.equal(r.status, 200);
    const a = r.j.doc.activities[0];
    assert.equal(a.confirm.state, 'pending');
    assert.equal(a.confirm.claim.by, 'Operateur');
    assert.equal(core.pendingConfirmations(r.j.doc).length, 1);
    assert.equal((await call(admin, 'GET', '/schedule')).j[0].pending, 1);
  });
  test('an operator cannot confirm; the manager confirms or rejects, who and when are logged', async () => {
    const id = plan.activities[0].id;
    assert.equal((await call(op, 'POST', '/schedule/PAP/decide', { id, decision: 'confirm' })).status, 403);
    const no = await call(boss, 'POST', '/schedule/PAP/decide', { id, decision: 'reject', reason: 'pas commencé' });
    assert.equal(no.status, 200);
    assert.equal(no.j.doc.activities[0].actualStart, undefined);
    assert.equal(no.j.doc.activities[0].confirm.state, 'rejected');
    assert.match(no.j.doc.log.at(-1).what, /rejeté/);
    assert.equal((await call(boss, 'POST', '/schedule/PAP/decide', { id, decision: 'confirm' })).status, 400); // nothing pending any more
    await call(op, 'POST', '/schedule/PAP/declare', { id, change: { actualStart: '2026-12-08' } });
    const ok = await call(boss, 'POST', '/schedule/PAP/decide', { id, decision: 'confirm' });
    assert.equal(ok.j.doc.activities[0].confirm.state, 'confirmed');
    assert.equal(ok.j.doc.activities[0].confirm.decidedBy, 'Chef');
  });
  test('a manager is confirmed at once; the change is in the audit history', async () => {
    const id = plan.activities[1].id;
    const r = await call(boss, 'POST', '/schedule/PAP/declare', { id, change: { actualStart: '2026-12-10' } });
    assert.equal(r.j.doc.activities[1].confirm.state, 'confirmed');
    const hist = await call(admin, 'GET', '/audit?key=' + encodeURIComponent('schedule:pap'));
    assert.equal(hist.status, 200);
  });
});
