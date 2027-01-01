'use client';

import React, { Suspense, useEffect, useMemo, useCallback, useState, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Calendar,
  Clipboard,
  Users,
  Palette,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  History,
  Bell,
  Image as ImageIcon,
} from 'lucide-react';
import { useUI } from '@/contexts/UIContext';
import { useMasters } from '@/hooks/useMasters';
import { useAuth } from '@/contexts/AuthContext';
import { DAYS, DAYS_FULL, MONTHS, MONTHS_GENITIVE, formatDate, isSameDay } from '@/lib/utils';
import { getMonday, toISODate } from '@/lib/datetime';
import { MonthYearPicker } from '../shared/MonthYearPicker';
import { UserMenu } from './UserMenu';

// ─── Icons ─────────────────────────────────────────────────────────────────
// GH #143: hand-written SVGs replaced by lucide-react (D3–D6). Sizing contract
// for sidebar icons: size={18} strokeWidth={2}; inline chevrons carry their own
// size (12 for the mini-calendar arrows, 12 for the sidebar collapse edge-tab).

/** Thin wrapper over lucide ChevronRight — rotates 90° when the section is expanded. */
function ChevronIcon({ className, expanded }: { className?: string; expanded: boolean }) {
  return (
    <ChevronRight
      size={12}
      strokeWidth={2}
      className={`transition-transform duration-200 ${expanded ? 'rotate-90' : ''} ${className ?? ''}`}
    />
  );
}

// GH #262 §5.1: SunIcon/MoonIcon moved into UserMenu — the theme slider now
// lives in the user popup, not in the sidebar bottom row.

// ─── Navigation Items ─────────────────────────────────────────────────────

/**
 * GH #808: the nav list is EXPORTED — the mobile drawer (MobileHeader) renders
 * the same items from this single source; no duplicated item arrays.
 */
export const NAV_ITEMS = [
  { label: 'Расписание', Icon: Calendar, href: '/schedule' },
  { label: 'Записи', Icon: Clipboard, href: '/records' },
  { label: 'Клиенты', Icon: Users, href: '/clients' },
] as const;

export const PAYROLL_RUNS_ITEM = { label: 'Реестр расчётов', href: '/payroll/runs', Icon: BookOpen } as const;
export const MY_PAYROLL_ITEM = { ...PAYROLL_RUNS_ITEM, label: 'Мои расчёты зарплаты' } as const;

/**
 * GH #809: the master's nav — EXACTLY two items (owner decision 1: a
 * separate records screen won over the in-card list). The records row
 * keeps the /records route (the same page, master variant) with the
 * role-dependent label «Мои записи»; the label lives HERE in the shared
 * helper, not in the consumers — no duplicate item arrays.
 */
export const MASTER_NAV_ITEMS = [
  { label: 'Расписание', Icon: Calendar, href: '/schedule' },
  { label: 'Мои записи', Icon: Clipboard, href: '/records' },
] as const;

/**
 * GH #809: the master's route whitelist — single source for BOTH the menu
 * (above) and the (main)/layout access guard, which SWITCHED from the
 * admin-only blacklist (GH #263 T9) to this explicit list: a master
 * deep-linking anything outside /schedule and /records gets the
 * NoAccessScreen. Login and password setup live OUTSIDE the (main) group
 * (the /login page) — the gate never sees them.
 *
 * '/' is in the list: it is the post-login landing (the login page's
 * router.replace('/')), and (main)/page.tsx redirects it to /schedule on
 * the server. The layout guard runs on the CLIENT pathname BEFORE that
 * child redirect can fire — without the entry the master's first screen
 * after a UI login was «Нет доступа к разделу» (e2e: login-phone-field,
 * cabinet, auth-roles).
 */
export const MASTER_ALLOWED_PATHS = ['/', '/schedule', '/records', MY_PAYROLL_ITEM.href] as const;

/** GH #808: exported for the mobile drawer — single source, see NAV_ITEMS. */
export const DIRECTORY_ITEMS = [
  // GH #266: «Сотрудники» — the staff directory screen (/staff). Placed in
  // «Справочники» per the user's 2026-09-10 decision. NOTE: this is NOT the
  // «Мастера» legend below — that one (colored dots, non-link) is the schedule
  // legend and is unchanged (D2).
  { label: 'Сотрудники', href: '/staff' },
  { label: 'Услуги', href: '/services' },
  { label: 'Локации', href: '/locations' },
  { label: 'Теги', href: '/tags' },
  // GH #266 T9: the positions dictionary (salary-side; D4).
  { label: 'Должности', href: '/positions' },
  // GH #850: the cashboxes directory + operation ledger (/cashboxes).
  // Single-source: the desktop sidebar AND the mobile drawer render this list,
  // so `a[href="/cashboxes"]` exists on both surfaces.
  { label: 'Кассы', href: '/cashboxes' },
  { label: 'Сертификаты', href: '/certificates' },
  { label: 'Витрина', href: '/shop' },
] as const;

/**
 * GH #808: role-filtered menu lists — the ONE implementation shared by the
 * desktop sidebar (below) and the mobile drawer (MobileHeader). GH #809
 * switched the master branch from the admin-only blacklist to the explicit
 * master list: nav = exactly two items («Мои записи» label), directories
 * EMPTY («Услуги» and «Фото» leave the master menu — spec).
 */
export function getMenuItems(isAdmin: boolean) {
  return {
    nav: isAdmin ? NAV_ITEMS : MASTER_NAV_ITEMS,
    directories: isAdmin ? DIRECTORY_ITEMS : [],
  };
}

/** GH #808: exported for the mobile drawer — single source, see NAV_ITEMS. */
export const PAYROLL_ITEM = { label: 'Правила расчёта', href: '/payroll/rules' } as const;
export const PHOTO_ITEM = { label: 'Фото', Icon: ImageIcon, href: '/photos' } as const;

// GH #344 §7: «Журнал» — standalone admin-only item placed AFTER the
// «Справочники» collapsible. Like PHOTO_ITEM it is a const single link.
/** GH #808: exported for the mobile drawer — single source, see NAV_ITEMS. */
export const AUDIT_ITEM = { label: 'Журнал', Icon: History, href: '/audit' } as const;
export const NOTIFICATIONS_ITEM = { label: 'Уведомления', Icon: Bell, href: '/notifications/deliveries' } as const;

/**
 * GH #808: mobile header section title — resolve the current route against
 * the ROLE's sidebar destinations (nav, directories, standalone items).
 * GH #809: role-aware — the master's /records row is labelled «Мои записи»
 * (the same route, master variant). Longest matching href wins, so
 * /clients/123 → «Клиенты». Unknown route → '' (the header keeps its
 * hamburger; only the label is empty).
 */
export function getSectionTitle(pathname: string | null, isAdmin: boolean): string {
  if (!pathname) return '';
  const { nav, directories } = getMenuItems(isAdmin);
  const items = [...nav, ...directories, ...(isAdmin ? [PHOTO_ITEM, AUDIT_ITEM, NOTIFICATIONS_ITEM, PAYROLL_ITEM, PAYROLL_RUNS_ITEM] : [MY_PAYROLL_ITEM])];
  let best: (typeof items)[number] | null = null;
  for (const item of items) {
    if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
      if (!best || item.href.length > best.href.length) best = item;
    }
  }
  return best?.label ?? '';
}

// ─── MiniCalendar ─────────────────────────────────────────────────────────
// #138 T4 (spec §2.3): the calendar is a NAVIGATOR + period indicator, not an
// owner of the period. It reads the CURRENT page's period via useSearchParams
// (under Suspense — the layout tree has no data-bearing ancestor) and
// navigates by pushing /schedule?view=&date=. Month paging/picker is local
// display state, re-synced to the page's period on EVERY navigation.

interface MiniCalendarProps {
  collapsed: boolean;
}

const MINI_VIEW_MODES = ['week', 'day'] as const;
type MiniViewMode = (typeof MINI_VIEW_MODES)[number];

/** Strict `YYYY-MM-DD` AND a real calendar date (mirrors useScheduleView). */
function parseDateParam(raw: string | null): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  // Reject rollovers like 2026-02-31 (Date would silently land in March)
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return null;
  }
  return date;
}

/** Today's local midnight. */
function todayMidnight(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** The period of the CURRENT page, as the mini calendar mirrors it. */
type CalendarPeriod =
  | { kind: 'schedule'; view: MiniViewMode; date: Date }
  | { kind: 'range'; from: Date; to: Date }
  | { kind: 'neutral'; today: Date };

function readPagePeriod(pathname: string, params: URLSearchParams): CalendarPeriod {
  const today = todayMidnight();
  if (pathname === '/schedule') {
    const rawView = params.get('view');
    const view: MiniViewMode =
      rawView !== null && (MINI_VIEW_MODES as readonly string[]).includes(rawView)
        ? (rawView as MiniViewMode)
        : 'week';
    return { kind: 'schedule', view, date: parseDateParam(params.get('date')) ?? today };
  }
  if (pathname === '/records') {
    const from = parseDateParam(params.get('from'));
    const to = parseDateParam(params.get('to'));
    // Red range ONLY for an explicit valid pair (from ≤ to) — the default
    // current-week records period stays uncoloured (spec §2.3).
    if (from && to && from.getTime() <= to.getTime()) {
      return { kind: 'range', from, to };
    }
  }
  return { kind: 'neutral', today };
}

function MiniCalendar({ collapsed }: MiniCalendarProps) {
  // useSearchParams in a layout-level client component requires a Suspense
  // boundary for prerendering; fallback null keeps the sidebar shape stable.
  return (
    <Suspense fallback={null}>
      {!collapsed && <MiniCalendarContent />}
    </Suspense>
  );
}

function MiniCalendarContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const today = todayMidnight();
  const period = useMemo(
    () => readPagePeriod(pathname, searchParams),
    [pathname, searchParams],
  );

  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const monthButtonRef = useRef<HTMLButtonElement>(null);
  const [pickerTop, setPickerTop] = useState(0);

  // Displayed month = local state; re-synced to the page's period on EVERY
  // navigation (e.g. /records?from=… shows the ?from month; a day click on
  // /schedule shows the ?date month). Month arrows/picker write NO URL.
  const [monthAnchor, setMonthAnchor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  const searchKey = searchParams.toString();
  useEffect(() => {
    const p = readPagePeriod(pathname, new URLSearchParams(searchKey));
    const anchor = p.kind === 'range' ? p.from : p.kind === 'schedule' ? p.date : p.today;
    setMonthAnchor(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  }, [pathname, searchKey]);

  // Navigation: day click → week view of that day; double-click → day view.
  // Pushing an identical URL creates no history entry (native router).
  const pushSchedule = useCallback(
    (view: MiniViewMode, date: Date) => {
      router.push(`/schedule?view=${view}&date=${toISODate(date)}`);
    },
    [router],
  );

  const handleDayClick = useCallback((day: Date) => pushSchedule('week', day), [pushSchedule]);

  const handleDayDoubleClick = useCallback((day: Date) => pushSchedule('day', day), [pushSchedule]);

  const handleGoToToday = useCallback(() => {
    // Keep the current view when already on /schedule (incl. day mode — legacy
    // behaviour); from any other page land on the current week.
    const view = period.kind === 'schedule' ? period.view : 'week';
    pushSchedule(view, today);
  }, [period, pushSchedule, today]);

  const handlePrevMonth = useCallback(() => {
    setMonthAnchor(new Date(monthAnchor.getFullYear(), monthAnchor.getMonth() - 1, 1));
  }, [monthAnchor]);

  const handleNextMonth = useCallback(() => {
    setMonthAnchor(new Date(monthAnchor.getFullYear(), monthAnchor.getMonth() + 1, 1));
  }, [monthAnchor]);

  const calendarDays = useMemo(() => {
    const year = monthAnchor.getFullYear();
    const month = monthAnchor.getMonth();
    const firstDayOfMonth = new Date(year, month, 1);
    const lastDayOfMonth = new Date(year, month + 1, 0);

    const startDate = getMonday(firstDayOfMonth);
    startDate.setDate(startDate.getDate() - 7);

    // End = Monday of the week containing lastDayOfMonth + 13 days (2 full weeks)
    // This ensures at least one full week (Mon-Sun) after the month ends
    const endDate = getMonday(lastDayOfMonth);
    endDate.setDate(endDate.getDate() + 13);

    const days: Date[] = [];
    const current = new Date(startDate);
    while (current <= endDate) {
      days.push(new Date(current));
      current.setDate(current.getDate() + 1);
    }
    return days;
  }, [monthAnchor]);

  const weeks = useMemo(() => {
    const result: Date[][] = [];
    let week: Date[] = [];
    for (const day of calendarDays) {
      if (day.getDay() === 1 && week.length > 0) {
        result.push(week);
        week = [];
      }
      week.push(day);
    }
    if (week.length > 0) result.push(week);
    return result;
  }, [calendarDays]);

  // Week-row indicator: mirrors the page's period (schedule date / today).
  // Suppressed entirely in range mode — the red range replaces it.
  const indicatorMonday =
    period.kind === 'range' ? null : getMonday(period.kind === 'schedule' ? period.date : period.today);

  const isInIndicatorWeek = (date: Date) =>
    indicatorMonday !== null && getMonday(date).getTime() === indicatorMonday.getTime();

  const isCurrentMonth = (date: Date) =>
    date.getMonth() === monthAnchor.getMonth();

  const monthName = MONTHS[monthAnchor.getMonth()];

  return (
    <div className="px-3 py-2">
      {/* Today button — link style */}
      <button
        type="button"
        onClick={handleGoToToday}
        className="w-full text-xs text-white/70 hover:text-white hover:underline transition-colors whitespace-nowrap text-center mb-2"
      >
        Сегодня {today.getDate()} {MONTHS_GENITIVE[today.getMonth()]}, {DAYS_FULL[(today.getDay() + 6) % 7]}
      </button>

      {/* Month picker row: ← Month Year ▼ → */}
      <div className="flex items-center justify-between mb-2">
        <button
          type="button"
          onClick={handlePrevMonth}
          className="flex items-center justify-center w-6 h-6 rounded-md text-white/60 hover:bg-white/10 hover:text-white transition-colors"
          aria-label="Предыдущий месяц"
        >
          <ChevronLeft size={12} strokeWidth={2} />
        </button>

        <div className="relative">
          <button
            ref={monthButtonRef}
            type="button"
            onClick={() => {
              setShowMonthPicker(prev => {
                if (!prev && monthButtonRef.current) {
                  const rect = monthButtonRef.current.getBoundingClientRect();
                  setPickerTop(rect.bottom + 4);
                }
                return !prev;
              });
            }}
            className="flex items-center gap-1 text-xs font-semibold text-white/90 hover:text-white transition-colors"
          >
            {monthName} {monthAnchor.getFullYear()}
          </button>

          {showMonthPicker && (
            <MonthYearPicker
              selectedMonth={monthAnchor.getMonth()}
              selectedYear={monthAnchor.getFullYear()}
              onSelect={(month, year) => {
                // Local display state — paging/picker writes no URL (#138 §2.3)
                setMonthAnchor(new Date(year, month, 1));
                setShowMonthPicker(false);
              }}
              onClose={() => setShowMonthPicker(false)}
              triggerRef={monthButtonRef}
              style={{ top: `${pickerTop}px` }}
            />
          )}
        </div>

        <button
          type="button"
          onClick={handleNextMonth}
          className="flex items-center justify-center w-6 h-6 rounded-md text-white/60 hover:bg-white/10 hover:text-white transition-colors"
          aria-label="Следующий месяц"
        >
          <ChevronRight size={12} strokeWidth={2} />
        </button>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-7 gap-0 mb-1">
        {DAYS.map(d => (
          <div key={d} className="text-center text-[10px] text-white/40 font-medium py-0.5">
            {d}
          </div>
        ))}
      </div>

      {/* Calendar grid */}
      <div className="space-y-0.5">
        {weeks.map((week, wi) => {
          const weekIsActive = isInIndicatorWeek(week[0]);

          return (
            <div
              key={wi}
              className={`w-full grid grid-cols-7 gap-0 rounded-md py-0.5 transition-colors duration-150
                ${weekIsActive ? 'bg-brand/30' : ''}`}
            >
              {week.map((day, di) => {
                const isDayToday = isSameDay(day, today);
                const inWeek = isInIndicatorWeek(day);
                const inMonth = isCurrentMonth(day);

                // Day-level brand highlight (existing inline toggle):
                // day view → the single selected day; week view → every day
                // of the active week. Range mode replaces it with red.
                const isDayHighlighted =
                  period.kind === 'schedule' &&
                  (period.view === 'day' ? isSameDay(day, period.date) : isInIndicatorWeek(day));

                // /records with a valid explicit ?from&to → red range tint,
                // CLIPPED to the visible month (spec §2.3 «срез видимого
                // месяца»): out-of-month ghost cells stay plain. Edges carry
                // distinct rounding ("[5 6 7]" — start/end read).
                const dayKey = toISODate(day);
                const isRangeStart =
                  inMonth && period.kind === 'range' && dayKey === toISODate(period.from);
                const isRangeEnd =
                  inMonth && period.kind === 'range' && dayKey === toISODate(period.to);
                const inRange =
                  inMonth &&
                  period.kind === 'range' &&
                  dayKey >= toISODate(period.from) &&
                  dayKey <= toISODate(period.to);

                // Shape + background: circle for today/day-highlight, pill
                // edges for the range range start/end, plain tint for the middle.
                let shapeClass = 'rounded-full';
                let highlightBg = '';
                if (isRangeStart || isRangeEnd) {
                  shapeClass = `${isRangeStart ? 'rounded-l-full' : ''} ${isRangeEnd ? 'rounded-r-full' : ''}`;
                  highlightBg = 'bg-red-400/45';
                } else if (inRange) {
                  shapeClass = '';
                  highlightBg = 'bg-red-400/25';
                } else if (isDayToday) {
                  highlightBg = 'bg-brand text-white';
                } else if (isDayHighlighted) {
                  highlightBg = 'bg-brand/40 text-white';
                }

                return (
                  <button
                    key={di}
                    type="button"
                    onClick={() => handleDayClick(day)}
                    onDoubleClick={() => handleDayDoubleClick(day)}
                    className="flex items-center justify-center hover:bg-white/5 transition-colors"
                    aria-label={formatDate(day)}
                  >
                    <span
                      className={`relative flex items-center justify-center w-5 h-5 text-[11px] ${shapeClass}
                        ${!inMonth ? 'text-white/20' : isDayToday ? 'text-white font-bold' : inWeek ? 'text-white/90' : 'text-white/50'}
                        ${highlightBg}
                      `}
                    >
                      {day.getDate()}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Menubar ──────────────────────────────────────────────────────────────

export function Menubar() {
  const { data: masters = [] } = useMasters();
  const { sidebarCollapsed, toggleSidebar } = useUI();
  const { status, user, card } = useAuth();
  const pathname = usePathname();
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  // GH #263 T9: masters lose the admin-only destinations (nav + directories)
  // and the «Мастера» collapsible; admins see everything (no diff).
  // GH #808: the filter lives in getMenuItems — shared with the mobile drawer.
  const isAdmin = user?.role === 'admin';
  const { nav: navItems, directories: directoryItems } = useMemo(
    () => getMenuItems(isAdmin),
    [isAdmin],
  );

  // #138 T4: the view-mode/selected-day mirror state (event-driven) and the
  // NavigationContext period wiring are gone — MiniCalendar reads the page
  // period from searchParams itself.

  const toggleMenu = useCallback((menu: string) => {
    setOpenMenu(prev => prev === menu ? null : menu);
  }, []);

  const isActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  };

  return (
    <aside
      data-testid="menubar"
      className={`fixed left-0 top-0 h-full bg-sidebar z-[var(--z-sidebar)] transition-all duration-200 flex flex-col max-md:hidden`}
      style={{
        width: sidebarCollapsed ? 'var(--sidebar-collapsed-w)' : 'var(--sidebar-w)',
        backgroundColor: 'var(--sidebar-bg)',
      }}
    >
      {/* ── Logo Section ── */}
      <div className={`flex items-center ${sidebarCollapsed ? 'justify-center' : ''} p-6 border-b border-white/10`}>
        {/* GH #301: next/image with intrinsic 400×55 (actual PNG size) — the
            CSS keeps governing the rendered box (collapsed: 24px wide, else
            max-height 32px), width/height only fix the aspect-ratio for CLS.
            GH #673: the prod bake sets basePath=/admin, and prod images run
            unoptimized (relative API URL) — next/image does NOT auto-prefix
            src with basePath there, so the prefix is explicit. Dev leaves the
            var unset: the URL stays /logo-white.png. */}
        <Image
          src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/logo-white.png`}
          alt="Colour Mountains"
          width={400}
          height={55}
          className={`flex-shrink-0 object-contain ${sidebarCollapsed ? 'w-6 h-auto' : 'max-h-8 w-auto'}`}
        />
      </div>

      {/* ── Scrollable Content ── */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        {/* MiniCalendar */}
        <MiniCalendar collapsed={sidebarCollapsed} />

        {!sidebarCollapsed && <div className="border-t border-white/10 mx-3" />}

        {/* Navigation */}
        <nav className={`py-2 ${sidebarCollapsed ? 'px-1' : 'px-2'}`}>
          {/* Regular nav items */}
          {[...navItems, ...(!isAdmin && card ? [MY_PAYROLL_ITEM] : [])].map(item => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.label}
                href={item.href}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150
                  ${active
                    ? 'bg-brand text-white font-medium'
                    : 'text-white/60 hover:bg-white/5 hover:text-white/90'
                  }
                  ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
                aria-label={item.label}
                title={sidebarCollapsed ? item.label : undefined}
              >
                <item.Icon size={18} strokeWidth={2} className={active ? 'text-white' : 'text-white/60'} />
                {!sidebarCollapsed && <span>{item.label}</span>}
              </Link>
            );
          })}

          {/* Мастера — collapsible (admin-only: GH #263 T9) */}
          {isAdmin && (
            <button
              onClick={() => toggleMenu('masters')}
              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150
                text-white/60 hover:bg-white/5 hover:text-white/90
                ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
              aria-label="Мастера"
              aria-expanded={openMenu === 'masters'}
              title={sidebarCollapsed ? 'Мастера' : undefined}
            >
              <Palette size={18} strokeWidth={2} className="text-white/60" />
              {!sidebarCollapsed && (
                <>
                  <span className="flex-1 text-left">Мастера</span>
                  <ChevronIcon expanded={openMenu === 'masters'} className="text-white/40" />
                </>
              )}
            </button>
          )}
          {isAdmin && openMenu === 'masters' && !sidebarCollapsed && (
            <div className="ml-4 mt-0.5 mb-1 space-y-0.5">
              {masters.map(master => (
                <div
                  key={master.id}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-md"
                >
                  <div
                    className="w-2 h-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: master.color }}
                  />
                  <span className="text-xs text-white/70 truncate">
                    {master.name}
                  </span>
                </div>
              ))}
            </div>
          )}

          {isAdmin && <button onClick={() => toggleMenu('finance')}
            aria-label="Финансы" aria-expanded={openMenu === 'finance'}
            className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-white/60 hover:bg-white/5 ${sidebarCollapsed ? 'justify-center px-1' : ''}`}>
            <BookOpen size={18} />
            {!sidebarCollapsed && <><span className="flex-1 text-left">Финансы</span><ChevronIcon expanded={openMenu === 'finance'} /></>}
          </button>}
          {isAdmin && openMenu === 'finance' && !sidebarCollapsed && <div className="ml-4 space-y-1">
            <details className="text-xs text-white/60 px-3 py-1.5" open={pathname.startsWith('/payroll') || undefined}>
              <summary className="cursor-pointer">Расчёт зарплат</summary>
              <Link href={PAYROLL_RUNS_ITEM.href} className={`block ml-3 py-1.5 ${isActive(PAYROLL_RUNS_ITEM.href) ? 'text-white' : ''}`}>{PAYROLL_RUNS_ITEM.label}</Link>
              <Link href={PAYROLL_ITEM.href} className={`block ml-3 py-1.5 ${isActive(PAYROLL_ITEM.href) ? 'text-white' : ''}`}>{PAYROLL_ITEM.label}</Link>
            </details>
          </div>}

          {/* Справочники — collapsible (GH #809: admin-only — the master's
              menu is exactly two items, the directories leave it) */}
          {isAdmin && (
            <button
              onClick={() => toggleMenu('directories')}
              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150
                text-white/60 hover:bg-white/5 hover:text-white/90
                ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
              aria-label="Справочники"
              aria-expanded={openMenu === 'directories'}
              title={sidebarCollapsed ? 'Справочники' : undefined}
            >
              <BookOpen size={18} strokeWidth={2} className="text-white/60" />
              {!sidebarCollapsed && (
                <>
                  <span className="flex-1 text-left">Справочники</span>
                  <ChevronIcon expanded={openMenu === 'directories'} className="text-white/40" />
                </>
              )}
            </button>
          )}
          {isAdmin && openMenu === 'directories' && !sidebarCollapsed && (
            <div className="ml-4 mt-0.5 mb-1 space-y-0.5">
              {directoryItems.map(item => {
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.label}
                    href={item.href}
                    className={`flex items-center gap-2 px-3 py-1.5 text-xs rounded-md transition-colors
                      ${active
                        ? 'text-white bg-white/10 font-medium'
                        : 'text-white/60 hover:text-white/90 hover:bg-white/5'
                      }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          )}

          {/* Журнал — standalone (GH #344 §7, admin-only, after Справочников) */}
          {isAdmin && (
            <Link
              data-testid="nav-notifications"
              href={NOTIFICATIONS_ITEM.href}
              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150 ${isActive(NOTIFICATIONS_ITEM.href) ? 'bg-brand text-white font-medium' : 'text-white/60 hover:bg-white/5 hover:text-white/90'} ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
              aria-label={NOTIFICATIONS_ITEM.label}
              title={sidebarCollapsed ? NOTIFICATIONS_ITEM.label : undefined}
            >
              <Bell size={18} strokeWidth={2} />
              {!sidebarCollapsed && <span>{NOTIFICATIONS_ITEM.label}</span>}
            </Link>
          )}
          {isAdmin && (
            <Link
              data-testid="nav-notification-templates"
              href="/notifications/templates"
              className={`w-full flex items-center rounded-lg px-3 py-2 text-sm ${isActive('/notifications/templates') ? 'bg-brand text-white font-medium' : 'text-white/60 hover:text-white/90'} ${sidebarCollapsed ? 'justify-center px-1' : 'pl-10'}`}
              aria-label="Шаблоны уведомлений"
              title={sidebarCollapsed ? 'Шаблоны уведомлений' : undefined}
            >
              {sidebarCollapsed ? 'Ш' : 'Шаблоны'}
            </Link>
          )}
          {isAdmin && (
            (() => {
              const active = isActive(AUDIT_ITEM.href);
              return (
                <Link
                  href={AUDIT_ITEM.href}
                  className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150
                    ${active
                    ? 'bg-brand text-white font-medium'
                    : 'text-white/60 hover:bg-white/5 hover:text-white/90'
                  }
                    ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
                  aria-label={AUDIT_ITEM.label}
                  title={sidebarCollapsed ? AUDIT_ITEM.label : undefined}
                >
                  <History size={18} strokeWidth={2} className={active ? 'text-white' : 'text-white/60'} />
                  {!sidebarCollapsed && <span>{AUDIT_ITEM.label}</span>}
                </Link>
              );
            })()
          )}

          {/* Фото — standalone (GH #809: admin-only — leaves the master's
              menu together with the directories) */}
          {isAdmin && (() => {
            const active = isActive(PHOTO_ITEM.href);
            return (
              <Link
                href={PHOTO_ITEM.href}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150
                  ${active
                    ? 'bg-brand text-white font-medium'
                    : 'text-white/60 hover:bg-white/5 hover:text-white/90'
                  }
                  ${sidebarCollapsed ? 'justify-center px-1' : ''}`}
                aria-label={PHOTO_ITEM.label}
                title={sidebarCollapsed ? PHOTO_ITEM.label : undefined}
              >
                <ImageIcon size={18} strokeWidth={2} className={active ? 'text-white' : 'text-white/60'} />
                {!sidebarCollapsed && <span>{PHOTO_ITEM.label}</span>}
              </Link>
            );
          })()}
        </nav>

        {!sidebarCollapsed && <div className="border-t border-white/10 mx-3" />}

        {/* Master Legend — removed, duplicates Masters submenu */}
      </div>

      {/* ── Bottom Section ── */}
      <div className="border-t border-white/10">
        {/* User plate → UserMenu popup (GH #262 §5.1). Collapsed sidebar:
            avatar-only circular trigger (was hidden entirely before). */}
        {status === 'authenticated' && <UserMenu collapsed={sidebarCollapsed} />}

        {/* Version at bottom: the release tag baked into the image at build
            time (deploy.yml passes the release tag as NEXT_PUBLIC_APP_VERSION,
            Dockerfile.admin inlines it via `next build`). Bare `next dev` has
            no value — the UI falls back to 'dev'. */}
        {!sidebarCollapsed && (
          <div className="px-3 pb-2">
            <span className="text-[10px] text-white/30">
              memo {process.env.NEXT_PUBLIC_APP_VERSION || 'dev'}
            </span>
          </div>
        )}
      </div>

      {/* Collapse — edge tab outside the panel (user decision 2026-10-07,
          playground fast-track): a small tab hugging the right edge, vertically
          centered. The aside is `fixed` and has no overflow clipping, so the
          tab may protrude beyond the panel edge. aria-labels preserved —
          Menubar tests and e2e (cabinet/navigation specs) click by name. */}
      <button
        onClick={toggleSidebar}
        className="absolute left-full top-1/2 -translate-y-1/2 flex h-12 w-4 items-center justify-center rounded-r-lg border border-l-0 border-white/10 text-white/60 hover:bg-white/5 hover:text-white/90 transition-colors"
        style={{ backgroundColor: 'var(--sidebar-bg)' }}
        aria-label={sidebarCollapsed ? 'Развернуть sidebar' : 'Свернуть sidebar'}
        title={sidebarCollapsed ? 'Развернуть' : 'Свернуть'}
      >
        <ChevronLeft
          size={12}
          strokeWidth={2}
          className={`transition-transform duration-200 ${sidebarCollapsed ? 'rotate-180' : ''}`}
        />
      </button>
    </aside>
  );
}
