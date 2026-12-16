'use client';

import { useEffect, useState } from 'react';

// #808: THE single content-branching point between desktop and mobile
// schedule markup (spec docs/specs/2026-12-15-mobile-admin-pwa-design.md
// §«Точка перелома и механизм переключения»): Tailwind `md` (768px) —
// below it views render the mobile layouts, above — desktop unchanged.
// The two markups must never coexist in the DOM, so branching is a JS
// condition on this one hook, not CSS visibility.
//
// SSR/first render defaults to DESKTOP (isMobile=false, isReady=false);
// isReady flips true once the media query has been evaluated on the
// client, letting mobile views suppress the desktop grid for the one
// frame before the real value lands on a phone.

export const MOBILE_QUERY = '(min-width: 768px)';

export interface IsMobileState {
  /** true below Tailwind md (<768px); desktop default before resolution. */
  isMobile: boolean;
  /** true once the media query has been evaluated on the client. */
  isReady: boolean;
}

export function useIsMobile(): IsMobileState {
  const [state, setState] = useState<IsMobileState>({ isMobile: false, isReady: false });

  useEffect(() => {
    // SSR/edge or a matchMedia-less environment: keep the desktop default.
    if (typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(MOBILE_QUERY);
    const update = () => setState({ isMobile: !mql.matches, isReady: true });
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  return state;
}
