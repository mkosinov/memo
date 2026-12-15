import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// GH #478: the RTL default waitFor budget is 1s; under CPU load a full
// fork-pool run starves react-query settle + heavy first renders past it
// (the Menubar mini-calendar family) → load-correlated flakes. 5s covers
// the suite; green paths still exit on first success. Absence-waits whose
// short window IS the assertion pass an explicit `timeout` (canon:
// vitest-playwright-patterns §2).
configure({ asyncUtilTimeout: 5000 });

// jsdom's matchMedia always reports `matches: false`, which would flip every
// breakpoint-dependent component into its mobile branch in component tests —
// the canon is DESKTOP (SSR/first-render default, #808). Evaluate min/max-width
// queries against jsdom's innerWidth (1024 = desktop); change events never
// fire from jsdom. Tests that exercise breakpoint flips override
// window.matchMedia with a controllable stub locally
// (see hooks/useIsMobile.test.ts).
//
// Guard: part of the suite runs in the NODE environment
// (globalSetup.diagnostic / sqlite-exec / warmup-routes) where `window` does
// not exist — an unguarded defineProperty killed those files at collection.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      let matches = false;
      const minWidth = query.match(/^\(min-width:\s*(\d+)px\)$/);
      const maxWidth = query.match(/^\(max-width:\s*(\d+)px\)$/);
      if (minWidth) matches = window.innerWidth >= Number(minWidth[1]);
      else if (maxWidth) matches = window.innerWidth <= Number(maxWidth[1]);
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    },
  });
}
