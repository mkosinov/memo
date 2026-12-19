'use client';

import React, { useCallback, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAuth } from '@/contexts/AuthContext';
import { ScheduleProvider } from '@/contexts/schedule/ScheduleProvider';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { ActivityDetailsModal } from '@/app/components/modal/ActivityDetailsModal';
import { toISODate } from '@/lib/datetime';

/**
 * GH #808 Task 5 (spec «Расписание — вид «День»»): the mobile header's «+»
 * entry — rendered by MobileHeader ON THE SCHEDULE PAGE ONLY, below md
 * (header is `md:hidden`; this component additionally gates on the shared
 * mobile hook, so nothing mounts at/above md or during SSR/first frame).
 *
 * Opens the SAME create form the schedule views compose
 * (ActivityDetailsModal mode='create') WITHOUT location substitution — the
 * spec's second creation path beside the empty-slot tap (which pre-fills the
 * tapped column's location inside MobileDayView). Desktop's slot-tap entries
 * preselect the selected date, so «+» follows: `date` = the URL-selected day,
 * no slot minutes (00:00) and no locationId.
 *
 * The header lives in the (main) layout — ABOVE the schedule page — so the
 * schedule providers are not in scope here. The modal island therefore mounts
 * its own ScheduleProvider when opened: the queries dedupe with the page's
 * through the shared root QueryClient (same keys/filters from the same URL),
 * and the tree disappears again on close.
 */
export function MobileCreateButton() {
  const pathname = usePathname();
  const { isMobile, isReady } = useIsMobile();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);

  const openCreate = useCallback(() => setOpen(true), []);
  const closeCreate = useCallback(() => setOpen(false), []);

  // Schedule page only, below md, once the breakpoint has been evaluated —
  // SSR/first frame renders nothing (no hydration mismatch by construction).
  // GH #809: the master gets NO create entry — the button is not rendered
  // in his session at all.
  if (pathname !== '/schedule' || !isMobile || !isReady || user?.role === 'master') return null;

  return (
    <>
      <button
        type="button"
        data-testid="mobile-create-btn"
        onClick={openCreate}
        aria-label="Создать занятие"
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-white/90 hover:text-white transition-colors"
      >
        <Plus size={22} strokeWidth={2} />
      </button>

      {open && (
        <ScheduleProvider>
          <CreateActivityModal onClose={closeCreate} />
        </ScheduleProvider>
      )}
    </>
  );
}

/** The create modal itself — same composition as the schedule views. */
function CreateActivityModal({ onClose }: { onClose: () => void }) {
  const { selectedDay } = useScheduleView();
  return (
    <ActivityDetailsModal
      isOpen
      onClose={onClose}
      activity={null}
      mode="create"
      createDefaults={{ date: toISODate(selectedDay), startMinutes: 0 }}
    />
  );
}
