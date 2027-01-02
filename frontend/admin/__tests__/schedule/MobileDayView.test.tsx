import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import {
  createMockScheduleData,
  createMockScheduleView,
  createMockGridSettings,
  createMockAuth,
} from '../helpers/mockContexts';
import { splitScheduleOverrides, type ScheduleOverrides } from '../helpers/splitScheduleOverrides';
import type { ScheduleAdminDTO } from '@memo/domain';

// ─── Module mocks ──────────────────────────────────────────────────────────

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
  useScheduleData: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleViewContext', () => ({
  useScheduleView: vi.fn(),
}));

// The mobile Day view consumes the grid settings AS-IS (the desktop DayView
// pattern — the compact default is a Week-view-only decision), so a plain
// hook mock is enough here; the component does not re-provide the context.
vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(),
}));

// Acceptance 18.12: the columns = the desktop mechanism — the saved desktop
// column order comes from the user settings. No saved order in these tests
// (getColumnOrder → []) = the dictionary fallback the tests assert against.
vi.mock('@/contexts/UserSettingsContext', () => ({
  useUserSettings: vi.fn(),
}));

// Card stub — forwards interactions to the view's callbacks and EXPOSES the
// received props (composition asserts: gridStart, hideLocationRow, column
// placement).
const { activityCardSpy } = vi.hoisted(() => ({ activityCardSpy: vi.fn() }));

vi.mock('@/app/components/schedule/ActivityCard', () => ({
  ActivityCard: (props: {
    activity: { id: string };
    onEdit?: (a: unknown) => void;
    onQuickAdd?: (a: unknown) => void;
    gridStart?: number;
    hideLocationRow?: boolean;
  }) => {
    activityCardSpy(props);
    return React.createElement(
      'button',
      {
        'data-testid': `activity-${props.activity.id}`,
        'data-grid-start': props.gridStart,
        'data-hide-location-row': String(!!props.hideLocationRow),
        onClick: () => props.onEdit?.(props.activity),
      },
      React.createElement(
        'span',
        {
          'data-testid': `quick-add-${props.activity.id}`,
          onClick: (e: React.MouseEvent) => {
            e.stopPropagation();
            props.onQuickAdd?.(props.activity);
          },
        },
      ),
    );
  },
}));

// Modal stub — exposes mode, activity presence and the create prefill
// (createDefaults) so the slot-tap substitution is asserted end-to-end.
vi.mock('@/app/components/modal/ActivityDetailsModal', () => ({
  ActivityDetailsModal: (props: {
    isOpen: boolean;
    mode?: string;
    activity?: unknown;
    createDefaults?: unknown;
  }) =>
    props.isOpen
      ? React.createElement('div', {
          'data-testid': 'activity-details-modal',
          'data-mode': props.mode,
          'data-has-activity': String(!!props.activity),
          'data-create-defaults': props.createDefaults
            ? JSON.stringify(props.createDefaults)
            : undefined,
        })
      : null,
}));

vi.mock('@/app/components/schedule/ActivityDeleteConfirmDialog', () => ({
  ActivityDeleteConfirmDialog: () => null,
}));

import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUserSettings } from '@/contexts/UserSettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { MobileDayView } from '../../app/(main)/schedule/components/mobile/MobileDayView';

// ─── Fixtures ──────────────────────────────────────────────────────────────

const SELECTED_DAY = new Date(2026, 5, 1); // Monday 2026-06-01
const SELECTED_DAY_ISO = '2026-06-01';

const LOC_A = { id: 'loc_a', title: 'Альпика', shortTitle: 'Альпика' };
const LOC_B = { id: 'loc_b', title: 'Гранд Отель Поляна', shortTitle: 'Гранд' };
const LOC_C = { id: 'loc_c', title: 'Шале', shortTitle: 'Шале' }; // no activities on the day
const MASTER_A = { id: 'm_a', name: 'Ольга Петрова', shortName: 'Ольга', color: '#5B8C7A' };

function makeActivity(overrides: Partial<ScheduleAdminDTO> & { id: string }): ScheduleAdminDTO {
  return {
    day: 0,
    masterId: 'm_a',
    serviceId: 'svc_1',
    locationId: 'loc_a',
    masterName: 'Ольга Петрова',
    masterColor: '#5B8C7A',
    serviceTitle: 'Картина маслом',
    date: SELECTED_DAY_ISO,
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

/** Two locations busy on the selected day (2026-06-01); Шале stays empty. */
const DAY_ACTIVITIES: ScheduleAdminDTO[] = [
  makeActivity({ id: 'a1', locationId: 'loc_a' }), // 10:00–12:00
  makeActivity({
    id: 'a2',
    locationId: 'loc_b',
    startMinutes: 780, // 13:00–14:30
    durationMinutes: 90,
    serviceTitle: 'Гончарный круг',
  }),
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

function renderMobileDayView(contextOverrides?: ScheduleOverrides) {
  const { data, view } = splitScheduleOverrides(contextOverrides);
  // The view reads cards through scheduleIndex (like the desktop DayView) —
  // build the index from the fixture activities unless a test provides one.
  const activities = data.activities ?? [];
  vi.mocked(useScheduleData).mockReturnValue(
    createMockScheduleData({ scheduleIndex: scheduleIndexFor(activities), ...data }),
  );
  vi.mocked(useScheduleView).mockReturnValue(
    // columnMode DEFAULTS to 'locations' here: the acceptance commit wired
    // MobileDayView to the context's columnMode (the URL hook's ?col default
    // is 'masters' — the desktop #138 default), and every test below asserts
    // the LOCATIONS columns; a masters-mode test passes the override
    // explicitly.
    createMockScheduleView({ selectedDay: SELECTED_DAY, columnMode: 'locations', ...view }),
  );
  // GH #809: the ADMIN default keeps every creation surface visible.
  vi.mocked(useAuth).mockReturnValue(createMockAuth());
  vi.mocked(useGridSettings).mockReturnValue(createMockGridSettings());
  vi.mocked(useUserSettings).mockReturnValue({
    settings: {},
    updateSettings: vi.fn(),
    setColumnOrder: vi.fn(),
    getColumnOrder: vi.fn(() => []),
    ready: true,
  } as never);
  return render(React.createElement(MobileDayView));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MobileDayView (#808)', () => {
  describe('columns = the topbar filter dictionary (owner decision 18.12)', () => {
    it('renders columns for ALL the dictionary locations — busy or not', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      expect(screen.getByTestId('mobile-day-location-loc_a')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-day-location-loc_b')).toBeInTheDocument();
      // Acceptance 18.12: the old busy-only rule (15.12) is OUT — a location
      // without activities that day keeps its EMPTY column (absent only when
      // the filter excludes it).
      expect(screen.getByTestId('mobile-day-location-loc_c')).toBeInTheDocument();
    });

    it('column headers carry the location names', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      // The header testid is the column testid + '-header' (the acceptance
      // commit's scheme: mobile-day-location-<id>-header, was header-<id>).
      expect(screen.getByTestId('mobile-day-location-loc_a-header')).toHaveTextContent('Альпика');
      expect(screen.getByTestId('mobile-day-location-loc_b-header')).toHaveTextContent('Гранд');
      expect(screen.getByTestId('mobile-day-location-loc_c-header')).toHaveTextContent('Шале');
    });

    it('a single dictionary location takes the full width', () => {
      renderMobileDayView({
        activities: [DAY_ACTIVITIES[0]],
        locations: [LOC_A],
      });
      expect(screen.getByTestId('mobile-day-location-loc_a')).toHaveStyle({ width: '100%' });
    });

    it('two or more columns: the pan engine owns the scroller, half width each', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      // Acceptance 18.12: touch-action none — the manual pan engine
      // (useTouchPanScroll) owns the gesture; the CSS scroll-snap classes of
      // the old scroller are gone (the engine snaps the columns itself).
      const scroller = screen.getByTestId('mobile-day-scroll');
      expect(scroller).toHaveStyle({ touchAction: 'none' });
      expect(screen.getByTestId('mobile-day-location-loc_a')).toHaveStyle({ width: '50%' });
      expect(screen.getByTestId('mobile-day-location-loc_b')).toHaveStyle({ width: '50%' });
      // The empty third column exists at the same width (filters, not busy-only).
      expect(screen.getByTestId('mobile-day-location-loc_c')).toHaveStyle({ width: '50%' });
    });

    it('places each activity card in its location column', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      const colA = screen.getByTestId('mobile-day-location-loc_a');
      const colB = screen.getByTestId('mobile-day-location-loc_b');
      expect(colA.querySelector('[data-testid="activity-a1"]')).not.toBeNull();
      expect(colB.querySelector('[data-testid="activity-a2"]')).not.toBeNull();
    });
  });

  describe('card composition (1:1 with the desktop Day view)', () => {
    it('renders cards through ActivityCard with the desktop gridStart and the location row visible', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      // gridStart is the context's gridStartMinutes (desktop DayColumn mechanic).
      expect(screen.getByTestId('activity-a1')).toHaveAttribute('data-grid-start', '540');
      // The location row is NOT hidden in the Day view (unlike the Week view).
      for (const call of activityCardSpy.mock.calls) {
        expect((call[0] as { hideLocationRow?: boolean }).hideLocationRow).toBeFalsy();
      }
    });
  });

  describe('slot geometry (desktop DayColumn mechanics)', () => {
    it('renders slots at the context cell height; occupied slots let clicks pass to cards', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      // cellHeight 50, gridFrequency 30 → slot height 50.
      const freeSlot = screen.getByTestId('mobile-day-slot-loc_a-6'); // 12:00 — free
      expect(freeSlot).toHaveStyle({ height: '50px' });
      // a1 occupies 10:00–12:00 → slots 2–5 are pointer-events-none (cards stay clickable).
      const occupiedSlot = screen.getByTestId('mobile-day-slot-loc_a-2'); // 10:00
      expect(occupiedSlot.className).toContain('pointer-events-none');
      expect(freeSlot.className).not.toContain('pointer-events-none');
    });
  });

  describe('create entry (long-press ≈500ms → форма с подстановкой локации)', () => {
    it('LONG-PRESSING an empty slot opens the create modal with the column location + selected day', async () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      expect(screen.queryByTestId('activity-details-modal')).not.toBeInTheDocument();
      // Slot 4 of loc_b = 540 + 4*30 = 660 (11:00) — free. The still press
      // holds past MOBILE_LONG_PRESS_MS = 500; the fired timer
      // opens the modal — the later pointerUp cannot cancel it.
      fireEvent.pointerDown(screen.getByTestId('mobile-day-slot-loc_b-4'), { isPrimary: true, pointerId: 1, pointerType: 'touch' });
      await new Promise((resolve) => setTimeout(resolve, 650));
      fireEvent.pointerUp(screen.getByTestId('mobile-day-slot-loc_b-4'));
      const modal = screen.getByTestId('activity-details-modal');
      expect(modal).toHaveAttribute('data-mode', 'create');
      expect(JSON.parse(modal.getAttribute('data-create-defaults')!)).toEqual({
        date: SELECTED_DAY_ISO,
        startMinutes: 660,
        locationId: 'loc_b',
      });
    });

    it('a SIMPLE TAP does nothing (only the long-press creates)', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      fireEvent.click(screen.getByTestId('mobile-day-slot-loc_b-4'));
      expect(screen.queryByTestId('activity-details-modal')).not.toBeInTheDocument();
    });

    it('a long-press in the other column substitutes THAT column location', async () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      fireEvent.pointerDown(screen.getByTestId('mobile-day-slot-loc_a-6'), { isPrimary: true, pointerId: 1, pointerType: 'touch' }); // 12:00 — free
      await new Promise((resolve) => setTimeout(resolve, 650));
      fireEvent.pointerUp(screen.getByTestId('mobile-day-slot-loc_a-6'));
      const modal = screen.getByTestId('activity-details-modal');
      expect(JSON.parse(modal.getAttribute('data-create-defaults')!)).toMatchObject({
        locationId: 'loc_a',
      });
    });
  });

  describe('card tap → booking modal (same composition as the mobile week view)', () => {
    it('tapping a card opens the booking modal in edit mode with the tapped activity', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      fireEvent.click(screen.getByTestId('activity-a1'));
      const modal = screen.getByTestId('activity-details-modal');
      expect(modal).toHaveAttribute('data-mode', 'edit');
      expect(modal).toHaveAttribute('data-has-activity', 'true');
    });

    it('the card quick-add button opens the modal in quickAdd mode', () => {
      renderMobileDayView({
        activities: DAY_ACTIVITIES,
        locations: [LOC_A, LOC_B, LOC_C],
      });
      fireEvent.click(screen.getByTestId('quick-add-a2'));
      expect(screen.getByTestId('activity-details-modal')).toHaveAttribute('data-mode', 'quickAdd');
    });
  });

  describe('states', () => {
    it('shows the loading state', () => {
      renderMobileDayView({ loading: true });
      expect(screen.getByText('Загрузка...')).toBeInTheDocument();
      expect(screen.queryByTestId('mobile-day-scroll')).not.toBeInTheDocument();
    });

    it('shows the error state', () => {
      renderMobileDayView({ error: new Error('Network failure') });
      expect(screen.getByText(/Ошибка загрузки/)).toBeInTheDocument();
    });

    it('shows the empty-day hint when the selected day has no activities', () => {
      renderMobileDayView({ activities: [] });
      expect(screen.getByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий на этот день',
      );
    });
  });
});

describe('mobile day view compact columns', () => {
  it('hides empty locations without changing the saved order or filter', () => {
    renderMobileDayView({ activities: DAY_ACTIVITIES, locations: [LOC_A, LOC_B, LOC_C], hideEmptyMobileColumns: true });
    expect(screen.getByTestId('mobile-day-location-loc_a')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-day-location-loc_b')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-day-location-loc_c')).not.toBeInTheDocument();
    expect(vi.mocked(useUserSettings).mock.results[0].value.setColumnOrder).not.toHaveBeenCalled();
  });

  it('all-empty day offers to show the columns again', () => {
    const setHideEmptyMobileColumns = vi.fn();
    renderMobileDayView({ activities: [], locations: [LOC_A, LOC_B], hideEmptyMobileColumns: true, setHideEmptyMobileColumns });
    fireEvent.click(screen.getByRole('button', { name: 'Показать все столбцы' }));
    expect(setHideEmptyMobileColumns).toHaveBeenCalledWith(false);
  });

  it('system context menu opens the empty slot without waiting a second', () => {
    renderMobileDayView({ activities: DAY_ACTIVITIES, locations: [LOC_A, LOC_B] });
    const slot = screen.getByTestId('mobile-day-slot-loc_b-4');
    fireEvent.pointerDown(slot, { isPrimary: true, pointerId: 1, pointerType: 'touch' });
    fireEvent.contextMenu(slot);
    expect(screen.getByTestId('activity-details-modal')).toHaveAttribute('data-mode', 'create');
  });
});

it('long-press header drag writes the reordered complete location list', () => {
  renderMobileDayView({ activities: DAY_ACTIVITIES, locations: [LOC_A, LOC_B, LOC_C], hideEmptyMobileColumns: true });
  const scroller = screen.getByTestId('mobile-day-scroll');
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 360 });
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ x: 34, y: 0, left: 34, top: 0, width: 360, height: 600, right: 394, bottom: 600, toJSON: () => ({}) });
  const header = screen.getByTestId('mobile-day-location-loc_a-header');
  fireEvent.pointerDown(header, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 10 });
  fireEvent.contextMenu(header);
  expect(screen.getByTestId('mobile-day-header-drag-ghost')).toBeInTheDocument();
  fireEvent.pointerMove(header, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 290, clientY: 10 });
  fireEvent.pointerUp(header, { pointerId: 1, pointerType: 'touch', isPrimary: true });
  expect(vi.mocked(useUserSettings).mock.results[0].value.setColumnOrder).toHaveBeenCalledWith(
    'locations', ['loc_b', 'loc_a', 'loc_c'],
  );
});
