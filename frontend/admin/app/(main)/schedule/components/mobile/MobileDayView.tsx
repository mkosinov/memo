'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO } from '@memo/domain';
import { ActivityCard } from '@/app/components/schedule/ActivityCard';
import { ActivityDeleteConfirmDialog } from '@/app/components/schedule/ActivityDeleteConfirmDialog';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { generateTimeSlots, toISODate } from '@/lib/datetime';

// #808 spec «Расписание — вид «День»» (mobile): columns are ONLY the
// locations that have at least one activity on the selected day (owner
// decision 15.12 — empty locations are too many to show). Column headers
// carry the location names; with 2+ busy locations the columns scroll
// horizontally with the same snap mechanics as MobileWeekView (50 % width =
// 2 visible, CSS scroll-snap, no JS gesture code); a single location takes
// the full width. Cards reuse the desktop ActivityCard 1:1 (the location
// row stays visible here — unlike the Week view, each column IS one
// location but a card may belong to any of them via the create form), with
// the same time geometry as the desktop DayColumn (gridStart + cellHeight
// from GridSettingsContext, consumed as-is — the compact default is a
// Week-view-only decision). Tapping an empty slot opens the create modal
// directly with the tapped column's location substituted (the desktop
// DayView openCreateModal mechanics); a card tap opens the same booking
// modal the mobile week view opens. DnD, the stamp panel and the time-group
// carousel stay desktop-only.

/** Columns visible on screen — mirrors MobileWeekView (snap mechanics). */
const VISIBLE_COLUMNS = 2;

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
  const { selectedDay } = useScheduleView();
  const { cellHeight, gridFrequency } = useGridSettings();

  // Modal state — the desktop DayView shape (edit from a card tap;
  // quick-add from the card footer button; create from an empty slot tap
  // with the column's location substituted into createDefaults).
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalStartMinutes, setModalStartMinutes] = useState(0);
  const [modalLocationId, setModalLocationId] = useState<string | undefined>(undefined);

  // Desktop DayView openCreateModal mechanics, single-day form: the slot's
  // calendar date IS selectedDay, so the day index parameter is meaningless
  // here — startMinutes + the tapped column's location id carry the prefill.
  const openCreateModal = useCallback((startMinutes: number, locationId?: string) => {
    setModalStartMinutes(startMinutes);
    setModalLocationId(locationId);
    setModalActivity(null);
    setModalMode('create');
    setModalOpen(true);
  }, []);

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

  // Busy locations only (owner decision 15.12), in dictionary order — the
  // locations array arrives sort-ordered from the API, like the desktop
  // default column order.
  const busyLocationIds = useMemo(
    () => new Set(dayActivities.map((a) => a.locationId)),
    [dayActivities],
  );
  const busyLocations = useMemo(
    () => locations.filter((l) => busyLocationIds.has(l.id)),
    [locations, busyLocationIds],
  );

  // Group activities per location column
  const activitiesByLocation = useMemo(() => {
    const map = new Map<string, ScheduleAdminDTO[]>();
    for (const activity of dayActivities) {
      const arr = map.get(activity.locationId) ?? [];
      arr.push(activity);
      map.set(activity.locationId, arr);
    }
    return map;
  }, [dayActivities]);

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

      {/* ── Location columns — horizontal snap scroll when 2+ are busy ── */}
      <div
        data-testid="mobile-day-scroll"
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden"
      >
        {busyLocations.map((location) => {
          const colActivities = activitiesByLocation.get(location.id) ?? [];
          return (
            <div
              key={location.id}
              data-testid={`mobile-day-location-${location.id}`}
              data-location-id={location.id}
              className="flex h-full min-w-0 flex-shrink-0 flex-col snap-start border-l border-line first:border-l-0"
              style={{ width: `${100 / Math.min(busyLocations.length, VISIBLE_COLUMNS)}%` }}
            >
              {/* Column header — the location name (shortTitle fits the
                  narrow mobile header, same lexicon as the week chips). */}
              <div
                data-testid={`mobile-day-location-header-${location.id}`}
                className="flex-shrink-0 truncate px-2 py-2 text-center text-xs font-medium uppercase tracking-wide"
                style={{ color: 'var(--ink-mid)' }}
                title={location.title}
              >
                {location.shortTitle || location.title}
              </div>

              {/* Card canvas — same absolute time-geometry as the desktop
                  DayColumn: slots in flow, cards absolutely positioned over
                  them (ActivityCard positions itself from gridStart +
                  cellHeight), occupied slots let clicks pass to the cards.
                  No DnD droppable, no stamp, no carousel on mobile. */}
              <div className="min-h-0 flex-1 overflow-y-auto">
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
                        data-testid={`mobile-day-slot-${location.id}-${i}`}
                        data-slot-index={i}
                        className={`${isHour ? 'border-t border-line' : isHalfHour ? 'border-t border-dashed border-line' : 'border-t border-dotted border-line/30'}${isOccupied ? ' pointer-events-none' : ''}`}
                        style={{ height: slotHeight }}
                        onClick={(e) => {
                          // DayColumn's guard: only a click on the slot
                          // itself (not bubbling card content) opens the form.
                          if (e.target === e.currentTarget) {
                            openCreateModal(slotMinutes, location.id);
                          }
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
          createDefaults={{ date: selectedDayISO, startMinutes: modalStartMinutes, locationId: modalLocationId }}
        />
      )}

      {/* #286: pending-confirm delete dialog — context-driven, same parity
          as the desktop day view and the mobile week view. */}
      <ActivityDeleteConfirmDialog />
    </div>
  );
}
