import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useIsMobile, MOBILE_QUERY } from './useIsMobile';

// #808: useIsMobile is THE single content-branching point between the
// desktop and mobile schedule markup (spec docs/specs/
// 2026-12-15-mobile-admin-pwa-design.md §«Точка перелома»): Tailwind md
// (768px), SSR/first render = desktop, subscription to later flips,
// listener cleanup on unmount.

type ChangeListener = (event: { matches: boolean }) => void;

interface ControlledMql {
  setMatches(next: boolean): void;
  listenerCount(): number;
}

/**
 * Replace window.matchMedia (the setup.ts desktop-default stub) with a
 * controllable one: tests drive `setMatches` to simulate viewport flips
 * and assert listener registration/cleanup.
 */
function installControlledMatchMedia(initialMatches: boolean): ControlledMql {
  const listeners = new Set<ChangeListener>();
  let matches = initialMatches;
  const mql = {
    get matches() {
      return matches;
    },
    media: MOBILE_QUERY,
    onchange: null,
    addEventListener: (_type: string, cb: ChangeListener) => {
      listeners.add(cb);
    },
    removeEventListener: (_type: string, cb: ChangeListener) => {
      listeners.delete(cb);
    },
    addListener: (_cb: ChangeListener) => {},
    removeListener: (_cb: ChangeListener) => {},
    dispatchEvent: () => false,
  };
  window.matchMedia = vi.fn(() => mql as unknown as MediaQueryList);
  return {
    setMatches(next: boolean) {
      matches = next;
      listeners.forEach((cb) => cb({ matches: next }));
    },
    listenerCount: () => listeners.size,
  };
}

beforeEach(() => {
  // Restore the setup.ts desktop-default stub between tests.
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes('min-width') ? window.innerWidth >= 768 : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
});

describe('useIsMobile', () => {
  it('evaluates the Tailwind md query (min-width: 768px)', () => {
    const spy = vi.fn(() =>
      ({
        matches: true,
        media: MOBILE_QUERY,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
    );
    window.matchMedia = spy;
    renderHook(() => useIsMobile());
    expect(spy).toHaveBeenCalledWith(MOBILE_QUERY);
    expect(MOBILE_QUERY).toBe('(min-width: 768px)');
  });

  it('desktop viewport (matches) → isMobile false, isReady true', () => {
    installControlledMatchMedia(true);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toEqual({ isMobile: false, isReady: true });
  });

  it('mobile viewport (no match) → isMobile true, isReady true', () => {
    installControlledMatchMedia(false);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toEqual({ isMobile: true, isReady: true });
  });

  it('flips isMobile on a matchMedia change event (viewport crossing md)', () => {
    const mql = installControlledMatchMedia(true);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current.isMobile).toBe(false);

    act(() => mql.setMatches(false));
    expect(result.current).toEqual({ isMobile: true, isReady: true });

    act(() => mql.setMatches(true));
    expect(result.current).toEqual({ isMobile: false, isReady: true });
  });

  it('removes the change listener on unmount', () => {
    const mql = installControlledMatchMedia(true);
    const { unmount } = renderHook(() => useIsMobile());
    expect(mql.listenerCount()).toBe(1);
    unmount();
    expect(mql.listenerCount()).toBe(0);
  });

  it('missing matchMedia (SSR/no-stub environment) → desktop default, never ready, no throw', () => {
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toEqual({ isMobile: false, isReady: false });
  });
});
