import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UIProvider } from '../contexts/UIContext';
import { PendingActionsProvider } from '../contexts/PendingActionsContext';
import { ScheduleProvider } from '../contexts/schedule/ScheduleProvider';
import { UserSettingsProvider } from '../contexts/UserSettingsContext';
import { WeekView } from '../app/components/schedule/WeekView';

// #138 Task 2: ScheduleViewProvider reads the URL via useScheduleView —
// reactive App Router stand-in.
vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));
import { __resetNavigation } from './helpers/nextNavigationMock';

// ─── Helper: compute a date in the current week ──────────────────────────────

/** Get the Monday of the current week and format an ISO start string for a given day offset + time. */
function currentWeekStartISO(dayOffset: number = 0, hours: number = 10): string {
  const now = new Date();
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day; // Monday = 0
  const monday = new Date(now);
  monday.setDate(now.getDate() + diff + dayOffset);
  monday.setHours(hours, 0, 0, 0);
  return monday.toISOString().replace('.000Z', 'Z');
}

// ─── Mock api-client ─────────────────────────────────────────────────────────

// #480 §3.4: components import enum schemas at module level — spread the
// actual module, the fn mocks below stay as overrides.
vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  getMasters: vi.fn(),
  getLocations: vi.fn(),
  getServices: vi.fn(),
  getActivities: vi.fn(),
  getAllMasters: vi.fn(),
  getAllLocations: vi.fn(),
  getAllServices: vi.fn(),
  createActivity: vi.fn(),
  updateActivity: vi.fn(),
  patchActivity: vi.fn(),
  // GH #267: UserSettingsProvider (mounted above ScheduleProvider) reads these.
  getUserSettings: vi.fn().mockResolvedValue({
    user_id: 'u1', theme: 'light', language: 'ru',
    column_order_staff: [], column_order_locations: [],
    show_archived_masters: true, show_archived_locations: false,
  }),
  patchUserSettings: vi.fn().mockResolvedValue({}),
}));

// GH #267: UserSettingsProvider gates loading on useAuth().status — report
// `authenticated` so the settings provider settles.
vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 'u1' }, permissions: [], card: null, status: 'authenticated', branch: 'master' as const,
    login: vi.fn(), logout: vi.fn(), can: vi.fn(() => false), refresh: vi.fn(),
  })),
}));

import {
  getActivities,
  getAllMasters,
  getAllLocations,
  getAllServices,
} from '@memo/api-client';

// ─── Mock @dnd-kit/core ──────────────────────────────────────────────────────
// Keep DndContext, DragOverlay, sensors but make useDroppable/useDraggable
// return no-ops so the components render without errors in jsdom.

vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof import('@dnd-kit/core')>('@dnd-kit/core');
  return {
    ...actual,
    useDroppable: () => ({
      isOver: false,
      setNodeRef: vi.fn(),
    }),
    useDraggable: () => ({
      attributes: {} as Record<string, string>,
      listeners: {} as Record<string, (e: unknown) => void>,
      setNodeRef: vi.fn(),
      transform: null,
      isDragging: false,
    }),
  };
});

// ─── Helper ───────────────────────────────────────────────────────────────────

function wrap<T>(items: T[]) {
  return { items, total: items.length, page: 1, per_page: 100 };
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Schedule pipeline integration: enrichment from API to ActivityCard', () => {
  beforeEach(() => {
    __resetNavigation();
    vi.clearAllMocks();

    // Mock masters API (raw MasterViewResponse — acting-only view, GH #266)
    vi.mocked(getAllMasters).mockResolvedValue([
      {
        id: 'm1',
        first_name: 'Ольга',
        last_name: 'Середа',
        color: '#5B8C7A',
        specialty: 'живопись',
        avatar_url: null,
        sort_order: 0,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);

    // Mock services API (raw ServiceResponse, not transformed Service)
    vi.mocked(getAllServices).mockResolvedValue([
      {
        id: 's1',
        title: 'Картина маслом',
        description: 'Рисование масляными красками',
        image_url: '',
        specialty: 'живопись',
        specialty_id: 'spec-painting',
        min_age: 12,
        max_age: 99,
        duration: 150,
        record_info: '',
        tariffs: [
          { id: 't1', service_id: 's1', title: 'Взрослый', description: null, price: 3500, audience: 'adult', tariff_type: 'group' },
        ],
        tags: [],
        materials: [],
        is_public: true,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);

    // Mock locations API (raw LocationResponse, not transformed Location)
    vi.mocked(getAllLocations).mockResolvedValue([
      {
        id: 'loc1',
        title: 'Альпика',
        address: 'Альпика, 1 этаж',
        description: null,
        payment: null,
        capacity: 10,
        yandex_map_url: null,
        review_url: null,
        record_info: null,
        image_url: null,
        is_public: true,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);

    // ═══ CRITICAL: Mock activities WITHOUT service_name or min_age ═══
    // This simulates what the real backend returns — raw ActivityResponse
    // does NOT include service_name or min_age fields.
    // The enrichment MUST come from buildAdminSchedule() in lib/buildSchedule.ts,
    // which joins raw ActivityResponse with master/service/location reference data
    // into ScheduleAdminDTO.
    vi.mocked(getActivities).mockResolvedValue(wrap([
      {
        id: 'a1',
        master_id: 'm1',
        service_id: 's1',
        location_id: 'loc1',
        start: currentWeekStartISO(0, 10), // Monday of current week, 10:00
        duration: 120, // minutes
        capacity: 8,
        is_private: false,
        comment: null,
        record_info: null,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
        occupied: 3,
      },
    ]));
  });

  it('should enrich activity with serviceName from service data and display it in ActivityCard', async () => {
    // ARRANGE
    const queryClient = createTestQueryClient();

    // ACT — render the full provider chain + WeekView
    render(
      <QueryClientProvider client={queryClient}>
        <UIProvider>
            <UserSettingsProvider>
            <PendingActionsProvider>
          <ScheduleProvider>
              <WeekView />
            </ScheduleProvider>
          </PendingActionsProvider>
          </UserSettingsProvider>
        </UIProvider>
      </QueryClientProvider>,
    );

    // ASSERT — wait for loading to finish and the activity card to appear
    // The enrichment pipeline should:
    //   1. Fetch raw ActivityResponse (no serviceName/minAge) via qk.activityRange useQuery
    //   2. Join with master/service/location raw responses via buildAdminSchedule() → ScheduleAdminDTO
    //   3. Pass through ScheduleProvider → WeekView → DayColumn → ActivityCard
    //   4. Render {activity.serviceName} inside the card
    await waitFor(() => {
      expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    });
  });

  it('should enrich activity with minAge from service data and display it in ActivityCard', async () => {
    // ARRANGE
    const queryClient = createTestQueryClient();

    // ACT
    render(
      <QueryClientProvider client={queryClient}>
        <UIProvider>
            <UserSettingsProvider>
            <PendingActionsProvider>
          <ScheduleProvider>
              <WeekView />
            </ScheduleProvider>
          </PendingActionsProvider>
          </UserSettingsProvider>
        </UIProvider>
      </QueryClientProvider>,
    );

    // ASSERT — minAge should be '12' (from service min_age: 12 → buildAdminSchedule → '12')
    // Service mock has max_age: 99, so ActivityCard renders "12–99" (minAge + "–" + maxAge)
    // Note: minAge only renders when the card is tall enough (height >= 90px).
    // Activity duration=2h → height = 2*120-10 = 230px → showExtra = true → minAge is visible.
    await waitFor(() => {
      expect(screen.getByText('12–99')).toBeInTheDocument();
    });
  });
});

describe('Schedule pipeline: nullable visitor_id impact', () => {
  beforeEach(() => {
    __resetNavigation();
    vi.clearAllMocks();

    vi.mocked(getAllMasters).mockResolvedValue([
      {
        id: 'm1',
        first_name: 'Ольга',
        last_name: 'Середа',
        color: '#5B8C7A',
        specialty: 'живопись',
        avatar_url: null,
        sort_order: 0,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);

    vi.mocked(getAllServices).mockResolvedValue([
      {
        id: 's1',
        title: 'Картина маслом',
        description: 'Рисование масляными красками',
        image_url: '',
        specialty: 'живопись',
        specialty_id: 'spec-painting',
        min_age: 12,
        max_age: 99,
        duration: 150,
        record_info: '',
        tariffs: [
          { id: 't1', service_id: 's1', title: 'Взрослый', description: null, price: 3500, audience: 'adult', tariff_type: 'group' },
        ],
        tags: [],
        materials: [],
        is_public: true,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);

    vi.mocked(getAllLocations).mockResolvedValue([
      {
        id: 'loc1',
        title: 'Альпика',
        address: 'Альпика, 1 этаж',
        description: null,
        payment: null,
        capacity: 10,
        yandex_map_url: null,
        review_url: null,
        record_info: null,
        image_url: null,
        is_public: true,
        archived: false,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
      },
    ]);
  });

  it('renders activity card correctly even when activity has occupied > 0 with null visitor_ids', async () => {
    // This test verifies that activities with occupied count (which may come from
    // visits with null visitor_ids) still render correctly in the schedule.
    // The occupied count is provided directly by the ActivityResponse, so null
    // visitor_ids on visits do not break the schedule rendering pipeline.
    vi.mocked(getActivities).mockResolvedValue(wrap([
      {
        id: 'a1',
        master_id: 'm1',
        service_id: 's1',
        location_id: 'loc1',
        start: currentWeekStartISO(0, 10), // Monday of current week
        duration: 120,
        capacity: 8,
        is_private: false,
        comment: null,
        record_info: null,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
        occupied: 3, // Simulates visits with null visitor_ids — occupied is still tracked
      },
    ]));

    const queryClient = createTestQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <UIProvider>
            <UserSettingsProvider>
            <PendingActionsProvider>
          <ScheduleProvider>
              <WeekView />
            </ScheduleProvider>
          </PendingActionsProvider>
          </UserSettingsProvider>
        </UIProvider>
      </QueryClientProvider>,
    );

    // Activity card should still render with correct service name
    await waitFor(() => {
      expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    });
  });

  it('renders activity with zero occupied when all visits have null visitor_ids', async () => {
    vi.mocked(getActivities).mockResolvedValue(wrap([
      {
        id: 'a1',
        master_id: 'm1',
        service_id: 's1',
        location_id: 'loc1',
        start: currentWeekStartISO(0, 10),
        duration: 120,
        capacity: 8,
        is_private: false,
        comment: null,
        record_info: null,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
        occupied: 0, // All visits with null visitor_ids → occupied = 0
      },
    ]));

    const queryClient = createTestQueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <UIProvider>
            <UserSettingsProvider>
            <PendingActionsProvider>
          <ScheduleProvider>
              <WeekView />
            </ScheduleProvider>
          </PendingActionsProvider>
          </UserSettingsProvider>
        </UIProvider>
      </QueryClientProvider>,
    );

    // Activity card should still render with correct service name
    await waitFor(() => {
      expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    });
  });
});

// THIS TEST IS RED — REPRODUCES BUG #service-name-missing
// If the test PASSES (GREEN), the enrichment pipeline (ScheduleProvider → buildAdminSchedule)
// is working correctly. The bug must be elsewhere (CSS/build/deployment/context wiring issue).
// If the test FAILS (RED), the enrichment pipeline is broken — activities reach
// ActivityCard without serviceName/minAge populated.
