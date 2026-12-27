'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { hexToRgb, mixWithWhite } from '@/lib/utils';
import { formatTime, generateTimeSlots } from '@/lib/datetime';
import type { ScheduleAdminDTO, Master, Location, StampState, Service } from '@memo/domain';
import { ActivityCard } from './ActivityCard';
import { OverlapPopover } from './OverlapPopover';

// ─── Time-Groups Carousel Model ──────────────────────────────────────
// Activities are grouped by their START time (minutes from midnight, GH #142)
// into fixed time windows. Each group has its own carousel that cycles
// independently. Exported for the mobile day view (#808): it reuses the same
// windows for its «N cards» overlap chip — desktop parity (owner request
// 18.12), no carousel on mobile.

export type TimeGroup = {
  id: 'G1' | 'G2' | 'G3';
  start: number; // minutes from midnight (inclusive)
  end: number;   // minutes from midnight (exclusive)
};

export const TIME_GROUPS: TimeGroup[] = [
  { id: 'G1', start: 540, end: 780 },   // 09:00–12:59
  { id: 'G2', start: 780, end: 960 },   // 13:00–15:59
  { id: 'G3', start: 960, end: 1440 },  // 16:00–23:59
];

export function getGroupForActivity(activity: ScheduleAdminDTO): TimeGroup | undefined {
  return TIME_GROUPS.find(g => activity.startMinutes >= g.start && activity.startMinutes < g.end);
}

interface DayColumnProps {
  dayIndex: number;
  date: Date;
  activities: ScheduleAdminDTO[];
  masters: Master[];
  locations?: Location[];
  services?: Service[];
  dragCopy?: boolean;
  dragId?: string | null;
  ghostHeight?: number | null;
  ghostDayIndex?: number | null;
  ghostSlotIndex?: number | null;
  ghostColumnId?: string | null;
  onCreateActivity?: (dayIndex: number, startMinutes: number) => void;
  onOpenCreateModal?: (dayIndex: number, startMinutes: number) => void;
  onOpenEditModal?: (activity: ScheduleAdminDTO) => void;
  onQuickAdd?: (activity: ScheduleAdminDTO) => void;
  stampReady?: boolean;
  stamp?: StampState;
  cellHeight?: number;
  gridFrequency?: number;
  /** Grid bounds in minutes from midnight (GH #142). */
  gridStartMinutes?: number;
  gridEndMinutes?: number;
  /**
   * Column identity (master or location ID) — included in droppable slot data
   * for cross-column DnD. When set, the column testid becomes
   * `day-view-column-<id>` (GH #361: unique per column in DayView — the
   * shared `day-column-0` resolved to N elements under strict mode); the
   * `day-column-<n>` pattern stays week-view-only, where it is unique.
   */
  columnId?: string;
  /**
   * GH #267: archived column — slots register no droppable and the stamp
   * preview is off; the column is view-only (never a drop target).
   */
  archived?: boolean;
}

interface DroppableSlotProps {
  dayIndex: number;
  slotIndex: number;
  slotMinutes: number;
  isHour: boolean;
  isHalfHour?: boolean;
  dragCopy?: boolean;
  onClick?: (dayIndex: number, startMinutes: number) => void;
  onOpenModal?: (dayIndex: number, startMinutes: number) => void;
  stampReady?: boolean;
  stamp?: StampState;
  masters?: Master[];
  services?: Service[];
  cellHeight?: number;
  columnId?: string;
  /** When true, suppress slot-level isOver border (column ghost already covers it) */
  suppressIsOverGhost?: boolean;
  /** When true, the slot overlaps with an activity card — disable pointer events so clicks reach the card */
  occupied?: boolean;
  children?: React.ReactNode;
}

/**
 * GH #267: slot WITHOUT droppable registration and WITHOUT create-on-click —
 * used by archived columns, which are view-only: never a drop target (a drop
 * would 422 MASTER_NOT_ACTIVE) and never a creation surface. Same base markup
 * as DroppableSlot minus the dnd-kit hook and interaction handlers.
 */
function PlainSlot({ dayIndex, slotIndex, isHour, isHalfHour, cellHeight = 60, occupied, children }: Pick<DroppableSlotProps, 'dayIndex' | 'slotIndex' | 'isHour' | 'isHalfHour' | 'cellHeight' | 'occupied' | 'children'>) {
  return (
    <div
      data-testid={occupied ? `slot-${dayIndex}-${slotIndex}` : 'empty-slot'}
      data-slot-index={slotIndex}
      className={`${isHour ? 'border-t border-line' : isHalfHour ? 'border-t border-dashed border-line' : 'border-t border-dotted border-line/30'}${occupied ? ' pointer-events-none' : ''}`}
      style={{ height: cellHeight }}
    >
      {children}
    </div>
  );
}

// ─── DroppableSlot ────────────────────────────────────────────────────────

function DroppableSlot({ dayIndex, slotIndex, slotMinutes, isHour, isHalfHour, dragCopy, onClick, onOpenModal, stampReady, stamp, masters, services, cellHeight = 60, columnId, suppressIsOverGhost, occupied, children }: DroppableSlotProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: `slot-${columnId ?? dayIndex}-${slotIndex}`,
    data: { type: 'slot', dayIndex, slotIndex, columnId },
  });

  const [hoveredStampSlot, setHoveredStampSlot] = useState<number | null>(null);

  const showStampGhost = stampReady && hoveredStampSlot === slotIndex && !isOver;
  const stampGhostPreview = showStampGhost && stamp?.masterId && stamp?.serviceId
    ? (() => {
        const master = masters?.find(a => a.id === stamp.masterId);
        const service = services?.find(s => s.id === stamp.serviceId);
        if (!master || !service) return null;
        const rgb = hexToRgb(master.color);
        const endTimeMinutes = slotMinutes + service.durationMinutes;
        return { master, service, rgb, endTimeMinutes };
      })()
    : null;

  const stampGhostStyle: React.CSSProperties | null = (stampReady && isOver && stamp?.masterId && masters)
    ? (() => {
        const master = masters.find(a => a.id === stamp.masterId);
        if (!master) return null;
        const rgb = hexToRgb(master.color);
        const mixed = mixWithWhite(rgb, 0.85);
        return {
          border: `2px dashed ${dragCopy ? '#22c55e' : 'var(--brand, #004D56)'}`,
          backgroundColor: dragCopy ? 'rgba(34,197,94,0.06)' : `rgba(${mixed.r}, ${mixed.g}, ${mixed.b}, 0.15)`,
          pointerEvents: 'none',
          zIndex: 'var(--z-drag-ghost)',
          position: 'relative' as const,
        };
      })()
    : !suppressIsOverGhost && isOver
      ? {
          border: `2px dashed ${dragCopy ? '#22c55e' : 'var(--brand, #004D56)'}`,
          backgroundColor: dragCopy ? 'rgba(34,197,94,0.06)' : 'rgba(0,77,86,0.085)',
          borderRadius: '12px',
          pointerEvents: 'none',
          zIndex: 'var(--z-drag-ghost)',
          position: 'relative' as const,
          margin: '1px 6px',
        }
      : {};

  const handleMouseEnter = (e: React.MouseEvent<HTMLDivElement>) => {
    if (stampReady && e.target === e.currentTarget) {
      setHoveredStampSlot(slotIndex);
    }
  };

  const handleMouseLeave = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      setHoveredStampSlot(null);
    }
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      if (!stampReady && onOpenModal) {
        onOpenModal(dayIndex, slotMinutes);
      } else if (onClick) {
        onClick(dayIndex, slotMinutes);
      }
    }
  };

  return (
    <div
      ref={setNodeRef}
      data-testid={occupied ? `slot-${columnId ?? dayIndex}-${slotIndex}` : 'empty-slot'}
      data-slot-index={slotIndex}
      className={`${isHour ? 'border-t border-line' : isHalfHour ? 'border-t border-dashed border-line' : 'border-t border-dotted border-line/30'}${occupied ? ' pointer-events-none' : ''}`}
      style={{ height: cellHeight, ...stampGhostStyle }}
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {children}
      {stampGhostPreview && (
        <div
          data-stamp-ghost
          className="absolute inset-x-1 rounded-lg pointer-events-none overflow-hidden flex flex-col"
          style={{
            top: 0,
            height: cellHeight * 2,
            border: '2px dashed rgba(0,77,86,0.3)',
            backgroundColor: `rgba(${stampGhostPreview.rgb.r}, ${stampGhostPreview.rgb.g}, ${stampGhostPreview.rgb.b}, 0.08)`,
            borderLeft: `3px solid ${stampGhostPreview.master.color}`,
            zIndex: 'var(--z-header)',
          }}
        >
          <div className="px-2 pt-1.5 pb-1">
            <span
              className="inline-block px-1.5 py-0.5 rounded-full text-[9px] font-semibold text-white opacity-60"
              style={{ backgroundColor: stampGhostPreview.master.color }}
            >
              {formatTime(slotMinutes)}–{formatTime(stampGhostPreview.endTimeMinutes)}
            </span>
          </div>
          <div className="px-2 opacity-50">
            <div className="text-xs font-semibold leading-tight line-clamp-1">
              {stampGhostPreview.service.name}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── DayColumn ────────────────────────────────────────────────────────────

export function DayColumn({ dayIndex, activities, masters, locations = [], services = [], dragCopy, dragId, ghostHeight, ghostDayIndex, ghostSlotIndex, ghostColumnId, onCreateActivity, onOpenCreateModal, onOpenEditModal, onQuickAdd, stampReady, stamp, cellHeight = 60, gridFrequency = 30, gridStartMinutes = 540, gridEndMinutes = 1260, columnId, archived = false }: DayColumnProps) {
  const [popoverData, setPopoverData] = useState<{
    activities: ScheduleAdminDTO[];
    anchorRect: DOMRect;
  } | null>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const lastWheelTime = useRef(0);
  const activeGroupTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isMouseInsideRef = useRef(false);

  // Reset active group after timeout — but only if mouse is not inside the column
  // (mousemove auto-promote should keep the group active while hovering)
  const resetActiveGroup = useCallback(() => {
    if (activeGroupTimeoutRef.current) {
      clearTimeout(activeGroupTimeoutRef.current);
    }
    activeGroupTimeoutRef.current = setTimeout(() => {
      if (!isMouseInsideRef.current) {
        setActiveGroupId(null);
        setCycledGroupIds(new Set());
      }
    }, 1000);
  }, []);

  // Generate slots at gridFrequency intervals (minutes). Slot height is scaled to keep total grid height constant.
  const slotHeight = useMemo(() => cellHeight * (gridFrequency / 30), [cellHeight, gridFrequency]);
  const slots = useMemo(() => generateTimeSlots(gridFrequency, gridStartMinutes, gridEndMinutes), [gridFrequency, gridStartMinutes, gridEndMinutes]);

  const masterMap = useMemo(() => new Map(masters.map(a => [a.id, a])), [masters]);

  // When a column-level ghost is active for this column, suppress individual slot-level isOver borders
  const hasColumnGhost = ghostColumnId === columnId && ghostSlotIndex != null && ghostHeight != null;

  // Per-card z-index: each activity has ONE z-index (0 = frontmost) used everywhere.
  // Each activity's z is its position within its time group (sorted by startMinutes).
  // Re-initialize when activities change (e.g., navigating to a new date).
  const [zIndices, setZIndices] = useState<Record<string, number>>({});
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  // Track all group IDs being cycled together (primary + adjacent solos)
  // so adjacent solo activities aren't treated as "background"
  const [cycledGroupIds, setCycledGroupIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    const initial: Record<string, number> = {};
    for (const act of activities) {
      const group = getGroupForActivity(act);
      if (!group) {
        initial[act.id] = 0;
        continue;
      }
      const activitiesInGroup = activities.filter(a => getGroupForActivity(a)?.id === group.id);
      const sorted = [...activitiesInGroup].sort((a, b) => a.startMinutes - b.startMinutes || a.id.localeCompare(b.id));
      const indexInGroup = sorted.findIndex(a => a.id === act.id);
      initial[act.id] = indexInGroup >= 0 ? indexInGroup : 0;
    }
    setZIndices(initial);
    setActiveGroupId(null); // reset active group on new activities
    setCycledGroupIds(new Set());
  }, [activities]);

  // Reset activeGroupId on mouseleave
  useEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const handleMouseLeave = () => {
      isMouseInsideRef.current = false;
      if (activeGroupTimeoutRef.current) {
        clearTimeout(activeGroupTimeoutRef.current);
      }
      setActiveGroupId(null);
      setCycledGroupIds(new Set());
    };
    el.addEventListener('mouseleave', handleMouseLeave);
    return () => el.removeEventListener('mouseleave', handleMouseLeave);
  }, []);

  // Auto-promote group by cursor position: when mouse moves over a CARD in the column,
  // determine which time group the CARD belongs to and set activeGroupId accordingly.
  // This ensures solo groups become visible without requiring scroll (e.g., solo G2 activity
  // hidden behind G1 activities becomes visible when cursor enters 13:00+ area).
  // Only triggers when hovering over an activity card — NOT on empty slots.
  // Uses the CARD's group (not cursor time) so a G2 card at 15:00-16:30 doesn't get
  // dimmed when cursor is at 16:00 (which is in G3's time range).
  useEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const handleMouseMove = (e: MouseEvent) => {
      isMouseInsideRef.current = true;
      const rect = el.getBoundingClientRect();
      const y = e.clientY - rect.top;

      // Check if cursor overlaps with any activity card
      const cursorOverlapping = activities.filter(a => {
        const topPx = (a.startMinutes - gridStartMinutes) * cellHeight / 30;
        const heightPx = Math.max(a.durationMinutes * cellHeight / 30, 60);
        return y >= topPx && y <= topPx + heightPx;
      });

      if (cursorOverlapping.length === 0) {
        // Cursor is over an empty slot — don't set activeGroupId
        return;
      }

      // Use the FIRST overlapping card's group (not cursor time)
      const firstCard = cursorOverlapping[0];
      const cardGroup = getGroupForActivity(firstCard);
      if (cardGroup) {
        setActiveGroupId(cardGroup.id);
      }
    };
    el.addEventListener('mousemove', handleMouseMove);
    return () => el.removeEventListener('mousemove', handleMouseMove);
  }, [activities, cellHeight, gridStartMinutes]);

  // Non-passive wheel handler for scroll carousel
  useEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      if (e.deltaY === 0 || e.ctrlKey) return;

      const rect = el.getBoundingClientRect();
      const y = e.clientY - rect.top;

      // Find ALL activities that visually overlap with the cursor's Y position
      const cursorOverlapping = activities.filter(a => {
        const topPx = (a.startMinutes - gridStartMinutes) * cellHeight / 30;
        const heightPx = Math.max(a.durationMinutes * cellHeight / 30, 52);
        return y >= topPx && y <= topPx + heightPx;
      });

      if (cursorOverlapping.length === 0) return;

      // Determine primary group by CURSOR TIME position (not by which activities overlap).
      // This ensures that at 13:00-13:30 we cycle G2, even if a G1 activity spans into G2.
      const cursorMinutes = gridStartMinutes + y / (cellHeight / 30);
      const primaryGroup = TIME_GROUPS.find(g =>
        cursorMinutes >= g.start && cursorMinutes < g.end
      );

      if (!primaryGroup) return;

      // Find all activities in the primary group
      const primaryGroupActivities = activities.filter(a => {
        const g = getGroupForActivity(a);
        return g?.id === primaryGroup.id;
      });

      // If primary group has 1 activity but cursor also overlaps with activities from adjacent groups
      // (e.g., solo 15:30-17:00 in G2 + solo 16:00-18:00 in G3), include those too
      const hasSolo = primaryGroupActivities.length === 1;
      let cycleActivities = primaryGroupActivities;

      if (hasSolo) {
        // Check adjacent groups for overlapping solo activities
        const adjacentGroupIds = new Set<string>();
        for (const act of cursorOverlapping) {
          const g = getGroupForActivity(act);
          if (g && g.id !== primaryGroup.id) {
            // Check if this activity is a "solo" (group has 1 activity)
            const actGroupActivities = activities.filter(a => {
              const ag = getGroupForActivity(a);
              return ag?.id === g.id;
            });
            if (actGroupActivities.length === 1) {
              adjacentGroupIds.add(g.id);
            }
          }
        }
        if (adjacentGroupIds.size > 0) {
          cycleActivities = activities.filter(a => {
            const g = getGroupForActivity(a);
            if (!g) return false;
            return g.id === primaryGroup.id || adjacentGroupIds.has(g.id);
          });
        }
      }

      if (cycleActivities.length <= 1) return;

      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelTime.current < 200) return;
      lastWheelTime.current = now;

      setActiveGroupId(primaryGroup.id);
      resetActiveGroup();

      // Track all group IDs being cycled (primary + adjacent solos)
      const effectiveGroupIds = new Set<string>();
      for (const act of cycleActivities) {
        const g = getGroupForActivity(act);
        if (g) effectiveGroupIds.add(g.id);
      }
      setCycledGroupIds(effectiveGroupIds);

      const direction = e.deltaY > 0 ? 1 : -1;  // 1 = scroll down, -1 = scroll up
      const sorted = [...cycleActivities].sort((a, b) => a.startMinutes - b.startMinutes || a.id.localeCompare(b.id));

      setZIndices(prev => {
        const newZ = { ...prev };
        const sortedByZ = [...sorted].sort((a, b) => (prev[a.id] ?? 0) - (prev[b.id] ?? 0));
        for (let i = 0; i < sortedByZ.length; i++) {
          newZ[sortedByZ[i].id] = direction === 1
            ? (i - 1 + sortedByZ.length) % sortedByZ.length
            : (i + 1) % sortedByZ.length;
        }
        return newZ;
      });
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [dayIndex, slots, activities, cellHeight, gridStartMinutes, zIndices, slotHeight, resetActiveGroup]);

  return (
    <div
      ref={columnRef}
      data-testid={columnId !== undefined ? `day-view-column-${columnId}` : `day-column-${dayIndex}`}
      data-day-column={dayIndex}
      className="relative flex-1 border-l border-line"
    >
      {slots.map((slotMinutes, i) => {
        const isHour = slotMinutes % 60 === 0;
        const isHalfHour = !isHour && slotMinutes % 30 === 0;
        // A slot is "occupied" if any activity card visually overlaps its vertical range.
        // Activity cards are absolutely positioned, but DroppableSlot divs in normal flow
        // intercept pointer events unless explicitly disabled.
        const slotEndMinutes = slotMinutes + gridFrequency;
        const isOccupied = activities.some(a => {
          const aStart = a.startMinutes;
          const aEnd = a.startMinutes + a.durationMinutes;
          return aStart < slotEndMinutes && aEnd > slotMinutes;
        });
        // GH #267: archived columns register no droppable (never a drop target)
        return archived ? (
          <PlainSlot
            key={i}
            dayIndex={dayIndex}
            slotIndex={i}
            isHour={isHour}
            isHalfHour={isHalfHour}
            cellHeight={slotHeight}
            occupied={isOccupied}
          />
        ) : (
          <DroppableSlot
            key={i}
            dayIndex={dayIndex}
            slotIndex={i}
            slotMinutes={slotMinutes}
            isHour={isHour}
            isHalfHour={isHalfHour}
            dragCopy={dragCopy}
            onClick={onCreateActivity}
            onOpenModal={onOpenCreateModal}
            stampReady={stampReady}
            stamp={stamp}
            masters={masters}
            services={services}
            cellHeight={slotHeight}
            columnId={columnId}
            suppressIsOverGhost={hasColumnGhost}
            occupied={isOccupied}
          />
        );
      })}

      {/* Drag ghost — single continuous dashed outline spanning all target slots */}
      {(ghostColumnId != null ? ghostColumnId === columnId : ghostDayIndex === dayIndex) && ghostSlotIndex != null && ghostHeight != null && (
        <div
          className="absolute inset-x-1 rounded-xl pointer-events-none z-[var(--z-drag-ghost)]"
          style={{
            top: ghostSlotIndex * slotHeight,
            height: ghostHeight * slotHeight,
            border: '2px dashed #004D56',
            backgroundColor: 'rgba(0,77,86,0.06)',
          }}
        />
      )}

      {/* Render activity cards */}
      {activities.map((activity) => {
        // Get z-index for this card (per-card model)
        const z = zIndices[activity.id] ?? 0;

        // Get the time-group for this activity
        const activityGroup = getGroupForActivity(activity);

        // Count total activities in the same time group
        const totalInGroup = activityGroup
          ? activities.filter(a => getGroupForActivity(a)?.id === activityGroup.id).length
          : 1;

        // Determine if this activity should be rendered as background
        // Exclude activities in cycledGroupIds (they're part of the active carousel)
        const isBackground = activeGroupId !== null && activityGroup !== undefined && activityGroup.id !== activeGroupId && !cycledGroupIds.has(activityGroup.id) && (() => {
          // Only show as background if activity visually overlaps with the active group's time range
          const activeGroup = TIME_GROUPS.find(g => g.id === activeGroupId);
          if (!activeGroup) return false;
          const actStart = activity.startMinutes;
          const actEnd = activity.startMinutes + activity.durationMinutes;
          return actStart < activeGroup.end && actEnd > activeGroup.start;
        })();

        let cardOpacity = 1;
        let cardScale = 1;
        let cardZIndex = 20;
        let isClickable = true;

        let ox = 0;
        let oy = 0;

        if (isBackground) {
          // Background: other group, always behind active
          cardOpacity = 0.3;
          cardScale = 1;
          cardZIndex = 10;
          isClickable = false;
        } else if (totalInGroup > 1 || z > 0) {
          isClickable = z === 0;
          cardOpacity = z === 0 ? 1 : Math.max(0, 1 - (z * 0.15));
          cardScale = z === 0 ? 1 : Math.max(0.8, 1 - (z * 0.04));
          cardZIndex = z === 0 ? 25 : 25 - z;
          ox = (12 - z) * z;
          oy = (12 - z) * z;
        }

        const master = masterMap.get(activity.masterId) || masters[0];
        const isThisDragging = dragId === activity.id;

        // Show badge on the topmost card (z=0) in multi-activity groups
        const showBadge = totalInGroup > 1 && z === 0 && !isBackground;

        return (
          <React.Fragment key={activity.id}>
            <ActivityCard
              activity={activity}
              master={master}
              locations={locations}
              onEdit={onOpenEditModal}
              onQuickAdd={onQuickAdd}
              isDragging={isThisDragging}
              isDragCopy={dragCopy}
              gridStart={gridStartMinutes}
              style={{
                transform: `translate(${ox}px, ${oy}px) scale(${cardScale})`,
                zIndex: cardZIndex,
                opacity: cardOpacity,
                pointerEvents: isClickable ? 'auto' : 'none',
                transition: 'opacity 300ms ease, transform 300ms ease',
              }}
            />
            {showBadge && (
              <button
                onMouseDown={(e) => {
                  // Prevent mousedown from reaching the document-level outside-click handler
                  // in OverlapPopover, which would close the popover before our onClick fires.
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  // Toggle popover for this group
                  const groupActivities = activities
                    .filter(a => getGroupForActivity(a)?.id === activityGroup?.id)
                    .sort((a, b) => a.startMinutes - b.startMinutes);
                  // Use stable comparison via activity IDs (array reference changes every render)
                  const isSameGroup = popoverData?.activities &&
                    popoverData.activities.length === groupActivities.length &&
                    popoverData.activities.every((a, i) => a.id === groupActivities[i].id);
                  if (isSameGroup) {
                    setPopoverData(null);
                  } else {
                    setPopoverData({
                      activities: groupActivities,
                      anchorRect: e.currentTarget.getBoundingClientRect(),
                    });
                  }
                }}
                className="absolute right-1 z-[var(--z-badge)] px-1.5 py-0.5 rounded-full bg-white/90 border border-gray-300 text-[10px] font-semibold text-gray-500 shadow-sm hover:bg-white hover:text-gray-700 transition-colors cursor-pointer"
                data-popover-toggle
                style={{
                  top: (activity.startMinutes - gridStartMinutes) * cellHeight / 30 + 2,
                }}
                title="View all overlapping cards"
              >
                {totalInGroup} cards
              </button>
            )}
          </React.Fragment>
        );
      })}

      {/* Bolder lines at group boundaries */}
      {TIME_GROUPS.map(group => (
        <div
          key={`boundary-${group.id}`}
          className="absolute left-0 right-0 border-t-2 border-brand/30 pointer-events-none"
          style={{
            top: (group.start - gridStartMinutes) * cellHeight / 30,
            zIndex: 'var(--z-grid)',
          }}
          data-testid={`group-boundary-${group.id}`}
        />
      ))}

      {/* OverlapPopover — shows all overlapping cards in column layout */}
      {popoverData && (
        <OverlapPopover
          activities={popoverData.activities}
          masterMap={masterMap}
          locations={locations}
          anchorRect={popoverData.anchorRect}
          cellHeight={cellHeight}
          onClose={() => setPopoverData(null)}
          onSelectActivity={(act) => {
            setPopoverData(null);
            onOpenEditModal?.(act);
          }}
        />
      )}

    </div>
  );
}
