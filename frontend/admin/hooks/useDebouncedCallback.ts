'use client';

import { useCallback, useEffect, useRef } from 'react';

// GH #840: shared debounce for table search inputs (300 мс — the records /
// clients precedent). Extracted from ClientsFilters' local copy so the
// services filters bar uses the same mechanics instead of a fourth variant.

/**
 * Delay-carrying callback: each call resets the timer, only the LAST value
 * reaches `callback` `delay` ms after the last keystroke. `cancel()` drops a
 * pending send (external change / reset); the cleanup effect cancels on
 * unmount — no setState-after-unmount from an armed timer (GH #216).
 */
export function useDebouncedCallback(
  callback: (value: string) => void,
  delay: number,
): { debounced: (value: string) => void; cancel: () => void } {
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const debounced = useCallback(
    (value: string) => {
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = setTimeout(() => {
        callback(value);
        timeoutRef.current = null; // fired id must not linger
      }, delay);
    },
    [callback, delay],
  );

  const cancel = useCallback(() => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  return { debounced, cancel };
}
