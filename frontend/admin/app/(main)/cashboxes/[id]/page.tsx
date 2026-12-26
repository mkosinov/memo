'use client';

import React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CashboxOperationsTable } from './components/CashboxOperationsTable';
import { CashboxManualOps } from './components/CashboxManualOps';
import { useCashboxCurrent } from '@/hooks/useCashboxOperations';
import { formatKopecks } from '@/app/lib/format/money';

/**
 * «История кассы» — the per-cashbox operation ledger (GH #850 Task 8,
 * dispatch 1; entered from the directory's «История» row link).
 *
 * The header reads the narrowed directory query (useCashboxCurrent —
 * GET /cashboxes?id=<uuid>&status=all, dispatch 2): the CURRENT name, the
 * LIVE balance_kopecks and operations_count in one row — a ledger-row header
 * would show a posting-time name snapshot and miss a fresh cashbox entirely.
 * An unknown id (empty items / failed query) renders the «Касса» fallback
 * and 0,00 ₽.
 *
 * A NEGATIVE balance is additionally marked «Расхождение» (spec «Сбои и
 * восстановление»: «отрицательный — со знаком и пояснением "Расхождение"» —
 * a payment reversal can outdraw the cashbox).
 *
 * The header actions are the manual operations (CashboxManualOps —
 * «Начальный остаток» / «Сверить остаток» / «Снять»; admin-only, the
 * component renders nothing without cashboxes:write). A successful POST
 * invalidates the ['cashboxes'] prefix, so this header, the ledger below
 * AND the directory refresh together.
 */

function CashboxHistoryPageInner({ cashboxId }: { cashboxId: string }) {
  const current = useCashboxCurrent(cashboxId);

  const cashbox = current.data?.items[0] ?? null;
  const cashboxName = cashbox?.name ?? 'Касса';
  const balance = cashbox?.balance_kopecks ?? 0;
  const isDiscrepancy = balance < 0;

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <div className="flex justify-between items-center gap-4">
        <div className="min-w-0">
          <Link
            href="/cashboxes"
            data-testid="cashbox-history-back"
            className="text-sm inline-flex items-center gap-1 transition-colors hover:opacity-80"
            style={{ color: 'var(--brand)' }}
          >
            ← Назад к кассам
          </Link>
          <h1 className="text-lg font-semibold mt-1" style={{ color: 'var(--ink)' }}>
            История кассы — {cashboxName}
          </h1>
          <div className="flex items-center gap-2 text-sm mt-0.5">
            <span style={{ color: 'var(--ink-light)' }}>Баланс:</span>
            <span
              data-testid="cashbox-history-balance"
              className="font-medium"
              style={{ color: isDiscrepancy ? 'var(--danger)' : 'var(--ink)' }}
            >
              {formatKopecks(balance)}
            </span>
            {isDiscrepancy && (
              <span
                data-testid="cashbox-discrepancy"
                className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium"
                style={{ backgroundColor: 'var(--surface)', color: 'var(--danger)' }}
              >
                Расхождение
              </span>
            )}
          </div>
        </div>

        {/* Task 8 dispatch 2: the manual-ops actions (admin-only) live here. */}
        <div
          className="flex items-center gap-2 shrink-0"
          data-testid="cashbox-manual-ops-slot"
        >
          <CashboxManualOps
            cashboxId={cashboxId}
            cashboxName={cashboxName}
            balanceKopecks={balance}
            operationsCount={cashbox?.operations_count ?? null}
          />
        </div>
      </div>

      {/* Table card */}
      <div
        className="rounded-xl border overflow-hidden"
        style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
      >
        <CashboxOperationsTable cashboxId={cashboxId} />
      </div>
    </div>
  );
}

export default function CashboxHistoryPage() {
  // [id] route param — sync object in the App Router (Next 14); an absent id
  // (a hand-typed bad URL) renders nothing instead of fetching with ''.
  const params = useParams<{ id: string }>();
  const cashboxId = typeof params?.id === 'string' ? params.id : '';
  if (!cashboxId) return null;
  return <CashboxHistoryPageInner cashboxId={cashboxId} />;
}
