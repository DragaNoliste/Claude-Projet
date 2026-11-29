/**
 * The change history in the cloud, read from audit_log (written by the database, migrations 5 and 6). The rules
 * only give it to the administrator and to accounts with cost access; only the administrator can restore.
 */
import { describeChange } from '../core/history.ts';
import type { Entry, HistoryApi } from '../features/account/historyApi.ts';
import type { CloudEngine } from '../shared/db.ts';
import type { Backend, Row } from './store.ts';

const LIMIT = 400;

export function createCloudHistory(store: CloudEngine, backend: Backend, me: { workspace: string; user: string; name: string }): HistoryApi {
  const ws = { workspace_id: me.workspace };
  /** what an audit entry kept: nothing (null) = the item did not exist */
  const kept = (r: Row) => (r.before === null || r.before === undefined ? undefined : (r.before as unknown));

  const current = async (key: string): Promise<unknown> => {
    if (key.startsWith('project:')) return (await store.getProject(key.slice(8))) ?? null;
    const link = /^link:([^:]+):(.*)$/s.exec(key);
    if (link) {
      const [r] = await backend.select('tank_links', { eq: { ...ws, kind: link[1], key: link[2] } });
      return r ? r.tank_id : null;
    }
    return (await store.kvGet(key)) ?? null;
  };

  return {
    async list(keyPrefix, days) {
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const rows = await backend.select('audit_log', { eq: ws, gte: ['last_at', since], ...(keyPrefix ? { prefix: ['key', keyPrefix] as [string, string] } : {}) });
      rows.sort((a, b) => Number(b.id) - Number(a.id));
      const shown = rows.slice(0, LIMIT);
      // after a change = before the next change of the same item, or the item as it is now
      const now = new Map<string, unknown>();
      for (const key of new Set(shown.map((r) => String(r.key)))) now.set(key, (await current(key)) ?? undefined);
      const newer = new Map<string, unknown>();
      return shown.map((r): Entry => {
        const key = String(r.key);
        const after = newer.has(key) ? newer.get(key) : now.get(key);
        newer.set(key, kept(r));
        return {
          id: Number(r.id),
          at: Date.parse(String(r.at)),
          last_at: Date.parse(String(r.last_at)),
          account_name: (r.user_name as string) || (r.user_id === me.user ? me.name : null),
          kind: String(r.kind),
          key,
          action: r.action as Entry['action'],
          summary: describeChange(key, kept(r), r.action === 'delete' ? undefined : after),
          saves: Number(r.saves ?? 1),
          has_before: kept(r) === undefined ? 0 : 1,
        };
      });
    },
    async before(id) {
      const [r] = await backend.select('audit_log', { eq: { ...ws, id } });
      if (!r) throw new Error('Entrée inconnue.');
      return r.before ?? null;
    },
    current,
    restore: (id) => backend.call('restore_change', { entry: id }),
  };
}
