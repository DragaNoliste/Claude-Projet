import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { toAccount, toCloudRights, type Membership } from '../src/cloud/roles.ts';

const user = { id: 'u1', email: 'jean.dupont@example.com', created_at: '2026-11-29T10:00:00Z' };
const member = (m: Partial<Membership>): Membership => ({ workspace_id: 'w', role: 'viewer', space_id: null, sees_costs: false, active: true, ...m });

describe('cloud roles → application account', () => {
  test('administrator', () => {
    const a = toAccount(user, 'Jean', member({ role: 'admin', sees_costs: true }));
    assert.equal(a.role, 'admin');
    assert.equal(a.canEdit, true);
    assert.equal(a.profile, null);
    assert.equal(a.name, 'Jean');
  });
  test('editor limited to a space = the former "user" with modification right', () => {
    const a = toAccount(user, '', member({ role: 'editor', space_id: 'najib' }));
    assert.deepEqual([a.role, a.canEdit, a.profile], ['user', true, 'najib']);
    assert.equal(a.name, 'jean.dupont');
  });
  test('viewer with cost access = the former read-only manager', () => {
    const a = toAccount(user, 'M', member({ sees_costs: true }));
    assert.deepEqual([a.role, a.canEdit], ['manager', false]);
  });
  test('viewer without cost access can neither modify nor manage', () => {
    const a = toAccount(user, 'V', member({ space_id: 'khalid' }));
    assert.deepEqual([a.role, a.canEdit], ['user', false]);
  });
  test('site member = the "site" role, may fill the site columns, never gets cost access', () => {
    const a = toAccount(user, 'Chantier', member({ role: 'site' }));
    assert.deepEqual([a.role, a.canEdit], ['site', true]);
    assert.deepEqual(toCloudRights('site', false), { role: 'site', sees_costs: false });
  });
});
