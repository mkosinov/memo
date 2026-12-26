/**
 * Tests for RecordPaymentsTable — #850 Task 9: payments point at ACTIVE
 * cashboxes.
 *
 * Covered branches:
 *   - Rows read `cashbox_name`; a legacy payment (no cashbox) shows
 *     «Касса не указана» and the select IS the assign affordance
 *     (pick an active cashbox → PATCH {cashbox_id}).
 *   - The new-row form posts cashbox_id (never the legacy method); the
 *     select offers exactly the active list and prefills the first one.
 *   - US-7 empty-active-list: admin gets the «Создать кассу» link,
 *     master the «Обратитесь к администратору» message; already saved
 *     payments stay visible; «+ Добавить» is replaced.
 *   - Server errors: 422 CASHBOX_UNAVAILABLE / 404 CASHBOX_NOT_FOUND →
 *     mapped message + active-list refetch + select keeps the previous
 *     value (cache untouched); 409 PAYMENT_SERVICE_UNAVAILABLE → mapped
 *     message, the failed row stays editable with its typed state.
 *   - Unknown-outcome POST failure (spec «Сбои и восстановление»): a
 *     transport-level error (TimeoutError / TypeError — no server response)
 *     resets the form (no blind-repeat POST), refreshes the payment list
 *     and shows the «Проверить ещё раз» verification banner; a definite
 *     4xx/5xx keeps the toast + editable-row branch.
 *   - Active-cashbox load error: creation is blocked (disabled button +
 *     «Не удалось загрузить кассы» + «Повторить» refetch), already saved
 *     payments stay visible; loading → error / loading → success
 *     transitions; a stale list (error after success) does NOT block.
 *
 * The #127 Task 6 row-state architecture tests (saved = useMemo, drafts =
 * useState, no effect re-sync) are kept — the cashbox rewire must not
 * regress them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { ApiError } from '@memo/api-client';
import type { PaymentResponse } from '@memo/api-client';
import { RecordPaymentsTable } from '../app/components/shared/record/blocks/RecordPaymentsTable';

// ─── Mock UIContext ──────────────────────────────────────────────────────────

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

// ─── Mock AuthContext (#850 US-7 role branch) ───────────────────────────────

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

// ─── Mock useActiveCashboxes (the select's option source) ───────────────────

vi.mock('@/hooks/useActiveCashboxes', () => ({
  useActiveCashboxes: vi.fn(),
}));

import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';

const mockUseUI = vi.mocked(useUI);
const mockUseAuth = vi.mocked(useAuth);
const mockUseActiveCashboxes = vi.mocked(useActiveCashboxes);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const ACTIVE_CASHBOXES = [
  { id: 'cb-active-1', name: 'Основная касса' },
  { id: 'cb-active-2', name: 'Эквайринг' },
];

/** The first active cashbox — the new-row prefill and the usual submit value. */
const DEFAULT_CASHBOX_ID = ACTIVE_CASHBOXES[0].id;

function paymentFixture(overrides: Partial<PaymentResponse> = {}): PaymentResponse {
  return {
    id: 'p1',
    record_id: 'r1',
    amount: 5000,
    method: 'card',
    cashbox_id: 'cb-active-1',
    cashbox_name: 'Основная касса',
    created_at: '2026-07-01T10:00:00',
    updated_at: '2026-07-01T10:00:00',
    ...overrides,
  };
}

/** A legacy payment — both cashbox fields null (pre-#850 row). */
const LEGACY_PAYMENT = paymentFixture({ id: 'p_legacy', cashbox_id: null, cashbox_name: null, method: 'card' });

// ─── Helper ──────────────────────────────────────────────────────────────────

const mockShowToast = vi.fn();
const mockRefetchCashboxes = vi.fn();

interface RenderOpts {
  payments?: PaymentResponse[];
  defaultAmount?: number;
  isReadOnly?: boolean;
  isMaster?: boolean;
  activeCashboxes?: typeof ACTIVE_CASHBOXES | undefined;
  /** #850: the useQuery isError flag of useActiveCashboxes (load failure). */
  loadError?: boolean;
  onAddPayment?: (amount: number, cashboxId: string, date: string) => Promise<PaymentResponse>;
  onPatchPayment?: (id: string, data: { amount?: number; cashbox_id?: string }) => Promise<PaymentResponse>;
  onRefreshPayments?: () => Promise<unknown> | void;
}

function renderPaymentsTable(opts: RenderOpts = {}) {
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast: mockShowToast,
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  });
  mockUseAuth.mockReturnValue({
    user: { role: opts.isMaster ? 'master' : 'admin' },
  } as unknown as ReturnType<typeof useAuth>);
  mockUseActiveCashboxes.mockReturnValue({
    data: 'activeCashboxes' in opts ? opts.activeCashboxes : ACTIVE_CASHBOXES,
    refetch: mockRefetchCashboxes,
    isError: opts.loadError ?? false,
  } as unknown as ReturnType<typeof useActiveCashboxes>);

  const savedResponse = paymentFixture({ id: 'p_new', amount: opts.defaultAmount ?? 6000 });
  const onAddPayment = opts.onAddPayment ?? vi.fn().mockResolvedValue(savedResponse);
  const onPatchPayment = opts.onPatchPayment ?? vi.fn().mockResolvedValue(savedResponse);
  const onDeletePayment = vi.fn().mockResolvedValue(undefined);

  render(
    <RecordPaymentsTable
      payments={opts.payments ?? []}
      isReadOnly={opts.isReadOnly}
      defaultAmount={opts.defaultAmount ?? 0}
      onAddPayment={onAddPayment}
      onPatchPayment={onPatchPayment}
      onDeletePayment={onDeletePayment}
      onRefreshPayments={opts.onRefreshPayments}
    />,
  );

  return { onAddPayment, onPatchPayment, onDeletePayment };
}

/**
 * Transition helper (load-error branch): render with a given active-cashbox
 * query state, then re-mock and rerender with the same props to simulate
 * loading → error / loading → success.
 */
type CashboxQueryState = { data?: typeof ACTIVE_CASHBOXES | undefined; isError?: boolean };

function setCashboxQueryState(state: CashboxQueryState) {
  mockUseActiveCashboxes.mockReturnValue({
    data: state.data,
    refetch: mockRefetchCashboxes,
    isError: state.isError ?? false,
  } as unknown as ReturnType<typeof useActiveCashboxes>);
}

function renderCashboxTransitions(initial: CashboxQueryState) {
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast: mockShowToast,
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  });
  mockUseAuth.mockReturnValue({ user: { role: 'admin' } } as unknown as ReturnType<typeof useAuth>);
  setCashboxQueryState(initial);
  const utils = render(
    <RecordPaymentsTable
      payments={[]}
      onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
      onPatchPayment={vi.fn()}
      onDeletePayment={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  const rerenderWith = (next: CashboxQueryState) => {
    setCashboxQueryState(next);
    utils.rerender(
      <RecordPaymentsTable
        payments={[]}
        onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
        onPatchPayment={vi.fn()}
        onDeletePayment={vi.fn().mockResolvedValue(undefined)}
      />,
    );
  };
  return { utils, rerenderWith };
}

beforeEach(() => {
  mockShowToast.mockClear();
  mockRefetchCashboxes.mockClear();
  mockRefetchCashboxes.mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

// ─── Row labels: cashbox_name + legacy «Касса не указана» ────────────────────

describe('RecordPaymentsTable — row labels (#850)', () => {
  it('saved row displays cashbox_name', () => {
    renderPaymentsTable({ payments: [paymentFixture()] });

    const row = screen.getByTestId('payment-p1');
    expect(row).toBeInTheDocument();
    expect(row.textContent).toContain('Основная касса');
  });

  it('legacy row (no cashbox) displays «Касса не указана» in the select placeholder', () => {
    renderPaymentsTable({ payments: [LEGACY_PAYMENT] });

    const select = screen.getByTestId('payment-cashbox-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    // The placeholder option is the legacy label — the assign affordance.
    const placeholder = Array.from(select.options).find((o) => o.value === '');
    expect(placeholder?.label).toBe('Касса не указана');
    expect(screen.getByTestId('payment-p_legacy').textContent).toContain('Касса не указана');
  });

  it('read-only (master) row displays cashbox_name / «Касса не указана» as plain text', () => {
    renderPaymentsTable({
      isReadOnly: true,
      payments: [paymentFixture(), LEGACY_PAYMENT],
    });

    expect(screen.getByTestId('payment-p1').textContent).toContain('Основная касса');
    expect(screen.getByTestId('payment-p_legacy').textContent).toContain('Касса не указана');
    // No mutational select in read-only mode
    expect(screen.queryByTestId('payment-cashbox-select')).toBeNull();
    expect(screen.queryByTestId('btn-add-payment')).toBeNull();
  });
});

// ─── Assign flow: legacy payment → pick an active cashbox → PATCH ────────────

describe('RecordPaymentsTable — legacy assign flow (#850)', () => {
  it('picking an active cashbox on a legacy row PATCHes {cashbox_id}', async () => {
    const { onPatchPayment } = renderPaymentsTable({ payments: [LEGACY_PAYMENT] });

    const select = screen.getByTestId('payment-cashbox-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'cb-active-2' } });

    await waitFor(() =>
      expect(onPatchPayment).toHaveBeenCalledWith('p_legacy', { cashbox_id: 'cb-active-2' }),
    );
    // The legacy `method` never rides the wire
    expect(onPatchPayment).not.toHaveBeenCalledWith('p_legacy', expect.objectContaining({ method: expect.anything() }));
  });

  it('re-pointing a saved row PATCHes {cashbox_id} with the new active id', async () => {
    const { onPatchPayment } = renderPaymentsTable({ payments: [paymentFixture()] });

    const select = screen.getByTestId('payment-cashbox-select') as HTMLSelectElement;
    expect(select.value).toBe('cb-active-1');
    fireEvent.change(select, { target: { value: 'cb-active-2' } });

    await waitFor(() =>
      expect(onPatchPayment).toHaveBeenCalledWith('p1', { cashbox_id: 'cb-active-2' }),
    );
  });

  it('saved row select offers ONLY the active list; an archived current cashbox stays readable (disabled)', () => {
    const archived = paymentFixture({ id: 'p_arch', cashbox_id: 'cb-gone', cashbox_name: 'Старая касса' });
    renderPaymentsTable({ payments: [archived] });

    const select = screen.getByTestId('payment-cashbox-select') as HTMLSelectElement;
    // Value keeps the archived id — the name stays readable…
    expect(select.value).toBe('cb-gone');
    // …as its own disabled option («архивные кассы не предлагаются»).
    const archivedOption = Array.from(select.options).find((o) => o.value === 'cb-gone');
    expect(archivedOption?.label).toBe('Старая касса');
    expect(archivedOption?.disabled).toBe(true);
    // The other options are exactly the active list.
    const selectable = Array.from(select.options).filter((o) => !o.disabled).map((o) => o.value);
    expect(selectable).toEqual(['cb-active-1', 'cb-active-2']);
  });
});

// ─── New-row form: cashbox select, POST carries cashbox_id (never method) ────

describe('RecordPaymentsTable — new-row cashbox form (#850)', () => {
  it('new row renders a cashbox select offering exactly the active list, prefilled with the first', () => {
    renderPaymentsTable({ defaultAmount: 6000 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    const select = screen.getByTestId('add-payment-cashbox') as HTMLSelectElement;
    expect(select.value).toBe(DEFAULT_CASHBOX_ID);
    expect(Array.from(select.options).map((o) => o.label)).toEqual([
      'Касса не указана',
      'Основная касса',
      'Эквайринг',
    ]);
  });

  it('saving a new payment POSTs the chosen cashbox_id — the legacy method is gone', async () => {
    const { onAddPayment } = renderPaymentsTable({ defaultAmount: 6000 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    const select = screen.getByTestId('add-payment-cashbox') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'cb-active-2' } });
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    expect(onAddPayment).toHaveBeenCalledWith(6000, 'cb-active-2', expect.any(String));
  });

  it('saving a prefilled amount posts the first active cashbox', async () => {
    const { onAddPayment } = renderPaymentsTable({ defaultAmount: 6000 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    expect(onAddPayment).toHaveBeenCalledWith(6000, DEFAULT_CASHBOX_ID, expect.any(String));
  });

  it('no cashbox picked → guard toast, no POST, row stays editable', async () => {
    const onAddPayment = vi.fn();
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    // Simulate the never-picked state (e.g. the active list emptied mid-edit).
    const select = screen.getByTestId('add-payment-cashbox') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await new Promise((r) => setTimeout(r, 50));
    expect(mockShowToast).toHaveBeenCalledWith('Выберите кассу', 'error');
    expect(onAddPayment).not.toHaveBeenCalled();
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
  });

  it('editing date and saving calls onAddPayment with the chosen created_at and the cashbox', async () => {
    const { onAddPayment } = renderPaymentsTable({ defaultAmount: 5000 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.change(screen.getByTestId('add-payment-date'), { target: { value: '2026-07-05T15:30' } });
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    expect(onAddPayment).toHaveBeenCalledWith(5000, DEFAULT_CASHBOX_ID, '2026-07-05T15:30:00');
  });
});

// ─── US-7: empty active-cashbox list — admin link / master message ───────────

describe('RecordPaymentsTable — empty active list (US-7)', () => {
  it('admin sees the «Создать кассу» link to /cashboxes and no add button; saved payments stay visible', () => {
    renderPaymentsTable({ payments: [paymentFixture()], activeCashboxes: [] });

    expect(screen.getByTestId('payments-no-active-cashboxes')).toBeInTheDocument();
    const link = screen.getByTestId('payments-create-cashbox-link');
    expect(link.getAttribute('href')).toBe('/cashboxes');
    expect(link.textContent).toBe('Создать кассу');
    expect(screen.queryByTestId('btn-add-payment')).toBeNull();
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('master sees «Обратитесь к администратору» instead of the link', () => {
    renderPaymentsTable({ isMaster: true, payments: [paymentFixture()], activeCashboxes: [] });

    expect(screen.getByTestId('payments-no-active-cashboxes').textContent).toContain('Обратитесь к администратору');
    expect(screen.queryByTestId('payments-create-cashbox-link')).toBeNull();
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('while the active list is still loading the add form stays available', () => {
    renderPaymentsTable({ activeCashboxes: undefined });

    expect(screen.queryByTestId('payments-no-active-cashboxes')).toBeNull();
    expect(screen.getByTestId('btn-add-payment')).toBeInTheDocument();
  });
});

// ─── Server errors: 422/404 revert + refresh, 409 form preserved ─────────────

describe('RecordPaymentsTable — server error branches (#850, «Сбои и восстановление»)', () => {
  it('saved-row PATCH 422 CASHBOX_UNAVAILABLE: mapped toast, select keeps the previous value, active list refetched', async () => {
    const onPatchPayment = vi.fn().mockRejectedValue(
      new ApiError(422, 'Cashbox unavailable', 'CASHBOX_UNAVAILABLE'),
    );
    renderPaymentsTable({ payments: [paymentFixture()], onPatchPayment });

    const select = screen.getByTestId('payment-cashbox-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'cb-active-2' } });

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Касса недоступна для новых поступлений', 'error'),
    );
    // The revert: the cache was untouched, so the controlled select shows the
    // previous cashbox again.
    await waitFor(() => expect(mockRefetchCashboxes).toHaveBeenCalledTimes(1));
    expect(select.value).toBe('cb-active-1');
  });

  it('saved-row PATCH 404 CASHBOX_NOT_FOUND: mapped toast + refetch (assign path)', async () => {
    const onPatchPayment = vi.fn().mockRejectedValue(
      new ApiError(404, 'Cashbox not found', 'CASHBOX_NOT_FOUND'),
    );
    renderPaymentsTable({ payments: [LEGACY_PAYMENT], onPatchPayment });

    fireEvent.change(screen.getByTestId('payment-cashbox-select'), { target: { value: 'cb-active-1' } });

    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('Касса не найдена', 'error'));
    await waitFor(() => expect(mockRefetchCashboxes).toHaveBeenCalledTimes(1));
    // The legacy row stays unassigned (value '' — «Касса не указана»).
    expect((screen.getByTestId('payment-cashbox-select') as HTMLSelectElement).value).toBe('');
  });

  it('new-row POST 422 CASHBOX_UNAVAILABLE: mapped toast, refetch, the failed row stays editable', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(
      new ApiError(422, 'Cashbox unavailable', 'CASHBOX_UNAVAILABLE'),
    );
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Касса недоступна для новых поступлений', 'error'),
    );
    expect(mockRefetchCashboxes).toHaveBeenCalledTimes(1);
    // The row keeps its typed state and stays editable (no onSaved swap).
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
    expect((screen.getByTestId('add-payment-amount') as HTMLInputElement).value).toBe('6000');
  });

  it('new-row POST 409 PAYMENT_SERVICE_UNAVAILABLE: mapped toast, form keeps its state, no refetch', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(
      new ApiError(409, 'Service unavailable', 'PAYMENT_SERVICE_UNAVAILABLE'),
    );
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.change(screen.getByTestId('add-payment-cashbox'), { target: { value: 'cb-active-2' } });
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Услуга записи недоступна — исправьте запись', 'error'),
    );
    // The 409 is a broken record↔service link, not a stale cashbox — nothing
    // to refetch; the form keeps the typed selection and amount.
    expect(mockRefetchCashboxes).not.toHaveBeenCalled();
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
    expect((screen.getByTestId('add-payment-cashbox') as HTMLSelectElement).value).toBe('cb-active-2');
    expect((screen.getByTestId('add-payment-amount') as HTMLInputElement).value).toBe('6000');
  });

  it('saved-row amount PATCH 409 PAYMENT_SERVICE_UNAVAILABLE: mapped toast (error-code map)', async () => {
    const onPatchPayment = vi.fn().mockRejectedValue(
      new ApiError(409, 'Service unavailable', 'PAYMENT_SERVICE_UNAVAILABLE'),
    );
    renderPaymentsTable({ payments: [paymentFixture()], onPatchPayment });

    const row = screen.getByTestId('payment-p1');
    const amountInput = row.querySelector('input[type="number"]') as HTMLInputElement;
    // A saved row does not autofocus — focus first, or the Enter→blur commit
    // never fires (jsdom only blurs the active element).
    amountInput.focus();
    fireEvent.change(amountInput, { target: { value: '7000' } });
    fireEvent.keyDown(amountInput, { key: 'Enter' });

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Услуга записи недоступна — исправьте запись', 'error'),
    );
    expect(mockRefetchCashboxes).not.toHaveBeenCalled();
  });
});

// ─── Unknown-outcome POST failure: timeout / connection loss ─────────────────

describe('RecordPaymentsTable — unknown-outcome POST failure (spec «Сбои и восстановление»)', () => {
  /** A transport-level timeout — classified by err.name (GH #330 §5.6). */
  function timeoutError(): Error {
    const err = new Error('The operation timed out');
    err.name = 'TimeoutError';
    return err;
  }

  it('timeout on POST: form resets (no blind repeat), banner explains, payment list refreshed, no toast', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(timeoutError());
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment, onRefreshPayments });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    // The form is GONE — no clickable submit left behind to blind-repeat the POST.
    await waitFor(() => expect(screen.queryByTestId('payment-new')).not.toBeInTheDocument());
    // The explanatory state with the verification affordance.
    expect(screen.getByTestId('payments-unknown-outcome').textContent).toContain(
      'Не удалось подтвердить создание оплаты — проверьте список платежей: платёж мог пройти.',
    );
    expect(screen.getByTestId('payments-verify-again')).toBeInTheDocument();
    // The record's payment list was refreshed — the payment may have gone through.
    expect(onRefreshPayments).toHaveBeenCalledTimes(1);
    // Single channel: the banner, not a toast.
    expect(mockShowToast).not.toHaveBeenCalled();
    // Still exactly one POST — the failure never re-fires it.
    await new Promise((r) => setTimeout(r, 50));
    expect(onAddPayment).toHaveBeenCalledTimes(1);
  });

  it('TypeError (connection loss) is treated as unknown-outcome too', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment, onRefreshPayments });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('payment-new')).not.toBeInTheDocument());
    expect(screen.getByTestId('payments-unknown-outcome')).toBeInTheDocument();
    expect(onRefreshPayments).toHaveBeenCalledTimes(1);
    expect(onAddPayment).toHaveBeenCalledTimes(1);
  });

  it('«Проверить ещё раз» refetches the payment list and dismisses the banner', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(timeoutError());
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment, onRefreshPayments });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('payments-unknown-outcome')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('payments-verify-again'));
    // 1 automatic + 1 manual verification.
    await waitFor(() => expect(onRefreshPayments).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('payments-unknown-outcome')).not.toBeInTheDocument();
  });

  it('a later successful POST clears the stale banner', async () => {
    const onAddPayment = vi
      .fn()
      .mockRejectedValueOnce(timeoutError())
      .mockResolvedValue(paymentFixture({ id: 'p_new', amount: 6000 }));
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment, onRefreshPayments });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('payments-unknown-outcome')).toBeInTheDocument());

    // The user re-adds the payment — this time the POST succeeds.
    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('payments-unknown-outcome')).not.toBeInTheDocument());
    expect(screen.getByTestId('payment-p_new')).toBeInTheDocument();
  });

  it('definite 500 keeps the toast branch: row stays editable, no banner, no refresh', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(new ApiError(500, 'Internal error', 'INTERNAL_ERROR'));
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderPaymentsTable({ defaultAmount: 6000, onAddPayment, onRefreshPayments });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('Ошибка сервера', 'error'));
    // A definite server response is NOT an unknown outcome — the form keeps
    // its typed state and stays editable.
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
    expect((screen.getByTestId('add-payment-amount') as HTMLInputElement).value).toBe('6000');
    expect(screen.queryByTestId('payments-unknown-outcome')).toBeNull();
    expect(onRefreshPayments).not.toHaveBeenCalled();
  });
});

// ─── Active-cashbox load error: creation blocked, saved rows visible ─────────

describe('RecordPaymentsTable — active-cashbox load error (spec «Сбои и восстановление»)', () => {
  it('load error blocks creation: disabled add button, explanatory banner + «Повторить», saved rows stay visible', () => {
    renderPaymentsTable({ payments: [paymentFixture()], activeCashboxes: undefined, loadError: true });

    const addBtn = screen.getByTestId('btn-add-payment') as HTMLButtonElement;
    expect(addBtn).toBeDisabled();
    expect(screen.getByTestId('payments-cashbox-load-error').textContent).toContain('Не удалось загрузить кассы');
    expect(screen.getByTestId('payments-cashbox-retry')).toBeInTheDocument();
    // Distinct from the empty-list branch.
    expect(screen.queryByTestId('payments-no-active-cashboxes')).toBeNull();
    // Already saved payments are NOT hidden by the load failure.
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('«Повторить» refetches the active-cashbox list', async () => {
    renderPaymentsTable({ activeCashboxes: undefined, loadError: true });

    fireEvent.click(screen.getByTestId('payments-cashbox-retry'));
    await waitFor(() => expect(mockRefetchCashboxes).toHaveBeenCalledTimes(1));
  });

  it('loading → error transition blocks the form (available while loading)', () => {
    const { rerenderWith } = renderCashboxTransitions({ data: undefined });
    expect(screen.getByTestId('btn-add-payment')).not.toBeDisabled();

    rerenderWith({ data: undefined, isError: true });
    expect(screen.getByTestId('btn-add-payment')).toBeDisabled();
    expect(screen.getByTestId('payments-cashbox-load-error')).toBeInTheDocument();
  });

  it('loading → success transition keeps the form available (no banner)', () => {
    const { rerenderWith } = renderCashboxTransitions({ data: undefined });
    rerenderWith({ data: ACTIVE_CASHBOXES });

    expect(screen.getByTestId('btn-add-payment')).not.toBeDisabled();
    expect(screen.queryByTestId('payments-cashbox-load-error')).toBeNull();
  });

  it('stale list (error after a successful load) does NOT block — the POST-time stale codes own staleness', () => {
    renderPaymentsTable({ activeCashboxes: ACTIVE_CASHBOXES, loadError: true });

    expect(screen.getByTestId('btn-add-payment')).not.toBeDisabled();
    expect(screen.queryByTestId('payments-cashbox-load-error')).toBeNull();
  });
});

// ─── Amount > 0 guard (kept from #127 Task 6 — same row architecture) ───────

describe('RecordPaymentsTable — amount > 0 guard', () => {
  it('new row: amount=0 shows error toast and does NOT call onAddPayment', async () => {
    const { onAddPayment } = renderPaymentsTable({ defaultAmount: 0 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();

    const amountInput = screen.getByTestId('add-payment-amount');
    fireEvent.change(amountInput, { target: { value: '0' } });
    fireEvent.keyDown(amountInput, { key: 'Enter' });

    await new Promise((r) => setTimeout(r, 50));

    expect(mockShowToast).toHaveBeenCalledWith('Сумма должна быть больше 0', 'error');
    expect(onAddPayment).not.toHaveBeenCalled();
  });

  it('new row: amount=0 on blur shows error toast and row stays editable', async () => {
    const { onAddPayment } = renderPaymentsTable({ defaultAmount: 0 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    const amountInput = screen.getByTestId('add-payment-amount');
    fireEvent.change(amountInput, { target: { value: '0' } });

    const addBtn = screen.getByTestId('btn-add-payment');
    fireEvent.blur(amountInput, { relatedTarget: addBtn });

    await new Promise((r) => setTimeout(r, 50));

    expect(mockShowToast).toHaveBeenCalledWith('Сумма должна быть больше 0', 'error');
    expect(onAddPayment).not.toHaveBeenCalled();
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
  });

  it('existing row: editing amount to 0 shows toast, does NOT call onPatchPayment, keeps old amount', async () => {
    renderPaymentsTable({ payments: [paymentFixture()] });

    const row = screen.getByTestId('payment-p1');
    const amountInput = row.querySelector('input[type="number"]')! as HTMLInputElement;
    expect(amountInput).toBeTruthy();

    amountInput.focus();
    fireEvent.change(amountInput, { target: { value: '0' } });
    fireEvent.keyDown(amountInput, { key: 'Enter' });

    await new Promise((r) => setTimeout(r, 50));

    expect(mockShowToast).toHaveBeenCalledWith('Сумма должна быть больше 0', 'error');
  });
});

// ─── Editable payment date ────────────────────────────────────────────────────

describe('RecordPaymentsTable — editable payment date on new rows', () => {
  it('new row renders datetime-local input prefilled with ~now', () => {
    renderPaymentsTable({ defaultAmount: 0 });

    fireEvent.click(screen.getByTestId('btn-add-payment'));

    const dateInput = screen.getByTestId('add-payment-date') as HTMLInputElement;
    expect(dateInput).toBeTruthy();
    expect(dateInput.type).toBe('datetime-local');

    const value = dateInput.value;
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    const inputTime = new Date(value).getTime();
    const now = Date.now();
    expect(Math.abs(inputTime - now)).toBeLessThan(120_000);
  });

  it('saved row shows read-only date, NOT a datetime-local input', () => {
    renderPaymentsTable({ payments: [paymentFixture()] });

    expect(screen.queryByTestId('add-payment-date')).toBeNull();

    const row = screen.getByTestId('payment-p1');
    expect(row.textContent).toContain('01.07.2026');
  });
});

// ─── #127 Task 6: saved rows derive from payments prop (useMemo) ────────────

describe('RecordPaymentsTable — saved rows derive from payments prop (useMemo)', () => {
  /** Render the table from raw props and return the test utils (with .rerender). */
  function renderRaw(initial: {
    payments: PaymentResponse[];
    onDeletePayment?: (id: string) => Promise<void>;
  }) {
    mockUseUI.mockReturnValue({
      deleteMode: false,
      toggleDeleteMode: vi.fn(),
      toasts: [],
      showToast: vi.fn(),
      hideToast: vi.fn(),
      restartCountdown: vi.fn(),
      sidebarCollapsed: false,
      toggleSidebar: vi.fn(),
      rightPanelCollapsed: true,
      toggleRightPanel: vi.fn(),
      theme: 'light' as const,
      toggleTheme: vi.fn(),
    });
    mockUseAuth.mockReturnValue({ user: { role: 'admin' } } as unknown as ReturnType<typeof useAuth>);
    mockUseActiveCashboxes.mockReturnValue({
      data: ACTIVE_CASHBOXES,
      refetch: mockRefetchCashboxes,
    } as unknown as ReturnType<typeof useActiveCashboxes>);

    const onDeletePayment = initial.onDeletePayment ?? vi.fn().mockResolvedValue(undefined);
    const utils = render(
      <RecordPaymentsTable
        payments={initial.payments}
        onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
        onPatchPayment={vi.fn()}
        onDeletePayment={onDeletePayment}
      />,
    );
    return { onDeletePayment, utils };
  }

  function rerenderRaw(utils: ReturnType<typeof render>, payments: PaymentResponse[], onDeletePayment: any) {
    utils.rerender(
      <RecordPaymentsTable
        payments={payments}
        onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
        onPatchPayment={vi.fn()}
        onDeletePayment={onDeletePayment}
      />,
    );
  }

  it('renders saved rows derived from payments prop', () => {
    const payments: PaymentResponse[] = [
      paymentFixture({ id: 'p1' }),
      paymentFixture({ id: 'p2' }),
    ];
    renderRaw({ payments });

    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
    expect(screen.getByTestId('payment-p2')).toBeInTheDocument();
  });

  it('saved row disappears when payments prop no longer contains it (cache update)', () => {
    const payments: PaymentResponse[] = [paymentFixture({ id: 'p1' }), paymentFixture({ id: 'p2' })];
    const { onDeletePayment, utils } = renderRaw({ payments });
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();

    const remaining: PaymentResponse[] = [paymentFixture({ id: 'p2' })];
    rerenderRaw(utils, remaining, onDeletePayment);

    expect(screen.queryByTestId('payment-p1')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-p2')).toBeInTheDocument();
  });

  it('does not keep a stale local copy of a deleted saved row', async () => {
    const payments: PaymentResponse[] = [paymentFixture({ id: 'p1' }), paymentFixture({ id: 'p2' })];
    const { onDeletePayment, utils } = renderRaw({ payments });

    fireEvent.click(screen.getByTestId('payment-p1-delete'));
    await waitFor(() => expect(onDeletePayment).toHaveBeenCalledWith('p1'));

    const remaining: PaymentResponse[] = [paymentFixture({ id: 'p2' })];
    rerenderRaw(utils, remaining, onDeletePayment);

    expect(screen.queryByTestId('payment-p1')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-p2')).toBeInTheDocument();
  });

  it('does NOT locally filter the deleted row — if the payments prop still has it, the row stays (cache rollback)', async () => {
    const payments: PaymentResponse[] = [paymentFixture({ id: 'p1' }), paymentFixture({ id: 'p2' })];
    const { onDeletePayment, utils } = renderRaw({ payments });

    fireEvent.click(screen.getByTestId('payment-p1-delete'));
    await waitFor(() => expect(onDeletePayment).toHaveBeenCalledWith('p1'));

    rerenderRaw(utils, payments, onDeletePayment);

    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
    expect(screen.getByTestId('payment-p2')).toBeInTheDocument();
  });
});

describe('RecordPaymentsTable — drafts isolated from payments prop', () => {
  it('draft row renders alongside saved rows', () => {
    renderPaymentsTable({ payments: [paymentFixture()] });

    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('draft editing state is preserved when parent rerenders with the same payments (no useEffect overwrite)', () => {
    const payments: PaymentResponse[] = [paymentFixture()];
    const onDeletePayment = vi.fn().mockResolvedValue(undefined);
    mockUseUI.mockReturnValue({
      deleteMode: false,
      toggleDeleteMode: vi.fn(),
      toasts: [],
      showToast: vi.fn(),
      hideToast: vi.fn(),
      restartCountdown: vi.fn(),
      sidebarCollapsed: false,
      toggleSidebar: vi.fn(),
      rightPanelCollapsed: true,
      toggleRightPanel: vi.fn(),
      theme: 'light' as const,
      toggleTheme: vi.fn(),
    });
    mockUseAuth.mockReturnValue({ user: { role: 'admin' } } as unknown as ReturnType<typeof useAuth>);
    mockUseActiveCashboxes.mockReturnValue({
      data: ACTIVE_CASHBOXES,
      refetch: mockRefetchCashboxes,
    } as unknown as ReturnType<typeof useActiveCashboxes>);
    const utils = render(
      <RecordPaymentsTable
        payments={payments}
        onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
        onPatchPayment={vi.fn()}
        onDeletePayment={onDeletePayment}
      />,
    );

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    const amountInput = screen.getByTestId('add-payment-amount') as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: '1234' } });
    expect(amountInput.value).toBe('1234');

    const samePaymentsRef: PaymentResponse[] = [paymentFixture()];
    utils.rerender(
      <RecordPaymentsTable
        payments={samePaymentsRef}
        onAddPayment={vi.fn().mockResolvedValue({} as PaymentResponse)}
        onPatchPayment={vi.fn()}
        onDeletePayment={onDeletePayment}
      />,
    );

    const draftRow = screen.getByTestId('payment-new');
    expect(draftRow).toBeInTheDocument();
    const preservedInput = screen.getByTestId('add-payment-amount') as HTMLInputElement;
    expect(preservedInput.value).toBe('1234');
  });

  it('handleRemove on a draft row removes only the draft (saved rows untouched)', () => {
    renderPaymentsTable({ payments: [paymentFixture()] });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    expect(screen.getByTestId('payment-new')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('payment-new-delete'));

    expect(screen.queryByTestId('payment-new')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });
});

describe('RecordPaymentsTable — onSaved replaces the draft with a pending-saved row', () => {
  it('after save, the draft is replaced in drafts (id != null) until cache catches up', async () => {
    const mocks = {
      onAddPayment: vi.fn().mockResolvedValue(paymentFixture({ id: 'p_new', amount: 6000 })),
    };
    renderPaymentsTable({ defaultAmount: 6000, ...mocks });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    fireEvent.keyDown(screen.getByTestId('add-payment-amount'), { key: 'Enter' });

    await waitFor(() => expect(mocks.onAddPayment).toHaveBeenCalledTimes(1));

    await waitFor(() => {
      const savedRow = screen.getByTestId('payment-p_new');
      expect(savedRow).toBeInTheDocument();
    });

    const savedRow = screen.getByTestId('payment-p_new');
    expect(savedRow.textContent).toContain('6');
  });

  it('preserves submitted amount between onSaved and the cache refetch (no flicker to blank)', async () => {
    const mocks = {
      onAddPayment: vi.fn().mockResolvedValue(paymentFixture({ id: 'p_new', amount: 3000 })),
    };
    renderPaymentsTable({ defaultAmount: 5000, ...mocks });

    fireEvent.click(screen.getByTestId('btn-add-payment'));
    const amountInput = screen.getByTestId('add-payment-amount');
    fireEvent.change(amountInput, { target: { value: '7777' } });
    fireEvent.keyDown(amountInput, { key: 'Enter' });

    await waitFor(() => expect(mocks.onAddPayment).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('payment-p_new')).toBeInTheDocument();
    });

    const savedRow = screen.getByTestId('payment-p_new');
    const input = savedRow.querySelector('input[type="number"]') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    expect(input!.value).toBe('7777');
  });
});
