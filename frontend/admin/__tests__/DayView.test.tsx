import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { ScheduleAdminDTO } from '@memo/domain';
import {
  createMockScheduleData,
  createMockScheduleView,
  createMockGridSettings,
  createMockAuth,
} from './helpers/mockContexts';
import { splitScheduleOverrides, type ScheduleOverrides } from './helpers/splitScheduleOverrides';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
  useScheduleData: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleViewContext', () => ({
  useScheduleView: vi.fn(),
}));

vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(),
}));

// US-7 rev.4: shared spy — the stamp-handler tests assert the toast text
const { showToastMock } = vi.hoisted(() => ({ showToastMock: vi.fn() }));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: showToastMock }),
}));

vi.mock('@/contexts/UserSettingsContext', () => ({
  useUserSettings: vi.fn(),
}));

vi.mock('@/hooks/useColumnReorder', () => ({
  useColumnReorder: vi.fn(({ columns }: { columns: ReadonlyArray<{ id: string; name: string }> }) => ({
    columnOrder: columns.map((c) => c.id),
    orderedColumns: columns,
    onColumnDrop: vi.fn(),
  })),
}));

vi.mock('@/hooks/useDnD', () => ({
  useDnD: vi.fn(() => ({
    dragId: null,
    dragCopy: null,
    ghostPosition: null,
    activeDragActivity: null,
    onDragStart: vi.fn(),
    onDragOver: vi.fn(),
    onDragEnd: vi.fn(),
    handleDragCancel: vi.fn(),
  })),
}));

vi.mock('@/app/components/schedule/TimeColumn', () => ({
  TimeColumn: () => <div data-testid="time-column" />,
}));

vi.mock('@/app/components/schedule/DayColumn', () => ({
  DayColumn: (props: {
    dayIndex: number;
    columnId?: string;
    stampReady?: boolean;
    onCreateActivity?: (dayIndex: number, startMinutes: number) => void;
    onOpenCreateModal?: (dayIndex: number, startMinutes: number) => void;
  }) => (
    <div
      data-testid={
        props.columnId !== undefined
          ? `day-view-column-${props.columnId}`
          : `day-column-${props.dayIndex}`
      }
      onClick={() =>
        // Stamp-armed slot click mirrors DayColumn's real dispatch: the stamp
        // handler fires instead of the create modal (US-7 rev.4 tests)
        props.stampReady && props.onCreateActivity
          ? props.onCreateActivity(props.dayIndex, 600)
          : props.onOpenCreateModal?.(props.dayIndex, 600)
      }
    />
  ),
}));

vi.mock('@/app/components/schedule/ActivityCard', () => ({
  ActivityCard: () => <div />,
}));

vi.mock('@/app/components/modal/ActivityDetailsModal/ActivityDetailsModal', () => ({
  ActivityDetailsModal: (props: {
    isOpen: boolean;
    mode?: string;
    activity?: unknown;
    createDefaults?: unknown;
  }) =>
    props.isOpen ? (
      <div
        data-testid="activity-details-modal"
        data-mode={props.mode}
        data-has-activity={String(!!props.activity)}
        data-defaults={JSON.stringify(props.createDefaults ?? null)}
      />
    ) : null,
}));

import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useScheduleView } from '@/contexts/schedule/ScheduleViewContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUserSettings } from '@/contexts/UserSettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { useColumnReorder } from '@/hooks/useColumnReorder';
import { useDnD } from '@/hooks/useDnD';
import { DayView } from '../app/components/schedule/DayView';
import { buildSchedule } from '@memo/domain';
import { mockMasterResponseArchived, mockLocationResponseArchived } from './helpers/mockData';

// Shared mock activity factory
function createMockActivity(overrides: Partial<ScheduleAdminDTO> = {}): ScheduleAdminDTO {
  return {
    id: 'ev_1',
    day: 0,
    masterId: 'm1',
    startMinutes: 600,
    durationMinutes: 150,
    serviceId: 's1',
    serviceTitle: 'Картина маслом',
    date: '2026-06-15',
    time: '10:00',
    occupied: 3,
    capacity: 8,
    locationId: 'alpika',
    locationName: 'Альпика',
    masterName: 'Ольга Середа',
    masterColor: '#5B8C7A',
    minAge: '12',
    maxAge: '99',
    isPrivate: false,
    comment: '',
    priceMin: 0,
    priceMax: 0,
    ...overrides,
  };
}

function renderDayView(contextOverrides?: Record<string, unknown>) {
  const mockUseUserSettings = useUserSettings as ReturnType<typeof vi.fn>;
  const overrides: Record<string, unknown> = { ...contextOverrides };

  // Test-private keys: they feed the useUserSettings mock below, not a context
  // field — pull them out before routing the rest to the three factories.
  const columnOrderMasters = (overrides._columnOrderMasters as string[] | undefined) ?? [];
  const columnOrderLocations = (overrides._columnOrderLocations as string[] | undefined) ?? [];
  const showArchivedMasters = (overrides._showArchivedMasters as boolean | undefined) ?? true;
  const showArchivedLocations = (overrides._showArchivedLocations as boolean | undefined) ?? false;
  delete overrides._columnOrderMasters;
  delete overrides._columnOrderLocations;
  delete overrides._showArchivedMasters;
  delete overrides._showArchivedLocations;

  // Build scheduleIndex from activities if not provided
  if (overrides.activities && Array.isArray(overrides.activities) && !overrides.scheduleIndex) {
    const activities = overrides.activities as ScheduleAdminDTO[];
    overrides.scheduleIndex = buildSchedule(activities, { getDateKey: (a: ScheduleAdminDTO) => a.date });
  }

  const { data, view, settings } = splitScheduleOverrides(overrides as ScheduleOverrides);
  vi.mocked(useScheduleData).mockReturnValue(createMockScheduleData(data));
  vi.mocked(useScheduleView).mockReturnValue(createMockScheduleView(view));
  vi.mocked(useGridSettings).mockReturnValue(createMockGridSettings(settings));
  // GH #809: the creation gates branch on the role — the ADMIN default
  // keeps every surface visible (the master variant has its own tests).
  vi.mocked(useAuth).mockReturnValue(createMockAuth());
  mockUseUserSettings.mockReturnValue({
    settings: {
      theme: 'light',
      language: 'ru',
      columnOrderMasters,
      columnOrderLocations,
      showArchivedMasters,
      showArchivedLocations,
    },
    updateSettings: vi.fn(),
    setColumnOrder: vi.fn(),
    getColumnOrder: vi.fn((mode: 'masters' | 'locations') => {
      return mode === 'masters' ? columnOrderMasters : columnOrderLocations;
    }),
    ready: true,
  });
  return render(<DayView />);
}

describe('DayView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  describe('loading state', () => {
    it('shows loading skeleton when loading is true', () => {
      renderDayView({ loading: true });
      expect(screen.getByText('Загрузка...')).toBeInTheDocument();
    });
  });

  describe('error state', () => {
    it('shows error message when error is present', () => {
      renderDayView({ error: new Error('Network failure') });
      expect(screen.getByText(/Ошибка загрузки/)).toBeInTheDocument();
      expect(screen.getByText(/Network failure/)).toBeInTheDocument();
    });
  });

  describe('empty state', () => {
    it('shows empty message when filter returns no columns', () => {
      renderDayView({
        activities: [],
        filterMasterIds: ['nonexistent'],
        loading: false,
        error: null,
      });
      expect(screen.getByText(/Нет занятий/)).toBeInTheDocument();
    });
  });

  describe('column logic based on filters', () => {
    it('shows location columns when columnMode=locations is set', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', locationId: 'grand', date: '2026-06-15' }),
      ];
      renderDayView({
        columnMode: 'locations',
        filterMasterIds: ['m1'],
        filterLocationIds: [],
        selectedDay: new Date(2026, 5, 15), // June 15, 2026
        activities,
        loading: false,
        error: null,
      });
      // Should show column headers for locations
      expect(screen.getByText('Альпика')).toBeInTheDocument();
      expect(screen.getByText('Гранд Отель Поляна')).toBeInTheDocument();
    });

    it('shows master columns when location filter is active', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', locationId: 'alpika', date: '2026-06-15' }),
      ];
      renderDayView({
        filterMasterIds: [],
        filterLocationIds: ['alpika'],
        selectedDay: new Date(2026, 5, 15), // June 15, 2026
        activities,
        loading: false,
        error: null,
      });
      // Should show column headers for masters (using displayName = "Фамилия Имя")
      expect(screen.getByText('Ольга Середа')).toBeInTheDocument();
      expect(screen.getByText('Юлия Большакова')).toBeInTheDocument();
    });

    it('auto-selects masters as columns when no filter is active', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
      ];
      renderDayView({
        filterMasterIds: [],
        filterLocationIds: [],
        selectedDay: new Date(2026, 5, 15), // June 15, 2026
        activities,
        loading: false,
        error: null,
      });
      // With no filter, defaults to master columns; only active masters shown (m1 = Ольга Середа)
      expect(screen.getByText('Ольга Середа')).toBeInTheDocument();
    });
  });

  describe('explicit columnMode override', () => {
    it('shows master columns when columnMode=masters even with master filter active', () => {
      // When columnMode=masters with filterMasterIds=['m1'], only m1 should appear
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', locationId: 'grand', date: '2026-06-15' }),
      ];
      renderDayView({
        columnMode: 'masters',
        filterMasterIds: ['m1'],
        filterLocationIds: [],
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });
      // Should show only the filtered master column
      expect(screen.getByText('Ольга Середа')).toBeInTheDocument();
      // m2 is not in filter, should not appear
      expect(screen.queryByText('Юлия Большакова')).not.toBeInTheDocument();
      // Location names should NOT appear as column headers
      expect(screen.queryByText('Альпика')).not.toBeInTheDocument();
    });

    it('shows location columns when columnMode=locations even with no master filter', () => {
      // Implicit logic would show masters when no filter is active,
      // but explicit columnMode=locations should override that
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm1', locationId: 'grand', date: '2026-06-15' }),
      ];
      renderDayView({
        columnMode: 'locations',
        filterMasterIds: [],
        filterLocationIds: [],
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });
      // Should show location columns, not master columns
      expect(screen.getByText('Альпика')).toBeInTheDocument();
      expect(screen.getByText('Гранд Отель Поляна')).toBeInTheDocument();
      // Master names should NOT appear as column headers
      expect(screen.queryByText('Ольга Середа')).not.toBeInTheDocument();
    });
  });

  describe('column mode toggle (moved to Topbar)', () => {
    it('does NOT render the column mode toggle in DayView', () => {
      renderDayView({ selectedDay: new Date(2026, 5, 15), loading: false, error: null });
      expect(screen.queryByText('По мастерам')).not.toBeInTheDocument();
      expect(screen.queryByText('По локациям')).not.toBeInTheDocument();
    });
  });

  describe('column re-appears after filter re-add (Bug 2)', () => {
    it('shows master column that was removed from filter and re-added', () => {
      // Setup: 4 masters, user had order [m1, m3, m4] (m2 was deselected and removed from order)
      // Now m2 is re-added to filter — it should appear
      const allMasters = [
        { id: 'm1', name: 'Ольга Середа', shortName: 'Ольга', color: '#5B8C7A' },
        { id: 'm2', name: 'Юлия Большакова', shortName: 'Юлия', color: '#6B7E9C' },
        { id: 'm3', name: 'Анна Иванова', shortName: 'Анна', color: '#8B6E4E' },
        { id: 'm4', name: 'Мария Петрова', shortName: 'Мария', color: '#4E8B6E' },
      ];
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_3', masterId: 'm3', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_4', masterId: 'm4', date: '2026-06-15' }),
      ];
      renderDayView({
        columnMode: 'masters',
        masters: allMasters,
        filterMasterIds: ['m1', 'm2', 'm3', 'm4'], // all selected (m2 re-added)
        _columnOrderMasters: ['m1', 'm3', 'm4'],    // m2 missing from saved order
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });
      // All 4 masters should appear — m2 must NOT be missing
      expect(screen.getByText('Ольга Середа')).toBeInTheDocument();
      expect(screen.getByText('Юлия Большакова')).toBeInTheDocument();
      expect(screen.getByText('Анна Иванова')).toBeInTheDocument();
      expect(screen.getByText('Мария Петрова')).toBeInTheDocument();
    });

    it('shows location column that was removed from filter and re-added', () => {
      const allLocations = [
        { id: 'alpika', title: 'Альпика', color: '#5B8C7A' },
        { id: 'grand', title: 'Гранд Отель Поляна', color: '#6B7E9C' },
        { id: 'park', title: 'Парк Отдыха', color: '#8B6E4E' },
        { id: 'center', title: 'Центр', color: '#4E8B6E' },
      ];
      const activities = [
        createMockActivity({ id: 'ev_1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', locationId: 'grand', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_3', locationId: 'park', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_4', locationId: 'center', date: '2026-06-15' }),
      ];
      renderDayView({
        columnMode: 'locations',
        locations: allLocations,
        filterLocationIds: ['alpika', 'grand', 'park', 'center'], // all selected (grand re-added)
        _columnOrderLocations: ['alpika', 'park', 'center'],      // grand missing from saved order
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });
      // All 4 locations should appear — grand must NOT be missing
      expect(screen.getByText('Альпика')).toBeInTheDocument();
      expect(screen.getByText('Гранд Отель Поляна')).toBeInTheDocument();
      expect(screen.getByText('Парк Отдыха')).toBeInTheDocument();
      expect(screen.getByText('Центр')).toBeInTheDocument();
    });
  });

  describe('column position after re-adding to filter (Bug 2)', () => {
    it('preserves user column order when master filter is active', () => {
      // User has a preferred order: m2 first, then m1
      // Filter shows only [m1, m2] — should respect user order, not filter insertion order
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', locationId: 'alpika', date: '2026-06-15' }),
      ];
      const { container } = renderDayView({
        columnMode: 'masters',
        filterMasterIds: ['m1', 'm2'],
        _columnOrderMasters: ['m2', 'm1'], // user prefers m2 first
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });

      // Column headers appear in DOM order — Юлия (m2) should come BEFORE Ольга (m1)
      const headers = container.querySelectorAll('[data-testid^="column-header-"]');
      expect(headers.length).toBe(2);

      // Verify DOM order: m2 header before m1 header
      const m2Index = Array.from(headers).findIndex(h => h.getAttribute('data-testid') === 'column-header-m2');
      const m1Index = Array.from(headers).findIndex(h => h.getAttribute('data-testid') === 'column-header-m1');
      expect(m2Index).toBeLessThan(m1Index);
    });

    it('preserves user column order when location filter is active', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm2', locationId: 'grand', date: '2026-06-15' }),
      ];
      const { container } = renderDayView({
        columnMode: 'locations',
        filterLocationIds: ['alpika', 'grand'],
        _columnOrderLocations: ['grand', 'alpika'], // user prefers grand first
        selectedDay: new Date(2026, 5, 15),
        activities,
        loading: false,
        error: null,
      });

      const headers = container.querySelectorAll('[data-testid^="column-header-"]');
      expect(headers.length).toBe(2);

      const grandIndex = Array.from(headers).findIndex(h => h.getAttribute('data-testid') === 'column-header-grand');
      const alpikaIndex = Array.from(headers).findIndex(h => h.getAttribute('data-testid') === 'column-header-alpika');
      expect(grandIndex).toBeLessThan(alpikaIndex);
    });
  });

  describe('empty day', () => {
    it('shows empty-day hint banner when the day has no activities', () => {
      renderDayView({
        selectedDay: new Date(2026, 5, 15),
        activities: [],
        loading: false,
        error: null,
      });
      const hint = screen.getByTestId('schedule-empty-hint');
      expect(hint).toHaveAttribute('role', 'status');
      expect(hint).toHaveAttribute('aria-live', 'polite');
      expect(hint).toHaveTextContent('Нет занятий на этот день');
    });

    it('shows filters hint when filters are active and the day has no activities', () => {
      renderDayView({
        selectedDay: new Date(2026, 5, 15),
        activities: [],
        filterMasterIds: ['nonexistent'],
        loading: false,
        error: null,
      });
      expect(screen.getByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий по выбранным фильтрам',
      );
    });

    it('shows hint when a column exists but has zero activities on the day', () => {
      // Activity exists in the schedule, but on a DIFFERENT day than selectedDay —
      // the selected day's columns render, yet none has activities.
      renderDayView({
        selectedDay: new Date(2026, 5, 15), // June 15
        activities: [createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-16' })],
        loading: false,
        error: null,
      });
      // Column header still renders (grid is not removed)
      expect(screen.getByText('Ольга Середа')).toBeInTheDocument();
      expect(screen.getByTestId('schedule-empty-hint')).toHaveTextContent(
        'Нет занятий на этот день',
      );
    });
  });

  describe('stamp click handler (US-7 rev.4 — громкий тост при capacity 0)', () => {
    // Штамп готов: мастер m1, услуга s1 («Картина маслом», 150 мин), зал «Альпика»
    const stampReady = { masterId: 'm1', serviceId: 's1', locations: new Set(['alpika']), ready: true };
    const baseCtx = {
      loading: false,
      error: null,
      selectedDay: new Date(2026, 5, 15),
    };

    it('defaultCapacity 0: занятие создаётся с capacity 0, тост поясняет «запись закрыта»', () => {
      const addActivity = vi.fn();
      renderDayView({
        ...baseCtx,
        addActivity,
        stamp: stampReady,
        locations: [{ id: 'alpika', title: 'Альпика', address: 'Альпика, 1 этаж', defaultCapacity: 0 }],
      });

      fireEvent.click(screen.getByTestId('day-view-column-m1'));

      // Вариант C: значение копируется как есть — 0 легален («запись закрыта»)
      expect(addActivity).toHaveBeenCalledTimes(1);
      expect(addActivity).toHaveBeenCalledWith(
        expect.objectContaining({ capacity: 0, locationId: 'alpika', serviceId: 's1' }),
      );
      expect(showToastMock).toHaveBeenCalledWith(
        'Создано: Картина маслом — 10:00 — запись закрыта (у зала «Альпика» не задана вместимость)',
      );
    });

    it('defaultCapacity отсутствует: ?? 0 → тот же громкий тост', () => {
      const addActivity = vi.fn();
      renderDayView({
        ...baseCtx,
        addActivity,
        stamp: stampReady,
        locations: [{ id: 'alpika', title: 'Альпика', address: 'Альпика, 1 этаж' }],
      });

      fireEvent.click(screen.getByTestId('day-view-column-m1'));

      expect(addActivity).toHaveBeenCalledWith(expect.objectContaining({ capacity: 0 }));
      expect(showToastMock).toHaveBeenCalledWith(
        'Создано: Картина маслом — 10:00 — запись закрыта (у зала «Альпика» не задана вместимость)',
      );
    });

    it('defaultCapacity ≥ 1: прежний тост без предупреждения', () => {
      const addActivity = vi.fn();
      renderDayView({
        ...baseCtx,
        addActivity,
        stamp: stampReady,
        locations: [{ id: 'alpika', title: 'Альпика', address: 'Альпика, 1 этаж', defaultCapacity: 8 }],
      });

      fireEvent.click(screen.getByTestId('day-view-column-m1'));

      expect(addActivity).toHaveBeenCalledWith(expect.objectContaining({ capacity: 8 }));
      expect(showToastMock).toHaveBeenCalledWith('Создано: Картина маслом — 10:00');
    });
  });

  describe('ActivityDetailsModal wiring', () => {
    const normalContext = {
      loading: false,
      error: null,
      selectedDay: new Date(2026, 5, 15),
      activities: [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
      ],
    };

    it('does not render ActivityDetailsModal when closed', () => {
      renderDayView(normalContext);
      expect(screen.queryByTestId('activity-details-modal')).not.toBeInTheDocument();
    });

    it('opens create modal with slot coordinates when a slot is clicked', () => {
      renderDayView(normalContext);

      fireEvent.click(screen.getByTestId('day-view-column-m1'));

      const modal = screen.getByTestId('activity-details-modal');
      expect(modal).toHaveAttribute('data-mode', 'create');
      expect(modal).toHaveAttribute('data-has-activity', 'false');
      expect(modal).toHaveAttribute(
        'data-defaults',
        // GH #280: календарная дата выбранного дня (единственный день сетки)
        JSON.stringify({ date: '2026-06-15', startMinutes: 600 }),
      );
    });
  });

  describe('create-modal location prefill (GH #595 §4.4)', () => {
    const baseCtx = {
      loading: false,
      error: null,
      selectedDay: new Date(2026, 5, 15),
      filterMasterIds: [],
      filterLocationIds: [],
      activities: [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
      ],
    };

    it('locations mode: a column slot click threads the column id into createDefaults.locationId', () => {
      renderDayView({ ...baseCtx, columnMode: 'locations' });

      fireEvent.click(screen.getByTestId('day-view-column-alpika'));

      const modal = screen.getByTestId('activity-details-modal');
      expect(modal).toHaveAttribute('data-mode', 'create');
      // Колонка = локация: её id — источник префилла чекбокса (отметка
      // применяется во вкладке по прибытии справочника, Task 2)
      expect(modal).toHaveAttribute(
        'data-defaults',
        JSON.stringify({ date: '2026-06-15', startMinutes: 600, locationId: 'alpika' }),
      );
    });

    it('masters mode: a slot click opens WITHOUT locationId (master ids never prefill)', () => {
      renderDayView({ ...baseCtx, columnMode: 'masters' });

      fireEvent.click(screen.getByTestId('day-view-column-m1'));

      expect(screen.getByTestId('activity-details-modal')).toHaveAttribute(
        'data-defaults',
        JSON.stringify({ date: '2026-06-15', startMinutes: 600 }),
      );
    });

    it('archived location columns are view-only: a click opens no create modal at all', () => {
      renderDayView({
        ...baseCtx,
        columnMode: 'locations',
        scheduleLocations: [{ ...mockLocationResponseArchived }],
        activities: [
          ...baseCtx.activities,
          createMockActivity({ id: 'ev_2', masterId: 'm1', locationId: 'loc-2', locationName: 'Гранд Отель Поляна', date: '2026-06-15' }),
        ],
        _showArchivedLocations: true,
      });

      fireEvent.click(screen.getByTestId('day-view-column-loc-2'));

      expect(screen.queryByTestId('activity-details-modal')).not.toBeInTheDocument();
    });
  });

  describe('archived columns (GH #267)', () => {
    // Full schedule dictionaries: one active master (m1) + one archived (m-arch).
    const fullMasters = [mockMasterResponseArchived];

    function archivedMasterContext(overrides: Record<string, unknown> = {}) {
      return {
        columnMode: 'masters' as const,
        filterMasterIds: [],
        filterLocationIds: [],
        selectedDay: new Date(2026, 5, 15),
        scheduleMasters: fullMasters,
        loading: false,
        error: null,
        ...overrides,
      };
    }

    it('(а) shows archived master column with badge when gate is on and the day has its activities', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      // Archived column header renders with the archived testid prefix (NOT the sortable one)
      const header = screen.getByTestId('archived-column-header-m-arch');
      expect(header).toBeInTheDocument();
      expect(screen.getByText('Архивов Пётр')).toBeInTheDocument();
      // Badge lives inside the archived header
      expect(header.querySelector('[data-testid="archived-badge"]')).not.toBeNull();
      // Active column still present
      expect(screen.getByTestId('column-header-m1')).toBeInTheDocument();
    });

    it('(а2) archived column is NOT passed to useColumnReorder (outside SortableContext / reorder)', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      const mockedReorder = useColumnReorder as ReturnType<typeof vi.fn>;
      const lastCall = mockedReorder.mock.calls[mockedReorder.mock.calls.length - 1][0] as {
        columns: Array<{ id: string }>;
      };
      const ids = lastCall.columns.map((c) => c.id);
      expect(ids).toContain('m1');
      expect(ids).not.toContain('m-arch');
    });

    it('(а3) passes archived column ids to useDnD guard', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      const mockedDnd = useDnD as ReturnType<typeof vi.fn>;
      const opts = mockedDnd.mock.calls[mockedDnd.mock.calls.length - 1][0] as {
        archivedColumnIds: ReadonlySet<string>;
      };
      expect(opts.archivedColumnIds.has('m-arch')).toBe(true);
      expect(opts.archivedColumnIds.has('m1')).toBe(false);
    });

    it('(б) shows NO archived column on a day without archived-master activities', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      expect(screen.queryByTestId('archived-column-header-m-arch')).not.toBeInTheDocument();
      expect(screen.queryByText('Архивов Пётр')).not.toBeInTheDocument();
    });

    it('(б2) archived activity on ANOTHER day does not create the column', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-16' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      expect(screen.queryByTestId('archived-column-header-m-arch')).not.toBeInTheDocument();
    });

    it('(б3) archived master column hidden when the gate is off', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: false }));

      expect(screen.queryByTestId('archived-column-header-m-arch')).not.toBeInTheDocument();
    });

    it('(в) does not write archived ids into column order (getColumnOrder untouched, no setColumnOrder)', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({
        activities,
        _showArchivedMasters: true,
        _columnOrderMasters: ['m1'],
      }));

      const mockUseUserSettings = useUserSettings as ReturnType<typeof vi.fn>;
      const value = mockUseUserSettings.mock.results[
        mockUseUserSettings.mock.results.length - 1
      ].value as { setColumnOrder: ReturnType<typeof vi.fn> };
      // No persistence call happened during render with an archived column
      expect(value.setColumnOrder).not.toHaveBeenCalled();
    });

    it('(д) shows archived location column in locations mode when gate is on', () => {
      const locations = [
        { id: 'alpika', title: 'Альпика', address: 'Альпика, 1 этаж' },
      ];
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', locationId: 'alpika', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm1', locationId: 'loc-2', locationName: 'Гранд Отель Поляна', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({
        columnMode: 'locations',
        locations,
        scheduleLocations: [{ ...mockLocationResponseArchived }],
        activities,
        _showArchivedLocations: true,
      }));

      const header = screen.getByTestId('archived-column-header-loc-2');
      expect(header).toBeInTheDocument();
      expect(header.querySelector('[data-testid="archived-badge"]')).not.toBeNull();
    });

    it('(е) archived column wrapper has no opacity class (cards mute themselves)', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      // Wrapper opacity compounds with ActivityCard's own opacity-70 muting
      // (0.7 × 0.7 ≈ 0.49 → ~3.3:1 contrast, below AA). The wrapper must not dim.
      const wrapper = screen.getByTestId('archived-day-column-m-arch');
      expect(wrapper.className).not.toMatch(/opacity-\d+/);
    });

    it('(ж) archived header text is NOT opacity-muted (full --ink-mid passes AA)', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
        createMockActivity({ id: 'ev_2', masterId: 'm-arch', date: '2026-06-15' }),
      ];
      renderDayView(archivedMasterContext({ activities, _showArchivedMasters: true }));

      // opacity-60 was rejected in 90fdc27 (4.08:1 < 4.5:1); #555 @ any opacity
      // below 100% also fails on white. Header text keeps full-opacity --ink-mid;
      // the badge's own muted palette signals archived.
      const header = screen.getByTestId('archived-column-header-m-arch');
      expect(header.className).not.toMatch(/opacity-\d+/);
      expect(header.querySelector('[data-testid="archived-badge"]')).not.toBeNull();
    });
  });

  describe('keyboard column reorder (US-6 prep, Task 8)', () => {
    it('activates a column drag via keyboard (Space on focused header)', () => {
      const activities = [
        createMockActivity({ id: 'ev_1', masterId: 'm1', date: '2026-06-15' }),
      ];
      renderDayView({ activities });

      const header = screen.getByTestId('column-header-m1');
      header.focus();
      // dnd-kit KeyboardSensor matches on KeyboardEvent.code, not .key
      fireEvent.keyDown(header, { key: 'Space', code: 'Space' });

      // dnd-kit marks the activator as pressed while a keyboard drag is active
      expect(header).toHaveAttribute('aria-pressed', 'true');
    });
  });
});
