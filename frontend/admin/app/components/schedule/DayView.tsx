'use client';

import React, { useState, useCallback, useMemo } from 'react';
import { DndContext, DragOverlay, closestCorners, pointerWithin, rectIntersection, useSensor, useSensors, PointerSensor, TouchSensor, KeyboardSensor } from '@dnd-kit/core';
import type { CollisionDetection } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUI } from '@/contexts/UIContext';
import { useUserSettings } from '@/contexts/UserSettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { useDnD } from '@/hooks/useDnD';
import { useColumnReorder } from '@/hooks/useColumnReorder';
import { resolveById } from '@memo/domain';
import type { ScheduleAdminDTO, Location, Master } from '@memo/domain';
import { TimeColumn } from './TimeColumn';
import { DayColumn } from './DayColumn';
import { ActivityCard } from './ActivityCard';
import { ActivityDeleteConfirmDialog } from './ActivityDeleteConfirmDialog';
import { ScheduleColumnHeader, SortableColumnHeader } from './ScheduleColumnHeader';
import { ArchiveBadge } from '@/app/components/shared/ArchiveBadge';
import { ActivityDetailsModal } from '../modal/ActivityDetailsModal';
import { TIME_COL_WIDTH, isSameDay, displayMasterName } from '@/lib/utils';
import { formatTime, toISODate } from '@/lib/datetime';

/**
 * Custom collision detection that separates column drags from activity drags.
 * When dragging a column header, only considers other column headers as drop targets.
 * Activity drops with a pointer target the time slot under that pointer.
 */
const separatedCollisionDetection: CollisionDetection = (args) => {
  const { active, droppableContainers } = args;
  const activeData = active.data?.current as Record<string, unknown> | undefined;

  if (activeData?.type === 'column') {
    // Column drag: only consider droppables that are columns (no type or type !== 'slot')
    const columnContainers = droppableContainers.filter((container) => {
      const containerData = container.data?.current as Record<string, unknown> | undefined;
      // Column headers from SortableContext don't have data.type set by useDroppable,
      // but they DO have data set by useSortable. We want containers that are NOT slots.
      return containerData?.type !== 'slot';
    });

    // Use rectIntersection for column-to-column (horizontal layout)
    return rectIntersection({
      ...args,
      droppableContainers: columnContainers,
    });
  }

  const slots = droppableContainers.filter((container) => container.data.current?.type === 'slot');
  const slotArgs = { ...args, droppableContainers: slots };
  return args.pointerCoordinates ? pointerWithin(slotArgs) : closestCorners(slotArgs);
};

export function DayView() {
  const {
    scheduleIndex,
    masters,
    services,
    locations,
    scheduleMasters,
    scheduleLocations,
    addActivity,
    updateActivity,
    loading,
    error,
    gridStartMinutes,
    gridEndMinutes,
  } = useScheduleData();
  const {
    stamp,
    filterMasterIds,
    filterLocationIds,
    selectedDay,
    columnMode,
  } = useScheduleView();
  const { cellHeight, gridFrequency } = useGridSettings();
  const { showToast } = useUI();
  const { getColumnOrder, settings, setColumnOrder: saveColumnOrder } = useUserSettings();

  // Active dragged column ghost state
  const [activeColumn, setActiveColumn] = useState<{ id: string; name: string } | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalActivity, setModalActivity] = useState<ScheduleAdminDTO | null>(null);
  const [modalMode, setModalMode] = useState<'edit' | 'quickAdd' | 'create'>('edit');
  const [modalStartMinutes, setModalStartMinutes] = useState(0);
  // GH #595 §4.4: префилл-локация кликнутой колонки — приходит только из
  // пер-колоночного замкнутого обработчика (режим колонок-по-локациям).
  const [modalLocationId, setModalLocationId] = useState<string | undefined>(undefined);

  // Day view renders a single day — the slot's calendar date IS selectedDay
  // regardless of the weekday index the column reports (GH #280). Третий
  // параметр — DayView-внутренний: сигнатура общего колбэка DayColumn
  // (dayIndex, startMinutes) не меняется, WeekView делит её без предотметки.
  const openCreateModal = useCallback((_dayIndex: number, startMinutes: number, locationId?: string) => {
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

  // GH #809: the master's day is read-only — creation (stamp-based slot
  // click / long-press) and drag are dead for him; the modal still OPENS
  // from a card tap (the read mode lives inside the modal, Task 5).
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

      const createdLabel = `Создано: ${service.name} — ${formatTime(startMinutes)}`;
      showToast(
        capacity === 0 && location
          ? `${createdLabel} — запись закрыта (у зала «${location.title}» не задана вместимость)`
          : createdLabel,
      );
    },
    [isMaster, stamp, services, locations, addActivity, showToast],
  );

  // Resolve activities for the selected day
  const selectedDayISO = useMemo(() => toISODate(selectedDay), [selectedDay]);

  const dayActivities = useMemo(() => {
    const ids = scheduleIndex.byDate.get(selectedDayISO) ?? [];
    return resolveById(ids, scheduleIndex.byId);
  }, [scheduleIndex, selectedDayISO]);

  // DnD — must be before `columns` so dragId/activeDragActivity are available
  const columnField = columnMode === 'locations' ? 'locationId' as const : 'masterId' as const;

  // GH #267: archived columns — shown AFTER active ones, outside reorder/DnD.
  // A column appears only when BOTH hold: its gate toggle is on AND the visible
  // day has ≥1 activity of this master/location that passed the gates
  // (dayActivities = context's gated filteredItems for the selected day).
  // Sorting follows the general directory rule (sort_order, then name). Dedup
  // with active columns is impossible by definition (archived ids are disjoint).
  const archivedColumns = useMemo(() => {
    const cols: Array<{ id: string; name: string }> = [];
    if (columnMode === 'masters') {
      if (!settings.showArchivedMasters) return cols;
      const archived = scheduleMasters
        .filter((m) => m.archived)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || displayMasterName(a).localeCompare(displayMasterName(b)));
      for (const m of archived) {
        if (dayActivities.some((a) => a.masterId === m.id)) {
          cols.push({ id: m.id, name: displayMasterName(m) });
        }
      }
    } else {
      if (!settings.showArchivedLocations) return cols;
      const archived = scheduleLocations
        .filter((l) => l.archived)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.title.localeCompare(b.title));
      for (const l of archived) {
        if (dayActivities.some((a) => a.locationId === l.id)) {
          cols.push({ id: l.id, name: l.title });
        }
      }
    }
    return cols;
  }, [columnMode, scheduleMasters, scheduleLocations, dayActivities, settings.showArchivedMasters, settings.showArchivedLocations]);

  const archivedColumnIds = useMemo(
    () => new Set(archivedColumns.map((c) => c.id)),
    [archivedColumns],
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
    activities: dayActivities,
    addActivity,
    updateActivity,
    showToast,
    gridFrequency,
    gridStartMinutes,
    preserveActivityDay: true,
    columnField,
    archivedColumnIds,
  });

  // Determine columns based on filter selection and user column order preference
  const columns = useMemo(() => {
    if (columnMode === 'locations') {
      const occupiedIds = new Set(dayActivities.map(activity => activity.locationId));
      const allLocations = isMaster
        ? locations.filter(location => occupiedIds.has(location.id))
        : locations;
      // Empty filter = show all locations (ordered by user settings or default)
      if (filterLocationIds.length === 0) {
        const order = getColumnOrder('locations');
        return order.length > 0 && !isMaster
          ? order.map(id => allLocations.find(l => l.id === id)).filter(Boolean) as typeof allLocations
          : allLocations;
      }
      // Filter active: show only filtered columns but respect user column order
      const filterSet = new Set(filterLocationIds);
      const order = getColumnOrder('locations');
      if (order.length > 0) {
        const ordered = order.filter(id => filterSet.has(id));
        // Append any filter IDs not in saved order (newly re-added columns)
        for (const id of filterLocationIds) {
          if (!ordered.includes(id)) {
            ordered.push(id);
          }
        }
        return ordered
          .map(id => allLocations.find(l => l.id === id))
          .filter(Boolean) as typeof allLocations;
      }
      return filterLocationIds
        .map(id => allLocations.find(l => l.id === id))
        .filter(Boolean) as typeof allLocations;
    } else {
      const allMasters = masters;
      // Empty filter = show all masters (ordered by user settings or default)
      if (filterMasterIds.length === 0) {
        const order = getColumnOrder('masters');
        return order.length > 0
          ? order.map(id => allMasters.find(m => m.id === id)).filter(Boolean) as typeof allMasters
          : allMasters;
      }
      // Filter active: show only filtered columns but respect user column order
      const filterSet = new Set(filterMasterIds);
      const order = getColumnOrder('masters');
      if (order.length > 0) {
        const ordered = order.filter(id => filterSet.has(id));
        // Append any filter IDs not in saved order (newly re-added columns)
        for (const id of filterMasterIds) {
          if (!ordered.includes(id)) {
            ordered.push(id);
          }
        }
        return ordered
          .map(id => allMasters.find(m => m.id === id))
          .filter(Boolean) as typeof allMasters;
      }
      return filterMasterIds
        .map(id => allMasters.find(m => m.id === id))
        .filter(Boolean) as typeof allMasters;
    }
  }, [columnMode, locations, masters, filterMasterIds, filterLocationIds, getColumnOrder, dayActivities, isMaster]);

  // Column reorder
  const {
    orderedColumns,
    onColumnDrop,
  } = useColumnReorder({
    // #172: the domain Location label is now `title`; the reorder/column-header
    // shape is the shared loose `{id, name}` (masters keep `name`), so the
    // location side is normalized to it here. Downstream (SortableColumnHeader,
    // column drag data, ghost header) reads `.name` for BOTH modes.
    columns: columns.map((c) => ({
      id: c.id,
      name: columnMode === 'locations' ? (c as Location).title : (c as Master).name,
      sortOrder: c.sortOrder,
    })),
    columnMode,
    initialOrder: columnMode === 'masters' ? settings.columnOrderMasters : settings.columnOrderLocations,
    onOrderChange: (order) => saveColumnOrder(columnMode, order),
  });

  // Group activities by column
  const activitiesByColumn = useMemo(() => {
    const map = new Map<string, ScheduleAdminDTO[]>();
    for (const activity of dayActivities) {
      const colKey = columnMode === 'locations' ? activity.locationId : activity.masterId;
      const arr = map.get(colKey) ?? [];
      arr.push(activity);
      map.set(colKey, arr);
    }
    return map;
  }, [dayActivities, columnMode]);

  // Dynamic column ghost height based on actual grid range
  const columnGhostHeight = (gridEndMinutes - gridStartMinutes) * cellHeight / 30;

  const today = new Date();

  const dragMaster = activeDragActivity
    ? masters.find((a) => a.id === activeDragActivity.masterId) || masters[0]
    : null;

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

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    // Task 8 / US-6 prep: keyboard column reorder — sortableKeyboardCoordinates
    // moves the active column between sibling column droppables on arrow keys.
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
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

  const hasFilters = isMaster
    ? filterLocationIds.length > 0 && filterLocationIds.length < locations.length
    : filterMasterIds.length > 0 || filterLocationIds.length > 0;

  return (
    <>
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
      <DndContext
        sensors={sensors}
      collisionDetection={separatedCollisionDetection}
      onDragStart={(event) => {
        // GH #809: the master cannot move/re-order columns or activities —
        // the whole drag surface is dead in his session.
        if (isMaster) return;
        const activeData = event.active.data?.current as Record<string, unknown> | undefined;

        if (activeData?.type === 'column') {
          // Column drag — show ghost overlay, clear any leftover activity ghost state
          const col = activeData.column as { id: string; name: string };
          setActiveColumn(col);
          handleDragCancel();
          return;
        }

        // Activity card drag
        const nativeEvent = event.activatorEvent as MouseEvent | undefined;
        onDragStart(
          { active: { id: event.active.id, data: { current: { activity: activeData?.activity as ScheduleAdminDTO | undefined } } } },
          { altKey: nativeEvent?.altKey },
        );
      }}
      onDragOver={(event) => {
        const activeData = event.active.data?.current as Record<string, unknown> | undefined;
        // Only process activity card drag-over events
        if (activeData?.type !== 'column') {
          onDragOver({
            over: event.over
              ? { id: event.over.id, data: { current: event.over.data?.current } }
              : null,
          });
        }
      }}
      onDragEnd={(event) => {
        const { active, over } = event;

        // Clear column drag state regardless of outcome
        setActiveColumn(null);

        if (!over) return;

        const activeData = active.data?.current as Record<string, unknown> | undefined;
        const overData = over.data?.current as Record<string, unknown> | undefined;

        if (activeData?.type === 'column') {
          // Column reorder — check if drop target is a column by ID (not a slot droppable)
          const columnIds = new Set(orderedColumns.map(c => c.id));
          if (columnIds.has(String(over.id)) && active.id !== over.id) {
            // Compute direction: dragging right (dragIdx < targetIdx) → insert AFTER target, left → BEFORE
            const dragIdx = orderedColumns.findIndex(c => c.id === String(active.id));
            const targetIdx = orderedColumns.findIndex(c => c.id === String(over.id));
            const direction = dragIdx < targetIdx ? 'after' : 'before';
            onColumnDrop(String(active.id), String(over.id), direction);
          }
        } else {
          // Activity card move
          const columnId = overData?.columnId as string | undefined;
          onDragEnd({
            active: { id: active.id },
            over: over ? { id: over.id, columnId } : null,
          });
        }
      }}
      onDragCancel={() => {
        handleDragCancel();
        setActiveColumn(null);
      }}
    >
      <div className="min-w-[600px] h-full flex flex-col">
        {/* Column headers — inside DndContext, using SortableContext for @dnd-kit sortable */}
        <SortableContext items={orderedColumns.map(c => c.id)} strategy={horizontalListSortingStrategy}>
          <ScheduleColumnHeader>
            {orderedColumns.map((col, index) => (
              <SortableColumnHeader
                key={col.id}
                col={col}
                isDropTarget={false}
                isFirst={index === 0}
                isLast={index === orderedColumns.length - 1}
                onMoveLeft={index > 0 ? () => {
                  const prevCol = orderedColumns[index - 1];
                  onColumnDrop(col.id, prevCol.id);
                } : undefined}
                onMoveRight={index < orderedColumns.length - 1 ? () => {
                  const nextCol = orderedColumns[index + 1];
                  onColumnDrop(nextCol.id, col.id);
                } : undefined}
              />
            ))}
            {/* GH #267: archived headers — plain (non-sortable), badged.
                Text stays FULL-opacity --ink-mid (#555 → 7.46:1 on the white
                header bar): Task 9 (90fdc27) rejected opacity-60 (4.08:1 < 4.5:1)
                and even 70% composites to 3.54:1 for 12px text. Archived state
                is signalled by the badge's own muted palette (stone-600 on
                stone-200 = 6.08:1), not by dimming the name. */}
            {archivedColumns.map((col) => (
              <div
                key={col.id}
                data-testid={`archived-column-header-${col.id}`}
                className="flex-1 text-center py-2 text-xs font-medium uppercase tracking-wide select-none flex items-center justify-center gap-1"
                style={{ color: 'var(--ink-mid)' }}
              >
                <span>{col.name}</span>
                <ArchiveBadge parts={columnMode === 'masters' ? ['мастер'] : ['локация']} />
              </div>
            ))}
          </ScheduleColumnHeader>
        </SortableContext>

        {/* Grid row — scrollable */}
        <div data-testid="schedule-grid-scroll" className="flex-1 flex overflow-auto relative">
          <TimeColumn cellHeight={cellHeight} gridFrequency={gridFrequency} gridStartMinutes={gridStartMinutes} gridEndMinutes={gridEndMinutes} />
          {orderedColumns.map((col) => {
            const colActivities = activitiesByColumn.get(col.id) ?? [];
            return (
              <DayColumn
                key={col.id}
                dayIndex={0}
                date={selectedDay}
                activities={colActivities}
                masters={masters}
                locations={locations}
                services={services}
                dragCopy={dragCopy}
                dragId={dragId}
                ghostHeight={ghostHeight}
                ghostDayIndex={ghostPosition?.dayIndex ?? null}
                ghostSlotIndex={ghostPosition?.slotIndex ?? null}
                ghostColumnId={ghostPosition?.columnId ?? null}
                onCreateActivity={handleCreateActivity}
                // GH #595 §4.4: в режиме колонок-по-локациям каждая колонка
                // замыкает свой id (он же locationId) в пер-колоночный
                // обработчик открытия — префилл предотметит чекбокс этой
                // локации; мастер-колонки — общий колбэк без предотметки.
                onOpenCreateModal={
                  columnMode === 'locations'
                    ? (dayIndex: number, startMinutes: number) =>
                        openCreateModal(dayIndex, startMinutes, col.id)
                    : openCreateModal
                }
                onOpenEditModal={openEditModal}
                onQuickAdd={isMaster ? undefined : openQuickAdd}
                stampReady={stamp.ready}
                stamp={stamp}
                cellHeight={cellHeight}
                gridFrequency={gridFrequency}
                gridStartMinutes={gridStartMinutes}
                gridEndMinutes={gridEndMinutes}
                columnId={col.id}
              />
            );
          })}

          {/* GH #267: archived columns — view-only, no droppable, muted */}
          {archivedColumns.map((col) => {
            const colActivities = activitiesByColumn.get(col.id) ?? [];
            return (
              // No wrapper opacity: ActivityCard already mutes archived-entity
              // cards to opacity-70 (see 90fdc27); stacking another 70% here
              // compounds to ~49% (≈3.3:1, below the 4.5:1 AA bar).
              <div key={col.id} className="flex flex-col flex-1" data-testid={`archived-day-column-${col.id}`}>
                <DayColumn
                  dayIndex={0}
                  columnId={col.id}
                  date={selectedDay}
                  activities={colActivities}
                  masters={masters}
                  locations={locations}
                  services={services}
                  dragCopy={dragCopy}
                  dragId={dragId}
                  ghostHeight={null}
                  ghostDayIndex={null}
                  ghostSlotIndex={null}
                  ghostColumnId={null}
                  onOpenEditModal={openEditModal}
                  onQuickAdd={isMaster ? undefined : openQuickAdd}
                  stampReady={false}
                  stamp={stamp}
                  cellHeight={cellHeight}
                  gridFrequency={gridFrequency}
                  gridStartMinutes={gridStartMinutes}
                  gridEndMinutes={gridEndMinutes}
                  archived
                />
              </div>
            );
          })}

          {/* NowLine */}
          {isSameDay(selectedDay, today) && nowPos >= 0 && (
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
        {activeColumn ? (
          <div
            className="flex flex-col bg-white rounded-lg overflow-hidden shadow-xl"
            style={{
              width: '180px',
              height: `${columnGhostHeight}px`,
              border: '1px solid var(--line)',
              opacity: 0.9,
            }}
            data-drag-ghost="true"
          >
            {/* Header — matches ScheduleColumnHeader / SortableColumnHeader style */}
            <div
              className="text-center py-2 text-xs font-medium uppercase tracking-wide shrink-0"
              style={{
                backgroundColor: 'var(--bg)',
                color: 'var(--ink-mid)',
                borderBottom: '1px solid var(--line)',
              }}
            >
              {activeColumn.name}
            </div>
            {/* Body — matches DayColumn grid background with faint horizontal grid lines */}
            <div
              className="flex-1 relative"
              style={{
                background: 'repeating-linear-gradient(to bottom, var(--line) 0px, var(--line) 1px, transparent 1px, transparent 60px)',
                backgroundColor: 'white',
              }}
            />
          </div>
        ) : activeDragActivity && dragMaster ? (
          <div className="opacity-80 scale-95 relative" style={{ width: '180px' }} data-drag-ghost="true">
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
          createDefaults={{ date: selectedDayISO, startMinutes: modalStartMinutes, locationId: modalLocationId }}
        />
      )}

      {/* #286 Task 5: pending-confirm delete dialog — context-driven, so it
          survives the deleted card's unmount (Task 6 swaps in DeleteDialog). */}
      <ActivityDeleteConfirmDialog />
    </DndContext>
    </>
  );
}
