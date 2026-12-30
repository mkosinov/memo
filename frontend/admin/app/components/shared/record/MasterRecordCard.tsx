'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { User } from 'lucide-react';
import { getMyMasterRecord } from '@memo/api-client';
import type {
  MyMasterRecordSummary,
  MyMasterRecordDetail,
  VisitResponse,
  PaymentResponse,
} from '@memo/api-client';
import { StatusBadge } from '@/app/components/shared/StatusBadge';
import { RecordSummary } from '@/app/components/shared/record/blocks/RecordSummary';
import { RecordVisitsTable } from '@/app/components/shared/record/blocks/RecordVisitsTable';
import { RecordPaymentsTable } from '@/app/components/shared/record/blocks/RecordPaymentsTable';

/**
 * GH #809 — ONE master record card shared by BOTH read screens: the event
 * modal's «Записи» feed and the «Мои записи» page (spec: the same read
 * grammar everywhere, no duplicated card markup).
 *
 * The header (client · MASKED phone, named visitor lines, comment preview,
 * status + payment chip) renders from the cached LIST row; tapping expands
 * the read composition — RecordSummary + RecordVisitsTable +
 * RecordPaymentsTable in their read-only modes, fed by the by-id master
 * contract (getMyMasterRecord). The by-id query key root
 * ('master-record-detail') sits OUTSIDE the ['my-master', …] offline
 * persistence family — the full visits/payments tables are the online-only
 * block (spec: детails render offline from the cached list summary only).
 *
 * Mutation callbacks are required props of the shared blocks — the card
 * passes loud never-call no-ops: read-only mode renders no mutational
 * surface, so only a future regression could fire these, and the rejection
 * makes it visible instead of silently swallowing.
 */

const READ_ONLY_NEVER: () => Promise<never> = () =>
  Promise.reject(new Error('master views are read-only (#809)'));

export function MasterRecordCard({
  record,
  defaultExpanded = false,
}: {
  record: MyMasterRecordSummary;
  /** The modal feed opens rows pre-expanded? Default collapsed. */
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const toggle = () => setExpanded((prev) => !prev);

  return (
    <div
      className="rounded-lg border overflow-hidden"
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
      data-testid={`master-record-card-${record.id}`}
    >
      <button
        type="button"
        onClick={toggle}
        className="w-full text-left px-3 py-2.5 flex items-start justify-between gap-2 transition-colors hover:bg-surface"
        aria-expanded={expanded}
        data-testid={`master-record-toggle-${record.id}`}
      >
        <div className="min-w-0">
          {/* The client line — name · MASKED phone (the mask arrived from
              the server; the full number never leaves the master contract). */}
          <div className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
            {record.client_name ?? 'Без клиента'}
            {record.client_phone && (
              <span className="text-ink-light font-normal"> · {record.client_phone}</span>
            )}
          </div>
          {/* Named visitors one per line with the person icon — the same
              grammar as the admin feed's rows (the icon marks VISITOR lines). */}
          {record.visits.some((v) => v.visitor_name) && (
            <div className="mt-1 space-y-0.5">
              {record.visits
                .filter((v) => v.visitor_name)
                .map((v) => (
                  <div key={v.id} className="flex items-center gap-1.5 text-xs text-ink-mid">
                    <User size={12} className="shrink-0" />
                    <span className="truncate">{v.visitor_name}</span>
                  </div>
                ))}
            </div>
          )}
          {record.comment && (
            <div className="mt-1 text-xs italic truncate" style={{ color: 'var(--ink-light)' }}>
              {record.comment}
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <StatusBadge status={record.status} />
          {record.total > 0 && (
            <span
              className="text-xs whitespace-nowrap"
              style={{
                color: record.paid >= record.total
                  ? 'var(--success, #6B8E6E)'
                  : record.paid > 0
                    ? 'var(--warning, #C99A2E)'
                    : 'var(--ink-light)',
              }}
            >
              {record.paid > 0 ? `${record.paid} из ${record.total} ₽` : 'не оплачено'}
            </span>
          )}
        </div>
      </button>

      {expanded && <MasterRecordComposition recordId={record.id} />}
    </div>
  );
}

/** The expanded read blocks — summary + visits + payments, fed by the
 * by-id master contract (online-only: not in the offline persistence set). */
export function MasterRecordComposition({ recordId }: { recordId: string }) {
  const { data: detail, isLoading } = useQuery({
    // Key root OUTSIDE the ['my-master', …] family — by-id details are never
    // persisted offline (spec: полные таблицы визитов/платежей — только онлайн).
    queryKey: ['master-record-detail', recordId],
    queryFn: () => getMyMasterRecord(recordId),
  });

  if (isLoading) {
    return (
      <div className="px-3 py-3 text-sm" style={{ color: 'var(--ink-light)' }}>
        Загрузка состава…
      </div>
    );
  }
  if (!detail) return null;

  return <MasterRecordCompositionBody detail={detail} />;
}

function MasterRecordCompositionBody({ detail }: { detail: MyMasterRecordDetail }) {
  // The shared blocks consume VisitResponse/PaymentResponse shapes — map the
  // master rows onto them (ids ride the master contract; the display fields
  // resolve via the overrides below, no admin dictionary reads).
  const visitRows: VisitResponse[] = detail.visits.map((v) => ({
    id: v.id,
    record_id: detail.id,
    visitor_id: v.visitor_id,
    tariff_id: v.tariff_id,
    price: v.price,
    custom_price: v.custom_price,
    status: v.status,
    created_at: '',
    updated_at: '',
  }));
  const visitorsMap = new Map(
    detail.visits
      .filter((v) => v.visitor_id)
      .map((v) => [v.visitor_id!, { name: v.visitor_name ?? 'Аноним', age: null as number | null }]),
  );
  const tariffTitleById = Object.fromEntries(
    detail.visits
      .filter((v) => v.tariff_id)
      .map((v) => [v.tariff_id!, v.tariff_title ?? '—']),
  );
  const paymentRows: PaymentResponse[] = detail.payments.map((p) => ({
    id: p.id,
    record_id: detail.id,
    amount: p.amount,
    method: p.method as PaymentResponse['method'],
    created_at: p.created_at ?? '',
    updated_at: '',
    // #850: the REAL cashbox label from the master contract (both null on
    // a legacy payment — RecordPaymentsTable's read-only cell renders
    // «Касса не указана», the same fallback as the admin surfaces).
    cashbox_id: p.cashbox_id,
    cashbox_name: p.cashbox_name,
  }));

  return (
    <div className="border-t px-3 py-3 space-y-3" style={{ borderColor: 'var(--line)' }}>
      <RecordSummary
        totalCost={detail.total}
        totalPaid={detail.paid}
        seats={detail.seats}
        status={detail.status}
      />
      {visitRows.length > 0 && (
        <RecordVisitsTable
          visits={visitRows}
          visitorsMap={visitorsMap}
          tariffs={[]}
          totalCost={detail.total}
          clientId={detail.client_name ?? ''}
          isReadOnly
          onAddVisit={READ_ONLY_NEVER}
          onPatchVisit={READ_ONLY_NEVER}
          onDeleteVisit={READ_ONLY_NEVER}
          onChangeVisitor={READ_ONLY_NEVER}
          onConvertAnonymousVisit={READ_ONLY_NEVER}
          tariffTitleById={tariffTitleById}
        />
      )}
      <RecordPaymentsTable
        payments={paymentRows}
        recordId={detail.id}
        isReadOnly
        onAddPayment={READ_ONLY_NEVER}
        onPatchPayment={READ_ONLY_NEVER}
        onDeletePayment={READ_ONLY_NEVER}
      />
    </div>
  );
}
