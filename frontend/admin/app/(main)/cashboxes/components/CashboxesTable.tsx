'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import type { Cashbox, CashboxCreate, CashboxPatch } from '@memo/api-client';
import {
  useArchiveCashbox,
  useRestoreCashbox,
  useCreateCashbox,
  usePatchCashbox,
} from '@/hooks/useCashboxesMutations';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useCashboxesTable } from '@/contexts/CashboxesContext';
import { DataTable } from '@/app/components/shared/DataTable';
import { cashboxColumns, cashboxActions } from './cashboxColumns';
import { CashboxModal } from './CashboxModal';
import { parseApiError } from '@/app/lib/api/parseApiError';

/**
 * Cashboxes directory table (GH #850 Task 7) — thin wiring wrapper over the
 * shared DataTable, the MaterialsTable shape minus delete (a cashbox with
 * operations is never hard-deleted, spec «Данные и инварианты»).
 *
 * Create/edit ride the CashboxModal (Task 7.3): the toolbar button opens the
 * create modal, a ROW CLICK opens the edit modal — the services pattern
 * (ServicesTable has no inline «Редактировать» action, the row itself is the
 * edit affordance, gated behind cashboxes:write). The modal surfaces server
 * errors INLINE (the 409 CASHBOX_NAME_CONFLICT copy with the typed input
 * preserved), so the submit handlers here only toast on SUCCESS — no catch:
 * swallowing the rejection would leave the modal blind.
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

  // GH #850 — permission gates: cashboxes:write hides create + edit + archive/
  // restore affordances (the backend is the enforcement point; this only
  // keeps a read-only role's UI honest — the ServicesTable precedent).
  const { can } = useAuth();
  const canWriteCashboxes = can('cashboxes:write');

  const archiveCashbox = useArchiveCashbox();
  const restoreCashbox = useRestoreCashbox();
  const createCashboxMutation = useCreateCashbox();
  const patchCashboxMutation = usePatchCashbox();
  const { showToast } = useUI();

  // ─── Modal state (Task 7.3: create + edit, the ServicesTable shape) ────

  const [editingCashbox, setEditingCashbox] = useState<Cashbox | null>(null);
  const [creatingCashbox, setCreatingCashbox] = useState(false);

  const handleCreateSubmit = async (data: CashboxCreate | CashboxPatch) => {
    await createCashboxMutation.mutateAsync(data as CashboxCreate);
    showToast('Касса создана');
    setCreatingCashbox(false);
  };

  const handleEditSubmit = async (data: CashboxCreate | CashboxPatch) => {
    if (!editingCashbox) return;
    await patchCashboxMutation.mutateAsync({ id: editingCashbox.id, data: data as CashboxPatch });
    showToast('Касса обновлена');
    setEditingCashbox(null);
  };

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
    <>
      <DataTable<Cashbox>
        storageKey="cashboxes-columns"
        columns={columns}
        tableState={cashboxesTable}
        actions={actions}
        // Edit modal opens from the row itself (the services pattern), behind
        // cashboxes:write — a read-only list row-clicks to nothing.
        onRowClick={canWriteCashboxes ? setEditingCashbox : undefined}
        rowKey={(c) => c.id}
        rowTestId={(c) => `cashbox-row-${c.id}`}
        rowClassName={() => 'hover:opacity-80'}
        // Addendum #10 seam (the Locations 🗺 Карта precedent): the per-row
        // «История» link into the Task 8 ledger page (/cashboxes/[id]) — a
        // read affordance for every role, so it rides NEXT to the write-only
        // ⋯ menu instead of inside it.
        actionCellExtra={(c) => (
          <Link
            href={`/cashboxes/${c.id}`}
            data-testid={`cashbox-history-link-${c.id}`}
            className="text-xs transition-colors hover:opacity-80"
            style={{ color: 'var(--brand)' }}
            aria-label="История"
            onClick={(e) => e.stopPropagation()}
          >
            История
          </Link>
        )}
        emptyLabel="Нет касс"
        withStatus
        toolbarExtras={
          canWriteCashboxes ? (
            <button
              onClick={() => setCreatingCashbox(true)}
              className="px-4 py-2 text-sm font-medium rounded-lg text-white transition-colors"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              + Создать кассу
            </button>
          ) : null
        }
      />

      {/* Create Modal */}
      {creatingCashbox && canWriteCashboxes && (
        <CashboxModal
          cashbox={null}
          onSubmit={handleCreateSubmit}
          onClose={() => setCreatingCashbox(false)}
          title="Новая касса"
        />
      )}

      {/* Edit Modal — only reachable WITH cashboxes:write (row click is gated
          above), so no read-only rendering is needed here. */}
      {editingCashbox && canWriteCashboxes && (
        <CashboxModal
          cashbox={editingCashbox}
          onSubmit={handleEditSubmit}
          onClose={() => setEditingCashbox(null)}
          title="Редактировать кассу"
          subtitle={editingCashbox.name}
        />
      )}
    </>
  );
}
