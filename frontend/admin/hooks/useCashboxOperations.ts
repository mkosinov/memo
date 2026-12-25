'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getCashboxOperations, getCashboxes } from '@memo/api-client';
import type { CashboxOperation } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';
import type { PagedListState } from '@/app/components/shared/tableTypes';

/**
 * Cashbox operation ledger (GH #850 Task 8, dispatch 1).
 *
 * `useCashboxOperations` is a page-scoped paged-list STATE hook (not a
 * context factory — the cashbox id comes from the route param, so a module
 * createPagedListContext cannot key it). It mirrors the factory's shape and
 * behavior piece by piece so the shared <DataTable> consumes it unchanged:
 * keepPreviousData (rows stay visible while the next page loads), per-page
 * change resets page 1, the settled-empty non-first page steps back, and
 * error/total/refetch are exposed under the PagedListState contract.
 *
 * Spec «Сбои и восстановление»: a pagination-page error must NOT hide the
 * already-shown rows. keepPreviousData alone is not enough — react-query
 * drops `data` back to undefined once the fetch SETTLES as an error — so the
 * hook keeps the last GOOD page (items + total) in a ref and serves it while
 * the error stands; the table renders those rows under the retry strip
 * (CashboxOperationsTable). Refetch retries the CURRENT page key.
 *
 * Row order is SERVER-FIXED posted_at DESC, id DESC (spec «API и
 * безопасность») — sortBy stays null and every column renders non-sortable;
 * the UI never re-sorts. The query key nests under the ['cashboxes'] family
 * prefix via qk.cashboxOperations, so one prefix invalidation from
 * useCashboxesMutations refreshes the directory AND this history.
 */

const DEFAULT_PER_PAGE = 10; // the factory default — the shared pager idiom

export function useCashboxOperations(id: string): PagedListState<CashboxOperation> {
  const [page, setPage] = useState(1);
  const [perPage, setPerPageState] = useState(DEFAULT_PER_PAGE);

  const enabled = id !== '';
  const { data, isPending, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: [...qk.cashboxOperations(id), page, perPage],
    queryFn: () => getCashboxOperations(id, { page, per_page: perPage }),
    placeholderData: keepPreviousData,
    enabled,
  });

  // Last GOOD page — updated only on success; served through an error so the
  // shown rows never vanish (see the docstring above).
  const lastGood = useRef<{ items: CashboxOperation[]; total: number }>({
    items: [],
    total: 0,
  });
  if (data) {
    lastGood.current = { items: data.items, total: data.total };
  }
  const settledError = (error as Error | null) ?? null;
  const serveLastGood = settledError !== null && lastGood.current.items.length > 0;

  // Factory parity: a new per-page value means a new result set → page 1.
  const setPerPage = useCallback((n: number) => {
    setPerPageState(n);
    setPage(1);
  }, []);

  // Order is server-fixed — no sort control exists (all columns
  // sortable:false); the slot is only the DataTable contract.
  const setSort = useCallback((_field: string, _order: 'asc' | 'desc') => {}, []);

  const items = serveLastGood ? lastGood.current.items : (data?.items ?? []);
  const total = serveLastGood ? lastGood.current.total : (data?.total ?? 0);

  // Factory parity page clamp — a settled EMPTY non-first page steps back
  // (ledger rows cannot be deleted, but a per-page growth can strand the
  // view). An error carrying a last-good page skips the clamp: those rows
  // are the error display, not an empty result.
  useEffect(() => {
    if (!enabled || isPending || isFetching || serveLastGood) return;
    if (items.length !== 0 || page <= 1) return;
    setPage(page - 1);
  }, [enabled, isPending, isFetching, serveLastGood, items.length, page]);

  return {
    items,
    total,
    page,
    perPage,
    sortBy: null,
    sortOrder: 'asc',
    isPending,
    isLoading,
    isFetching,
    error: settledError,
    setPage,
    setPerPage,
    setSort,
    refetch,
  };
}

/**
 * The history-page header's name + balance source (GH #850 Task 8 dispatch 2 —
 * replaces the newest-ledger-row read: a header built from the ledger shows a
 * POSTING-TIME name snapshot and misses a fresh cashbox entirely).
 *
 * The backend has no GET /cashboxes/{id} route — the directory list narrowed
 * by the `?id=` set filter returns exactly one row with the CURRENT name, the
 * LIVE `balance_kopecks` and `operations_count` (the «Начальный остаток»
 * visibility gate and the manual-ops forms' «before» all ride this query).
 * `status: 'all'` because an ARCHIVED cashbox's history stays reachable
 * (spec: по архивной кассе допустимы снятие и корректировка — its history
 * page must not degrade to the fallback header).
 *
 * An empty `items` (a deleted id) or a failed query → the page renders the
 * «Касса» / 0,00 ₽ fallbacks.
 *
 * Key nests under the ['cashboxes'] prefix (qk.cashboxCurrent) — the
 * manual-ops mutation invalidates the prefix once and refreshes this header,
 * the paged ledger AND the directory together.
 */
export function useCashboxCurrent(id: string) {
  return useQuery({
    queryKey: [...qk.cashboxCurrent(id)],
    queryFn: () => getCashboxes({ id: [id], status: 'all' }),
    enabled: id !== '',
  });
}
