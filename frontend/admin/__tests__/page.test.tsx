import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScheduleProvider } from '../contexts/schedule/ScheduleProvider';
import { UIProvider } from '../contexts/UIContext';
import { PendingActionsProvider } from '../contexts/PendingActionsContext';
import { UserSettingsProvider } from '../contexts/UserSettingsContext';
import SchedulePage from '../app/(main)/schedule/page';
import React from 'react';

// #480 §3.4: components import enum schemas at module level — spread the
// actual module, the fn mocks below stay as overrides.
vi.mock('@memo/api-client', async (importOriginal) => {
  const wrap = (items: any[]) => ({ items, total: items.length, page: 1, per_page: 100 });
  return ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  getAllMasters: vi.fn().mockResolvedValue([]),
  getAllLocations: vi.fn().mockResolvedValue([]),
  getAllServices: vi.fn().mockResolvedValue([]),
  getActivities: vi.fn().mockResolvedValue(wrap([])),
  createActivity: vi.fn(),
  updateActivity: vi.fn(),
  // GH #213 §6.6: schedule-page spies — the RecordsProvider removal means the
  // records-context queries must never fire on /schedule (api-client is NOT
  // mocked for RecordsContext, so a stray provider would hit the network).
  getRecordsView: vi.fn(),
  getPaymentTotals: vi.fn(),
  // GH #267: UserSettingsProvider (mounted above ScheduleProvider) reads these.
  getUserSettings: vi.fn().mockResolvedValue({
    user_id: 'u1', theme: 'light', language: 'ru',
    column_order_staff: [], column_order_locations: [],
    show_archived_masters: true, show_archived_locations: false,
  }),
  patchUserSettings: vi.fn().mockResolvedValue({}),
  });
});

// GH #267: UserSettingsProvider gates loading on useAuth().status — report
// `authenticated` so the settings provider settles.
vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 'u1' }, permissions: [], card: null, status: 'authenticated', branch: 'master' as const,
    login: vi.fn(), logout: vi.fn(), can: vi.fn(() => false), refresh: vi.fn(),
  })),
}));

import { getRecordsView, getPaymentTotals, getAllMasters } from '@memo/api-client';

// #138 Task 2: ScheduleViewProvider reads the URL via useScheduleView, so the
// page tree needs App Router APIs — reactive stand-in (push/replace update
// params and re-render subscribers). usePathname covers Sidebar too.
vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));
import { __resetNavigation } from './helpers/nextNavigationMock';

// #808: the md-breakpoint hook is mocked with the DESKTOP default so every
// existing (desktop) test keeps rendering the untouched desktop path; the
// mobile tests below flip it per-test.
vi.mock('@/hooks/useIsMobile', () => ({
  MOBILE_QUERY: '(min-width: 768px)',
  useIsMobile: vi.fn(() => ({ isMobile: false, isReady: false })),
}));
import { useIsMobile } from '@/hooks/useIsMobile';

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UIProvider>
        <UserSettingsProvider>
            <PendingActionsProvider>
              <SchedulePage />
            </PendingActionsProvider>
          </UserSettingsProvider>
      </UIProvider>
    </QueryClientProvider>,
  );
}

describe('Schedule Page', () => {
  beforeEach(() => {
    __resetNavigation();
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
    vi.mocked(getRecordsView).mockClear();
    vi.mocked(getPaymentTotals).mockClear();
  });

  it('shows loading state initially, then grid with empty hint when no activities for the week', async () => {
    renderPage();
    // Initially loading, then transitions to grid + hint when query resolves
    expect(await screen.findByTestId('schedule-empty-hint')).toHaveTextContent('Нет занятий на эту неделю');
    expect(screen.getByTestId('day-column-0')).toBeInTheDocument();
  });

  it('does not mount RecordsProvider — zero records-context queries fire (GH #213 §6.6)', async () => {
    renderPage();
    expect(await screen.findByTestId('schedule-empty-hint')).toBeInTheDocument();
    expect(getRecordsView).not.toHaveBeenCalled();
    expect(getPaymentTotals).not.toHaveBeenCalled();
  });

  // ── #808: below-md content branching (JS per spec — both markups must
  //    NEVER coexist in the DOM) ───────────────────────────────────────────
  describe('mobile branching (#808)', () => {
    it('mobile + ready renders MobileWeekView INSTEAD of the desktop week grid', async () => {
      __resetNavigation('?view=week');
      vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: true });
      renderPage();
      // Settle on the TERMINAL state first: the mobile view renders with the
      // same testid in its loading state, and the node is replaced when the
      // week query resolves — a bare findByTestId can return a detached node.
      expect(await screen.findByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий на эту неделю',
      );
      expect(screen.getByTestId('mobile-week-view')).toBeInTheDocument();
      // JS branch: the desktop grid is absent, not merely hidden.
      expect(screen.queryByTestId('day-column-0')).not.toBeInTheDocument();
    });

    it('mobile + ready hides the desktop-only chrome (date arrows, stamp); view selector stays', async () => {
      __resetNavigation('?view=week');
      vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: true });
      renderPage();
      expect(await screen.findByTestId('schedule-empty-hint')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-week-view')).toBeInTheDocument();
      // Acceptance 16.12: the desktop view selector RENDERS on phones too
      // (owner decision — the implicit switching felt inconvenient).
      expect(screen.getByTestId('view-selector')).toBeInTheDocument();
      expect(screen.queryByTestId('date-nav-prev')).not.toBeInTheDocument();
      expect(screen.queryByTestId('date-nav-next')).not.toBeInTheDocument();
      expect(screen.queryByTestId('stamp-toggle')).not.toBeInTheDocument();
      // The calendar popover trigger STAYS in the mobile header (spec: days
      // are picked by the calendar popover below md).
      expect(screen.getByTestId('date-nav-text')).toBeInTheDocument();
    });

    it('mobile but NOT ready renders the desktop path (SSR/first-frame default)', async () => {
      __resetNavigation('?view=week');
      vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: false });
      renderPage();
      expect(await screen.findByTestId('schedule-empty-hint')).toBeInTheDocument();
      expect(screen.getByTestId('day-column-0')).toBeInTheDocument();
      expect(screen.queryByTestId('mobile-week-view')).not.toBeInTheDocument();
    });

    it('mobile + ready renders MobileDayView INSTEAD of the desktop day view (Task 5)', async () => {
      __resetNavigation('?view=day');
      vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: true });
      renderPage();
      // The mobile day view owns the shared empty-hint testid for the DAY
      // text — the wording discriminates it from the desktop week grid.
      expect(await screen.findByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий на этот день',
      );
      expect(screen.getByTestId('mobile-day-view')).toBeInTheDocument();
      // JS branch: the desktop day grid is absent, not merely hidden.
      expect(screen.queryByTestId('day-column-0')).not.toBeInTheDocument();
      // The week/mobile branch must not swallow the day tab either.
      expect(screen.queryByTestId('mobile-week-view')).not.toBeInTheDocument();
    });

    it('desktop (≥md) keeps the desktop day view on the day tab', async () => {
      // One master ⇒ the desktop DayView renders its (master) column — the
      // mobile branch must not swallow it.
      vi.mocked(getAllMasters).mockResolvedValue([
        {
          id: 'm1', first_name: 'Ольга', last_name: 'Петрова', color: '#5B8C7A',
          archived: false, specialty: 'Художник', created_at: '2026-01-01T00:00:00',
          updated_at: '2026-01-01T00:00:00', avatar_url: null, sort_order: 0,
        },
      ]);
      __resetNavigation('?view=day');
      vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: true });
      renderPage();
      expect(await screen.findByTestId('schedule-empty-hint')).toBeInTheDocument();
      expect(await screen.findByTestId('day-view-column-m1')).toBeInTheDocument();
      expect(screen.queryByTestId('mobile-day-view')).not.toBeInTheDocument();
    });
  });
});
