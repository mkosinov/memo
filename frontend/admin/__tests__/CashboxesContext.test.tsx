import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Cashbox, PaginatedResponse } from '@memo/api-client';

// GH #850 Task 7 — the cashboxes paged-list context under its URL adapter.
// Mock only the wire fetcher: the factory + CashboxesProvider + the real
// useCashboxesUrlState adapter stay REAL, so this pins the actual fetcher
// params AND the query-key shapes (the useSpecialtiesUrlState.test.tsx
// precedent, the fourth adapter).

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return { ...actual, getCashboxes: vi.fn() };
});

// Real next/navigation shape via the shared stateful mock — the page-scoped
// hook reads AND writes through it, so pushed URLs must re-render the tree.
vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));
import { __resetNavigation, __lastPushedUrl } from './helpers/nextNavigationMock';

import { getCashboxes } from '@memo/api-client';
import { useCashboxesUrlState } from '../app/(main)/cashboxes/useCashboxesUrlState';
import { CashboxesProvider, useCashboxesTable } from '@/contexts/CashboxesContext';
import { qk } from '@/lib/queryKeys';

const mockGetCashboxes = vi.mocked(getCashboxes);

const ROW: Cashbox = {
  id: 'cb-1',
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

function envelope(items: Cashbox[] = [ROW]): PaginatedResponse<Cashbox> {
  return { items, total: items.length, page: 1, per_page: 10 };
}

function lastParams(): Record<string, unknown> {
  const calls = mockGetCashboxes.mock.calls;
  return calls[calls.length - 1][0] as Record<string, unknown>;
}

beforeEach(() => {
  mockGetCashboxes.mockResolvedValue(envelope());
  __resetNavigation('', '/cashboxes');
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

/** Real-time sleep past the ~16ms coalescing window, inside act. */
async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** The page shape: adapter created once, provider consumes it (managed mode). */
function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const probe: { current: ReturnType<typeof useCashboxesTable> | null } = { current: null };
  function Probe() {
    probe.current = useCashboxesTable();
    return null;
  }
  function Page() {
    const urlState = useCashboxesUrlState();
    return (
      <QueryClientProvider client={queryClient}>
        <CashboxesProvider urlState={urlState}>
          <Probe />
        </CashboxesProvider>
      </QueryClientProvider>
    );
  }
  const utils = render(<Page />);
  return { ...utils, probe, queryClient };
}

describe('CashboxesContext urlState wiring — canonical fetcher params + query keys', () => {
  it('clean mount: ONE fetch — page/per_page/status, NO sort, NO q', async () => {
    const { probe } = renderPage();
    // Wait for the fetch to RESOLVE and land (the spy call happens earlier).
    await waitFor(() => expect(probe.current!.items).toEqual([ROW]));
    expect(lastParams()).toEqual({ page: 1, per_page: 10, status: 'active' });
    expect(lastParams()).not.toHaveProperty('sort_by');
    expect(lastParams()).not.toHaveProperty('sort_order');
    expect(lastParams()).not.toHaveProperty('q');
    expect(probe.current!.page).toBe(1);
    expect(probe.current!.perPage).toBe(10);
    expect(probe.current!.status).toBe('active');
    expect(probe.current!.sortBy).toBeNull();
    expect(probe.current!.total).toBe(1);
    await settle(100);
    expect(mockGetCashboxes).toHaveBeenCalledTimes(1);
  });

  it('query keys key under the cashboxes family prefix (cache inspection)', async () => {
    const { queryClient } = renderPage();
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(1));

    const keys = queryClient.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys.length).toBe(1);
    // Controlled-mode slot order: [prefix, page, perPage, filters, status,
    // sortBy, sortOrder]. The `{}` filters slot is the factory's controlled-
    // mode behavior for a canonical-only adapter state (no structured filter
    // keys → an empty bag, the materials adapter precedent) — deterministic,
    // so prefix invalidation and dedupe are unaffected.
    expect(keys[0]).toEqual(['cashboxes', 1, 10, {}, 'active', null, 'asc']);
    // The Task 8 history key nests under the SAME prefix — prefix
    // invalidation from the mutations reaches both.
    expect(qk.cashboxOperations('cb-9')).toEqual(['cashboxes', 'operations', 'cb-9']);
  });

  it('deep link ?status=archived&page=2&per_page=50 — canonical names on the wire', async () => {
    __resetNavigation('?status=archived&page=2&per_page=50', '/cashboxes');
    const { probe } = renderPage();
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(1));
    expect(lastParams()).toEqual({ page: 2, per_page: 50, status: 'archived' });
    expect(probe.current!.page).toBe(2);
    expect(probe.current!.status).toBe('archived');
  });

  it('setStatus writes ?status= + resets page in ONE push; per_page survives', async () => {
    __resetNavigation('?page=3&per_page=20', '/cashboxes');
    const { probe } = renderPage();
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(1));
    act(() => {
      probe.current!.setStatus('archived');
    });
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(2));
    expect(lastParams()).toEqual({ page: 1, per_page: 20, status: 'archived' });
    await settle();
    // The hook's implicit filter-reset put status first in the serialized
    // entry; page=1 is the default → stripped; per_page=20 survives.
    expect(__lastPushedUrl()).toBe('/cashboxes?status=archived&per_page=20');
  });

  it('setPage writes ?page= (same entry keeps status/per_page)', async () => {
    __resetNavigation('?status=all', '/cashboxes');
    const { probe } = renderPage();
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(1));
    act(() => {
      probe.current!.setPage(4);
    });
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalledTimes(2));
    expect(lastParams()).toEqual({ page: 4, per_page: 10, status: 'all' });
    await settle();
    expect(__lastPushedUrl()).toBe('/cashboxes?status=all&page=4');
  });

  it('empty settled page steps back via history:replace (the factory page clamp)', async () => {
    __resetNavigation('?page=3', '/cashboxes');
    mockGetCashboxes.mockResolvedValue({ items: [], total: 0, page: 3, per_page: 10 });
    const { probe } = renderPage();
    await waitFor(() => expect(mockGetCashboxes).toHaveBeenCalled());
    // The clamp corrects total=0 → page 1 (single service correction).
    await waitFor(() => expect(probe.current!.page).toBe(1));
    await settle();
    expect(__lastPushedUrl()).toBe('/cashboxes');
  });
});
