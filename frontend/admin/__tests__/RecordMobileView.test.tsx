/**
 * #850 Task 9.2 — RecordMobileView: saved-payment labels + the cashbox form.
 *
 * Label contract (the same read-side idiom as the desktop surfaces):
 *   - a saved row reads `cashbox_name` (built-in / custom alike);
 *   - a legacy payment (both cashbox fields null) renders
 *     «Касса не указана» — the old method map and «Без метода» are gone;
 *   - the payment form (rewired in Task 9.1) posts the ACTIVE cashbox id
 *     through addPayment(amount, cashboxId): the select offers exactly the
 *     active list, prefills the first one, and its empty option reads
 *     «Касса не указана» — the desktop `add-payment-cashbox` twin.
 *
 * Failure safety (spec «Сбои и восстановление», the desktop branch contract
 * of RecordPaymentsTable mirrored onto the mobile form):
 *   - Unknown-outcome POST failure: a transport-level error
 *     (TimeoutError / TypeError — no server response) resets the form
 *     (no blind-repeat POST), refreshes the payment list and shows the
 *     «Проверить ещё раз» verification banner; a definite 4xx/5xx keeps
 *     the toast branch with the form's typed state.
 *   - Active-cashbox load error: creation is blocked (disabled button +
 *     «Не удалось загрузить кассы» + «Повторить» refetch), already saved
 *     payments stay visible; loading → error / loading → success
 *     transitions; a stale list (error after success) does NOT block.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import type { PaymentResponse, RecordResponse } from '@memo/api-client';
import { ApiError } from '@memo/api-client';

// ─── Mock battery (file-scoped; repo pattern — hook modules are mocked) ─────

vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  CertificateDebitForm: () => <div data-testid="certificate-debit-form" />,
  useCertificatePayments: () => ({ data: [] }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: vi.fn(() => ({
    invalidateQueries: vi.fn(),
    setQueryData: vi.fn(),
    fetchQuery: vi.fn(),
  })),
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: vi.fn(() => ({ user: { role: 'master' } })) }));

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

vi.mock('@/hooks/useRecordData', () => ({
  useRecordData: vi.fn(),
}));

vi.mock('@/hooks/useRecordMutations', () => ({
  useRecordMutations: vi.fn(),
}));

vi.mock('@/hooks/useActiveCashboxes', () => ({
  useActiveCashboxes: vi.fn(),
}));

vi.mock('@/hooks/useDeleteRecord', () => ({
  useDeleteRecord: vi.fn(),
}));

vi.mock('@/hooks/useActivities', () => ({
  useActivity: vi.fn(),
}));

vi.mock('@/lib/invalidate', () => ({
  invalidateEntities: vi.fn(),
}));

vi.mock('../app/components/DeleteDialog', () => ({
  DeleteDialog: () => null,
}));

vi.mock('../app/components/modal/ActivityDetailsModal/ClientLabelById', () => ({
  ClientLabelById: () => <span data-testid="client-label">Клиент</span>,
}));

vi.mock('@/app/components/shared/StatusPicker', () => ({
  StatusPicker: () => <span data-testid="status-picker" />,
}));

import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useRecordData } from '@/hooks/useRecordData';
import { useRecordMutations } from '@/hooks/useRecordMutations';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';
import { useDeleteRecord } from '@/hooks/useDeleteRecord';
import { useActivity } from '@/hooks/useActivities';
import { RecordMobileView } from '../app/components/modal/ActivityDetailsModal/RecordMobileView';

const mockUseUI = vi.mocked(useUI);
const mockUseRecordData = vi.mocked(useRecordData);
const mockUseRecordMutations = vi.mocked(useRecordMutations);
const mockUseActiveCashboxes = vi.mocked(useActiveCashboxes);
const mockUseDeleteRecord = vi.mocked(useDeleteRecord);
const mockUseActivity = vi.mocked(useActivity);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const ACTIVE_CASHBOXES = [
  { id: 'cb-active-1', name: 'Основная касса' },
  { id: 'cb-active-2', name: 'Эквайринг' },
];

const BASE_RECORD: RecordResponse = {
  id: 'rec-1',
  activity_id: 'act-1',
  client_id: 'client-1',
  status: 'waiting',
  seats: 1,
  comment: null,
  custom_price: null,
  source: 'staff',
  created_at: '2026-12-20T10:00:00Z',
  updated_at: '2026-12-20T10:00:00Z',
  visits: [
    {
      id: 'vis-1',
      record_id: 'rec-1',
      visitor_id: null,
      price: 1500,
      custom_price: null,
      status: 'waiting',
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:00:00Z',
    },
  ],
};

function paymentFixture(overrides: Partial<PaymentResponse> = {}): PaymentResponse {
  return {
    id: 'p1',
    record_id: 'rec-1',
    amount: 5000,
    method: 'card',
    cashbox_id: 'cb-active-1',
    cashbox_name: 'Основная касса',
    created_at: '2026-12-20T10:00:00',
    updated_at: '2026-12-20T10:00:00',
    ...overrides,
  };
}

// ─── Render helper ───────────────────────────────────────────────────────────

interface RenderOpts {
  payments?: PaymentResponse[];
  /** #850: the useQuery isError flag of useActiveCashboxes (load failure). */
  loadError?: boolean;
  activeCashboxes?: typeof ACTIVE_CASHBOXES | undefined;
  onAddPayment?: (amount: number, cashboxId: string) => Promise<PaymentResponse>;
  onRefreshPayments?: () => Promise<unknown>;
}

function renderMobileView(opts: RenderOpts = {}) {
  const showToast = vi.fn();
  const refetchCashboxes = vi.fn();
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast,
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  });
  mockUseRecordData.mockReturnValue({
    record: BASE_RECORD,
    visitorsMap: new Map(),
    tariffs: [],
    payments: opts.payments ?? [],
  } as unknown as ReturnType<typeof useRecordData>);
  const addPayment = opts.onAddPayment ?? vi.fn().mockResolvedValue(paymentFixture());
  const refreshPayments = opts.onRefreshPayments ?? vi.fn().mockResolvedValue(undefined);
  mockUseRecordMutations.mockReturnValue({
    updateRecord: vi.fn().mockResolvedValue(undefined),
    addVisit: vi.fn().mockResolvedValue(undefined),
    patchVisit: vi.fn().mockResolvedValue(undefined),
    addPayment,
    refreshPayments,
    deleteVisitDeferred: vi.fn().mockResolvedValue(undefined),
    deletePaymentDeferred: vi.fn().mockResolvedValue(undefined),
    convertAnonymousVisit: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useRecordMutations>);
  mockUseActiveCashboxes.mockReturnValue({
    data: 'activeCashboxes' in opts ? opts.activeCashboxes : ACTIVE_CASHBOXES,
    refetch: refetchCashboxes,
    isError: opts.loadError ?? false,
  } as unknown as ReturnType<typeof useActiveCashboxes>);
  mockUseDeleteRecord.mockReturnValue({
    removeRecord: vi.fn().mockResolvedValue(undefined),
    removeRecordResolved: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useDeleteRecord>);
  mockUseActivity.mockReturnValue({ data: undefined } as unknown as ReturnType<typeof useActivity>);

  render(
    <RecordMobileView
      recordId="rec-1"
      activityId="act-1"
      clientId="client-1"
      onBackToRecords={vi.fn()}
      onOpenProfile={vi.fn()}
      historyDepthRef={{ current: 0 }}
      onDeleteRecord={vi.fn()}
    />,
  );

  return { addPayment, refreshPayments, showToast, refetchCashboxes };
}

/**
 * Transition helper (load-error branch): render with a given active-cashbox
 * query state, then re-mock and rerender with the same props to simulate
 * loading → error / loading → success (the desktop helper twin).
 */
type CashboxQueryState = { data?: typeof ACTIVE_CASHBOXES | undefined; isError?: boolean };

function setCashboxQueryState(state: CashboxQueryState) {
  mockUseActiveCashboxes.mockReturnValue({
    data: state.data,
    refetch: vi.fn(),
    isError: state.isError ?? false,
  } as unknown as ReturnType<typeof useActiveCashboxes>);
}

function renderCashboxTransitions(initial: CashboxQueryState) {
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
  mockUseRecordData.mockReturnValue({
    record: BASE_RECORD,
    visitorsMap: new Map(),
    tariffs: [],
    payments: [],
  } as unknown as ReturnType<typeof useRecordData>);
  mockUseRecordMutations.mockReturnValue({
    updateRecord: vi.fn().mockResolvedValue(undefined),
    addVisit: vi.fn().mockResolvedValue(undefined),
    patchVisit: vi.fn().mockResolvedValue(undefined),
    addPayment: vi.fn().mockResolvedValue(paymentFixture()),
    refreshPayments: vi.fn().mockResolvedValue(undefined),
    deleteVisitDeferred: vi.fn().mockResolvedValue(undefined),
    deletePaymentDeferred: vi.fn().mockResolvedValue(undefined),
    convertAnonymousVisit: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useRecordMutations>);
  mockUseDeleteRecord.mockReturnValue({
    removeRecord: vi.fn().mockResolvedValue(undefined),
    removeRecordResolved: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useDeleteRecord>);
  mockUseActivity.mockReturnValue({ data: undefined } as unknown as ReturnType<typeof useActivity>);
  setCashboxQueryState(initial);
  const utils = render(
    <RecordMobileView
      recordId="rec-1"
      activityId="act-1"
      clientId="client-1"
      onBackToRecords={vi.fn()}
      onOpenProfile={vi.fn()}
      historyDepthRef={{ current: 0 }}
      onDeleteRecord={vi.fn()}
    />,
  );
  const rerenderWith = (next: CashboxQueryState) => {
    setCashboxQueryState(next);
    utils.rerender(
      <RecordMobileView
        recordId="rec-1"
        activityId="act-1"
        clientId="client-1"
        onBackToRecords={vi.fn()}
        onOpenProfile={vi.fn()}
        historyDepthRef={{ current: 0 }}
        onDeleteRecord={vi.fn()}
      />,
    );
  };
  return { utils, rerenderWith };
}

/** Open the mobile pay form, type an amount, submit. */
function submitPayment(amount = '700') {
  fireEvent.click(screen.getByTestId('record-mark-paid-btn'));
  fireEvent.change(screen.getByTestId('record-payment-amount'), { target: { value: amount } });
  fireEvent.click(screen.getByTestId('record-payment-submit'));
}

/** A transport-level timeout — classified by err.name (GH #330 §5.6). */
function timeoutError(): Error {
  const err = new Error('The operation timed out');
  err.name = 'TimeoutError';
  return err;
}

beforeEach(() => {
  window.history.pushState({}, '', '/schedule');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

// ─── Saved-row labels: cashbox_name + legacy fallback (#850) ─────────────────

// Each saved row renders «{label} · {date}» in one span — assert on the
// payments section's text content (a per-row test id does not exist here).
function paymentsSectionText(): string {
  return screen.getByTestId('record-payments-section').textContent ?? '';
}

describe('RecordMobileView — saved-payment labels (#850 Task 9.2)', () => {
  it('a saved row shows the real cashbox_name (built-in and custom alike)', () => {
    renderMobileView({
      payments: [
        paymentFixture({ id: 'p-builtin', cashbox_name: 'Основная касса', method: 'card' }),
        paymentFixture({ id: 'p-custom', cashbox_id: 'cb-custom', cashbox_name: 'Кофейня', method: null }),
      ],
    });

    const text = paymentsSectionText();
    expect(text).toContain('Основная касса');
    expect(text).toContain('Кофейня');
  });

  it('a built-in payment shows the cashbox name, not the legacy method label', () => {
    // method 'cash' used to render «Наличные» via PAYMENT_METHOD_LABELS —
    // the same string may only appear now as a real CASHBOX name.
    renderMobileView({
      payments: [paymentFixture({ id: 'p-cash', method: 'cash', cashbox_name: 'Наличные' })],
    });

    expect(paymentsSectionText()).toContain('Наличные');
    expect(paymentsSectionText()).not.toContain('Без метода');
  });

  it('a legacy payment (no cashbox) shows «Касса не указана»', () => {
    renderMobileView({
      payments: [paymentFixture({ id: 'p-legacy', cashbox_id: null, cashbox_name: null })],
    });

    expect(paymentsSectionText()).toContain('Касса не указана');
  });
});

// ─── The payment form: the desktop-twin cashbox select (Task 9.1 rewire) ─────

describe('RecordMobileView — payment form cashbox select (#850)', () => {
  it('the form select offers the active list, prefills the first one, empty option = «Касса не указана»', () => {
    renderMobileView();

    fireEvent.click(screen.getByTestId('record-mark-paid-btn'));

    const select = screen.getByTestId('record-payment-cashbox') as HTMLSelectElement;
    expect(select.value).toBe('cb-active-1');
    const values = Array.from(select.options).map((o) => ({ value: o.value, label: o.label }));
    expect(values).toEqual([
      { value: '', label: 'Касса не указана' },
      { value: 'cb-active-1', label: 'Основная касса' },
      { value: 'cb-active-2', label: 'Эквайринг' },
    ]);
  });

  it('submitting posts the picked cashbox id (never the legacy method)', async () => {
    const { addPayment } = renderMobileView();

    fireEvent.click(screen.getByTestId('record-mark-paid-btn'));
    const amount = screen.getByTestId('record-payment-amount') as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '700' } });
    const select = screen.getByTestId('record-payment-cashbox') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'cb-active-2' } });
    fireEvent.click(screen.getByTestId('record-payment-submit'));

    await waitFor(() =>
      expect(addPayment).toHaveBeenCalledWith(700, 'cb-active-2'),
    );
  });
});

// ─── Unknown-outcome POST failure: timeout / connection loss ─────────────────

describe('RecordMobileView — unknown-outcome POST failure (spec «Сбои и восстановление»)', () => {
  it('timeout on POST: form resets (no blind repeat), banner explains, payment list refreshed, no toast', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(timeoutError());
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderMobileView({ onAddPayment, onRefreshPayments });

    submitPayment();

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    // The form is GONE — no clickable submit left behind to blind-repeat the POST.
    await waitFor(() => expect(screen.queryByTestId('record-payment-submit')).not.toBeInTheDocument());
    // The explanatory state with the verification affordance.
    expect(screen.getByTestId('payments-unknown-outcome').textContent).toContain(
      'Не удалось подтвердить создание оплаты — проверьте список платежей: платёж мог пройти.',
    );
    expect(screen.getByTestId('payments-verify-again')).toBeInTheDocument();
    // The record's payment list was refreshed — the payment may have gone through.
    expect(onRefreshPayments).toHaveBeenCalledTimes(1);
    // Single channel: the banner, not a toast.
    expect(showToast).not.toHaveBeenCalled();
    // Still exactly one POST — the failure never re-fires it.
    await new Promise((r) => setTimeout(r, 50));
    expect(onAddPayment).toHaveBeenCalledTimes(1);
  });

  it('TypeError (connection loss) is treated as unknown-outcome too', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderMobileView({ onAddPayment, onRefreshPayments });

    submitPayment();

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('record-payment-submit')).not.toBeInTheDocument());
    expect(screen.getByTestId('payments-unknown-outcome')).toBeInTheDocument();
    expect(onRefreshPayments).toHaveBeenCalledTimes(1);
    expect(onAddPayment).toHaveBeenCalledTimes(1);
  });

  it('«Проверить ещё раз» refetches the payment list and dismisses the banner', async () => {
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderMobileView({ onAddPayment: vi.fn().mockRejectedValue(timeoutError()), onRefreshPayments });

    submitPayment();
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
      .mockResolvedValue(paymentFixture());
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    renderMobileView({ onAddPayment, onRefreshPayments });

    submitPayment();
    await waitFor(() => expect(screen.getByTestId('payments-unknown-outcome')).toBeInTheDocument());

    // The user re-adds the payment — this time the POST succeeds.
    submitPayment();

    await waitFor(() => expect(onAddPayment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('payments-unknown-outcome')).not.toBeInTheDocument());
  });

  it('definite 500 keeps the toast branch: form stays open with typed state, no banner, no refresh', async () => {
    const onAddPayment = vi.fn().mockRejectedValue(new ApiError(500, 'Internal error', 'INTERNAL_ERROR'));
    const onRefreshPayments = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderMobileView({ onAddPayment, onRefreshPayments });

    submitPayment();

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Ошибка сервера', 'error'));
    // A definite server response is NOT an unknown outcome — the form keeps
    // its typed state and stays open.
    expect(screen.getByTestId('record-payment-submit')).toBeInTheDocument();
    expect((screen.getByTestId('record-payment-amount') as HTMLInputElement).value).toBe('700');
    expect(screen.queryByTestId('payments-unknown-outcome')).toBeNull();
    expect(onRefreshPayments).not.toHaveBeenCalled();
  });
});

// ─── Active-cashbox load error: creation blocked, saved rows visible ─────────

describe('RecordMobileView — active-cashbox load error (spec «Сбои и восстановление»)', () => {
  it('load error blocks creation: disabled button, explanatory banner + «Повторить», saved rows stay visible', () => {
    renderMobileView({
      payments: [paymentFixture()],
      activeCashboxes: undefined,
      loadError: true,
    });

    const markPaid = screen.getByTestId('record-mark-paid-btn') as HTMLButtonElement;
    expect(markPaid).toBeDisabled();
    expect(screen.getByTestId('payments-cashbox-load-error').textContent).toContain('Не удалось загрузить кассы');
    expect(screen.getByTestId('payments-cashbox-retry')).toBeInTheDocument();
    // Already saved payments are NOT hidden by the load failure.
    expect(screen.getByTestId('record-payment-delete-p1')).toBeInTheDocument();
  });

  it('«Повторить» refetches the active-cashbox list', async () => {
    const { refetchCashboxes } = renderMobileView({ activeCashboxes: undefined, loadError: true });

    fireEvent.click(screen.getByTestId('payments-cashbox-retry'));
    await waitFor(() => expect(refetchCashboxes).toHaveBeenCalledTimes(1));
  });

  it('loading → error transition blocks the form (available while loading)', () => {
    const { rerenderWith } = renderCashboxTransitions({ data: undefined });
    expect(screen.getByTestId('record-mark-paid-btn')).not.toBeDisabled();

    rerenderWith({ data: undefined, isError: true });
    expect(screen.getByTestId('record-mark-paid-btn')).toBeDisabled();
    expect(screen.getByTestId('payments-cashbox-load-error')).toBeInTheDocument();
  });

  it('loading → success transition keeps the form available (no banner)', () => {
    const { rerenderWith } = renderCashboxTransitions({ data: undefined });
    rerenderWith({ data: ACTIVE_CASHBOXES });

    expect(screen.getByTestId('record-mark-paid-btn')).not.toBeDisabled();
    expect(screen.queryByTestId('payments-cashbox-load-error')).toBeNull();
  });

  it('stale list (error after a successful load) does NOT block', () => {
    renderMobileView({ activeCashboxes: ACTIVE_CASHBOXES, loadError: true });

    expect(screen.getByTestId('record-mark-paid-btn')).not.toBeDisabled();
    expect(screen.queryByTestId('payments-cashbox-load-error')).toBeNull();
  });
});

it('admin chooses certificate in the same mobile payment form', () => {
  vi.mocked(useAuth).mockReturnValue({ user: { role: 'admin' } } as ReturnType<typeof useAuth>);
  renderMobileView();
  fireEvent.click(screen.getByTestId('record-mark-paid-btn'));
  fireEvent.change(screen.getByTestId('record-payment-cashbox'), { target: { value: '__certificate__' } });
  expect(screen.getByTestId('certificate-debit-form')).toBeInTheDocument();
  expect(screen.queryByTestId('record-payment-submit')).not.toBeInTheDocument();
});

it('renders an anonymous mobile visitor as muted Аноним', () => {
  renderMobileView();
  expect(screen.getByText('Аноним')).toHaveClass('text-ink-light');
});
