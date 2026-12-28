'use client';

import { useCallback, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getMonday, toISODate, shiftDateKey } from '@/lib/datetime';

// #138: URL as source of truth for /schedule (?view=&date=&col=).
// Spec: docs/specs/2026-07-17-schedule-view-url-state-138-design.md §2.1.
// #808 adds ?location=<id>: the location selected by the Week-view chips
// (mobile week overview); absent/empty = all locations (matches the
// desktop filter semantics of filterLocationIds=[]).
// Single writer of the schedule URL fields: nav steps (view/date/prev/
// next/today) push; the column display toggle and the week-location chip
// replace (no history steps).

export type ScheduleViewMode = 'week' | 'day';
export type ScheduleColumnMode = 'masters' | 'locations';

const VIEW_MODES: readonly string[] = ['week', 'day'];
const COLUMN_MODES: readonly string[] = ['masters', 'locations'];

/** Strict `YYYY-MM-DD` AND a real calendar date. Anything else → null. */
function parseDateParam(raw: string | null): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  // Reject rollovers like 2026-02-31 (Date would silently land in March)
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return null;
  }
  return date;
}

function parseEnumParam<T extends string>(raw: string | null, allowed: readonly string[]): T | null {
  return raw !== null && allowed.includes(raw) ? (raw as T) : null;
}

/** Non-empty opaque id, or null (= param absent / cleared → "all"). */
function parseIdParam(raw: string | null): string | null {
  return raw ? raw : null;
}

/** Today's local midnight. */
function today(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export interface ScheduleView {
  viewMode: ScheduleViewMode;
  selectedDay: Date;
  columnMode: ScheduleColumnMode;
  /** Derived: the Monday (local) of the week containing `?date`. */
  currentWeek: Date;
  /**
   * The location selected by the Week-view chips (`?location=<id>`).
   * null = all locations (param absent).
   */
  weekLocationId: string | null;
  setViewMode(mode: ScheduleViewMode): void;
  setSelectedDay(date: Date): void;
  setColumnMode(mode: ScheduleColumnMode): void;
  /**
   * Week-view location chip: sets or clears `?location=`. Writes replace
   * (display filter, no history step), like setColumnMode.
   */
  setWeekLocationId(id: string | null): void;
  /**
   * Week→day drill-down (date click in the week header): opens an exact
   * date in day view with the given column mode — one push, so Back
   * returns to the week. The explicit date wins over the week→day anchor.
   */
  openDayView(date: Date, columnMode: ScheduleColumnMode): void;
  goToToday(): void;
  prevPeriod(): void;
  nextPeriod(): void;
}

/**
 * Single read/write point for the schedule page URL state.
 * Invalid or missing params silently fall back to defaults
 * (view=week, col=masters, date=today) — no UI error.
 */
export function useScheduleView(locationsOnly = false): ScheduleView {
  const router = useRouter();
  const searchParams = useSearchParams();

  const viewMode = parseEnumParam<ScheduleViewMode>(searchParams.get('view'), VIEW_MODES) ?? 'week';
  const selectedDay = parseDateParam(searchParams.get('date')) ?? today();
  const columnMode = locationsOnly ? 'locations' :
    parseEnumParam<ScheduleColumnMode>(searchParams.get('col'), COLUMN_MODES) ?? 'masters';
  const weekLocationId = parseIdParam(searchParams.get('location'));
  const currentWeek = getMonday(selectedDay);

  /**
   * Latest params as seen by the writer. Initialized from the render snapshot;
   * updated on every write so SEQUENTIAL synchronous writes compose (e.g.
   * Topbar's column-mode select fires setColumnMode + setViewMode in one
   * handler — the second write must build on the first, not on the stale
   * render-time params that would drop the first change).
   */
  const latestParamsRef = useRef<string | null>(null);

  /**
   * One serialized writer: apply param updates on top of the latest params,
   * preserve the others, write the URL once. A null update clears its param.
   */
  const updateParams = useCallback(
    (
      updates: Partial<Record<'view' | 'date' | 'col' | 'location', string | null>>,
      history: 'push' | 'replace',
    ) => {
      const base = latestParamsRef.current ?? searchParams.toString();
      const params = new URLSearchParams(base);
      for (const [key, value] of Object.entries(updates)) {
        if (value === null) {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      }
      latestParamsRef.current = params.toString();
      const url = `/schedule?${params.toString()}`;
      if (history === 'replace') {
        router.replace(url);
      } else {
        router.push(url);
      }
    },
    [router, searchParams],
  );

  // A committed navigation re-renders the hook with fresh searchParams —
  // adopt them as the new base (a stale ref from before the navigation
  // must not win once the router state has caught up).
  const searchParamsKey = searchParams.toString();
  if (latestParamsRef.current !== null && latestParamsRef.current !== searchParamsKey) {
    latestParamsRef.current = null;
  }

  const setViewMode = useCallback(
    (mode: ScheduleViewMode) => {
      const updates: Partial<Record<'view' | 'date' | 'col', string>> = { view: mode };
      if (mode === 'day' && viewMode !== 'day' && !locationsOnly) {
        // Week → Day: today when the viewed week is the current week,
        // else the Monday of the viewed week (moved from Topbar).
        const weekMonday = currentWeek;
        const weekSunday = new Date(weekMonday);
        weekSunday.setDate(weekSunday.getDate() + 6);
        const now = today();
        const anchored = now >= weekMonday && now <= weekSunday ? now : weekMonday;
        if (toISODate(anchored) !== toISODate(selectedDay)) {
          updates.date = toISODate(anchored);
        }
      }
      updateParams(updates, 'push');
    },
    [viewMode, selectedDay, currentWeek, locationsOnly, updateParams],
  );

  const setSelectedDay = useCallback(
    (date: Date) => updateParams({ date: toISODate(date) }, 'push'),
    [updateParams],
  );

  const setColumnMode = useCallback(
    (mode: ScheduleColumnMode) => updateParams({ col: mode }, 'replace'),
    [updateParams],
  );

  // Week-view location chip (#808): a display filter like col → replace.
  const setWeekLocationId = useCallback(
    (id: string | null) => updateParams({ location: id }, 'replace'),
    [updateParams],
  );

  const openDayView = useCallback(
    (date: Date, mode: ScheduleColumnMode) => {
      updateParams({ view: 'day', date: toISODate(date), col: locationsOnly ? 'locations' : mode }, 'push');
    },
    [locationsOnly, updateParams],
  );

  const goToToday = useCallback(
    () => updateParams({ date: toISODate(today()) }, 'push'),
    [updateParams],
  );

  const step = useCallback(
    (days: number) => {
      // Week view steps a whole week from the anchor; day view steps one day.
      const from = viewMode === 'week' ? currentWeek : selectedDay;
      updateParams({ date: shiftDateKey(toISODate(from), days) }, 'push');
    },
    [viewMode, currentWeek, selectedDay, updateParams],
  );

  const prevPeriod = useCallback(() => step(viewMode === 'week' ? -7 : -1), [step, viewMode]);
  const nextPeriod = useCallback(() => step(viewMode === 'week' ? 7 : 1), [step, viewMode]);

  return {
    viewMode,
    selectedDay,
    columnMode,
    currentWeek,
    weekLocationId,
    setViewMode,
    setSelectedDay,
    setColumnMode,
    setWeekLocationId,
    openDayView,
    goToToday,
    prevPeriod,
    nextPeriod,
  };
}
