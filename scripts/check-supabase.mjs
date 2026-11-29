/**
 * Checks, from outside and WITHOUT signing in, that the Supabase project gives nothing to a stranger.
 * Read only: it creates, changes and deletes nothing. The key is never printed.
 *
 *   node --env-file=.env.local scripts/check-supabase.mjs
 */
const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const key = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
if (!url || !key) stop('Fill VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local first.');
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) stop('VITE_SUPABASE_URL should look like https://<project>.supabase.co');
if (!key.startsWith('sb_publishable_')) stop('The key must be the PUBLISHABLE key (it starts with sb_publishable_). Remove any other key from .env.local.');

let failed = 0;
const check = (ok, label, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
};
const call = async (path, init = {}) => {
  const r = await fetch(url + path, { ...init, headers: { apikey: key, 'Content-Type': 'application/json', ...init.headers }, signal: AbortSignal.timeout(20000) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

try {
  const auth = await call('/auth/v1/settings');
  check(auth.status === 200, 'project reachable, key accepted', `HTTP ${auth.status}`);
  check(auth.body?.disable_signup === true, 'public sign-up is off');
  check(auth.body?.external?.anonymous_users !== true, 'anonymous sign-in is off');

  const tables = ['workspaces', 'profiles', 'spaces', 'memberships', 'reports', 'photo_projects', 'documents', 'cost_settings', 'user_settings', 'files', 'tank_links', 'document_history', 'audit_log'];
  for (const t of tables) {
    const r = await call(`/rest/v1/${t}?select=*&limit=1`);
    // 42501 = "permission denied": the table exists and refuses a visitor
    check((r.status === 401 || r.status === 403) && r.body?.code === '42501', `table ${t}: refused to a visitor`, `HTTP ${r.status}${r.body?.code ? ` ${r.body.code}` : ''}`);
  }

  const list = await call('/storage/v1/object/list/photos', { method: 'POST', body: JSON.stringify({ prefix: '', limit: 10 }) });
  check(list.status >= 400 || (Array.isArray(list.body) && list.body.length === 0), 'photos: a visitor sees no file', `HTTP ${list.status}`);
  const open = await call('/storage/v1/object/public/photos/check.jpg');
  check(open.status >= 400, 'photos: no public address', `HTTP ${open.status}`);
} catch (e) {
  stop(`Could not reach Supabase: ${e.cause?.code || e.message}`);
}

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
