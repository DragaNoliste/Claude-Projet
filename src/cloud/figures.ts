/**
 * Réservoirs and Pilotage in the cloud: the documents are read from Supabase (only what the rules allow) and the
 * figures computed in the browser by the same core as the local server (core/figures.ts).
 */
import { loadTanks, performanceAnswer, resolveTank, tankList, tankPage, type StoredDocs } from '../core/figures.ts';
import type { CostSettings, Planning } from '../core/index.ts';
import type { TanksApi, TankList, TankPage } from '../features/tanks/api.ts';
import type { Perf } from '../features/performance/api.ts';
import type { CloudEngine } from '../shared/db.ts';
import type { Backend, Row } from './store.ts';

export interface Viewer {
  workspace: string;
  role: 'admin' | 'manager' | 'user';
  /** data space the person is limited to, null = every space */
  space: string | null;
}

export function createCloudFigures(store: CloudEngine, backend: Backend, me: Viewer) {
  const ws = { workspace_id: me.workspace };
  const values = async <T>(prefix: string) => (await store.kvPrefix<T>(prefix)).map(([, v]) => v);

  const read = async (): Promise<StoredDocs> => {
    const [spaces, settings, reports, projects, snapshots, nomenclatures, links] = await Promise.all([
      store.kvGet<StoredDocs['spaces']>('users'),
      store.kvPrefix<StoredDocs['settings'][number][1]>('reportSettings:'),
      values<StoredDocs['reports'][number]>('report:'),
      store.listProjects(),
      values<StoredDocs['snapshots'][number]>('progress:'),
      values<StoredDocs['nomenclatures'][number]>('nomenclature:'),
      backend.select('tank_links', { eq: ws }),
    ]);
    return {
      spaces: spaces ?? [],
      settings: settings.map(([k, v]) => [k.split(':')[1], v]),
      reports,
      projects: [...projects].sort((a, b) => b.updatedAt - a.updatedAt),
      snapshots,
      nomenclatures,
      links: links as unknown as StoredDocs['links'],
    };
  };
  const load = async () => loadTanks(await read(), me.role === 'user' ? me.space : null);

  const tanks: TanksApi = {
    list: async () => tankList(await load(), me.role === 'admin') as TankList,
    get: async (id) => {
      const d = await load();
      const key = (n: { project: string }) => `nomenclature:${n.project}`;
      const counts = new Map<string, number>();
      for (const n of d.nomenclatures) counts.set(key(n), (await backend.select('document_history', { eq: { ...ws, key: key(n) } })).length);
      const page = tankPage(d, id, (k) => counts.get(k) ?? 0);
      if (!page) throw new Error('Réservoir inconnu.');
      return page as TankPage;
    },
    resolve: async (q) => ({ id: resolveTank(await load(), { excel: q.excelKey, projet: q.projet, equipement: q.equipement }) }),
    link: async (kind, key, tankId) => {
      if (me.role !== 'admin') throw new Error('Réservé à l’administrateur.');
      if (tankId === 'auto') await backend.remove('tank_links', { eq: { ...ws, kind, key } });
      else await backend.upsert('tank_links', { ...ws, kind, key, tank_id: tankId } as Row, ['workspace_id', 'kind', 'key']);
      return { ok: true };
    },
  };

  const performance = async (): Promise<Perf> => {
    const seesCosts = me.role !== 'user';
    const [d, planning, costs] = await Promise.all([load(), store.kvGet<Planning>('planning'), seesCosts ? store.kvGet<CostSettings>('costSettings') : Promise.resolve(undefined)]);
    return performanceAnswer(d, planning, seesCosts ? costs : false);
  };

  return { tanks, performance };
}
