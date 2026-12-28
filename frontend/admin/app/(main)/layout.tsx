'use client';

import React from 'react';
import { Menubar } from '../components/layout/Menubar';
import { MobileHeader } from '../components/layout/MobileHeader';
import { useUI } from '@/contexts/UIContext';
import { ErrorBoundary } from '../components/error';
// GH #809: the guard lives in its OWN module — Next.js validates the layout
// module's exports (default + framework fields only), an extra export here
// would fail the production build's type check.
import { AuthGate } from './AuthGate';

function MainShell({ children }: { children: React.ReactNode }) {
  const { sidebarCollapsed } = useUI();

  // On phones, the last row of nested scrollers must stay above the browser
  // chrome and home indicator, including when the browser toolbar expands.
  return (
    <div className="flex h-screen overflow-hidden max-md:pb-[env(safe-area-inset-bottom,0px)] supports-[height:100dvh]:max-md:h-[100dvh]">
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
        {/* GH #854: page-content scroll wrapper. The column itself must not
            scroll — that would carry the mobile header away with the page;
            the wrapper is the single scroll container, header and sidebar
            stay fixed. */}
        <div data-testid="center-scroll" className="flex-1 min-h-0 overflow-y-auto">
          {children}
        </div>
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
