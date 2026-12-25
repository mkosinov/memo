'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { archiveCashbox, restoreCashbox, createCashbox, patchCashbox } from '@memo/api-client';
import type { CashboxCreate, CashboxPatch } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';

/**
 * Cashboxes mutations (GH #850 Task 7).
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

/**
 * Create a cashbox (POST /cashboxes — admin only). The strict
 * CashboxCreateSchema contract lives in @memo/api-client: exactly one rate
 * field travels, matching `commission_kind` (CashboxModal builds it).
 */
export function useCreateCashbox() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CashboxCreate) => createCashbox(data),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.cashboxes }),
  });
}

/**
 * Patch a cashbox (PATCH /cashboxes/{id} — admin only). PATCH semantics:
 * absent fields mean «не менять» — the modal sends only the diffs (a locked
 * cashbox never carries rate fields).
 */
export function usePatchCashbox() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: CashboxPatch }) => patchCashbox(id, data),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.cashboxes }),
  });
}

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
