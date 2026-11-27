/**
 * Business workflows through the REAL server, on a temporary empty database (never the live one).
 *
 *   TEST A  production: a supervisor enters a line on a tank → the tank's lines, hours, weight worked and the
 *           comparison with the weekly follow-up file are updated, in every view that reads /api/tanks.
 *   TEST E  history: a parts list is re-imported with changes → the previous version is kept (kv_history),
 *           the report lines keep the values they were saved with.
 *   + rights: a "user" account only sees its own space; managers see every space (read only).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.ts';

const PORT = 5300 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}/api`;
let dir = '';
let server: ChildProcess;

class Client {
  cookie = '';
  async req<T = unknown>(method: string, p: string, body?: unknown): Promise<{ status: number; data: T }> {
    const r = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const c = r.headers.get('set-cookie');
    if (c) this.cookie = c.split(';')[0];
    return { status: r.status, data: (await r.json().catch(() => null)) as T };
  }
}
const admin = new Client();

const equipment = [
  {
    group: 'PAP',
    items: [
      { no: '5555-TB01', name: 'SUMP TANK', tag: 'M76AAR15' },
      { no: '5555-TB02', name: 'SUMP TANK', tag: 'M76AKR15' },
    ],
  },
];
const settings = {
  reportProjects: ['PAP'],
  effectifProjects: [{ name: 'PAP', hours: [4, 4], slots: ['08:00–12:00', '13:00–17:00'], cumulStart: 0 }],
  metiers: ['SOUDEUR', 'CHAUDRONNIER'],
  header: { affaire: '', projets: 'PAP', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  annotatePhotos: false,
};
const stages = (v: number) => ({ cutting: v, bevelling: v, bending: v, assembly: v, welding: v, ndt: v, painting: v });
const snapshot = (week: string, assembly: number) => ({
  code: 'PAP',
  subtitle: '',
  week,
  reportDate: '2026-11-20',
  file: `PAP-${week}.xlsm`,
  importedAt: 0,
  importedBy: 'test',
  weight: 150,
  deliveredT: 0,
  issues: [],
  engine: 2,
  tanks: [
    {
      name: 'Sump Tank TB01',
      code: 'TB01',
      group: 'Sump Tank',
      weight: 150,
      stages: { ...stages(0.9), assembly, welding: assembly * 0.9 },
      delivered: 0,
      deliveredT: 0,
      lastWeekDelivered: null,
      status: 'EN FABRICATION',
      plannedStart: null,
    },
  ],
});
const line = (id: string, avancement: number, extra = {}) => ({
  id,
  lineId: 'L-TB01',
  projet: 'PAP',
  type: 'ACTIVITE',
  equipement: '5555-TB01 | SUMP TANK | M76AAR15',
  repere: '1A',
  activite: 'Assemblage virole',
  phase: 'Phase Assemblage',
  nbr: '3',
  mo: '',
  moList: ['SOUDEUR', 'SOUDEUR', 'CHAUDRONNIER'],
  unite: 'pcs',
  qte: '2',
  avancement,
  etat: 'auto',
  obs: '',
  depuis: '',
  pieces: [{ rep: '1A', des: 'VIROLE', kg: 2000, qty: 2, unitKg: 1000, qtyMax: 10 }],
  ...extra,
});
const report = (space: string, date: string, activities: unknown[]) => ({
  id: `${space}:${date}`,
  ownerId: space,
  date,
  header: settings.header,
  effectif: {},
  autoEffectif: true,
  activities,
  photos: [],
  next: {},
  problems: {},
  hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
  createdAt: 0,
  updatedAt: 0,
});
const TB01 = 'PAP:5555-TB01:M76AAR15';

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'cp-test-'));
  server = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB: path.join(dir, 'test.db') }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(BASE + '/health')).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const s = await admin.req('POST', '/auth/setup', { username: 'admin', name: 'Admin', password: 'admin-test-1234', profile: 'khalid' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  await admin.req('PUT', '/kv/users', [
    { id: 'khalid', name: 'KHALID', equipment },
    { id: 'najib', name: 'NAJIB', equipment: [] },
  ]);
  await admin.req('PUT', '/kv/reportSettings:khalid', settings);
  await admin.req('PUT', '/kv/reportSettings:najib', settings);
  await admin.req('PUT', '/kv/progress:PAP:2026-W47', snapshot('2026-W47', 0.5));
  await admin.req('PUT', '/kv/progress:PAP:2026-W48', snapshot('2026-W48', 0.6));
});
after(async () => {
  // wait for the server to close the database file before deleting it (Windows keeps it locked until then)
  await new Promise<void>((done) => {
    if (!server || server.exitCode !== null) return done();
    server.once('exit', () => done());
    server.kill();
  });
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

type Summary = { id: string; lines: number; hours: number; workedKg: number; kgPerHour: number | null; excel: { code: string; how: string } | null };
type Detail = Summary & { compare: { week: string; key: string; excelT: number | null; reportLines: number; flag: string }[]; history: { avancement: number; space: string }[] };
const tank = async (c: Client, id = TB01) => (await c.req<{ tanks: Summary[] }>('GET', '/tanks')).data.tanks.find((t) => t.id === id)!;

describe('TEST A — a production line updates the tank everywhere', () => {
  test('the follow-up file is matched to the tank of the equipment list', async () => {
    const t = await tank(admin);
    assert.equal(t.excel?.code, 'TB01');
    assert.equal(t.excel?.how, 'code');
    assert.equal(t.lines, 0);
  });

  test('day 1: a line at 40 % on 2 t of repères', async () => {
    await admin.req('PUT', '/kv/report:khalid:2026-11-24', report('khalid', '2026-11-24', [line('a1', 40)]));
    const t = await tank(admin);
    assert.equal(t.lines, 1);
    assert.equal(t.hours, 3 * 8); // 3 people × (4 h + 4 h)
    assert.equal(t.workedKg, 800); // 2 000 kg × 40 %
    assert.equal(t.kgPerHour, 800 / 24);
  });

  test('day 2: the same line goes to 100 % → only the progress gained counts', async () => {
    await admin.req('PUT', '/kv/report:khalid:2026-11-25', report('khalid', '2026-11-25', [line('a2', 100)]));
    const t = await tank(admin);
    assert.equal(t.lines, 2);
    assert.equal(t.workedKg, 2000); // 800 + 1 200
    assert.equal(t.hours, 48);
  });

  test('the comparison with the follow-up file sees the assembly lines of week 48', async () => {
    const d = (await admin.req<Detail>('GET', `/tanks/${encodeURIComponent(TB01)}`)).data;
    const a = d.compare.find((c) => c.week === '2026-W48' && c.key === 'assembly')!;
    assert.ok(Math.abs(a.excelT! - 15) < 1e-9); // (60 % − 50 %) × 150 t
    assert.equal(a.reportLines, 2);
    assert.equal(a.flag, 'ok');
    const w = d.compare.find((c) => c.week === '2026-W48' && c.key === 'welding')!;
    assert.equal(w.flag, 'excel-only'); // the file progressed on welding, no welding line declared
    assert.deepEqual(
      d.history.map((h) => h.avancement),
      [100, 40],
    ); // newest first
  });

  test('a line with an unknown equipment is offered to the administrator for review', async () => {
    await admin.req('PUT', '/kv/report:khalid:2026-11-26', report('khalid', '2026-11-26', [line('a3', 10, { equipement: 'BAC X | INCONNU | ?', lineId: 'L-X' })]));
    const r = (await admin.req<{ review: { lines: { key: string }[] } }>('GET', '/tanks')).data.review;
    assert.equal(r.lines.length, 1);
    await admin.req('PUT', '/tanks/links', { kind: 'line', key: r.lines[0].key, tankId: 'PAP:5555-TB02:M76AKR15' });
    assert.equal((await tank(admin, 'PAP:5555-TB02:M76AKR15')).lines, 1);
    assert.equal((await admin.req<{ review: { lines: unknown[] } }>('GET', '/tanks')).data.review.lines.length, 0);
  });
});

describe('TEST E — re-importing a parts list keeps the history', () => {
  test('previous version kept, report lines unchanged', async () => {
    const v1 = {
      project: 'PAP',
      file: 'v1.xlsm',
      importedAt: 1,
      tanks: [{ code: 'TB01', name: 'Sump Tank', drawing: 'M76AAR15', parts: [{ rep: '1A', des: 'VIROLE', part: 'Virole', qty: 10, kg: 10000 }] }],
    };
    const v2 = { ...v1, file: 'v2.xlsm', importedAt: 2, tanks: [{ ...v1.tanks[0], parts: [{ rep: '1A', des: 'VIROLE', part: 'Virole', qty: 12, kg: 12500 }] }] };
    await admin.req('PUT', '/kv/nomenclature:PAP', v1);
    await admin.req('PUT', '/kv/nomenclature:PAP', v2);
    const hist = (await admin.req<{ id: number }[]>('GET', '/tanks/history?key=' + encodeURIComponent('nomenclature:PAP'))).data;
    assert.equal(hist.length, 1);
    const old = (await admin.req<{ value: typeof v1 }>('GET', `/tanks/history?id=${hist[0].id}`)).data;
    assert.equal(old.value.file, 'v1.xlsm');
    assert.equal(old.value.tanks[0].parts[0].kg, 10000);
    // the report line still holds the weight it was saved with (2 parts × 1 000 kg)
    const r = (await admin.req<{ activities: { pieces: { kg: number }[] }[] }>('GET', '/kv/report:khalid:2026-11-25')).data;
    assert.equal(r.activities[0].pieces[0].kg, 2000);
    const d = (await admin.req<{ nomenclature: { versions: number }; parts: { kg: number }[] }>('GET', `/tanks/${encodeURIComponent(TB01)}`)).data;
    assert.equal(d.nomenclature.versions, 1);
    assert.equal(d.parts[0].kg, 12500); // the tank sheet shows the current list
  });

  test('re-importing the same follow-up file twice does not create a version', async () => {
    await admin.req('PUT', '/kv/progress:PAP:2026-W48', snapshot('2026-W48', 0.6));
    const hist = (await admin.req<unknown[]>('GET', '/tanks/history?key=' + encodeURIComponent('progress:PAP:2026-W48'))).data;
    assert.equal(hist.length, 0);
  });
});

describe('rights on the tank pages', () => {
  test('a "user" account sees only its space; a manager sees every space', async () => {
    await admin.req('PUT', '/kv/report:najib:2026-11-25', report('najib', '2026-11-25', [line('n1', 30, { lineId: 'L-N' })]));
    const mk = async (username: string, role: string, profile: string) => {
      await admin.req('POST', '/accounts', { username, name: username, role, can_edit: false, profile, password: 'password-1234' });
      const c = new Client();
      await c.req('POST', '/auth/login', { username, password: 'password-1234' });
      return c;
    };
    const user = await mk('najib.user', 'user', 'najib');
    const manager = await mk('chef', 'manager', 'khalid');
    assert.equal((await tank(user)).lines, 1); // only NAJIB's line
    assert.equal((await tank(manager)).lines, 3); // KHALID 2 + NAJIB 1 (TB01)
    const u = (await user.req<{ review: unknown; spaces: string[] }>('GET', '/tanks')).data;
    assert.equal(u.review, null); // review is for the administrator
    assert.deepEqual(u.spaces, ['najib']);
    assert.equal((await user.req('PUT', '/tanks/links', { kind: 'line', key: 'x', tankId: null })).status, 403);
  });
});
