'use client';

import { useCallback, useMemo } from 'react';
import { useTableUrlState } from '@memo/url-state';
import type { TableUrlConfig, TableUrlState } from '@memo/url-state';
import type { ArchiveFilter } from '@/contexts/createPagedListContext';

// GH #850 Task 7 — cashboxes page URL state. The page-scoped hook owns the
// canonical table params (status/page/per_page) via the generic
// useTableUrlState; the directory has no search and no sort (GET /cashboxes
// accepts pagination + the archive-status filter only, spec «API и
// безопасность») → no q/sort_by presets. The positions precedent
// (usePositionsUrlState) plus the status enum.

/**
 * Cashboxes sort whitelist — EMPTY by design: every column of the cashboxes
 * table is `sortable: false` (cashboxColumns.tsx — the backend order is fixed
 * at `name ASC, id ASC`, spec US-1), so no sort_by value is ever valid. A
 * dirty `?sort_by=…` silently falls back to the no-sort default and sort
 * params never reach the server.
 */
export const CASHBOXES_SORT_FIELDS = [] as const;

export const CASHBOXES_URL_DEFAULT_STATUS: ArchiveFilter = 'active';

/**
 * The hook config — page-scoped, memoized forever (one identity per mount).
 * status default = active (the backend list default); per_page default = 10
 * (the dict contexts use the factory's defaultPerPage, not the backend's 20).
 */
export const cashboxesUrlConfig = {
  status: {
    kind: 'enum',
    values: ['active', 'all', 'archived'] as const,
    defaultValue: CASHBOXES_URL_DEFAULT_STATUS,
  },
  page: { kind: 'int', min: 1, max: 10000, defaultValue: 1 },
  per_page: { kind: 'enum', values: [10, 20, 50, 100] as const, defaultValue: 10 },
} satisfies TableUrlConfig;

type CashboxesUrlState = TableUrlState<typeof cashboxesUrlConfig>;

export interface CashboxesUrlAdapter {
  // Record-compatible: the factory's PagedListUrlState consumes the state as
  // a plain bag of canonical keys.
  state: CashboxesUrlState & Record<string, unknown>;
  update: (patch: Record<string, unknown>, options?: { history?: 'push' | 'replace' }) => void;
  /** Full-query replacement through the hook (single-writer escape hatch). */
  navigate: (url: string, options?: { history?: 'push' | 'replace' }) => void;
}

/**
 * Page-scoped URL adapter for /cashboxes (GH #850 Task 7, the positions
 * passthrough precedent). Created INSIDE the page's Suspense boundary,
 * passed into CashboxesProvider as its urlState integration (managed mode).
 * Pure passthrough — the page has no structured filters, so every patch key
 * is a canonical URL param; the hook's implicit page-reset covers the
 * filter-changes-restart-at-1 rule (status is a filter key in the config).
 */
export function useCashboxesUrlState(): CashboxesUrlAdapter {
  const { state, update, navigate } = useTableUrlState(cashboxesUrlConfig);

  // PagedListUrlState writes a plain Record; the generic hook types the patch
  // narrowly — bridge with one cast (the config owns every legal key).
  const updateRecord = useCallback(
    (patch: Record<string, unknown>, options?: { history?: 'push' | 'replace' }) => {
      update(patch as Partial<CashboxesUrlState>, options);
    },
    [update],
  );

  return useMemo(
    () => ({ state, update: updateRecord, navigate }),
    [state, updateRecord, navigate],
  );
}
