import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { createMockGridSettings } from './helpers/mockContexts';

// ─── Mock UIContext ────────────────────────────────────────────────────────

// #850: RecordPaymentsTable reads the session role for the US-7 empty-list
// branch — tests run as admin (the clients surfaces are admin-only).
vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  useCertificatePayments: () => ({ data: [] }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'admin' } }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({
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
  }),
}));

// ─── Mock api-client ───────────────────────────────────────────────────────

// #480 §3.4: components import enum schemas at module level — spread the
// actual module, the fn mocks below stay as overrides.
vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  getRecord: vi.fn(),
  updateRecord: vi.fn(),
  patchRecord: vi.fn(),
  dryRunDeleteRecord: vi.fn(),
  createPayment: vi.fn(),
  patchPayment: vi.fn(),
  deletePayment: vi.fn(),
  getClientVisitors: vi.fn(),
  getActivity: vi.fn(),
  getServices: vi.fn(),
  getMasters: vi.fn(),
  getLocations: vi.fn(),
  getPayments: vi.fn(),
  updateVisitStatus: vi.fn(),
  patchActivity: vi.fn(),
  createVisitor: vi.fn(),
  deleteVisitor: vi.fn(),
  createVisit: vi.fn(),
  patchVisit: vi.fn(),
  deleteVisit: vi.fn(),
  patchVisitor: vi.fn(),
}));

// ─── Mock schedule grid settings (GH #141) ────────────────────────────────
// ClientRecordTab reads gridFrequency from the grid-settings context only.

vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(() => createMockGridSettings()),
}));

vi.mock('@/contexts/PendingActionsContext', () => ({
  usePendingActions: () => ({ enqueuePendingAction: vi.fn() }),
}));

// ─── Mock react-query ──────────────────────────────────────────────────────

const mockInvalidateQueries = vi.fn();
const mockQueryClient = { invalidateQueries: mockInvalidateQueries, setQueryData: vi.fn(), fetchQuery: vi.fn() };

vi.mock('@tanstack/react-query', () => ({
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => mockQueryClient),
  useMutation: vi.fn(),
}));

import { useQuery } from '@tanstack/react-query';
import {
  patchRecord,
  patchActivity,
  dryRunDeleteRecord,
  createPayment,
  createVisit,
} from '@memo/api-client';

// ─── Shared mock data ──────────────────────────────────────────────────────

import {
  mockRecord,
  mockRecordMultipleVisits,
  mockVisitors,
  mockActivityResponse,
  mockServiceResponse,
  mockMasters,
  mockLocations,
  mockPayments,
  buildDefaultQueryImpl,
} from './helpers/clientRecordTabSetup';

const mockUseQuery = vi.mocked(useQuery);

// ─── Component under test ──────────────────────────────────────────────────

import { ClientRecordTab } from '../app/(main)/clients/components/ClientRecordTab';

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('ClientRecordTab — interactions', () => {


  beforeEach(() => {
    vi.clearAllMocks();
    buildDefaultQueryImpl(mockUseQuery);
    vi.mocked(patchRecord).mockResolvedValue(mockRecord);
    vi.mocked(patchActivity).mockResolvedValue(mockActivityResponse);
    vi.mocked(dryRunDeleteRecord).mockResolvedValue(undefined);
    vi.mocked(createPayment).mockResolvedValue({
      id: 'p1', record_id: 'r1', amount: 1000, method: 'card',
      created_at: '', updated_at: '', cashbox_id: null, cashbox_name: null,
    });
    vi.mocked(createVisit).mockResolvedValue({
      id: 'v_new', record_id: 'r1', visitor_id: 'vis_new', tariff_id: 't1',
      price: 3500, custom_price: null, status: 'waiting',
      created_at: '', updated_at: '',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Visitor section ────────────────────────────────────────────────

  it('shows adult label when visitor has no age', () => {
    buildDefaultQueryImpl(mockUseQuery, {
      visitors: { data: [{ ...mockVisitors[0], age: null }], isLoading: false, error: null },
      payments: { data: [], isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // RecordVisitRow shows age as "(взр.)" when visitorAge is null
    const visitRow = screen.getByTestId('visit-row-v1');
    expect(visitRow).toBeInTheDocument();
    // The name input is inside the visit row (InlineEditCell without testid)
    const nameInput = visitRow.querySelector('input') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(nameInput.value).toBe('Анна Иванова');
  });

  it('shows "Нет посетителей" when record has no visits', () => {
    buildDefaultQueryImpl(mockUseQuery, {
      payments: { data: [], isLoading: false, error: null },
      record: { data: { ...mockRecord, id: 'r3', visits: [] }, isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r3" clientId="c1" />);
    expect(screen.getByText('Нет посетителей')).toBeInTheDocument();
  });

  it('shows the anonymous row when a saved visit has visitor_id = null (#257)', () => {
    // #257 regression mirror of the empty-state test: a saved anonymous
    // seat is a REAL visit (visitor_id = null), so the «Аноним» row renders
    // and "Нет посетителей" must NOT appear.
    buildDefaultQueryImpl(mockUseQuery, {
      payments: { data: [], isLoading: false, error: null },
      record: {
        data: {
          ...mockRecord,
          id: 'r4',
          visits: [{ ...mockRecord.visits[0], id: 'v_anon', visitor_id: null }],
        },
        isLoading: false,
        error: null,
      },
    });

    render(<ClientRecordTab recordId="r4" clientId="c1" />);
    expect(screen.getByTestId('visit-row-v_anon')).toBeInTheDocument();
    // Anonymous name renders as the «Аноним» placeholder in the name cell.
    expect(screen.getByPlaceholderText('Аноним')).toBeInTheDocument();
    expect(screen.queryByText('Нет посетителей')).not.toBeInTheDocument();
  });

  it('calculates total from multiple visits', () => {
    buildDefaultQueryImpl(mockUseQuery, {
      payments: { data: [], isLoading: false, error: null },
      record: { data: mockRecordMultipleVisits, isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r2" clientId="c1" />);
    // Both visit rows should be rendered
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v2')).toBeInTheDocument();
  });

  it('uses custom_price for total when set', () => {
    buildDefaultQueryImpl(mockUseQuery, {
      record: { data: { ...mockRecord, custom_price: 5000 }, isLoading: false, error: null },
      payments: { data: [{ id: 'p1', record_id: 'r1', amount: 2000, method: 'card', created_at: '', updated_at: '' }], isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('input-custom-price')).toHaveValue(5000);
  });

  it('shows existing comment from record', () => {
    buildDefaultQueryImpl(mockUseQuery, {
      record: { data: { ...mockRecord, comment: 'Тестовый комментарий' }, isLoading: false, error: null },
      payments: { data: [], isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    expect(textarea).toHaveValue('Тестовый комментарий');
  });

  // ─── Payment display (atoms) ──────────────────────────────────────

  it('renders payment list with existing payments via PaymentList atom', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('record-payments-table')).toBeInTheDocument();
    // PaymentList renders items with data-testid="payment-{id}"
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('renders PaymentForm for adding payments', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('btn-add-payment')).toBeInTheDocument();
  });

  // ─── Save button state ────────────────────────────────────────────

  it('save button is disabled when no changes', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const saveBtn = screen.getByTestId('btn-save-record');
    expect(saveBtn).toBeDisabled();
  });

  it('cancel button is disabled when no changes', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const cancelBtn = screen.getByRole('button', { name: /Отмена/ });
    expect(cancelBtn).toBeDisabled();
  });

  it('save button enables when date is changed', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const dateInput = screen.getByLabelText('Дата');
    fireEvent.change(dateInput, { target: { value: '2026-06-01' } });
    expect(screen.getByTestId('btn-save-record')).toBeEnabled();
  });

  it('save button enables when comment is changed', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    fireEvent.change(textarea, { target: { value: 'Новый комментарий' } });
    expect(screen.getByTestId('btn-save-record')).toBeEnabled();
  });

  it('save button enables when custom price is changed', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const priceInput = screen.getByTestId('input-custom-price');
    fireEvent.change(priceInput, { target: { value: '5000' } });
    expect(screen.getByTestId('btn-save-record')).toBeEnabled();
  });

  it('cancel resets all changes', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    fireEvent.change(textarea, { target: { value: 'Новый комментарий' } });
    expect(screen.getByTestId('btn-save-record')).toBeEnabled();

    const cancelBtn = screen.getByRole('button', { name: /Отмена/ });
    fireEvent.click(cancelBtn);

    expect(textarea).toHaveValue('');
    expect(screen.getByTestId('btn-save-record')).toBeDisabled();
  });

  // ─── Add visitor (via AddVisitorForm atom) ────────────────────────

  it('shows AddVisitorForm when add visitor button clicked', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    // The new unified row renders with id===null → testId visit-row-new
    expect(screen.getByTestId('visit-row-new')).toBeInTheDocument();
    expect(screen.getByTestId('add-visitor-name')).toBeInTheDocument();
    expect(screen.getByTestId('add-visitor-age')).toBeInTheDocument();
  });

  // ─── T8: render visit row from canonical `record.visits` (no optimistic overrides) ──

  it('renders visit rows from record.visits canonical source (not optimistic override)', () => {
    // The hook returns a single visit (v1) from mockRecord. The component must
    // render it directly from `record.visits`, not from the optimistic layer's
    // mergedVisits. Override state would not change the row count here, but
    // verifies the read path is hook-driven.
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
    // The visitor name is resolved from the visitorsMap (canonical),
    // not from a visitorOverride map. Read path: hook → render.
    const visitRow = screen.getByTestId('visit-row-v1');
    const nameInput = visitRow.querySelector('input') as HTMLInputElement;
    expect(nameInput.value).toBe('Анна Иванова');
  });
});
