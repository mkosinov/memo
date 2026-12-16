'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { useRecords } from '@/contexts/RecordsContext';
import type { RecordView, DependencyNode } from '@memo/api-client';
import { ApiError } from '@memo/api-client';
import { useRecordData } from '@/hooks/useRecordData';
import { useDeleteRecord } from '@/hooks/useDeleteRecord';
import { useUI } from '@/contexts/UIContext';
import { formatRecordLabel } from '@/lib/utils';
import { DataTable } from '@/app/components/shared/DataTable';
import { DeleteDialog } from '@/app/components/DeleteDialog';
import { Modal } from '@/app/components/shared/modal/Modal';
import { ClientQuickCard } from './ClientQuickCard';
import { RecordCard } from './RecordCard';
import { RecordDetailsBody } from './RecordDetailsBody';
import { recordColumns, recordsActions } from './recordColumns';
import { useIsMobile } from '@/hooks/useIsMobile';

export function RecordsTable({ toolbarLead }: { toolbarLead?: React.ReactNode }) {
  const recordsCtx = useRecords();
  const { records } = recordsCtx;
  const { showToast } = useUI();

  // #808 (spec «Точка перелома»): below Tailwind md the records content
  // branches in JS on the one shared matchMedia hook — the card list replaces
  // the table and the two markups never coexist in the DOM. SSR/first frame
  // (!isReady) renders the DESKTOP path — same gating pattern as the
  // schedule page; nothing renders null.
  const { isMobile, isReady } = useIsMobile();
  const mobileContent = isMobile && isReady;

  const [selectedRecord, setSelectedRecord] = useState<RecordView | null>(null);
  const [clientModalId, setClientModalId] = useState<string | null>(null);

  // Delete — GH #285 (spec §3 D2/D3): deferred flow. removeRecord dry-runs
  // (pure preview): a clean 204 removes the row optimistically + enqueues the
  // deferred delete (5s undo window, commit = resolveDeleteRecord); a 409
  // WITH the dependency tree rejects here → park the tree + open DeleteDialog
  // (the row stays visible). Any other error keeps the error toast.
  const { removeRecord, removeRecordResolved } = useDeleteRecord();
  const [deleteTarget, setDeleteTarget] = useState<{
    record: RecordView;
    deps: DependencyNode[];
  } | null>(null);

  const handleDelete = useCallback(async (record: RecordView) => {
    try {
      await removeRecord(record);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.dependencies) {
        setDeleteTarget({ record, deps: err.dependencies });
        return;
      }
      showToast(
        err instanceof Error ? err.message : 'Не удалось удалить. Попробуйте ещё раз.',
        'error',
      );
    }
  }, [removeRecord, showToast]);

  // GH #213 Task 7 (§6.2) — the columns factory is lookup-free; cells read the
  // denormalized RecordView row fields. Only the ClientQuickCard opener stays
  // wired here (row.client_id → setClientModalId). The actions memo is
  // referentially stable: useDeleteRecord's removeRecord is a stable
  // useCallback, so handleDelete — and with it this useMemo — recompute only
  // when they actually change.
  const columns = useMemo(
    () =>
      recordColumns({
        onClientClick: (r) => {
          if (r.client_id) setClientModalId(r.client_id);
        },
      }),
    [],
  );
  const actions = useMemo(
    () => recordsActions({ onDelete: (r) => void handleDelete(r) }),
    [handleDelete],
  );

  // ─── Selection (row click = card tap, one path) ─────────────────────────
  // The toggle is the table's selection contract: on desktop DataTable's
  // row click opens the 360px panel; below md the RecordCard tap calls the
  // SAME handler (part 1b renders the fullscreen details from this state —
  // the panel itself is not rendered below md, spec «Записи (/records)»).
  const handleSelectToggle = useCallback((r: RecordView) => {
    setSelectedRecord((sel) => (sel?.id === r.id ? null : r));
  }, []);

  // ─── Detail panel helpers ───────────────────────────────────────────────

  // Per-record payments for the details (desktop panel + mobile fullscreen
  // Modal — one shared body component) come from useRecordData (hook is
  // called unconditionally; ids are empty strings when nothing is selected,
  // which disables the underlying queries).
  const { payments: selectedPayments } = useRecordData(
    selectedRecord?.id ?? '',
    selectedRecord?.client_id ?? '',
  );

  return (
    <div className="flex">
      {/* #808: below md the table is replaced by the RecordCard list (the
          desktop table markup is NOT rendered below md); at/above md — the
          shared DataTable (spec §6.6 thin wrapper; the toolbar/pager/
          ColumnPicker/ErrorState/empty state live inside DataTable). The
          wrapper keeps the pre-#139 `overflow-x-auto` (Addendum 11 wrapper
          parity): without it the flex item's automatic min-width resolves to
          the table's min-content and pushes the 360px detail panel past the
          page card's overflow-hidden right edge on wide rows. */}
      <div className="flex-1 overflow-x-auto">
        {mobileContent ? (
          records.length === 0 ? (
            // Unified empty list below md — the same copy/style as the
            // DataTable empty row (Addendum 12).
            <div
              data-testid="records-mobile-empty"
              role="status"
              aria-live="polite"
              className="px-4 py-12 text-center text-sm"
              style={{ color: 'var(--ink-light)' }}
            >
              Нет записей
            </div>
          ) : (
            <div className="space-y-2 p-3">
              {records.map((r) => (
                <RecordCard key={r.id} record={r} onSelect={handleSelectToggle} />
              ))}
            </div>
          )
        ) : (
          <DataTable<RecordView>
            storageKey="records-columns"
            columns={columns}
            tableState={recordsCtx}
            actions={actions}
            // #412 US-1: the page's filter panel rides in the toolbar's left
            // group (the slot the dict *Filters bars use) — the external
            // filter card above the table is retired.
            toolbarLead={toolbarLead}
            onRowClick={handleSelectToggle}
            // Selected row carries the surface token (per the locked plan
            // wiring — replaces the pre-#139 inline backgroundColor).
            rowClassName={(r) => (selectedRecord?.id === r.id ? 'bg-surface' : undefined)}
            rowKey={(r) => r.id}
            // NO rowTestId (Addendum 6): the pre-#139 records table had none
            // — grep-verified (visual spec: "No row testids"); the prop exists
            // only to preserve EXISTING prefixes.
            // NO emptyLabel (Addendum 12): unified «Нет записей» default.
          />
        )}
      </div>

      {/* Detail Panel — GH #213 Task 7 (§6.3): every display field reads the
          selected RecordView row (client_name/service_title/master_name/
          location_name); the DiamondIcon is ADDED here for the §11-mandated
          "table + detail panel" diamond coverage. Payments stay on
          useRecordData.
          #808 (spec «Записи (/records)»): below md the sidebar panel next to
          the list is NOT rendered — the card tap selection opens the details
          fullscreen instead (part 1b, same Modal the schedule uses). The
          body cards are the SHARED RecordDetailsBody (extracted verbatim —
          desktop DOM byte-identical; no duplicated markup in the stage). */}
      {selectedRecord && !mobileContent && (
        <div className="w-[360px] border-l overflow-auto p-4 space-y-4" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}>
          <div className="flex justify-between items-start">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Детали записи</h3>
            <button
              onClick={() => setSelectedRecord(null)}
              className="text-lg leading-none transition-colors"
              style={{ color: 'var(--ink-light)' }}
              aria-label="Закрыть"
            >
              ✕
            </button>
          </div>

          <RecordDetailsBody
            record={selectedRecord}
            payments={selectedPayments}
            onClientClick={(clientId) => {
              if (clientId) setClientModalId(clientId);
            }}
          />
        </div>
      )}

      {/* #808 part 1b — fullscreen record details below md: the selected
          card opens the opted-in fullscreen Modal (full height, max-w
          removed, safe-area paddings) with the SAME RecordDetailsBody the
          desktop panel renders. Closing (✕ / backdrop) clears the selection
          via the same setSelectedRecord(null) path. z-tier: --z-popover —
          the same existing var ClientQuickCard uses; being the EARLIER
          sibling in the DOM, the details sit under the quick card (modal
          over modal), so closing the quick card returns to the details.
          Delete entry (architect addition): below md the ⋯ actions menu is
          desktop-only (it lives in DataTable), so the phone's delete path
          lives here — the SAME handleDelete flow the menu item wires (spec:
          DeleteDialog unchanged, centered; 390px fit is asserted by e2e).
          The desktop menu item sets NO hidden(row) predicate (recordsActions
          renders delete for every row), so the entry is unconditional too —
          outside RecordDetailsBody to keep the desktop panel byte-identical. */}
      {selectedRecord && mobileContent && (
        <div
          className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center"
          style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
          onClick={() => setSelectedRecord(null)}
          data-testid="record-details-modal"
        >
          <div className="w-full" onClick={(e) => e.stopPropagation()}>
            <Modal
              title="Детали записи"
              onClose={() => setSelectedRecord(null)}
              fullScreenOnMobile
              testId="record-details-modal-container"
              footer={
                <button
                  type="button"
                  data-testid="record-details-delete-btn"
                  onClick={() => void handleDelete(selectedRecord)}
                  className="w-full min-h-[44px] rounded-lg border text-sm font-medium transition-colors hover:bg-surface"
                  style={{ borderColor: 'var(--danger)', color: 'var(--danger)', backgroundColor: 'var(--white)' }}
                >
                  Удалить
                </button>
              }
            >
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <RecordDetailsBody
                  record={selectedRecord}
                  payments={selectedPayments}
                  onClientClick={(clientId) => {
                    if (clientId) setClientModalId(clientId);
                  }}
                />
              </div>
            </Modal>
          </div>
        </div>
      )}

      {/* Delete dialog — GH #285 (D3): opened on dry-run 409; the confirm
          enqueues the cascade deferred delete (enqueue is synchronous) and the
          dialog closes immediately via onDone. GH #213 Task 7: label reads
          row.activity_start (formatRecordLabel — no maps). */}
      {deleteTarget && (
        <DeleteDialog
          entityName={formatRecordLabel(deleteTarget.record.activity_start)}
          entityType="record"
          entityId={deleteTarget.record.id}
          dependencies={deleteTarget.deps}
          onResolve={async (_id, resolutions) => {
            // D3: enqueue is synchronous — no await, the dialog closes at once.
            void removeRecordResolved(deleteTarget.record, resolutions, deleteTarget.deps);
          }}
          onArchive={async () => { /* records have no archive flow — never Mode B */ }}
          onDone={() => setDeleteTarget(null)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {/* Client Quick Card (records-side read-only viewer, §6.13 rename) */}
      {clientModalId && (
        <ClientQuickCard
          clientId={clientModalId}
          onClose={() => setClientModalId(null)}
        />
      )}
    </div>
  );
}
