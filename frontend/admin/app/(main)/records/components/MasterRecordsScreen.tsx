'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery, onlineManager } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getMyMasterRecords } from '@memo/api-client';
import type { MyMasterRecordSummary } from '@memo/api-client';
import { getMonday, parseLocalISO, toISODate } from '@/lib/datetime';
import { formatDateRu } from './recordColumns';
import { MasterRecordCard } from '@/app/components/shared/record/MasterRecordCard';
import { OfflineBanner } from '@/app/components/shared/OfflineBanner';

/**
 * GH #809 — the master's «Мои записи» screen (spec «Экран „Мои записи"»):
 * ONLY the master's own records, READ-ONLY — no admin filters, no deletion,
 * no profile jumps. The records load through the master contract on a
 * REQUIRED date range (the screen pages by periods — week steps, the URL
 * stays clean); the list groups by day FROM THE NEAREST (newest day first).
 * A record card expands into the read composition (the SHARED
 * MasterRecordCard — the same card the event modal's feed renders).
 *
 * One component serves BOTH layouts (spec: desktop = a simplified view of
 * THE SAME screen; no separate desktop list component) — the card grammar
 * reflows by container width.
 *
 * Offline (offline-layer 1): the LIST key sits in the ['my-master', …]
 * persistence family, so the summaries render from the cache when the
 * network is gone; the expanded compositions (by-id) are online-only —
 * the OfflineBanner rides the screen (Task 7 wiring).
 */

interface DayGroup {
  dateKey: string;
  records: MyMasterRecordSummary[];
}

export function MasterRecordsScreen() {
  // Period paging — LOCAL state (the master screen has no URL filter
  // surface; the default is the current week, Monday..Sunday).
  const [weekStart, setWeekStart] = useState<Date>(() => getMonday(new Date()));
  const shiftWeek = (days: number) =>
    setWeekStart((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() + days);
      return next;
    });

  const from = useMemo(() => toISODate(weekStart), [weekStart]);
  const to = useMemo(() => {
    const sunday = new Date(weekStart);
    sunday.setDate(sunday.getDate() + 6);
    return toISODate(sunday);
  }, [weekStart]);

  const { data: page, isLoading, dataUpdatedAt } = useQuery({
    // ['records'] family (SSE invalidations reach it) + the 'my-master' tag
    // the offline persister selects (lists only).
    queryKey: ['records', 'my-master', from, to],
    queryFn: () => getMyMasterRecords({ date_from: from, date_to: to, per_page: 100 }),
  });
  const records: MyMasterRecordSummary[] = useMemo(() => page?.items ?? [], [page]);

  // The network state — the offline-no-data message reads the SAME source
  // the query cache does (no separate listener to drift).
  const isOnline = useSyncExternalStore(
    onlineManager.subscribe.bind(onlineManager),
    () => onlineManager.isOnline(),
    () => true,
  );

  // Group by the record's activity day, newest day first («от ближайших»).
  const dayGroups = useMemo<DayGroup[]>(() => {
    const byDay = new Map<string, MyMasterRecordSummary[]>();
    for (const record of records) {
      const key = record.activity_start
        ? parseLocalISO(record.activity_start).date
        : '—';
      const bucket = byDay.get(key);
      if (bucket) bucket.push(record);
      else byDay.set(key, [record]);
    }
    return Array.from(byDay.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
      .map(([dateKey, grouped]) => ({ dateKey, records: grouped }));
  }, [records]);

  return (
    <div className="p-4 space-y-4">
      {/* Offline layer 1: no network + cached data → the freshness banner. */}
      <OfflineBanner lastUpdatedAt={dataUpdatedAt} />
      {/* Header + period paging */}
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold" style={{ color: 'var(--ink)' }}>
          Мои записи
        </h1>
        <div
          className="flex items-center rounded-lg border overflow-hidden shrink-0"
          style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
          data-testid="master-records-period"
        >
          <button
            type="button"
            onClick={() => shiftWeek(-7)}
            className="flex items-center justify-center w-9 h-9 transition-colors hover:bg-surface"
            aria-label="Предыдущая неделя"
            data-testid="master-records-period-prev"
          >
            <ChevronLeft size={16} strokeWidth={2} />
          </button>
          <span className="px-2 text-xs font-medium whitespace-nowrap" style={{ color: 'var(--ink)' }}>
            {formatDateRu(from)}
          </span>
          <span className="text-xs px-1" style={{ color: 'var(--ink-light)' }}>—</span>
          <span className="px-2 text-xs font-medium whitespace-nowrap" style={{ color: 'var(--ink)' }}>
            {formatDateRu(to)}
          </span>
          <button
            type="button"
            onClick={() => shiftWeek(7)}
            className="flex items-center justify-center w-9 h-9 transition-colors hover:bg-surface"
            aria-label="Следующая неделя"
            data-testid="master-records-period-next"
          >
            <ChevronRight size={16} strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* The records, grouped by day — newest day first */}
      <div
        className="rounded-xl border overflow-hidden p-3 space-y-4"
        style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
        data-testid="master-records-list"
      >
        {isLoading && (
          <div className="px-4 py-6 text-sm text-center" style={{ color: 'var(--ink-light)' }}>
            Загрузка…
          </div>
        )}
        {!isLoading && records.length === 0 && (
          <div
            className="px-4 py-10 text-sm text-center"
            style={{ color: 'var(--ink-light)' }}
            data-testid={isOnline ? 'master-records-empty' : 'master-records-empty-offline'}
          >
            {/* GH #809 (spec): the two empties are distinct — an empty week
                says «записей пока нет»; a LIVE session with NO data offline
                (nothing cached, cache never masks the outage) explains that
                the data will appear once the network returns. */}
            {isOnline
              ? 'Записей пока нет'
              : 'Нет данных — они появятся при подключении к сети'}
          </div>
        )}
        {dayGroups.map((group) => (
          <div key={group.dateKey} className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide px-1" style={{ color: 'var(--ink-mid)' }}>
              {group.dateKey === '—' ? 'Без даты' : formatDateRu(group.dateKey)}
            </div>
            {group.records.map((record) => (
              <MasterRecordCard key={record.id} record={record} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
