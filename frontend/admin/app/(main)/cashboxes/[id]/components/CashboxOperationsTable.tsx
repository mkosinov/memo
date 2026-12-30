'use client';

import React, { useMemo } from 'react';
import type { CashboxOperation } from '@memo/api-client';
import { useCashboxOperations } from '@/hooks/useCashboxOperations';
import { DataTable } from '@/app/components/shared/DataTable';
import { ErrorState } from '@/app/components/error';
import { formatKopecks } from '@/app/lib/format/money';
import type { ColumnDef } from '@/app/components/shared/tableTypes';

/**
 * Type-badge mapping for the operation ledger (GH #850 Task 8 dispatch 1,
 * spec Visual Compliance Checks: типы «различимы текстом и знаком суммы»).
 *
 * operation_type alone does not pick the word — the dispatch pairs the type
 * with its sign/reason:
 *  - `payment` / `commission` map one-to-one;
 *  - `reversal` rows arrive as the NEGATED original posting
 *    (backend cashbox_posting: amount = -original.amount_kopecks), so the
 *    sign names the undone half: negative = a receipt undone, positive = a
 *    commission undone;
 *  - `withdrawal` is the manual money-out;
 *  - `adjustment` reads as «Начальный остаток» when its reason says so
 *    (startsWith — the manual-ops form pre-fills exactly that string), else
 *    «Корректировка».
 */

export type OperationBadgeTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface OperationBadgeInfo {
  label: string;
  tone: OperationBadgeTone;
}

const INITIAL_BALANCE_REASON = 'Начальный остаток';

export function operationBadgeInfo(
  op: Pick<CashboxOperation, 'operation_type' | 'amount_kopecks' | 'reason'>,
): OperationBadgeInfo {
  switch (op.operation_type) {
    case 'payment':
      return { label: 'Поступление', tone: 'success' };
    case 'commission':
      return { label: 'Комиссия', tone: 'warning' };
    case 'reversal':
      return op.amount_kopecks < 0
        ? { label: 'Отмена поступления', tone: 'neutral' }
        : { label: 'Отмена комиссии', tone: 'neutral' };
    case 'withdrawal':
      return { label: 'Снятие', tone: 'danger' };
    case 'adjustment':
      return (op.reason ?? '').startsWith(INITIAL_BALANCE_REASON)
        ? { label: 'Начальный остаток', tone: 'neutral' }
        : { label: 'Корректировка', tone: 'neutral' };
  }
}

// Tone → badge colors, the design-system badge pattern (rounded-full px-2
// py-0.5 text-xs font-medium) on CSS vars — the cashboxColumns status-chip
// precedent, dark-mode safe. No token exists for a warning BACKGROUND, so
// the warning tone keeps the neutral surface with a warning text.
const TONE_STYLES: Record<OperationBadgeTone, { backgroundColor: string; color: string }> = {
  success: { backgroundColor: 'var(--success-bg, #dcfce7)', color: 'var(--success, #16a34a)' },
  warning: { backgroundColor: 'var(--surface)', color: 'var(--warning)' },
  danger: { backgroundColor: 'var(--surface)', color: 'var(--danger)' },
  neutral: { backgroundColor: 'var(--surface)', color: 'var(--ink-mid)' },
};

function OperationTypeBadge({ op }: { op: CashboxOperation }) {
  const info = operationBadgeInfo(op);
  return (
    <span
      data-testid={`operation-type-${op.operation_type}`}
      className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap"
      style={TONE_STYLES[info.tone]}
    >
      {info.label}
    </span>
  );
}

/** «Когда»: ru-RU date + HH:MM — the AuditLogTable formatWhen precedent. */
function formatPostedAt(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString('ru-RU')} ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Money cell — color follows the sign (money in green, out danger), the
 *  digits are the shared formatKopecks of the SIGNED kopecks (Intl supplies
 *  the minus; positives stay bare, spec: «знаком суммы»). */
function SignedAmount({ kopecks }: { kopecks: number }) {
  const color =
    kopecks > 0 ? 'var(--success, #16a34a)' : kopecks < 0 ? 'var(--danger)' : 'var(--ink-mid)';
  return (
    <span style={{ color }} className="whitespace-nowrap">
      {formatKopecks(kopecks)}
    </span>
  );
}

/** The originating-payment link cell — present ONLY while the payment
 *  exists (the backend nulls it once the payment is hard-deleted; the row
 *  itself always stays). record_id is the admin-UI link target (the
 *  CashboxOperationPaymentLink contract): /records preserves unmanaged
 *  URL params, so ?record= rides along for the records screen. */
function PaymentLink({ op }: { op: CashboxOperation }) {
  if (op.sale_id) {
    return <span className="text-sm">Товарный заказ {op.sale_id}</span>;
  }
  if (!op.payment) {
    return <span style={{ color: 'var(--ink-light)' }}>—</span>;
  }
  return (
    <a
      href={`/records?record=${op.payment.record_id}`}
      data-testid="operation-payment-link"
      className="text-sm transition-colors hover:opacity-80"
      style={{ color: 'var(--brand)' }}
      onClick={(e) => e.stopPropagation()}
    >
      К записи
    </a>
  );
}

const MISSING = <span style={{ color: 'var(--ink-light)' }}>—</span>;

/**
 * The cashbox operation ledger table (GH #850 Task 8 dispatch 1) — thin
 * wiring over the shared DataTable, the AuditLogTable shape (read-only
 * ledger: `actions={() => []}`).
 *
 * Row order is EXACTLY the API's (posted_at DESC, id DESC — spec «API и
 * безопасность»: «UI сохраняет этот порядок»): every column is
 * `sortable: false` and the hook never re-sorts client-side.
 *
 * Failure semantics (spec «Сбои и восстановление»): the initial load error
 * renders the DataTable's unified error row; a PAGINATION-page error keeps
 * the already-shown rows (keepPreviousData) and the inline ErrorState strip
 * below carries the retry — loaded pages are never hidden.
 */
export function CashboxOperationsTable({ cashboxId }: { cashboxId: string }) {
  const tableState = useCashboxOperations(cashboxId);

  // §6.15 — static column set; every cell reads only its row.
  const columns = useMemo<ColumnDef<CashboxOperation>[]>(
    () => [
      {
        key: 'posted_at',
        label: 'Дата',
        defaultVisible: true,
        sortable: false, // server-fixed posted_at DESC, id DESC
        render: (op) => (
          <span style={{ color: 'var(--ink-mid)' }} className="whitespace-nowrap">
            {formatPostedAt(op.posted_at)}
          </span>
        ),
      },
      {
        key: 'type',
        label: 'Тип',
        defaultVisible: true,
        sortable: false,
        render: (op) => <OperationTypeBadge op={op} />,
      },
      {
        key: 'amount',
        label: 'Сумма',
        defaultVisible: true,
        sortable: false,
        align: 'right',
        render: (op) => <SignedAmount kopecks={op.amount_kopecks} />,
      },
      {
        key: 'balance_after',
        label: 'Остаток после операции',
        defaultVisible: true,
        sortable: false,
        align: 'right',
        render: (op) => (
          <span style={{ color: 'var(--ink-mid)' }} className="whitespace-nowrap">
            {formatKopecks(op.balance_after_kopecks)}
          </span>
        ),
      },
      {
        key: 'service',
        label: 'Услуга',
        defaultVisible: true,
        sortable: false,
        // Posting-time service snapshot — renames/archives never rewrite it;
        // manual rows have none.
        render: (op) =>
          op.service_name ? (
            <span style={{ color: 'var(--ink)' }}>{op.service_name}</span>
          ) : (
            MISSING
          ),
      },
      {
        key: 'payment',
        label: 'Платёж',
        defaultVisible: true,
        sortable: false,
        render: (op) => <PaymentLink op={op} />,
      },
      {
        key: 'reason',
        label: 'Причина',
        defaultVisible: true,
        sortable: false,
        render: (op) =>
          op.reason ? <span style={{ color: 'var(--ink)' }}>{op.reason}</span> : MISSING,
      },
      {
        key: 'actor',
        label: 'Автор',
        defaultVisible: true,
        sortable: false,
        // actor_id null = the migration backfill; a live actor renders the
        // id the row carries (no name join exists in the contract yet).
        render: (op) => (
          <span style={{ color: 'var(--ink-mid)' }}>
            {op.actor_id ?? 'Система (миграция)'}
          </span>
        ),
      },
    ],
    [],
  );

  const hasRows = tableState.items.length > 0;

  return (
    <div>
      {hasRows && tableState.error && (
        <ErrorState
          error={tableState.error}
          onRetry={tableState.refetch}
          title="Не удалось загрузить страницу истории"
          variant="inline"
        />
      )}
      <DataTable<CashboxOperation>
        storageKey="cashbox-operations-columns"
        columns={columns}
        tableState={tableState}
        actions={() => []} // the ledger is immutable — no row actions
        emptyLabel="Операций ещё не было"
        rowKey={(op) => op.id}
        rowTestId={(op) => `cashbox-operation-row-${op.id}`}
      />
    </div>
  );
}
