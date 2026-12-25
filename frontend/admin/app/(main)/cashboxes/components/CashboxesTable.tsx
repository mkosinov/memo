'use client';

import React, { useMemo } from 'react';
import type { Cashbox } from '@memo/api-client';
import { useArchiveCashbox, useRestoreCashbox } from '@/hooks/useCashboxesMutations';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useCashboxesTable } from '@/contexts/CashboxesContext';
import { DataTable } from '@/app/components/shared/DataTable';
import { cashboxColumns, cashboxActions } from './cashboxColumns';
import { parseApiError } from '@/app/lib/api/parseApiError';

/**
 * Cashboxes directory table (GH #850 Task 7) — thin wiring wrapper over the
 * shared DataTable, the MaterialsTable shape minus delete (a cashbox with
 * operations is never hard-deleted, spec «Данные и инварианты») and minus
 * the modal (create/edit lands with Task 7.3 — the toolbar button is the
 * disabled placeholder it fills).
 *
 * All table mechanics (pager/skeleton/LS column-picker/action-menu/status
 * select/empty + error-retry states) live in <DataTable>; the status select
 * is the built-in `withStatus` control (Активные/Все/Архив — the same three
 * options the services *Filters bar renders; the directory has no search, so
 * a full filter bar would be dead weight).
 */
export function CashboxesTable() {
  // Server pagination/status state (CashboxesContext, the factory contract)
  const cashboxesTable = useCashboxesTable();

  // GH #850 — permission gates: cashboxes:write hides create + archive/
  // restore affordances (the backend is the enforcement point; this only
  // keeps a read-only role's UI honest — the ServicesTable precedent).
  const { can } = useAuth();
  const canWriteCashboxes = can('cashboxes:write');

  const archiveCashbox = useArchiveCashbox();
  const restoreCashbox = useRestoreCashbox();
  const { showToast } = useUI();

  // ─── Archive / Restore ──────────────────────────────────────────────
  // Dedicated POST endpoints; label and action drive off `row.is_active`
  // (inverted response field). Success invalidation rides inside the hooks
  // (the ['cashboxes'] prefix — the directory AND the Task 8 history keys).

  const handleArchiveToggle = async (cashbox: Cashbox) => {
    try {
      if (cashbox.is_active) {
        await archiveCashbox.mutateAsync(cashbox.id);
        showToast('Касса в архиве');
      } else {
        await restoreCashbox.mutateAsync(cashbox.id);
        showToast('Касса восстановлена');
      }
    } catch (err) {
      showToast(parseApiError(err).message, 'error');
    }
  };

  // §6.15 — memoize the factory outputs
  const columns = useMemo(() => cashboxColumns(), []);
  const actions = useMemo(
    () =>
      cashboxActions({
        onToggleArchive: (c) => void handleArchiveToggle(c),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- §6.15 stable identity
    [],
  );

  // ─── Render ──────────────────────────────────────────────────────────

  return (
    <DataTable<Cashbox>
      storageKey="cashboxes-columns"
      columns={columns}
      tableState={cashboxesTable}
      actions={actions}
      // Task 7.3 wires row click to the edit modal (behind cashboxes:write —
      // the ServicesTable gate); the directory stays read-only until then.
      rowKey={(c) => c.id}
      rowTestId={(c) => `cashbox-row-${c.id}`}
      rowClassName={() => 'hover:opacity-80'}
      emptyLabel="Нет касс"
      withStatus
      toolbarExtras={
        canWriteCashboxes ? (
          <button
            // GH #850 Task 7.3: the create/edit modal fills this handler —
            // the placeholder stays inert until that dispatch lands.
            disabled
            className="px-4 py-2 text-sm font-medium rounded-lg text-white transition-colors opacity-50"
            style={{ backgroundColor: 'var(--brand)' }}
          >
            + Создать кассу
          </button>
        ) : null
      }
    />
  );
}
