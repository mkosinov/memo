import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { createMockGridSettings } from './helpers/mockContexts';
import fs from 'fs';
import path from 'path';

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

describe('ClientRecordTab — layout', () => {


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

  // ─── Loading / NotFound ────────────────────────────────────────────────

  it('shows loading state', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    } as any);

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Загрузка...')).toBeInTheDocument();
  });

  it('shows not found state', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    } as any);

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Запись не найдена')).toBeInTheDocument();
  });

  // ─── Date / Time / Service ─────────────────────────────────────────────

  it('renders date input with activity date', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const dateInput = screen.getByLabelText('Дата') as HTMLInputElement;
    expect(dateInput.value).toBe('2026-05-15');
  });

  it('renders time input with activity time', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const timeInput = screen.getByLabelText('Время') as HTMLInputElement;
    expect(timeInput.value).toBe('14:00');
  });

  it('renders service dropdown with current service', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
  });

  it('renders all service options in dropdown', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const triggers = screen.getAllByTestId('combobox-trigger');
    // Triggers: [0]=location, [1]=service, [2]=master
    fireEvent.click(triggers[1]);
    const dropdown = screen.getByTestId('combobox-dropdown');
    expect(dropdown).toHaveTextContent('Не выбрана');
  });

  // ─── Master / Location ─────────────────────────────────────────────────

  it('renders master dropdown with current master', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Середа Ольга')).toBeInTheDocument();
  });

  it('renders location dropdown with current location', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Альпика')).toBeInTheDocument();
  });

  // ─── Visit status (atom-based StatusPicker) ────────────────────────────

  it('renders visit status via StatusPicker atom', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // RecordVisitRow renders StatusPicker — verify the row exists with status picker
    const visitRow = screen.getByTestId('visit-row-v1');
    expect(visitRow.querySelector('[data-testid$="-status-trigger"]')).toBeInTheDocument();
  });

  // ─── Visitors section ─────────────────────────────────────────────────

  it('renders visitors section', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Посетители')).toBeInTheDocument();
  });

  it('renders visitor rows via RecordVisitRow atom', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // RecordVisitRow renders with data-testid="visit-row-{id}"
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
  });

  it('renders visitor name input inside RecordVisitRow', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const visitRow = screen.getByTestId('visit-row-v1');
    const nameInput = visitRow.querySelector('input') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(nameInput.value).toBe('Анна Иванова');
  });

  it('renders tariff select inside RecordVisitRow', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('visit-v1-tariff')).toBeInTheDocument();
  });

  // ─── Payment section (atoms) ──────────────────────────────────────────

  it('renders payment summary', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Оплаты')).toBeInTheDocument();
  });

  it('renders PaymentTotals with correct values', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('payments-total')).toBeInTheDocument();
    // Paid=1500 (from mockPayments), total cost shows in input-custom-price
    expect(screen.getAllByText('1 500 ₽').length).toBeGreaterThan(0);
  });

  it('shows total cost in custom-price input', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const customPriceInput = screen.getByTestId('input-custom-price');
    expect(customPriceInput).toHaveValue(3500);
  });

  it('renders PaymentList with existing payments', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('record-payments-table')).toBeInTheDocument();
    expect(screen.getByTestId('payment-p1')).toBeInTheDocument();
  });

  it('renders PaymentForm for adding payments', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('btn-add-payment')).toBeInTheDocument();
  });

  // ─── Comment / Delete / Visitor button ────────────────────────────────

  it('renders comment textarea', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Комментарий')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Добавить комментарий...')).toBeInTheDocument();
  });

  it('renders delete button', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Удалить запись')).toBeInTheDocument();
  });

  it('renders add visitor button', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByTestId('btn-add-visitor')).toBeInTheDocument();
  });

  it('displays activity service name in Combobox', () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
  });

  it('filters service options by search input', () => {
    // Add a second service so a non-matching option exists in the dropdown
    const secondService = { ...mockServiceResponse, id: 's2', title: 'Лепка из глины' };
    buildDefaultQueryImpl(mockUseQuery, {
      services: { data: [mockServiceResponse, secondService], isLoading: false, error: null },
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const triggers = screen.getAllByTestId('combobox-trigger');
    // Triggers: [0]=location, [1]=service, [2]=master
    fireEvent.click(triggers[1]);
    // Fragment of the fixture service title ('Картина маслом', id 's1')
    fireEvent.change(screen.getByTestId('combobox-search'), { target: { value: 'картина' } });
    expect(screen.getByTestId('combobox-option-s1')).toBeInTheDocument();
    expect(screen.queryByTestId('combobox-option-s2')).not.toBeInTheDocument();
  });

  // ─── T8: source file does not import useOptimisticVisitMutation ──────

  it('ClientRecordTab.tsx does not import useOptimisticVisitMutation (T8 remove)', () => {
    const filePath = path.resolve(
      __dirname,
      '../app/(main)/clients/components/ClientRecordTab.tsx',
    );
    const src = fs.readFileSync(filePath, 'utf-8');
    expect(src).not.toMatch(/useOptimisticVisitMutation/);
  });
});
