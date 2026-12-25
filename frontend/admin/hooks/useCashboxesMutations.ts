'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { archiveCashbox, restoreCashbox } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';

/**
 * Cashboxes mutations (GH #850 Task 7; create/patch land with Task 7.3's
 * modal in this same file).
 *
 * Invalidation goes DIRECTLY at the ['cashboxes'] prefix instead of through
 * lib/invalidate.ts INVALIDATION_MAP: `cashboxes` is deliberately absent from
 * that map (the positions/specialties SSE-omission rule — the frontend mirror
 * has no cashboxes family; the drift-guard test pins the absence). React-query
 * prefix matching then covers BOTH cache granularities in one call: the paged
 * directory key (['cashboxes', page, perPage, status, …] — CashboxesContext)
 * and the Task 8 operation history (qk.cashboxOperations nests under the same
 * prefix), keeping the balance/operations_count columns and any open ledger
 * in sync.
 */

/** Archive a cashbox (POST /cashboxes/{id}/archive — admin only). */
export function useArchiveCashbox() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => archiveCashbox(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.cashboxes }),
  });
}

/** Restore an archived cashbox (POST /cashboxes/{id}/restore — admin only). */
export function useRestoreCashbox() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => restoreCashbox(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.cashboxes }),
  });
}
