/**
 * Tests for recordCacheSync — pure helpers that patch record/visit/payment
 * caches consistently across canonical + list keys.
 *
 * Uses a real QueryClient (no mocks) to verify the actual cache-key topology:
 *   - ['record', id]               — canonical
 *   - ['records', ...params]        — main list (envelope {items,total,page,per_page})
 *   - ['records', 'client', id]     — per-client list (plain array)
 *   - ['payments', recordId]        — per-record payments
 *   - ['payments']                  — global payments list
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type {
  PaginatedResponse,
  RecordResponse,
  VisitResponse,
  PaymentResponse,
} from '@memo/api-client';

import {
  patchRecordEverywhere,
  projectVisitPatch,
  upsertVisit,
  removeVisit,
  upsertPayment,
  removePayment,
  seedRecordFromList,
  captureRecordSnapshots,
  restoreRecordSnapshots,
  removeRecordRow,
} from '../lib/cache/recordCacheSync';
import type { RecordSnapshot } from '../lib/cache/recordCacheSync';

const recordId = 'r1';
const otherRecordId = 'r2';
const visitId = 'v1';
const otherVisitId = 'v2';
const paymentId = 'p1';
const otherPaymentId = 'p2';

function makeVisit(id: string, overrides: Partial<VisitResponse> = {}): VisitResponse {
  return {
    id,
    record_id: recordId,
    visitor_id: null,
    tariff_id: 't1',
    price: 3500,
    custom_price: null,
    status: 'waiting',
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

function makePayment(
  id: string,
  overrides: Partial<PaymentResponse> = {},
): PaymentResponse {
  return {
    id,
    record_id: recordId,
    amount: 3500,
    method: 'card',
    created_at: '',
    updated_at: '', cashbox_id: null, cashbox_name: null,
    ...overrides,
  };
}

function makeRecord(
  id: string,
  overrides: Partial<RecordResponse> = {},
): RecordResponse {
  return {
    id,
    activity_id: 'ev_1',
    client_id: 'c1',
    status: 'waiting',
    seats: 1,
    comment: null,
    custom_price: null,
    source: 'staff',
    created_at: '2026-05-10T10:00:00',
    updated_at: '2026-05-10T10:00:00',
    visits: [makeVisit(visitId)],
    ...overrides,
  };
}

let qc: QueryClient;

beforeEach(() => {
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

describe('patchRecordEverywhere', () => {
  it('patches canonical key AND every list key containing this record', () => {
    // Seed: canonical + envelope main list + per-client list (plain array)
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId), makeRecord(otherRecordId)],
      total: 2,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(
      ['records', 'client', 'c1'],
      [makeRecord(recordId)],
    );

    patchRecordEverywhere(qc, recordId, (r) => ({
      ...r,
      status: 'cancelled',
    }));

    // Canonical
    expect(qc.getQueryData<RecordResponse>(['record', recordId])?.status).toBe(
      'cancelled',
    );
    // Main list (envelope) — the matching record is patched, other stays
    const dateList = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(dateList?.items.find((r) => r.id === recordId)?.status).toBe(
      'cancelled',
    );
    expect(dateList?.items.find((r) => r.id === otherRecordId)?.status).toBe(
      'waiting',
    );
    // Per-client list
    expect(
      qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])?.[0]?.status,
    ).toBe('cancelled');
  });

  it('patches envelope caches, preserving page metadata', () => {
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', 1, 10], {
      items: [makeRecord(recordId), makeRecord(otherRecordId)],
      total: 2,
      page: 1,
      per_page: 10,
    });

    patchRecordEverywhere(qc, recordId, (r) => ({ ...r, comment: 'patched' }));

    const after = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      1,
      10,
    ]);
    expect(after?.items.find((r) => r.id === recordId)?.comment).toBe(
      'patched',
    );
    expect(after?.total).toBe(2);
    expect(after?.page).toBe(1);
  });

  it('is a no-op when canonical cache is missing (null guard)', () => {
    // No canonical entry seeded; lists seeded only
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });

    let calledWith = 0;
    patchRecordEverywhere(qc, recordId, (r) => {
      calledWith += 1;
      return { ...r, status: 'cancelled' };
    });

    // Updater must not be invoked for missing canonical
    expect(calledWith).toBe(0);
    // List cache must remain untouched
    expect(
      qc.getQueryData<PaginatedResponse<RecordResponse>>([
        'records',
        '2026-01-01',
        '2026-01-31',
      ])?.items[0]?.status,
    ).toBe('waiting');
  });
});

describe('upsertVisit', () => {
  it('adds a new visit to canonical AND every list cache', () => {
    const listRecord = makeRecord(recordId, { visits: [] });
    qc.setQueryData(['record', recordId], listRecord);
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [listRecord],
      total: 1,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [listRecord]);

    const newVisit = makeVisit('v-new');
    upsertVisit(qc, recordId, newVisit);

    // Canonical
    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits).toHaveLength(1);
    expect(canonical?.visits[0].id).toBe('v-new');

    // Main list (envelope)
    const dateList = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(dateList?.items[0].visits[0].id).toBe('v-new');

    // Per-client list
    const clientList = qc.getQueryData<RecordResponse[]>([
      'records',
      'client',
      'c1',
    ]);
    expect(clientList?.[0].visits[0].id).toBe('v-new');
  });

  it('replaces an existing visit by id (no duplicate)', () => {
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });

    const updated = makeVisit(visitId, { status: 'visited', price: 9999 });
    upsertVisit(qc, recordId, updated);

    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits).toHaveLength(1);
    expect(canonical?.visits[0].status).toBe('visited');
    expect(canonical?.visits[0].price).toBe(9999);

    const dateList = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(dateList?.items[0].visits).toHaveLength(1);
    expect(dateList?.items[0].visits[0].status).toBe('visited');
  });

  // #243 S5: undo must return the row to its ORIGINAL position, not the end.
  it('restore: inserts the visit back at its ORIGINAL index (S5), not at the end', () => {
    const visitA = makeVisit('v-a');
    const removed = makeVisit(visitId); // middle row — original index 1
    const visitC = makeVisit('v-c');
    const seeded = makeRecord(recordId, { visits: [visitA, removed, visitC] });
    qc.setQueryData(['record', recordId], seeded);
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [seeded],
      total: 1,
      page: 1,
      per_page: 10,
    });

    removeVisit(qc, recordId, visitId);
    // Undo: same row object, original index captured at defer time.
    upsertVisit(qc, recordId, removed, { atIndex: 1 });

    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits.map((v) => v.id)).toEqual(['v-a', visitId, 'v-c']);
    const dateList = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(dateList?.items[0].visits.map((v) => v.id)).toEqual([
      'v-a',
      visitId,
      'v-c',
    ]);
  });

  // Guard: a negative/omitted index (row wasn't in cache at defer time) keeps
  // the add-path append semantics.
  it('restore: clamps atIndex beyond list length to the end (no sparse arrays)', () => {
    const only = makeVisit('v-only');
    qc.setQueryData(['record', recordId], makeRecord(recordId, { visits: [only] }));

    upsertVisit(qc, recordId, makeVisit(visitId), { atIndex: 99 });

    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits.map((v) => v.id)).toEqual(['v-only', visitId]);
  });

  it('restore: negative atIndex falls back to append (add-path semantics)', () => {
    const only = makeVisit('v-only');
    qc.setQueryData(['record', recordId], makeRecord(recordId, { visits: [only] }));

    upsertVisit(qc, recordId, makeVisit(visitId), { atIndex: -1 });

    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits.map((v) => v.id)).toEqual(['v-only', visitId]);
  });
});

describe('removeVisit', () => {
  it('removes the visit from canonical AND list caches', () => {
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [makeRecord(recordId)]);

    removeVisit(qc, recordId, visitId);

    expect(qc.getQueryData<RecordResponse>(['record', recordId])?.visits).toEqual(
      [],
    );
    expect(
      qc.getQueryData<PaginatedResponse<RecordResponse>>([
        'records',
        '2026-01-01',
        '2026-01-31',
      ])?.items[0].visits,
    ).toEqual([]);
    expect(
      qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])?.[0].visits,
    ).toEqual([]);
  });

  it('is a no-op when canonical is missing (null guard)', () => {
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });

    removeVisit(qc, recordId, visitId);

    // List is untouched because canonical was absent
    expect(
      qc.getQueryData<PaginatedResponse<RecordResponse>>([
        'records',
        '2026-01-01',
        '2026-01-31',
      ])?.items[0].visits,
    ).toHaveLength(1);
  });
});

// ── #359 visit PATCH projection: partial field-level cache write ─────────────
// Spec §Технические изменения п.1: the field LIST comes from the keys of the
// SERIALIZED request body (undefined-valued keys are not JSON fields), the
// VALUES (incl. the implicit always-applied updated_at) come from the flat
// PATCH response. A visit missing from the cache must NOT be inserted.

describe('projectVisitPatch', () => {
  it('projects ONLY the body-listed fields (values from the response) + implicit updated_at, in canonical AND list mirrors', () => {
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId), makeRecord(otherRecordId)],
      total: 2,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [makeRecord(recordId)]);

    const response = makeVisit(visitId, {
      price: 4200, // server-normalized value differs from the request's
      status: 'visited', // NOT in the body → must NOT be projected
      custom_price: 500, // NOT in the body → must NOT be projected
      updated_at: '2026-05-10T12:00:00',
    });
    projectVisitPatch(qc, recordId, visitId, { price: 4000 }, response);

    // Canonical: only the listed field + updated_at are written
    const visit = qc.getQueryData<RecordResponse>(['record', recordId])?.visits[0];
    expect(visit?.price).toBe(4200); // response value wins over the request's
    expect(visit?.status).toBe('waiting');
    expect(visit?.custom_price).toBeNull();
    expect(visit?.updated_at).toBe('2026-05-10T12:00:00');

    // Main list (envelope) — same projection, other record untouched
    const dateList = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(dateList?.items.find((r) => r.id === recordId)?.visits[0].price).toBe(
      4200,
    );
    expect(dateList?.items.find((r) => r.id === recordId)?.visits[0].status).toBe(
      'waiting',
    );
    expect(
      dateList?.items.find((r) => r.id === otherRecordId)?.visits[0].status,
    ).toBe('waiting');

    // Per-client list
    expect(
      qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])?.[0]
        ?.visits[0].price,
    ).toBe(4200);
  });

  it('clears the cached field when the request value is null (null IS a serialized field)', () => {
    qc.setQueryData(
      ['record', recordId],
      makeRecord(recordId, {
        visits: [makeVisit(visitId, { custom_price: 500 })],
      }),
    );

    projectVisitPatch(
      qc,
      recordId,
      visitId,
      { custom_price: null },
      makeVisit(visitId, { custom_price: null }),
    );

    expect(
      qc.getQueryData<RecordResponse>(['record', recordId])?.visits[0]
        ?.custom_price,
    ).toBeNull();
  });

  it('ignores a body key whose value is undefined (not serialized → not a field)', () => {
    qc.setQueryData(
      ['record', recordId],
      makeRecord(recordId, {
        visits: [makeVisit(visitId, { visitor_id: 'vis-9', price: 3500 })],
      }),
    );

    projectVisitPatch(
      qc,
      recordId,
      visitId,
      { visitor_id: undefined, price: 4500 },
      makeVisit(visitId, { visitor_id: 'vis-other', price: 4500 }),
    );

    const visit = qc.getQueryData<RecordResponse>(['record', recordId])?.visits[0];
    expect(visit?.visitor_id).toBe('vis-9'); // kept — undefined key is no field
    expect(visit?.price).toBe(4500);
  });

  it('is a no-op without zombie insert when the visit is missing from the cached record', () => {
    const seeded = makeRecord(recordId, { visits: [makeVisit(otherVisitId)] });
    qc.setQueryData(['record', recordId], seeded);
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [seeded],
      total: 1,
      page: 1,
      per_page: 10,
    });

    projectVisitPatch(
      qc,
      recordId,
      visitId,
      { price: 1 },
      makeVisit(visitId, { price: 1 }),
    );

    // The deleted row is NOT resurrected anywhere
    const canonical = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(canonical?.visits.map((v) => v.id)).toEqual([otherVisitId]);
    expect(canonical?.visits).toBe(seeded.visits); // untouched — same reference
    expect(
      qc.getQueryData<PaginatedResponse<RecordResponse>>([
        'records',
        '2026-01-01',
        '2026-01-31',
      ])?.items[0].visits.map((v) => v.id),
    ).toEqual([otherVisitId]);
  });

  it('is a no-op when the canonical record cache is missing (cache reset)', () => {
    // Lists seeded only — no canonical key
    qc.setQueryData(['records', '2026-01-01', '2026-01-31'], {
      items: [makeRecord(recordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });

    projectVisitPatch(
      qc,
      recordId,
      visitId,
      { price: 9999 },
      makeVisit(visitId, { price: 9999 }),
    );

    expect(
      qc.getQueryData<PaginatedResponse<RecordResponse>>([
        'records',
        '2026-01-01',
        '2026-01-31',
      ])?.items[0].visits[0].price,
    ).toBe(3500);
  });

  it('builds NEW object references while untouched siblings keep theirs', () => {
    const sibling = makeVisit(otherVisitId);
    const target = makeVisit(visitId);
    const seeded = makeRecord(recordId, { visits: [sibling, target] });
    qc.setQueryData(['record', recordId], seeded);

    projectVisitPatch(
      qc,
      recordId,
      visitId,
      { status: 'visited' },
      makeVisit(visitId, { status: 'visited', updated_at: '2026-05-11T09:00:00' }),
    );

    const after = qc.getQueryData<RecordResponse>(['record', recordId]);
    expect(after).not.toBe(seeded); // new record object
    expect(after?.visits).not.toBe(seeded.visits); // new visits array
    expect(after?.visits.find((v) => v.id === visitId)).not.toBe(target); // new visit
    expect(after?.visits.find((v) => v.id === otherVisitId)).toBe(sibling); // kept
  });
});

describe('upsertPayment', () => {
  it('writes BOTH per-record key AND global payments list', () => {
    const perRecordList = [makePayment(otherPaymentId, { id: 'px' })] as Array<
      PaymentResponse & { id: string }
    >;
    // seed per-record key with one unrelated payment
    qc.setQueryData(['payments', recordId], [
      makePayment(otherPaymentId, { id: 'px' }),
    ]);
    // seed global list with one unrelated payment
    qc.setQueryData<PaymentResponse[]>(['payments'], [
      makePayment(otherPaymentId, { id: 'px', record_id: otherRecordId }),
    ]);

    const newPay = makePayment(paymentId);
    upsertPayment(qc, recordId, newPay);

    // Per-record key — new payment added
    const perRecord = qc.getQueryData<PaymentResponse[]>(['payments', recordId]);
    expect(perRecord).toHaveLength(2);
    expect(perRecord?.find((p) => p.id === paymentId)).toEqual(newPay);

    // Global list — new payment added (other preserved)
    const global = qc.getQueryData<PaymentResponse[]>(['payments']);
    expect(global?.find((p) => p.id === paymentId)).toEqual(newPay);
  });

  it('replaces an existing payment by id', () => {
    const existing = makePayment(paymentId, { amount: 100 });
    qc.setQueryData(['payments', recordId], [existing]);
    qc.setQueryData<PaymentResponse[]>(['payments'], [
      { ...existing, record_id: otherRecordId },
    ]);

    const updated = makePayment(paymentId, { amount: 5000 });
    upsertPayment(qc, recordId, updated);

    const perRecord = qc.getQueryData<PaymentResponse[]>(['payments', recordId]);
    expect(perRecord).toHaveLength(1);
    expect(perRecord?.[0].amount).toBe(5000);

    const global = qc.getQueryData<PaymentResponse[]>(['payments']);
    expect(global?.[0].amount).toBe(5000);
  });

  // #243 S5: per-record and global lists have INDEPENDENT orderings, so the
  // restore takes a separate index for each key.
  it('restore: inserts back at ORIGINAL indexes in BOTH keys (S5)', () => {
    // Per-record: removed row sat at index 1 ('p-a' before it).
    qc.setQueryData(['payments', recordId], [
      makePayment('p-a'),
      makePayment(paymentId),
      makePayment('p-b'),
    ]);
    // Global: same payment row sat at index 0, before rows of other records.
    qc.setQueryData<PaymentResponse[]>(['payments'], [
      makePayment(paymentId, { record_id: recordId }),
      makePayment('p-x', { record_id: otherRecordId }),
      makePayment('p-y', { record_id: otherRecordId }),
    ]);

    const removed = makePayment(paymentId);
    removePayment(qc, recordId, paymentId);
    upsertPayment(qc, recordId, removed, {
      atIndex: 1,
      globalAtIndex: 0,
    });

    const perRecord = qc.getQueryData<PaymentResponse[]>(['payments', recordId]);
    expect(perRecord?.map((p) => p.id)).toEqual(['p-a', paymentId, 'p-b']);
    const global = qc.getQueryData<PaymentResponse[]>(['payments']);
    expect(global?.map((p) => p.id)).toEqual([paymentId, 'p-x', 'p-y']);
  });

  it('restore: global list without globalAtIndex falls back to append', () => {
    qc.setQueryData(['payments', recordId], [makePayment('p-a')]);
    qc.setQueryData<PaymentResponse[]>(['payments'], [
      makePayment('p-x', { record_id: otherRecordId }),
    ]);

    upsertPayment(qc, recordId, makePayment(paymentId), { atIndex: 0 });

    const perRecord = qc.getQueryData<PaymentResponse[]>(['payments', recordId]);
    expect(perRecord?.map((p) => p.id)).toEqual([paymentId, 'p-a']);
    const global = qc.getQueryData<PaymentResponse[]>(['payments']);
    expect(global?.map((p) => p.id)).toEqual(['p-x', paymentId]);
  });
});

describe('removePayment', () => {
  it('removes the payment from per-record key AND global list', () => {
    const pay = makePayment(paymentId);
    qc.setQueryData(['payments', recordId], [pay, makePayment('p-keep')]);
    qc.setQueryData<PaymentResponse[]>(['payments'], [
      { ...pay, record_id: recordId },
      makePayment('p-keep', { record_id: otherRecordId }),
    ]);

    removePayment(qc, recordId, paymentId);

    const perRecord = qc.getQueryData<PaymentResponse[]>(['payments', recordId]);
    expect(perRecord?.map((p) => p.id)).toEqual(['p-keep']);

    const global = qc.getQueryData<PaymentResponse[]>(['payments']);
    expect(global?.map((p) => p.id)).toEqual(['p-keep']);
  });
});

describe('seedRecordFromList', () => {
  it('seeds canonical key when absent', () => {
    const rec = makeRecord(recordId);
    expect(qc.getQueryData(['record', recordId])).toBeUndefined();

    seedRecordFromList(qc, rec);

    expect(qc.getQueryData<RecordResponse>(['record', recordId])).toEqual(rec);
  });

  it('is a no-op when canonical key already has data (fresher data wins)', () => {
    const existing = makeRecord(recordId, { status: 'visited' });
    qc.setQueryData(['record', recordId], existing);

    const fromList = makeRecord(recordId, { status: 'cancelled' });
    seedRecordFromList(qc, fromList);

    // Existing canonical is preserved
    expect(qc.getQueryData<RecordResponse>(['record', recordId])?.status).toBe(
      'visited',
    );
  });
});

// ── #285 deferred delete: item-level snapshots per cache key ────────────────
// Spec §3 D5: capture the ROW OBJECT itself from every ['records', ...] cache
// where it lives (envelope PaginatedResponse for the main list, plain arrays
// for per-client/per-activity lists); the canonical ['record', id] key is NOT
// touched (different prefix — removeRecordFromCaches never reaches it).

describe('captureRecordSnapshots', () => {
  it('captures the row object from every records cache containing it', () => {
    const envelopeRow = makeRecord(recordId, { status: 'cancelled' }); // distinct ref
    const flatRow = makeRecord(recordId, { comment: 'flat' }); // distinct ref
    const other = makeRecord(otherRecordId);
    qc.setQueryData(['records', 'df', 'dt'], {
      items: [envelopeRow, other],
      total: 2,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [flatRow, other]);

    const snapshots = captureRecordSnapshots(qc, recordId);

    // One snapshot per cache where the row lives, keyed by the ORIGINAL key
    expect(snapshots).toHaveLength(2);
    expect(snapshots.map((s) => s.queryKey)).toContainEqual(['records', 'df', 'dt']);
    expect(snapshots.map((s) => s.queryKey)).toContainEqual(['records', 'client', 'c1']);
    // The captured row is the SAME OBJECT (original form, not a clone)
    const bySegment = (segment: unknown) =>
      snapshots.find((s) => s.queryKey[1] === segment)?.row;
    expect(bySegment('df')).toBe(envelopeRow);
    expect(bySegment('client')).toBe(flatRow);
  });

  it('returns [] when no records cache holds the row (and does not touch canonical)', () => {
    qc.setQueryData(['record', recordId], makeRecord(recordId));
    qc.setQueryData(['records', 'df', 'dt'], {
      items: [makeRecord(otherRecordId)],
      total: 1,
      page: 1,
      per_page: 10,
    });

    const snapshots = captureRecordSnapshots(qc, recordId);

    expect(snapshots).toEqual([]);
    // Canonical is deliberately not snapshotted (spec §3 D5)
    expect(qc.getQueryData<RecordResponse>(['record', recordId])).toBeDefined();
  });
});

describe('removeRecordRow', () => {
  it('removes the row from ONLY the captured keys, preserving cache shapes', () => {
    const row = makeRecord(recordId);
    const other = makeRecord(otherRecordId);
    qc.setQueryData(['records', 'df', 'dt'], {
      items: [row, other],
      total: 2,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [row, other]);
    // A cache WITHOUT the row (another client's list) — must never be
    // broadcast-touched by removal/restore scoped to the captured pairs.
    const foreignCache = ['records', 'client', 'c2'] as const;
    qc.setQueryData([...foreignCache], [other]);
    const snapshots = captureRecordSnapshots(qc, recordId);

    removeRecordRow(qc, snapshots);

    const envelope = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      'df',
      'dt',
    ]);
    expect(envelope?.items.map((r) => r.id)).toEqual([otherRecordId]);
    // total invariant of mapRecordsListCache: NOT adjusted
    expect(envelope?.total).toBe(2);
    expect(qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])).toEqual([
      other,
    ]);
    // Foreign cache stays untouched (no broadcast removal)
    expect(qc.getQueryData<RecordResponse[]>([...foreignCache])).toEqual([other]);
  });
});

describe('restoreRecordSnapshots', () => {
  it('restores the captured rows by key, preserving both cache shapes', () => {
    const envelopeRow = makeRecord(recordId);
    const flatRow = makeRecord(recordId, { comment: 'flat' });
    const other = makeRecord(otherRecordId);
    qc.setQueryData(['records', 'df', 'dt'], {
      items: [envelopeRow, other],
      total: 2,
      page: 1,
      per_page: 10,
    });
    qc.setQueryData(['records', 'client', 'c1'], [flatRow, other]);
    const snapshots = captureRecordSnapshots(qc, recordId);
    removeRecordRow(qc, snapshots);

    restoreRecordSnapshots(qc, snapshots);

    const envelope = qc.getQueryData<PaginatedResponse<RecordResponse>>([
      'records',
      'df',
      'dt',
    ]);
    expect(envelope?.items.find((r) => r.id === recordId)).toBe(envelopeRow);
    expect(envelope?.total).toBe(2); // shape preserved: still an envelope
    expect(envelope?.page).toBe(1);
    // Row was removed before undo → absent → appended back (D5: replace-by-id
    // when present, append when absent — original index is not preserved)
    expect(qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])).toEqual([
      other,
      flatRow,
    ]); // shape preserved: still a flat array
  });

  it('replaces a refetched row by id instead of duplicating it', () => {
    const row = makeRecord(recordId, { comment: 'snapshot' });
    qc.setQueryData(['records', 'client', 'c1'], [row]);
    const snapshots = captureRecordSnapshots(qc, recordId);
    removeRecordRow(qc, snapshots);
    // Refetch during the undo window brought a FRESH row object with the same id
    const refetched = makeRecord(recordId, { comment: 'refetched' });
    qc.setQueryData(['records', 'client', 'c1'], [refetched, makeRecord(otherRecordId)]);

    restoreRecordSnapshots(qc, snapshots);

    const after = qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1']);
    expect(after).toHaveLength(2);
    expect(after?.find((r) => r.id === recordId)?.comment).toBe('snapshot');
  });

  it('appends the row when the cache no longer holds it and other rows shifted', () => {
    const row = makeRecord(recordId);
    qc.setQueryData(['records', 'client', 'c1'], [row, makeRecord(otherRecordId)]);
    const snapshots = captureRecordSnapshots(qc, recordId);
    removeRecordRow(qc, snapshots);
    // A new unrelated row arrived during the window (another client's record)
    const fresh = makeRecord('r3');
    qc.setQueryData(['records', 'client', 'c1'], [makeRecord(otherRecordId), fresh]);

    restoreRecordSnapshots(qc, snapshots);

    expect(qc.getQueryData<RecordResponse[]>(['records', 'client', 'c1'])?.map((r) => r.id)).toEqual([
      otherRecordId,
      'r3',
      recordId,
    ]);
  });

  it('is a no-op when the cache was evicted during the window (no write, no throw)', () => {
    const row = makeRecord(recordId);
    qc.setQueryData(['records', 'client', 'c1'], [row]);
    const snapshots: RecordSnapshot[] = captureRecordSnapshots(qc, recordId);
    qc.removeQueries({ queryKey: ['records', 'client', 'c1'] });

    expect(() => restoreRecordSnapshots(qc, snapshots)).not.toThrow();
    expect(qc.getQueryData(['records', 'client', 'c1'])).toBeUndefined();
  });
});
