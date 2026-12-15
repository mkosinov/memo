import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { DAYS } from '../../lib/utils';
import { getMonday, toISODate } from '../../lib/datetime';
import {
  createMockScheduleData,
  createMockScheduleView,
  createMockGridSettings,
} from '../helpers/mockContexts';
import { splitScheduleOverrides, type ScheduleOverrides } from '../helpers/splitScheduleOverrides';
import type { ScheduleAdminDTO } from '@memo/domain';
import type { GridSettingsContextType } from '@/contexts/schedule/GridSettingsContext';

// ─── Module mocks ──────────────────────────────────────────────────────────

vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
  useScheduleData: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleViewContext', () => ({
  useScheduleView: vi.fn(),
}));

// The view RE-PROVIDES grid settings to its subtree (compact week default),
// so the mock must be a REAL context the ActivityCard stub can consume —
// both sides resolve the same mocked module object.
vi.mock('@/contexts/schedule/GridSettingsContext', async () => {
  const React = await import('react');
  const ctx = React.createContext<GridSettingsContextType | null>(null);
  return {
    GridSettingsContext: ctx,
    CELL_HEIGHT_DEFAULT: 50,
    useGridSettings: (): GridSettingsContextType => {
      const value = React.useContext(ctx);
      if (!value) throw new Error('useGridSettings must be used within GridSettingsProvider');
      return value;
    },
  };
});

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn(), deleteMode: false }),
}));

// Card stub — forwards interactions to the view's callbacks and EXPOSES the
// received props + the grid-settings value it sees through the re-provided
// context (that is how the compact-default behavior is asserted end-to-end).
const { activityCardSpy } = vi.hoisted(() => ({ activityCardSpy: vi.fn() }));

vi.mock('@/app/components/schedule/ActivityCard', async () => {
  const React = await import('react');
  const { useGridSettings } = await import('@/contexts/schedule/GridSettingsContext');
  return {
    ActivityCard: (props: {
      activity: { id: string };
      onEdit?: (a: unknown) => void;
      hideLocationRow?: boolean;
    }) => {
      activityCardSpy(props);
      const { cellHeight } = useGridSettings();
      return React.createElement(
        'button',
        {
          'data-testid': `activity-${props.activity.id}`,
          'data-cell-height': cellHeight,
          'data-hide-location-row': String(!!props.hideLocationRow),
          onClick: () => props.onEdit?.(props.activity),
        },
      );
    },
  };
});

vi.mock('@/app/components/modal/ActivityDetailsModal', () => ({
  ActivityDetailsModal: (props: {
    isOpen: boolean;
    mode?: string;
    activity?: unknown;
  }) =>
    props.isOpen
      ? React.createElement('div', {
          'data-testid': 'activity-details-modal',
          'data-mode': props.mode,
          'data-has-activity': String(!!props.activity),
        })
      : null,
}));

vi.mock('@/app/components/schedule/ActivityDeleteConfirmDialog', () => ({
  ActivityDeleteConfirmDialog: () => null,
}));

import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { GridSettingsContext } from '@/contexts/schedule/GridSettingsContext';
import { MobileWeekView } from '../../app/(main)/schedule/components/mobile/MobileWeekView';

// ─── Fixtures ──────────────────────────────────────────────────────────────

const LOC_A = { id: 'loc_a', title: 'Альпика', shortTitle: 'Альпика' };
const LOC_B = { id: 'loc_b', title: 'Гранд Отель Поляна', shortTitle: 'Гранд' };
const LOC_C = { id: 'loc_c', title: 'Шале', shortTitle: 'Шале' }; // no activities in the week
const MASTER_A = { id: 'm_a', name: 'Ольга Петрова', shortName: 'Ольга', color: '#5B8C7A' };
const MASTER_B = { id: 'm_b', name: 'Анна Смирнова', shortName: 'Анна', color: '#9A5870' };

function makeActivity(overrides: Partial<ScheduleAdminDTO> & { id: string }): ScheduleAdminDTO {
  return {
    day: 0,
    masterId: 'm_a',
    serviceId: 'svc_1',
    locationId: 'loc_a',
    masterName: 'Ольга Петрова',
    masterColor: '#5B8C7A',
    serviceTitle: 'Картина маслом',
    date: '2026-06-01',
    time: '10:00',
    startMinutes: 600,
    durationMinutes: 120,
    locationName: 'Альпика',
    minAge: '6',
    occupied: 3,
    capacity: 8,
    isPrivate: false,
    comment: '',
    priceMin: 0,
    priceMax: 0,
    ...overrides,
  };
}

/** Two locations with activities across three days of the 2026-06-01 week. */
const WEEK_ACTIVITIES: ScheduleAdminDTO[] = [
  makeActivity({ id: 'a1', locationId: 'loc_a', day: 0, date: '2026-06-01' }),
  makeActivity({
    id: 'a2',
    locationId: 'loc_b',
    day: 0,
    date: '2026-06-01',
    masterId: 'm_b',
    masterName: 'Анна Смирнова',
    masterColor: '#9A5870',
    serviceTitle: 'Гончарный круг',
    locationName: 'Гранд Отель Поляна',
  }),
  makeActivity({ id: 'a3', locationId: 'loc_a', day: 2, date: '2026-06-03' }),
];

function scheduleIndexFor(activities: ScheduleAdminDTO[]) {
  // Domain shape (schedule-index.ts): byDate holds activity IDS; byId holds
  // the full DTOs that resolveById maps them back to.
  const byDate = new Map<string, string[]>();
  const byId = new Map<string, ScheduleAdminDTO>();
  const byMasterId = new Map<string, string[]>();
  const byLocation = {
    all: { byDate: new Map<string, string[]>(), byServiceId: new Map<string, string[]>() },
  };
  for (const activity of activities) {
    byId.set(activity.id, activity);
    const bucket = byDate.get(activity.date) ?? [];
    bucket.push(activity.id);
    byDate.set(activity.date, bucket);
    const masterBucket = byMasterId.get(activity.masterId) ?? [];
    masterBucket.push(activity.id);
    byMasterId.set(activity.masterId, masterBucket);
    const locBucket = byLocation.all.byDate.get(activity.date) ?? [];
    locBucket.push(activity.id);
    byLocation.all.byDate.set(activity.date, locBucket);
  }
  return { byDate, byId, byMasterId, byLocation };
}

function renderMobileWeekView(contextOverrides?: ScheduleOverrides, settings?: Partial<GridSettingsContextType>) {
  const { data, view } = splitScheduleOverrides(contextOverrides);
  // The view reads cards through scheduleIndex (like the desktop WeekView) —
  // build the index from the fixture activities unless a test provides one.
  const activities = data.activities ?? [];
  vi.mocked(useScheduleData).mockReturnValue(
    createMockScheduleData({ scheduleIndex: scheduleIndexFor(activities), ...data }),
  );
  vi.mocked(useScheduleView).mockReturnValue(createMockScheduleView(view));
  const gridSettings = createMockGridSettings(settings);
  return render(
    React.createElement(
      GridSettingsContext.Provider,
      { value: gridSettings },
      React.createElement(MobileWeekView),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MobileWeekView (#808)', () => {
  describe('day columns', () => {
    it('renders 7 day columns with the weekday labels', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES });
      for (let i = 0; i < 7; i++) {
        expect(screen.getByTestId(`mobile-week-day-${i}`)).toBeInTheDocument();
      }
      for (const label of DAYS) {
        expect(screen.getByText(label)).toBeInTheDocument();
      }
    });

    it('day headers show the date number of the viewed week (2026-06-01 Mon)', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES });
      expect(screen.getByTestId('mobile-week-day-header-0')).toHaveTextContent('1');
      expect(screen.getByTestId('mobile-week-day-header-6')).toHaveTextContent('7');
    });

    it('marks today as the initial day when the viewed week contains it', () => {
      // The fixture week follows the REAL clock: currentWeek = Monday(today),
      // so the expected initial column is today's weekday index (Mon = 0).
      const monday = getMonday(new Date());
      const todayIndex = Math.round(
        (new Date().setHours(0, 0, 0, 0) - monday.setHours(0, 0, 0, 0)) / 86_400_000,
      );
      renderMobileWeekView({ activities: WEEK_ACTIVITIES, currentWeek: monday });
      expect(screen.getByTestId('mobile-week-view')).toHaveAttribute(
        'data-initial-day',
        String(todayIndex),
      );
    });
  });

  describe('initial scroll positioning («сегодня + завтра»)', () => {
    it('scrolls to today when the scroller mounts AFTER the loading state (cold load)', () => {
      // The cold-load sequence: loading=true renders the loading branch —
      // with NO scroller in the tree — so the mount effect fires with
      // scrollRef.current === null. When data arrives and the container
      // mounts, the positioning must still happen (the first screen is
      // «сегодня + завтра», spec line 72, not Monday). Pin «today» to the
      // reference Wednesday (2026-06-03) so initialDay = 2 regardless of
      // the runner's calendar.
      vi.useFakeTimers({ now: new Date(2026, 5, 3, 12, 0, 0), shouldAdvanceTime: true });
      // jsdom has no layout: clientWidth is a 0-returning prototype getter,
      // which would trip the view's own `clientWidth <= 0` guard. Pin the
      // scroller geometry at the prototype level for this test. scrollLeft
      // itself is a REAL stored accessor in jsdom — the assertion reads back
      // exactly what the component wrote.
      const clientWidthDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
      Object.defineProperty(Element.prototype, 'clientWidth', {
        configurable: true,
        get: () => 390,
      });
      const monday = new Date(2026, 5, 1); // Monday of the faked «today» week
      try {
        vi.mocked(useScheduleData).mockReturnValue(createMockScheduleData({ loading: true }));
        vi.mocked(useScheduleView).mockReturnValue(createMockScheduleView({ currentWeek: monday }));
        const gridSettings = createMockGridSettings();
        const tree = () =>
          React.createElement(
            GridSettingsContext.Provider,
            { value: gridSettings },
            React.createElement(MobileWeekView),
          );
        const { rerender } = render(tree());

        // 1) Cold load: the loading branch has no scroller.
        expect(screen.getByText('Загрузка...')).toBeInTheDocument();
        expect(screen.queryByTestId('mobile-week-scroll')).not.toBeInTheDocument();

        // 2) Data arrives — the scroller mounts for the FIRST time.
        vi.mocked(useScheduleData).mockReturnValue(
          createMockScheduleData({
            activities: WEEK_ACTIVITIES,
            scheduleIndex: scheduleIndexFor(WEEK_ACTIVITIES),
            loading: false,
          }),
        );
        rerender(tree());

        expect(screen.getByTestId('mobile-week-view')).toHaveAttribute('data-initial-day', '2');
        // initialDay 2, two columns on screen (each 390/2 wide): today's
        // column flush left — scrollLeft = 2 * 390 / 2 = 390.
        expect(screen.getByTestId('mobile-week-scroll').scrollLeft).toBe(390);

        // 3) One-time positioning: a later refetch-style loading flip must
        //    NOT re-position (the container remounts fresh — no re-write
        //    may land on it, the user may be mid-swipe).
        vi.mocked(useScheduleData).mockReturnValue(
          createMockScheduleData({
            activities: WEEK_ACTIVITIES,
            scheduleIndex: scheduleIndexFor(WEEK_ACTIVITIES),
            loading: true,
          }),
        );
        rerender(tree());
        vi.mocked(useScheduleData).mockReturnValue(
          createMockScheduleData({
            activities: WEEK_ACTIVITIES,
            scheduleIndex: scheduleIndexFor(WEEK_ACTIVITIES),
            loading: false,
          }),
        );
        rerender(tree());
        expect(screen.getByTestId('mobile-week-scroll').scrollLeft).toBe(0);
      } finally {
        if (clientWidthDesc) {
          Object.defineProperty(Element.prototype, 'clientWidth', clientWidthDesc);
        } else {
          delete (Element.prototype as unknown as { clientWidth?: unknown }).clientWidth;
        }
        vi.useRealTimers();
      }
    });
  });

  describe('location chips', () => {
    it('renders chips for the locations present in the viewed week, in locations order', () => {
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      const chips = screen.getAllByTestId('mobile-week-location-chip');
      expect(chips).toHaveLength(2);
      expect(chips[0]).toHaveTextContent('Альпика');
      expect(chips[1]).toHaveTextContent('Гранд');
    });

    it('a location without activities in the week gets no chip', () => {
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      expect(screen.queryByText('Шале')).not.toBeInTheDocument();
    });

    it('tapping a chip selects that location (setWeekLocationId)', () => {
      const setWeekLocationId = vi.fn();
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        locations: [LOC_A, LOC_B],
        setWeekLocationId,
      });
      fireEvent.click(screen.getAllByTestId('mobile-week-location-chip')[0]);
      expect(setWeekLocationId).toHaveBeenCalledWith('loc_a');
    });

    it('tapping the active chip clears the selection (setWeekLocationId(null))', () => {
      const setWeekLocationId = vi.fn();
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        locations: [LOC_A, LOC_B],
        setWeekLocationId,
        weekLocationId: 'loc_a',
      });
      const chip = screen
        .getAllByTestId('mobile-week-location-chip')
        .find((el) => el.getAttribute('aria-pressed') === 'true');
      expect(chip).toBeDefined();
      fireEvent.click(chip!);
      expect(setWeekLocationId).toHaveBeenCalledWith(null);
    });

    it('marks the active chip with aria-pressed', () => {
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        locations: [LOC_A, LOC_B],
        weekLocationId: 'loc_b',
      });
      const chips = screen.getAllByTestId('mobile-week-location-chip');
      expect(chips[0]).toHaveAttribute('aria-pressed', 'false');
      expect(chips[1]).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('week filtering', () => {
    it('renders cards only for the selected location', () => {
      renderMobileWeekView({
        activities: WEEK_ACTIVITIES,
        weekLocationId: 'loc_a',
      });
      const renderedIds = activityCardSpy.mock.calls.map(
        (call) => (call[0] as { activity: { id: string } }).activity.id,
      );
      expect(renderedIds).toEqual(['a1', 'a3']);
    });

    it('without a chip selection all week activities render as cards', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES });
      const renderedIds = activityCardSpy.mock.calls.map(
        (call) => (call[0] as { activity: { id: string } }).activity.id,
      );
      expect(renderedIds).toEqual(['a1', 'a2', 'a3']);
    });

    it('passes hideLocationRow to every card', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES });
      for (const call of activityCardSpy.mock.calls) {
        expect((call[0] as { hideLocationRow?: boolean }).hideLocationRow).toBe(true);
      }
    });
  });

  describe('drill-down and modal', () => {
    it('tapping a day header opens the day view of that date (one push, locations columns)', () => {
      const openDayView = vi.fn();
      renderMobileWeekView({ activities: WEEK_ACTIVITIES, openDayView });
      fireEvent.click(screen.getByTestId('mobile-week-day-header-2'));
      expect(openDayView).toHaveBeenCalledTimes(1);
      const [date, columnMode] = openDayView.mock.calls[0];
      expect(toISODate(date as Date)).toBe('2026-06-03');
      expect(columnMode).toBe('locations');
    });

    it('tapping a card opens the booking modal in edit mode with the tapped activity', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES });
      expect(screen.queryByTestId('activity-details-modal')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('activity-a2'));
      const modal = screen.getByTestId('activity-details-modal');
      expect(modal).toHaveAttribute('data-mode', 'edit');
      expect(modal).toHaveAttribute('data-has-activity', 'true');
    });
  });

  describe('compact cell-height default (spec: «Неделя» компактнее, настройка сохраняется)', () => {
    it('desktop-default height (50) compacts to 40 for the week grid', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES }, { cellHeight: 50 });
      expect(screen.getByTestId('activity-a1')).toHaveAttribute('data-cell-height', '40');
    });

    it('a non-default user cell height is preserved as-is', () => {
      renderMobileWeekView({ activities: WEEK_ACTIVITIES }, { cellHeight: 60 });
      expect(screen.getByTestId('activity-a1')).toHaveAttribute('data-cell-height', '60');
    });
  });

  describe('states', () => {
    it('shows the loading state', () => {
      renderMobileWeekView({ loading: true });
      expect(screen.getByText('Загрузка...')).toBeInTheDocument();
      expect(screen.queryByTestId('mobile-week-day-0')).not.toBeInTheDocument();
    });

    it('shows the error state', () => {
      renderMobileWeekView({ error: new Error('Network failure') });
      expect(screen.getByText(/Ошибка загрузки/)).toBeInTheDocument();
    });

    it('shows the empty-week hint on an empty week', () => {
      renderMobileWeekView({ activities: [] });
      expect(screen.getByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий на эту неделю',
      );
    });

    it('shows the filtered hint when the selected location has no activities', () => {
      renderMobileWeekView({ activities: [], weekLocationId: 'loc_b' });
      expect(screen.getByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий в выбранной локации',
      );
    });
  });
});
