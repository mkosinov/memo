import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Cashbox, PaginatedResponse } from '@memo/api-client';

// ─── Mock data (GH #850 — the three seeded cashboxes + an archived one) ─────

const mockCashbox1: Cashbox = {
  id: 'cb-cash',
  name: 'Наличные',
  commission_kind: 'percent',
  commission_basis_points: 0,
  commission_fixed_kopecks: null,
  is_active: true,
  balance_kopecks: 0,
  operations_count: 0,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

const mockCashbox2: Cashbox = {
  id: 'cb-card',
  name: 'Карта',
  commission_kind: 'percent',
  commission_basis_points: 250,
  commission_fixed_kopecks: null,
  is_active: true,
  balance_kopecks: 97597,
  operations_count: 3,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

const mockCashbox3: Cashbox = {
  id: 'cb-fixed',
  name: 'Терминал',
  commission_kind: 'fixed',
  commission_basis_points: 0,
  commission_fixed_kopecks: 3000,
  is_active: true,
  balance_kopecks: 0,
  operations_count: 0,
  created_at: '2024-02-01T00:00:00Z',
  updated_at: '2024-02-01T00:00:00Z',
};

const mockCashbox4: Cashbox = {
  id: 'cb-archived',
  name: 'Старая касса',
  commission_kind: 'percent',
  commission_basis_points: 500,
  commission_fixed_kopecks: null,
  is_active: false,
  balance_kopecks: 12000,
  operations_count: 7,
  created_at: '2024-03-01T00:00:00Z',
  updated_at: '2024-03-01T00:00:00Z',
};

const TEST_CASHBOXES: Cashbox[] = [mockCashbox1, mockCashbox2, mockCashbox3, mockCashbox4];

// ─── Mocks ──────────────────────────────────────────────────────────────────

// Per-hook spies so tests can assert which mutation the table calls
// (archive ≠ restore — dedicated hooks, the #207 family contract; the
// Task 7.3 modal routes create/patch through their own hooks).
const mockArchiveMutateAsync = vi.fn().mockResolvedValue({});
const mockRestoreMutateAsync = vi.fn().mockResolvedValue({});
const mockCreateMutateAsync = vi.fn().mockResolvedValue({});
const mockPatchMutateAsync = vi.fn().mockResolvedValue({});
const mockShowToast = vi.fn();

// Shared so tests can assert invalidation (['cashboxes'] prefix — the
// directory AND the Task 8 history keys nested under it).
const mockInvalidateQueries = vi.fn().mockResolvedValue(undefined);

// Only useQueryClient is mocked (invalidate spy). useQuery/QueryClientProvider
// stay REAL: the table renders inside the real CashboxesProvider, and the
// server-pagination wiring is asserted through the getCashboxes spy
// (MaterialsTable precedent).
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQueryClient: vi.fn(() => ({
      invalidateQueries: mockInvalidateQueries,
    })),
  };
});

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return { ...actual, getCashboxes: vi.fn() };
});

vi.mock('@/hooks/useCashboxesMutations', () => ({
  useArchiveCashbox: () => ({ mutateAsync: mockArchiveMutateAsync, isPending: false }),
  useRestoreCashbox: () => ({ mutateAsync: mockRestoreMutateAsync, isPending: false }),
  useCreateCashbox: () => ({ mutateAsync: mockCreateMutateAsync, isPending: false }),
  usePatchCashbox: () => ({ mutateAsync: mockPatchMutateAsync, isPending: false }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({
    showToast: mockShowToast,
    deleteMode: false,
    toasts: [],
  }),
}));

// CashboxesTable gates create/archive/restore on can() from AuthContext —
// unit tests mock the context module (ServicesTable precedent).
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from '@/contexts/AuthContext';
import { getCashboxes, ApiError } from '@memo/api-client';
import { CashboxesTable } from '../app/(main)/cashboxes/components/CashboxesTable';
import { CashboxesProvider } from '@/contexts/CashboxesContext';

const mockUseAuth = vi.mocked(useAuth);
const mockGetCashboxes = vi.mocked(getCashboxes);

/** Admin holds '*' (everything visible); a read-only role hides write affordances. */
function mockAuthFor(permissions: string[]) {
  mockUseAuth.mockReturnValue({
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
    permissions,
    master: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn((p: string) => permissions.includes('*') || permissions.includes(p)),
    refresh: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>);
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function setupEnvelope(overrides: Partial<PaginatedResponse<Cashbox>> = {}) {
  mockGetCashboxes.mockResolvedValue({
    items: TEST_CASHBOXES,
    total: TEST_CASHBOXES.length,
    page: 1,
    per_page: 10,
    ...overrides,
  });
}

/** Real CashboxesProvider (uncontrolled — the unit-test shape) + real QueryClient. */
function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CashboxesProvider>
        <CashboxesTable />
      </CashboxesProvider>
    </QueryClientProvider>,
  );
}

/** Render and wait for the server page to load. */
async function renderLoaded() {
  const view = renderTable();
  await screen.findByText('Наличные');
  return view;
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('CashboxesTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthFor(['*']);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Rows / columns ───────────────────────────────────────────────────

  it('renders cashbox names from the server page', async () => {
    setupEnvelope();
    await renderLoaded();

    expect(screen.getByText('Наличные')).toBeInTheDocument();
    expect(screen.getByText('Карта')).toBeInTheDocument();
    expect(screen.getByText('Терминал')).toBeInTheDocument();
    expect(screen.getByText('Старая касса')).toBeInTheDocument();
  });

  it('renders headers Название/Комиссия/Статус/Баланс/Операции', async () => {
    setupEnvelope();
    const { container } = await renderLoaded();
    const thead = container.querySelector('thead')!;
    for (const label of ['Название', 'Комиссия', 'Статус', 'Баланс', 'Операции']) {
      expect(thead.textContent).toContain(label);
    }
  });

  it('renders commission per kind — zero percent «Без комиссии», 250 bp «2,50%», fixed «30,00 ₽»', async () => {
    setupEnvelope();
    await renderLoaded();

    expect(screen.getByText('Без комиссии')).toBeInTheDocument(); // Наличные
    expect(screen.getByText('2,50%')).toBeInTheDocument(); // Карта (250 bp)
    expect(screen.getByText('30,00 ₽')).toBeInTheDocument(); // Терминал (fixed)
  });

  it('renders balance with two decimals and ₽ (97597 → «975,97 ₽»)', async () => {
    setupEnvelope();
    await renderLoaded();

    expect(screen.getByText('975,97 ₽')).toBeInTheDocument();
    // Zero balance renders «0,00 ₽» literally (spec: нулевой баланс = 0,00 ₽)
    // — two rows carry balance 0 (Наличные + Терминал).
    expect(screen.getAllByText('0,00 ₽').length).toBe(2);
  });

  it('renders operations counts literally, 0 included', async () => {
    setupEnvelope();
    await renderLoaded();

    const rowOf = (name: string) => screen.getByText(name).closest('tr')!;
    expect(rowOf('Карта')).toHaveTextContent('3');
    expect(rowOf('Наличные')).toHaveTextContent('0');
  });

  it('renders a per-row «История» link into the cashbox ledger page (Task 8)', async () => {
    setupEnvelope();
    await renderLoaded();

    const link = screen.getByTestId('cashbox-history-link-cb-card');
    expect(link).toHaveAttribute('href', '/cashboxes/cb-card');
    expect(link).toHaveTextContent('История');
    // One per row (the actionCellExtra seam, the Locations Карта precedent).
    expect(screen.getAllByTestId(/^cashbox-history-link-/).length).toBe(TEST_CASHBOXES.length);
  });

  it('renders status badges — active chip + archive pill for the archived row', async () => {
    setupEnvelope();
    const { container } = await renderLoaded();

    const rowOf = (name: string) => screen.getByText(name).closest('tr')!;
    expect(rowOf('Наличные').querySelector('[data-testid="cashbox-active-badge"]')).toBeTruthy();
    expect(rowOf('Старая касса').querySelector('[data-testid="archived-badge"]')).toBeTruthy();
    expect(rowOf('Старая касса').querySelector('[data-testid="cashbox-active-badge"]')).toBeNull();

    // Exactly one archive pill on the page (scoped to tbody).
    const tbody = container.querySelector('tbody')!;
    expect(tbody.querySelectorAll('[data-testid="archived-badge"]').length).toBe(1);
  });

  // ─── Server fetch params (#205 §5.2 wiring) ────────────────────────────

  it('initial fetch sends page/per_page/status with NO sort/q params (fixed backend order)', async () => {
    setupEnvelope();
    await renderLoaded();

    expect(mockGetCashboxes).toHaveBeenCalledTimes(1);
    expect(mockGetCashboxes).toHaveBeenCalledWith({ page: 1, per_page: 10, status: 'active' });
    expect(mockGetCashboxes.mock.calls[0][0]).not.toHaveProperty('sort_by');
    expect(mockGetCashboxes.mock.calls[0][0]).not.toHaveProperty('q');
  });

  it('status filter change refetches with the new server status param', async () => {
    setupEnvelope();
    await renderLoaded();

    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'archived' } });

    await waitFor(() => {
      expect(mockGetCashboxes).toHaveBeenCalledWith({ page: 1, per_page: 10, status: 'archived' });
    });
  });

  it('status filter «Все» refetches with status=all', async () => {
    setupEnvelope();
    await renderLoaded();

    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });

    await waitFor(() => {
      expect(mockGetCashboxes).toHaveBeenCalledWith({ page: 1, per_page: 10, status: 'all' });
    });
  });

  it('pager renders numbered pages from server total and a page click refetches', async () => {
    setupEnvelope({ total: 42 });
    await renderLoaded();

    expect(screen.getByText('42 всего')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2' }));

    await waitFor(() => {
      expect(mockGetCashboxes).toHaveBeenCalledWith({ page: 2, per_page: 10, status: 'active' });
    });
  });

  it('page-size select refetches page 1 with the new per_page', async () => {
    setupEnvelope({ total: 42 });
    await renderLoaded();

    fireEvent.change(screen.getByTestId('page-size-select'), { target: { value: '20' } });

    await waitFor(() => {
      expect(mockGetCashboxes).toHaveBeenCalledWith({ page: 1, per_page: 20, status: 'active' });
    });
  });

  // ─── Empty / loading / error states (spec «Сбои и восстановление») ─────

  it('shows the cashboxes empty state when the server page is empty', async () => {
    setupEnvelope({ items: [], total: 0 });
    renderTable();

    expect(await screen.findByText('Нет касс')).toBeInTheDocument();
  });

  it('shows the 10-row skeleton while loading', async () => {
    mockGetCashboxes.mockReturnValue(new Promise<PaginatedResponse<Cashbox>>(() => {}));
    const { container } = renderTable();

    await waitFor(() => {
      expect(container.querySelectorAll('tbody tr').length).toBe(10);
    });
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  });

  it('shows the load-error state with a working retry (spec: ошибка загрузки — повтор)', async () => {
    mockGetCashboxes.mockRejectedValue(new Error('network down'));
    renderTable();

    // The unified error row: title + message + «Повторить».
    expect(await screen.findByTestId('error-state')).toBeInTheDocument();
    expect(screen.getByText(/Ошибка загрузки/)).toBeInTheDocument();
    expect(screen.getByText('network down')).toBeInTheDocument();
    expect(mockGetCashboxes).toHaveBeenCalledTimes(1);

    // Retry: the next attempt succeeds → rows land.
    mockGetCashboxes.mockResolvedValue({
      items: TEST_CASHBOXES,
      total: TEST_CASHBOXES.length,
      page: 1,
      per_page: 10,
    });
    fireEvent.click(screen.getByText('Повторить'));

    await screen.findByText('Наличные');
    expect(screen.queryByTestId('error-state')).not.toBeInTheDocument();
  });

  // ─── Archive / Restore (ServicesTable ~98-110 contract) ────────────────

  it('calls archiveCashbox when «В архив» is clicked on an active cashbox', async () => {
    mockArchiveMutateAsync.mockResolvedValue({});
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getAllByLabelText(/Действия/)[0]);
    fireEvent.click(screen.getByText('В архив'));

    await waitFor(() => expect(mockArchiveMutateAsync).toHaveBeenCalledWith('cb-cash'));
    expect(mockRestoreMutateAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('Касса в архиве'));
  });

  it('calls restoreCashbox when «Восстановить» is clicked on an archived cashbox', async () => {
    mockRestoreMutateAsync.mockResolvedValue({});
    setupEnvelope();
    await renderLoaded();

    // Row 4 = «Старая касса» (is_active false) in TEST_CASHBOXES order.
    fireEvent.click(screen.getAllByLabelText(/Действия/)[3]);
    fireEvent.click(screen.getByText('Восстановить'));

    await waitFor(() => expect(mockRestoreMutateAsync).toHaveBeenCalledWith('cb-archived'));
    expect(mockArchiveMutateAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('Касса восстановлена'));
  });

  it('a failed archive keeps the row and surfaces the error toast', async () => {
    // Restore name conflict (spec: 409 CASHBOX_NAME_CONFLICT — an unknown
    // code → parseApiError passes the backend message through).
    mockArchiveMutateAsync.mockRejectedValue(
      new ApiError(409, 'Касса с таким названием уже есть', 'CASHBOX_NAME_CONFLICT'),
    );
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getAllByLabelText(/Действия/)[0]);
    fireEvent.click(screen.getByText('В архив'));

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Касса с таким названием уже есть', 'error'),
    );
    expect(screen.getByText('Наличные')).toBeInTheDocument();
  });

  // ─── Write gating (cashboxes:write) ────────────────────────────────────

  it('hides the create button without cashboxes:write (row actions stay — the services parity; backend enforces)', async () => {
    mockAuthFor(['cashboxes:read']);
    setupEnvelope();
    await renderLoaded();

    expect(screen.queryByText('+ Создать кассу')).not.toBeInTheDocument();
    expect(screen.getByText('Наличные')).toBeInTheDocument();
    expect(screen.getAllByLabelText(/Действия/).length).toBe(TEST_CASHBOXES.length);
  });

  // ─── Create/Edit modal wiring (Task 7.3) ───────────────────────────────

  it('create button opens the create modal (Task 7.3 wiring)', async () => {
    setupEnvelope();
    await renderLoaded();

    const createButton = screen.getByText('+ Создать кассу').closest('button')!;
    expect(createButton).not.toBeDisabled();
    fireEvent.click(createButton);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Новая касса')).toBeInTheDocument();
  });

  it('create submit routes through useCreateCashbox with the typed payload, then toasts and closes', async () => {
    mockCreateMutateAsync.mockResolvedValue({});
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getByText('+ Создать кассу'));
    await screen.findByRole('dialog');

    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'Касса у окна' } });
    fireEvent.change(screen.getByLabelText('Ставка, %'), { target: { value: '2,50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(mockCreateMutateAsync).toHaveBeenCalledWith({
        name: 'Касса у окна',
        commission_kind: 'percent',
        commission_basis_points: 250,
      }),
    );
    expect(mockShowToast).toHaveBeenCalledWith('Касса создана');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a create 409 keeps the modal open with the inline error (no toast, input preserved)', async () => {
    mockCreateMutateAsync.mockRejectedValue(
      new ApiError(409, 'Касса с таким названием уже существует', 'CASHBOX_NAME_CONFLICT'),
    );
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getByText('+ Создать кассу'));
    await screen.findByRole('dialog');

    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'Наличные' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByTestId('cashbox-modal-error'),
    ).toHaveTextContent('Касса с таким названием уже существует');
    expect((screen.getByLabelText(/^Название/) as HTMLInputElement).value).toBe('Наличные');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mockShowToast).not.toHaveBeenCalledWith('Касса создана');
  });

  it('row click opens the edit modal prefilled with the row (the services edit pattern)', async () => {
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getByText('Карта'));

    expect(await screen.findByText('Редактировать кассу')).toBeInTheDocument();
    expect((screen.getByLabelText(/^Название/) as HTMLInputElement).value).toBe('Карта');
    expect(screen.getByTestId('cashbox-kind-percent')).toBeChecked();
  });

  it('row click opens nothing without cashboxes:write (read-only list)', async () => {
    mockAuthFor(['cashboxes:read']);
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getByText('Карта'));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('edit submit routes through usePatchCashbox with the row id and the diff, then toasts', async () => {
    mockPatchMutateAsync.mockResolvedValue({});
    setupEnvelope();
    await renderLoaded();

    fireEvent.click(screen.getByText('Карта'));
    await screen.findByText('Редактировать кассу');

    fireEvent.change(screen.getByLabelText(/^Название/), { target: { value: 'Карта курьера' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(mockPatchMutateAsync).toHaveBeenCalledWith({
        id: 'cb-card',
        data: { name: 'Карта курьера' },
      }),
    );
    expect(mockShowToast).toHaveBeenCalledWith('Касса обновлена');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
