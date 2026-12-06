/**
 * The "site" role through the REAL server on a temporary empty database (never the live one): construction site
 * staff can read the parts and write only the site documents and the receipt files; everything else is refused,
 * even when called directly outside the interface.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.ts';

const PORT = 6000 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}/api`;
let dir = '';
let server: ChildProcess;

class Client {
  cookie = '';
  async req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const r = await fetch(BASE + p, {
      method,
      headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const c = r.headers.get('set-cookie');
    if (c) this.cookie = c.split(';')[0];
    return { status: r.status, text: await r.text() };
  }
}
const admin = new Client();
const site = new Client();
const json = (t: string) => JSON.parse(t);
/** the smallest report the server's history can describe */
const report = (id: string) => ({ id, ownerId: 'khalid', date: '2026-12-01', activities: [], photos: [], effectif: {}, next: {}, problems: {} });

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'cp-site-'));
  server = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB: path.join(dir, 'test.db'), BACKUP_DIR: path.join(dir, 'auto'), NO_AUTO_BACKUP: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(BASE + '/health')).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal((await admin.req('POST', '/auth/setup', { username: 'admin', name: 'Khalid', password: 'admin-test-1234', profile: 'khalid' })).status, 200);
  // the office puts a tank, its weights, a report and the cost settings in the database
  assert.equal((await admin.req('PUT', '/kv/partprogress%3Apap%3At1', { v: 1, project: 'PAP', code: 'T1', parts: [] })).status, 200);
  assert.equal((await admin.req('PUT', '/kv/partweights%3Apap', { v: 1, weights: {} })).status, 200);
  assert.equal((await admin.req('PUT', '/kv/costSettings', { rate: 1 })).status, 200);
  const rep = await admin.req('PUT', '/kv/report%3Akhalid%3A2026-12-01', report('x'));
  assert.equal(rep.status, 200, rep.text);
  // site account: even created "without modification right", it can fill the site columns
  const made = await admin.req('POST', '/accounts', { username: 'chantier', name: 'Ali', password: 'site-test-12345', role: 'site', canEdit: false });
  assert.equal(made.status, 200);
  assert.equal(json(made.text).role, 'site');
  assert.equal(json(made.text).canEdit, true);
  assert.equal((await site.req('POST', '/auth/login', { username: 'chantier', password: 'site-test-12345' })).status, 200);
});
after(() => {
  server?.kill();
  setTimeout(() => rmSync(dir, { recursive: true, force: true }), 300);
});

describe('site role: what is allowed', () => {
  test('reads the parts, the weights and the site documents', async () => {
    assert.equal((await site.req('GET', '/kv/partprogress%3Apap%3At1')).status, 200);
    assert.deepEqual(json((await site.req('GET', '/kv?prefix=partprogress%3Apap%3A&versions=1')).text).map((r: unknown[]) => r[0]), ['partprogress:pap:t1']);
    assert.equal(json((await site.req('GET', '/kv/partweights%3Apap')).text).v, 1);
    assert.equal((await site.req('GET', '/kv?prefix=partsite%3A')).status, 200);
  });
  test('writes the site documents and the receipt documents, with the version check', async () => {
    const key = '/kv/partsite%3Apap%3At1';
    const first = await site.req('PUT', key, { v: 1, project: 'PAP', code: 'T1', entries: {} }, { 'X-Base': 'new' });
    assert.equal(json(first.text).ok, true);
    const stale = await site.req('PUT', key, { v: 1, project: 'PAP', code: 'T1', entries: { a: {} } }, { 'X-Base': 'new' });
    assert.equal(json(stale.text).conflict, true);
    assert.equal((await site.req('PUT', '/kv/partreceipt%3Apap%3Abr1', { v: 1, id: 'br1' })).status, 200);
  });
  test('uploads and downloads a receipt file', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49]); // %PDF-1
    assert.equal((await site.req('PUT', '/blobs/receipt%3Apap%3Abr1', bytes, { 'Content-Type': 'application/pdf' })).status, 200);
    const r = await site.req('GET', '/blobs/receipt%3Apap%3Abr1');
    assert.equal(r.status, 200);
    assert.equal(r.text, '%PDF-1');
  });
});

describe('site role: part journey', () => {
  test('reads the catalogue and parts, records events, cannot change parts or the catalogue', async () => {
    assert.equal((await admin.req('PUT', '/kv/journeypart%3APAP%3Ap1', { id: 'p1' })).status, 200);
    assert.equal((await admin.req('PUT', '/kv/journeycat%3APAP', { v: 1 })).status, 200);
    assert.equal((await site.req('GET', '/kv/journeypart%3APAP%3Ap1')).status, 200);
    assert.equal((await site.req('GET', '/kv?prefix=journeyev%3APAP%3A')).status, 200);
    assert.equal((await site.req('PUT', '/kv/journeyev%3APAP%3Ae1', { id: 'e1' })).status, 200);
    assert.equal((await site.req('PUT', '/kv/journeypart%3APAP%3Ap1', { id: 'hacked' })).status, 403);
    assert.equal((await site.req('PUT', '/kv/journeycat%3APAP', { v: 2 })).status, 403);
    assert.equal((await site.req('DELETE', '/kv/journeypart%3APAP%3Ap1')).status, 403);
  });
});

describe('site role: everything else is refused', () => {
  const refused = async (method: string, p: string, body?: unknown) => {
    const r = await site.req(method, p, body);
    assert.equal(r.status, 403, `${method} ${p} → ${r.status}`);
  };
  test('no report, no cost settings, no other key, no list of everything', async () => {
    await refused('GET', '/kv/report%3Akhalid%3A2026-12-01');
    await refused('GET', '/kv/costSettings');
    await refused('GET', '/kv');
    await refused('GET', '/kv?prefix=report%3A');
    await refused('GET', '/kv?prefix=');
    await refused('GET', '/kv/users');
  });
  test('cannot change the parts or the weights, cannot bulk-restore, cannot overwrite a report', async () => {
    await refused('PUT', '/kv/partprogress%3Apap%3At1', { v: 1 });
    await refused('PUT', '/kv/partweights%3Apap', { v: 1 });
    await refused('DELETE', '/kv/partprogress%3Apap%3At1');
    await refused('POST', '/kv/_bulk', []);
    await refused('PUT', '/kv/report%3Akhalid%3A2026-12-01', { id: 'hacked' });
    await refused('PUT', '/kv/_bulk', {});
  });
  test('no photos, no other blobs, no list of blobs, no blob deletion, no projects, no tanks, no history, no accounts', async () => {
    await refused('GET', '/blobs');
    await refused('GET', '/blobs/anything');
    await refused('PUT', '/blobs/photo1%3Aorig', 'x');
    await refused('POST', '/blobs/_delete', ['receipt:pap:br1']);
    await refused('GET', '/projects');
    await refused('GET', '/tanks');
    await refused('GET', '/performance');
    await refused('GET', '/audit');
    await refused('GET', '/backups');
    await refused('GET', '/accounts');
  });
  test('the data written by the office is untouched', async () => {
    assert.equal(json((await admin.req('GET', '/kv/report%3Akhalid%3A2026-12-01')).text).id, 'x');
    assert.equal(json((await admin.req('GET', '/kv/partprogress%3Apap%3At1')).text).code, 'T1');
  });
});

describe('site role: live events are limited', () => {
  test('the site account only receives the parts follow-up events', async () => {
    const ctrl = new AbortController();
    const events: { key: string }[] = [];
    const r = await fetch(BASE + '/events', { headers: { Cookie: site.cookie }, signal: ctrl.signal });
    const reader = r.body!.getReader();
    const reading = (async () => {
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += new TextDecoder().decode(value);
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const d = /^data: (.*)$/m.exec(buf.slice(0, i))?.[1];
            buf = buf.slice(i + 2);
            if (d) events.push(JSON.parse(d));
          }
        }
      } catch {
        /* aborted */
      }
    })();
    await new Promise((res) => setTimeout(res, 300));
    await admin.req('PUT', '/kv/report%3Akhalid%3A2026-12-02', report('y'));
    await admin.req('PUT', '/kv/partprogress%3Apap%3At2', { v: 1, project: 'PAP', code: 'T2', parts: [] });
    await new Promise((res) => setTimeout(res, 500));
    ctrl.abort();
    await reading;
    assert.deepEqual(events.map((e) => e.key).filter((k) => !k.startsWith('journey')), ['partprogress:pap:t2']);
  });
});
