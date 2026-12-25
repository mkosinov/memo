'use client';

import React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CashboxOperationsTable } from './components/CashboxOperationsTable';
import { useCashboxLatestOperation } from '@/hooks/useCashboxOperations';
import { formatKopecks } from '@/app/lib/format/money';

/**
 * «История кассы» — the per-cashbox operation ledger (GH #850 Task 8,
 * dispatch 1; entered from the directory's «История» row link).
 *
 * The header reads the NEWEST ledger row (useCashboxLatestOperation — page 1
 * with per_page 1 under the server-fixed posted_at DESC order): its
 * balance_after_kopecks IS the current balance (the ledger is append-only)
 * and its cashbox_name is the latest snapshot — there is no
 * GET /cashboxes/{id} route. An empty ledger (a fresh cashbox) renders the
 * name fallback and 0,00 ₽.
 *
 * A NEGATIVE balance is additionally marked «Расхождение» (spec «Сбои и
 * восстановление»: «отрицательный — со знаком и пояснением "Расхождение"» —
 * a payment reversal can outdraw the cashbox).
 *
 * The actions slot in the header is RESERVED layout room for the manual
 * operations («Начальный остаток» / «Сверить остаток» / «Снять») arriving in
 * the next dispatch — this dispatch ships the history surface only.
 */

function CashboxHistoryPageInner({ cashboxId }: { cashboxId: string }) {
  const latest = useCashboxLatestOperation(cashboxId);

  const newest = latest.data?.items[0] ?? null;
  const cashboxName = newest?.cashbox_name ?? 'Касса';
  const balance = newest?.balance_after_kopecks ?? 0;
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

        {/* Reserved for the Task 8 manual-ops actions (dispatch 2):
            «Начальный остаток» / «Сверить остаток» / «Снять». */}
        <div
          className="flex items-center gap-2 shrink-0"
          data-testid="cashbox-manual-ops-slot"
        />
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
