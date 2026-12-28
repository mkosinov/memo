'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUserSettings } from '@/contexts/UserSettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO, Location, Master } from '@memo/domain';
import { ActivityCard } from '@/app/components/schedule/ActivityCard';
import { ActivityDeleteConfirmDialog } from '@/app/components/schedule/ActivityDeleteConfirmDialog';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { OverlapPopover } from '@/app/components/schedule/OverlapPopover';
import { getGroupForActivity } from '@/app/components/schedule/DayColumn';
import { isSameDay } from '@/lib/utils';
import { formatTime, generateTimeSlots, toISODate } from '@/lib/datetime';
import { useTouchPanScroll } from '@/hooks/useTouchPanScroll';

// #808 spec «Расписание — вид «День»» (mobile). #808 acceptance (owner
// decision 16.12): the column entity follows the desktop columnMode —
// «по локациям» OR «по мастерам» (switched by the topbar view selector).
// Owner decision 18.12 (parity round): WHICH columns show is the DESKTOP
// mechanism — the topbar masters/locations filter icons (empty selection =
// ALL active entities, a selection = only the picked ones), with the saved
// desktop column order respected; the earlier busy-only-columns rule
// (owner decision 15.12) is retired. Like MobileWeekView: a pinned time
// ruler pane on the left + hourly labels (the «timeline»), a header row
// pinned above the grid, and ONE pan scroller (touch-action: none,
// useTouchPanScroll — axis lock, momentum, column snap settle) that scrolls
// all columns together both vertically and horizontally — no per-column
// scroll. 2 visible columns (a single column takes the full width), CSS
// snap-start markers are parity leftovers — the manual engine settles.
// Cards reuse the desktop ActivityCard 1:1 with the same time geometry as
// the desktop DayColumn (gridStart + cellHeight from GridSettingsContext,
// consumed as-is — the week view's compact default is week-only). Tapping
// OR long-pressing an empty slot opens the create modal with the column's
// entity substituted (long-press added by owner request 16.12); a card tap
// opens the same booking modal the mobile week view opens. DnD, the stamp
// panel and the time-group carousel stay desktop-only.

/** Columns visible on screen — mirrors MobileWeekView (snap mechanics). */
const VISIBLE_COLUMNS = 2;

/** Thin time ruler pane left of the columns — mirrors MobileWeekView. */
const RULER_WIDTH = 34;

/** Long-press duration before the create form opens (ms). Owner request
    18.12: a short tap on an empty slot must NOT create — the press needs to
    hold ≥1 second (the mobile week view uses the same threshold). */
const LONG_PRESS_MS = 1000;

/** Desktop DayView parity: the saved column order first (filtered to the
    selection), selection ids missing from the saved order appended. */
function mergeFilterOrder(selected: string[], order: string[]): string[] {
  if (order.length === 0) return selected;
  const selectedSet = new Set(selected);
  const ordered = order.filter((id) => selectedSet.has(id));
  for (const id of selected) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return ordered;
}

export function MobileDayView() {
  const {
    scheduleIndex,
    masters,
    locations,
    loading,
    error,
    gridStartMinutes,
    gridEndMinutes,
  } = useScheduleData();
  const { selectedDay, columnMode, filterMasterIds, filterLocationIds } = useScheduleView();
  const { getColumnOrder } = useUserSettings();
  const { cellHeight, gridFrequency } = useGridSettings();

  // Modal state — the desktop DayView shape (edit from a card tap;
  // quick-add from the card footer button; create from an empty slot tap or
  // long-press with the column's entity substituted into createDefaults).
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalStartMinutes, setModalStartMinutes] = useState(0);
  const [modalLocationId, setModalLocationId] = useState<string | undefined>(undefined);
  const [modalMasterId, setModalMasterId] = useState<string | undefined>(undefined);

  // «N cards» overlap preview state — the same shape the desktop DayColumn
  // keeps for its OverlapPopover (activities + the chip's screen rect).
  const [overlapPopover, setOverlapPopover] = useState<{
    activities: ScheduleAdminDTO[];
    anchorRect: DOMRect;
  } | null>(null);

  // Desktop DayView openCreateModal mechanics, single-day form: the slot's
  // calendar date IS selectedDay — startMinutes + the tapped column's entity
  // carry the prefill (locations mode → locationId, masters mode → masterId).
  const openCreateModal = useCallback(
    (startMinutes: number, locationId?: string, masterId?: string) => {
      setModalStartMinutes(startMinutes);
      setModalLocationId(locationId);
      setModalMasterId(masterId);
      setModalActivity(null);
      setModalMode('create');
      setModalOpen(true);
    },
    [],
  );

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

  // GH #809: the master's schedule is read-only — creation stays dead at
  // every entry (long-press fires nothing, quick-add never renders); the
  // modal still OPENS from a card tap (read mode inside the modal).
  const { user } = useAuth();
  const isMaster = user?.role === 'master';

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setModalActivity(null);
  }, []);

  // Resolve activities for the selected day — the same query/consumption as
  // the desktop DayView (no new endpoints, no new query keys). The context
  // has already narrowed these by the topbar filters.
  const selectedDayISO = useMemo(() => toISODate(selectedDay), [selectedDay]);

  const dayActivities = useMemo(() => {
    const ids = scheduleIndex.byDate.get(selectedDayISO) ?? [];
    return resolveById(ids, scheduleIndex.byId);
  }, [scheduleIndex, selectedDayISO]);

  // Columns = the desktop DayView mechanism (owner decision 18.12): the
  // topbar filter selection, ALL active entities when the selection is
  // empty, the saved desktop column order respected. Each column is
  // {id, label, headerTitle} so the JSX stays agnostic of the
  // Master/Location field names.
  const isMastersMode = columnMode === 'masters';
  const columns = useMemo(() => {
    if (isMastersMode) {
      const order = getColumnOrder('masters');
      const ids =
        filterMasterIds.length === 0
          ? order.length > 0
            ? order
            : masters.map((m) => m.id)
          : mergeFilterOrder(filterMasterIds, order);
      return ids
        .map((id) => masters.find((m) => m.id === id))
        .filter((m): m is Master => Boolean(m))
        .map((m) => ({ id: m.id, label: m.name, headerTitle: undefined as string | undefined }));
    }
    const order = getColumnOrder('locations');
    const occupiedIds = new Set(dayActivities.map(activity => activity.locationId));
    const visibleLocations = isMaster
      ? locations.filter(location => occupiedIds.has(location.id))
      : locations;
    const ids =
      filterLocationIds.length === 0
        ? isMaster
          ? mergeFilterOrder(visibleLocations.map(l => l.id), order)
          : order.length > 0
            ? order
            : locations.map(l => l.id)
        : mergeFilterOrder(filterLocationIds, order);
    return ids
      .map((id) => visibleLocations.find((l) => l.id === id))
      .filter((l): l is Location => Boolean(l))
      .map((l) => ({ id: l.id, label: l.shortTitle || l.title, headerTitle: l.title }));
  }, [filterLocationIds, filterMasterIds, getColumnOrder, isMastersMode, locations, masters, isMaster, dayActivities]);

  // Group activities per column entity — activities of entities outside the
  // visible columns (e.g. filtered out) simply don't render, like desktop.
  const activitiesByEntity = useMemo(() => {
    const map = new Map<string, ScheduleAdminDTO[]>();
    for (const activity of dayActivities) {
      const key = isMastersMode ? activity.masterId : activity.locationId;
      const arr = map.get(key) ?? [];
      arr.push(activity);
      map.set(key, arr);
    }
    return map;
  }, [dayActivities, isMastersMode]);

  // Same master lookup shape as the desktop DayColumn / MobileWeekView.
  const masterMap = useMemo(() => new Map(masters.map((m) => [m.id, m])), [masters]);

  // Desktop DayColumn slot mechanics: slots at gridFrequency intervals,
  // height scaled so the total grid height stays constant.
  const slotHeight = cellHeight * (gridFrequency / 30);
  const slots = useMemo(
    () => generateTimeSlots(gridFrequency, gridStartMinutes, gridEndMinutes),
    [gridFrequency, gridStartMinutes, gridEndMinutes],
  );
  const gridHeightPx = ((gridEndMinutes - gridStartMinutes) * cellHeight) / 30;

  // Hourly ruler labels (cellHeight is per-30-min, an hour is two cells).
  const hourSlots = useMemo(
    () => generateTimeSlots(60, gridStartMinutes, gridEndMinutes),
    [gridStartMinutes, gridEndMinutes],
  );

  // Now-line: desktop parity — only when the selected day IS today; null
  // outside the grid window. Drawn on the ruler and as a segment per column
  // (an absolute full-width line inside the scroller would resolve against
  // the client box, not the scrolled content — same as MobileWeekView).
  const nowTop = useMemo(() => {
    if (!isSameDay(selectedDay, new Date())) return null;
    const minutes = new Date().getHours() * 60 + new Date().getMinutes();
    if (minutes < gridStartMinutes || minutes > gridEndMinutes) return null;
    return ((minutes - gridStartMinutes) * cellHeight) / 30;
  }, [selectedDay, gridStartMinutes, gridEndMinutes, cellHeight]);

  // ONE scroller for every column (owner decision 18.12 — a single vertical
  // scroll instead of one per column): touch-action: none and the manual pan
  // engine (useTouchPanScroll) — the same architecture as MobileWeekView.
  // Header row and ruler mirror the scroller one-way (headers follow
  // scrollLeft, the ruler content translates by -scrollTop).
  const panRef = useTouchPanScroll(
    () => (panRef.current ? panRef.current.clientWidth / VISIBLE_COLUMNS : 0),
  );
  const headerRowRef = useRef<HTMLDivElement>(null);
  const rulerInnerRef = useRef<HTMLDivElement>(null);
  const handlePanScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const { scrollLeft, scrollTop } = e.currentTarget;
    if (headerRowRef.current) headerRowRef.current.scrollLeft = scrollLeft;
    if (rulerInnerRef.current) rulerInnerRef.current.style.transform = `translateY(${-scrollTop}px)`;
  }, []);

  // Long-press on an empty slot opens the create form with the column's
  // entity substituted (owner request 16.12; short tap does nothing — owner
  // request 18.12): a still 1000ms press fires; a move over ~8px (scroll
  // intent — the pan engine owns the gesture, so the browser never
  // pointercancels) or the release cancels.
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout> | null; x: number; y: number }>({
    timer: null,
    x: 0,
    y: 0,
  });
  const openEntityModal = useCallback(
    (slotMinutes: number, entityId: string) => {
      if (isMaster) return;
      openCreateModal(
        slotMinutes,
        isMastersMode ? undefined : entityId,
        isMastersMode ? entityId : undefined,
      );
    },
    [isMaster, isMastersMode, openCreateModal],
  );
  const startLongPress = useCallback(
    (slotMinutes: number, entityId: string, e: React.PointerEvent<HTMLDivElement>) => {
      longPress.current.x = e.clientX;
      longPress.current.y = e.clientY;
      longPress.current.timer = setTimeout(() => {
        openEntityModal(slotMinutes, entityId);
      }, LONG_PRESS_MS);
    },
    [openEntityModal],
  );
  const cancelLongPress = useCallback(() => {
    if (longPress.current.timer) clearTimeout(longPress.current.timer);
    longPress.current.timer = null;
  }, []);
  const moveCancelLongPress = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (
        Math.abs(e.clientX - longPress.current.x) > 8 ||
        Math.abs(e.clientY - longPress.current.y) > 8
      ) {
        cancelLongPress();
      }
    },
    [cancelLongPress],
  );

  const hasFilters = isMaster
    ? filterLocationIds.length > 0 && filterLocationIds.length < locations.length
    : filterMasterIds.length > 0 || filterLocationIds.length > 0;

  if (loading) {
    return (
      <div data-testid="mobile-day-view" className="flex h-full items-center justify-center text-text-secondary">
        <span>Загрузка...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div data-testid="mobile-day-view" className="flex h-full items-center justify-center text-status-error">
        <span>Ошибка загрузки: {error.message}</span>
      </div>
    );
  }

  return (
    <div data-testid="mobile-day-view" className="flex h-full min-h-0 flex-col">
      {dayActivities.length === 0 && (
        <div
          data-testid="schedule-empty-hint"
          role="status"
          aria-live="polite"
          className="px-4 py-2 text-sm"
          style={{ color: 'var(--ink-light)' }}
        >
          {hasFilters ? 'Нет занятий по выбранным фильтрам' : 'Нет занятий на этот день'}
        </div>
      )}

      {/* ── Entity header row — stays visible while the grid scrolls
          vertically; horizontally it mirrors the pan scroller's scrollLeft
          (one-way sync in handlePanScroll). The strip starts after the
          ruler margin, cells at the column width over the same basis — a
          header sits exactly over its column. ── */}
      <div ref={headerRowRef} className="flex-shrink-0 overflow-x-hidden">
        <div className="flex" style={{ marginLeft: RULER_WIDTH }}>
          {columns.map((column) => {
            const colTestid = isMastersMode
              ? `mobile-day-master-${column.id}`
              : `mobile-day-location-${column.id}`;
            return (
              <div
                key={column.id}
                data-testid={`${colTestid}-header`}
                className="min-w-0 flex-shrink-0 truncate border-l border-line px-2 py-2 text-center text-xs font-medium uppercase tracking-wide first:border-l-0"
                style={{ width: `${100 / Math.min(columns.length, VISIBLE_COLUMNS)}%`, color: 'var(--ink-mid)' }}
                title={column.headerTitle}
              >
                {column.label}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Grid row: [time ruler pane][pan scroller]. The scroller is
          touch-action: none — the manual pan engine owns every touch:
          axis-locked panning, momentum, column snap settle; ALL columns
          scroll together (no per-column canvas scroll). The ruler is a
          sibling pane and the headers a separate row: both mirror the
          scroller one-way. ── */}
      <div className="flex min-h-0 flex-1">
        <div
          data-testid="mobile-day-time-ruler"
          className="flex-shrink-0 overflow-hidden bg-white"
          style={{ width: RULER_WIDTH }}
        >
          <div ref={rulerInnerRef} className="relative will-change-transform" style={{ height: gridHeightPx }}>
            {hourSlots.map((minutes) => {
              const top = ((minutes - gridStartMinutes) * cellHeight) / 30;
              return (
                <span
                  key={minutes}
                  className="absolute right-1 text-[9px] leading-none"
                  style={{ top: Math.max(0, top - 5), color: 'var(--ink-light)' }}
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

        <div
          ref={panRef}
          onScroll={handlePanScroll}
          data-testid="mobile-day-scroll"
          className="flex flex-1 min-h-0 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          style={{ touchAction: 'none' }}
        >
          {columns.map((column) => {
            const colActivities = activitiesByEntity.get(column.id) ?? [];
            const colTestid = isMastersMode
              ? `mobile-day-master-${column.id}`
              : `mobile-day-location-${column.id}`;
            return (
              <div
                key={column.id}
                data-testid={colTestid}
                data-entity-id={column.id}
                className="min-w-0 flex-shrink-0 snap-start border-l border-line first:border-l-0"
                style={{ width: `${100 / Math.min(columns.length, VISIBLE_COLUMNS)}%` }}
              >
                {/* Card canvas — same absolute time-geometry as the desktop
                    DayColumn: slots in flow, cards absolutely positioned over
                    them (ActivityCard positions itself from gridStart +
                    cellHeight), occupied slots let clicks pass to the cards.
                    overflow-hidden clips the canvas's absolutely-positioned
                    children at the column edge so nothing paints over the
                    pinned ruler while columns slide under it. No DnD
                    droppable, no stamp, no carousel on mobile. */}
                <div
                  className="relative overflow-hidden"
                  style={{ height: gridHeightPx }}
                >
                  {slots.map((slotMinutes, i) => {
                    const isHour = slotMinutes % 60 === 0;
                    const isHalfHour = !isHour && slotMinutes % 30 === 0;
                    // A slot is "occupied" if any activity card visually
                    // overlaps its vertical range — mirror of DayColumn.
                    const slotEndMinutes = slotMinutes + gridFrequency;
                    const isOccupied = colActivities.some(
                      (a) =>
                        a.startMinutes < slotEndMinutes &&
                        a.startMinutes + a.durationMinutes > slotMinutes,
                    );
                    return (
                      <div
                        key={i}
                        data-testid={`mobile-day-slot-${column.id}-${i}`}
                        data-slot-index={i}
                        className={`${isHour ? 'border-t border-line' : isHalfHour ? 'border-t border-dashed border-line' : 'border-t border-dotted border-line/30'}${isOccupied ? ' pointer-events-none' : ''}`}
                        style={{ height: slotHeight }}
                        onPointerDown={(e) => startLongPress(slotMinutes, column.id, e)}
                        onPointerMove={moveCancelLongPress}
                        onPointerUp={cancelLongPress}
                        onPointerLeave={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                      />
                    );
                  })}
                  {/* Cards layered by start time (owner request 18.12): an
                      explicit zIndex makes each card its own stacking
                      context — without it the cards' z-indexed inner blocks
                      (the capacity pill, the quick-add button) interleave
                      ACROSS cards and a lower card's texts paint through the
                      top card's opaque body («8/8» over «0/10»). The topmost
                      card fully occludes the rest; the «N cards» chip opens
                      the preview for the hidden ones. */}
                  {colActivities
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
                        style={{ zIndex: cardIdx }}
                      />
                    );
                  })}
                  {/* «N cards» chip — desktop DayColumn parity (owner request
                      18.12): activities sharing a TIME_GROUPS window stack on
                      the same spot and their texts mix, so each oversized
                      group gets the chip; a tap opens the same OverlapPopover
                      preview with card selection (no carousel on mobile). */}
                  {(() => {
                    const groups = new Map<string, ScheduleAdminDTO[]>();
                    for (const a of colActivities) {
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
                          (Math.min(...groupActivities.map((a) => a.startMinutes)) - gridStartMinutes) * cellHeight / 30 + 2;
                        const isSameGroup =
                          overlapPopover?.activities &&
                          overlapPopover.activities.length === groupActivities.length &&
                          overlapPopover.activities.every((a, i) => a.id === groupActivities[i].id);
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
                            data-testid={`mobile-day-cards-chip-${column.id}`}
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
            );
          })}
        </div>
      </div>

      {/* «N cards» overlap preview — the desktop OverlapPopover reused as-is:
          a tap on a card in the preview opens the same edit modal. */}
      {overlapPopover && (
        <OverlapPopover
          activities={overlapPopover.activities}
          masterMap={masterMap}
          locations={locations}
          anchorRect={overlapPopover.anchorRect}
          cellHeight={cellHeight}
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
          createDefaults={{ date: selectedDayISO, startMinutes: modalStartMinutes, locationId: modalLocationId, masterId: modalMasterId }}
        />
      )}

      {/* #286: pending-confirm delete dialog — context-driven, same parity
          as the desktop day view and the mobile week view. */}
      <ActivityDeleteConfirmDialog />
    </div>
  );
}
