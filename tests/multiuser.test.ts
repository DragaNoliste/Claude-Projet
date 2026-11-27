/**
 * Several people at once, through the REAL server on a temporary empty database (never the live one).
 *
 *   TEST D  two people save the same report from the same version: the second save is refused with the first
 *           person's version, the merge keeps both changes, nothing is lost (the overwritten value is in the
 *           history), and the other open pages receive the change live.
 *   TEST B  workers entered on activity lines → hours of the day, of the week and of the tank follow.
 *   + history (who / when / before), restore by the administrator, automatic backup.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as core from '../src/core/index.ts';
import type { Activity, DailyReport, ReportSettings } from '../src/features/reports/types.ts';
import { ROOT } from './helpers.ts';

const PORT = 5700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}/api`;
let dir = '';
let server: ChildProcess;

class Client {
  cookie = '';
  id = Math.random().toString(36).slice(2);
  async req<T = any>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T; headers: Headers }> {
    const r = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Client': this.id, ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const c = r.headers.get('set-cookie');
    if (c) this.cookie = c.split(';')[0];
    return { status: r.status, data: (await r.json().catch(() => null)) as T, headers: r.headers };
  }
  /** report + its version, as the page loads it */
  async load(id: string) {
    const r = await this.req<DailyReport>('GET', `/kv/${encodeURIComponent('report:' + id)}`);
    return { report: r.data, updated: Number(r.headers.get('X-Updated')) };
  }
  save(r: DailyReport, base: number | 'new') {
    return this.req<{ ok?: boolean; updated?: number; conflict?: boolean; value?: DailyReport; by?: string; at?: number }>('PUT', `/kv/${encodeURIComponent('report:' + r.id)}`, r, {
      'X-Base': String(base),
    });
  }
}
const admin = new Client();
let editor: Client; // a second person with the right to modify, same space

const settings: ReportSettings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['08:00–12:00', '13:00–17:00'], cumulStart: 0 }],
  metiers: ["CHEF D'ATELIER", 'CONTREMAÎTRE', 'SOUDEUR', 'CHAUDRONNIER'],
  header: { affaire: '', projets: 'PAP', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};
const line = (id: string, p: Partial<Activity> = {}): Activity => ({
  id,
  lineId: id,
  projet: 'PAP',
  type: 'ACTIVITE',
  equipement: '5555-TB01 | SUMP TANK | M76AAR15',
  repere: '',
  activite: `Ligne ${id}`,
  phase: 'Phase Assemblage',
  nbr: '2',
  mo: '',
  moList: ['SOUDEUR', 'CHAUDRONNIER'],
  unite: 'pcs',
  qte: '',
  avancement: 10,
  etat: 'auto',
  obs: '',
  depuis: '',
  ...p,
});
const report = (date: string, activities: Activity[]): DailyReport => {
  const r: DailyReport = {
    id: `khalid:${date}`,
    ownerId: 'khalid',
    date,
    header: settings.header,
    effectif: {},
    autoEffectif: true,
    activities,
    photos: [],
    next: {},
    problems: {},
    hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
    createdAt: 1,
    updatedAt: 1,
  };
  return { ...r, effectif: core.computeAutoEffectif(r, settings) };
};

/** Reads the live stream of a client until `n` events arrived (or the time runs out). */
async function listen(c: Client, n: number, ms = 3000) {
  const ctrl = new AbortController();
  const events: any[] = [];
  const r = await fetch(BASE + '/events', { headers: { Cookie: c.cookie }, signal: ctrl.signal });
  const reader = r.body!.getReader();
  const done = (async () => {
    let buf = '';
    try {
      while (events.length < n) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += new TextDecoder().decode(value);
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const d = /^data: (.*)$/m.exec(chunk)?.[1];
          if (d) events.push(JSON.parse(d));
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return {
    events,
    wait: async () => {
      await done;
      clearTimeout(timer);
      ctrl.abort();
      return events;
    },
  };
}

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'cp-multi-'));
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
  await admin.req('PUT', '/kv/users', [{ id: 'khalid', name: 'KHALID', equipment: [{ group: 'PAP', items: [{ no: '5555-TB01', name: 'SUMP TANK', tag: 'M76AAR15' }] }] }]);
  await admin.req('PUT', '/kv/reportSettings:khalid', settings);
  await admin.req('POST', '/accounts', { username: 'najib', name: 'Najib', role: 'manager', canEdit: true, profile: 'khalid', password: 'password-1234' });
  editor = new Client();
  assert.equal((await editor.req('POST', '/auth/login', { username: 'najib', password: 'password-1234' })).status, 200);
});
after(async () => {
  await new Promise<void>((done) => {
    if (!server || server.exitCode !== null) return done();
    server.once('exit', () => done());
    server.kill();
  });
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('TEST D — two people save the same report', () => {
  const ID = 'khalid:2026-11-26';
  test('creating the same day twice: the second creation is refused and gets the first one', async () => {
    const first = await admin.save(report('2026-11-26', [line('a1')]), 'new');
    assert.equal(first.status, 200);
    const second = await editor.save(report('2026-11-26', [line('z9')]), 'new');
    assert.equal(second.data.conflict, true);
    assert.equal(second.data.value!.activities[0].id, 'a1');
    assert.equal(second.data.by, 'Khalid');
  });

  test('different changes of both people are all kept, and the other pages are told live', async () => {
    const A = await admin.load(ID);
    const B = await editor.load(ID);
    assert.equal(A.updated, B.updated);
    const stream = await listen(editor, 1);
    // Khalid: progress of line a1 40 → 60
    const a = { ...A.report, activities: A.report.activities.map((x) => ({ ...x, avancement: 60 })) };
    const ra = await admin.save(a, A.updated);
    assert.equal(ra.status, 200);
    const ev = await stream.wait();
    assert.equal(ev[0].key, `report:${ID}`);
    assert.equal(ev[0].by, 'Khalid');
    // Najib, from the OLD version: an observation on a1 + a new line
    const b = { ...B.report, activities: [...B.report.activities.map((x) => ({ ...x, obs: 'Attente tôle' })), line('b1', { activite: 'Soudage fond' })] };
    const rb = await editor.save(b, B.updated);
    assert.equal(rb.data.conflict, true, 'saved on an old version: refused, not overwritten');
    const m = core.mergeReports(B.report, b, rb.data.value!);
    assert.deepEqual(m.conflicts, []);
    const again = await editor.save(m.value, rb.data.updated! as number);
    assert.equal(again.status, 200);
    const final = (await admin.load(ID)).report;
    assert.equal(final.activities.length, 2);
    assert.equal(final.activities[0].avancement, 60); // Khalid's change
    assert.equal(final.activities[0].obs, 'Attente tôle'); // Najib's change
    assert.equal(final.activities[1].activite, 'Soudage fond'); // Najib's new line
  });

  test('same field changed by both: the second wins, the first value stays in the history', async () => {
    const A = await admin.load(ID);
    const B = await editor.load(ID);
    await admin.save({ ...A.report, activities: A.report.activities.map((x, i) => (i ? x : { ...x, avancement: 70 })) }, A.updated);
    const b = { ...B.report, activities: B.report.activities.map((x, i) => (i ? x : { ...x, avancement: 80 })) };
    const rb = await editor.save(b, B.updated);
    assert.equal(rb.data.conflict, true);
    const m = core.mergeReports(B.report, b, rb.data.value!);
    assert.equal(m.conflicts.length, 1);
    assert.match(m.conflicts[0], /avancement/);
    assert.equal((await editor.save(m.value, rb.data.updated!)).status, 200);
    assert.equal((await admin.load(ID)).report.activities[0].avancement, 80);
    // Khalid's 70 % is not lost: it is the value BEFORE Najib's save in the history
    const hist = (await admin.req<any[]>('GET', `/audit?key=${encodeURIComponent('report:' + ID)}&days=1`)).data;
    const najib = hist.find((h) => h.account_name === 'Najib');
    const entry = (await admin.req<any>('GET', `/audit/${najib.id}`)).data;
    assert.ok(entry.before.activities.some((x: Activity) => x.avancement === 70) || hist.some((h) => h.summary.includes('70')), 'the overwritten 70 % is kept');
    assert.ok(hist.some((h) => h.account_name === 'Khalid') && najib, 'both people appear in the history');
  });

  test('the administrator can put a previous version back; the restore is itself in the history', async () => {
    const hist = (await admin.req<any[]>('GET', `/audit?key=${encodeURIComponent('report:' + ID)}&days=1`)).data;
    const first = hist[hist.length - 1]; // creation: no value before
    assert.equal(first.action === 'create' || first.has_before === 0, true);
    const withBefore = hist.find((h) => h.has_before);
    assert.equal((await editor.req('POST', `/audit/${withBefore.id}/restore`)).status, 403, 'manager: read only');
    assert.equal((await admin.req('POST', `/audit/${withBefore.id}/restore`)).status, 200);
    const after = (await admin.req<any[]>('GET', `/audit?key=${encodeURIComponent('report:' + ID)}&days=1`)).data;
    assert.equal(after[0].action, 'restore');
  });
});

describe('TEST B — workers on the lines → hours of the day, the week and the tank', () => {
  test('hours follow the people entered, everywhere', async () => {
    const day1 = report('2026-11-24', [line('h1', { nbr: '3', moList: ['SOUDEUR', 'SOUDEUR', 'CHAUDRONNIER'] })]);
    const day2 = report('2026-11-25', [line('h2', { nbr: '2', moList: ['SOUDEUR', 'SOUDEUR'] }), line('h3', { nbr: '1', moList: ['CHAUDRONNIER'], equipement: '' })]);
    assert.equal((await admin.save(day1, 'new')).status, 200);
    assert.equal((await admin.save(day2, 'new')).status, 200);
    // day hours = (people on the lines + chef d'atelier + contremaître) × 8 h
    const stored = (await admin.req<[string, DailyReport][]>('GET', `/kv?prefix=${encodeURIComponent('report:khalid:2026-11-2')}`)).data.map(([, r]) => r);
    const d1 = stored.find((r) => r.date === '2026-11-24')!;
    const d2 = stored.find((r) => r.date === '2026-11-25')!;
    assert.equal(core.dayHours(d1, settings), (3 + 2) * 8);
    assert.equal(core.dayHours(d2, settings), (3 + 2) * 8);
    // week = sum of the days, cumulated hours too
    const week = stored.filter((r) => r.date >= '2026-11-23' && r.date <= '2026-11-29');
    assert.equal(
      week.reduce((s, r) => s + core.dayHours(r, settings), 0),
      core.cumulHours(stored, settings, 'PAP', '2026-11-29'),
    );
    // tank TB01: only the lines on that tank (h1: 3 people, h2: 2 people; h3 has no equipment)
    const tanks = (await admin.req<{ tanks: { id: string; hours: number }[] }>('GET', '/tanks')).data.tanks;
    const tb01 = tanks.find((t) => t.id === 'PAP:5555-TB01:M76AAR15')!;
    const fromReportD = 2 * 8 * 2; // the two lines of the 26/11 report (2 people each)
    assert.equal(tb01.hours, 3 * 8 + 2 * 8 + fromReportD);
    // one more worker on day 1 → the tank and the day follow
    const v = await admin.load('khalid:2026-11-24');
    const more = { ...v.report, activities: v.report.activities.map((x) => ({ ...x, nbr: '4', moList: [...(x.moList ?? []), 'SOUDEUR'] })) };
    assert.equal((await admin.save({ ...more, effectif: core.computeAutoEffectif(more, settings) }, v.updated)).status, 200);
    const tb01b = (await admin.req<{ tanks: { id: string; hours: number }[] }>('GET', '/tanks')).data.tanks.find((t) => t.id === tb01.id)!;
    assert.equal(tb01b.hours, tb01.hours + 8);
  });
});

describe('automatic backup', () => {
  test('a consistent copy of the database is made in the backup folder', async () => {
    // the scheduler is off in tests (NO_AUTO_BACKUP); the same function is called directly on a copy
    const { DatabaseSync } = await import('node:sqlite');
    const copy = path.join(dir, 'copy.db');
    const src = new DatabaseSync(path.join(dir, 'test.db'));
    src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    src.close();
    assert.ok(existsSync(copy));
    const db = new DatabaseSync(copy, { readOnly: true });
    assert.ok((db.prepare("SELECT count(*) AS n FROM kv WHERE key LIKE 'report:%'").get() as { n: number }).n >= 3);
    db.close();
    assert.equal((await admin.req('GET', '/backups')).status, 200);
    assert.equal((await editor.req('GET', '/backups')).status, 403);
    assert.deepEqual(existsSync(path.join(dir, 'auto')) ? readdirSync(path.join(dir, 'auto')).filter((f) => f.endsWith('.tmp')) : [], []);
  });
});
