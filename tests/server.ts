/**
 * A REAL server on a temporary empty database, for the workflow tests (never the live database).
 *   const srv = await startServer();  … srv.client() … await srv.stop();
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.ts';

export class Client {
  cookie = '';
  id = Math.random().toString(36).slice(2);
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  async req<T = any>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T; headers: Headers }> {
    const r = await fetch(this.base + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Client': this.id, ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const c = r.headers.get('set-cookie');
    if (c) this.cookie = c.split(';')[0];
    return { status: r.status, data: (await r.json().catch(() => null)) as T, headers: r.headers };
  }
}

export async function startServer() {
  const port = 5900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}/api`;
  const dir = mkdtempSync(path.join(tmpdir(), 'cp-srv-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB: path.join(dir, 'test.db'), BACKUP_DIR: path.join(dir, 'auto'), NO_AUTO_BACKUP: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + '/health')).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const admin = new Client(base);
  assert.equal((await admin.req('POST', '/auth/setup', { username: 'admin', name: 'Khalid', password: 'admin-test-1234', profile: 'khalid' })).status, 200);
  return {
    admin,
    client: () => new Client(base),
    /** creates an account and returns it signed in */
    async account(username: string, role: 'user' | 'manager' | 'admin', profile: string, canEdit = false) {
      await admin.req('POST', '/accounts', { username, name: username, role, canEdit, profile, password: 'password-1234' });
      const c = new Client(base);
      assert.equal((await c.req('POST', '/auth/login', { username, password: 'password-1234' })).status, 200);
      return c;
    },
    async stop() {
      await new Promise<void>((done) => {
        if (proc.exitCode !== null) return done();
        proc.once('exit', () => done());
        proc.kill();
      });
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}
