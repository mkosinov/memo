'use client';

import { createPagedListContext } from './createPagedListContext';
import { getCashboxes } from '@memo/api-client';
import type { Cashbox } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';

/**
 * Cashboxes directory — server-paginated TABLE state (GH #850 Task 7, the
 * positions/specialties precedent).
 *
 * Shares the ['cashboxes'] key PREFIX with the Task 8 operation history
 * (qk.cashboxOperations nests under it), so one prefix invalidation from
 * hooks/useCashboxesMutations.ts refreshes the table's aggregate columns
 * (balance, operations_count) AND any open history. NOT in lib/invalidate.ts's
 * INVALIDATION_MAP (the positions SSE-omission rule — own mutations invalidate
 * the prefix directly).
 *
 * Status filter (active/all/archived — GET /api/v1/cashboxes filters by the
 * shared ArchiveStatusParams, ACTIVE default), NO sort (the backend order is
 * fixed at `name ASC, id ASC` — every column is `sortable: false`) and NO
 * search: GET /cashboxes accepts pagination + status only (spec «API и
 * безопасность»).
 */
const { Provider, usePagedList } = createPagedListContext<Cashbox>({
  queryKeyPrefix: qk.cashboxes[0],
  fetcher: (p) => getCashboxes({ page: p.page, per_page: p.per_page, status: p.status }),
  withStatus: true,
});

export const CashboxesProvider = Provider;
/** Table list state (server-paginated). NOT the active lookup — that lands with the Task 9 payment-form consumers (getActiveCashboxes). */
export const useCashboxesTable = usePagedList;
