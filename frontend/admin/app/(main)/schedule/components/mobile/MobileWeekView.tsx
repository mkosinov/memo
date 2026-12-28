'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { GridSettingsContext, useGridSettings, CELL_HEIGHT_DEFAULT } from '@/contexts/schedule/GridSettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO } from '@memo/domain';
import { ActivityCard } from '@/app/components/schedule/ActivityCard';
import { ActivityDeleteConfirmDialog } from '@/app/components/schedule/ActivityDeleteConfirmDialog';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { OverlapPopover } from '@/app/components/schedule/OverlapPopover';
import { getGroupForActivity } from '@/app/components/schedule/DayColumn';
import { DAYS, isSameDay } from '@/lib/utils';
import { formatTime, generateTimeSlots, getMonday, toISODate } from '@/lib/datetime';
import { useTouchPanScroll } from '@/hooks/useTouchPanScroll';

// #808 spec «Расписание — вид «Неделя»»: mobile week overview. Columns are
// the days of the viewed week, two fit on screen («сегодня + завтра»), a
// swipe settles one day at a time (acceptance 16.12: manual pan engine
// useTouchPanScroll — touch-action none, axis lock, momentum, snap settle).
// #808 acceptance: a thin pinned time ruler + hourly grid lines (one shared
// vertical scroller, ruler sticky left like the desktop TimeColumn); the
// dedicated location chip row is REMOVED — the topbar locations filter is
// the single location filter (owner decision, 16.12). With the chips gone
// the card's location row is back (owner request 16.12): a week column
// mixes locations, so the row carries real information now.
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

/** #808 acceptance: thin time ruler pane left of the day columns (a sibling
    of the snap scroller, NOT inside it — a sticky ruler inside the scroller
    kept getting overpainted by the sliding columns' lines). */
const RULER_WIDTH = 34;
/** Column width: VISIBLE_COLUMNS fully visible in the horizontal scroller.
    The header strip uses the same width over the same basis (its inner
    strip starts after the ruler margin, like the scroller starts after the
    ruler pane), so cells stay aligned with grid columns. */
const DAY_COLUMN_WIDTH = `${100 / VISIBLE_COLUMNS}%`;
/** Long-press duration before the create form opens (ms). Owner request
    18.12: the hold must be ≥1 second (day view uses the same threshold). */
const LONG_PRESS_MS = 1000;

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
  const { currentWeek, openDayView } = useScheduleView();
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
  // WeekView (edit from a card tap; quick-add from the card footer button;
  // create from a long-press on an empty canvas spot, #808 acceptance).
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalCreateDay, setModalCreateDay] = useState<Date | null>(null);
  const [modalCreateMinutes, setModalCreateMinutes] = useState(0);
  // «N cards» overlap preview — same shape the mobile day view keeps for
  // its OverlapPopover (activities + the chip's screen rect).
  const [overlapPopover, setOverlapPopover] = useState<{
    activities: ScheduleAdminDTO[];
    anchorRect: DOMRect;
  } | null>(null);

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

  // GH #809: the master's schedule is read-only — long-press creation and
  // quick-add are dead; the modal still OPENS from a card tap (read mode
  // inside the modal).
  const { user } = useAuth();
  const isMaster = user?.role === 'master';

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

  // Per-day cards: the prebuilt week index. Location/master narrowing comes
  // from the topbar filters alone (#808 acceptance: the dedicated chip row
  // was a duplicate of the locations filter and is removed).
  const cardsByDay = useMemo(
    () =>
      days.map((day) =>
        resolveById(scheduleIndex.byDate.get(toISODate(day)) ?? [], scheduleIndex.byId),
      ),
    [days, scheduleIndex],
  );

  const today = new Date();
  // «сегодня + завтра» — the initial scroll lands on today's column when the
  // viewed week contains it; otherwise the week starts at Monday.
  const initialDay = Math.max(
    0,
    days.findIndex((d) => isSameDay(d, today)),
  );

  // #808 acceptance (round 4-ter): ONE scroller with touch-action: none and
  // a manual pan engine (useTouchPanScroll) — axis-locked, with momentum and
  // a column snap settle. Native touch panning failed twice: free both-axis
  // panning drifted the columns on vertical swipes, and per-axis touch-action
  // routing (nested pan-y/pan-x scrollers) scrolled nothing on Android
  // Chrome (strict touch-action intersection over the ancestor chain).
  // The hook syncs the getter through a ref every render — a plain closure
  // is correct (and avoids a self-referencing useCallback over panRef).
  const panRef = useTouchPanScroll(
    () => (panRef.current ? panRef.current.clientWidth / VISIBLE_COLUMNS : 0),
  );
  const rowRef = useRef<HTMLDivElement>(null);
  // Restoration-proof «сегодня + завтра» positioning (#808 acceptance): on a
  // reload the browser's session scroll restoration lands AFTER mount with
  // the previous offset and silently wins over a single programmatic set
  // (observed live: the grid drifted back to Monday over «сегодня»). Until
  // the first user gesture (or ~1.5 s), every incoming scroll event is
  // corrected back to the target column. The scroller mounts only AFTER the
  // loading state clears (the loading branch has no container), so the
  // effect keys on `loading` too (#808 cold-load fix).
  const gridTouched = useRef(false);
  useEffect(() => {
    const el = panRef.current;
    const row = rowRef.current;
    if (!el || !row || loading || initialDay <= 0 || el.clientWidth <= 0) return;
    const colWidth = el.clientWidth / VISIBLE_COLUMNS;
    const target = initialDay * colWidth;
    const onGesture = () => {
      gridTouched.current = true;
    };
    row.addEventListener('touchstart', onGesture, { passive: true });
    row.addEventListener('wheel', onGesture, { passive: true });
    const assert = () => {
      if (!gridTouched.current && Math.abs(el.scrollLeft - target) > 2) {
        el.scrollLeft = target;
      }
    };
    assert();
    const interval = setInterval(assert, 120);
    const settle = setTimeout(() => clearInterval(interval), 1500);
    return () => {
      clearInterval(interval);
      clearTimeout(settle);
      row.removeEventListener('touchstart', onGesture);
      row.removeEventListener('wheel', onGesture);
    };
    // panRef is the stable hook ref — listed for the linter, never changes.
  }, [initialDay, loading, panRef]);

  // Day headers live in a separate fixed-height row ABOVE the grid (they must
  // stay visible while the grid scrolls vertically), and the time ruler lives
  // in its own pane LEFT of the grid — both mirror the scroller's offset
  // one-way (headers follow scrollLeft, the ruler content translates by
  // -scrollTop): the pan scroller is the only one the user drives.
  const headerRowRef = useRef<HTMLDivElement>(null);
  const rulerInnerRef = useRef<HTMLDivElement>(null);
  const handlePanScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const { scrollLeft, scrollTop } = e.currentTarget;
    if (headerRowRef.current) headerRowRef.current.scrollLeft = scrollLeft;
    if (rulerInnerRef.current) rulerInnerRef.current.style.transform = `translateY(${-scrollTop}px)`;
  }, []);

  // Hourly ruler labels + hourly grid lines (cellHeight is per-30-min, so an
  // hour is exactly two cells).
  const hourSlots = useMemo(
    () => generateTimeSlots(60, gridStartMinutes, gridEndMinutes),
    [gridStartMinutes, gridEndMinutes],
  );
  const hourLinePx = weekCellHeight * 2;

  // Now-line position in grid px; null when the current time is outside the
  // grid window (no line). Drawn as a segment per column + one on the ruler:
  // an absolute full-content-width line inside the snap scroller resolves
  // against the scroller's client box, not the scrolled content, so it would
  // cover the ruler strip only (observed live).
  const nowTop = useMemo(() => {
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    if (minutes < gridStartMinutes || minutes > gridEndMinutes) return null;
    return ((minutes - gridStartMinutes) * weekCellHeight) / 30;
  }, [gridStartMinutes, gridEndMinutes, weekCellHeight]);

  // Long-press on an empty canvas spot opens the create form at that day +
  // snapped half-hour (#808 acceptance, owner request 16.12). The week column
  // is a DAY — no location/master substitution here (the day view
  // substitutes its column entity). A still 500ms press fires; a move over
  // ~8px (scroll intent) or an early release cancels.
  const canvasPress = useRef<{ timer: ReturnType<typeof setTimeout> | null; x: number; y: number }>({
    timer: null,
    x: 0,
    y: 0,
  });
  const cancelCanvasPress = useCallback(() => {
    if (canvasPress.current.timer) clearTimeout(canvasPress.current.timer);
    canvasPress.current.timer = null;
  }, []);
  const startCanvasPress = useCallback(
    (dayIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
      // GH #809: the master's week is read-only — the long-press creation
      // fires nothing in his session.
      if (isMaster) return;
      if (e.target !== e.currentTarget) return; // empty background only
      cancelCanvasPress();
      canvasPress.current.x = e.clientX;
      canvasPress.current.y = e.clientY;
      const canvasRect = e.currentTarget.getBoundingClientRect();
      const minutes = gridStartMinutes + ((e.clientY - canvasRect.top) * 30) / weekCellHeight;
      const snapped = Math.max(gridStartMinutes, Math.floor(minutes / 30) * 30);
      canvasPress.current.timer = setTimeout(() => {
        setModalCreateDay(days[dayIndex]);
        setModalCreateMinutes(snapped);
        setModalActivity(null);
        setModalMode('create');
        setModalOpen(true);
      }, LONG_PRESS_MS);
    },
    [isMaster, cancelCanvasPress, days, gridStartMinutes, weekCellHeight],
  );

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
        {activities.length === 0 && (
          <div
            data-testid="schedule-empty-hint"
            role="status"
            aria-live="polite"
            className="px-4 py-2 text-sm"
            style={{ color: 'var(--ink-light)' }}
          >
            Нет занятий на эту неделю
          </div>
        )}

        {/* ── Day header row — stays visible while the grid scrolls
            vertically; horizontally it mirrors the grid's scrollLeft
            (one-way sync in handleGridScroll). Tap drills into the day view
            of this date (same one-push openDayView as the desktop week
            header). Leading spacer keeps the columns aligned over the
            pinned ruler strip. ── */}
        <div
          ref={headerRowRef}
          data-testid="mobile-week-header-row"
          className="flex-shrink-0 overflow-x-hidden"
        >
          {/* The strip mirrors the grid scroller's box: ruler margin on the
              left, then cells at DAY_COLUMN_WIDTH over the same basis — so a
              cell sits exactly over its column at every mirrored position. */}
          <div className="flex" style={{ marginLeft: RULER_WIDTH }}>
            {days.map((day, i) => (
              <button
                key={i}
                type="button"
                data-testid={`mobile-week-day-header-${i}`}
                onClick={() => openDayView(day, 'locations')}
                className="flex h-14 flex-shrink-0 flex-col items-center justify-center text-xs font-medium cursor-pointer transition-colors hover:bg-surface"
                style={{
                  width: DAY_COLUMN_WIDTH,
                  color: isSameDay(day, today) ? 'var(--brand)' : 'var(--ink-mid)',
                }}
                aria-label={`Открыть ${DAYS[i]}, ${day.getDate()} — день по локациям`}
              >
                <div className="uppercase tracking-wide">{DAYS[i]}</div>
                <div className={`text-base font-bold ${isSameDay(day, today) ? 'text-brand' : ''}`}>
                  {day.getDate()}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* ── Grid row: [time ruler pane][pan scroller]. The scroller is
            touch-action: none — the manual pan engine (useTouchPanScroll)
            owns every touch: axis-locked panning, momentum, column snap
            settle. The ruler is a sibling pane and the day headers a
            separate row: both mirror the scroller one-way. ── */}
        <div ref={rowRef} className="flex min-h-0 flex-1">
          <div
            data-testid="mobile-week-time-ruler"
            className="flex-shrink-0 overflow-hidden bg-white"
            style={{ width: RULER_WIDTH }}
          >
            <div ref={rulerInnerRef} className="relative will-change-transform" style={{ height: gridHeightPx }}>
              {hourSlots.map((minutes) => {
                // Labels center on their hour line; the first line always sits
                // at the canvas top edge (gridStart) — clamp it into view.
                const top = ((minutes - gridStartMinutes) * weekCellHeight) / 30;
                return (
                  <span
                    key={minutes}
                    className="absolute right-1 text-[9px] leading-none"
                    style={{
                      top: Math.max(0, top - 5),
                      color: 'var(--ink-light)',
                    }}
                  >
                    {formatTime(minutes)}
                  </span>
                );
              })}
              <span data-testid="schedule-grid-end-time" className="absolute bottom-0 right-1 text-[9px] leading-none" style={{ color: 'var(--ink-light)' }}>
                {formatTime(gridEndMinutes)}
              </span>
              {nowTop != null && (
                <div
                  className="pointer-events-none absolute left-0 right-0 z-[var(--z-slot-hover)] h-[1.5px] bg-red-500"
                  style={{ top: nowTop }}
                />
              )}
            </div>
          </div>

          {/* Pan scroller — driven by useTouchPanScroll (touch-action none). */}
          <div
            ref={panRef}
            onScroll={handlePanScroll}
            data-testid="mobile-week-scroll"
            className="flex flex-1 min-h-0 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ touchAction: 'none' }}
          >
            {days.map((day, i) => (
            <div
              key={i}
              data-testid={`mobile-week-day-${i}`}
              className="min-w-0 flex-shrink-0 snap-start"
              style={{ width: DAY_COLUMN_WIDTH }}
            >
              {/* Card canvas — same absolute time-geometry as the desktop
                  grid (ActivityCard positions itself from gridStart +
                  cellHeight), no DnD on mobile; hourly grid lines come from
                  a repeating gradient (cellHeight is per-30-min, an hour is
                  exactly two cells). overflow-hidden clips the canvas's
                  absolutely-positioned children at the column edge so
                  nothing paints over the pinned ruler while columns slide
                  under it (#808 acceptance leak). Long-press on the empty
                  background opens the create form for this day + time. */}
              <div
                className="relative overflow-hidden"
                style={{
                  height: gridHeightPx,
                  backgroundImage: `repeating-linear-gradient(to bottom, var(--line) 0px, var(--line) 1px, transparent 1px, transparent ${hourLinePx}px)`,
                }}
                onPointerDown={(e) => startCanvasPress(i, e)}
                onPointerMove={(e) => {
                  if (
                    Math.abs(e.clientY - canvasPress.current.y) > 8 ||
                    Math.abs(e.clientX - canvasPress.current.x) > 8
                  ) {
                    cancelCanvasPress();
                  }
                }}
                onPointerUp={cancelCanvasPress}
                onPointerLeave={cancelCanvasPress}
                onPointerCancel={cancelCanvasPress}
              >
                {cardsByDay[i]
                  .slice()
                  .sort((a, b) => a.startMinutes - b.startMinutes || a.id.localeCompare(b.id))
                  .map((activity, cardIdx) => {
                  const master = masterMap.get(activity.masterId) ?? masters[0];
                  if (!master) return null;
                  return (
                    <ActivityCard
                      key={activity.id}
                      activity={activity}
                      master={master}
                      locations={locations}
                      onEdit={openEditModal}
                      onQuickAdd={isMaster ? undefined : openQuickAdd}
                      hideEndTime
                      gridStart={gridStartMinutes}
                      // Explicit zIndex per card — same stacking-context fix as
                      // the day view: without it the cards' z-indexed inner
                      // blocks (the occupancy pill) interleave ACROSS cards and
                      // a lower card's texts paint through the top card.
                      style={{ zIndex: cardIdx }}
                    />
                  );
                })}
                {/* «N cards» chip — day-view parity (owner request 18.12):
                    activities sharing a TIME_GROUPS window stack on the same
                    spot; each oversized group gets the chip opening the same
                    OverlapPopover preview. */}
                {(() => {
                  const groups = new Map<string, ScheduleAdminDTO[]>();
                  for (const a of cardsByDay[i]) {
                    const g = getGroupForActivity(a);
                    if (!g) continue;
                    const arr = groups.get(g.id) ?? [];
                    arr.push(a);
                    groups.set(g.id, arr);
                  }
                  return Array.from(groups.values())
                    .filter((groupActivities) => groupActivities.length > 1)
                    .map((groupActivities) => {
                      const top =
                        (Math.min(...groupActivities.map((a) => a.startMinutes)) - gridStartMinutes) * weekCellHeight / 30 + 2;
                      const isSameGroup =
                        overlapPopover?.activities &&
                        overlapPopover.activities.length === groupActivities.length &&
                        overlapPopover.activities.every((a, idx) => a.id === groupActivities[idx].id);
                      return (
                        <button
                          key={groupActivities.map((a) => a.id).join('-')}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOverlapPopover(
                              isSameGroup
                                ? null
                                : { activities: groupActivities, anchorRect: e.currentTarget.getBoundingClientRect() },
                            );
                          }}
                          className="absolute right-1 z-[var(--z-badge)] px-1.5 py-0.5 rounded-full bg-white/90 border border-gray-300 text-[10px] font-semibold text-gray-500 shadow-sm"
                          style={{ top }}
                          data-popover-toggle
                          data-testid={`mobile-week-cards-chip-${i}`}
                        >
                          {groupActivities.length} cards
                        </button>
                      );
                    });
                })()}
                {nowTop != null && (
                  <div
                    className="pointer-events-none absolute left-0 right-0 z-[var(--z-slot-hover)] h-[1.5px] bg-red-500"
                    style={{ top: nowTop }}
                  />
                )}
              </div>
            </div>
          ))}
          </div>
        </div>
      </div>

      {/* «N cards» overlap preview — the desktop OverlapPopover reused as-is. */}
      {overlapPopover && (
        <OverlapPopover
          activities={overlapPopover.activities}
          masterMap={masterMap}
          locations={locations}
          anchorRect={overlapPopover.anchorRect}
          cellHeight={weekCellHeight}
          onClose={() => setOverlapPopover(null)}
          onSelectActivity={(act) => {
            setOverlapPopover(null);
            openEditModal(act);
          }}
        />
      )}

      {modalOpen && (
        <ActivityDetailsModal
          isOpen
          onClose={closeModal}
          activity={modalActivity}
          mode={modalMode}
          createDefaults={
            modalMode === 'create'
              ? { date: toISODate(modalCreateDay ?? days[0]), startMinutes: modalCreateMinutes }
              : undefined
          }
        />
      )}

      {/* #286: pending-confirm delete dialog — context-driven, same parity
          as the desktop week view. */}
      <ActivityDeleteConfirmDialog />
    </GridSettingsContext.Provider>
  );
}
