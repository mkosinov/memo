/**
 * Tests for RecordsContext — server-driven page/perPage/filters/sort state
 * plus the seedRecordFromList wiring.
 *
 * GH #213 Task 6: the records list is served by the composite view fetcher
 * `getRecordsView` (records + display fields in one request) under the SAME
 * server-driven envelope key:
 *   ['records', page, perPage, dateFrom, dateTo, filters, sortBy, sortOrder]
 * When the list resolves, each record must be seeded into the canonical
 * `['record', id]` cache (only if absent — fresher entries are preserved).
 *
 * This avoids a redundant `getRecord(recordId)` call the first time a
 * record is opened from the schedule/records list (spec §2.1).
 *
 * GH #213 Task 11 (spec §6.1): RecordsContext is a PURE view-list context —
 * the 6 lookup maps + payment totals query are DELETED. The records page
 * display path issues exactly ONE list query (`getRecordsView`, US-2); the
 * context value exposes only records/filters/sort/pagination state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// ─── Mock api-client ──────────────────────────────────────────────────────

vi.mock('@memo/api-client', () => ({
  getRecordsView: vi.fn(),
}));

// #349 Task 7: ALL records page state is URL state — the provider takes the
// page-scoped adapter (useRecordsUrlState → useTableUrlState) as a prop and
// derives everything from it; setters navigate (16ms-coalesced push). The
// shared next-navigation mock commits those navigations, so waitFor() sees
// the URL-mediated state changes. Default: /records with NO params → the
// current-week monday..sunday default range.
vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));

import { getRecordsView } from '@memo/api-client';
import type {
  PaginatedResponse,
  RecordView,
  VisitResponse,
} from '@memo/api-client';

import { __resetNavigation, __currentQuery } from './helpers/nextNavigationMock';

import { RecordsProvider, useRecords } from '../contexts/RecordsContext';
import { useRecordsUrlState } from '../app/(main)/records/useRecordsUrlState';

// ─── Fixtures ─────────────────────────────────────────────────────────────

function makeVisit(id: string, overrides: Partial<VisitResponse> = {}): VisitResponse {
  return {
    id,
    record_id: 'r1',
    visitor_id: null,
    tariff_id: 't1',
    price: 3500,
    custom_price: null,
    status: 'waiting',
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

function makeRecord(
  id: string,
  overrides: Partial<RecordView> = {},
): RecordView {
  return {
    id,
    activity_id: 'ev_1',
    client_id: 'c1',
    status: 'waiting',
    seats: 1,
    comment: null,
    custom_price: null,
    source: 'staff',
    created_at: '2026-01-15T10:00:00',
    updated_at: '2026-01-15T10:00:00',
    visits: [makeVisit('v1', { record_id: id })],
    // View display fields (GH #213 §4) — the maps' consumers still rely on
    // these rows carrying real lookup ids (activity_id, client_id, …).
    client_name: 'Анна Иванова',
    activity_start: '2026-01-15T10:00:00',
    service_title: 'Йога',
    master_name: 'Иванова Мария',
    location_name: 'Студия 1',
    master_color: '#ff0000',
    is_private: false,
    paid: 3500,
    ...overrides,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function envelope<T>(items: T[]) {
  return { items, total: items.length, page: 1, per_page: 10 };
}

// #138 Task 5: with NO URL params the key range = monday..sunday of the
// current week (the old NavigationContext default) — the invariant pinned in
// useRecordsPeriod/RecordsPeriodContext tests. Computed, not hardcoded.
import { getMonday, toISODate } from '@/lib/datetime';

const DEFAULT_RECORDS_KEY = (() => {
  const monday = getMonday(new Date());
  const sunday = new Date(monday.getTime() + 6 * 24 * 60 * 60 * 1000);
  return [
    'records',
    1,
    10,
    toISODate(monday),
    toISODate(sunday),
    { locationId: '', serviceId: '', masterId: '', status: '', search: '' },
    'date',
    'asc',
  ];
})();

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // #349 Task 7: the adapter is created INSIDE the wrapper (hook rules) —
  // exactly the page's RecordsUrlBoundary shape.
  function Wrapper({ children }: { children: React.ReactNode }) {
    const urlState = useRecordsUrlState();
    return (
      <QueryClientProvider client={queryClient}>
        <RecordsProvider urlState={urlState}>{children}</RecordsProvider>
      </QueryClientProvider>
    );
  }
  return { Wrapper, queryClient };
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('RecordsContext — no display lookup maps (GH #213 Task 11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('exposes no entity map fields in the context value', async () => {
    const rec1 = makeRecord('r1');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1]));

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.records).toHaveLength(1);
    });

    for (const field of ['clients', 'payments', 'activities', 'masters', 'services', 'locations'] as const) {
      expect(result.current, `unexpected field "${field}"`).not.toHaveProperty(field);
    }
  });

  it('does not fire any lookup / payment-totals queries', async () => {
    const rec1 = makeRecord('r1');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1]));

    const { Wrapper, queryClient } = createWrapper();
    renderHook(() => useRecords(), { wrapper: Wrapper });

    // Wait until the records list query has resolved (maps fired eagerly
    // before T11 would have resolved by then too).
    await waitFor(() => {
      expect(
        queryClient.getQueryData<PaginatedResponse<RecordView>>(DEFAULT_RECORDS_KEY),
      ).toBeDefined();
    });

    // No lookup / payment-totals query keys may exist in the cache.
    const keys = queryClient.getQueryCache().getAll().map((q) => q.queryKey[0]);
    for (const key of ['clients', 'payments', 'activities', 'masters', 'services', 'locations']) {
      expect(keys, `unexpected query key "${key}"`).not.toContain(key);
    }
  });
});

describe('RecordsContext — canonical cache seeding', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('seeds canonical ["record", id] from list response after query resolves', async () => {
    const rec1 = makeRecord('r1');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1]));

    const { Wrapper, queryClient } = createWrapper();

    renderHook(() => useRecords(), { wrapper: Wrapper });

    // Wait until the records list query has resolved
    await waitFor(() => {
      expect(
        queryClient.getQueryData<PaginatedResponse<RecordView>>(DEFAULT_RECORDS_KEY),
      ).toBeDefined();
    });

    // Canonical key must be populated by the seed effect
    expect(queryClient.getQueryData<RecordView>(['record', 'r1'])).toEqual(rec1);
  });

  it('does NOT overwrite an already-present ["record", id] entry (fresher data wins)', async () => {
    const rec1 = makeRecord('r1', { status: 'waiting' });
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1]));

    const { Wrapper, queryClient } = createWrapper();

    // Pre-seed canonical with a fresher entry (e.g. from a getRecord call)
    const fresher = makeRecord('r1', { status: 'visited' });
    queryClient.setQueryData(['record', 'r1'], fresher);

    renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<PaginatedResponse<RecordView>>(DEFAULT_RECORDS_KEY),
      ).toBeDefined();
    });

    // Fresher canonical entry must be preserved
    expect(queryClient.getQueryData<RecordView>(['record', 'r1'])?.status).toBe(
      'visited',
    );
  });

  it('seeds multiple records from a multi-item list response', async () => {
    const rec1 = makeRecord('r1');
    const rec2 = makeRecord('r2');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1, rec2]));

    const { Wrapper, queryClient } = createWrapper();

    renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<PaginatedResponse<RecordView>>(DEFAULT_RECORDS_KEY),
      ).toBeDefined();
    });

    expect(queryClient.getQueryData<RecordView>(['record', 'r1'])).toEqual(rec1);
    expect(queryClient.getQueryData<RecordView>(['record', 'r2'])).toEqual(rec2);
  });
});

describe('RecordsContext — server-driven page/filters/sort state (#191)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('passes all server params with snake_case mapping', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ locationId: 'loc-1' });
    });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 1,
          per_page: 10,
          date_from: DEFAULT_RECORDS_KEY[3],
          date_to: DEFAULT_RECORDS_KEY[4],
          location_id: 'loc-1',
          sort_by: 'date',
          sort_order: 'asc',
        }),
      );
    });
  });

  it('setFilters resets page to 1', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3 }),
      );
    });

    act(() => {
      result.current.setFilters({ status: 'waiting' });
    });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, status: 'waiting' }),
      );
    });
    expect(result.current.page).toBe(1);
  });

  it('date-range change resets page to 1', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result, rerender } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });

    await waitFor(() => {
      expect(result.current.page).toBe(3);
    });
    // #349 follow-up: the optimistic mirror exposes page 3 IMMEDIATELY —
    // wait for the URL write to COMMIT before the external navigation (a
    // real navigation can't land inside the 16ms coalescing window).
    await waitFor(() => {
      expect(__currentQuery()).toBe('?page=3');
    });

    // #138 Task 5: the range changes via a committed navigation — the mocked
    // router adopts the new params and the hook re-renders with them.
    act(() => {
      __resetNavigation('?from=2026-02-01&to=2026-02-28', '/records');
    });

    rerender();

    await waitFor(() => {
      expect(result.current.page).toBe(1);
    });
  });

  it('setPerPage resets page to 1', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });

    await waitFor(() => {
      expect(result.current.page).toBe(3);
    });

    act(() => {
      result.current.setPerPage(50);
    });

    await waitFor(() => {
      expect(result.current.page).toBe(1);
      expect(result.current.perPage).toBe(50);
    });
  });

  it('setSort(field, order) applies field and order verbatim (two-arg, §6.4)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setSort('status', 'desc');
    });
    await waitFor(() => {
      expect(result.current.sortBy).toBe('status');
      expect(result.current.sortOrder).toBe('desc');
    });

    // Explicit order on another field — applied as given (no asc default).
    act(() => {
      result.current.setSort('total', 'asc');
    });
    await waitFor(() => {
      expect(result.current.sortBy).toBe('total');
      expect(result.current.sortOrder).toBe('asc');
    });

    // Fetcher receives the two-arg state.
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({ sort_by: 'total', sort_order: 'asc' }),
      );
    });
  });

  it('setSort does NOT toggle on a repeat call for the same field (DataTable owns toggle, §6.10.4)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setSort('status', 'desc');
    });
    await waitFor(() => {
      expect(result.current.sortOrder).toBe('desc');
    });

    // Same call again — the context applies the given order verbatim;
    // the asc/desc toggle logic lives in DataTable (§6.10.4).
    act(() => {
      result.current.setSort('status', 'desc');
    });
    await waitFor(() => {
      expect(result.current.sortBy).toBe('status');
      expect(result.current.sortOrder).toBe('desc');
    });
  });

  it('setSort resets page to 1 (§6.10.2 drift fix)', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(5);
    });
    await waitFor(() => {
      expect(result.current.page).toBe(5);
    });

    act(() => {
      result.current.setSort('status', 'desc');
    });
    await waitFor(() => {
      expect(result.current.page).toBe(1);
    });
  });

  it('exposes server total', async () => {
    const rec1 = makeRecord('r1');
    vi.mocked(getRecordsView).mockResolvedValue({
      items: [rec1],
      total: 42,
      page: 1,
      per_page: 10,
    });

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.total).toBe(42);
    });
  });
});

describe('RecordsContext — server-side search q (GH #212 Task 12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('exposes search in filters with an empty default', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    expect(result.current.filters.search).toBe('');
  });

  it('search of ≥2 chars sends q to getRecordsView', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ search: 'анна' });
    });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'анна' }),
      );
    });
  });

  it('search of 1 char does NOT send q (server min_length=2)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    const callsBefore = vi.mocked(getRecordsView).mock.calls.length;

    act(() => {
      result.current.setFilters({ search: 'а' });
    });

    // The 1-char search lands a new query key → one more fetch must fire.
    await waitFor(() => {
      expect(vi.mocked(getRecordsView).mock.calls.length).toBeGreaterThan(callsBefore);
    });

    // …and that fetch carries no q (server rejects <2 chars with 422).
    const lastParams = vi.mocked(getRecordsView).mock.calls.at(-1)![0] ?? {};
    expect(lastParams.q).toBeUndefined();
  });

  it('q combines with existing filters (objectContaining both)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ locationId: 'loc-1', search: 'иванов' });
    });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({ location_id: 'loc-1', q: 'иванов' }),
      );
    });
  });

  it('setFilters({ search }) resets page to 1', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });

    await waitFor(() => {
      expect(result.current.page).toBe(3);
    });

    act(() => {
      result.current.setFilters({ search: 'тест' });
    });

    await waitFor(() => {
      expect(result.current.page).toBe(1);
    });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, q: 'тест' }),
      );
    });
  });

  it('resetFilters clears search', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ search: 'тест' });
    });

    await waitFor(() => {
      expect(result.current.filters.search).toBe('тест');
    });

    act(() => {
      result.current.resetFilters();
    });

    await waitFor(() => {
      expect(result.current.filters.search).toBe('');
    });
  });
});

// #349 Task 7 — ALL records state is URL state: the provider consumes the
// page adapter (managed mode). Deep links restore state at mount; every
// setter is a URL write through the single writer.
describe('RecordsContext — URL-backed state (#349 Task 7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('a deep link restores page/filters/sort/per_page at mount', async () => {
    __resetNavigation(
      '?page=3&per_page=50&status=waiting&q=%D0%B0%D0%BD%D0%BD%D0%B0&location_id=loc-1&sort_by=total&sort_order=desc',
      '/records',
    );
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.page).toBe(3);
      expect(result.current.perPage).toBe(50);
      expect(result.current.filters.status).toBe('waiting');
      expect(result.current.filters.search).toBe('анна');
      expect(result.current.filters.locationId).toBe('loc-1');
      expect(result.current.sortBy).toBe('total');
      expect(result.current.sortOrder).toBe('desc');
    });

    // The FIRST fetch carries the link's params on the wire.
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 3,
          per_page: 50,
          status: 'waiting',
          q: 'анна',
          location_id: 'loc-1',
          sort_by: 'total',
          sort_order: 'desc',
        }),
      );
    });
  });

  it('setFilters writes the URL (?status=…, page stripped as default)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ status: 'waiting' });
    });

    await waitFor(() => {
      expect(__currentQuery()).toBe('?status=waiting');
    });
  });

  it('setPage writes ?page=', async () => {
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });

    await waitFor(() => {
      expect(__currentQuery()).toBe('?page=3');
    });
  });

  it('setSort writes sort params; back to date/asc strips them', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setSort('total', 'desc');
    });
    await waitFor(() => {
      expect(__currentQuery()).toBe('?sort_by=total&sort_order=desc');
    });

    act(() => {
      result.current.setSort('date', 'asc');
    });
    await waitFor(() => {
      expect(__currentQuery()).toBe('');
    });
  });
});

// #349 follow-up — main's SYNCHRONOUS render contract: a setter must apply
// its value IMMEDIATELY (optimistic local application on top of the URL
// write). Dev RSC navigation-commit latency made response→DOM reads race
// (records e2e #11/#12 family); the URL stays the source of truth — the
// mirror only restores the instant local re-render of the pre-#349 era.
describe('RecordsContext — synchronous optimistic state (#349 follow-up)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetNavigation('', '/records');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([makeRecord('r1')]));
  });

  it('setSort exposes the new sort SYNCHRONOUSLY (before the navigation commits)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setSort('total', 'desc');
    });
    expect(result.current.sortBy).toBe('total');
    expect(result.current.sortOrder).toBe('desc');
    expect(result.current.page).toBe(1);
  });

  it('setPage exposes the new page SYNCHRONOUSLY', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(3);
    });
    expect(result.current.page).toBe(3);
  });

  it('setFilters exposes the new filter SYNCHRONOUSLY', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setFilters({ status: 'waiting' });
    });
    expect(result.current.filters.status).toBe('waiting');
  });

  it('setPeriod exposes the new period SYNCHRONOUSLY (absent side stays absent)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPeriod('2026-02-01', '');
    });
    expect(result.current.dateFrom).toBe('2026-02-01');
    expect(result.current.explicitTo).toBeNull();
    expect(result.current.page).toBe(1);
  });

  it('an EXTERNAL navigation (deep link / back) is adopted into the state', async () => {
    const { Wrapper } = createWrapper();
    const { result, rerender } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      __resetNavigation('?status=waiting&sort_by=total&sort_order=desc', '/records');
    });
    rerender();

    await waitFor(() => {
      expect(result.current.filters.status).toBe('waiting');
      expect(result.current.sortBy).toBe('total');
      expect(result.current.sortOrder).toBe('desc');
    });
  });

  // REGRESSION (quality review, Stage 2): RecordsFilters.handleReset fires
  // resetFilters() + setPeriod('', '') in the SAME tick. The second write used
  // to build its next state from the STALE closure mirror, resurrecting the
  // cleared filter and pinning pendingWriteRef forever (adoption dead).
  it('same-tick resetFilters + setPeriod clears filter/period/page and keeps external adoption alive', async () => {
    __resetNavigation('?status=waiting&from=2026-02-01&to=2026-02-07&page=2', '/records');
    const { Wrapper } = createWrapper();
    const { result, rerender } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
      expect(result.current.filters.status).toBe('waiting');
      expect(result.current.page).toBe(2);
    });

    // handleReset's exact shape: both setters in one synchronous tick.
    act(() => {
      result.current.resetFilters();
      result.current.setPeriod('', '');
    });

    // The filter must NOT resurrect from the stale closure mirror.
    expect(result.current.filters.status).toBe('');
    expect(result.current.explicitFrom).toBeNull();
    expect(result.current.explicitTo).toBeNull();
    expect(result.current.page).toBe(1);

    // The pending write resolves once the URL commits — a later EXTERNAL
    // navigation must be adopted again (the pinned-pending early-return bug).
    await waitFor(() => expect(__currentQuery()).not.toContain('status='));
    act(() => {
      __resetNavigation('?page=3', '/records');
    });
    rerender();
    await waitFor(() => expect(result.current.page).toBe(3));
  });

  // REGRESSION (quality review, Stage 2): the hook clamps `page` into its
  // URL-legal 1..10000 range on read; the mirror must clamp on WRITE too, or
  // pendingWriteRef holds an out-of-range page that never equals the clamped
  // URL snapshot (pinned pending → adoption dead).
  it('setPage clamps into the URL-legal 1..10000 range and still adopts external navigation', async () => {
    const { Wrapper } = createWrapper();
    const { result, rerender } = renderHook(() => useRecords(), { wrapper: Wrapper });
    await waitFor(() => {
      expect(vi.mocked(getRecordsView)).toHaveBeenCalled();
    });

    act(() => {
      result.current.setPage(20_000);
    });
    expect(result.current.page).toBe(10_000);

    act(() => {
      result.current.setPage(0);
    });
    expect(result.current.page).toBe(1);

    // Let the clamp writes commit (page=1 strips the param → back to the
    // bare URL) BEFORE navigating externally — a nav inside the ~16ms write
    // window is the documented indistinguishability limitation, not the
    // pin under test.
    await waitFor(() => expect(__currentQuery()).toBe(''));

    // The clamp write resolves — external navigation is adopted afterwards.
    act(() => {
      __resetNavigation('?page=4', '/records');
    });
    rerender();
    await waitFor(() => expect(result.current.page).toBe(4));
  });
});

describe('RecordsContext — PagedListState alignment (§6.4, #139 T8 Part A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    __resetNavigation('', '/records');

    vi.mocked(getRecordsView).mockResolvedValue(envelope([]));
  });

  it('exposes items as an alias of records (§6.4)', async () => {
    const rec1 = makeRecord('r1');
    vi.mocked(getRecordsView).mockResolvedValue(envelope([rec1]));

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });
    expect(result.current.items).toEqual(result.current.records);
    expect(result.current.items[0].id).toBe('r1');
  });

  it('exposes isLoading as an alias of loading (§6.4)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.isLoading).toBe(result.current.loading);
  });

  it('exposes isPending/isFetching pass-throughs from useQuery (§6.4)', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    // Initial state — no data yet for the query key.
    expect(result.current.isPending).toBe(true);
    expect(typeof result.current.isFetching).toBe('boolean');

    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
    await waitFor(() => {
      expect(result.current.isFetching).toBe(false);
    });
  });

  it('page clamp: settled empty non-first page decrements page (§6.7)', async () => {
    // Page 1 has one row; every later page is empty (list shrunk).
    vi.mocked(getRecordsView).mockImplementation((p) =>
      Promise.resolve(envelope(p?.page && p.page > 1 ? [] : [makeRecord('r1')])),
    );

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRecords(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.records).toHaveLength(1);
    });

    act(() => {
      result.current.setPage(2);
    });

    // Page-2 fetch settles empty → the clamp effect steps back to page 1.
    await waitFor(() => {
      expect(result.current.page).toBe(1);
    });
    await waitFor(() => {
      expect(result.current.records).toHaveLength(1);
    });
  });
});
