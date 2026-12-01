/**
 * Migration phase 5: multi-user tests against the REAL Supabase project.
 *
 *   npm run test:cloud
 *
 * It creates five temporary accounts (addresses @example.com, random passwords that stay in memory), signs them in
 * with the publishable key like the browser does, and checks visibility, rights, two people editing the same report,
 * photos, live updates, history, user management and sessions.
 *
 * Real data is never a target: every write — including the ones that must be refused — concerns a temporary report
 * dated 2000-01-03, temporary images and the temporary accounts. Everything temporary is removed at the end (also
 * after a failure), and the counts of the real data are compared before and after.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { supabaseBackend } from '../src/cloud/backend.ts';
import { createCloudHistory } from '../src/cloud/history.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { mergeReports } from '../src/core/merge.ts';

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/(rest\/v1)?\/?$/, '');
const publishable = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
const secret = (process.env.SUPABASE_SECRET_KEY || '').trim();
if (!url || !publishable.startsWith('sb_publishable_') || !secret.startsWith('sb_secret_')) stop('Needs .env.local (address, publishable key) and .env.migration.local (secret key).');

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const service = createClient(url, secret, options);
const TAG = `phase5-${randomBytes(4).toString('hex')}`;
const DATE = '2000-01-03';
const DATE2 = '2000-01-04';
const results = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const must = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};
const expect = (ok, text) => {
  if (!ok) throw new Error(text);
};
const rejects = async (promise, text) => {
  try {
    await promise;
  } catch {
    return;
  }
  throw new Error(text);
};
async function check(area, label, fn) {
  try {
    await fn();
    results.push({ area, label, ok: true });
    console.log(`OK    ${area}: ${label}`);
  } catch (e) {
    results.push({ area, label, ok: false, why: e.message });
    console.log(`FAIL  ${area}: ${label} (${e.message})`);
  }
}

const [workspace] = must(await service.from('workspaces').select('id'));
const ws = workspace.id;
const count = async (table, column = '*') => (await service.from(table).select(column, { count: 'exact', head: true }).eq('workspace_id', ws)).count;
const snapshot = async () => ({
  reports: await count('reports'),
  projects: await count('photo_projects'),
  documents: await count('documents'),
  files: await count('files'),
  members: await count('memberships'),
  history: await count('audit_log'),
});
const testIds = [`khalid:${DATE}`, `najib:${DATE}`, `khalid:${DATE2}`];
expect(must(await service.from('reports').select('id').eq('workspace_id', ws).in('id', testIds)).length === 0, 'A report already uses a test date: nothing done.');
const before = await snapshot();
const real = Object.fromEntries(
  await Promise.all(['khalid', 'najib'].map(async (s) => [s, (await service.from('reports').select('*', { count: 'exact', head: true }).eq('workspace_id', ws).eq('space_id', s)).count])),
);

const PEOPLE = {
  admin: { role: 'admin', space_id: null, sees_costs: true },
  editorK: { role: 'editor', space_id: 'khalid', sees_costs: false },
  editorAll: { role: 'editor', space_id: null, sees_costs: false },
  manager: { role: 'viewer', space_id: null, sees_costs: true },
  viewerN: { role: 'viewer', space_id: 'najib', sees_costs: false },
};
const who = {};
const created = [];

const report = (space, date, activities = []) => ({
  id: `${space}:${date}`,
  ownerId: space,
  date,
  header: { affaire: TAG, projets: '', atelier: '', etabliPar: '', verifiePar: '', revision: '' },
  effectif: {},
  activities,
  photos: [],
  next: {},
  problems: {},
  hse: { accidents: 0, presqu: 0, cq: 0, nc: 0, remarques: '' },
  createdAt: Date.now(),
  updatedAt: Date.now(),
});
const line = (id, activite) => ({ id, projet: 'PAP', type: 'ACTIVITE', equipement: '', repere: '', activite, nbr: '1', mo: '', unite: '', qte: '', avancement: 0, etat: 'auto', obs: '', depuis: '' });
const picture = new Blob([new Uint8Array([0xff, 0xd8, 0xff, ...randomBytes(64)])], { type: 'image/jpeg' });
const imageKey = `rp:${TAG}`;
const reportKey = `report:khalid:${DATE}`;

try {
  // ------------------------------------------------------------ accounts and sign-in
  for (const [name, rights] of Object.entries(PEOPLE)) {
    const email = `${TAG}-${name.toLowerCase()}@example.com`;
    const password = randomBytes(18).toString('base64url');
    const user = must(await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `${TAG} ${name}` } })).user;
    created.push(user.id);
    must(await service.from('memberships').insert({ workspace_id: ws, user_id: user.id, ...rights, active: true }));
    const client = createClient(url, publishable, options);
    await check('session', `${name} signs in`, async () => void must(await client.auth.signInWithPassword({ email, password })));
    const backend = supabaseBackend(client);
    const store = createCloudStore(backend, { workspace: ws, user: user.id, canWrite: rights.role !== 'viewer', space: () => rights.space_id ?? 'khalid' });
    who[name] = { id: user.id, email, password, client, backend, store, rights };
  }
  const { admin, editorK, editorAll, manager, viewerN } = who;
  const reportsSeen = async (p) => (await p.store.kvPrefix('report:')).length;

  // ------------------------------------------------------------ visibility
  await check('visibility', 'administrator, unlimited editor and manager see every real report', async () => {
    for (const p of [admin, editorAll, manager]) expect((await reportsSeen(p)) === real.khalid + real.najib, `sees ${await reportsSeen(p)}`);
  });
  await check('visibility', 'a person limited to a space sees only its reports', async () => {
    expect((await reportsSeen(editorK)) === real.khalid, `KHALID editor sees ${await reportsSeen(editorK)}`);
    expect((await reportsSeen(viewerN)) === real.najib, `NAJIB viewer sees ${await reportsSeen(viewerN)}`);
  });
  await check('visibility', 'costs: manager and administrator only', async () => {
    expect((await manager.store.kvGet('costSettings')) !== undefined, 'manager sees no cost settings');
    for (const p of [editorK, viewerN]) expect((await p.store.kvGet('costSettings')) === undefined, 'cost settings visible');
  });
  await check('visibility', 'a signed-in person sees their own workspace only', async () => {
    for (const p of Object.values(who)) expect((await p.backend.select('workspaces', {})).length === 1, 'several workspaces');
  });

  // ------------------------------------------------------------ creation and rights
  let first;
  await check('rights', 'an editor creates a report in their space', async () => {
    first = await editorK.store.saveVersioned(reportKey, report('khalid', DATE, [line('a', 'start')]), 'new');
    expect(first.ok, 'not created');
  });
  await check('rights', 'the KHALID editor cannot create in NAJIB', async () => {
    await rejects(editorK.store.saveVersioned(`report:najib:${DATE}`, report('najib', DATE), 'new'), 'created in NAJIB');
  });
  await check('rights', 'viewers cannot write, even bypassing the application', async () => {
    for (const p of [viewerN, manager]) {
      await rejects(p.backend.insert('reports', { workspace_id: ws, id: `khalid:${DATE2}`, space_id: 'khalid', report_date: DATE2, data: {} }), 'insert accepted');
      expect((await p.backend.update('reports', { workspace_id: ws, id: `khalid:${DATE}` }, { data: {} })).length === 0, 'update accepted');
      await p.backend.remove('reports', { eq: { workspace_id: ws, id: `khalid:${DATE}` } }).catch(() => {});
    }
    expect((await admin.store.kvGet(reportKey))?.activities?.length === 1, 'the report was changed or removed');
  });
  await check('rights', 'nobody can give themselves more rights', async () => {
    for (const p of [editorK, viewerN]) expect((await p.backend.update('memberships', { workspace_id: ws, user_id: p.id }, { role: 'admin', space_id: null, sees_costs: true })).length === 0, 'rights changed');
  });

  // ------------------------------------------------------------ two people on the same report
  await check('simultaneous', 'the second save is refused as a conflict, then merged without loss', async () => {
    const a = await editorK.store.getVersioned(reportKey);
    const b = await editorAll.store.getVersioned(reportKey);
    expect(a.updated === b.updated, 'different starting versions');
    const mine = { ...a.value, activities: [...a.value.activities, line('k', 'added by the first editor')], updatedAt: Date.now() };
    const theirs = { ...b.value, activities: [...b.value.activities, line('n', 'added by the second editor')], updatedAt: Date.now() };
    expect((await editorK.store.saveVersioned(reportKey, mine, a.updated)).ok, 'first save refused');
    const second = await editorAll.store.saveVersioned(reportKey, theirs, b.updated);
    expect(!second.ok, 'the second save overwrote the first');
    const merged = mergeReports(b.value, theirs, second.conflict.value);
    expect((await editorAll.store.saveVersioned(reportKey, merged.value, second.conflict.updated)).ok, 'merged save refused');
    const ids = (await admin.store.kvGet(reportKey)).activities.map((x) => x.id).sort();
    expect(ids.join() === 'a,k,n', `lines kept: ${ids.join()}`);
  });

  // ------------------------------------------------------------ photos
  await check('photos', 'an editor uploads; people allowed in that space download the same image', async () => {
    await editorK.store.putBlobs([[imageKey, picture]]);
    for (const p of [editorAll, manager]) {
      const got = await p.store.getBlob(imageKey);
      expect(got && Buffer.from(await got.arrayBuffer()).equals(Buffer.from(await picture.arrayBuffer())), 'image differs or missing');
    }
  });
  await check('photos', 'a person of another space gets nothing, even knowing the path', async () => {
    expect((await viewerN.store.getBlob(imageKey)) === undefined, 'image visible');
    const [row] = must(await service.from('files').select('storage_path').eq('workspace_id', ws).eq('key', imageKey));
    expect((await viewerN.client.storage.from('photos').download(row.storage_path)).error, 'download by path accepted');
  });
  await check('photos', 'a viewer cannot upload', async () => {
    await rejects(viewerN.backend.upload(`${ws}/najib/${TAG}`, picture, 'image/jpeg'), 'upload accepted');
  });

  // ------------------------------------------------------------ live updates
  await check('live', 'changes reach the people allowed to see them, and only them', async () => {
    const received = { manager: 0, viewerN: 0 };
    const channels = [];
    for (const name of Object.keys(received)) {
      const p = who[name];
      await p.client.realtime.setAuth((await p.client.auth.getSession()).data.session.access_token);
      await new Promise((resolve, reject) => {
        const channel = p.client
          .channel(`${TAG}-${name}`)
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'reports' }, (c) => c.new.id === `khalid:${DATE}` && received[name]++)
          .subscribe((status) => (status === 'SUBSCRIBED' ? resolve() : status !== 'CLOSED' && reject(new Error(`channel ${status}`))));
        channels.push([p.client, channel]);
        setTimeout(() => reject(new Error('subscription timed out')), 15000);
      });
    }
    await wait(2000);
    const cur = await editorK.store.getVersioned(reportKey);
    expect((await editorK.store.saveVersioned(reportKey, { ...cur.value, updatedAt: Date.now() }, cur.updated)).ok, 'save refused');
    for (let i = 0; i < 20 && !received.manager; i++) await wait(500);
    await wait(2000);
    for (const [client, channel] of channels) await client.removeChannel(channel);
    expect(received.manager > 0, 'the manager received nothing');
    expect(received.viewerN === 0, 'the NAJIB viewer received a KHALID change');
  });

  // ------------------------------------------------------------ history and restore
  await check('history', 'only the administrator can restore; the previous version comes back', async () => {
    const history = (p) => createCloudHistory(p.store, p.backend, { workspace: ws, user: p.id, name: TAG });
    const entries = await history(admin).list(reportKey, 1);
    const entry = entries.find((e) => e.has_before);
    expect(entry, 'no entry with a previous version');
    const old = await history(admin).before(entry.id);
    await rejects(history(editorK).restore(entry.id), 'an editor restored');
    await rejects(history(manager).restore(entry.id), 'the manager restored');
    expect((await history(editorK).list('', 1)).length === 0, 'an editor reads the history');
    await history(admin).restore(entry.id);
    expect(JSON.stringify(await admin.store.kvGet(reportKey)) === JSON.stringify(old), 'content differs after restore');
  });

  // ------------------------------------------------------------ user management and sessions
  const manage = async (p, body) => {
    const { data, error } = await p.client.functions.invoke('manage-users', { body: { workspace: ws, ...body } });
    if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? error.message);
    return data;
  };
  await check('users', 'only the administrator manages accounts', async () => {
    for (const p of [editorK, editorAll, manager, viewerN]) await rejects(manage(p, { action: 'list' }), 'allowed');
    expect((await manage(admin, { action: 'list' })).users.length >= 5, 'list incomplete');
  });
  await check('users', 'a disabled account loses access at once and cannot sign in; re-enabled, it works again', async () => {
    await manage(admin, { action: 'update', user_id: viewerN.id, active: false });
    expect((await reportsSeen(viewerN)) === 0, 'the open session still reads reports');
    const other = createClient(url, publishable, options);
    expect((await other.auth.signInWithPassword({ email: viewerN.email, password: viewerN.password })).error, 'sign-in accepted');
    await manage(admin, { action: 'update', user_id: viewerN.id, active: true });
    must(await viewerN.client.auth.signInWithPassword({ email: viewerN.email, password: viewerN.password }));
    expect((await reportsSeen(viewerN)) === real.najib, 'access not restored');
  });
  await check('session', 'a changed password replaces the old one', async () => {
    const next = randomBytes(18).toString('base64url');
    must(await editorAll.client.auth.updateUser({ password: next }));
    const other = createClient(url, publishable, options);
    expect((await other.auth.signInWithPassword({ email: editorAll.email, password: editorAll.password })).error, 'old password accepted');
    must(await other.auth.signInWithPassword({ email: editorAll.email, password: next }));
  });
  await check('session', 'after signing out, nothing can be read', async () => {
    must(await editorK.client.auth.signOut({ scope: 'local' }));
    await rejects(editorK.backend.select('reports', { eq: { workspace_id: ws } }), 'still reads');
  });
} catch (e) {
  results.push({ area: 'setup', label: 'the tests stopped', ok: false, why: e.message });
  console.log(`FAIL  setup: ${e.message}`);
} finally {
  // ------------------------------------------------------------ remove everything temporary
  console.log('\nCleaning up...');
  await check('cleanup', 'temporary images, reports, history entries and accounts removed', async () => {
    const files = must(await service.from('files').select('key, storage_path').eq('workspace_id', ws).eq('key', imageKey));
    if (files.length) {
      must(await service.from('files').delete().eq('workspace_id', ws).eq('key', imageKey));
      must(await service.storage.from('photos').remove(files.map((f) => f.storage_path)));
    }
    await service.storage.from('photos').remove([`${ws}/najib/${TAG}`]);
    must(await service.from('reports').delete().eq('workspace_id', ws).in('id', testIds));
    must(await service.from('audit_log').delete().eq('workspace_id', ws).in('key', testIds.map((id) => `report:${id}`)));
    if (created.length) must(await service.from('audit_log').delete().eq('workspace_id', ws).in('user_id', created));
    for (const id of created) must(await service.auth.admin.deleteUser(id));
  });
  await check('cleanup', 'the real data has the same counts as before', async () => {
    const after = await snapshot();
    expect(JSON.stringify(after) === JSON.stringify(before), `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  });
}

const failed = results.filter((r) => !r.ok);
const text = [
  `PHASE 5 TESTS ${new Date().toISOString()} (${TAG})`,
  ...results.map((r) => `${r.ok ? 'OK  ' : 'FAIL'} ${r.area}: ${r.label}${r.ok ? '' : ` (${r.why})`}`),
  failed.length ? `\n${failed.length} of ${results.length} FAILED` : `\nAll ${results.length} checks passed.`,
].join('\n');
mkdirSync(path.resolve('Sauvegardes', 'migration'), { recursive: true });
writeFileSync(path.resolve('Sauvegardes', `phase5-report.txt`), text + '\n');
console.log(`\n${failed.length ? `${failed.length} of ${results.length} FAILED` : `All ${results.length} checks passed.`}  Report: Sauvegardes\\phase5-report.txt`);
process.exit(failed.length ? 1 : 0);
