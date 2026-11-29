/**
 * History of the changes (audit_log): who changed what, when, and the value before.
 * Called inside the same transaction as the change itself.
 */
import * as core from '../src/core/index.ts';
import { q } from './database.mjs';

/** Saves of the same item by the same person within this delay form one history entry. */
const SESSION = 10 * 60 * 1000;

const parse = (v) => {
  try {
    return v ? JSON.parse(v) : undefined;
  } catch {
    return undefined;
  }
};

/** What changed, in words (stored texts; empty = does not exist). */
const exists = (v) => (v ? (parse(v) ?? v) : undefined);
const describe = (key, before, after) => core.describeChange(key, exists(before), exists(after));

/**
 * Records a change. `before` / `after`: stored text (null / '' = does not exist).
 * Returns nothing; never throws for an unreadable value.
 */
export function record(me, kind, key, before, after) {
  const now = Date.now();
  const b = before ?? null;
  const a = after || null;
  if (b === a) return;
  const action = b === null ? 'create' : a === null ? 'delete' : kind === 'restore' ? 'restore' : 'update';
  const last = q.auditLast.get(key);
  if (last && kind !== 'restore' && last.account_id === (me?.id ?? null) && now - last.last_at < SESSION && last.kind === kind) {
    // same person still working on it: one entry, from the value before the first save to now
    const act = last.before === null && a !== null ? 'create' : a === null ? 'delete' : 'update';
    q.auditExtend.run(now, act, describe(key, last.before, a), last.id);
    return;
  }
  q.auditInsert.run(now, now, me?.id ?? null, me?.name ?? null, kind, key, action, b, describe(key, b, a));
}

/** Who last changed an item, and when (for the "modifié par … à …" messages). */
export function lastChange(key) {
  const l = q.auditLast.get(key);
  return l ? { by: l.account_name, byId: l.account_id, at: l.last_at } : null;
}
