'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { getMyMasterRecords } from '@memo/api-client';
import type { MyMasterRecordSummary } from '@memo/api-client';
import type { ScheduleAdminDTO } from '@memo/domain';
import { MasterRecordCard } from '@/app/components/shared/record/MasterRecordCard';

/**
 * GH #809 — the master's READ-ONLY «Записи» feed of the event modal (spec
 * «Модалка занятия: режим только-чтение»; both layouts — mobile fullscreen
 * and desktop — render THIS one implementation).
 *
 * Data rides ONLY the master contract (the master screens never touch the
 * admin read addresses): the list comes from getMyMasterRecords narrowed to
 * THIS activity's date (the key sits in the ['my-master', …] offline
 * persistence family — the feed renders from the cached list offline).
 * Each row is the SHARED MasterRecordCard (header from the cached summary,
 * expandable composition via getMyMasterRecord — by-id stays outside the
 * persisted family).
 */
export function MasterRecordsFeed({ activity }: MasterRecordsFeedProps) {
  // The activity's records — the master's own rows on THIS activity's day.
  // The date range is REQUIRED by the contract; the feed narrows to one day.
  const { data: recordsPage, isLoading } = useQuery({
    // Nested under the ['records'] family (SSE invalidations reach it), tagged
    // 'my-master' for the offline persister (lists only).
    queryKey: ['records', 'my-master', 'activity', activity.id],
    queryFn: () =>
      getMyMasterRecords({
        date_from: activity.date,
        date_to: activity.date,
        activity_id: activity.id,
      }),
  });
  const records: MyMasterRecordSummary[] = recordsPage?.items ?? [];

  const fillPct =
    activity.capacity > 0 ? Math.min(activity.occupied / activity.capacity, 1) : 0;

  return (
    <div className="flex flex-col" data-testid="master-records-feed">
      {/* The seat-capacity header — the same grammar as the admin feed's. */}
      <div
        className="px-4 py-3 border-b"
        style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}
      >
        <div className="text-xs mb-1.5" style={{ color: 'var(--ink-mid)' }}>
          {activity.capacity === 0 ? `Запись закрыта · ${activity.occupied}` : 'Места занятия'}
        </div>
        {activity.capacity > 0 && (
          <div className="flex items-center gap-2">
            <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--line)' }}>
              <div
                className="h-full rounded-full"
                style={{ width: `${fillPct * 100}%`, backgroundColor: 'var(--brand)' }}
              />
            </div>
            <span
              className="text-xs font-semibold tabular-nums shrink-0"
              style={{ color: 'var(--ink-mid)' }}
            >
              {activity.occupied}/{activity.capacity}
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 p-3">
        {isLoading && (
          <div className="px-4 py-6 text-sm text-center" style={{ color: 'var(--ink-light)' }}>
            Загрузка…
          </div>
        )}
        {records.map((record) => (
          <MasterRecordCard key={record.id} record={record} />
        ))}
        {!isLoading && records.length === 0 && (
          <div className="px-4 py-6 text-sm text-center" style={{ color: 'var(--ink-light)' }}>
            Записей ещё нет
          </div>
        )}
      </div>
    </div>
  );
}

interface MasterRecordsFeedProps {
  /** The opened grid activity — date/capacity/occupied display + the feed filter. */
  activity: ScheduleAdminDTO;
}
