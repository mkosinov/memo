/**
 * #808 part 1c — RecordsFilters collapses into a disclosure section below
 * Tailwind md (spec docs/specs/2026-12-15-mobile-admin-pwa-design.md
 * «Записи (/records)»): a toggle (`records-filters-toggle`) + the panel
 * (`records-filters-panel`), default COLLAPSED below md. Collapsedness is
 * SESSION-ONLY React state — never persisted (no URL/localStorage/
 * sessionStorage writes); applied filter VALUES keep living in the URL
 * unchanged.
 *
 * Mechanism contract (CSS scoping picked over a useIsMobile branch INSIDE
 * the component — the scope's options): the toggle is hidden at/above md
 * (`md:hidden`), the panel's collapsed state is `max-md:hidden` — inert at
 * md+, so the desktop toolbar stays visually identical and a phone paints
 * the collapsed section from the first CSS paint (no flash). jsdom cannot
 * evaluate media queries, so the tests pin the CLASS CONTRACT (the
 * MobileHeader.test.tsx `md:hidden` precedent) plus the state machine.
 *
 * The page-level block pins the composition: below md the section mounts
 * above the card list (RecordsTable drops toolbarLead below md — without
 * this mount the filters would not render at all on phones), at/above md
 * the panel rides in the DataTable toolbar as before (useIsMobile seam
 * mocked — canon: RecordsTableMobile.test.tsx).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));

// GH #809: the records page branches by role — the context module is mocked
// (repo pattern); the ADMIN default keeps the admin page variant.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

// #808 seam — controllable per-test (canon: RecordsTableMobile.test.tsx).
// The COLLAPSE itself does not use the hook (CSS-scoped); only the page's
// section MOUNT branches on it.
vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => ({ isMobile: false, isReady: false })),
}));

// #480 §3.4: records components import VisitStatusSchema at module level —
// spread the actual module, the fn mocks stay as overrides.
vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  getAllLocations: vi.fn(),
  getAllServices: vi.fn(),
  getAllMasters: vi.fn(),
  getRecordsView: vi.fn(),
}));

// Page-composition seams (RecordsPage.test.tsx set) — no network in tests.
vi.mock('@/hooks/useRecordData', () => ({
  useRecordData: () => ({
    recordData: null,
    record: null,
    visitors: [],
    activity: undefined,
    services: [],
    masters: [],
    locations: [],
    payments: [],
    visitorsMap: new Map(),
    tariffs: [],
    isLoading: false,
    status: 'waiting' as const,
  }),
}));

vi.mock('@/hooks/useDeleteRecord', () => ({
  useDeleteRecord: () => ({
    removeRecord: vi.fn(),
    removeRecordResolved: vi.fn(),
  }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn() }),
}));

import {
  __resetNavigation,
  __currentQuery,
  __lastNavMethod,
} from './helpers/nextNavigationMock';
import { useIsMobile } from '@/hooks/useIsMobile';
import { getAllLocations, getAllServices, getAllMasters, getRecordsView } from '@memo/api-client';
import { RecordsProvider } from '../contexts/RecordsContext';
import { useRecordsUrlState } from '../app/(main)/records/useRecordsUrlState';
import { RecordsFilters } from '../app/(main)/records/components/RecordsFilters';
import { useAuth } from '@/contexts/AuthContext';
import RecordsPage from '../app/(main)/records/page';

const mockUseAuth = vi.mocked(useAuth);

type RecordsFiltersProps = React.ComponentProps<typeof RecordsFilters>;

function defaultProps(overrides: Partial<RecordsFiltersProps> = {}): RecordsFiltersProps {
  return {
    locationId: '',
    serviceId: '',
    masterId: '',
    status: '',
    search: '',
    onLocationChange: vi.fn(),
    onServiceChange: vi.fn(),
    onMasterChange: vi.fn(),
    onStatusChange: vi.fn(),
    onSearchChange: vi.fn(),
    onReset: vi.fn(),
    ...overrides,
  };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

/** Render the bar in the page's wiring (adapter → provider → bar). */
function renderFilters(overrides: Partial<RecordsFiltersProps> = {}) {
  const queryClient = createTestQueryClient();
  function Harness() {
    const urlState = useRecordsUrlState();
    return (
      <RecordsProvider urlState={urlState}>
        <RecordsFilters {...defaultProps(overrides)} />
      </RecordsProvider>
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
}

function renderPage() {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <RecordsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  __resetNavigation('', '/records');
  mockUseAuth.mockReturnValue({
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', email: null },
    permissions: ['*'],
    master: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
    refresh: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>);
  vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
  vi.mocked(getAllLocations).mockResolvedValue([]);
  vi.mocked(getAllServices).mockResolvedValue([]);
  vi.mocked(getAllMasters).mockResolvedValue([]);
  vi.mocked(getRecordsView).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 10 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RecordsFilters — mobile collapse below md (#808)', () => {
  it('default COLLAPSED: toggle aria-expanded=false, panel hidden below md', () => {
    renderFilters();

    const toggle = screen.getByTestId('records-filters-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'records-filters-panel');
    // Touch target ≥44px (spec «цели касания ≥44px»).
    expect(toggle).toHaveClass('min-h-[44px]');

    const panel = screen.getByTestId('records-filters-panel');
    expect(panel).toHaveAttribute('id', 'records-filters-panel');
    expect(panel).toHaveClass('max-md:hidden');
  });

  it('toggle label is plain «Фильтры» when nothing is applied', () => {
    renderFilters();
    expect(screen.getByTestId('records-filters-toggle')).toHaveTextContent('Фильтры');
    // Exactly «Фильтры» — no stray count suffix.
    expect(screen.getByTestId('records-filters-toggle')).not.toHaveTextContent('Фильтры ·');
  });

  it('toggle label counts applied filters («Фильтры · 2»)', () => {
    renderFilters({ locationId: 'loc-1', search: 'анна' });
    expect(screen.getByTestId('records-filters-toggle')).toHaveTextContent('Фильтры · 2');
  });

  it('toggle label counts an explicit URL period as one filter', () => {
    __resetNavigation('?from=2026-01-05&to=2026-01-11', '/records');
    renderFilters();
    expect(screen.getByTestId('records-filters-toggle')).toHaveTextContent('Фильтры · 1');
  });

  it('expands on toggle: aria-expanded=true, panel shows (max-md:hidden removed)', () => {
    renderFilters();

    const toggle = screen.getByTestId('records-filters-toggle');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('records-filters-panel')).not.toHaveClass('max-md:hidden');
    // The controls are always mounted — only mobile visibility toggles.
    expect(screen.getByLabelText('Поиск по клиенту или услуге')).toBeInTheDocument();
  });

  it('collapses again on the second toggle', () => {
    renderFilters();

    const toggle = screen.getByTestId('records-filters-toggle');
    fireEvent.click(toggle);
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('records-filters-panel')).toHaveClass('max-md:hidden');
  });

  it('a fresh mount starts collapsed again (session-only, not persisted)', () => {
    const first = renderFilters();
    fireEvent.click(screen.getByTestId('records-filters-toggle'));
    expect(screen.getByTestId('records-filters-toggle')).toHaveAttribute('aria-expanded', 'true');
    first.unmount();

    renderFilters();
    expect(screen.getByTestId('records-filters-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('records-filters-panel')).toHaveClass('max-md:hidden');
  });

  it('applied filter values keep living in the URL across expand/collapse', async () => {
    __resetNavigation('?q=анна&location_id=loc-1', '/records');
    renderFilters({ locationId: 'loc-1', search: 'анна' });
    await act(async () => {}); // flush mount effects

    const before = __currentQuery();
    const parsed = new URLSearchParams(before);
    expect(parsed.get('q')).toBe('анна');
    expect(parsed.get('location_id')).toBe('loc-1');

    const toggle = screen.getByTestId('records-filters-toggle');
    fireEvent.click(toggle);
    fireEvent.click(toggle);

    expect(__currentQuery()).toBe(before);
  });

  it('toggling performs no navigation and no storage writes (session-only)', async () => {
    __resetNavigation('?q=анна', '/records');
    // localStorage and sessionStorage share Storage.prototype in jsdom —
    // one spy covers both stores.
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');

    renderFilters({ search: 'анна' });
    await act(async () => {}); // flush mount effects

    const navBefore = __lastNavMethod();
    setItem.mockClear();
    removeItem.mockClear();

    const toggle = screen.getByTestId('records-filters-toggle');
    fireEvent.click(toggle);
    fireEvent.click(toggle);

    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(__lastNavMethod()).toBe(navBefore);
    const parsed = new URLSearchParams(__currentQuery());
    expect(parsed.get('q')).toBe('анна');
  });
});

describe('RecordsFilters — desktop unchanged (#808 DoD: эталоны 1280×720)', () => {
  it('at/above md: toggle invisible (md:hidden), panel keeps the flex-wrap bar', () => {
    renderFilters();

    const toggle = screen.getByTestId('records-filters-toggle');
    expect(toggle).toHaveClass('md:hidden');

    const panel = screen.getByTestId('records-filters-panel');
    expect(panel).toHaveClass('flex', 'flex-wrap');
    // Never plain-hidden — above md the panel is always visible.
    expect(panel).not.toHaveClass('hidden');

    // The full control set renders exactly as before.
    expect(screen.getByLabelText('Поиск по клиенту или услуге')).toBeInTheDocument();
    expect(screen.getByLabelText('Фильтр по дате от')).toBeInTheDocument();
    expect(screen.getByLabelText('Фильтр по дате до')).toBeInTheDocument();
    expect(screen.getByLabelText('Фильтр по локации')).toBeInTheDocument();
    expect(screen.getByLabelText('Фильтр по услуге')).toBeInTheDocument();
    expect(screen.getByLabelText('Фильтр по мастеру')).toBeInTheDocument();
    expect(screen.getByText('Сбросить')).toBeInTheDocument();
  });
});

describe('RecordsPage — filter section composition (#808)', () => {
  it('below md: the collapsible section mounts above the card list, collapsed by default', () => {
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: true });
    renderPage();

    const section = screen.getByTestId('records-filters-section');
    // Inside the table card (the section is part of the list card).
    expect(section.closest('.rounded-xl')).not.toBeNull();
    expect(screen.getByTestId('records-filters-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('records-filters-panel')).toHaveClass('max-md:hidden');
    // The mobile list branch is active — no desktop table alongside.
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('at/above md: no mobile section — the panel rides in the toolbar as before', () => {
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: true });
    renderPage();

    expect(screen.queryByTestId('records-filters-section')).not.toBeInTheDocument();
    const panel = screen.getByTestId('records-filters');
    // Same toolbar anchor as RecordsPage.test.tsx (composition unchanged).
    expect(panel.closest('.p-4.border-b')).not.toBeNull();
  });

  it('SSR/first frame (!isReady): desktop path — no mobile section', () => {
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: true, isReady: false });
    renderPage();

    expect(screen.queryByTestId('records-filters-section')).not.toBeInTheDocument();
  });
});
