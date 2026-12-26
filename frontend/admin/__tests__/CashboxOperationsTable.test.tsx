import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Cashbox, CashboxOperation, PaginatedResponse } from '@memo/api-client';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const CASHBOX_ID = 'cb-11111111-1111-1111-1111-111111111111';

// The [id] route param — the page derives the fetch target from it.
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: CASHBOX_ID }),
  usePathname: () => `/cashboxes/${CASHBOX_ID}`,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

// The manual-ops block (header actions) needs the permission + toast contexts —
// module-level mocks, the CashboxesTable.test precedent (admin holds '*').
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn() }),
}));

// Only the endpoints are mocked — the real react-query wiring (keepPreviousData,
// error→retry, cache keys) is exercised through QueryClientProvider.
vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return { ...actual, getCashboxOperations: vi.fn(), getCashboxes: vi.fn() };
});

import { useAuth } from '@/contexts/AuthContext';
import { getCashboxOperations, getCashboxes } from '@memo/api-client';
import CashboxHistoryPage from '../app/(main)/cashboxes/[id]/page';
import { operationBadgeInfo } from '../app/(main)/cashboxes/[id]/components/CashboxOperationsTable';

const mockUseAuth = vi.mocked(useAuth);
const mockGetOps = vi.mocked(getCashboxOperations);
const mockGetCashboxes = vi.mocked(getCashboxes);

/** The history page mounts the admin-only manual-ops block (Task 8 dispatch 2). */
function mockAuthFor(permissions: string[]) {
  mockUseAuth.mockReturnValue({
    can: vi.fn((p: string) => permissions.includes('*') || permissions.includes(p)),
  } as unknown as ReturnType<typeof useAuth>);
}

// ─── Fixtures ───────────────────────────────────────────────────────────────

/** One ledger row with spec-shaped defaults; overrides patch the fields. */
function op(overrides: Partial<CashboxOperation> & { id: string }): CashboxOperation {
  return {
    posted_at: '2026-12-01T10:00:00Z',
    operation_type: 'payment',
    amount_kopecks: 10000,
    balance_after_kopecks: 10000,
    service_id: 'svc-1',
    service_name: 'Стрижка',
    cashbox_name: 'Наличные',
    reason: null,
    actor_id: 'actor-22222222-2222-2222-2222-222222222222',
    payment: { id: 'pay-1', record_id: 'rec-1' },
    ...overrides,
  };
}

function envelope(items: CashboxOperation[], total = items.length): PaginatedResponse<CashboxOperation> {
  return { items, total, page: 1, per_page: 10 };
}

/** The narrowed directory row the page header reads (Task 8 dispatch 2). */
function cashboxRow(overrides: Partial<Cashbox> = {}): Cashbox {
  return {
    id: CASHBOX_ID,
    name: 'Наличные',
    commission_kind: 'percent',
    commission_basis_points: 0,
    commission_fixed_kopecks: null,
    is_active: true,
    balance_kopecks: 97597,
    operations_count: 3,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/** The ledger pages the paged table reads (the header no longer mirrors them). */
function setupLedger(listEnvelopes: Record<number, PaginatedResponse<CashboxOperation>>) {
  mockGetOps.mockImplementation((_id, params = {}) => {
    return Promise.resolve(
      listEnvelopes[params.page ?? 1] ?? {
        items: [],
        total: 0,
        page: params.page ?? 1,
        per_page: params.per_page ?? 10,
      },
    );
  });
}

/** The header query: one row via the ?id= narrowing (status=all). */
function setupCashbox(row: Cashbox | null) {
  mockGetCashboxes.mockResolvedValue({
    items: row ? [row] : [],
    total: row ? 1 : 0,
    page: 1,
    per_page: 20,
  });
}

/** Render the history page inside a real QueryClient (no retries on error). */
function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CashboxHistoryPage />
    </QueryClientProvider>,
  );
}

// NBSP: Intl ru-RU separates the ₽ sign (and thousands groups) with U+00A0.
// Queries pass PLAIN-SPACE strings: this testing-library version's normalizer
// collapses the NBSP in the RENDERED text but does not match an NBSP in the
// expected string (verified live) — the money.test toBe() convention differs
// because it compares raw strings without a normalizer.

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('operationBadgeInfo (operation_type + sign/reason → badge word)', () => {
  it.each([
    ['payment', 10000, null, 'Поступление'],
    ['commission', -2503, null, 'Комиссия'],
    ['reversal', -10000, null, 'Отмена поступления'], // negated receipt → negative
    ['reversal', 2503, null, 'Отмена комиссии'], // negated commission → positive
    ['withdrawal', -9000, 'Выручка дня', 'Снятие'],
    ['adjustment', 50000, 'Начальный остаток', 'Начальный остаток'],
    ['adjustment', -100, 'Инкассация', 'Корректировка'],
  ] as const)('%s %i → «%s»', (type, amount, reason, label) => {
    expect(operationBadgeInfo({ operation_type: type, amount_kopecks: amount, reason })).toEqual(
      expect.objectContaining({ label }),
    );
  });

  it('matches the reason by its prefix (the manual-ops form may append details)', () => {
    expect(
      operationBadgeInfo({
        operation_type: 'adjustment',
        amount_kopecks: 50000,
        reason: 'Начальный остаток: 500,00 ₽',
      }).label,
    ).toBe('Начальный остаток');
  });
});

describe('CashboxOperationsTable (the history page)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthFor(['*']);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Columns / rows ───────────────────────────────────────────────────

  it('renders headers Дата/Тип/Сумма/Остаток после операции/Услуга/Платёж/Причина/Автор', async () => {
    setupLedger({ 1: envelope([op({ id: 'op-1' })]) });
    setupCashbox(cashboxRow());
    const { container } = renderPage();
    await screen.findByText('Стрижка');

    const thead = container.querySelector('thead')!;
    for (const label of [
      'Дата',
      'Тип',
      'Сумма',
      'Остаток после операции',
      'Услуга',
      'Платёж',
      'Причина',
      'Автор',
    ]) {
      expect(thead.textContent).toContain(label);
    }
  });

  it('renders a type badge per row — all seven words distinguishable by text', async () => {
    setupLedger({
      1: envelope([
        op({ id: 'op-payment', operation_type: 'payment', amount_kopecks: 10000 }),
        op({ id: 'op-commission', operation_type: 'commission', amount_kopecks: -2503 }),
        op({ id: 'op-rev-rec', operation_type: 'reversal', amount_kopecks: -10000 }),
        op({ id: 'op-rev-com', operation_type: 'reversal', amount_kopecks: 2503 }),
        op({ id: 'op-withdrawal', operation_type: 'withdrawal', amount_kopecks: -9000, reason: 'Выручка' }),
        op({ id: 'op-initial', operation_type: 'adjustment', amount_kopecks: 50000, reason: 'Начальный остаток' }),
        op({ id: 'op-adjust', operation_type: 'adjustment', amount_kopecks: -100, reason: 'Инкассация' }),
      ]),
    });
    setupCashbox(cashboxRow());
    renderPage();

    // Badge text is asserted INSIDE its row (scoped): «Начальный остаток» and
    // «Корректировка» also appear verbatim in the Причина column, so a page
    // -level text query would be ambiguous.
    const expected: Array<[string, string, string]> = [
      ['op-payment', 'payment', 'Поступление'],
      ['op-commission', 'commission', 'Комиссия'],
      ['op-rev-rec', 'reversal', 'Отмена поступления'],
      ['op-rev-com', 'reversal', 'Отмена комиссии'],
      ['op-withdrawal', 'withdrawal', 'Снятие'],
      ['op-initial', 'adjustment', 'Начальный остаток'],
      ['op-adjust', 'adjustment', 'Корректировка'],
    ];
    await screen.findByTestId('cashbox-operation-row-op-payment');
    for (const [rowId, type, label] of expected) {
      const badge = within(screen.getByTestId(`cashbox-operation-row-${rowId}`)).getByTestId(
        `operation-type-${type}`,
      );
      expect(badge).toHaveTextContent(label);
    }
    // One badge testid per operation_type (the sign/reason variants share it).
    expect(screen.getAllByTestId('operation-type-reversal').length).toBe(2);
    expect(screen.getAllByTestId('operation-type-adjustment').length).toBe(2);
  });

  it('renders signed amounts — negative keeps the minus, positive stays bare', async () => {
    setupLedger({
      1: envelope([
        op({ id: 'op-in', amount_kopecks: 97597, operation_type: 'payment', balance_after_kopecks: 100000 }),
        op({ id: 'op-out', amount_kopecks: -2503, operation_type: 'commission', balance_after_kopecks: 7500 }),
      ]),
    });
    setupCashbox(cashboxRow({ balance_kopecks: 12345 }));
    renderPage();

    expect(await screen.findByText('975,97 ₽')).toBeInTheDocument();
    // The money-out keeps the minus; the receipt stays bare.
    expect(screen.getByText('-25,03 ₽')).toBeInTheDocument();
    // «Остаток после операции» — the server-computed running balance; the
    // header shows its own live balance, so scope the running one to the row.
    const inRow = screen.getByTestId('cashbox-operation-row-op-in');
    expect(within(inRow).getByText('1 000,00 ₽')).toBeInTheDocument();
    expect(screen.getByText('75,00 ₽')).toBeInTheDocument();
  });

  it('renders «Система (миграция)» for actor_id null and the row actor otherwise', async () => {
    setupLedger({
      1: envelope([
        op({ id: 'op-migrated', actor_id: null, posted_at: '2026-01-01T09:00:00Z' }),
        op({ id: 'op-live', actor_id: 'actor-3' }),
      ]),
    });
    setupCashbox(cashboxRow());
    renderPage();

    const migratedRow = (await screen.findByTestId('cashbox-operation-row-op-migrated')).textContent ?? '';
    expect(migratedRow).toContain('Система (миграция)');
    const liveRow = screen.getByTestId('cashbox-operation-row-op-live').textContent ?? '';
    expect(liveRow).toContain('actor-3');
  });

  it('renders the payment link while the payment exists and «—» once it is deleted', async () => {
    setupLedger({
      1: envelope([
        op({ id: 'op-linked', payment: { id: 'pay-1', record_id: 'rec-1' } }),
        op({ id: 'op-orphan', payment: null }),
      ]),
    });
    setupCashbox(cashboxRow());
    renderPage();

    const link = await screen.findByTestId('operation-payment-link');
    expect(link).toHaveAttribute('href', '/records?record=rec-1');
    expect(link).toHaveTextContent('К записи');

    const orphanRow = screen.getByTestId('cashbox-operation-row-op-orphan').textContent ?? '';
    expect(orphanRow).toContain('—');
    expect(orphanRow).not.toContain('К записи');
  });

  it('renders the service snapshot and «—» for the missing service/reason cells', async () => {
    setupLedger({
      1: envelope([
        op({ id: 'op-svc', service_name: 'Массаж', reason: null }),
        op({ id: 'op-manual', service_id: null, service_name: null, reason: 'Выручка дня', operation_type: 'withdrawal', amount_kopecks: -9000, payment: null }),
      ]),
    });
    setupCashbox(cashboxRow());
    renderPage();

    expect(await screen.findByText('Массаж')).toBeInTheDocument();
    const manualRow = screen.getByTestId('cashbox-operation-row-op-manual').textContent ?? '';
    expect(manualRow).toContain('Выручка дня');
    // A manual row has no service snapshot — the cell reads «—», not the name.
    expect(manualRow).not.toContain('Массаж');
    // The payment row carries no reason — the cell reads «—».
    const svcRow = screen.getByTestId('cashbox-operation-row-op-svc').textContent ?? '';
    expect(svcRow).not.toContain('Выручка дня');
  });

  it('keeps the API row order untouched (no client re-sorting)', async () => {
    // ids chosen so BOTH id-sorts and posted_at-asc differ from the API's
    // posted_at DESC order — a client-side sort would reshuffle these.
    setupLedger({
      1: envelope([
        op({ id: 'id-mid', posted_at: '2026-12-03T10:00:00Z' }),
        op({ id: 'id-zzz', posted_at: '2026-12-02T10:00:00Z' }),
        op({ id: 'id-aaa', posted_at: '2026-12-01T10:00:00Z' }),
      ]),
    });
    setupCashbox(cashboxRow());
    const { container } = renderPage();
    await screen.findByTestId('cashbox-operation-row-id-mid');

    const renderedIds = Array.from(
      container.querySelectorAll('tbody tr[data-testid^="cashbox-operation-row-"]'),
    ).map((tr) => tr.getAttribute('data-testid'));
    expect(renderedIds).toEqual([
      'cashbox-operation-row-id-mid',
      'cashbox-operation-row-id-zzz',
      'cashbox-operation-row-id-aaa',
    ]);
  });

  // ─── Page header (Task 8 dispatch 2: the narrowed ?id= directory query) ─

  it('renders the header name and balance from the ?id= narrowed directory row, plus «Назад к кассам»', async () => {
    setupLedger({ 1: envelope([op({ id: 'op-1', cashbox_name: 'СНИМАЯ-СНАПШОТ' })]) });
    // The ledger row carries a stale name snapshot on purpose — the header
    // must show the CURRENT name from the directory row, not the snapshot.
    setupCashbox(cashboxRow({ name: 'Наличные', balance_kopecks: 97597 }));
    renderPage();

    expect(await screen.findByText('История кассы — Наличные')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-history-balance')).toHaveTextContent('975,97 ₽');
    expect(screen.getByTestId('cashbox-history-back')).toHaveAttribute('href', '/cashboxes');
    // A positive balance carries NO discrepancy mark.
    expect(screen.queryByTestId('cashbox-discrepancy')).not.toBeInTheDocument();
    // The narrowing: one id + status=all (archived cashboxes resolve too).
    expect(mockGetCashboxes).toHaveBeenCalledWith({ id: [CASHBOX_ID], status: 'all' });
    // The header no longer reads the ledger.
    expect(mockGetOps).not.toHaveBeenCalledWith(CASHBOX_ID, { page: 1, per_page: 1 });
  });

  it('marks a negative header balance «Расхождение» (spec: со знаком и пояснением)', async () => {
    // A payment reversal can outdraw the cashbox → live balance −10 ₽.
    setupLedger({ 1: envelope([op({ id: 'op-1', balance_after_kopecks: -1000 })]) });
    setupCashbox(cashboxRow({ balance_kopecks: -1000 }));
    renderPage();

    expect(await screen.findByTestId('cashbox-discrepancy')).toHaveTextContent('Расхождение');
    expect(screen.getByTestId('cashbox-history-balance')).toHaveTextContent('-10,00 ₽');
  });

  it('shows the manual-ops «Начальный остаток» action for a fresh cashbox and hides it once operations exist', async () => {
    // Empty ledger (operations_count 0) → the one-time initial-balance action.
    setupLedger({ 1: envelope([], 0) });
    setupCashbox(cashboxRow({ balance_kopecks: 0, operations_count: 0 }));
    const first = renderPage();

    await screen.findByText('Операций ещё не было');
    expect(screen.getByTestId('cashbox-op-initial-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-reconcile-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-op-withdraw-btn')).toBeInTheDocument();
    first.unmount();

    // With history the one-time action is gone (reconciliation is the tool).
    setupLedger({ 1: envelope([op({ id: 'op-1' })]) });
    setupCashbox(cashboxRow({ operations_count: 3 }));
    renderPage();
    await screen.findByTestId('cashbox-operation-row-op-1');
    expect(screen.queryByTestId('cashbox-op-initial-btn')).not.toBeInTheDocument();
  });

  // ─── Empty / error states (spec «Сбои и восстановление») ──────────────

  it('shows an explainable empty state for a fresh cashbox (0,00 ₽ header, real name, no rows)', async () => {
    setupLedger({ 1: envelope([], 0) });
    setupCashbox(cashboxRow({ balance_kopecks: 0, operations_count: 0 }));
    renderPage();

    expect(await screen.findByText('Операций ещё не было')).toBeInTheDocument();
    // The header reads the CURRENT name even with zero operations — a fresh
    // cashbox is no longer a «Касса» fallback (the dispatch-2 header fix).
    expect(screen.getByText('История кассы — Наличные')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-history-balance')).toHaveTextContent('0,00 ₽');
    expect(screen.queryByTestId('cashbox-discrepancy')).not.toBeInTheDocument();
  });

  it('falls back to «Касса» / 0,00 ₽ when the narrowed query yields no row (unknown id)', async () => {
    setupLedger({ 1: envelope([], 0) });
    setupCashbox(null);
    renderPage();

    expect(await screen.findByText('Операций ещё не было')).toBeInTheDocument();
    expect(screen.getByText('История кассы — Касса')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-history-balance')).toHaveTextContent('0,00 ₽');
  });

  it('initial-load error shows the unified error row with a working retry', async () => {
    mockGetOps.mockRejectedValue(new Error('network down'));
    setupCashbox(cashboxRow());
    renderPage();

    expect(await screen.findByTestId('error-state')).toBeInTheDocument();
    expect(screen.getByText(/Ошибка загрузки/)).toBeInTheDocument();
    expect(mockGetOps).toHaveBeenCalled();

    // Retry: the next attempt succeeds → rows land.
    setupLedger({ 1: envelope([op({ id: 'op-1' })]) });
    fireEvent.click(screen.getByText('Повторить'));

    await screen.findByText('Стрижка');
    expect(screen.queryByTestId('error-state')).not.toBeInTheDocument();
  });

  it('a pagination-page error keeps the already-shown rows and retries in place', async () => {
    const page1 = envelope([op({ id: 'op-p1', posted_at: '2026-12-02T10:00:00Z' })], 15);
    const page2 = envelope([op({ id: 'op-p2', posted_at: '2026-12-01T10:00:00Z' })], 15);
    mockGetOps.mockImplementation((_id, params = {}) => {
      const p = params.page ?? 1;
      if (p === 1) return Promise.resolve(page1);
      return Promise.reject(new Error('page 2 down'));
    });
    setupCashbox(cashboxRow());

    const { container } = renderPage();
    await screen.findByTestId('cashbox-operation-row-op-p1');
    expect(screen.queryByTestId('error-state')).not.toBeInTheDocument();

    // Go to page 2 → it fails, but page 1's rows must NOT be hidden.
    fireEvent.click(screen.getByRole('button', { name: '2' }));

    expect(await screen.findByText(/Не удалось загрузить страницу истории/)).toBeInTheDocument();
    expect(screen.getByText('page 2 down')).toBeInTheDocument();
    expect(screen.getByTestId('cashbox-operation-row-op-p1')).toBeInTheDocument();
    expect(screen.queryByTestId('cashbox-operation-row-op-p2')).not.toBeInTheDocument();

    // Retry: the same page-2 fetch succeeds → the new page's rows land.
    mockGetOps.mockImplementation((_id, params = {}) => {
      const p = params.page ?? 1;
      if (p === 1) return Promise.resolve(page1);
      return Promise.resolve(page2);
    });
    fireEvent.click(screen.getByText('Повторить'));

    await screen.findByTestId('cashbox-operation-row-op-p2');
    expect(screen.queryByText(/Не удалось загрузить страницу истории/)).not.toBeInTheDocument();
    expect(container.querySelectorAll('tbody tr[data-testid^="cashbox-operation-row-"]').length).toBe(1);
  });

  // ─── Pagination wiring ────────────────────────────────────────────────

  it('sends page/per_page params (page 1 default, page 2 on pager click)', async () => {
    setupLedger({
      1: envelope([op({ id: 'op-1' })], 15),
      2: envelope([op({ id: 'op-2' })], 15),
    });
    setupCashbox(cashboxRow());
    renderPage();
    await screen.findByTestId('cashbox-operation-row-op-1');

    expect(mockGetOps).toHaveBeenCalledWith(CASHBOX_ID, { page: 1, per_page: 10 });
    // The header rides its own narrowed directory fetch, NOT the ledger.
    expect(mockGetCashboxes).toHaveBeenCalledWith({ id: [CASHBOX_ID], status: 'all' });

    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => {
      expect(mockGetOps).toHaveBeenCalledWith(CASHBOX_ID, { page: 2, per_page: 10 });
    });
    await screen.findByTestId('cashbox-operation-row-op-2');
  });

  it('page-size select resets to page 1 with the new per_page (factory parity)', async () => {
    setupLedger({
      1: envelope([op({ id: 'op-1' })], 42),
    });
    setupCashbox(cashboxRow());
    renderPage();
    await screen.findByTestId('cashbox-operation-row-op-1');

    fireEvent.change(screen.getByTestId('page-size-select'), { target: { value: '20' } });

    await waitFor(() => {
      expect(mockGetOps).toHaveBeenCalledWith(CASHBOX_ID, { page: 1, per_page: 20 });
    });
  });
});
