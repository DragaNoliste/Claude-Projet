/**
 * Site follow-up of the parts (src/core/partsite.ts): received with a Bon de réception, installed, blockage note,
 * and their storage in documents separate from the parts. A failure means a site rule changed.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core/index.ts';
import type { PartLine } from '../src/core/index.ts';
import { createCloudStore } from '../src/cloud/store.ts';
import { memory } from './memory-backend.ts';

const part = (id: string, kg: number): PartLine => ({ id, rep: id.toUpperCase(), des: '', section: 'Shell', qty: 1, kg, stages: core.emptyStages(), delivered: 0 });
const parts = [part('a', 100), part('b', 300)];
const empty = core.emptySite('PAP', 'T1');
const AT = '2026-12-02T10:00:00.000Z';
const ok = (r: core.SiteResult) => {
  assert.ok(r.ok, r.ok ? '' : r.error);
  return r.ok ? r.doc : empty;
};
const store = () => createCloudStore(memory().backend, { workspace: 'w', user: 'u', canWrite: true, space: () => null });

describe('keys and files', () => {
  test('site data lives in its own keys, never in the parts documents', () => {
    assert.equal(core.siteKey('PAP', 'FSA Seal Tank A1'), 'partsite:pap:fsa-seal-tank-a1');
    assert.equal(core.receiptKey('PAP', 'r1'), 'partreceipt:pap:r1');
    assert.equal(core.receiptBlobKey('PAP', 'r1'), 'receipt:pap:r1');
    assert.ok(core.siteKey('PAP', 'X').startsWith(core.siteKeyPrefix('PAP')));
    assert.ok(!core.siteKey('PAP2', 'X').startsWith(core.siteKeyPrefix('PAP')));
  });
  test('a Bon de réception is a PDF or Excel file, not empty, at most 15 MB', () => {
    assert.equal(core.receiptFileError('BR-12.pdf', 1000), null);
    assert.equal(core.receiptFileError('BR 12.XLSX', 1000), null);
    assert.equal(core.receiptFileError('BR.xls', 1000), null);
    assert.match(core.receiptFileError('photo.jpg', 1000)!, /PDF ou Excel/);
    assert.match(core.receiptFileError('BR.pdf', 0)!, /vide/);
    assert.match(core.receiptFileError('BR.pdf', core.RECEIPT_MAX_BYTES + 1)!, /15 Mo/);
  });
});

describe('received / installed / blocked', () => {
  test('received needs a name and at least one Bon de réception; one document can cover several parts', () => {
    assert.match((core.markReceived(empty, parts, ['a'], [], 'Ali', AT) as { error: string }).error, /bon de réception/);
    assert.match((core.markReceived(empty, parts, ['a'], ['r1'], ' ', AT) as { error: string }).error, /nom/);
    assert.match((core.markReceived(empty, parts, [], ['r1'], 'Ali', AT) as { error: string }).error, /Aucune pièce/);
    assert.match((core.markReceived(empty, parts, ['zz'], ['r1'], 'Ali', AT) as { error: string }).error, /introuvable/);
    const d = ok(core.markReceived(empty, parts, ['a', 'b'], ['r1'], ' Ali ', AT));
    assert.deepEqual(d.entries.a.received, { by: 'Ali', at: AT, docs: ['r1'] });
    assert.deepEqual(d.entries.b.received, { by: 'Ali', at: AT, docs: ['r1'] });
    assert.deepEqual(empty.entries, {}); // input untouched
  });
  test('a second document is added to the same part, without duplicates', () => {
    const d1 = ok(core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', AT));
    const d2 = ok(core.markReceived(d1, parts, ['a'], ['r1', 'r2'], 'Ali', AT));
    assert.deepEqual(d2.entries.a.received!.docs, ['r1', 'r2']);
  });
  test('installed only after received; un-receiving an installed part is refused', () => {
    assert.match((core.setInstalled(empty, parts, ['a'], true, 'Ali', AT) as { error: string }).error, /pas reçue/);
    const rec = ok(core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', AT));
    const inst = ok(core.setInstalled(rec, parts, ['a'], true, 'Omar', AT));
    assert.deepEqual(inst.entries.a.installed, { by: 'Omar', at: AT });
    assert.match((core.unmarkReceived(inst, ['a']) as { error: string }).error, /posée/);
    const back = ok(core.setInstalled(inst, parts, ['a'], false, 'Omar', AT));
    assert.equal(back.entries.a.installed, undefined);
    const un = ok(core.unmarkReceived(back, ['a']));
    assert.deepEqual(un.entries, {}); // an empty entry is removed
  });
  test('blockage note: author and date kept, an empty text clears it, other fields untouched', () => {
    const rec = ok(core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', AT));
    const blocked = ok(core.setBlocked(rec, parts, 'a', '  Crane not available  ', 'Omar', AT));
    assert.deepEqual(blocked.entries.a.blocked, { text: 'Crane not available', by: 'Omar', at: AT });
    assert.ok(blocked.entries.a.received);
    assert.match((core.setBlocked(empty, parts, 'a', 'x', '', AT) as { error: string }).error, /nom/);
    const cleared = ok(core.setBlocked(blocked, parts, 'a', '   ', 'Omar', AT));
    assert.equal(cleared.entries.a.blocked, undefined);
    assert.ok(cleared.entries.a.received);
  });
  test('figures are weighted by kg; parts removed from the tank are pruned', () => {
    const rec = ok(core.markReceived(empty, parts, ['b'], ['r1'], 'Ali', AT));
    const inst = ok(core.setInstalled(rec, parts, ['b'], true, 'Ali', AT));
    const blocked = ok(core.setBlocked(inst, parts, 'a', 'wait', 'Ali', AT));
    const f = core.siteFigures(parts, blocked);
    assert.deepEqual([f.parts, f.kg, f.receivedParts, f.receivedKg, f.installedParts, f.blockedParts], [2, 400, 1, 300, 1, 1]);
    assert.equal(f.received, 0.75);
    assert.equal(f.installed, 0.75);
    assert.equal(core.siteFigures(parts, null).received, 0);
    assert.deepEqual(Object.keys(core.pruneSite(blocked, [parts[0]]).entries), ['a']);
  });
});

describe('storage', () => {
  test('an empty document when nothing was saved; changes persist; listing by project', async () => {
    const kv = store();
    assert.deepEqual((await core.loadSite(kv, 'PAP', 'T1')).doc.entries, {});
    const r = await core.updateSite(kv, 'PAP', 'T1', (d) => core.markReceived(d, parts, ['a'], ['r1'], 'Ali', AT));
    assert.ok(r.ok);
    assert.ok((await core.loadSite(kv, 'PAP', 'T1')).doc.entries.a.received);
    await core.updateSite(kv, 'SMP', 'T9', (d) => core.markReceived(d, parts, ['a'], ['r1'], 'Ali', AT));
    assert.deepEqual([...(await core.listSites(kv, 'PAP')).keys()], ['T1']);
  });
  test('a refused change saves nothing', async () => {
    const kv = store();
    const r = await core.updateSite(kv, 'PAP', 'T1', (d) => core.setInstalled(d, parts, ['a'], true, 'Ali', AT));
    assert.ok(!r.ok);
    assert.equal((await kv.getVersioned(core.siteKey('PAP', 'T1'))).value, undefined);
  });
  test('two people on site at the same time on the same tank: both changes are kept', async () => {
    const kv = store();
    await core.updateSite(kv, 'PAP', 'T1', (d) => core.markReceived(d, parts, ['a'], ['r1'], 'Ali', AT));
    let interfered = false;
    const racing: core.VersionedKv = {
      ...kv,
      saveVersioned: async (key, value, base) => {
        if (!interfered) {
          interfered = true;
          await core.updateSite(kv, 'PAP', 'T1', (d) => core.markReceived(d, parts, ['b'], ['r2'], 'Omar', AT));
        }
        return kv.saveVersioned(key, value, base);
      },
    };
    const r = await core.updateSite(racing, 'PAP', 'T1', (d) => core.setBlocked(d, parts, 'a', 'wait', 'Ali', AT));
    assert.ok(r.ok);
    const d = (await core.loadSite(kv, 'PAP', 'T1')).doc;
    assert.ok(d.entries.a.blocked && d.entries.b.received && d.entries.a.received);
  });
  test('receipt documents: saved once, listed newest first, wrong file refused', async () => {
    const kv = store();
    const rec = (id: string, at: string, name = 'BR.pdf'): core.ReceiptDoc => ({ v: 1, id, project: 'PAP', name, type: 'application/pdf', size: 10, by: 'Ali', at });
    assert.ok((await core.saveReceipt(kv, rec('r1', '2026-12-01T00:00:00Z'))).ok);
    assert.ok((await core.saveReceipt(kv, rec('r2', '2026-12-02T00:00:00Z'))).ok);
    assert.ok(!(await core.saveReceipt(kv, rec('r1', '2026-12-03T00:00:00Z'))).ok);
    assert.ok(!(await core.saveReceipt(kv, rec('r3', '2026-12-03T00:00:00Z', 'x.jpg'))).ok);
    assert.deepEqual((await core.listReceipts(kv, 'PAP')).map((d) => d.id), ['r2', 'r1']);
  });
});
