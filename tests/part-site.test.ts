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
    assert.ok((await core.saveReceipt(kv, rec('r1', '2026-12-01T00:00:00Z'))).ok);
    assert.ok((await core.saveReceipt(kv, rec('r2', '2026-12-02T00:00:00Z'))).ok);
    assert.ok(!(await core.saveReceipt(kv, rec('r1', '2026-12-03T00:00:00Z'))).ok);
    assert.ok(!(await core.saveReceipt(kv, rec('r3', '2026-12-03T00:00:00Z', 'x.jpg'))).ok);
    assert.deepEqual((await core.listReceipts(kv, 'PAP')).map((d) => d.id), ['r2', 'r1']);
  });
  test('a document needs its type: MRR, packing list or bon de réception', async () => {
    const kv = store();
    const noKind = { ...rec('r1', AT), kind: undefined } as unknown as core.ReceiptDoc;
    assert.match((await core.saveReceipt(kv, noKind) as { error: string }).error, /type du document/);
    assert.ok(!(await core.saveReceipt(kv, { ...rec('r1', AT), kind: 'invoice' as core.ReceiptKind })).ok);
    for (const k of ['mrr', 'packing', 'bon'] as const) assert.ok((await core.saveReceipt(kv, { ...rec(`k${k}`, AT), kind: k })).ok);
    assert.equal(core.kindLabel({}), 'Bon de réception', 'a document filed before the kinds existed is a bon');
  });
});

const rec = (id: string, at: string, name = 'BR.pdf', kind: core.ReceiptKind = 'bon'): core.ReceiptDoc => ({ v: 1, id, project: 'PAP', name, type: 'application/pdf', size: 10, by: 'Ali', at, kind });

describe('reception approved by a valid document', () => {
  test('a removed document cannot approve a reception', () => {
    const removed = { ...rec('r1', AT), removed: { by: 'Ali', at: AT, why: 'wrong' } };
    const r = core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', AT, [removed]);
    assert.ok(!r.ok && /retiré/.test(r.error));
    assert.ok(core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', AT, [rec('r1', AT)]).ok);
  });
});

describe('date of installation', () => {
  const installed = () => ok(core.setInstalled(ok(core.markReceived(empty, parts, ['a'], ['r1'], 'Ali', '2026-12-01T09:00:00.000Z')), parts, ['a'], true, 'Omar', '2026-12-02T09:00:00.000Z'));
  test('can be corrected, and every correction is kept (who, when, from → to)', () => {
    const d = ok(core.setInstalledAt(installed(), parts, 'a', '2026-12-01T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z'));
    assert.equal(d.entries.a.installed!.at, '2026-12-01T12:00:00.000Z');
    assert.equal(d.entries.a.installed!.by, 'Omar', 'the person who installed stays');
    assert.deepEqual(d.entries.a.installed!.changes, [{ by: 'Sara', on: '2026-12-03T08:00:00.000Z', from: '2026-12-02T09:00:00.000Z', to: '2026-12-01T12:00:00.000Z' }]);
    const again = ok(core.setInstalledAt(d, parts, 'a', '2026-12-02T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z'));
    assert.equal(again.entries.a.installed!.changes!.length, 2);
  });
  test('refused: future date, before the reception, not installed, no name', () => {
    const d = installed();
    const err = (r: core.SiteResult) => (r.ok ? '' : r.error);
    assert.match(err(core.setInstalledAt(d, parts, 'a', '2026-12-09T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z')), /futur/);
    assert.match(err(core.setInstalledAt(d, parts, 'a', '2026-11-30T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z')), /précéder la réception/);
    assert.match(err(core.setInstalledAt(d, parts, 'b', '2026-12-02T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z')), /pas posée/);
    assert.match(err(core.setInstalledAt(d, parts, 'a', '2026-12-02T12:00:00.000Z', ' ', '2026-12-03T08:00:00.000Z')), /nom/);
    assert.match(err(core.setInstalledAt(d, parts, 'a', 'garbage', 'Sara', '2026-12-03T08:00:00.000Z')), /invalide/);
  });
  test('the same day changes nothing (no empty correction in the history)', () => {
    const d = installed();
    assert.equal(ok(core.setInstalledAt(d, parts, 'a', d.entries.a.installed!.at, 'Sara', '2026-12-03T08:00:00.000Z')), d);
    assert.equal(ok(core.setInstalledAt(d, parts, 'a', '2026-12-02T12:00:00.000Z', 'Sara', '2026-12-03T08:00:00.000Z')), d);
  });
});

describe('removing or replacing a document (kept in the history)', () => {
  /** two parts in tank T1: a received on r1 (+ r2), b received on r1 only and installed */
  async function setup() {
    const kv = store();
    for (const r of [rec('r1', AT, 'MRR-1.pdf', 'mrr'), rec('r2', AT, 'PL-1.pdf', 'packing')]) assert.ok((await core.saveReceipt(kv, r)).ok);
    let d = ok(core.markReceived(empty, parts, ['a'], ['r1', 'r2'], 'Ali', '2026-12-01T09:00:00.000Z'));
    d = ok(core.markReceived(d, parts, ['b'], ['r1'], 'Ali', '2026-12-01T09:00:00.000Z'));
    assert.ok((await core.updateSite(kv, 'PAP', 'T1', () => ({ ok: true, doc: d }))).ok);
    return kv;
  }
  const why = 'wrong file';
  test('a reason and a name are required', async () => {
    const kv = await setup();
    assert.match(((await core.retireReceipt(kv, 'PAP', 'r2', ' ', 'Sara', AT, null)) as { error: string }).error, /raison/);
    assert.match(((await core.retireReceipt(kv, 'PAP', 'r2', why, '', AT, null)) as { error: string }).error, /nom/);
    assert.match(((await core.retireReceipt(kv, 'PAP', 'zz', why, 'Sara', AT, null)) as { error: string }).error, /introuvable/);
  });
  test('removing one of several documents keeps the part received; the document stays in the history', async () => {
    const kv = await setup();
    const r = await core.retireReceipt(kv, 'PAP', 'r2', why, 'Sara', AT, null);
    assert.deepEqual(r, { ok: true, withdrawn: 0 });
    const site = (await core.loadSite(kv, 'PAP', 'T1')).doc;
    assert.deepEqual(site.entries.a.received!.docs, ['r1']);
    const old = (await core.listReceipts(kv, 'PAP')).find((x) => x.id === 'r2')!;
    assert.deepEqual(old.removed, { by: 'Sara', at: AT, why });
    assert.equal(old.name, 'PL-1.pdf', 'the record is kept, not deleted');
    assert.ok(!(await core.retireReceipt(kv, 'PAP', 'r2', why, 'Sara', AT, null)).ok, 'cannot be removed twice');
  });
  test('removing the last valid document withdraws the reception, unless the part is installed', async () => {
    const kv = await setup();
    // b is installed and r1 is its only document: refused, nothing changes anywhere
    const inst = await core.updateSite(kv, 'PAP', 'T1', (d) => core.setInstalled(d, parts, ['b'], true, 'Omar', '2026-12-02T09:00:00.000Z'));
    assert.ok(inst.ok);
    const refused = await core.retireReceipt(kv, 'PAP', 'r1', why, 'Sara', AT, null, (_c, id) => id.toUpperCase());
    assert.ok(!refused.ok && /« B » est posée/.test(refused.error));
    assert.deepEqual((await core.loadSite(kv, 'PAP', 'T1')).doc.entries.a.received!.docs, ['r1', 'r2']);
    assert.ok(!(await core.listReceipts(kv, 'PAP')).find((x) => x.id === 'r1')!.removed);
    // undo the installation: now removing r1 is allowed; a keeps r2, b loses its reception
    await core.updateSite(kv, 'PAP', 'T1', (d) => core.setInstalled(d, parts, ['b'], false, 'Omar', AT));
    const r = await core.retireReceipt(kv, 'PAP', 'r1', why, 'Sara', AT, null);
    assert.deepEqual(r, { ok: true, withdrawn: 1 });
    const site = (await core.loadSite(kv, 'PAP', 'T1')).doc;
    assert.deepEqual([site.entries.a.received!.docs, site.entries.b], [['r2'], undefined]);
  });
  test('replacing swaps the document on every part, keeps the reception and the installation, and chains the history', async () => {
    const kv = await setup();
    await core.updateSite(kv, 'PAP', 'T1', (d) => core.setInstalled(d, parts, ['b'], true, 'Omar', '2026-12-02T09:00:00.000Z'));
    assert.ok((await core.saveReceipt(kv, { ...rec('r9', AT, 'MRR-1-signed.pdf', 'mrr'), replaces: 'r1' })).ok);
    const r = await core.retireReceipt(kv, 'PAP', 'r1', 'signed version', 'Sara', AT, 'r9');
    assert.deepEqual(r, { ok: true, withdrawn: 0 });
    const site = (await core.loadSite(kv, 'PAP', 'T1')).doc;
    assert.deepEqual(site.entries.a.received!.docs, ['r9', 'r2']);
    assert.deepEqual(site.entries.b.received!.docs, ['r9']);
    assert.ok(site.entries.b.installed, 'still installed');
    assert.equal(core.siteFigures(parts, site).receivedParts, 2);
    const list = await core.listReceipts(kv, 'PAP');
    assert.equal(list.find((x) => x.id === 'r1')!.removed!.replacedBy, 'r9');
    assert.equal(list.find((x) => x.id === 'r9')!.replaces, 'r1');
  });
  test('a document used in several tanks is taken out of all of them, or of none', async () => {
    const kv = await setup();
    const parts2 = [part('c', 50)];
    const d2 = ok(core.markReceived(core.emptySite('PAP', 'T2'), parts2, ['c'], ['r1'], 'Ali', '2026-12-01T09:00:00.000Z'));
    await core.updateSite(kv, 'PAP', 'T2', () => ({ ok: true, doc: d2 }));
    await core.updateSite(kv, 'PAP', 'T2', (d) => core.setInstalled(d, parts2, ['c'], true, 'Omar', '2026-12-02T09:00:00.000Z'));
    // c (tank T2) is installed on r1 only: the removal is refused and tank T1 is left untouched too
    const refused = await core.retireReceipt(kv, 'PAP', 'r1', why, 'Sara', AT, null);
    assert.ok(!refused.ok);
    assert.deepEqual((await core.loadSite(kv, 'PAP', 'T1')).doc.entries.b.received!.docs, ['r1']);
  });
});
