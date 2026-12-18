import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

// The (main) group's AuthGate — the enforcement point of the master route
// whitelist (GH #809). Exported from the layout for these tests.
import { AuthGate } from '../layout';

vi.mock('next/navigation', async () => await import('../../../__tests__/helpers/nextNavigationMock'));
import { __resetNavigation, __setPathname } from '../../../__tests__/helpers/nextNavigationMock';

// GH #247 §4.5 repo pattern: mock the context module, not the provider.
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));
import { useAuth } from '@/contexts/AuthContext';

const mockUseAuth = vi.mocked(useAuth);

/** Matches AuthContextType minus the fields AuthGate doesn't read. */
function mockAuthState(role: string | null) {
  return {
    user: role === null ? null : { id: 'u-1', phone: '+79990000001', role, master_id: null, email: null },
    permissions: ['*'],
    master: null,
    status: 'authenticated',
    login: vi.fn(),
    logout: vi.fn(),
    can: vi.fn(() => true),
  } as unknown as ReturnType<typeof useAuth>;
}

/** Renders the gate with a probe child — probe visible ⇔ the guard passed. */
function renderGate() {
  return render(
    <AuthGate>
      <div data-testid="page-probe">ok</div>
    </AuthGate>,
  );
}

describe('MainLayout guard — master route whitelist (GH #809)', () => {
  beforeEach(() => {
    __resetNavigation('', '/schedule');
  });

  it('admin passes on any route (no behavior change — spec: admin is untouched)', () => {
    mockUseAuth.mockReturnValue(mockAuthState('admin'));
    for (const path of ['/schedule', '/clients', '/services', '/photos', '/audit']) {
      __resetNavigation('', path);
      const { unmount } = renderGate();
      expect(screen.getByTestId('page-probe')).toBeInTheDocument();
      unmount();
    }
  });

  it('master passes on the whitelist routes and their sub-paths', () => {
    mockUseAuth.mockReturnValue(mockAuthState('master'));
    for (const path of ['/schedule', '/schedule?view=day', '/records', '/records/x']) {
      __resetNavigation('', path);
      const { unmount } = renderGate();
      expect(screen.getByTestId('page-probe')).toBeInTheDocument();
      unmount();
    }
  });

  it('master deep-linking a former admin-only section gets «Нет доступа»', () => {
    mockUseAuth.mockReturnValue(mockAuthState('master'));
    for (const path of ['/clients', '/services', '/photos', '/staff', '/audit']) {
      __resetNavigation('', path);
      const { unmount } = renderGate();
      expect(screen.getByTestId('no-access')).toBeInTheDocument();
      expect(screen.queryByTestId('page-probe')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('master deep-linking a directory screen gets «Нет доступа» (whitelist, not blacklist)', () => {
    mockUseAuth.mockReturnValue(mockAuthState('master'));
    // The blacklist-era gap: /locations, /tags, /positions were NOT in
    // ADMIN_ONLY_SECTIONS' menu filter — the whitelist closes EVERY route
    // outside /schedule and /records.
    for (const path of ['/locations', '/tags', '/positions']) {
      __resetNavigation('', path);
      const { unmount } = renderGate();
      expect(screen.getByTestId('no-access')).toBeInTheDocument();
      unmount();
    }
  });

  it('guest renders nothing (redirect effect owns the transition)', () => {
    mockUseAuth.mockReturnValue({
      ...mockAuthState(null),
      status: 'guest',
    } as unknown as ReturnType<typeof useAuth>);
    renderGate();
    expect(screen.queryByTestId('page-probe')).not.toBeInTheDocument();
    expect(screen.queryByTestId('no-access')).not.toBeInTheDocument();
  });
});
