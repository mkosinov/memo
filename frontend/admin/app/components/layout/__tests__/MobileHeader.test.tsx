import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// The single source of the drawer items (GH #808): Menubar exports the lists
// it renders, plus role-filtered access and the route→title lookup.
import {
  NAV_ITEMS,
  DIRECTORY_ITEMS,
  PHOTO_ITEM,
  AUDIT_ITEM,
  getMenuItems,
  getSectionTitle,
} from '../Menubar';
import { MobileHeader } from '../MobileHeader';

// The nav mock tracks pathname (Menubar.test pattern) — MobileHeader derives
// the section title from it.
vi.mock('next/navigation', async () => await import('../../../../__tests__/helpers/nextNavigationMock'));
import { __resetNavigation, __setPathname } from '../../../../__tests__/helpers/nextNavigationMock';

// GH #247 §4.5 repo pattern: mock the context module, not the provider.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    login: vi.fn(),
    logout: vi.fn(),
    setUnauthorizedHandler: vi.fn(),
    // GH #808 Task 5: the «+» button's island mounts ScheduleProvider on
    // open — the schedule + user-settings queries must resolve locally
    // (no network in jsdom), same mocks as page.test.
    getAllMasters: vi.fn().mockResolvedValue([]),
    getAllLocations: vi.fn().mockResolvedValue([
      { id: 'loc_x', title: 'Шале', short_title: 'Шале', capacity: 8, archived: false },
    ]),
    getAllServices: vi.fn().mockResolvedValue([]),
    getActivities: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 }),
    getUserSettings: vi.fn().mockResolvedValue({
      user_id: 'u1', theme: 'light', language: 'ru',
      column_order_staff: [], column_order_locations: [],
      show_archived_masters: true, show_archived_locations: false,
    }),
    patchUserSettings: vi.fn().mockResolvedValue({}),
  };
});

import { useAuth } from '@/contexts/AuthContext';

const mockUseAuth = vi.mocked(useAuth);

/** Matches AuthContextType minus the fields MobileHeader doesn't read. */
function mockAuthState(role: string) {
  return {
    user: { id: 'u-1', phone: '+79990000001', role, master_id: null, email: null },
    permissions: ['*'],
    master: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
  } as unknown as ReturnType<typeof useAuth>;
}

// jsdom cannot navigate documents — cancel anchor navigation at the capture
// phase so link taps stay silent (Drawer.test precedent) while propagation
// (Drawer's close-on-item-click) is untouched.
let swallowNav: ((e: MouseEvent) => void) | null = null;

beforeEach(() => {
  swallowNav = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('a')) e.preventDefault();
  };
  document.addEventListener('click', swallowNav, true);
});

afterEach(() => {
  if (swallowNav) document.removeEventListener('click', swallowNav, true);
  swallowNav = null;
  vi.clearAllMocks();
});

// ─── Menubar menu-item exports (GH #808) ──────────────────────────────────
// The desktop sidebar and the mobile drawer must render from the SAME arrays —
// no duplicated item definitions, GH #263 role filtering preserved.

describe('Menubar menu-item exports (GH #808)', () => {
  it('exports the nav and directory lists with labels and hrefs', () => {
    expect(NAV_ITEMS.map((i) => [i.label, i.href])).toEqual([
      ['Расписание', '/schedule'],
      ['Записи', '/records'],
      ['Клиенты', '/clients'],
    ]);
    expect(DIRECTORY_ITEMS.map((i) => [i.label, i.href])).toEqual([
      ['Сотрудники', '/staff'],
      ['Услуги', '/services'],
      ['Локации', '/locations'],
      ['Теги', '/tags'],
      ['Должности', '/positions'],
      // GH #850: cashboxes directory — single source, both menu surfaces.
      ['Кассы', '/cashboxes'],
      ['Сертификаты', '/certificates'],
      ['Витрина', '/shop'],
    ]);
    expect(PHOTO_ITEM).toMatchObject({ label: 'Фото', href: '/photos' });
    expect(AUDIT_ITEM).toMatchObject({ label: 'Журнал', href: '/audit' });
  });

  it('getMenuItems(true) returns the full admin lists', () => {
    const { nav, directories } = getMenuItems(true);
    expect(nav.map((i) => i.label)).toEqual(['Расписание', 'Записи', 'Клиенты']);
    expect(directories.map((i) => i.label)).toEqual([
      'Сотрудники', 'Услуги', 'Локации', 'Теги', 'Должности', 'Кассы', 'Сертификаты', 'Витрина',
    ]);
  });

  it('getMenuItems(false) returns the master lists — exactly two nav items (GH #809)', () => {
    const { nav, directories } = getMenuItems(false);
    // Owner decision 1: the master menu = «Расписание» + «Мои записи»
    // (the SAME /records route, role-dependent label in the shared helper).
    expect(nav.map((i) => [i.label, i.href])).toEqual([
      ['Расписание', '/schedule'],
      ['Мои записи', '/records'],
    ]);
    // «Услуги» and «Фото» leave the master menu — directories EMPTY.
    expect(directories).toEqual([]);
  });

  it('getSectionTitle resolves the route to the section label (longest match wins)', () => {
    expect(getSectionTitle('/schedule', true)).toBe('Расписание');
    expect(getSectionTitle('/clients', true)).toBe('Клиенты');
    expect(getSectionTitle('/clients/123', true)).toBe('Клиенты');
    expect(getSectionTitle('/staff', true)).toBe('Сотрудники');
    expect(getSectionTitle('/positions', true)).toBe('Должности');
    expect(getSectionTitle('/cashboxes', true)).toBe('Кассы');
    expect(getSectionTitle('/photos', true)).toBe('Фото');
    expect(getSectionTitle('/audit', true)).toBe('Журнал');
    expect(getSectionTitle('/settings', true)).toBe('');
    expect(getSectionTitle(null, true)).toBe('');
  });

  it('getSectionTitle is role-aware: master /records reads «Мои записи» (GH #809)', () => {
    expect(getSectionTitle('/records', false)).toBe('Мои записи');
    expect(getSectionTitle('/records', true)).toBe('Записи');
    // Master destinations outside the whitelist resolve to ''.
    expect(getSectionTitle('/clients', false)).toBe('');
  });
});

// ─── MobileHeader (GH #808) ────────────────────────────────────────────────

function renderHeader(props?: { action?: React.ReactNode }) {
  return render(<MobileHeader {...props} />);
}

// NOTE (GH #808): the header's `env(safe-area-inset-*)` paddings are NOT unit-
// asserted — jsdom's cssstyle parser silently drops `env()` declarations from
// the inline style, so there is nothing observable to assert (same scope as
// the Drawer tests). The paddings are verified by the visual-compliance pass.

describe('MobileHeader', () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue(mockAuthState('admin'));
    __resetNavigation('', '/schedule');
  });

  it('renders the shell header hidden from desktop via md:hidden, with the hamburger button', () => {
    renderHeader();
    const header = screen.getByTestId('mobile-header');
    expect(header).toHaveClass('md:hidden');
    const burger = screen.getByTestId('mobile-menu-btn');
    expect(burger).toHaveAttribute('aria-label', 'Открыть меню');
    expect(burger).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the section title of the current route and follows navigation', () => {
    renderHeader();
    expect(screen.getByTestId('mobile-header-title')).toHaveTextContent('Расписание');
    act(() => {
      __setPathname('/clients');
    });
    expect(screen.getByTestId('mobile-header-title')).toHaveTextContent('Клиенты');
  });

  it('opens the drawer on hamburger tap', () => {
    renderHeader();
    expect(screen.queryByTestId('mobile-drawer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    const panel = screen.getByTestId('mobile-drawer');
    expect(panel).toHaveAttribute('role', 'dialog');
    expect(panel).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('mobile-menu-btn')).toHaveAttribute('aria-expanded', 'true');
  });

  it('drawer lists the Menubar items: nav, directories, Фото, Журнал (admin)', () => {
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    const expectLink = (label: string, href: string) => {
      expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    };
    expectLink('Расписание', '/schedule');
    expectLink('Записи', '/records');
    expectLink('Клиенты', '/clients');
    expectLink('Сотрудники', '/staff');
    expectLink('Услуги', '/services');
    expectLink('Локации', '/locations');
    expectLink('Теги', '/tags');
    expectLink('Должности', '/positions');
    // GH #850: the cashboxes entry rides DIRECTORY_ITEMS — the drawer's
    // machine Visual-Compliance hint `a[href="/cashboxes"]` comes from here.
    expectLink('Кассы', '/cashboxes');
    expectLink('Фото', '/photos');
    expectLink('Журнал', '/audit');
  });

  it('drawer shows EXACTLY the master two items (GH #809 whitelist)', () => {
    mockUseAuth.mockReturnValue(mockAuthState('master'));
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    expect(screen.getByRole('link', { name: 'Расписание' })).toHaveAttribute('href', '/schedule');
    expect(screen.getByRole('link', { name: 'Мои записи' })).toHaveAttribute('href', '/records');
    // Everything else is gone — no directories header, no «Фото», no «Записи».
    expect(screen.queryByRole('link', { name: 'Записи' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Клиенты' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Сотрудники' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Услуги' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Кассы' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Фото' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Журнал' })).not.toBeInTheDocument();
    expect(screen.queryByText('Справочники')).not.toBeInTheDocument();
  });

  it('closes the drawer when an item is selected', () => {
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    expect(screen.getByTestId('mobile-drawer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Расписание' }));
    expect(screen.queryByTestId('mobile-drawer')).not.toBeInTheDocument();
  });

  it('renders the provided action slot (Task 5 wiring point)', () => {
    renderHeader({ action: <button type="button" data-testid="header-action">+</button> });
    expect(screen.getByTestId('header-action')).toBeInTheDocument();
  });

  it('renders nothing in the slot position when no action is provided', () => {
    renderHeader();
    expect(screen.queryByTestId('header-action')).not.toBeInTheDocument();
  });
});

describe('MobileHeader schedule actions', () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue(mockAuthState('admin'));
    __resetNavigation('', '/schedule');
  });

  it('provides a portal for schedule tools without a create button', () => {
    const { container } = renderHeader();
    expect(container.querySelector('#mobile-schedule-actions')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать занятие' })).not.toBeInTheDocument();
  });

  it('shows no schedule tools on records', () => {
    __resetNavigation('', '/records');
    const { container } = renderHeader();
    expect(container.querySelector('#mobile-schedule-actions')).not.toBeInTheDocument();
  });
});

describe('MobileHeader drawer — user plate and release tag (#845)', () => {
  beforeEach(() => {
    __resetNavigation('', '/schedule');
  });

  it('shows the staff card name and avatar initial in the drawer plate', () => {
    mockUseAuth.mockReturnValue({
      ...mockAuthState('admin'),
      card: { first_name: 'Ольга', last_name: 'Середа', avatar_url: null },
    } as unknown as ReturnType<typeof useAuth>);
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    expect(screen.getByTestId('mobile-user-plate')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-user-name')).toHaveTextContent('Ольга Середа');
    expect(screen.getByTestId('mobile-user-avatar')).toHaveTextContent('О');
  });

  it('logs out from the account row without opening personal data', () => {
    const auth = mockAuthState('admin');
    mockUseAuth.mockReturnValue(auth);
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('falls back to «Аноним» when the account has no card', () => {
    mockUseAuth.mockReturnValue({ ...mockAuthState('admin'), card: null } as unknown as ReturnType<typeof useAuth>);
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    expect(screen.getByTestId('mobile-user-name')).toHaveTextContent('Аноним');
  });

  it('shows the release tag at the bottom of the drawer', () => {
    mockUseAuth.mockReturnValue(mockAuthState('admin'));
    renderHeader();
    fireEvent.click(screen.getByTestId('mobile-menu-btn'));
    expect(screen.getByTestId('mobile-app-version')).toHaveTextContent(/^memo /);
  });
});
