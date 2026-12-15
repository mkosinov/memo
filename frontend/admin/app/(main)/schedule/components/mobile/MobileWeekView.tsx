'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { GridSettingsContext, useGridSettings, CELL_HEIGHT_DEFAULT } from '@/contexts/schedule/GridSettingsContext';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO } from '@memo/domain';
import { ActivityCard } from '@/app/components/schedule/ActivityCard';
import { ActivityDeleteConfirmDialog } from '@/app/components/schedule/ActivityDeleteConfirmDialog';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { DAYS, isSameDay } from '@/lib/utils';
import { getMonday, toISODate } from '@/lib/datetime';

// #808 spec «Расписание — вид «Неделя»»: mobile week overview. Columns are
// the days of the viewed week, two fit on screen («сегодня + завтра»), a
// swipe snaps one day at a time (CSS scroll-snap, no JS gesture code). The
// location chip row filters the whole week through ?location= (URL is the
// source of truth via ScheduleViewContext); the location row on cards is
// hidden (hideLocationRow) — one location is chosen by the chip.
// DnD and the stamp panel stay desktop-only; a card tap opens the same
// booking modal the desktop card opens.

/**
 * Spec line 72: week rows DEFAULT more compact than the desktop standard.
 * A user's non-default cell-height setting wins as-is («настройка
 * сохраняется») — only the untouched desktop default compacts.
 */
const MOBILE_WEEK_COMPACT_CELL_HEIGHT = 40;

/** Columns visible on screen (spec: «сегодня + завтра» рядом). */
const VISIBLE_COLUMNS = 2;

export function MobileWeekView() {
  const {
    activities,
    scheduleIndex,
    masters,
    locations,
    loading,
    error,
    gridStartMinutes,
    gridEndMinutes,
  } = useScheduleData();
  const { currentWeek, weekLocationId, setWeekLocationId, openDayView } = useScheduleView();
  const gridSettings = useGridSettings();

  // Compact default (see constant above) + subtree re-provision so
  // ActivityCard — which reads the context internally for its own geometry —
  // positions with the SAME value the column height math uses.
  const weekCellHeight = useMemo(
    () =>
      gridSettings.cellHeight === CELL_HEIGHT_DEFAULT
        ? MOBILE_WEEK_COMPACT_CELL_HEIGHT
        : gridSettings.cellHeight,
    [gridSettings.cellHeight],
  );
  const weekGridSettings = useMemo(
    () => ({ ...gridSettings, cellHeight: weekCellHeight }),
    [gridSettings, weekCellHeight],
  );

  // Modal state — the same ActivityDetailsModal composition as the desktop
  // WeekView (edit from a card tap; quick-add from the card footer button).
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd'>('edit');

  const openEditModal = useCallback((activity: ScheduleAdminDTO) => {
    setModalActivity(activity);
    setModalMode('edit');
    setModalOpen(true);
  }, []);

  const openQuickAdd = useCallback((activity: ScheduleAdminDTO) => {
    setModalActivity(activity);
    setModalMode('quickAdd');
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setModalActivity(null);
  }, []);

  const monday = getMonday(currentWeek);
  // Stable primitive memo key: `monday` is a fresh Date every render (which
  // would recompute the columns — and every memo keyed on `days` — each time).
  const mondayTime = monday.getTime();
  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mondayTime);
        d.setDate(d.getDate() + i);
        return d;
      }),
    [mondayTime],
  );

  // Chip row reflects the locations actually present in the viewed week
  // (unfiltered — chips must stay reachable while a filter is active).
  const weekLocationIds = useMemo(
    () => new Set(activities.map((a) => a.locationId)),
    [activities],
  );
  const weekChips = useMemo(
    () => locations.filter((l) => weekLocationIds.has(l.id)),
    [locations, weekLocationIds],
  );

  const handleChipToggle = useCallback(
    (id: string) => {
      setWeekLocationId(weekLocationId === id ? null : id);
    },
    [weekLocationId, setWeekLocationId],
  );

  // Per-day cards: the prebuilt week index + the ?location= chip filter.
  const cardsByDay = useMemo(
    () =>
      days.map((day) => {
        const dayActivities = resolveById(
          scheduleIndex.byDate.get(toISODate(day)) ?? [],
          scheduleIndex.byId,
        );
        return weekLocationId
          ? dayActivities.filter((a) => a.locationId === weekLocationId)
          : dayActivities;
      }),
    [days, scheduleIndex, weekLocationId],
  );

  const today = new Date();
  // «сегодня + завтра» — the initial scroll lands on today's column when the
  // viewed week contains it; otherwise the week starts at Monday.
  const initialDay = Math.max(
    0,
    days.findIndex((d) => isSameDay(d, today)),
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  // One-time «сегодня + завтра» positioning. The scroller mounts only AFTER
  // the loading state clears (the loading branch has no container), so the
  // mount-time run sees scrollRef.current === null — `initialDay` alone as
  // the dep would never re-trigger when the real container appears (#808
  // cold-load fix: today mid-week opened on Monday). The didInitialScroll
  // guard keeps it one-time: later renders (refetch loading flips, chip
  // filters) must never fight a user swipe.
  const didInitialScroll = useRef(false);
  useEffect(() => {
    if (didInitialScroll.current) return;
    const el = scrollRef.current;
    if (!el || loading || initialDay <= 0 || el.clientWidth <= 0) return;
    el.scrollLeft = (initialDay * el.clientWidth) / VISIBLE_COLUMNS;
    didInitialScroll.current = true;
  }, [initialDay, loading]);

  // Same master lookup shape as the desktop DayColumn: a prebuilt id map
  // instead of a per-card find over the masters array.
  const masterMap = useMemo(() => new Map(masters.map((m) => [m.id, m])), [masters]);

  const gridHeightPx = ((gridEndMinutes - gridStartMinutes) * weekCellHeight) / 30;

  if (loading) {
    return (
      <div data-testid="mobile-week-view" className="flex h-full items-center justify-center text-text-secondary">
        <span>Загрузка...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div data-testid="mobile-week-view" className="flex h-full items-center justify-center text-status-error">
        <span>Ошибка загрузки: {error.message}</span>
      </div>
    );
  }

  return (
    <GridSettingsContext.Provider value={weekGridSettings}>
      <div data-testid="mobile-week-view" data-initial-day={initialDay} className="flex h-full min-h-0 flex-col">
        {/* ── Location chips — the week filter (spec: «чипы локаций в шапке») ── */}
        {weekChips.length > 0 && (
          <div
            className="flex flex-shrink-0 gap-2 overflow-x-auto px-3 py-2"
            data-testid="mobile-week-location-chips"
          >
            {weekChips.map((location) => {
              const active = weekLocationId === location.id;
              return (
                <button
                  key={location.id}
                  type="button"
                  data-testid="mobile-week-location-chip"
                  data-location-id={location.id}
                  aria-pressed={active}
                  onClick={() => handleChipToggle(location.id)}
                  className="flex-shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium transition-colors"
                  style={
                    active
                      ? { backgroundColor: 'var(--brand)', borderColor: 'var(--brand)', color: 'var(--white)' }
                      : { backgroundColor: 'var(--white)', borderColor: 'var(--line)', color: 'var(--ink)' }
                  }
                >
                  {location.shortTitle || location.title}
                </button>
              );
            })}
          </div>
        )}

        {activities.length === 0 && (
          <div
            data-testid="schedule-empty-hint"
            role="status"
            aria-live="polite"
            className="px-4 py-2 text-sm"
            style={{ color: 'var(--ink-light)' }}
          >
            {weekLocationId
              ? 'Нет занятий в выбранной локации на эту неделю'
              : 'Нет занятий на эту неделю'}
          </div>
        )}

        {/* ── Day columns — horizontal snap scroll, one day per swipe ── */}
        <div
          ref={scrollRef}
          data-testid="mobile-week-scroll"
          className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden"
        >
          {days.map((day, i) => (
            <div
              key={i}
              data-testid={`mobile-week-day-${i}`}
              className="flex h-full min-w-0 flex-shrink-0 flex-col snap-start border-l border-line first:border-l-0"
              style={{ width: `${100 / VISIBLE_COLUMNS}%` }}
            >
              {/* Day header — tap drills into the day view of this date
                  (same one-push openDayView as the desktop week header). */}
              <button
                type="button"
                data-testid={`mobile-week-day-header-${i}`}
                onClick={() => openDayView(day, 'locations')}
                className="flex flex-shrink-0 flex-col items-center py-2 text-xs font-medium cursor-pointer transition-colors hover:bg-surface"
                style={{ color: isSameDay(day, today) ? 'var(--brand)' : 'var(--ink-mid)' }}
                aria-label={`Открыть ${DAYS[i]}, ${day.getDate()} — день по локациям`}
              >
                <div className="uppercase tracking-wide">{DAYS[i]}</div>
                <div className={`text-base font-bold ${isSameDay(day, today) ? 'text-brand' : ''}`}>
                  {day.getDate()}
                </div>
              </button>

              {/* Card canvas — same absolute time-geometry as the desktop
                  grid (ActivityCard positions itself from gridStart +
                  cellHeight), no slot grid and no DnD on mobile. */}
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="relative" style={{ height: gridHeightPx }}>
                  {cardsByDay[i].map((activity) => {
                    const master = masterMap.get(activity.masterId) ?? masters[0];
                    if (!master) return null;
                    return (
                      <ActivityCard
                        key={activity.id}
                        activity={activity}
                        master={master}
                        locations={locations}
                        onEdit={openEditModal}
                        onQuickAdd={openQuickAdd}
                        hideLocationRow
                        gridStart={gridStartMinutes}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {modalOpen && (
        <ActivityDetailsModal
          isOpen
          onClose={closeModal}
          activity={modalActivity}
          mode={modalMode}
        />
      )}

      {/* #286: pending-confirm delete dialog — context-driven, same parity
          as the desktop week view. */}
      <ActivityDeleteConfirmDialog />
    </GridSettingsContext.Provider>
  );
}
