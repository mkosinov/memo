import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    login: vi.fn(),
    logout: vi.fn(),
    setUnauthorizedHandler: vi.fn(),
  };
});

// MainLayoutGuard pattern: static navigation stubs over the real URL.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from '@/contexts/AuthContext';
import { UIProvider } from '@/contexts/UIContext';
import MainLayout from '../app/(main)/layout';

const mockUseAuth = vi.mocked(useAuth);

/** Authenticated admin — the shell renders in its full desktop shape. */
function mockAdmin() {
  return {
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
    permissions: ['*'],
    card: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
  } as unknown as ReturnType<typeof useAuth>;
}

function renderShell(children: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UIProvider>
        <MainLayout>{children}</MainLayout>
      </UIProvider>
    </QueryClientProvider>,
  );
}

// ─── GH #808: shell composition ────────────────────────────────────────────
// Desktop (≥md) stays exactly as it was: Menubar sidebar + center-content
// offset by the sidebar width via the inline marginLeft. The mobile shell
// (header + below-md hiding) is added ALONGSIDE via CSS classes only — both
// markups live in the DOM, the breakpoint logic is pure CSS.

describe('(main) shell — desktop structure pin (GH #808)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/schedule');
    mockUseAuth.mockReturnValue(mockAdmin());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the Menubar sidebar and the center-content sidebar offset', () => {
    renderShell(<div>PAGE CONTENT</div>);
    expect(screen.getByTestId('menubar')).toBeInTheDocument();
    const center = screen.getByTestId('center-content');
    expect(center).toBeInTheDocument();
    expect(center).toHaveStyle({ marginLeft: 'var(--sidebar-w)' });
    expect(screen.getByText('PAGE CONTENT')).toBeInTheDocument();
  });

  it('collapse toggles the offset to the collapsed width (unchanged mechanism)', () => {
    renderShell(<div>PAGE CONTENT</div>);
    fireEvent.click(screen.getByRole('button', { name: /Свернуть/i }));
    expect(screen.getByTestId('center-content')).toHaveStyle({
      marginLeft: 'var(--sidebar-collapsed-w)',
    });
  });

  it('wraps page content in a scroll container below the mobile header (GH #854)', () => {
    renderShell(<div>PAGE CONTENT</div>);
    const wrapper = screen.getByTestId('center-scroll');
    expect(wrapper).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto');
    expect(within(wrapper).getByText('PAGE CONTENT')).toBeInTheDocument();
    // The header stays OUTSIDE the wrapper: page scrolling must not carry it away.
    expect(within(wrapper).queryByTestId('mobile-header')).toBeNull();
    expect(within(screen.getByTestId('center-content')).getByTestId('mobile-header')).toBeInTheDocument();
  });
});

describe('(main) shell — mobile shell presence (GH #808)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/schedule');
    mockUseAuth.mockReturnValue(mockAdmin());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders MobileHeader in the shell, CSS-hidden at ≥md (md:hidden)', () => {
    renderShell(<div>PAGE CONTENT</div>);
    const header = screen.getByTestId('mobile-header');
    expect(header).toHaveClass('md:hidden');
    expect(screen.getByTestId('mobile-menu-btn')).toBeInTheDocument();
  });

  it('hides the sidebar below md (max-md:hidden on the Menubar aside)', () => {
    renderShell(<div>PAGE CONTENT</div>);
    expect(screen.getByTestId('menubar')).toHaveClass('max-md:hidden');
  });

  it('zeroes the content offset below md (max-md:!ml-0 overriding the inline style)', () => {
    renderShell(<div>PAGE CONTENT</div>);
    const center = screen.getByTestId('center-content');
    expect(center).toHaveClass('max-md:!ml-0');
    // The desktop inline offset stays intact alongside the CSS override.
    expect(center).toHaveStyle({ marginLeft: 'var(--sidebar-w)' });
  });
});
