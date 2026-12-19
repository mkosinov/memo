'use client';

import React, { Suspense } from 'react';
import { RecordsProvider, useRecords } from '@/contexts/RecordsContext';
import { useRecordsUrlState } from './useRecordsUrlState';
import { RecordsFilters } from './components/RecordsFilters';
import { RecordsTable } from './components/RecordsTable';
import { MasterRecordsScreen } from './components/MasterRecordsScreen';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAuth } from '@/contexts/AuthContext';

/**
 * GH #809: role branch — the master's /records renders the OWN read-only
 * screen (master contract data, no admin filters/delete); the admin tree
 * is byte-identical to the pre-#809 page.
 */
function RecordsPageInner() {
  const { user } = useAuth();
  if (user?.role === 'master') {
    return <MasterRecordsScreen />;
  }
  return <RecordsUrlBoundary />;
}

function RecordsPageContent() {
  const { filters, setFilters, resetFilters } = useRecords();

  // #808 (spec «Записи (/records)»): below md the collapsible filter section
  // mounts above the card list — RecordsTable drops toolbarLead below md,
  // so without this mount the filters would not render at all on phones.
  // Same single-instance gating as the schedule page (JS branch on the
  // shared hook; the two markups never coexist, SSR/first frame desktop).
  // The COLLAPSE itself is CSS-scoped inside RecordsFilters (no flash);
  // only the section MOUNT branches here.
  const { isMobile, isReady } = useIsMobile();
  const mobileContent = isMobile && isReady;

  // One element, one mount point at a time: below md the section div renders
  // it (the table's mobile branch ignores toolbarLead); at/above md it rides
  // in the DataTable toolbar as before (#412 US-1). Crossing the breakpoint
  // remounts the bar — collapsedness is session-only, so a reset is fine.
  const filtersBar = (
    <RecordsFilters
      locationId={filters.locationId}
      serviceId={filters.serviceId}
      masterId={filters.masterId}
      status={filters.status}
      search={filters.search}
      onLocationChange={(v) => setFilters({ locationId: v })}
      onServiceChange={(v) => setFilters({ serviceId: v })}
      onMasterChange={(v) => setFilters({ masterId: v })}
      onStatusChange={(v) => setFilters({ status: v })}
      onSearchChange={(v) => setFilters({ search: v })}
      onReset={resetFilters}
    />
  );

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <h1 className="text-lg font-semibold" style={{ color: 'var(--ink)' }}>
        Управление записями
      </h1>

      {/* Table — #412 US-1: the filter panel rides in the table toolbar
          (RecordsTable → DataTable toolbarLead); the external filter card
          above the table is retired. No key wrapper: the panel must not
          remount on page re-renders (local states preserved). */}
      <div
        className="rounded-xl border overflow-hidden"
        style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
      >
        {mobileContent && (
          <div
            data-testid="records-filters-section"
            className="border-b px-3 py-3"
            style={{ borderColor: 'var(--line)' }}
          >
            {filtersBar}
          </div>
        )}
        <RecordsTable toolbarLead={filtersBar} />
      </div>
    </div>
  );
}

/**
 * #349 Task 7 — the URL adapter is created INSIDE the Suspense boundary (its
 * useTableUrlState reads useSearchParams) and passed into RecordsProvider:
 * the ONE useTableUrlState instance on the /records URL (single writer).
 */
function RecordsUrlBoundary() {
  const urlState = useRecordsUrlState();
  return (
    <RecordsProvider urlState={urlState}>
      <RecordsPageContent />
    </RecordsProvider>
  );
}

export default function RecordsPage() {
  // The admin tree reads the URL via useSearchParams — the Suspense boundary is
  // MANDATORY for the Next 14 static build (same pattern as
  // app/(main)/schedule/page.tsx); the deep-link first paint
  // (?from=2024-01-01&status=waiting) must not fetch with the defaults.
  return (
    <Suspense fallback={<div className="p-4">Загрузка...</div>}>
      <RecordsPageInner />
    </Suspense>
  );
}
