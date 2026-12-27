'use client';

import React, { useState, useCallback } from 'react';
import { DndContext, DragOverlay, closestCenter, pointerWithin, useSensor, useSensors, PointerSensor, TouchSensor } from '@dnd-kit/core';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useDnD } from '@/hooks/useDnD';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO } from '@memo/domain';
import { TimeColumn } from './TimeColumn';
import { DayColumn } from './DayColumn';
import { ActivityCard } from './ActivityCard';
import { ActivityDeleteConfirmDialog } from './ActivityDeleteConfirmDialog';
import { ScheduleColumnHeader } from './ScheduleColumnHeader';
import { ActivityDetailsModal } from '../modal/ActivityDetailsModal';
import { DAYS, TIME_COL_WIDTH, isSameDay } from '@/lib/utils';
import { formatTime, getMonday, toISODate, dayIndexToDate } from '@/lib/datetime';

export function WeekView() {
  const {
    activities,
    scheduleIndex,
    masters,
    services,
    locations,
    loading,
    error,
    addActivity,
    updateActivity,
    gridStartMinutes,
    gridEndMinutes,
  } = useScheduleData();
  const { currentWeek, stamp, filterMasterIds, filterLocationIds, openDayView } = useScheduleView();
  const { cellHeight, gridFrequency } = useGridSettings();
  const { showToast } = useUI();
  const monday = getMonday(currentWeek);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalDayIndex, setModalDayIndex] = useState(0);
  const [modalStartMinutes, setModalStartMinutes] = useState(0);

  const openCreateModal = useCallback((dayIndex: number, startMinutes: number) => {
    setModalDayIndex(dayIndex);
    setModalStartMinutes(startMinutes);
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

  // GH #809: the master's week is read-only — creation (stamp-based slot
  // click) and drag are dead for him; the modal still OPENS from a card tap
  // (the read mode lives inside the modal, Task 5).
  const { user } = useAuth();
  const isMaster = user?.role === 'master';

  const handleCreateActivity = React.useCallback(
    (dayIndex: number, startMinutes: number) => {
      if (isMaster) return;
      if (!stamp.ready || !stamp.masterId || !stamp.serviceId || stamp.locations.size === 0) return;
      const service = services.find((s) => s.id === stamp.serviceId);
      if (!service) return;
      const firstLocation = stamp.locations.values().next().value as string;
      const location = locations.find((l) => l.id === firstLocation);

      // Вариант C (GH #551, US-7 рев.4): 0 копируется как есть — это легальное
      // «запись закрыта»; громкий тост объясняет, откуда взялся ноль.
      const capacity = location?.defaultCapacity ?? 0;
      addActivity({
        dayIndex,
        masterId: stamp.masterId,
        serviceId: stamp.serviceId,
        locationId: firstLocation,
        startMinutes,
        durationMinutes: service.durationMinutes,
        capacity,
        isPrivate: false,
      });

      const createdLabel = `Создано: ${service.name} — ${DAYS[dayIndex]} ${formatTime(startMinutes)}`;
      showToast(
        capacity === 0 && location
          ? `${createdLabel} — запись закрыта (у зала «${location.title}» не задана вместимость)`
          : createdLabel,
      );
    },
    [isMaster, stamp, services, locations, addActivity, showToast],
  );

  const {
    dragId,
    dragCopy,
    ghostPosition,
    activeDragActivity,
    draggedSnappedTime,
    onDragStart,
    onDragOver,
    onDragEnd,
    handleDragCancel,
  } = useDnD({
    activities,
    addActivity,
    updateActivity,
    showToast,
    gridFrequency,
    gridStartMinutes,
  });

  // Use pre-built index from schedule context for O(1) day lookups
  const activitiesByDate = scheduleIndex.byDate;

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    return d;
  });

  const today = new Date();

  const dragMaster = activeDragActivity
    ? masters.find((a) => a.id === activeDragActivity.masterId) || masters[0]
    : null;

  // Calculate ghost span for drag overlay (how many slots the dragged card occupies)
  const ghostHeight = activeDragActivity ? Math.ceil(activeDragActivity.durationMinutes / gridFrequency) : null;

  // NowLine
  const [nowPos, setNowPos] = useState(0);
  React.useEffect(() => {
    const update = () => {
      const now = new Date();
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      setNowPos((nowMinutes - gridStartMinutes) * cellHeight / 30);
    };
    update();
    const iv = setInterval(update, 30000);
    return () => clearInterval(iv);
  }, [cellHeight, gridStartMinutes]);

  const showNowLine = days.some(d => isSameDay(d, today)) && nowPos >= 0;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-text-secondary">
        <div className="animate-pulse space-y-4">
          <div className="h-4 bg-surface rounded w-32" />
          <div className="h-4 bg-surface rounded w-48" />
          <div className="h-4 bg-surface rounded w-40" />
        </div>
        <span className="ml-3">Загрузка...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-status-error">
        <span>Ошибка загрузки: {error.message}</span>
      </div>
    );
  }

  const hasFilters = filterMasterIds.length > 0 || filterLocationIds.length > 0;

  return (
    <>
      {activities.length === 0 && (
        <div
          data-testid="schedule-empty-hint"
          role="status"
          aria-live="polite"
          className="px-4 py-2 text-sm"
          style={{ color: 'var(--ink-light)' }}
        >
          {hasFilters ? 'Нет занятий по выбранным фильтрам' : 'Нет занятий на эту неделю'}
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={(args) => args.pointerCoordinates ? pointerWithin(args) : closestCenter(args)}
        onDragStart={(event) => {
          // GH #809: the master cannot move/copy activities — the drag is
          // dead in his session (no optimistic move, no ghost).
          if (isMaster) return;
          const nativeEvent = event.activatorEvent as MouseEvent | undefined;
          const dragData = event.active.data?.current as Record<string, unknown> | undefined;
          onDragStart(
            { active: { id: event.active.id, data: { current: { activity: dragData?.activity as ScheduleAdminDTO | undefined } } } },
            { altKey: nativeEvent?.altKey },
          );
        }}
        onDragOver={(event) => {
          onDragOver({
            over: event.over
              ? { id: event.over.id, data: { current: event.over.data?.current } }
              : null,
          });
        }}
        onDragEnd={(event) => {
          onDragEnd({
            active: { id: event.active.id },
            over: event.over ? { id: event.over.id } : null,
          });
        }}
        onDragCancel={() => {
          handleDragCancel();
        }}
      >
        <div className="min-w-[800px] h-full flex flex-col">
          {/* Header row — sticky above cards. Each date is a drill-down:
              click → day view by locations on that exact date (one URL step). */}
          <ScheduleColumnHeader>
            {days.map((day, i) => (
              <button
                key={i}
                type="button"
                onClick={() => openDayView(day, 'locations')}
                data-testid={`week-day-header-${i}`}
                className="flex-1 text-center py-2 text-xs font-medium cursor-pointer transition-colors hover:bg-surface"
                style={{ color: isSameDay(day, today) ? 'var(--brand)' : 'var(--ink-mid)' }}
                title={`Открыть ${DAYS[i]} по локациям`}
                aria-label={`Открыть ${DAYS[i]}, ${day.getDate()} — день по локациям`}
              >
                <div className="uppercase tracking-wide">{DAYS[i]}</div>
                <div className={`text-base font-bold ${isSameDay(day, today) ? 'text-brand' : ''}`}>
                  {day.getDate()}
                </div>
              </button>
            ))}
          </ScheduleColumnHeader>

          {/* Grid row — scrollable */}
          <div data-testid="schedule-grid-scroll" className="flex-1 flex overflow-auto relative">
            <TimeColumn cellHeight={cellHeight} gridFrequency={gridFrequency} gridStartMinutes={gridStartMinutes} gridEndMinutes={gridEndMinutes} />
            {days.map((day, i) => (
              <DayColumn
                key={i}
                dayIndex={i}
                date={day}
                activities={resolveById(activitiesByDate.get(toISODate(day)) ?? [], scheduleIndex.byId)}
                masters={masters}
                locations={locations}
                services={services}
                dragCopy={dragCopy}
                dragId={dragId}
                ghostHeight={ghostHeight}
                ghostDayIndex={ghostPosition?.dayIndex ?? null}
                ghostSlotIndex={ghostPosition?.slotIndex ?? null}
                onCreateActivity={handleCreateActivity}
                onOpenCreateModal={isMaster ? undefined : openCreateModal}
                onOpenEditModal={openEditModal}
                onQuickAdd={isMaster ? undefined : openQuickAdd}
                stampReady={stamp.ready}
                stamp={stamp}
                cellHeight={cellHeight}
                gridFrequency={gridFrequency}
                gridStartMinutes={gridStartMinutes}
                gridEndMinutes={gridEndMinutes}
              />
            ))}

            {/* NowLine — full width across all columns, red */}
            {showNowLine && (
              <div
                data-testid="now-line"
                className="absolute left-0 right-0 z-[var(--z-slot-hover)] pointer-events-none"
                style={{ top: nowPos, marginLeft: TIME_COL_WIDTH }}
              >
                <div className="flex items-center">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm" />
                  <div className="flex-1 h-[2px] bg-red-500" />
                </div>
              </div>
            )}
          </div>
        </div>

        <DragOverlay dropAnimation={null}>
          {activeDragActivity && dragMaster ? (
            <div className="opacity-80 scale-95 relative" style={{ width: '180px' }} data-drag-ghost="true">
              {/* Time preview label — shows snapped position while dragging */}
              {draggedSnappedTime != null && (
                <div
                  className="absolute -top-6 left-1/2 -translate-x-1/2 z-[var(--z-drag-chip)] px-2 py-0.5 rounded-full text-[11px] font-bold text-white shadow-lg whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand, #004D56)' }}
                >
                  {formatTime(draggedSnappedTime)}
                </div>
              )}
              <ActivityCard
                activity={
                  draggedSnappedTime != null
                    ? { ...activeDragActivity, startMinutes: draggedSnappedTime }
                    : activeDragActivity
                }
                master={dragMaster}
                locations={locations}
                style={{ top: 0 }}
              />
            </div>
          ) : null}
        </DragOverlay>

        {modalOpen && (
          <ActivityDetailsModal
            isOpen
            onClose={closeModal}
            activity={modalActivity}
            mode={modalMode}
            createDefaults={{ date: dayIndexToDate(monday, modalDayIndex), startMinutes: modalStartMinutes }}
          />
        )}

        {/* #286 Task 5: pending-confirm delete dialog — context-driven, so it
            survives the deleted card's unmount (Task 6 swaps in DeleteDialog). */}
        <ActivityDeleteConfirmDialog />
      </DndContext>
    </>
  );
}
