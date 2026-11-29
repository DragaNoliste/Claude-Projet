/**
 * Publication on the internet (tunnel / reverse proxy on the same PC): the REAL server on a temporary database.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.ts';

describe('behind a tunnel or a proxy', () => {
  let srv: Awaited<ReturnType<typeof startServer>>;
  before(async () => {
    srv = await startServer();
  });
  after(() => srv.stop());
  const HTTPS = { 'X-Forwarded-Proto': 'https', 'CF-Connecting-IP': '203.0.113.7' };
  const login = (password: string, headers: Record<string, string> = {}, username = 'admin') =>
    srv.client().req<{ refused?: boolean; error?: string }>('POST', '/auth/login', { username, password }, headers);

  test('the session cookie is "Secure" through HTTPS, not on the local network', async () => {
    const web = await login('admin-test-1234', HTTPS);
    assert.match(web.headers.get('set-cookie')!, /; Secure/);
    assert.match(web.headers.get('strict-transport-security')!, /max-age/);
    const lan = await login('admin-test-1234');
    assert.doesNotMatch(lan.headers.get('set-cookie')!, /Secure/);
    assert.equal(lan.headers.get('strict-transport-security'), null);
    assert.equal(lan.headers.get('x-frame-options'), 'DENY');
  });

  test('the first administrator can never be created through the tunnel', async () => {
    const direct = (await srv.client().req<{ setupAllowed: boolean }>('GET', '/auth/status')).data;
    assert.equal(direct.setupAllowed, true);
    const tunnel = (await srv.client().req<{ setupAllowed: boolean }>('GET', '/auth/status', undefined, HTTPS)).data;
    assert.equal(tunnel.setupAllowed, false);
  });

  test('wrong passwords block that visitor only, not everybody behind the tunnel', async () => {
    const attacker = { 'CF-Connecting-IP': '198.51.100.1' };
    for (let i = 0; i < 8; i++) await login('wrong-password', attacker);
    assert.match((await login('admin-test-1234', attacker)).data.error!, /Trop de tentatives/);
    assert.equal((await login('admin-test-1234', { 'CF-Connecting-IP': '198.51.100.2' })).data.refused, undefined);
  });

  test('an account attacked from many addresses is paused', async () => {
    await srv.account('chef', 'user', 'khalid');
    for (let i = 0; i < 50; i++) await login('wrong-password', { 'CF-Connecting-IP': `192.0.2.${i}` }, 'chef');
    assert.match((await login('password-1234', { 'CF-Connecting-IP': '192.0.2.200' }, 'chef')).data.error!, /Trop de tentatives/);
  });

  test('visitors who are not signed in learn nothing and cannot send large bodies', async () => {
    const h = (await srv.client().req<Record<string, unknown>>('GET', '/health')).data;
    assert.equal(h.file, undefined);
    assert.equal(h.reports, undefined);
    await assert.rejects(async () => {
      const r = await login('x'.repeat(50_000));
      assert.equal(r.status, 200);
    });
    assert.equal((await srv.admin.req('GET', '/health')).status, 200); // the server is still there
  });

  test('new passwords need 8 characters', async () => {
    const r = await srv.admin.req<{ refused?: boolean }>('POST', '/accounts', { username: 'court', password: '1234567' });
    assert.equal(r.data.refused, true);
  });
});
