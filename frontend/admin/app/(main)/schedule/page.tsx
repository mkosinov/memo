'use client';

import { Suspense } from 'react';
import { Topbar } from '../../components/layout/Topbar';
import { Toolbar } from '../../components/layout/Toolbar';
import { WeekView } from '../../components/schedule/WeekView';
import { DayView } from '../../components/schedule/DayView';
import { MobileWeekView } from './components/mobile/MobileWeekView';
import { MobileDayView } from './components/mobile/MobileDayView';
import { OfflineBanner } from '../../components/shared/OfflineBanner';
import { useUI } from '@/contexts/UIContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useAuth } from '@/contexts/AuthContext';
import { ScheduleProvider } from '@/contexts/schedule/ScheduleProvider';
import { useIsMobile } from '@/hooks/useIsMobile';

function ScheduleView() {
  const { rightPanelCollapsed } = useUI();
  const { viewMode } = useScheduleView();
  // GH #809: the master's schedule carries the offline banner (live session
  // + no network → the cached data with its freshness mark); the admin's
  // tree renders nothing extra (the banner gates on the role too).
  const { user } = useAuth();
  const { activitiesUpdatedAt } = useScheduleData();
  // #808 (spec «Точка перелома»): below Tailwind md the schedule CONTENT
  // branches in JS on the one shared matchMedia hook — the desktop and
  // mobile markups must never coexist in the DOM. SSR/first frame
  // (!isReady) renders the DESKTOP path — nothing renders null.
  const { isMobile, isReady } = useIsMobile();
  const mobileContent = isMobile && isReady;
  const mobileWeek = mobileContent && viewMode === 'week';
  const mobileDay = mobileContent && viewMode === 'day';

  return (
    <>
      {/* The Toolbar is an INLINE flex item (not a fixed overlay): the inner
          column wraps Topbar + grid, so the open panel squeezes BOTH the
          topbar and the grid — nothing hides underneath it. The panel is
          toggled by the stamp button in the Topbar (right of the zoom).
          #808: the stamp panel is a desktop mechanism — below md it never
          mounts (mobile week and day views render instead of the grid). */}
      <div className="flex h-full min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <Topbar />
          {user?.role === 'master' && <OfflineBanner lastUpdatedAt={activitiesUpdatedAt} />}
          <div className="flex-1 min-h-0 overflow-auto">
            {mobileWeek ? (
              <MobileWeekView />
            ) : mobileDay ? (
              <MobileDayView />
            ) : viewMode === 'day' ? (
              <DayView />
            ) : (
              <WeekView />
            )}
          </div>
        </div>
        {!rightPanelCollapsed && !mobileContent && <Toolbar />}
      </div>
    </>
  );
}

export default function SchedulePage() {
  // GH #213 §6.6 (R3): RecordsProvider removed — ActivityDetailsModal (the
  // only consumer here) resolves clients per record tab via useClient
  // (GH #140 US-2: each tab fetches its own ['client', id], deduped — no
  // clients-list dependency), so /schedule no longer fires the 7
  // records-context queries.
  //
  // #138 Task 2 (spec §4): the tree reads ?view=&date=&col= via
  // useSearchParams — the Suspense boundary is MANDATORY for the Next 14
  // static build (same pattern as app/(main)/clients/page.tsx).
  return (
    <Suspense fallback={<div className="p-4">Загрузка...</div>}>
      <ScheduleProvider>
        <ScheduleView />
      </ScheduleProvider>
    </Suspense>
  );
}
