'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

/** System contextmenu where available; short fallback for touch browsers that
 * do not dispatch it. A moving or released finger must never open the form. */
export const MOBILE_LONG_PRESS_MS = 500;
export const MOBILE_LONG_PRESS_SLOP = 8;

interface Press<T> {
  timer: ReturnType<typeof setTimeout> | null;
  pointerId: number;
  x: number;
  y: number;
  payload: T;
  fired: boolean;
}

export function useMobileLongPress<T>(activate: (payload: T) => void) {
  const active = useRef<Press<T> | null>(null);
  const lastFiredAt = useRef(-Infinity);
  const activateRef = useRef(activate);
  activateRef.current = activate;

  const cancel = useCallback(() => {
    if (active.current?.timer) clearTimeout(active.current.timer);
    active.current = null;
  }, []);
  const fire = useCallback(() => {
    const press = active.current;
    if (!press || press.fired) return;
    if (press.timer) clearTimeout(press.timer);
    press.timer = null;
    press.fired = true;
    lastFiredAt.current = performance.now();
    activateRef.current(press.payload);
  }, []);
  const start = useCallback((e: PointerEvent<HTMLElement>, payload: T) => {
    if (e.button > 0 || e.isPrimary === false) return;
    cancel();
    const press: Press<T> = {
      timer: null, pointerId: e.pointerId, x: e.clientX, y: e.clientY, payload, fired: false,
    };
    active.current = press;
    press.timer = setTimeout(fire, MOBILE_LONG_PRESS_MS);
  }, [cancel, fire]);

  const move = useCallback((e: PointerEvent<HTMLElement>) => {
    const press = active.current;
    if (!press || press.fired || press.pointerId !== e.pointerId) return;
    if (Math.abs(e.clientX - press.x) > MOBILE_LONG_PRESS_SLOP ||
      Math.abs(e.clientY - press.y) > MOBILE_LONG_PRESS_SLOP) cancel();
  }, [cancel]);

  const contextMenu = useCallback((e: MouseEvent<HTMLElement>) => {
    // Never simulate an independent right-click/keyboard action; use the
    // browser's contextmenu only for an active, still primary press.
    if (!active.current) {
      // Some engines send contextmenu after pointerup. Suppress the
      // menu of a press already handled by our fallback.
      if (performance.now() - lastFiredAt.current < 800) e.preventDefault();
      return;
    }
    e.preventDefault();
    fire();
  }, [fire]);

  useEffect(() => cancel, [cancel]);
  return { start, move, cancel, contextMenu };
}
