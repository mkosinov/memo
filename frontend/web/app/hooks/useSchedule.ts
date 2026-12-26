'use client';

import { useMemo, useCallback, useEffect, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { getPublicActivities, getPublicMasters, getPublicServices, getPublicLocations } from '@memo/api-client';
import type { PaginatedResponse } from '@memo/api-client';
import type { ScheduleIndex } from '@memo/domain';
import { buildWebSchedule, type WebScheduleDTO } from '@/app/lib/mappers/buildSchedule';
import { toScheduleView } from '@/app/lib/mappers/to-schedule-vm';
import type { ScheduleView, ScheduleFiltersView } from '@/app/lib/model/view/schedule';
import type { ActivityResponse, ServicePublicResponse, MasterPublicResponse, LocationPublicResponse } from '@memo/api-client';
import { addDays, businessDate, businessTimeSecondKey, calendarDateKey } from '@/app/lib/business-time';

export interface UseScheduleResult {
  schedules: ScheduleView[];
  getByDate: (date: string, locationId?: string) => ScheduleView[];
  isLoading: boolean;
  error: Error | null;
}

export function computeDateRange(filters: ScheduleFiltersView): { date_from: string; date_to: string } {
  // GH #727: dates are the studio's calendar dates, keyed from the calendar
  // fields (toISOString() would give the UTC date).
  const today = businessDate();
  const dateFrom = filters.dateStart ?? calendarDateKey(today);
  const dateTo = filters.dateEnd ?? calendarDateKey(addDays(today, 30));
  return { date_from: dateFrom, date_to: dateTo };
}

export function useSchedule(
  filters: ScheduleFiltersView = {},
  // GH #708, spec §4: '/' mounts twice (Suspense fallback, then the real
  // page) — the fallback passes enabled: false, so only the real page
  // requests activities (staleTime: 0, #680): one request per page open.
  options: { enabled?: boolean } = {},
): UseScheduleResult {
  const [clockTick, setClockTick] = useState(0);
  const { date_from, date_to } = computeDateRange(filters);
  const enabled = options.enabled ?? true;

  const queries = useQueries({
    queries: [
      {
        // #600: anonymous public list (ADR-015) — staff route is auth-guarded.
        queryKey: ['activities', 'public', date_from, date_to],
        queryFn: () => getPublicActivities({ date_from, date_to, per_page: 100 }),
        enabled,
        staleTime: 0,
        refetchInterval: 60_000,
        // #680: refetch as soon as the tab is visible again — the production
        // global default turns this off (providers.tsx); this query leans on
        // its own staleTime: 0.
        refetchOnWindowFocus: true,
      },
      {
        // #606: anonymous public services dictionary (bare array) — the
        // staff-guarded paginated /services getter stays for admin-session
        // consumers (ServicesContext, PhotoModal), not for the web form.
        queryKey: ['services'],
        queryFn: () => getPublicServices(),
        enabled,
        staleTime: 300_000,
        gcTime: 600_000,
      },
      {
        // #606: anonymous public masters dictionary (bare array) — the
        // staff-guarded paginated /masters getter is gone from the client.
        queryKey: ['masters'],
        queryFn: () => getPublicMasters(),
        enabled,
        staleTime: 300_000,
        gcTime: 600_000,
      },
      {
        // #601: anonymous public dictionary (bare array) — hidden and
        // archived locations are excluded server-side; the staff-guarded
        // paginated list is gone from the web.
        queryKey: ['locations'],
        queryFn: () => getPublicLocations(),
        enabled,
        staleTime: 300_000,
        gcTime: 600_000,
      },
    ],
  });

  const index: ScheduleIndex<WebScheduleDTO> | null = useMemo(() => {
    if (queries.some((q) => q.isLoading || q.isError)) return null;
    const rawData = queries.map((q) => q.data);
    // The activities list endpoint returns the paginated envelope
    // ({items, total}) — consume .items; #601/#606: the public location,
    // masters and services dictionaries are BARE arrays (no envelope).
    const activities = (rawData[0] as PaginatedResponse<ActivityResponse> | undefined)?.items ?? [];
    const services = (rawData[1] as ServicePublicResponse[] | undefined) ?? [];
    const masters = (rawData[2] as MasterPublicResponse[] | undefined) ?? [];
    const locations = (rawData[3] as LocationPublicResponse[] | undefined) ?? [];
    return buildWebSchedule(
      activities,
      new Map(services.map((s) => [s.id, s])),
      new Map(masters.map((m) => [m.id, m])),
      new Map(locations.map((l) => [l.id, l])),
      { dateFrom: date_from, dateTo: date_to },
    );
  }, [queries.map((q) => q.data)]);

  const allSchedules: ScheduleView[] = useMemo(() => {
    if (!index) return [];
    return Array.from(index.byId.values()).map(toScheduleView);
  }, [index]);

  const nowKey = businessTimeSecondKey();
  const hasVisibleArtPoint = allSchedules.some(
    (item) => item.locationKind === 'art_point' && item.cutoffKey && item.cutoffKey > nowKey,
  );
  useEffect(() => {
    if (!hasVisibleArtPoint) return;
    const timer = setInterval(() => setClockTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [hasVisibleArtPoint]);
  void clockTick;
  const visibleSchedules = useMemo(
    () => allSchedules.filter((item) => item.locationKind !== 'art_point' || !item.cutoffKey || item.cutoffKey > nowKey),
    [allSchedules, nowKey],
  );

  const getByDate = useCallback(
    (date: string, locationId = 'all'): ScheduleView[] => {
      if (!index) return [];
      const ids = index.byLocation[locationId]?.byDate.get(date) ?? [];
      return ids.map((id: string) => toScheduleView(index.byId.get(id)!)).filter(Boolean)
        .filter((item) => item.locationKind !== 'art_point' || !item.cutoffKey || item.cutoffKey > nowKey);
    },
    [index, nowKey],
  );

  const error = queries.find((q) => q.error)?.error ?? null;

  return {
    schedules: visibleSchedules,
    getByDate,
    isLoading: queries.some((q) => q.isLoading),
    error: error instanceof Error ? error : error ? new Error(String(error)) : null,
  };
}
