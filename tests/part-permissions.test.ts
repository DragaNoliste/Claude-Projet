/**
 * Who may create, edit and delete parts. The pure rule (structureChange) and the REAL server on a temporary empty
 * database: ticking progress stays open to every account that may edit, but a part added, removed or edited — or a
 * tank created or deleted — needs the administrator or an account he authorised. Refused even outside the interface.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as core from '../src/core/index.ts';
import type { PartLine, TankPartsDoc } from '../src/core/index.ts';
import { ROOT } from './helpers.ts';

const part = (id: string, rep: string, extra: Partial<PartLine> = {}): PartLine => ({ id, rep, des: 'd', section: 'Shell', qty: 1, kg: 100, stages: core.emptyStages(), delivered: 0, ...extra });
const doc = (parts: PartLine[], extra: Partial<TankPartsDoc> = {}): TankPartsDoc => ({ v: 1, project: 'PAP', code: 'T1', clientTag: 'V-1', name: 'T1', group: 'G', drawing: '', parts, ...extra });

describe('structureChange (pure rule)', () => {
  const base = doc([part('a', '1A'), part('b', '1B')]);
  test('progress only is not structural', () => {
    const next = doc([{ ...part('a', '1A'), stages: { ...core.emptyStages(), cutting: 1, welding: 0.5 }, delivered: 1, note: 'x' }, part('b', '1B')]);
    assert.equal(core.structureChange(base, next), null);
    assert.equal(core.structureChange(base, base), null);
  });
  test('add, delete, edit identity or weight, tank created or deleted are structural', () => {
    assert.match(core.structureChange(base, doc([...base.parts, part('c', 'X')]))!, /ajout/);
    assert.match(core.structureChange(base, doc([base.parts[0]]))!, /suppression de la pièce 1B/);
    assert.match(core.structureChange(base, doc([base.parts[0], { ...base.parts[1], kg: 5 }]))!, /\(kg\)/);
    assert.match(core.structureChange(base, doc([base.parts[0], { ...base.parts[1], material: 'M' }]))!, /material/);
    assert.match(core.structureChange(base, doc(base.parts, { name: 'other' }))!, /réservoir/);
    assert.match(core.structureChange(null, base)!, /création/);
    assert.match(core.structureChange(base, null)!, /suppression/);
    assert.equal(core.structureChange(null, null), null);
  });
  test('an empty field and a missing field are the same; garbage is structural', () => {
    assert.equal(core.structureChange(base, doc([{ ...base.parts[0], tag: '' }, base.parts[1]])), null);
    assert.ok(core.structureChange(base, { nope: 1 }));
  });
  test('deletePart removes one part and refuses an unknown one', () => {
    const r = core.deletePart(base.parts, 'a');
    assert.ok(r.ok && r.parts.length === 1 && r.parts[0].id === 'b');
    assert.equal(core.deletePart(base.parts, 'zz').ok, false);
  });
});

const PORT = 6300 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}/api`;
let dir = '';
let server: ChildProcess;
class Client {
  cookie = '';
  async req(method: string, p: string, body?: unknown) {
    const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const c = r.headers.get('set-cookie');
    if (c) this.cookie = c.split(';')[0];
    return { status: r.status, text: await r.text() };
  }
}
const admin = new Client();
const editor = new Client();
const allowed = new Client();
const KEY = '/kv/partprogress%3Apap%3At1';
const json = (t: string) => JSON.parse(t);

describe('server: parts are kept for the administrator and the accounts he authorised', () => {
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cp-parts-'));
    server = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB: path.join(dir, 'test.db'), BACKUP_DIR: path.join(dir, 'auto'), NO_AUTO_BACKUP: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(BASE + '/health')).ok) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal((await admin.req('POST', '/auth/setup', { username: 'admin', name: 'Khalid', password: 'admin-test-1234', profile: 'khalid' })).status, 200);
    const a = await admin.req('POST', '/accounts', { username: 'ed', name: 'Ed', password: 'editor-test-123', role: 'user', canEdit: true });
    assert.equal(json(a.text).canParts, false);
    const b = await admin.req('POST', '/accounts', { username: 'pm', name: 'Pm', password: 'allowed-test-123', role: 'user', canEdit: true, canParts: true });
    assert.equal(json(b.text).canParts, true);
    assert.equal((await editor.req('POST', '/auth/login', { username: 'ed', password: 'editor-test-123' })).status, 200);
    assert.equal((await allowed.req('POST', '/auth/login', { username: 'pm', password: 'allowed-test-123' })).status, 200);
  });
  after(() => {
    server?.kill();
    setTimeout(() => rmSync(dir, { recursive: true, force: true }), 300);
  });

  const t0 = doc([part('a', '1A'), part('b', '1B')]);
  test('the administrator creates the tank; an editor cannot create or delete one', async () => {
    assert.equal((await admin.req('PUT', KEY, t0)).status, 200);
    assert.equal((await editor.req('PUT', '/kv/partprogress%3Apap%3At2', doc([], { code: 'T2' }))).status, 403);
    assert.equal((await editor.req('DELETE', KEY)).status, 403);
    assert.ok(json((await editor.req('GET', KEY)).text).parts.length === 2, 'still readable and intact');
  });
  test('an editor can tick progress but not add, edit or delete a part', async () => {
    const progress = doc([{ ...t0.parts[0], stages: { ...core.emptyStages(), cutting: 1 } }, t0.parts[1]]);
    assert.equal((await editor.req('PUT', KEY, progress)).status, 200);
    const added = await editor.req('PUT', KEY, doc([...progress.parts, part('c', 'X')]));
    assert.equal(added.status, 403);
    assert.match(json(added.text).error, /administrateur/);
    assert.equal((await editor.req('PUT', KEY, doc([progress.parts[0]]))).status, 403);
    assert.equal((await editor.req('PUT', KEY, doc([{ ...progress.parts[0], kg: 1 }, progress.parts[1]]))).status, 403);
    assert.equal((await editor.req('POST', '/kv/_bulk', [['partprogress:pap:t1', doc([])]])).status, 403);
    assert.equal(json((await editor.req('GET', KEY)).text).parts.length, 2);
  });
  test('an authorised account can add, edit and delete', async () => {
    const cur = json((await allowed.req('GET', KEY)).text) as TankPartsDoc;
    assert.equal((await allowed.req('PUT', KEY, doc([...cur.parts, part('c', 'X')]))).status, 200);
    assert.equal((await allowed.req('PUT', KEY, doc([cur.parts[0], { ...cur.parts[1], des: 'changed' }]))).status, 200);
    assert.equal(json((await allowed.req('GET', KEY)).text).parts.length, 2);
  });
  test('the administrator always may; removing the authorisation closes the door; an older client changes nothing', async () => {
    assert.equal((await admin.req('PUT', KEY, doc([part('a', '1A')]))).status, 200);
    const list = json((await admin.req('GET', '/accounts')).text) as { id: string; username: string; canParts: boolean }[];
    const pm = list.find((x) => x.username === 'pm')!;
    // an update that does not mention canParts (older client) keeps it
    assert.equal(json((await admin.req('PUT', `/accounts/${pm.id}`, { name: 'Pm', role: 'user', canEdit: true, profile: null, active: true })).text).canParts, true);
    assert.equal(json((await admin.req('PUT', `/accounts/${pm.id}`, { name: 'Pm', role: 'user', canEdit: true, canParts: false, profile: null, active: true })).text).canParts, false);
    assert.equal((await allowed.req('PUT', KEY, doc([part('a', '1A'), part('z', 'Z')]))).status, 403);
    // the right needs the editing right: without it the flag does not count
    assert.equal(json((await admin.req('PUT', `/accounts/${pm.id}`, { name: 'Pm', role: 'user', canEdit: false, canParts: true, profile: null, active: true })).text).canParts, false);
  });
});
