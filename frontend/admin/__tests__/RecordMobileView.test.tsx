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
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import type { PaymentResponse, RecordResponse } from '@memo/api-client';

// ─── Mock battery (file-scoped; repo pattern — hook modules are mocked) ─────

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: vi.fn(() => ({
    invalidateQueries: vi.fn(),
    setQueryData: vi.fn(),
    fetchQuery: vi.fn(),
  })),
}));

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
}

function renderMobileView(opts: RenderOpts = {}) {
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast: vi.fn(),
    hideToast: vi.fn(),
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
  const addPayment = vi.fn().mockResolvedValue(paymentFixture());
  mockUseRecordMutations.mockReturnValue({
    updateRecord: vi.fn().mockResolvedValue(undefined),
    addVisit: vi.fn().mockResolvedValue(undefined),
    patchVisit: vi.fn().mockResolvedValue(undefined),
    addPayment,
    deleteVisitDeferred: vi.fn().mockResolvedValue(undefined),
    deletePaymentDeferred: vi.fn().mockResolvedValue(undefined),
    convertAnonymousVisit: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useRecordMutations>);
  mockUseActiveCashboxes.mockReturnValue({
    data: ACTIVE_CASHBOXES,
    refetch: vi.fn(),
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

  return { addPayment };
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
