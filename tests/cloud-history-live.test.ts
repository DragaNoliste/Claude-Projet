import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createCloudHistory } from '../src/cloud/history.ts';
import { createEcho } from '../src/cloud/live.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { describeChange } from '../src/core/history.ts';
import { memory } from './memory-backend.ts';

const context = { workspace: 'w', user: 'u', canWrite: true, space: () => 'khalid' };

describe('cloud history', () => {
  test('each entry says what changed between its version and the next one; restore calls the database', async () => {
    const m = memory();
    const store = createCloudStore(m.backend, context);
    await store.kvSet('planning', { v: 3 });
    const at = new Date().toISOString();
    const entry = (id: number, action: string, before: unknown) => ({ workspace_id: 'w', id, key: 'planning', kind: 'kv', action, before, at, last_at: at, saves: 1, user_id: 'u', user_name: '' });
    m.t('audit_log').push(entry(1, 'create', null), entry(2, 'update', { v: 1 }), { ...entry(3, 'update', { v: 2 }), user_id: 'other', user_name: 'Najib' });
    const history = createCloudHistory(store, m.backend, { workspace: 'w', user: 'u', name: 'Khalid' });
    const list = await history.list('', 7);
    assert.deepEqual(
      list.map((e) => [e.id, e.summary, e.has_before, e.account_name]),
      [
        [3, 'modifié', 1, 'Najib'],
        [2, 'modifié', 1, 'Khalid'],
        [1, 'créé', 0, 'Khalid'],
      ],
    );
    assert.deepEqual(await history.before(2), { v: 1 });
    assert.deepEqual(await history.current('planning'), { v: 3 });
    await history.restore(2);
    assert.deepEqual(m.calls, [['restore_change', { entry: 2 }]]);
  });
  test('the summaries are the same words as the local server', () => {
    assert.equal(describeChange('planning', undefined, {}), 'créé');
    assert.equal(describeChange('planning', {}, undefined), 'supprimé');
    assert.equal(describeChange('progress:5555:S47', {}, {}), 'fichier de suivi réimporté');
    assert.equal(describeChange('users', [], []), 'espaces / listes d’équipements modifiés');
  });
});

describe('cloud live updates', () => {
  test('own changes are ignored, the others are announced with the application keys', async () => {
    const m = memory();
    const echo = createEcho();
    const store = createCloudStore(echo.track(m.backend), context);
    await store.kvSet('planning', { a: 1 });
    const row = { ...m.t('documents')[0] };
    assert.equal(echo.event({ table: 'documents', eventType: 'INSERT', new: row, old: {} }, 'w'), null);
    const other = echo.event({ table: 'documents', eventType: 'UPDATE', new: { ...row, version: 999999, updated_by: 'x' }, old: {} }, 'w');
    assert.deepEqual([other?.type, other?.key, other?.action, other?.byId, other?.updated], ['kv', 'planning', 'update', 'x', 999999]);

    await store.kvSet('planning', undefined);
    const gone = { table: 'documents', eventType: 'DELETE' as const, new: {}, old: { workspace_id: 'w', key: 'planning' } };
    assert.equal(echo.event(gone, 'w'), null, 'my deletion');
    assert.equal(echo.event(gone, 'w')?.action, 'delete', 'a later deletion by somebody else');
    assert.equal(echo.event({ ...gone, old: { workspace_id: 'elsewhere', key: 'planning' } }, 'w'), null);
    assert.equal(echo.event({ table: 'reports', eventType: 'INSERT', new: { workspace_id: 'w', id: 'khalid:2026-11-27', version: 5 }, old: {} }, 'w')?.key, 'report:khalid:2026-11-27');
  });
});
