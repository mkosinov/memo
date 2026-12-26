import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@memo/api-client';
import type { CashboxOperationCreate } from '@memo/api-client';
import { createElement, type ReactNode } from 'react';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const CASHBOX_ID = '11111111-1111-4111-8111-111111111111';
const CASHBOX_NAME = 'Наличные';

// The three actions are admin-only (cashboxes:write) — the CashboxesTable
// unit-test precedent: mock the context module, drive can() per test.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn() }),
}));

// The POST endpoint AND the narrowed header query (getCashboxes — the
// component observes qk.cashboxCurrent as the CASHBOX_STALE refresh source)
// are mocked; the real mutation/query hook wiring runs against a real
// QueryClient, asserted through the invalidateQueries spy.
vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return { ...actual, createCashboxOperation: vi.fn(), getCashboxes: vi.fn() };
});

import { useAuth } from '@/contexts/AuthContext';
import { createCashboxOperation, getCashboxes } from '@memo/api-client';
import { CashboxManualOps } from '../app/(main)/cashboxes/[id]/components/CashboxManualOps';

const mockUseAuth = vi.mocked(useAuth);
const mockCreateOperation = vi.mocked(createCashboxOperation);
const mockGetCashboxes = vi.mocked(getCashboxes);

/** A CashboxListResponse for the narrowed header query (?id=&status=all). */
function cashboxPage(balanceKopecks: number) {
  return {
    items: [
      {
        id: CASHBOX_ID,
        name: CASHBOX_NAME,
        commission_kind: 'percent' as const,
        commission_basis_points: 0,
        commission_fixed_kopecks: null,
        is_active: true,
        balance_kopecks: balanceKopecks,
        operations_count: 3,
        created_at: '2026-12-25T09:00:00Z',
        updated_at: '2026-12-25T09:00:00Z',
      },
    ],
    total: 1,
    page: 1,
    per_page: 10,
  };
}

/** Admin holds '*' (everything); an empty list = a read-only role. */
function mockAuthFor(permissions: string[]) {
  mockUseAuth.mockReturnValue({
    can: vi.fn((p: string) => permissions.includes('*') || permissions.includes(p)),
  } as unknown as ReturnType<typeof useAuth>);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Render the ops block inside a real QueryClient with an invalidation spy. */
function renderOps(props: Partial<Parameters<typeof CashboxManualOps>[0]> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const view = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CashboxManualOps, {
        cashboxId: CASHBOX_ID,
        cashboxName: CASHBOX_NAME,
        balanceKopecks: 97597,
        operationsCount: 3,
        ...props,
      }),
    ),
  );
  return { invalidateSpy, unmount: view.unmount };
}

// NBSP: Intl ru-RU money — queries pass PLAIN-SPACE strings (the
// CashboxOperationsTable.test convention; the normalizer collapses NBSP in
// rendered text but does not match it inside an expected string).

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('CashboxManualOps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthFor(['*']);
    // The narrowed header query (observed by the component for the STALE
    // refresh) — a default resolved page; the stale test overrides it.
    mockGetCashboxes.mockResolvedValue(cashboxPage(97597));
    mockCreateOperation.mockResolvedValue({
      id: 'op-1',
      posted_at: '2026-12-25T10:00:00Z',
      operation_type: 'withdrawal',
      amount_kopecks: -9000,
      balance_after_kopecks: 88597,
      service_id: null,
      service_name: null,
      cashbox_name: CASHBOX_NAME,
      reason: 'Выручка',
      actor_id: 'actor-1',
      payment: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Visibility / permissions ────────────────────────────────────────────

  it('renders Снять and Сверить остаток always, Начальный остаток only for an empty ledger', () => {
    renderOps({ operationsCount: 0 });

    expect(screen.getByTestId('cashbox-op-initial-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-reconcile-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-withdraw-btn')).toBeInTheDocument();
  });

  it('hides Начальный остаток once operations exist (and while operationsCount is unknown)', () => {
    const { unmount } = renderOps({ operationsCount: 3 });
    expect(screen.queryByTestId('cashbox-op-initial-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-reconcile-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-withdraw-btn')).toBeInTheDocument();
    unmount();

    // null = the header query has not answered yet — hidden (conservative).
    renderOps({ operationsCount: null });
    expect(screen.queryByTestId('cashbox-op-initial-btn')).not.toBeInTheDocument();
  });

  it('renders nothing without cashboxes:write (admin-only actions)', () => {
    mockAuthFor(['cashboxes:read']);
    renderOps({ operationsCount: 0 });

    expect(screen.queryByTestId('cashbox-op-initial-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-reconcile-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-withdraw-btn')).not.toBeInTheDocument();
  });

  // ─── Начальный остаток ───────────────────────────────────────────────────

  it('initial balance: reason comes prefilled «Начальный остаток» and travels in the payload', async () => {
    renderOps({ balanceKopecks: 0, operationsCount: 0 });
    fireEvent.click(screen.getByTestId('cashbox-op-initial-btn'));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect((screen.getByTestId('cashbox-op-reason-input') as HTMLInputElement).value).toBe(
      'Начальный остаток',
    );

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '500' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));

    // Confirmation first: name / before → after / reason.
    expect(screen.getByTestId('cashbox-confirm-name')).toHaveTextContent(CASHBOX_NAME);
    expect(screen.getByTestId('cashbox-confirm-before')).toHaveTextContent('0,00 ₽');
    expect(screen.getByTestId('cashbox-confirm-after')).toHaveTextContent('500,00 ₽');
    expect(screen.getByTestId('cashbox-confirm-reason')).toHaveTextContent('Начальный остаток');
    expect(mockCreateOperation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenCalledWith(CASHBOX_ID, {
        kind: 'adjustment',
        operation_id: expect.stringMatching(UUID_RE),
        expected_balance_kopecks: 0,
        target_balance_kopecks: 50000,
        reason: 'Начальный остаток',
      } satisfies CashboxOperationCreate);
    });
  });

  it('initial balance: zero target and unparseable input disable submission', () => {
    renderOps({ balanceKopecks: 0, operationsCount: 0 });
    fireEvent.click(screen.getByTestId('cashbox-op-initial-btn'));
    const submit = screen.getByTestId('cashbox-op-form-submit');

    // Empty input → disabled.
    expect(submit).toBeDisabled();

    // «0» parses but the difference is zero (CASHBOX_NO_CHANGE gate) → disabled.
    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '0' } });
    expect(submit).toBeDisabled();

    // Letters → unparseable → disabled + the inline error.
    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: 'abc' } });
    expect(submit).toBeDisabled();
    expect(screen.getByTestId('cashbox-op-amount-error')).toHaveTextContent(
      'Сумма — в рублях, максимум два знака после запятой',
    );
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  it('initial balance: clearing the prefilled reason disables submission (blank reason is a 422 anyway)', () => {
    renderOps({ balanceKopecks: 0, operationsCount: 0 });
    fireEvent.click(screen.getByTestId('cashbox-op-initial-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '500' } });
    expect(screen.getByTestId('cashbox-op-form-submit')).toBeEnabled();

    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: '   ' } });
    expect(screen.getByTestId('cashbox-op-form-submit')).toBeDisabled();
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  // ─── Сверить остаток ────────────────────────────────────────────────────

  it('reconcile: shows the current balance, computes the difference, prefills expected with the form-open balance', async () => {
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-reconcile-btn'));

    // The CURRENT balance (the form-open snapshot) is shown before any typing.
    expect(screen.getByTestId('cashbox-op-current-balance')).toHaveTextContent('975,97 ₽');

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '1000' } });
    // Computed difference BEFORE posting: 100000 − 97597 = 2403.
    expect(screen.getByTestId('cashbox-op-difference')).toHaveTextContent('24,03 ₽');

    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Пересчёт' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));

    expect(screen.getByTestId('cashbox-confirm-before')).toHaveTextContent('975,97 ₽');
    expect(screen.getByTestId('cashbox-confirm-after')).toHaveTextContent('1 000,00 ₽');
    expect(screen.getByTestId('cashbox-confirm-reason')).toHaveTextContent('Пересчёт');

    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenCalledWith(CASHBOX_ID, {
        kind: 'adjustment',
        operation_id: expect.stringMatching(UUID_RE),
        // expected is PREFILLED with the balance at form open.
        expected_balance_kopecks: 97597,
        target_balance_kopecks: 100000,
        reason: 'Пересчёт',
      } satisfies CashboxOperationCreate);
    });
  });

  it('reconcile: zero difference disables submission with a hint (the client-side CASHBOX_NO_CHANGE gate)', () => {
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-reconcile-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '975,97' } });
    expect(screen.getByTestId('cashbox-op-difference')).toHaveTextContent('0,00 ₽');
    expect(screen.getByTestId('cashbox-op-zero-diff-hint')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-form-submit')).toBeDisabled();

    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    expect(screen.queryByTestId('cashbox-confirm-dialog')).not.toBeInTheDocument();
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  it('reconcile: a downward adjustment (target below balance, still non-negative) proceeds with a negative difference', async () => {
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-reconcile-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '40' } });
    expect(screen.getByTestId('cashbox-op-difference')).toHaveTextContent('-935,97 ₽');

    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Инкассация' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenCalledWith(
        CASHBOX_ID,
        expect.objectContaining({
          kind: 'adjustment',
          expected_balance_kopecks: 97597,
          target_balance_kopecks: 4000,
        }),
      );
    });
  });

  // ─── Снять ──────────────────────────────────────────────────────────────

  it('withdraw: positive amount + reason post through the confirmation (before → after shown)', async () => {
    const { invalidateSpy } = renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-withdraw-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '90' } });
    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Выручка дня' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));

    expect(screen.getByTestId('cashbox-confirm-name')).toHaveTextContent(CASHBOX_NAME);
    expect(screen.getByTestId('cashbox-confirm-before')).toHaveTextContent('975,97 ₽');
    expect(screen.getByTestId('cashbox-confirm-after')).toHaveTextContent('885,97 ₽');
    expect(screen.getByTestId('cashbox-confirm-reason')).toHaveTextContent('Выручка дня');

    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenCalledWith(CASHBOX_ID, {
        kind: 'withdrawal',
        operation_id: expect.stringMatching(UUID_RE),
        amount_kopecks: 9000,
        reason: 'Выручка дня',
      } satisfies CashboxOperationCreate);
    });

    // Success: the ['cashboxes'] family prefix invalidation (list + history +
    // the header's ?id= query in one call), then both layers close.
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['cashboxes'] });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('cashbox-confirm-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('cashbox-op-form-dialog')).not.toBeInTheDocument();
    });
  });

  it('withdraw: zero amount and unparseable input disable submission', () => {
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-withdraw-btn'));
    const submit = screen.getByTestId('cashbox-op-form-submit');

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '0' } });
    expect(submit).toBeDisabled();
    expect(screen.getByTestId('cashbox-op-amount-error')).toHaveTextContent(
      'Сумма должна быть больше нуля',
    );

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '975.975' } });
    expect(submit).toBeDisabled();
    expect(screen.getByTestId('cashbox-op-amount-error')).toHaveTextContent(
      'Сумма — в рублях, максимум два знака после запятой',
    );
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  // ─── Confirmation dialog behavior ───────────────────────────────────────

  // ─── Server error contract (Task 8 dispatch 3) ───────────────────────────
  // Every failed POST lands INSIDE the form (the CashboxModal strip idiom,
  // cashbox-op-form-error) with the typed state untouched; the confirmation
  // dialog closes. A retry always re-enters through the confirmation with a
  // freshly built payload (a NEW operation_id — never a replay).

  /** Shared drill: withdraw 90 ₽ «Выручка» → confirm → the POST rejects. */
  async function drillFailedWithdraw(error: unknown) {
    mockCreateOperation.mockRejectedValueOnce(error);
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-withdraw-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '90' } });
    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Выручка' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    const strip = await screen.findByTestId('cashbox-op-form-error');
    return strip;
  }

  /** The failed attempt leaves the form layer alive with the typed values. */
  function expectFormStateIntact() {
    expect(screen.queryByTestId('cashbox-confirm-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-form-dialog')).toBeInTheDocument();
    expect((screen.getByTestId('cashbox-op-amount-input') as HTMLInputElement).value).toBe('90');
    expect((screen.getByTestId('cashbox-op-reason-input') as HTMLInputElement).value).toBe('Выручка');
  }

  it('CASHBOX_STALE: canonical message + Обновить данные; refresh refetches the header, updates the expected balance and clears ONLY the warning (the form stays open)', async () => {
    const { invalidateSpy } = renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-reconcile-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '1000' } });
    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Пересчёт' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    // The strip message comes from the CODE map (canonical errors.py wording),
    // not the transport message.
    mockCreateOperation.mockRejectedValueOnce(
      new ApiError(409, 'transport passthrough must not surface', 'CASHBOX_STALE'),
    );
    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    expect(await screen.findByTestId('cashbox-op-form-error')).toHaveTextContent(
      'Данные изменились, обновите страницу и повторите',
    );
    expect(screen.queryByTestId('cashbox-confirm-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-form-dialog')).toBeInTheDocument();
    expect((screen.getByTestId('cashbox-op-amount-input') as HTMLInputElement).value).toBe('1000');
    // The STALE affordance is the refresh button; no generic retry here.
    expect(screen.getByTestId('cashbox-op-stale-refresh')).toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-retry')).not.toBeInTheDocument();
    // Failure invalidates nothing (the mutation hook's onSuccess never ran).
    expect(invalidateSpy).not.toHaveBeenCalled();

    // The explicit refresh path: the header query answers with the FRESH balance.
    mockGetCashboxes.mockResolvedValue(cashboxPage(110000));
    fireEvent.click(screen.getByTestId('cashbox-op-stale-refresh'));

    // The form's expected snapshot moves onto the fresh value (the ONLY path
    // that refreshes it — never automatic on error), the warning clears, the
    // form stays open with the typed values.
    await waitFor(() => {
      expect(screen.getByTestId('cashbox-op-current-balance')).toHaveTextContent('1 100,00 ₽');
    });
    expect(screen.queryByTestId('cashbox-op-form-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-form-dialog')).toBeInTheDocument();
    expect((screen.getByTestId('cashbox-op-amount-input') as HTMLInputElement).value).toBe('1000');
    expect((screen.getByTestId('cashbox-op-reason-input') as HTMLInputElement).value).toBe('Пересчёт');
    // The narrowed header query was the refetch target (mount + refresh).
    expect(mockGetCashboxes).toHaveBeenCalledWith({ id: [CASHBOX_ID], status: 'all' });

    // The retried POST carries the REFRESHED expected balance.
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    expect(screen.getByTestId('cashbox-confirm-before')).toHaveTextContent('1 100,00 ₽');
    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));
    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenLastCalledWith(
        CASHBOX_ID,
        expect.objectContaining({
          kind: 'adjustment',
          expected_balance_kopecks: 110000,
          target_balance_kopecks: 100000,
        }),
      );
    });
  });

  it('CASHBOX_OPERATION_CONFLICT: message only (no affordances), form state preserved', async () => {
    const strip = await drillFailedWithdraw(
      new ApiError(409, 'Операция с таким идентификатором уже проведена с другим содержимым', 'CASHBOX_OPERATION_CONFLICT'),
    );
    expect(strip).toHaveTextContent(
      'Операция с таким идентификатором уже проведена с другим содержимым',
    );
    expectFormStateIntact();
    expect(screen.queryByTestId('cashbox-op-stale-refresh')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-retry')).not.toBeInTheDocument();
    expect(mockCreateOperation).toHaveBeenCalledTimes(1);
  });

  it('CASHBOX_BALANCE_NEGATIVE: canonical message in the form, state preserved', async () => {
    const strip = await drillFailedWithdraw(
      new ApiError(422, 'Недостаточно средств в кассе', 'CASHBOX_BALANCE_NEGATIVE'),
    );
    expect(strip).toHaveTextContent('Недостаточно средств в кассе');
    expectFormStateIntact();
    expect(screen.queryByTestId('cashbox-op-retry')).not.toBeInTheDocument();
  });

  it('CASHBOX_NO_CHANGE: canonical message in the form, state preserved', async () => {
    const strip = await drillFailedWithdraw(
      new ApiError(422, 'Остаток совпадает с целевым — нет изменений', 'CASHBOX_NO_CHANGE'),
    );
    expect(strip).toHaveTextContent('Остаток совпадает с целевым — нет изменений');
    expectFormStateIntact();
    expect(screen.queryByTestId('cashbox-op-retry')).not.toBeInTheDocument();
  });

  it('CASHBOX_NOT_FOUND: message + Повторить affordance', async () => {
    const strip = await drillFailedWithdraw(
      new ApiError(404, 'Касса не найдена', 'CASHBOX_NOT_FOUND'),
    );
    expect(strip).toHaveTextContent('Касса не найдена');
    expectFormStateIntact();
    expect(screen.getByTestId('cashbox-op-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-stale-refresh')).not.toBeInTheDocument();
  });

  it('generic error (network): message + Повторить re-enters the confirmation and the resubmission posts a NEW operation_id', async () => {
    const strip = await drillFailedWithdraw(new TypeError('fetch failed'));
    expect(strip).toHaveTextContent('Ошибка сети');
    expectFormStateIntact();
    expect(screen.getByTestId('cashbox-op-retry')).toBeInTheDocument();

    // Повторить rebuilds the payload from the intact form state (a fresh
    // operation_id) and raises the normal confirmation — the POST fires only
    // after «Подтвердить».
    fireEvent.click(screen.getByTestId('cashbox-op-retry'));
    expect(screen.getByTestId('cashbox-confirm-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-op-form-error')).not.toBeInTheDocument();

    mockCreateOperation.mockResolvedValueOnce({
      id: 'op-2',
      posted_at: '2026-12-25T10:05:00Z',
      operation_type: 'withdrawal',
      amount_kopecks: -9000,
      balance_after_kopecks: 88597,
      service_id: null,
      service_name: null,
      cashbox_name: CASHBOX_NAME,
      reason: 'Выручка',
      actor_id: 'actor-1',
      payment: null,
    });
    fireEvent.click(screen.getByTestId('cashbox-confirm-submit'));

    await waitFor(() => {
      expect(mockCreateOperation).toHaveBeenCalledTimes(2);
    });
    const [firstId, secondId] = mockCreateOperation.mock.calls.map(
      ([, data]) => data.operation_id,
    );
    expect(firstId).toMatch(UUID_RE);
    expect(secondId).toMatch(UUID_RE);
    expect(secondId).not.toBe(firstId);
  });

  it('cancel from the confirmation returns to the form without posting', () => {
    renderOps({ balanceKopecks: 97597, operationsCount: 3 });
    fireEvent.click(screen.getByTestId('cashbox-op-withdraw-btn'));

    fireEvent.change(screen.getByTestId('cashbox-op-amount-input'), { target: { value: '90' } });
    fireEvent.change(screen.getByTestId('cashbox-op-reason-input'), { target: { value: 'Выручка' } });
    fireEvent.click(screen.getByTestId('cashbox-op-form-submit'));
    expect(screen.getByTestId('cashbox-confirm-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cashbox-confirm-cancel'));

    expect(screen.queryByTestId('cashbox-confirm-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-form-dialog')).toBeInTheDocument();
    // The typed values survive the round-trip — resubmitting builds a FRESH
    // payload (a new operation_id), never an accidental replay of the old one.
    expect((screen.getByTestId('cashbox-op-amount-input') as HTMLInputElement).value).toBe('90');
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });
});
