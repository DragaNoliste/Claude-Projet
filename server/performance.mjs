/**
 * Performance API (phase 4): GET /api/performance
 * Projects, tanks and weeks: progress (weekly files) vs planning, forecast, hours, labour cost, productivity.
 * Computed by the shared core (src/core/performance.ts) from the stored documents.
 * The costs (hourly rates, amounts, budgets in money) are only sent to the administrator and the managers.
 */
import * as core from '../src/core/index.ts';
import { q } from './database.mjs';
import { send } from './http.mjs';
import { load } from './tanks.mjs';

const parse = (v) => {
  try {
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
};

export function performanceApi(req, res, me) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Méthode non prise en charge.' });
  const seesCosts = me.role === 'admin' || me.role === 'manager';
  const costs = seesCosts ? parse(q.kvGet.get('costSettings')?.value) : false;
  return send(res, 200, core.performanceAnswer(load(me), parse(q.kvGet.get('planning')?.value), costs));
}
