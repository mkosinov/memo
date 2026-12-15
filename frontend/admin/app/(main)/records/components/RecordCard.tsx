'use client';

import React from 'react';
import type { RecordView } from '@memo/api-client';
import { parseLocalISO, formatTime } from '@/lib/datetime';
import { DiamondIcon } from '@/app/components/shared/DiamondIcon';
import { StatusBadge } from '@/app/components/shared/StatusBadge';
import { safeStatus } from '@/app/lib/status-utils';
import { formatPrice, formatDateRu } from './recordColumns';

// #808 spec «Записи (/records)»: below Tailwind md the table row becomes a
// card with the SAME data vocabulary as the desktop row — client, service/
// activity (DiamondIcon for private), date-time via the same
// parseLocalISO/formatDateRu/formatTime formatters, master (the table's
// color dot + the name the detail panel shows), StatusBadge, price — all
// read from the denormalized RecordView fields (no new queries, no new
// fields). The table does not paint rows with the master color (it shows a
// dot), so the card keeps the dot, not a colored background.
//
// The WHOLE card is the touch target and opens the details via onSelect —
// the same selection path the desktop row click uses (part 1b renders the
// fullscreen details from it). The client name is plain text (brand color,
// client-cell vocabulary): a nested button inside the card button would be
// invalid HTML.

export interface RecordCardProps {
  record: RecordView;
  /** Card tap — wired to the table's row-click selection handler. */
  onSelect: (record: RecordView) => void;
}

export function RecordCard({ record, onSelect }: RecordCardProps) {
  const total = record.visits.reduce((s, v) => s + v.price, 0);
  const parsed = record.activity_start ? parseLocalISO(record.activity_start) : null;

  return (
    <button
      type="button"
      data-testid={`record-card-${record.id}`}
      onClick={() => onSelect(record)}
      className="w-full rounded-lg border p-3 text-left transition-colors active:bg-surface"
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
    >
      {/* Date-time + price/status — the table's date and Сумма cells */}
      <div className="flex items-start justify-between gap-2">
        <div className="whitespace-nowrap">
          <div className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
            {parsed ? formatDateRu(parsed.date) : '—'}
          </div>
          {parsed && (
            <div className="text-xs" style={{ color: 'var(--ink-light)' }}>
              {formatTime(parsed.startMinutes)}
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
            {formatPrice(total)}
          </span>
          <StatusBadge status={safeStatus(record.status)} />
        </div>
      </div>

      {/* Client — the client-cell vocabulary (brand color), plain text */}
      <div className="mt-2 text-sm font-medium" style={{ color: 'var(--brand)' }}>
        {record.client_name ?? '—'}
      </div>

      {/* Service/activity — the service cell + DiamondIcon */}
      <div className="mt-1 flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
        {record.is_private ? <DiamondIcon className="shrink-0" /> : null}
        <span>{record.service_title ?? '—'}</span>
      </div>

      {/* Master — the master-cell dot + the name for mobile readability */}
      <div className="mt-2 flex items-center gap-2 text-xs" style={{ color: 'var(--ink-mid)' }}>
        <span
          className="h-3.5 w-3.5 shrink-0 rounded-full"
          style={{ backgroundColor: record.master_color ?? '#999' }}
          title={record.master_name ?? undefined}
        />
        <span>{record.master_name ?? '—'}</span>
      </div>
    </button>
  );
}
