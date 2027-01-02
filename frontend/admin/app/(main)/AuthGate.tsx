'use client';

import React from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { MASTER_ALLOWED_PATHS } from '../components/layout/Menubar';
import { useAuth } from '@/contexts/AuthContext';
import { NoAccessScreen } from '../components/error';
import { currentAdminRoute } from '@/lib/adminNavigation';

/**
 * GH #809: the master's route GUARD switched from the admin-only blacklist
 * (GH #263 T9) to the master WHITELIST (single source in Menubar): a master
 * deep-linking anything outside the whitelist gets the NoAccessScreen.
 * Sub-paths match too, so e.g. /records/… stays allowed. Login and password
 * setup live OUTSIDE the (main) group (the /login page) — the gate never
 * sees them. Admin passes untouched (role !== 'master').
 *
 * Own module — Next.js validates the layout module's exports (default +
 * framework fields only), so an extra export living IN layout.tsx would
 * fail the production build's type check.
 */
function isMasterAllowedPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return (MASTER_ALLOWED_PATHS as readonly string[]).some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

// Exported for the MainLayoutGuard unit tests (app/(main)/__tests__/
// MainLayoutGuard.test.tsx) — the guard is the whitelist's enforcement
// point; the default render tree stays MainLayout-only.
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
      const current = currentAdminRoute();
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
