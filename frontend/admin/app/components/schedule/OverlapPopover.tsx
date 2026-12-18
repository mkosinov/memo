'use client';

import React, { useEffect, useRef, useMemo, useCallback } from 'react';
import type { ScheduleAdminDTO, Master, Location } from '@memo/domain';
import { formatTime } from '@/lib/datetime';
import { ActivityCard } from './ActivityCard';

interface OverlapPopoverProps {
  activities: ScheduleAdminDTO[];
  masterMap: Map<string, Master>;
  locations?: Location[];
  onClose: () => void;
  onSelectActivity: (activity: ScheduleAdminDTO) => void;
  anchorRect: DOMRect;
  cellHeight?: number;
}

/**
 * Assigns activities to minimal columns without time intersections.
 * Greedy algorithm: each activity goes to first available column.
 */
function assignColumns(activities: ScheduleAdminDTO[]): ScheduleAdminDTO[][] {
  const sorted = [...activities].sort((a, b) => a.startMinutes - b.startMinutes);
  const columns: ScheduleAdminDTO[][] = [];

  for (const act of sorted) {
    let placed = false;
    for (const col of columns) {
      const lastInCol = col[col.length - 1];
      if (act.startMinutes >= lastInCol.startMinutes + lastInCol.durationMinutes) {
        col.push(act);
        placed = true;
        break;
      }
    }
    if (!placed) {
      columns.push([act]);
    }
  }

  return columns;
}

/** Screen edge constants */
const POPOVER_MAX_HEIGHT = 400;
const SCREEN_PADDING = 8;
const ANCHOR_GAP = 4;

export function OverlapPopover({
  activities,
  masterMap,
  locations = [],
  onClose,
  onSelectActivity,
  anchorRect,
  cellHeight = 60,
}: OverlapPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columns = assignColumns(activities);

  // Auto-scroll when mouse moves near edges of the scroll container
  const EDGE_THRESHOLD = 50;
  const SCROLL_SPEED = 5;

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!scrollRef.current) return;
    const rect = scrollRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    // Horizontal: if mouse is near right edge, scroll right; near left, scroll left
    if (mouseX > rect.width - EDGE_THRESHOLD) {
      scrollRef.current.scrollLeft += SCROLL_SPEED;
    } else if (mouseX < EDGE_THRESHOLD) {
      scrollRef.current.scrollLeft -= SCROLL_SPEED;
    }

    // Vertical: same logic
    if (mouseY > rect.height - EDGE_THRESHOLD) {
      scrollRef.current.scrollTop += SCROLL_SPEED;
    } else if (mouseY < EDGE_THRESHOLD) {
      scrollRef.current.scrollTop -= SCROLL_SPEED;
    }
  }, []);

  // Close on outside click — but skip if the mousedown target is a popover
  // toggle trigger (the "N cards" badge). The badge uses onClick to toggle
  // the popover, so firing onClose here would race with the badge click and
  // cause the popover to reopen instead of closing.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Element;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        !target.closest('[data-popover-toggle]')
      ) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  // Calculate timeline bounds (same scale as main schedule), in integer minutes
  const allStarts = activities.map(a => a.startMinutes);
  const allEnds = activities.map(a => a.startMinutes + a.durationMinutes);
  // Snap to whole hours (60-min multiples) — the legacy Math.floor/Math.ceil hour rounding
  const timelineStart = Math.floor(Math.min(...allStarts) / 60) * 60;
  const timelineEnd = Math.ceil(Math.max(...allEnds) / 60) * 60;
  const hours = Array.from({ length: (timelineEnd - timelineStart) / 60 + 1 }, (_, i) => timelineStart + i * 60);

  // Position with smart screen edge alignment
  const popoverStyle: React.CSSProperties = useMemo(() => {
    const screenWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const screenHeight = typeof window !== 'undefined' ? window.innerHeight : 768;

    const POPOVER_DEFAULT_WIDTH = 400;

    const s: React.CSSProperties = {
      position: 'fixed',
      zIndex: 'var(--z-popover-stack)',
    };

    // Vertical: prefer below, flip above if no space
    const spaceBelow = screenHeight - anchorRect.bottom;
    const spaceAbove = anchorRect.top;
    if (spaceBelow >= POPOVER_MAX_HEIGHT || spaceBelow > spaceAbove) {
      s.top = anchorRect.bottom + ANCHOR_GAP;
      s.maxHeight = Math.min(POPOVER_MAX_HEIGHT, spaceBelow - SCREEN_PADDING);
    } else {
      s.top = Math.max(SCREEN_PADDING, anchorRect.top - POPOVER_MAX_HEIGHT - ANCHOR_GAP);
      s.maxHeight = Math.min(POPOVER_MAX_HEIGHT, spaceAbove - SCREEN_PADDING);
    }

    // Horizontal: pill always aligns with LEFT or RIGHT edge of popover
    const spaceRight = screenWidth - anchorRect.left;
    const spaceLeft = anchorRect.right;

    if (spaceRight >= POPOVER_DEFAULT_WIDTH) {
      // Plenty of space to the right — align LEFT edge of popover with LEFT edge of pill
      s.left = anchorRect.left;
    } else if (spaceLeft >= POPOVER_DEFAULT_WIDTH) {
      // Not enough space to the right, but enough space to the left
      // Align RIGHT edge of popover with RIGHT edge of pill. Clamped: on the
      // mobile day view a snap column can sit half off-screen, so the pill's
      // right edge may pass the viewport — the popover must stay inside it.
      s.right = Math.max(SCREEN_PADDING, screenWidth - anchorRect.right);
    } else {
      // Neither side has enough space — center on screen with max-width
      const maxWidth = screenWidth - SCREEN_PADDING * 2;
      s.left = SCREEN_PADDING;
      s.right = SCREEN_PADDING;
      s.width = maxWidth;
    }

    // Always cap width to screen
    s.maxWidth = screenWidth - SCREEN_PADDING * 2;

    return s;
  }, [anchorRect]);

  // Stop wheel events from propagating to the schedule behind the popover
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.stopPropagation();
    // Also auto-scroll the inner container when mouse is near edges
    if (!scrollRef.current) return;
    const rect = scrollRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    if (mouseX > rect.width - EDGE_THRESHOLD) {
      scrollRef.current.scrollLeft += SCROLL_SPEED;
    } else if (mouseX < EDGE_THRESHOLD) {
      scrollRef.current.scrollLeft -= SCROLL_SPEED;
    }

    if (mouseY > rect.height - EDGE_THRESHOLD) {
      scrollRef.current.scrollTop += SCROLL_SPEED;
    } else if (mouseY < EDGE_THRESHOLD) {
      scrollRef.current.scrollTop -= SCROLL_SPEED;
    }
  }, []);

  return (
    <div
      ref={popoverRef}
      style={popoverStyle}
      data-testid="overlap-popover"
      className="bg-white rounded-lg shadow-xl border relative overflow-hidden"
      onMouseMove={handleMouseMove}
      onWheel={handleWheel}
    >
      {/* Inner scroll container — handles overflow for both axes */}
      <div
        ref={scrollRef}
        data-testid="popover-scroll-container"
        className="overflow-auto"
        style={{
          maxHeight: popoverStyle.maxHeight || '400px',
          maxWidth: popoverStyle.maxWidth || '90vw',
          minWidth: '300px',
        }}
      >
        {/* Close button */}
        <button
          data-testid="overlap-popover-close"
          onClick={onClose}
          className="absolute top-1 right-1 z-[var(--z-base)] w-6 h-6 flex items-center justify-center rounded-full hover:bg-gray-100 text-gray-500 hover:text-gray-700 transition-colors"
          aria-label="Close popover"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2 2L10 10M10 2L2 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        <div className="flex pr-6">
          {/* Timeline column — same scale as main schedule */}
          <div className="w-12 flex-shrink-0 border-r border-gray-200">
            {hours.map(h => (
              <div
                key={h}
                className="flex items-center text-[10px] text-gray-500 px-1"
                style={{ height: cellHeight * 2 }}
              >
                {formatTime(h)}
              </div>
            ))}
          </div>

          {/* Activity columns */}
          {columns.map((col, colIdx) => (
            <div key={colIdx} className="relative" style={{ minWidth: '120px' }}>
              {col.map(act => {
                const master = masterMap.get(act.masterId) || { id: '', name: 'Unknown', shortName: '?', color: '#666' };
                // Position relative to timelineStart (popover's own snapped start), not the main grid's start
                const topPx = (act.startMinutes - timelineStart) * cellHeight / 30;
                const durMinutes = act.durationMinutes;
                const heightPx = Math.max(durMinutes * cellHeight / 30 - 10, 52);

                return (
                  <div
                    key={act.id}
                    data-testid={`popover-slot-${act.id}`}
                    className="absolute left-1 right-1"
                    style={{ top: `${topPx}px`, height: `${heightPx}px` }}
                  >
                    <ActivityCard
                      activity={act}
                      master={master}
                      locations={locations}
                      gridStart={timelineStart}
                      onEdit={onSelectActivity}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        height: '100%',
                        cursor: 'pointer',
                      }}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
