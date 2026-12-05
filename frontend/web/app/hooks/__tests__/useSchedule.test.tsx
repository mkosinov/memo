import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { useSchedule, computeDateRange } from '../useSchedule';
import type { ReactNode } from 'react';
import type { ScheduleFiltersView } from '@/app/lib/model/view/schedule';
import type { Mock } from 'vitest';

// ─── Mock @memo/api-client ─────────────────────────────────────────────────
vi.mock('@memo/api-client', () => ({
  getPublicActivities: vi.fn(),
  // #600: staff route must no longer be called by the web schedule — kept as a spy.
  getActivities: vi.fn(),
  // #606: services come from the PUBLIC dictionary (bare array); the staff
  // route stays in the api-client (admin consumers) — kept as a spy.
  getPublicServices: vi.fn(),
  getServices: vi.fn(),
  // #606: masters come from the PUBLIC dictionary (bare array); the paginated
  // /masters getter is gone from the api-client — no staff spy left to keep.
  getPublicMasters: vi.fn(),
  // #601: locations come from the PUBLIC dictionary — staff list kept as a spy.
  getPublicLocations: vi.fn(),
  getLocations: vi.fn(),
}));

import {
  getPublicActivities,
  getActivities,
  getPublicServices,
  getServices,
  getPublicMasters,
  getPublicLocations,
  getLocations,
} from '@memo/api-client';

const mockedGetPublicActivities = getPublicActivities as Mock;
const mockedGetActivities = getActivities as Mock;
const mockedGetPublicServices = getPublicServices as Mock;
const mockedGetServices = getServices as Mock;
const mockedGetPublicMasters = getPublicMasters as Mock;
const mockedGetPublicLocations = getPublicLocations as Mock;
const mockedGetLocations = getLocations as Mock;

// ─── Sample data ────────────────────────────────────────────────────────────

// #606: public services dictionary rows — exactly the 10 showcase fields
// (ADR-015); tags are plain strings. The schedule builder must consume
// only these (no duration/record_info/is_active/timestamps).
const mockServices = [
  {
    id: 'svc-1',
    title: 'Морской пейзаж',
    description: 'Рисуем море',
    image_url: '/img.jpg',
    specialty: 'painting',
    min_age: 6,
    max_age: 99,
    materials: [
      { title: 'Акварель', description: 'Акварельные краски — бумага 300 г/м²', note: null },
      { title: 'Масло', description: 'Масляные краски — классика', note: 'Густые, сохнут долго' },
    ],
    tariffs: [{ id: 't-1', title: 'Стандарт', price: 3500, tariff_type: 'group' }],
    tags: ['взрослым'],
  },
  {
    id: 'svc-2',
    title: 'Акварельный скетчинг',
    description: 'Рисуем акварелью',
    image_url: '/img2.jpg',
    specialty: 'painting',
    min_age: 6,
    max_age: 99,
    materials: [],
    tariffs: [{ id: 't-2', title: 'Стандарт', price: 2800, tariff_type: 'group' }],
    tags: [],
  },
];

// #606: public masters dictionary rows — exactly the 5 showcase fields
// (name, specialty, photo); the schedule builder must consume only these.
const mockMasters = [
  {
    id: 'm-1',
    first_name: 'Ольга',
    last_name: 'Середа',
    specialty: 'Живопись',
    avatar_url: null,
  },
];

// #601: public location dictionary rows — exactly the 4 ADR-015 fields;
// the schedule builder must consume only these (no capacity/is_public).
const mockLocations = [
  {
    id: 'loc-1',
    title: 'Альпика',
    address: 'ул. Альпика, 1',
    location_hint: '2 этаж',
  },
  {
    id: 'loc-2',
    title: 'Гранд Отель Поляна',
    address: 'ул. Просвещения, 60',
    location_hint: null,
  },
];

// #600: public route payload — exactly the 8 ADR-015 fields; the unchanged
// mapper must consume only these (no is_private/comment/timestamps).
const mockActivities = [
  {
    id: 'act-1',
    service_id: 'svc-1',
    master_id: 'm-1',
    location_id: 'loc-1',
    start: '2026-06-01T10:00:00',
    duration: 120,
    capacity: 10,
    occupied: 2,
  },
  {
    id: 'act-2',
    service_id: 'svc-2',
    master_id: 'm-1',
    location_id: 'loc-1',
    start: '2026-06-01T14:00:00',
    duration: 90,
    capacity: 10,
    occupied: 0,
  },
  {
    id: 'act-3',
    service_id: 'svc-1',
    master_id: 'm-1',
    location_id: 'loc-2',
    start: '2026-06-02T10:00:00',
    duration: 120,
    capacity: 10,
    occupied: 5,
  },
];

// ─── Helpers ────────────────────────────────────────────────────────────────

function createWrapperWithClient() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 0,
        gcTime: 0,
        // повторяет боевую глобальную настройку `providers.tsx` (GH #680)
        refetchOnWindowFocus: false,
      },
    },
  });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return { wrapper, queryClient };
}

function createWrapper() {
  return createWrapperWithClient().wrapper;
}

function mockDefaultResolve(): void {
  mockedGetPublicActivities.mockResolvedValue({ items: mockActivities, total: mockActivities.length });
  // #606: bare array — the public services dictionary has no paginated envelope.
  mockedGetPublicServices.mockResolvedValue(mockServices);
  // #606: bare array — the public masters dictionary has no paginated envelope.
  mockedGetPublicMasters.mockResolvedValue(mockMasters);
  // #601: bare array — the public dictionary has no paginated envelope.
  mockedGetPublicLocations.mockResolvedValue(mockLocations);
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('computeDateRange', () => {
  it('uses dateStart and dateEnd from filters when provided', () => {
    const filters: ScheduleFiltersView = {
      dateStart: '2026-06-01',
      dateEnd: '2026-06-15',
    };
    const result = computeDateRange(filters);
    expect(result.date_from).toBe('2026-06-01');
    expect(result.date_to).toBe('2026-06-15');
  });

  it('uses dateStart as both from and to when dateEnd is missing', () => {
    const filters: ScheduleFiltersView = {
      dateStart: '2026-06-01',
    };
    const result = computeDateRange(filters);
    expect(result.date_from).toBe('2026-06-01');
    // date_to should default to today + 30 days
    expect(result.date_to).toBeDefined();
    expect(result.date_to.length).toBe(10);
  });

  it('returns date strings in YYYY-MM-DD format', () => {
    const filters: ScheduleFiltersView = {};
    const result = computeDateRange(filters);
    expect(result.date_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.date_to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('date_from is before or equal to date_to', () => {
    const filters: ScheduleFiltersView = {};
    const result = computeDateRange(filters);
    expect(result.date_from <= result.date_to).toBe(true);
  });

  // GH #727: the fallback window starts from the studio's calendar date.
  describe('без переданного окна (GH #727)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('окно начинается с даты студии, пока UTC ещё во вчерашнем дне', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T22:30:00Z')); // 05.12 01:30 МСК

      const result = computeDateRange({});

      expect(result.date_from).toBe('2026-12-05');
      expect(result.date_to).toBe('2027-01-04');
    });
  });
});

describe('useSchedule', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty schedules and loading=true initially', () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    expect(result.current.schedules).toEqual([]);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('returns schedules after data is loaded', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.schedules.length).toBeGreaterThan(0);
    expect(result.current.schedules[0].title).toBeDefined();
    expect(result.current.schedules[0].priceFormatted).toBeDefined();
    expect(result.current.schedules[0].dateFormatted).toBeDefined();
    expect(result.current.error).toBeNull();
  });

  it('derives materials from service links: first title + note ?? description details', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const linked = result.current.schedules.find((s) => s.id === 'act-1');
    expect(linked?.material).toBe('Акварель');
    expect(linked?.materialDetails).toBe('Акварельные краски — бумага 300 г/м²\nГустые, сохнут долго');

    const unlinked = result.current.schedules.find((s) => s.id === 'act-2');
    expect(unlinked?.material).toBe('');
    expect(unlinked?.materialDetails).toBeUndefined();
  });

  it('calls the public activities API with date range and per_page=100', async () => {
    mockDefaultResolve();
    const filters: ScheduleFiltersView = {
      dateStart: '2026-07-01',
      dateEnd: '2026-07-10',
    };

    renderHook(() => useSchedule(filters), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(mockedGetPublicActivities).toHaveBeenCalledTimes(1);
    });

    expect(mockedGetPublicActivities).toHaveBeenCalledWith({
      date_from: '2026-07-01',
      date_to: '2026-07-10',
      per_page: 100,
    });
    // #600: staff-guarded /api/v1/activities must no longer be hit by the web schedule
    expect(mockedGetActivities).not.toHaveBeenCalled();
    // #606: services arrive via the public dictionary (bare array);
    // the staff-guarded /api/v1/services must never be hit by the web.
    expect(mockedGetPublicServices).toHaveBeenCalledTimes(1);
    expect(mockedGetServices).not.toHaveBeenCalled();
    // #606: masters arrive via the public dictionary (bare array).
    expect(mockedGetPublicMasters).toHaveBeenCalledTimes(1);
    // #601: locations arrive via the public dictionary (bare array);
    // the staff-guarded /api/v1/locations must never be hit by the web.
    expect(mockedGetPublicLocations).toHaveBeenCalledTimes(1);
    expect(mockedGetLocations).not.toHaveBeenCalled();
  });

  it('caches the public list under the ["activities","public",from,to] key', async () => {
    mockDefaultResolve();
    const filters: ScheduleFiltersView = {
      dateStart: '2026-07-01',
      dateEnd: '2026-07-10',
    };
    const { wrapper, queryClient } = createWrapperWithClient();
    const { result } = renderHook(() => useSchedule(filters), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(
      queryClient.getQueryData(['activities', 'public', '2026-07-01', '2026-07-10']),
    ).toEqual({ items: mockActivities, total: mockActivities.length });
    // legacy staff-route cache key must stay empty
    expect(queryClient.getQueryData(['activities', '2026-07-01', '2026-07-10'])).toBeUndefined();
  });

  // GH #680: the pinned polling/freshness trio of the public-schedule query
  // (toMatchObject, not strict equality — options carry merged library defaults).
  it('интервал и свежесть запроса расписания закреплены (GH #680)', async () => {
    mockDefaultResolve();
    const { wrapper, queryClient } = createWrapperWithClient();
    const { result } = renderHook(() => useSchedule(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // prefix search: find() defaults to exact:true in query-core 5.x —
    // the real key carries the date suffixes ['activities','public',from,to]
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: ['activities', 'public'], exact: false });
    expect(query).toBeDefined();
    expect(query?.options).toMatchObject({
      refetchInterval: 60_000,
      staleTime: 0,
      refetchOnWindowFocus: true,
    });
  });

  it('при enabled: false ни один запрос не отправляется (GH #708, раздел 4)', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule({}, { enabled: false }), {
      wrapper: createWrapper(),
    });

    // A disabled query never fetches: not loading, and no API call fired —
    // the Suspense fallback must stay silent (no double-mount refetch).
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(mockedGetPublicActivities).not.toHaveBeenCalled();
    expect(mockedGetPublicServices).not.toHaveBeenCalled();
    expect(mockedGetPublicMasters).not.toHaveBeenCalled();
    expect(mockedGetPublicLocations).not.toHaveBeenCalled();
    expect(result.current.schedules).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it('filters by date with getByDate', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // act-1 and act-2 are on 2026-06-01, act-3 is on 2026-06-02 at loc-2
    const dayOne = result.current.getByDate('2026-06-01');
    expect(dayOne.length).toBe(2);
    expect(dayOne.every((s) => s.date === '2026-06-01')).toBe(true);

    const dayTwo = result.current.getByDate('2026-06-02');
    expect(dayTwo.length).toBe(1);
  });

  it('getByDate filters by location when specified', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // act-1 and act-2 are at loc-1 (Альпика)
    const atLocation = result.current.getByDate('2026-06-01', 'loc-1');
    expect(atLocation.length).toBe(2);
    expect(atLocation.every((s) => s.location.id === 'loc-1')).toBe(true);
  });

  it('getByDate returns empty array for date with no activities', async () => {
    mockDefaultResolve();
    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const noActivities = result.current.getByDate('2099-12-25');
    expect(noActivities).toEqual([]);
  });

  it('returns error when API fails', async () => {
    mockedGetPublicActivities.mockRejectedValue(new Error('Network error'));
    mockedGetPublicServices.mockResolvedValue(mockServices);
    mockedGetPublicMasters.mockResolvedValue(mockMasters);
    mockedGetPublicLocations.mockResolvedValue(mockLocations);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.error).toBeInstanceOf(Error);
    });

    expect(result.current.error?.message).toBe('Network error');
  });

  it('returns empty schedules when data is empty', async () => {
    mockedGetPublicActivities.mockResolvedValue({ items: [], total: 0 });
    mockedGetPublicServices.mockResolvedValue(mockServices);
    mockedGetPublicMasters.mockResolvedValue(mockMasters);
    mockedGetPublicLocations.mockResolvedValue([]);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.schedules).toEqual([]);
    expect(result.current.schedules.length).toBe(0);
    expect(result.current.error).toBeNull();
  });
});

// GH #680: focusManager is the library's global singleton — its state leaks
// across tests without a reset, hence the dedicated beforeEach/afterEach.
describe('useSchedule — возврат видимости вкладки (GH #680)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
  });

  it('перечитывает расписание при возврате видимости вкладки (GH #680)', async () => {
    mockDefaultResolve();
    // Answers come in turn: act-1 with occupied: 2, then the same activity
    // with occupied: 3 — the screen model must show the fresh value.
    mockedGetPublicActivities
      .mockResolvedValueOnce({ items: [mockActivities[0]], total: 1 })
      .mockResolvedValueOnce({ items: [{ ...mockActivities[0], occupied: 3 }], total: 1 });

    // Start from the hidden state — the tab is in the background.
    focusManager.setFocused(false);

    const { result } = renderHook(() => useSchedule(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.schedules.find((s) => s.id === 'act-1')?.guestsCount).toBe(2);
    });

    // The tab becomes visible again — the schedule must refetch right away.
    focusManager.setFocused(true);

    await waitFor(() => {
      expect(result.current.schedules.find((s) => s.id === 'act-1')?.guestsCount).toBe(3);
    });
  });
});
