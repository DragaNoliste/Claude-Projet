import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore plain JavaScript module
import { servePasswordPage } from '../scripts/password-page.mjs';

test('one-time password page: secret address, checks, one change, then it stops', { timeout: 20000 }, async (t) => {
  const changed: string[] = [];
  const page = await servePasswordPage({ account: 'a<b>@x.ma', change: async (p: string) => void changed.push(p) });
  t.after(() => page.close()); // also when a check fails: an open page would keep the tests running
  const post = (a: string, b = a, headers: Record<string, string> = {}) => fetch(page.url, { method: 'POST', headers, body: new URLSearchParams({ a, b }) });
  assert.match(page.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}$/);
  assert.equal((await fetch(page.url.slice(0, -1) + '_')).status, 404);
  const shown = await (await fetch(page.url)).text();
  assert.ok(shown.includes('a&lt;b&gt;@x.ma') && !shown.includes('a<b>'));
  assert.match(await (await post('short')).text(), /12 et 72/);
  assert.match(await (await post('long-enough-1é', 'long-enough-2é')).text(), /différents/);
  assert.equal((await post('long-enough-1é', 'long-enough-1é', { origin: 'https://elsewhere.example' })).status, 405);
  assert.deepEqual(changed, []);
  // what a browser sends with the form: the page's own address as origin (the page must not forbid it)
  assert.equal((await fetch(page.url)).headers.get('referrer-policy'), 'same-origin');
  assert.match(await (await post('long-enough-1é', 'long-enough-1é', { origin: new URL(page.url).origin })).text(), /Mot de passe changé/);
  assert.equal(await page.done, true);
  assert.deepEqual(changed, ['long-enough-1é']);
  await assert.rejects(fetch(page.url), 'the page is closed afterwards');
});
