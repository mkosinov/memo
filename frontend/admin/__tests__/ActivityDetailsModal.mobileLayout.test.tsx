/**
 * #808 (part a) — ActivityDetailsModal mobile layout, class-based assertions.
 *
 * jsdom has no layout: every below-md behaviour is asserted as a `max-md:`
 * Tailwind variant on the rendered element (the same approach the Modal shell
 * tests use for the fullscreen stage). Desktop classes are pinned on the SAME
 * elements — at/above md the modal must stay byte-identical.
 *
 * Scope (spec «Модалка записи (ActivityDetailsModal)», lines 94–97):
 *   1. below md the modal opts into the Modal fullscreen stage (all modes —
 *      create / details(edit) / quickAdd share the same Modal shell);
 *   2. tabs strip on top, panel below — single column, no side-by-side;
 *   3. representative interactive controls carry ≥44px mobile targets;
 *   4. fields form a single column at 390px (rows that are flex-rows on
 *      desktop stack below md);
 *   5. action footers stay outside the scrolling body (always reachable).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { ActivityDetailsModal } from '../app/components/modal/ActivityDetailsModal/ActivityDetailsModal';
import { TabNav } from '../app/components/modal/ActivityDetailsModal/TabNav';
import { ActivityForm, type LocationFieldBinding } from '../app/components/modal/ActivityDetailsModal/ActivityForm';

import {
  mockActivity,
  mockMasters,
  mockServices,
  mockLocations,
} from './helpers/mockData';

import {
  createMockScheduleData,
  createMockGridSettings,
  createMockUIContext,
} from './helpers/mockContexts';

// ─── Mock battery (file-scoped, mirrors ActivityDetailsModal.test.tsx) ─────

vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  ApiError: class ApiError extends Error {},
  getClientByPhone: vi.fn(),
  getClientsPaged: vi.fn(),
  createClient: vi.fn(),
  createVisitor: vi.fn(),
  createRecord: vi.fn(),
  dryRunDeleteRecord: vi.fn(),
  createPayment: vi.fn(),
  patchPayment: vi.fn(),
  deletePayment: vi.fn(),
  updateVisitStatus: vi.fn(),
  getRecords: vi.fn(),
  getClientById: vi.fn(),
}));

vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
  useScheduleData: vi.fn(),
}));

vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(),
}));


// GH #809: the modal reads the session role (the master's read-only mode) —
// the tests mock the context module (repo pattern), defaulting to admin so
// every pre-#809 assertion renders the admin tree unchanged.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
    permissions: ['*'],
    master: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
  })),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

vi.mock('@/contexts/PendingActionsContext', () => ({
  usePendingActions: () => ({ enqueuePendingAction: vi.fn() }),
}));

vi.mock('@/hooks/useRecordData', () => ({
  useRecordData: vi.fn(() => ({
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
    status: 'waiting',
  })),
}));

vi.mock('@/hooks/useClient', () => ({
  useClient: vi.fn(),
  useClientRecords: vi.fn(),
}));

vi.mock('@/hooks/useActivities', () => ({
  useActivityRecords: vi.fn(),
  useActivity: vi.fn(),
  useActivitiesForRecords: vi.fn(),
}));

vi.mock('@/hooks/usePayments', () => ({
  usePaymentTotals: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  useMutation: vi.fn(() => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useQueryClient: vi.fn(() => ({
    invalidateQueries: vi.fn(),
    setQueryData: vi.fn(),
    fetchQuery: vi.fn(),
    getQueriesData: vi.fn(() => [] as Array<[readonly unknown[], unknown]>),
  })),
  useQuery: vi.fn(() => ({
    data: undefined,
    isLoading: false,
  })),
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  })),
}));

import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';
import { useUI } from '@/contexts/UIContext';
import { useActivityRecords, useActivity, useActivitiesForRecords } from '@/hooks/useActivities';
import { useClient, useClientRecords } from '@/hooks/useClient';
import { usePaymentTotals } from '@/hooks/usePayments';

const mockUseScheduleData = vi.mocked(useScheduleData);
const mockUseGridSettings = vi.mocked(useGridSettings);
const mockUseUI = vi.mocked(useUI);
const mockUseActivityRecords = vi.mocked(useActivityRecords);
const mockUseClient = vi.mocked(useClient);
const mockUseClientRecords = vi.mocked(useClientRecords);
const mockUseActivity = vi.mocked(useActivity);
const mockUseActivitiesForRecords = vi.mocked(useActivitiesForRecords);
const mockUsePaymentTotals = vi.mocked(usePaymentTotals);

beforeEach(() => {
  mockUseScheduleData.mockReturnValue(createMockScheduleData());
  mockUseGridSettings.mockReturnValue(createMockGridSettings());
  mockUseUI.mockReturnValue(createMockUIContext());
  mockUseActivityRecords.mockReturnValue({ data: [] } as never);
  mockUseClient.mockReturnValue({
    data: undefined,
    isPending: false,
    isError: false,
  } as never);
  mockUseClientRecords.mockReturnValue({ data: undefined } as never);
  mockUseActivity.mockReturnValue({ data: undefined } as never);
  mockUseActivitiesForRecords.mockReturnValue({ data: [] } as never);
  mockUsePaymentTotals.mockReturnValue({ data: undefined } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

// ─── Render helpers ────────────────────────────────────────────────────────

/** Full-modal render for each mode (create needs slot defaults, others need the activity). */
function renderActivityModal(mode: 'create' | 'edit' | 'quickAdd') {
  if (mode === 'create') {
    return render(
      <ActivityDetailsModal
        isOpen={true}
        onClose={vi.fn()}
        activity={null}
        mode="create"
        createDefaults={{ date: '2026-10-21', startMinutes: 840 }}
      />,
    );
  }
  return render(
    <ActivityDetailsModal isOpen={true} onClose={vi.fn()} activity={mockActivity} mode={mode} />,
  );
}

const formValues = {
  startDateTime: '2026-10-21T10:00',
  durationStr: '01:30',
  isPrivate: false,
  serviceId: 's1',
  capacity: 8 as number | '',
  masterId: 'm1',
  locationId: 'alpika',
};

/** ActivityForm renders standalone — pure props, no context dependencies. */
function renderActivityForm(locationField: LocationFieldBinding = { mode: 'single', onLocationChange: vi.fn() }) {
  return render(
    <ActivityForm
      values={formValues}
      services={mockServices}
      masters={mockMasters}
      locations={mockLocations}
      onDateTimeChange={vi.fn()}
      onDurationChange={vi.fn()}
      onPrivateToggle={vi.fn()}
      onServiceChange={vi.fn()}
      onCapacityChange={vi.fn()}
      onMasterChange={vi.fn()}
      locationField={locationField}
    />,
  );
}

// ─── 1. Fullscreen stage: the modal opts in for every mode ─────────────────

describe('#808: Modal fullscreen stage — opted in for every mode', () => {
  it.each(['create', 'edit', 'quickAdd'] as const)(
    '%s mode: container carries the fullscreen stage classes below md',
    (mode) => {
      renderActivityModal(mode);
      const shell = screen.getByTestId('activity-details-modal-container');
      expect(shell.className).toMatch(/(?:^|\s)max-md:h-\[100dvh\]/);
      expect(shell.className).toMatch(/(?:^|\s)max-md:max-h-none/);
      expect(shell.className).toMatch(/(?:^|\s)max-md:max-w-none/);
      expect(shell.className).toMatch(/(?:^|\s)max-md:mx-0/);
      expect(shell.className).toMatch(/(?:^|\s)max-md:rounded-none/);
    },
  );

  it.each(['create', 'edit', 'quickAdd'] as const)(
    '%s mode: safe-area paddings below md (footer sits above the home indicator)',
    (mode) => {
      renderActivityModal(mode);
      const shell = screen.getByTestId('activity-details-modal-container');
      expect(shell.className).toMatch(/max-md:pt-\[env\(safe-area-inset-top,0px\)\]/);
      expect(shell.className).toMatch(/max-md:pb-\[env\(safe-area-inset-bottom,0px\)\]/);
      expect(shell.className).toMatch(/max-md:pl-\[env\(safe-area-inset-left,0px\)\]/);
      expect(shell.className).toMatch(/max-md:pr-\[env\(safe-area-inset-right,0px\)\]/);
    },
  );

  it.each(['create', 'edit', 'quickAdd'] as const)(
    '%s mode: desktop classes stay pinned on the container (≥md unchanged)',
    (mode) => {
      renderActivityModal(mode);
      const shell = screen.getByTestId('activity-details-modal-container');
      expect(shell.className).toMatch(/(?:^|\s)h-\[85dvh\]/);
      expect(shell.className).toContain('max-w-2xl');
      expect(shell.className).toContain('rounded-xl');
      expect(shell.className).toContain('mx-4');
    },
  );
});

// ─── 2. Single column: tabs strip on top, panel below ──────────────────────

describe('#808: single column below md — tabs strip on top, panel below', () => {
  it.each(['create', 'edit'] as const)(
    '%s mode: stacking wrapper hosts TabNav + scroll body (column below md, row at md+)',
    (mode) => {
      renderActivityModal(mode);
      const layout = screen.getByTestId('activity-modal-layout');
      expect(layout.className).toContain('flex-col');
      expect(layout.className).toMatch(/(?:^|\s)md:flex-row/);
      expect(layout.className).toContain('min-h-0');
      expect(layout.contains(screen.getByTestId('tab-nav'))).toBe(true);
      expect(layout.contains(screen.getByTestId('activity-details-modal-scroll-body'))).toBe(true);
    },
  );
});

// ─── 3. TabNav: horizontal strip below md, ≥44px triggers ──────────────────

describe('#808: TabNav — horizontal strip below md, ≥44px triggers', () => {
  const tabs = [
    { id: 'settings', label: 'Настройка' },
    { id: 'client-1', label: 'Анна Иванова' },
  ];

  function renderNav() {
    return render(
      <TabNav tabs={tabs} activeTab="settings" onTabChange={vi.fn()} onAddClick={vi.fn()} />,
    );
  }

  it('container: desktop sidebar classes stay, mobile strip classes added', () => {
    renderNav();
    const nav = screen.getByTestId('tab-nav');
    // desktop pinned (side-by-side layout unchanged ≥md)
    expect(nav.className).toContain('flex-col');
    expect(nav.className).toMatch(/(?:^|\s)w-44/);
    expect(nav.className).toContain('border-r');
    // mobile: horizontal strip on top, full width, border moves to the bottom
    expect(nav.className).toMatch(/(?:^|\s)max-md:flex-row/);
    expect(nav.className).toMatch(/(?:^|\s)max-md:w-full/);
    expect(nav.className).toMatch(/(?:^|\s)max-md:border-r-0/);
    expect(nav.className).toMatch(/(?:^|\s)max-md:border-b/);
  });

  it('tab trigger carries the ≥44px mobile target, desktop padding unchanged', () => {
    renderNav();
    const btn = screen.getByTestId('tab-settings');
    expect(btn.className).toMatch(/(?:^|\s)max-md:min-h-11/);
    // desktop pinned
    expect(btn.className).toContain('px-3');
    expect(btn.className).toContain('py-2');
  });

  it('«+ Запись» button is a ≥44px mobile target, desktop h-5 unchanged', () => {
    renderNav();
    const add = screen.getByTestId('tab-add');
    expect(add.className).toMatch(/(?:^|\s)max-md:h-11/);
    expect(add.className).toMatch(/(?:^|\s)max-md:min-w-11/);
    // desktop pinned
    expect(add.className).toMatch(/(?:^|\s)h-5/);
  });
});

// ─── 4. ActivityForm: layout below md (owner request 18.12) ────────────────

describe('#808: ActivityForm layout below md', () => {
  it('mobile date and private switch share the first grid row; desktop rows stay intact', () => {
    renderActivityForm();
    expect(screen.getByTestId('settings-row-datetime')).toHaveClass('max-md:order-1', 'max-md:col-span-9');
    expect(screen.getByTestId('toggle-private').parentElement).toHaveClass('max-md:order-2', 'max-md:col-span-3');
    expect(screen.getByTestId('settings-row-private-duration')).toHaveClass('flex', 'max-md:contents');
    expect(screen.getByTestId('select-service')).toHaveClass('max-md:order-3', 'max-md:col-span-12');
  });

  it('capacity, duration and age share one mobile row with four tracks each', () => {
    renderActivityForm();
    expect(screen.getByTestId('input-capacity').parentElement).toHaveClass('max-md:order-4', 'max-md:col-span-4');
    expect(screen.getByTestId('input-duration').parentElement).toHaveClass('max-md:order-5', 'max-md:col-span-4');
    expect(screen.getByTestId('age-display').parentElement).toHaveClass('max-md:order-6', 'max-md:col-span-4');
  });

  it('location comes before master on mobile and desktop flex row remains', () => {
    renderActivityForm();
    const row = screen.getByTestId('settings-row-master-location');
    expect(row).toHaveClass('flex', 'max-md:contents');
    expect(screen.getByTestId('select-location')).toHaveClass('max-md:order-8', 'max-md:col-span-12');
    expect(row.firstElementChild).toHaveClass('max-md:order-9', 'max-md:col-span-12');
  });

  it('inputs carry the ≥44px mobile target, desktop padding unchanged', () => {
    renderActivityForm();
    for (const id of ['input-datetime', 'input-duration', 'input-capacity']) {
      const el = screen.getByTestId(id);
      expect(el.className).toMatch(/(?:^|\s)max-md:min-h-11/);
      // desktop pinned (inputClass unchanged ≥md)
      expect(el.className).toContain('px-3');
      expect(el.className).toContain('py-2');
    }
  });

  it('private toggle: unified 44×24 switch (acceptance 16.12), desktop dual-size gone', () => {
    renderActivityForm();
    const toggle = screen.getByTestId('toggle-private');
    // The owner-accepted target: a 44px-wide × 24px-high switch on ALL
    // widths — the pre-acceptance dual size (mobile h-11/w-16 wrapper,
    // desktop h-5/w-9 pill) is replaced by one uniform h-6/w-11 button.
    expect(toggle.className).toMatch(/(?:^|\s)h-6/);
    expect(toggle.className).toMatch(/(?:^|\s)w-11/);
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.className).not.toMatch(/max-md:h-11/);
    expect(toggle.className).not.toMatch(/max-md:w-16/);
    expect(toggle.className).not.toMatch(/(?:^|\s)h-5/);
    expect(toggle.className).not.toMatch(/(?:^|\s)w-9/);
  });

  it('create-mode location checkbox rows are ≥44px targets below md', () => {
    renderActivityForm({ mode: 'multi', ids: [], onToggle: vi.fn() });
    const check = screen.getAllByTestId('create-location-check')[0];
    const label = check.closest('label');
    expect(label).not.toBeNull();
    expect(label!.className).toMatch(/(?:^|\s)max-md:min-h-11/);
  });
});

// ─── 5. NewRecordTab (quickAdd opens it by default) ────────────────────────

describe('#808: NewRecordTab — fields ≥44px below md (quickAdd render)', () => {
  it('text/number inputs and the channel select are ≥44px below md', () => {
    renderActivityModal('quickAdd');
    for (const id of ['input-client-name', 'input-seats', 'select-channel']) {
      expect(screen.getByTestId(id).className).toMatch(/(?:^|\s)max-md:min-h-11/);
    }
  });

  it('submit button is a ≥44px target below md, desktop py-2.5 unchanged', () => {
    renderActivityModal('quickAdd');
    const btn = screen.getByTestId('btn-create-record');
    expect(btn.className).toMatch(/(?:^|\s)max-md:min-h-11/);
    expect(btn.className).toContain('py-2.5');
  });

  it('notifications checkbox + its label row are ≥44px targets below md', () => {
    renderActivityModal('quickAdd');
    const cb = screen.getByTestId('checkbox-notifications');
    expect(cb.className).toMatch(/(?:^|\s)max-md:h-6/);
    expect(cb.className).toMatch(/(?:^|\s)max-md:w-6/);
    const label = cb.closest('label');
    expect(label).not.toBeNull();
    expect(label!.className).toMatch(/(?:^|\s)max-md:min-h-11/);
  });
});

// ─── 6. Create mode through the modal shell ────────────────────────────────

describe('#808: create mode — form fields ≥44px below md', () => {
  it('datetime input carries the mobile target; private toggle is the unified 44×24 switch', () => {
    renderActivityModal('create');
    expect(screen.getByTestId('create-datetime').className).toMatch(/(?:^|\s)max-md:min-h-11/);
    // Acceptance 16.12: one uniform h-6/w-11 switch on all widths (was a
    // max-md:h-11 mobile wrapper around a desktop pill).
    expect(screen.getByTestId('create-private').className).toMatch(/(?:^|\s)h-6/);
    expect(screen.getByTestId('create-private').className).toMatch(/(?:^|\s)w-11/);
  });

  it('location checkbox rows (multi) are ≥44px targets below md', () => {
    renderActivityModal('create');
    const check = screen.getAllByTestId('create-location-check')[0];
    const label = check.closest('label');
    expect(label).not.toBeNull();
    expect(label!.className).toMatch(/(?:^|\s)max-md:min-h-11/);
  });
});

// ─── 7. Footer reachable: actions live outside the scrolling body ──────────

describe('#808: footer stays outside the scrolling body (always reachable)', () => {
  it('create mode: «Создать» lives outside the scroll body; body scrolls', () => {
    renderActivityModal('create');
    const body = screen.getByTestId('activity-details-modal-scroll-body');
    expect(body.className).toContain('overflow-y-auto');
    expect(body.contains(screen.getByTestId('btn-create-activity'))).toBe(false);
  });

  it('edit mode: «Удалить активность» lives outside the scroll body', () => {
    renderActivityModal('edit');
    const body = screen.getByTestId('activity-details-modal-scroll-body');
    expect(body.contains(screen.getByTestId('btn-delete-activity'))).toBe(false);
  });

  it.each(['create', 'edit'] as const)(
    '%s mode: scroll body carries the mobile footer clearance (last row scrolls clear of the footer)',
    (mode) => {
      // GH #808 QA: rows were cut mid-row flush at the footer edge with no
      // clearance. 44px (= one min-h-11 form row) of bottom padding below md:
      // at end-of-scroll the last row sits fully above the footer edge.
      // max-md variant only — desktop scroll body is byte-identical.
      renderActivityModal(mode);
      const body = screen.getByTestId('activity-details-modal-scroll-body');
      expect(body.className).toMatch(/(?:^|\s)max-md:pb-11(?:\s|$)/);
    },
  );

  it('create mode: footer «Создать» button is a ≥44px target below md', () => {
    renderActivityModal('create');
    const btn = screen.getByTestId('btn-create-activity');
    expect(btn.className).toMatch(/(?:^|\s)max-md:min-h-11/);
    // desktop pinned
    expect(btn.className).toContain('px-3');
    expect(btn.className).toContain('py-2');
  });

  it('edit mode: footer «Удалить активность» button is a ≥44px target below md', () => {
    renderActivityModal('edit');
    const btn = screen.getByTestId('btn-delete-activity');
    expect(btn.className).toMatch(/(?:^|\s)max-md:min-h-11/);
  });
});
