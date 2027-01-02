'use client';

import React from 'react';
import Link from 'next/link';
import { CertificatePayments, certificatePaidAmount, useCertificatePayments } from '@/app/components/shared/record/blocks/CertificatePayments';
import type { PaymentResponse, RecordView } from '@memo/api-client';
import { parseLocalISO, formatTime } from '@/lib/datetime';
import { DiamondIcon } from '@/app/components/shared/DiamondIcon';
import { StatusBadge } from '@/app/components/shared/StatusBadge';
import { safeStatus } from '@/app/lib/status-utils';
import { formatPrice, formatDateRu } from './recordColumns';

// #850: a payment IS a cashbox income — the row reads cashbox_name; the
// legacy method enum is gone from the display (the same contract constant
// as RecordPaymentsTable).
const LEGACY_CASHBOX_LABEL = 'Касса не указана';

export interface RecordDetailsBodyProps {
  /** The selected denormalized row — every display field reads it (GH #213 §6.3). */
  record: RecordView;
  /** Per-record payments from useRecordData. */
  payments: PaymentResponse[];
  /** Client name tap — opens ClientQuickCard (desktop panel + mobile stage). */
  onClientClick?: (clientId: string) => void;
}

/**
 * The record-details body shared by the desktop 360px panel and the mobile
 * fullscreen Modal (#808 part 1b, spec «Записи (/records)»). Extracted
 * VERBATIM from the pre-#808 panel markup — the desktop DOM stays
 * byte-identical (fragment children sit in the panel's space-y-4 wrapper
 * exactly where the inline cards used to be); the mobile stage renders the
 * same body inside the fullscreen Modal. No duplicated markup.
 */
export function RecordDetailsBody({ record, payments, onClientClick }: RecordDetailsBodyProps) {
  const { data: certificatePayments } = useCertificatePayments(record.id);
  const total =record.visits.reduce((s, v) => s + (v.custom_price ?? v.price), 0);

  const certificatePaid = certificatePaidAmount(certificatePayments);
  const due = Math.max(0, total - certificatePaid - payments.reduce((sum, payment) => sum + payment.amount, 0));

  return (
    <>
      {/* Client Card */}
      <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}>
        <div className="text-xs mb-1" style={{ color: 'var(--ink-light)' }}>Клиент</div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (record.client_id) onClientClick?.(record.client_id);
          }}
          className="text-sm font-medium transition-colors"
          style={{ color: 'var(--brand)' }}
        >
          {record.client_name ?? '—'}
        </button>
      </div>

      {/* Activity Card */}
      <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}>
        <div className="text-xs mb-1" style={{ color: 'var(--ink-light)' }}>Занятие</div>
        <div className="text-sm font-medium flex items-center gap-2" style={{ color: 'var(--ink)' }}>
          {record.is_private ? <DiamondIcon className="shrink-0" /> : null}
          <span>{record.service_title ?? '—'}</span>
        </div>
        {record.activity_start && (() => {
          const parsed = parseLocalISO(record.activity_start);
          return (
            <div className="text-xs mt-1" style={{ color: 'var(--ink-light)' }}>
              {formatDateRu(parsed.date)} · {formatTime(parsed.startMinutes)}
            </div>
          );
        })()}
        <div className="text-xs" style={{ color: 'var(--ink-light)' }}>
          <span>{record.location_name ?? '—'}</span>
          {' · '}
          <span>{record.master_name ?? '—'}</span>
        </div>
        <div className="mt-2">
          <StatusBadge status={safeStatus(record.status)} />
        </div>
      </div>

      {/* Visitors & Pricing */}
      <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}>
        <div className="text-xs mb-2" style={{ color: 'var(--ink-light)' }}>Посетители и цены</div>
        <div className="space-y-2">
          {record.visits.map((visit) => (
            <div key={visit.id} className="flex justify-between items-center text-sm">
              <div className="flex items-center gap-2">
                <span style={{ color: 'var(--ink)' }}>Посетитель</span>
              </div>
              <span className="font-medium" style={{ color: 'var(--ink)' }}>{formatPrice(visit.custom_price ?? visit.price)}</span>
            </div>
          ))}
          <div className="border-t pt-2 mt-2 flex justify-between text-sm font-semibold" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>
            <span>Итого</span>
            <span>{formatPrice(total)}</span>
          </div>
        </div>
      </div>

      {/* Payments */}
      <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}>
        <div className="text-xs mb-2" style={{ color: 'var(--ink-light)' }}>Оплата</div>
        <CertificatePayments recordId={record.id} due={record.status === 'cancelled' ? 0 : due} />
        {certificatePaid > 0 && due > 0 && (
          <Link className="text-sm underline" href={`/records/${record.id}`}>Внести денежную доплату</Link>
        )}
        {payments.length > 0 ? (
          <div className="space-y-2">
            {payments.map((payment) => (
              <div key={payment.id} className="flex justify-between items-center text-sm">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span style={{ color: 'var(--ink-mid)' }}>{payment.cashbox_name ?? LEGACY_CASHBOX_LABEL}</span>
                </div>
                <span className="font-medium text-emerald-600">{formatPrice(payment.amount)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm" style={{ color: 'var(--ink-light)' }}>{certificatePaid ? 'Нет денежных платежей' : 'Нет платежей'}</div>
        )}
      </div>

      {/* Comment */}
      {record.comment && (
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}>
          <div className="text-xs mb-1" style={{ color: 'var(--ink-light)' }}>Комментарий</div>
          <div className="text-sm" style={{ color: 'var(--ink-mid)' }}>{record.comment}</div>
        </div>
      )}
    </>
  );
}
