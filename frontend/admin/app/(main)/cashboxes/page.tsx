'use client';

import React, { Suspense } from 'react';
import { CashboxesTable } from './components/CashboxesTable';
import { CashboxesProvider } from '@/contexts/CashboxesContext';
import { useCashboxesUrlState } from './useCashboxesUrlState';

/**
 * «Кассы» — the cashboxes directory screen (GH #850 Task 7). Flat page by the
 * positions/tags pattern (there is no `dictionaries` catalog in the project);
 * entered from the «Справочники» collapsible in the sidebar (DIRECTORY_ITEMS).
 */

// #349 Task 6 — managed mode (spec §3): the page-scoped hook is instantiated
// EXACTLY ONCE, here — inside the Suspense boundary (useSearchParams) — and
// flows DOWN to the provider as its urlState integration (status/page/
// per_page; the directory has no search/sort — useCashboxesUrlState.ts).
function CashboxesPageInner() {
  const urlState = useCashboxesUrlState();
  return (
    <CashboxesProvider urlState={urlState}>
      <div className="p-4 space-y-4">
        {/* Header */}
        <div className="flex justify-between items-center">
          <h1 className="text-lg font-semibold" style={{ color: 'var(--ink)' }}>
            Управление кассами
          </h1>
        </div>

        {/* Table card */}
        <div
          className="rounded-xl border overflow-hidden"
          style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
        >
          <CashboxesTable />
        </div>
      </div>
    </CashboxesProvider>
  );
}

export default function CashboxesPage() {
  // #349 Task 6: the Suspense boundary stays at the very top — the provider
  // (and its first GET) lives under the boundary. Nothing observable renders
  // outside it, so the «Загрузка...» fallback stays the first visible frame
  // (positions page precedent).
  return (
    <Suspense fallback={<div className="p-4">Загрузка...</div>}>
      <CashboxesPageInner />
    </Suspense>
  );
}
