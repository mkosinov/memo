/**
 * Context mock factory functions for frontend tests.
 *
 * Usage in a test file:
 * ```ts
 * import { createMockScheduleData } from './helpers/mockContexts';
 * vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
 *   useScheduleData: vi.fn(() => createMockScheduleData({ masters: myMasters })),
 * }));
 * ```
 */
import { vi } from 'vitest';
import type { RecordsContextType } from '@/contexts/RecordsContext';
import type { ClientFilters } from '@/contexts/ClientsContext';
import { defaultFilters as defaultClientFilters } from '@/contexts/ClientsContext';
import type { ToastKind } from '@/contexts/UIContext';
import type {
  PagedListContextValue,
  PagedListFiltersState,
} from '@/contexts/createPagedListContext';
import type { PhotosContextType } from '@/contexts/PhotosContext';
import type { ScheduleDataContextType } from '@/contexts/schedule/ScheduleDataContext';
import type { ScheduleViewContextType } from '@/contexts/schedule/ScheduleViewContext';
import type { ScheduleView } from '@/hooks/useScheduleView';
import type { GridSettingsContextType } from '@/contexts/schedule/GridSettingsContext';
import type { ClientWithStats } from '@memo/api-client';
import { mockMasters, mockServices, mockLocations, mockMasterResponse, mockServiceResponse, mockLocationResponse } from './mockData';

// ─── Schedule split contexts (GH #141) ────────────────────────────────────

export function createMockScheduleData(
  overrides?: Partial<ScheduleDataContextType>,
): ScheduleDataContextType {
  return {
    masters: mockMasters,
    services: mockServices,
    locations: mockLocations,
    // GH #267: FULL schedule dictionaries (status=all). Defaults hold one
    // active row each; override per-test (e.g. to add archived rows).
    scheduleMasters: [mockMasterResponse],
    scheduleServices: [mockServiceResponse],
    scheduleLocations: [mockLocationResponse],
    activities: [],
    scheduleIndex: {
      byId: new Map(),
      byDate: new Map(),
      byMasterId: new Map(),
      byLocation: { all: { byDate: new Map(), byServiceId: new Map() } },
    },
    loading: false,
    error: null,
    // GH #809: the offline banner's freshness source — undefined by default
    // (no banner in the default mock).
    activitiesUpdatedAt: undefined,
    addActivity: vi.fn(),
    // #595: batch create — resolves an empty outcome array by default;
    // override per-test with the per-location outcomes under test.
    addActivities: vi.fn(() => Promise.resolve([])),
    updateActivity: vi.fn(),
    // #286: deferred delete — resolves the enqueued outcome by default;
    // override per-test (e.g. `{ kind: 'needs-confirm', dependencies: [], refetched: false }`).
    deleteActivityDeferred: vi.fn(() =>
      Promise.resolve({ kind: 'enqueued' as const, refetched: false }),
    ),
    deleteActivityConfirmed: vi.fn(() => Promise.resolve()),
    // #286 Task 5: pending-confirm dialog state — null by default; override
    // per-test (e.g. `{ activityId: 'ev_1', dependencies: [], refetched: false }`).
    pendingActivityConfirm: null,
    setPendingActivityConfirm: vi.fn(),
    // #242: resolves a zero CopyWeekResult so awaiting callers work by default;
    // override per-test via createMockScheduleData({ copyLastWeek: vi.fn(...) }).
    copyLastWeek: vi.fn(() =>
      Promise.resolve({ copied: 0, skipped_duplicates: 0, skipped_filtered: 0, skipped_no_master: 0 }),
    ),
    gridStartMinutes: 540,
    gridEndMinutes: 1260,
    ...overrides,
  };
}

/**
 * #138 Task 2 — fixture for the URL-state hook `useScheduleView`
 * (hooks/useScheduleView.ts). The ScheduleViewProvider PROXIES this hook, so
 * context contract tests mock the hook module with this factory and assert
 * the proxy wiring. Defaults mirror the hook's no-param behavior
 * (view=week, col=masters, date=today); `currentWeek` is pinned to
 * 2026-06-01 (a Monday) like createMockScheduleView.
 */
export function createMockUseScheduleView(overrides?: Partial<ScheduleView>): ScheduleView {
  return {
    viewMode: 'week',
    setViewMode: vi.fn(),
    selectedDay: new Date(),
    setSelectedDay: vi.fn(),
    columnMode: 'masters',
    setColumnMode: vi.fn(),
    openDayView: vi.fn(),
    weekLocationId: null,
    setWeekLocationId: vi.fn(),
    currentWeek: new Date('2026-06-01'),
    goToToday: vi.fn(),
    prevPeriod: vi.fn(),
    nextPeriod: vi.fn(),
    ...overrides,
  };
}

export function createMockScheduleView(
  overrides?: Partial<ScheduleViewContextType>,
): ScheduleViewContextType {
  return {
    viewMode: 'week',
    setViewMode: vi.fn(),
    selectedDay: new Date(),
    setSelectedDay: vi.fn(),
    columnMode: 'masters',
    setColumnMode: vi.fn(),
    openDayView: vi.fn(),
    weekLocationId: null,
    setWeekLocationId: vi.fn(),
    filterMasterIds: [],
    filterLocationIds: [],
    setFilterMasterIds: vi.fn(),
    setFilterLocationIds: vi.fn(),
    hideEmptyMobileColumns: false,
    setHideEmptyMobileColumns: vi.fn(),
    stamp: { masterId: null, serviceId: null, locations: new Set(), ready: false },
    setStamp: vi.fn(),
    currentWeek: new Date('2026-06-01'),
    goToToday: vi.fn(),
    prevPeriod: vi.fn(),
    nextPeriod: vi.fn(),
    ...overrides,
  };
}

export function createMockGridSettings(
  overrides?: Partial<GridSettingsContextType>,
): GridSettingsContextType {
  return {
    cellHeight: 50,
    setCellHeight: vi.fn(),
    gridFrequency: 30,
    setGridFrequency: vi.fn(),
    workingHoursStart: 9,
    setWorkingHoursStart: vi.fn(),
    workingHoursEnd: 21,
    setWorkingHoursEnd: vi.fn(),
    ...overrides,
  };
}

// ─── RecordsContext ──────────────────────────────────────────────────────

type RecordsOverrides = Partial<RecordsContextType>;

export function createMockRecordsContext(
  overrides?: RecordsOverrides,
): RecordsContextType {
  const base: RecordsContextType = {
    items: [],
    records: [],
    total: 0,
    page: 1,
    perPage: 10,
    filters: { locationId: '', serviceId: '', masterId: '', status: '', search: '' },
    sortBy: 'date',
    sortOrder: 'asc',
    setPage: vi.fn(),
    setPerPage: vi.fn(),
    setFilters: vi.fn(),
    setSort: vi.fn(),
    resetFilters: vi.fn(),
    // #138 Task 5: URL period writer — no-op by default, override per-test.
    setPeriod: vi.fn(),
    // #349 Task 7 — URL-backed period view fields (the adapter's shape).
    dateFrom: '2026-09-28',
    dateTo: '2026-10-04',
    explicitFrom: null,
    explicitTo: null,
    isLoading: false,
    loading: false,
    isPending: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  };
  // If the test passes a `records` override (or `items`), mirror it into the
  // other alias so the migrated DataTable and pre-#139 consumers both see it.
  const merged = { ...base, ...overrides };
  if (overrides?.records !== undefined) merged.items = overrides.records;
  else if (overrides?.items !== undefined) merged.records = overrides.items;
  return merged;
}

// ─── UIContext ────────────────────────────────────────────────────────────

interface UIContextMock {
  deleteMode: boolean;
  toggleDeleteMode: () => void;
  toasts: Array<{ id: string; kind: ToastKind; message: string; undo?: () => void; countdownMs?: number }>;
  // Mirrors UIContextType.showToast (#94): kindless undo form takes the
  // countdown window as 3rd arg; kind form takes it as the 4th param.
  showToast: (message: string, kindOrUndo?: ToastKind | (() => void), undoOrCountdownMs?: (() => void) | number, countdownMs?: number) => string;
  hideToast: (id: string) => void;
  restartCountdown: (id: string) => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  rightPanelCollapsed: boolean;
  toggleRightPanel: () => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
}

type ToastOverride = { id: string; kind?: ToastKind; message: string; undo?: () => void };

type UIOverrides = Partial<Omit<UIContextMock, 'toasts'>> & { toasts?: ToastOverride[] };

export function createMockUIContext(overrides?: UIOverrides): UIContextMock {
  const { toasts: rawToasts, ...rest } = overrides ?? {};
  return {
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: rawToasts?.map(t => ({ ...t, kind: t.kind ?? ('info' as const) })) ?? [],
    showToast: vi.fn(),
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
    ...rest,
  };
}

// ─── ClientsTable state (GH #140 — factory paged-list value) ──────────────

type ClientsTableState = PagedListContextValue<ClientWithStats> &
  PagedListFiltersState<ClientFilters>;
type ClientsTableOverrides = Partial<ClientsTableState>;

/**
 * Fixture for `useClientsTable()` consumers (GH #140). Returns the full
 * factory `PagedListContextValue<ClientWithStats> & PagedListFiltersState<ClientFilters>`
 * with `vi.fn()` setters/refetch; pass any field via `overrides`.
 */
export function createMockClientsTableState(
  overrides: ClientsTableOverrides = {},
): ClientsTableState {
  return {
    items: [],
    visibleItems: undefined,
    total: 0,
    page: 1,
    perPage: 20,
    sortBy: 'name',
    sortOrder: 'asc',
    status: 'active',
    isPending: false,
    isLoading: false,
    isFetching: false,
    error: null,
    search: '',
    filters: { ...defaultClientFilters },
    setPage: vi.fn(),
    setPerPage: vi.fn(),
    setSort: vi.fn(),
    setStatus: vi.fn(),
    setSearch: vi.fn(),
    setFilters: vi.fn(),
    resetFilters: vi.fn(),
    refetch: vi.fn(),
    ...overrides,
  };
}

// ─── PhotosContext (GH #211 — server-driven photos list) ──────────────────

type PhotosOverrides = Partial<PhotosContextType>;

export function createMockPhotosContext(
  overrides?: PhotosOverrides,
): PhotosContextType {
  return {
    items: [],
    visibleItems: [],
    total: 0,
    page: 1,
    perPage: 10,
    sortBy: 'created_at',
    sortOrder: 'desc',
    search: '',
    filters: { tag_id: [] },
    isPending: false,
    isLoading: false,
    isFetching: false,
    error: null,
    servicesMap: new Map(),
    locationsMap: new Map(),
    setPage: vi.fn(),
    setPerPage: vi.fn(),
    setSort: vi.fn(),
    setSearch: vi.fn(),
    setFilters: vi.fn(),
    resetFilters: vi.fn(),
    refetch: vi.fn(),
    ...overrides,
  };
}

// ─── Auth (GH #809) ───────────────────────────────────────────────────────
// The schedule/records components branch by the session role (the master
// gates hide the creation surfaces); the default here is the AUTHENTICATED
// ADMIN so the pre-#809 expectations keep holding unless a test overrides.

interface MockAuthOverrides {
  user?: { id?: string; phone?: string; role?: 'admin' | 'master'; email?: string | null };
  status?: 'loading' | 'authenticated' | 'guest';
}

export function createMockAuth(overrides?: MockAuthOverrides) {
  const status = overrides?.status ?? 'authenticated';
  return {
    user: {
      id: 'u-1',
      phone: '+79990000001',
      role: 'admin',
      email: null,
      ...(overrides?.user ?? {}),
    },
    permissions: ['*'],
    card: null,
    status,
    branch: status === 'authenticated' ? 'admin' : null,
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
    refresh: vi.fn(),
  } as unknown as ReturnType<typeof import('@/contexts/AuthContext').useAuth>;
}
