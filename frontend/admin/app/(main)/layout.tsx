'use client';

import React from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { Menubar, MASTER_ALLOWED_PATHS } from '../components/layout/Menubar';
import { MobileHeader } from '../components/layout/MobileHeader';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { ErrorBoundary, NoAccessScreen } from '../components/error';

/**
 * GH #809: the master's route GUARD switched from the admin-only blacklist
 * (GH #263 T9) to the master WHITELIST (single source in Menubar): a master
 * deep-linking anything outside the whitelist gets the NoAccessScreen.
 * Sub-paths match too, so e.g. /records/… stays allowed. Login and password
 * setup live OUTSIDE the (main) group (the /login page) — the gate never
 * sees them. Admin passes untouched (role !== 'master').
 */
function isMasterAllowedPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return (MASTER_ALLOWED_PATHS as readonly string[]).some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

// Exported for the MainLayoutGuard unit tests (app/(main)/__tests__/
// layout.test.tsx) — the guard is the whitelist's enforcement point; the
// default render tree stays MainLayout-only.
export function AuthGate({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // Client-side guard (GH #247 spec §4.4 — no middleware: the session cookie
  // is opaque and cannot be verified at the edge). loading → spinner shell;
  // guest → /login with the current location in returnTo; content is withheld
  // in both cases so nothing flashes before the redirect lands.
  React.useEffect(() => {
    if (status === 'guest') {
      const current = `${window.location.pathname}${window.location.search}`;
      router.replace(`/login?returnTo=${encodeURIComponent(current)}`);
    }
  }, [status, router]);

  // GH #263 T9 → GH #809: role guard — a master deep-linking a route outside
  // the master whitelist gets the NoAccessScreen instead of children.
  // Deliberately NO redirect: the URL stays, so refresh lands in the same
  // place. Admin (role !== 'master') always passes.
  if (status === 'authenticated' && user?.role === 'master' && !isMasterAllowedPath(pathname)) {
    return <NoAccessScreen />;
  }

  if (status === 'loading') {
    return (
      <div
        data-testid="auth-loading"
        className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: 'var(--bg)' }}
      >
        <div
          className="w-8 h-8 rounded-full animate-spin"
          style={{
            border: '3px solid var(--line)',
            borderTopColor: 'var(--brand)',
          }}
        />
      </div>
    );
  }

  if (status === 'guest') {
    return null;
  }

  return <>{children}</>;
}

function MainShell({ children }: { children: React.ReactNode }) {
  const { sidebarCollapsed } = useUI();

  return (
    <div className="flex h-screen overflow-hidden">
      <Menubar />
      <div
        data-testid="center-content"
        className="flex-1 flex flex-col min-w-0 transition-all duration-300 max-md:!ml-0"
        style={{
          marginLeft: sidebarCollapsed
            ? 'var(--sidebar-collapsed-w)'
            : 'var(--sidebar-w)',
        }}
      >
        {/* GH #808: mobile shell header — `md:hidden` keeps the desktop tree
            pixel-identical; below md it replaces the hidden sidebar, and the
            `max-md:!ml-0` class zeroes the inline sidebar offset. */}
        <MobileHeader />
        {children}
      </div>
    </div>
  );
}

export default function MainLayout({ children }: { children: React.ReactNode }) {
  return (
    <ErrorBoundary>
      <AuthGate>
        <MainShell>{children}</MainShell>
      </AuthGate>
    </ErrorBoundary>
  );
}
