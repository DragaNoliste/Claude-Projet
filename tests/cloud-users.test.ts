/** User management: the protected function against an in-memory directory, and the page's mapping to it. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { handle, type Directory, type Member } from '../supabase/functions/manage-users/index.ts';
import { createCloudAccounts } from '../src/cloud/accounts.ts';
import { toAccount, toCloudRights } from '../src/cloud/roles.ts';

function directory() {
  const members = new Map<string, Member[]>([
    [
      'w',
      [
        { user_id: 'boss', role: 'admin', space_id: null, sees_costs: true, active: true },
        { user_id: 'ed', role: 'editor', space_id: 'najib', sees_costs: false, active: true },
      ],
    ],
    ['other', [{ user_id: 'stranger', role: 'admin', space_id: null, sees_costs: true, active: true }]],
  ]);
  const people = new Map(['boss', 'ed', 'stranger'].map((id) => [id, { email: `${id}@x.ma`, name: id, created_at: null, last_sign_in_at: null }]));
  const log: string[] = [];
  const d: Directory = {
    userOfToken: async (t) => (people.has(t) ? t : null),
    members: async (w) => (members.get(w) ?? []).map((m) => ({ ...m })),
    memberElsewhere: async (w, u) => [...members].some(([k, l]) => k !== w && l.some((m) => m.user_id === u)),
    spaceExists: async (_w, s) => s === 'khalid' || s === 'najib',
    person: async (u) => people.get(u)!,
    createUser: async (email, _p, name) => (people.set('new', { email, name, created_at: null, last_sign_in_at: null }), log.push('create'), 'new'),
    setName: async (u, name, email) => void people.set(u, { ...people.get(u)!, name, email }),
    setPassword: async (u) => void log.push(`password ${u}`),
    setBlocked: async (u, b) => void log.push(`blocked ${u} ${b}`),
    deleteUser: async (u) => void (people.delete(u), members.set('w', members.get('w')!.filter((m) => m.user_id !== u)), log.push(`delete ${u}`)),
    addMember: async (w, m) => void members.get(w)!.push(m),
    changeMember: async (w, m) => void members.set(w, members.get(w)!.map((x) => (x.user_id === m.user_id ? m : x))),
  };
  return { d, members, log };
}
const ask = async (d: Directory, token: string | null, body: unknown) => {
  const r = await handle(d, new Request('http://f/manage-users', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

describe('manage-users: who may call it', () => {
  test('nobody without a valid session', async () => {
    const { d } = directory();
    assert.equal((await ask(d, null, { action: 'list', workspace: 'w' })).status, 401);
    assert.equal((await ask(d, 'forged', { action: 'list', workspace: 'w' })).status, 401);
  });
  test('only an active administrator of THAT workspace', async () => {
    const { d, members, log } = directory();
    for (const who of ['ed', 'stranger']) assert.equal((await ask(d, who, { action: 'list', workspace: 'w' })).status, 403);
    assert.equal((await ask(d, 'boss', { action: 'list', workspace: 'other' })).status, 403);
    assert.equal((await ask(d, 'boss', { action: 'remove', workspace: 'w', user_id: 'stranger' })).status, 404);
    members.get('w')![0].active = false;
    assert.equal((await ask(d, 'boss', { action: 'list', workspace: 'w' })).status, 403);
    assert.deepEqual(log, []);
  });
});

describe('manage-users: rules', () => {
  test('create checks the address, the password and the space, then adds the member', async () => {
    const { d, members, log } = directory();
    const base = { action: 'create', workspace: 'w', email: 'N@X.ma', password: 'long-enough', role: 'viewer', space_id: 'najib', sees_costs: false };
    for (const bad of [{ email: 'nope' }, { password: 'short' }, { space_id: 'ghost' }, { role: 'owner' }]) assert.equal((await ask(d, 'boss', { ...base, ...bad })).status, 400);
    assert.deepEqual(log, []);
    const r = await ask(d, 'boss', base);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.user.email, r.body.user.role, r.body.user.space_id], ['n@x.ma', 'viewer', 'najib']);
    assert.equal(members.get('w')!.length, 3);
  });
  test('a failure after creating the login removes it again', async () => {
    const { d, log } = directory();
    d.addMember = async () => {
      throw new Error('boom');
    };
    const quiet = console.error;
    console.error = () => {};
    const r = await ask(d, 'boss', { action: 'create', workspace: 'w', email: 'a@b.ma', password: 'long-enough' });
    console.error = quiet;
    assert.equal(r.status, 500);
    assert.deepEqual(log, ['create', 'delete new']);
  });
  test('the last administrator cannot be demoted, disabled or removed', async () => {
    const { d } = directory();
    for (const change of [{ role: 'viewer' }, { active: false }]) assert.equal((await ask(d, 'boss', { action: 'update', workspace: 'w', user_id: 'boss', ...change })).status, 400);
    assert.equal((await ask(d, 'boss', { action: 'remove', workspace: 'w', user_id: 'boss' })).status, 400);
  });
  test('disabling blocks the login, re-enabling restores it; an administrator has every space', async () => {
    const { d, members, log } = directory();
    await ask(d, 'boss', { action: 'update', workspace: 'w', user_id: 'ed', active: false });
    await ask(d, 'boss', { action: 'update', workspace: 'w', user_id: 'ed', active: true, role: 'admin', space_id: 'khalid', password: 'another-long-one' });
    assert.deepEqual(log, ['blocked ed true', 'password ed', 'blocked ed false']);
    assert.deepEqual(members.get('w')![1], { user_id: 'ed', role: 'admin', space_id: null, sees_costs: true, active: true });
  });
});

describe('the administration page ↔ the function', () => {
  test('every account type survives the round trip', () => {
    for (const role of ['manager', 'user'] as const)
      for (const canEdit of [true, false]) {
        const a = toAccount({ id: 'i', email: 'a@b.ma' }, 'A', { workspace_id: 'w', space_id: 'najib', active: true, ...toCloudRights(role, canEdit) });
        assert.deepEqual([a.role, a.canEdit], [role, canEdit]);
      }
    assert.deepEqual(toCloudRights('admin', false), { role: 'admin', sees_costs: true });
  });
  test('the page’s create and list go through the function and come back as accounts', async () => {
    const { d } = directory();
    const api = createCloudAccounts(async (body) => {
      const r = await ask(d, 'boss', body);
      if (r.status !== 200) throw new Error(r.body.error);
      return r.body;
    }, 'w');
    const made = await api.create({ username: 'new@x.ma', name: 'Nouveau', password: 'long-enough', role: 'manager', canEdit: false, profile: null });
    assert.deepEqual([made.username, made.name, made.role, made.canEdit, made.profile], ['new@x.ma', 'Nouveau', 'manager', false, null]);
    assert.equal((await api.list()).length, 3);
    await assert.rejects(api.remove('boss'), /propre compte/);
  });
});
