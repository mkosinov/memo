import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CASHBOX_MAX_BASIS_POINTS,
  CashboxActiveItemSchema,
  CashboxActiveListResponseSchema,
  CashboxAdjustmentCreateSchema,
  CashboxCommissionKindSchema,
  CashboxCreateSchema,
  CashboxListParamsSchema,
  CashboxListResponseSchema,
  CashboxOperationCreateSchema,
  CashboxOperationListResponseSchema,
  CashboxOperationSchema,
  CashboxOperationTypeSchema,
  CashboxPatchSchema,
  CashboxSchema,
  CashboxWithdrawalCreateSchema,
  type Cashbox,
  type CashboxOperationCreate,
} from './schemas';

// Hand-built mirrors of the backend Pydantic wire shapes (GH #850 — the
// fixtures JSON does not carry cashbox entities yet; regenerating it is a
// separate dispatch). UUID literals follow the notification test idiom.

const cashboxId = '5f8a1c2d-0000-4000-8000-0000000000c1';
const cashboxId2 = '5f8a1c2d-0000-4000-8000-0000000000c2';
const serviceId = '22222222-2222-4222-8222-222222222222';
const actorId = '33333333-3333-4333-8333-333333333333';
const operationId = '44444444-4444-4444-8444-444444444444';
const paymentId = '55555555-5555-4555-8555-555555555555';
const recordId = '66666666-6666-4666-8666-666666666666';

const percentRow = {
  id: cashboxId,
  name: 'Основная касса',
  commission_kind: 'percent',
  commission_basis_points: 250, // 2.50%
  commission_fixed_kopecks: null,
  is_active: true,
  balance_kopecks: 1234500,
  operations_count: 7,
  created_at: '2026-12-19T10:00:00Z',
  updated_at: '2026-12-19T10:00:00Z',
};

const fixedRow = {
  ...percentRow,
  id: cashboxId2,
  name: 'Инкассаторская',
  commission_kind: 'fixed',
  // A fixed cashbox is created WITHOUT basis points → the column default 0.
  commission_basis_points: 0,
  commission_fixed_kopecks: 15000,
  is_active: false,
  balance_kopecks: 0,
  operations_count: 0,
};

const envelope = { total: 1, page: 1, per_page: 20 };

// A ledger row of a payment posting: the receipt amount is POSITIVE, the
// service fields are the posting-time snapshots, the payment link rides
// while the payment exists.
const paymentOperationRow = {
  id: operationId,
  posted_at: '2026-12-19T10:05:00Z',
  operation_type: 'payment',
  amount_kopecks: 4875000,
  balance_after_kopecks: 4875000,
  service_id: serviceId,
  service_name: 'Мастер-класс по гончарному делу',
  cashbox_name: 'Основная касса',
  reason: null,
  actor_id: null,
  payment: { id: paymentId, record_id: recordId },
};

// A manual withdrawal row: negative amount, no service context, the reason
// is mandatory, the payment link is null (hard-deleted payment parity).
const withdrawalOperationRow = {
  id: '77777777-7777-4777-8777-777777777777',
  posted_at: '2026-12-19T12:00:00Z',
  operation_type: 'withdrawal',
  amount_kopecks: -500000,
  balance_after_kopecks: 4375000,
  service_id: null,
  service_name: null,
  cashbox_name: 'Основная касса',
  reason: 'Инкассация',
  actor_id: actorId,
  payment: null,
};

describe('Cashbox contract enums (#850)', () => {
  it('CashboxCommissionKindSchema.options — composition and declaration order', () => {
    expect(CashboxCommissionKindSchema.options).toEqual(['percent', 'fixed']);
  });

  it('CashboxOperationTypeSchema.options — composition and declaration order', () => {
    expect(CashboxOperationTypeSchema.options).toEqual([
      'payment',
      'commission',
      'reversal',
      'withdrawal',
      'adjustment',
    ]);
  });

  it('rejects values outside the dictionaries', () => {
    expect(() => CashboxCommissionKindSchema.parse('mixed')).toThrow();
    expect(() => CashboxOperationTypeSchema.parse('transfer')).toThrow();
  });

  it('exports the commission ceiling as one shared number (backend MAX_BASIS_POINTS parity)', () => {
    expect(CASHBOX_MAX_BASIS_POINTS).toBe(10000);
  });
});

describe('CashboxSchema (directory row)', () => {
  it('parses a percent row (commission_fixed_kopecks null)', () => {
    const parsed: Cashbox = CashboxSchema.parse(percentRow);
    expect(parsed.commission_kind).toBe('percent');
    expect(parsed.commission_basis_points).toBe(250);
    expect(parsed.commission_fixed_kopecks).toBeNull();
    expect(parsed.balance_kopecks).toBe(1234500);
    expect(parsed.operations_count).toBe(7);
  });

  it('parses a fixed row (non-negative kopeck amount, archived flag)', () => {
    const parsed = CashboxSchema.parse(fixedRow);
    expect(parsed.commission_kind).toBe('fixed');
    expect(parsed.commission_fixed_kopecks).toBe(15000);
    expect(parsed.is_active).toBe(false);
    expect(parsed.balance_kopecks).toBe(0); // ledger SUM — computed, defaults 0
  });

  it('rejects malformed aggregates and stray keys (strict contract pin)', () => {
    expect(() => CashboxSchema.parse({ ...percentRow, balance_kopecks: 1.5 })).toThrow();
    expect(() => CashboxSchema.parse({ ...percentRow, operations_count: 1.5 })).toThrow();
    expect(() => CashboxSchema.parse({ ...percentRow, commission_kind: 'mixed' })).toThrow();
    expect(() => CashboxSchema.parse({ ...percentRow, is_active: 'yes' })).toThrow();
    expect(() => CashboxSchema.parse({ ...percentRow, status: 'active' })).toThrow();
  });

  it('rides the paginated envelope', () => {
    const parsed = CashboxListResponseSchema.parse({ ...envelope, items: [percentRow, fixedRow] });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.total).toBe(1);
    expect(parsed.per_page).toBe(20);
  });
});

describe('CashboxActiveItemSchema (the /active dropdown source)', () => {
  it('parses id/name only', () => {
    const parsed = CashboxActiveItemSchema.parse({ id: cashboxId, name: 'Основная касса' });
    expect(parsed.name).toBe('Основная касса');
  });

  it('bare array envelope (no pagination wrapper)', () => {
    const parsed = CashboxActiveListResponseSchema.parse([
      { id: cashboxId, name: 'Основная касса' },
    ]);
    expect(parsed).toHaveLength(1);
  });

  it('rejects the admin-only fields (balances and commission rules never reach masters)', () => {
    expect(() =>
      CashboxActiveItemSchema.parse({ id: cashboxId, name: 'Основная касса', balance_kopecks: 1 }),
    ).toThrow();
    expect(() => CashboxActiveItemSchema.parse({ id: cashboxId })).toThrow();
  });
});

describe('CashboxOperationSchema (the ledger row)', () => {
  it('parses a payment posting with the originating-payment link', () => {
    const parsed = CashboxOperationSchema.parse(paymentOperationRow);
    expect(parsed.amount_kopecks).toBe(4875000); // signed: receipts positive
    expect(parsed.payment).toEqual({ id: paymentId, record_id: recordId });
    expect(parsed.service_name).toBe('Мастер-класс по гончарному делу');
  });

  it('parses a manual withdrawal with a null payment link (deleted-payment parity)', () => {
    const parsed = CashboxOperationSchema.parse(withdrawalOperationRow);
    expect(parsed.amount_kopecks).toBeLessThan(0);
    expect(parsed.reason).toBe('Инкассация');
    expect(parsed.payment).toBeNull();
    expect(parsed.service_id).toBeNull();
  });

  it('rejects an unknown operation_type and stray keys', () => {
    expect(() =>
      CashboxOperationSchema.parse({ ...paymentOperationRow, operation_type: 'transfer' }),
    ).toThrow();
    expect(() => CashboxOperationSchema.parse({ ...paymentOperationRow, extra: 1 })).toThrow();
  });

  it('rides the paginated envelope in issued order (posted_at DESC)', () => {
    const parsed = CashboxOperationListResponseSchema.parse({
      ...envelope,
      items: [withdrawalOperationRow, paymentOperationRow],
    });
    expect(parsed.items[0].operation_type).toBe('withdrawal');
  });
});

describe('CashboxCreateSchema', () => {
  it('parses a percent cashbox with explicit basis points', () => {
    const parsed = CashboxCreateSchema.parse({
      name: 'Основная касса',
      commission_kind: 'percent',
      commission_basis_points: 250,
    });
    expect(parsed.commission_basis_points).toBe(250);
    expect(parsed.commission_fixed_kopecks).toBeUndefined();
  });

  it('parses a percent cashbox without basis points (backend default 0 = no commission)', () => {
    const parsed = CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'percent' });
    expect(parsed.commission_basis_points).toBeUndefined();
  });

  it('parses a fixed cashbox (the kopeck amount is required)', () => {
    const parsed = CashboxCreateSchema.parse({
      name: 'Инкассаторская',
      commission_kind: 'fixed',
      commission_fixed_kopecks: 15000,
    });
    expect(parsed.commission_fixed_kopecks).toBe(15000);
  });

  it('rejects a fixed cashbox without the amount and one carrying basis points', () => {
    expect(() => CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'fixed' })).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'fixed',
        commission_fixed_kopecks: 15000,
        commission_basis_points: 250,
      }),
    ).toThrow();
    // An explicit null amount is the "absent" failure, not a blank rate.
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'fixed',
        commission_fixed_kopecks: null,
      }),
    ).toThrow();
  });

  it('rejects a percent cashbox carrying the fixed amount (explicit null included)', () => {
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'percent',
        commission_fixed_kopecks: 15000,
      }),
    ).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'percent',
        commission_fixed_kopecks: null,
      }),
    ).toThrow();
  });

  it('rejects basis points outside 0..10000 and fractional money', () => {
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'percent',
        commission_basis_points: CASHBOX_MAX_BASIS_POINTS + 1,
      }),
    ).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'percent', commission_basis_points: -1 }),
    ).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'percent', commission_basis_points: 2.5 }),
    ).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({
        name: 'Касса',
        commission_kind: 'fixed',
        commission_fixed_kopecks: 1.5,
      }),
    ).toThrow();
  });

  it('rejects name bounds violations, an unknown kind and stray keys (extra="forbid" parity)', () => {
    expect(() => CashboxCreateSchema.parse({ name: '', commission_kind: 'percent' })).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({ name: 'к'.repeat(101), commission_kind: 'percent' }),
    ).toThrow();
    expect(() => CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'mixed' })).toThrow();
    expect(() =>
      CashboxCreateSchema.parse({ name: 'Касса', commission_kind: 'percent', is_active: true }),
    ).toThrow();
  });
});

describe('CashboxPatchSchema', () => {
  it('parses single-field patches (name only, kind only, one matching rate field)', () => {
    expect(CashboxPatchSchema.parse({ name: 'Новое имя' }).name).toBe('Новое имя');
    expect(CashboxPatchSchema.parse({ commission_kind: 'fixed' }).commission_kind).toBe('fixed');
    // A rate field may travel alone — the kind stays unchanged (the backend
    // compares against the SENT kind only).
    expect(CashboxPatchSchema.parse({ commission_basis_points: 500 }).commission_basis_points).toBe(500);
    expect(CashboxPatchSchema.parse({ commission_fixed_kopecks: 20000 }).commission_fixed_kopecks).toBe(20000);
    expect(CashboxPatchSchema.parse({ commission_kind: 'fixed', commission_fixed_kopecks: 20000 }).commission_fixed_kopecks).toBe(20000);
    expect(CashboxPatchSchema.parse({ commission_kind: 'percent', commission_basis_points: 0 }).commission_basis_points).toBe(0);
    // name/commission_kind keep the null = keep semantics (stripped service-side).
    expect(CashboxPatchSchema.parse({ name: null }).name).toBeNull();
    // Absent patch = keep everything.
    expect(CashboxPatchSchema.parse({}).commission_kind).toBeUndefined();
  });

  it('rejects both rate fields in one request', () => {
    expect(() =>
      CashboxPatchSchema.parse({ commission_kind: 'fixed', commission_basis_points: 100, commission_fixed_kopecks: 15000 }),
    ).toThrow();
  });

  it('rejects a rate field that does not match the request kind', () => {
    expect(() =>
      CashboxPatchSchema.parse({ commission_kind: 'fixed', commission_basis_points: 100 }),
    ).toThrow();
    expect(() =>
      CashboxPatchSchema.parse({ commission_kind: 'percent', commission_fixed_kopecks: 15000 }),
    ).toThrow();
  });

  it('rejects an explicit null rate field (a rate is 0-or-greater, never absent)', () => {
    expect(() => CashboxPatchSchema.parse({ commission_basis_points: null })).toThrow();
    expect(() => CashboxPatchSchema.parse({ commission_fixed_kopecks: null })).toThrow();
  });

  it('rejects out-of-range/fractional rates and stray keys', () => {
    expect(() => CashboxPatchSchema.parse({ commission_basis_points: 10001 })).toThrow();
    expect(() => CashboxPatchSchema.parse({ commission_basis_points: 1.5 })).toThrow();
    expect(() => CashboxPatchSchema.parse({ commission_fixed_kopecks: -100 })).toThrow();
    expect(() => CashboxPatchSchema.parse({ is_active: false })).toThrow();
    expect(() => CashboxPatchSchema.parse({ balance_kopecks: 0 })).toThrow();
  });
});

describe('CashboxListParamsSchema', () => {
  it('applies the backend defaults (page 1, per_page 20, status active)', () => {
    const parsed = CashboxListParamsSchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.per_page).toBe(20);
    expect(parsed.status).toBe('active');
  });

  it('accepts the archive filter widening and the ?id= set filter', () => {
    expect(CashboxListParamsSchema.parse({ status: 'all' }).status).toBe('all');
    expect(CashboxListParamsSchema.parse({ status: 'archived' }).status).toBe('archived');
    const parsed = CashboxListParamsSchema.parse({ id: [cashboxId, cashboxId2], page: 2, per_page: 100 });
    expect(parsed.id).toEqual([cashboxId, cashboxId2]);
  });

  it('rejects pagination outside the brick bounds and a bad filter', () => {
    expect(() => CashboxListParamsSchema.parse({ page: 0 })).toThrow();
    expect(() => CashboxListParamsSchema.parse({ per_page: 0 })).toThrow();
    expect(() => CashboxListParamsSchema.parse({ per_page: 101 })).toThrow();
    expect(() => CashboxListParamsSchema.parse({ per_page: 20.5 })).toThrow();
    expect(() => CashboxListParamsSchema.parse({ status: 'deleted' })).toThrow();
    expect(() => CashboxListParamsSchema.parse({ id: ['not-a-uuid'] })).toThrow();
    expect(() =>
      CashboxListParamsSchema.parse({ id: Array.from({ length: 101 }, () => cashboxId) }),
    ).toThrow();
  });
});

describe('CashboxOperationCreateSchema (the manual-operation union)', () => {
  it('parses a withdrawal: positive amount, UUID key, reason edge-trimmed', () => {
    const parsed: CashboxOperationCreate = CashboxOperationCreateSchema.parse({
      kind: 'withdrawal',
      operation_id: operationId,
      amount_kopecks: 500000,
      reason: '  Инкассация  ',
    });
    if (parsed.kind !== 'withdrawal') throw new Error('discrimination failed');
    expect(parsed.amount_kopecks).toBe(500000); // the client sends POSITIVE; the server writes the negative row
    expect(parsed.reason).toBe('Инкассация');
  });

  it('parses an adjustment: any-integer expected balance, non-negative target', () => {
    const parsed = CashboxAdjustmentCreateSchema.parse({
      kind: 'adjustment',
      operation_id: operationId,
      expected_balance_kopecks: -20000, // the balance may be negative after a payment cancellation
      target_balance_kopecks: 0,
      reason: 'Сверка после отмены',
    });
    expect(parsed.expected_balance_kopecks).toBe(-20000);
    expect(parsed.target_balance_kopecks).toBe(0);
  });

  it('rejects a withdrawal with a non-positive or fractional amount', () => {
    const body = { kind: 'withdrawal', operation_id: operationId, reason: 'Инкассация' };
    expect(() => CashboxWithdrawalCreateSchema.parse({ ...body, amount_kopecks: 0 })).toThrow();
    expect(() => CashboxWithdrawalCreateSchema.parse({ ...body, amount_kopecks: -500 })).toThrow();
    expect(() => CashboxWithdrawalCreateSchema.parse({ ...body, amount_kopecks: 1.5 })).toThrow();
  });

  it('rejects an adjustment with a negative target or fractional balances', () => {
    const body = { kind: 'adjustment', operation_id: operationId, reason: 'Сверка' };
    expect(() =>
      CashboxAdjustmentCreateSchema.parse({ ...body, expected_balance_kopecks: 100, target_balance_kopecks: -1 }),
    ).toThrow();
    expect(() =>
      CashboxAdjustmentCreateSchema.parse({ ...body, expected_balance_kopecks: 1.5, target_balance_kopecks: 0 }),
    ).toThrow();
    expect(() =>
      CashboxAdjustmentCreateSchema.parse({ ...body, expected_balance_kopecks: 100, target_balance_kopecks: 2.5 }),
    ).toThrow();
    expect(() => CashboxAdjustmentCreateSchema.parse({ ...body, target_balance_kopecks: 0 })).toThrow();
  });

  it('rejects a blank reason (before any DB round-trip) and a bad operation_id', () => {
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'withdrawal',
        operation_id: operationId,
        amount_kopecks: 100,
        reason: '   ',
      }),
    ).toThrow();
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'withdrawal',
        operation_id: operationId,
        amount_kopecks: 100,
        reason: '',
      }),
    ).toThrow();
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'withdrawal',
        operation_id: 'op-1', // not a UUID — the idempotency key must be one
        amount_kopecks: 100,
        reason: 'Инкассация',
      }),
    ).toThrow();
  });

  it('fails discrimination on a missing/unknown kind and rejects cross-shape fields', () => {
    expect(() =>
      CashboxOperationCreateSchema.parse({ operation_id: operationId, amount_kopecks: 100, reason: 'x' }),
    ).toThrow();
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'payout',
        operation_id: operationId,
        amount_kopecks: 100,
        reason: 'x',
      }),
    ).toThrow();
    // extra="forbid" parity: a withdrawal carrying an adjustment field is a
    // validation error, not a silent ignore.
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'withdrawal',
        operation_id: operationId,
        amount_kopecks: 100,
        target_balance_kopecks: 0,
        reason: 'x',
      }),
    ).toThrow();
    expect(() =>
      CashboxOperationCreateSchema.parse({
        kind: 'adjustment',
        operation_id: operationId,
        expected_balance_kopecks: 0,
        target_balance_kopecks: 0,
        amount_kopecks: 100,
        reason: 'x',
      }),
    ).toThrow();
  });

  it('the discriminated union narrows on kind for the TS consumer', () => {
    const op: CashboxOperationCreate = CashboxOperationCreateSchema.parse({
      kind: 'adjustment',
      operation_id: operationId,
      expected_balance_kopecks: 1000,
      target_balance_kopecks: 1500,
      reason: 'Сверка',
    });
    const delta =
      op.kind === 'adjustment' ? op.target_balance_kopecks - op.expected_balance_kopecks : -op.amount_kopecks;
    expect(delta).toBe(500);
  });
});

// The parse failure escape type: a malformed payload must surface as a
// ZodError, never as an ApiError (the fail-closed canon, #480 §3.3).
describe('cashbox schema failure escape type', () => {
  it('a malformed body throws exactly a ZodError', () => {
    let thrown: unknown = undefined;
    try {
      CashboxCreateSchema.parse({ name: '', commission_kind: 'percent' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(z.ZodError);
  });
});
