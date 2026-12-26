'use client';

import { useQuery } from '@tanstack/react-query';
import { getActiveCashboxes } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';

/**
 * Active cashboxes for the record payment form (GH #850 Task 9, spec US-3).
 *
 * GET /api/v1/cashboxes/active — a bare id+name array of ACTIVE cashboxes
 * only (no balances, no commission rules), readable by admin AND master
 * (`payments:read`). This is the select's option list: a new/edited payment
 * must point at an ACTIVE cashbox; archived ones stay readable on saved rows
 * (the row's cashbox_name) but are never offered here.
 *
 * The key nests under the ['cashboxes'] family prefix (qk.cashboxesActive) —
 * the directory's archive/restore mutations invalidate the prefix once and
 * the payment select loses/gains the option without touching invalidate.ts.
 *
 * The query result is returned as-is (the useCashboxCurrent precedent):
 * consumers read `data` and, on the Task 9 error contract, `refetch` (a
 * 422 CASHBOX_UNAVAILABLE / 404 CASHBOX_NOT_FOUND refresh drops a just-
 * archived option). An empty array is a REAL state (all cashboxes archived)
 * — the form blocks creation and shows the role branch (US-7); spec «Сбои и
 * восстановление»: a LOAD error blocks creation too, without hiding already
 * saved payments (the error/retry branch lands with the resilience task).
 */
export function useActiveCashboxes() {
  return useQuery({
    queryKey: [...qk.cashboxesActive],
    queryFn: () => getActiveCashboxes(),
  });
}
