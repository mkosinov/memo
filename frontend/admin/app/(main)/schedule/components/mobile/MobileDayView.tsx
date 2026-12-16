'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO } from '@memo/domain';
import { ActivityCard } from '@/app/components/schedule/ActivityCard';
import { ActivityDeleteConfirmDialog } from '@/app/components/schedule/ActivityDeleteConfirmDialog';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { generateTimeSlots, toISODate } from '@/lib/datetime';

// #808 spec «Расписание — вид «День»» (mobile): columns are ONLY the entities
// that have at least one activity on the selected day (owner decision 15.12 —
// empty locations are too many to show). #808 acceptance (owner decision
// 16.12): the column entity follows the desktop columnMode — «по локациям»
// OR «по мастерам» (switched by the topbar view selector, copied from
// desktop). Column headers carry the location/master names; with 2+ columns
// they scroll horizontally with the same snap mechanics as MobileWeekView
// (50 % width = 2 visible, CSS scroll-snap, no JS gesture code); a single
// column takes the full width. Cards reuse the desktop ActivityCard 1:1 (the
// location row stays visible here — unlike the Week view, each column IS one
// entity but a card may belong to any of them via the create form), with
// the same time geometry as the desktop DayColumn (gridStart + cellHeight
// from GridSettingsContext, consumed as-is). Tapping OR long-pressing an
// empty slot opens the create modal directly with the column's entity
// substituted (long-press added by owner request 16.12 — a deliberate press
// for the same substitution the simple tap already does). A card tap opens
// the same booking modal the mobile week view opens. DnD, the stamp panel
// and the time-group carousel stay desktop-only.

/** Columns visible on screen — mirrors MobileWeekView (snap mechanics). */
const VISIBLE_COLUMNS = 2;

/** Long-press duration before the create form opens (ms). */
const LONG_PRESS_MS = 500;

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
  const { selectedDay, columnMode } = useScheduleView();
  const { cellHeight, gridFrequency } = useGridSettings();

  // #808 acceptance (round 4-ter): the row never natively pans horizontally
  // (touch-action: pan-y — the browser can only hand the gesture to the
  // column canvases' vertical pan), so this gated driver owns scrollLeft:
  // after an 8px threshold decides the dominant axis, horizontal gestures
  // pan the columns and vertical ones are ignored — no accidental column
  // drift while time-scrolling.
  const dayScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dayScrollRef.current;
    if (!el) return;
    let startX = 0;
    let startY = 0;
    let prevX = 0;
    let prevY = 0;
    let axis: 'none' | 'x' | 'y' = 'none';
    const maxLeft = () => el.scrollWidth - el.clientWidth;
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      startX = prevX = t.clientX;
      startY = prevY = t.clientY;
      axis = 'none';
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      const dx = prevX - t.clientX;
      const dy = prevY - t.clientY;
      prevX = t.clientX;
      prevY = t.clientY;
      if (axis === 'none') {
        const dxTotal = prevX - startX;
        const dyTotal = prevY - startY;
        if (Math.max(Math.abs(dxTotal), Math.abs(dyTotal)) < 8) return;
        axis = Math.abs(dxTotal) > Math.abs(dyTotal) ? 'x' : 'y';
      }
      if (axis === 'x') {
        el.scrollLeft = Math.max(0, Math.min(maxLeft(), el.scrollLeft + dx));
      }
    };
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
    };
  }, []);

  // Modal state — the desktop DayView shape (edit from a card tap;
  // quick-add from the card footer button; create from an empty slot tap or
  // long-press with the column's entity substituted into createDefaults).
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalStartMinutes, setModalStartMinutes] = useState(0);
  const [modalLocationId, setModalLocationId] = useState<string | undefined>(undefined);
  const [modalMasterId, setModalMasterId] = useState<string | undefined>(undefined);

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

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setModalActivity(null);
  }, []);

  // Resolve activities for the selected day — the same query/consumption as
  // the desktop DayView (no new endpoints, no new query keys).
  const selectedDayISO = useMemo(() => toISODate(selectedDay), [selectedDay]);

  const dayActivities = useMemo(() => {
    const ids = scheduleIndex.byDate.get(selectedDayISO) ?? [];
    return resolveById(ids, scheduleIndex.byId);
  }, [scheduleIndex, selectedDayISO]);

  // Busy entities only (owner decision 15.12), in dictionary order — both
  // directories arrive sort-ordered from the API, like the desktop default
  // column order. Each column is {id, label, headerTitle} so the JSX stays
  // agnostic of the Master/Location field names.
  const isMastersMode = columnMode === 'masters';
  const busyEntityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const activity of dayActivities) {
      ids.add(isMastersMode ? activity.masterId : activity.locationId);
    }
    return ids;
  }, [dayActivities, isMastersMode]);
  const busyColumns = useMemo(() => {
    if (isMastersMode) {
      return masters
        .filter((m) => busyEntityIds.has(m.id))
        .map((m) => ({ id: m.id, label: m.name, headerTitle: undefined as string | undefined }));
    }
    return locations
      .filter((l) => busyEntityIds.has(l.id))
      .map((l) => ({ id: l.id, label: l.shortTitle || l.title, headerTitle: l.title }));
  }, [busyEntityIds, isMastersMode, masters, locations]);

  // Group activities per column entity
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

  // Long-press on an empty slot = the same create-with-substitution as the
  // simple tap (owner request 16.12): a still 500ms press fires the form; the
  // click that follows the release is swallowed via `fired`.
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({
    timer: null,
    fired: false,
  });
  const openEntityModal = useCallback(
    (slotMinutes: number, entityId: string) => {
      openCreateModal(
        slotMinutes,
        isMastersMode ? undefined : entityId,
        isMastersMode ? entityId : undefined,
      );
    },
    [isMastersMode, openCreateModal],
  );
  const startLongPress = useCallback(
    (slotMinutes: number, entityId: string) => {
      longPress.current.fired = false;
      longPress.current.timer = setTimeout(() => {
        longPress.current.fired = true;
        openEntityModal(slotMinutes, entityId);
      }, LONG_PRESS_MS);
    },
    [openEntityModal],
  );
  const cancelLongPress = useCallback(() => {
    if (longPress.current.timer) clearTimeout(longPress.current.timer);
    longPress.current.timer = null;
  }, []);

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
          Нет занятий на этот день
        </div>
      )}

      {/* ── Entity columns — horizontal snap scroll when 2+ are busy ── */}
      <div
        ref={dayScrollRef}
        data-testid="mobile-day-scroll"
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden"
        style={{ touchAction: 'pan-y' }}
      >
        {busyColumns.map((column) => {
          const colActivities = activitiesByEntity.get(column.id) ?? [];
          const colTestid = isMastersMode
            ? `mobile-day-master-${column.id}`
            : `mobile-day-location-${column.id}`;
          return (
            <div
              key={column.id}
              data-testid={colTestid}
              data-entity-id={column.id}
              className="flex h-full min-w-0 flex-shrink-0 flex-col snap-start border-l border-line first:border-l-0"
              style={{ width: `${100 / Math.min(busyColumns.length, VISIBLE_COLUMNS)}%` }}
            >
              {/* Column header — the entity name (shortTitle fits the
                  narrow mobile header). */}
              <div
                data-testid={`${colTestid}-header`}
                className="flex-shrink-0 truncate px-2 py-2 text-center text-xs font-medium uppercase tracking-wide"
                style={{ color: 'var(--ink-mid)' }}
                title={column.headerTitle}
              >
                {column.label}
              </div>

              {/* Card canvas — same absolute time-geometry as the desktop
                  DayColumn: slots in flow, cards absolutely positioned over
                  them (ActivityCard positions itself from gridStart +
                  cellHeight), occupied slots let clicks pass to the cards.
                  No DnD droppable, no stamp, no carousel on mobile. */}
              <div className="min-h-0 flex-1 overflow-y-auto" style={{ touchAction: 'pan-y' }}>
                <div className="relative" style={{ height: gridHeightPx }}>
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
                        onPointerDown={() => startLongPress(slotMinutes, column.id)}
                        onPointerUp={cancelLongPress}
                        onPointerLeave={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                        onClick={(e) => {
                          // DayColumn's guard: only a click on the slot
                          // itself (not bubbling card content) opens the
                          // form; a long-press already opened it — swallow
                          // the release click.
                          if (e.target === e.currentTarget && !longPress.current.fired) {
                            openEntityModal(slotMinutes, column.id);
                          }
                          longPress.current.fired = false;
                        }}
                      />
                    );
                  })}
                  {colActivities.map((activity) => {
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
                        hideEndTime
                        gridStart={gridStartMinutes}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </div>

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
