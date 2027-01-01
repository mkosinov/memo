'use client';

import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogOut, Menu, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { getMenuItems, getSectionTitle, MY_PAYROLL_ITEM, PAYROLL_ITEM, PAYROLL_RUNS_ITEM, PHOTO_ITEM, AUDIT_ITEM, NOTIFICATIONS_ITEM } from './Menubar';
import { Drawer } from '../shared/drawer/Drawer';
import Image from 'next/image';
import { toAvatarSrc } from '@/lib/avatar';
import { MobileCreateButton } from '../schedule/MobileCreateButton';
import { MyDataModal } from '../modal/MyDataModal';

/**
 * #808: mobile shell header for the whole `(main)` group — hamburger + current
 * section title, rendered on every page BELOW the Tailwind `md` breakpoint
 * (`md:hidden` on the header; the desktop tree stays untouched — the shell
 * switches by CSS classes only, both markups live in the DOM).
 *
 * The hamburger opens the shared Drawer whose items are the SAME lists the
 * desktop sidebar renders (Menubar exports are the single source; GH #263
 * role filtering preserved). Selecting an item closes the drawer and
 * navigates via the same next/link targets as the sidebar.
 *
 * Safe areas: inner paddings respect `env(safe-area-inset-top/left/right)`
 * (works together with `viewportFit: 'cover'` from the PWA design).
 */

export interface MobileHeaderProps {
  /**
   * Optional right-side action override. By default the slot self-fills with
   * the schedule page's record-creation «+» button (GH #808 Task 5) —
   * MobileCreateButton is route-gated and renders nothing off /schedule.
   */
  action?: ReactNode;
}

/** Drawer row — same visual grammar as the sidebar links. */
function DrawerLink({
  href,
  label,
  icon: Icon,
  active,
}: {
  href: string;
  label: string;
  icon?: LucideIcon;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors duration-150
        ${active ? 'bg-brand text-white font-medium' : 'text-white/70 hover:bg-white/5 hover:text-white'}`}
    >
      {Icon && (
        <Icon size={18} strokeWidth={2} className={active ? 'text-white' : 'text-white/60'} />
      )}
      <span>{label}</span>
    </Link>
  );
}

export function MobileHeader({ action }: MobileHeaderProps) {
  const pathname = usePathname();
  const { user, card, logout } = useAuth();
  // Plate in the drawer = the desktop UserMenu plate (#845): avatar or initial,
  // first + last name; «Аноним» only when the account has no card.
  const fullName = card ? `${card.first_name} ${card.last_name}`.trim() : '';
  const plateName = fullName || 'Аноним';
  const plateAvatar = card?.avatar_url ?? null;
  const [drawerOpen, setDrawerOpen] = useState(false);

  const isAdmin = user?.role === 'admin';
  const { nav, directories } = useMemo(() => getMenuItems(isAdmin), [isAdmin]);
  // GH #809: the section title is role-aware — the master's /records row
  // resolves to «Мои записи».
  const title = getSectionTitle(pathname, isAdmin);

  // Same active rule as the desktop sidebar (Menubar.isActive).
  const isActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  };

  const closeDrawer = () => setDrawerOpen(false);
  // «Мои данные» (#845 US-4): the phone has no user menu, so the drawer carries
  // the entry. The modal is rendered OUTSIDE the sticky header (its stacking
  // context would otherwise trap the overlay below the topbar).
  const [myDataOpen, setMyDataOpen] = useState(false);
  const openMyData = () => {
    closeDrawer();
    setMyDataOpen(true);
  };

  return (
    <>
    <header
      data-testid="mobile-header"
      className="sticky top-0 z-[var(--z-topbar)] flex items-center gap-2 text-white md:hidden"
      style={{
        backgroundColor: 'var(--sidebar-bg)',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
    >
      <button
        type="button"
        data-testid="mobile-menu-btn"
        onClick={() => setDrawerOpen(true)}
        aria-label="Открыть меню"
        aria-expanded={drawerOpen}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-white/90 hover:text-white transition-colors"
      >
        <Menu size={22} strokeWidth={2} />
      </button>

      <div data-testid="mobile-header-title" className="min-w-0 flex-1 truncate text-sm font-semibold">
        {title}
      </div>

      {/* GH #808 Task 5: the slot self-fills with the schedule «+» entry
          (route-gated inside MobileCreateButton — null off /schedule); an
          explicit `action` still wins. */}
      {action ?? <MobileCreateButton />}

      {/* The Drawer portals itself to document.body when open (modal-tier
          z-index must win from the root stacking context — a page-level
          sticky bar would paint across an in-header overlay). Desktop is
          still untouched by construction: the only trigger (hamburger) lives
          in this `md:hidden` header, so the drawer can never open at md+. */}
      <Drawer open={drawerOpen} onClose={closeDrawer} ariaLabel="Навигация">
        <nav aria-label="Разделы" className="px-3 py-3">
          {[...nav, ...(!isAdmin && card ? [MY_PAYROLL_ITEM] : [])].map((item) => (
            <DrawerLink
              key={item.label}
              href={item.href}
              label={item.label}
              icon={item.Icon}
              active={isActive(item.href)}
            />
          ))}
        </nav>

        {directories.length > 0 && (
          <>
            <div className="border-t border-white/10 mx-3" />

            <div className="px-3 py-3">
              <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-white/40">
                Справочники
              </div>
              {directories.map((item) => (
                <DrawerLink
                  key={item.label}
                  href={item.href}
                  label={item.label}
                  active={isActive(item.href)}
                />
              ))}
            </div>
          </>
        )}

        {isAdmin && (
          <>
            <div className="border-t border-white/10 mx-3" />

            <nav aria-label="Ещё" className="px-3 py-3">
              <details className="px-3 py-2 text-white/70">
                <summary>Финансы</summary>
                <details className="ml-3 py-1"><summary>Расчёт зарплат</summary>
                  <DrawerLink href={PAYROLL_RUNS_ITEM.href} label={PAYROLL_RUNS_ITEM.label} active={isActive(PAYROLL_RUNS_ITEM.href)} />
                  <DrawerLink href={PAYROLL_ITEM.href} label={PAYROLL_ITEM.label} active={isActive(PAYROLL_ITEM.href)} />
                </details>
              </details>
              <div data-testid="nav-notifications">
                <DrawerLink
                  href={NOTIFICATIONS_ITEM.href}
                  label={NOTIFICATIONS_ITEM.label}
                  icon={NOTIFICATIONS_ITEM.Icon}
                  active={isActive(NOTIFICATIONS_ITEM.href)}
                />
              </div>
              <DrawerLink
                href={AUDIT_ITEM.href}
                label={AUDIT_ITEM.label}
                icon={AUDIT_ITEM.Icon}
                active={isActive(AUDIT_ITEM.href)}
              />
              <DrawerLink
                href={PHOTO_ITEM.href}
                label={PHOTO_ITEM.label}
                icon={PHOTO_ITEM.Icon}
                active={isActive(PHOTO_ITEM.href)}
              />
            </nav>
          </>
        )}

        <div className="border-t border-white/10 mx-3" />
        <div data-testid="mobile-user-plate" className="flex items-center gap-2 px-3 py-3">
          <button
            type="button"
            data-testid="mobile-mydata-btn"
            aria-label={`Мои данные: ${plateName}`}
            onClick={openMyData}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-white/5"
          >
            {plateAvatar ? (
              <Image
                data-testid="mobile-user-avatar"
                src={toAvatarSrc(plateAvatar)}
                alt=""
                width={36}
                height={36}
                className="w-9 h-9 rounded-full object-cover flex-shrink-0"
              />
            ) : (
              <div
                data-testid="mobile-user-avatar"
                className="w-9 h-9 rounded-full bg-brand-light flex items-center justify-center text-sm text-white font-medium flex-shrink-0"
              >
                {plateName.charAt(0).toUpperCase()}
              </div>
            )}
            <span data-testid="mobile-user-name" className="text-sm text-white/90 truncate">
              {plateName}
            </span>
          </button>
          <button
            type="button"
            aria-label="Выйти"
            onClick={() => {
              closeDrawer();
              void logout();
            }}
            className="grid size-11 shrink-0 place-items-center rounded-lg text-white/90 hover:bg-white/5"
          >
            <LogOut size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Release tag — the same source as the desktop sidebar footer (Menubar). */}
        <div className="px-4 pb-4">
          <span data-testid="mobile-app-version" className="text-[10px] text-white/30">
            memo {process.env.NEXT_PUBLIC_APP_VERSION || 'dev'}
          </span>
        </div>
      </Drawer>
    </header>
      {myDataOpen && <MyDataModal onClose={() => setMyDataOpen(false)} />}
    </>
  );
}
