'use client';

import { useEffect, useRef } from 'react';

const THRESHOLD = 8;        // px before the dominant axis is decided
const MOMENTUM_STOP = 0.02; // px/ms — momentum loop stops below this speed
const FRICTION = 0.94;      // velocity decay per 16ms frame
const SETTLE_MS = 160;      // column snap settle animation length

/**
 * Manual two-axis touch pan for the mobile week grid (#808 acceptance,
 * round 4-ter). touch-action: none — the browser never pans the grid
 * natively; this hook drives scrollLeft/scrollTop from touchmove with an
 * axis lock (the first THRESHOLD px decide the dominant axis), light
 * momentum after release and a settle onto the nearest column on the
 * horizontal axis.
 *
 * Why manual: a JS freeze during a native pan is ignored (programmatic
 * writes lose to the active gesture), and per-axis touch-action routing
 * between nested scrollers is unreliable on iOS Safari (the pan-y outer
 * behind a pan-x inner scrolls nothing on the phone). With touch-action:
 * none there is no native gesture to compete with, so the engine behaves
 * identically on iOS Safari and Chrome. Wheel/trackpad stays native.
 *
 * getSnapUnit: px width of one snap column (0 disables the settle).
 * Returns the ref to attach to the scroller element.
 */
export function useTouchPanScroll(getSnapUnit: () => number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const getSnapUnitRef = useRef(getSnapUnit);
  getSnapUnitRef.current = getSnapUnit;

  useEffect(() => {
    // The scroller mounts LATER than this effect (the week view renders a
    // loading branch until the schedule data arrives), so attach lazily: a
    // light poll re-checks the ref until the element exists. Re-attaching
    // on element swaps is covered by the same poll.
    let attachedEl: HTMLDivElement | null = null;
    let detach: (() => void) | null = null;

    let axis: 'none' | 'x' | 'y' = 'none';
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let lastT = 0;
    let vx = 0; // px/ms, exponential moving average
    let vy = 0;
    let momentum = 0;
    let settle = 0;

    const stopAnimations = () => {
      if (momentum) {
        cancelAnimationFrame(momentum);
        momentum = 0;
      }
      if (settle) {
        cancelAnimationFrame(settle);
        settle = 0;
      }
    };

    const maxLeft = () => (attachedEl ? attachedEl.scrollWidth - attachedEl.clientWidth : 0);
    const maxTop = () => (attachedEl ? attachedEl.scrollHeight - attachedEl.clientHeight : 0);

    // Settle scrollLeft onto the nearest snap unit (short ease-out).
    const settleX = () => {
      if (!attachedEl) return;
      const unit = getSnapUnitRef.current();
      if (unit <= 0) return;
      const el = attachedEl;
      const target = Math.max(0, Math.min(maxLeft(), Math.round(el.scrollLeft / unit) * unit));
      const from = el.scrollLeft;
      const delta = target - from;
      if (Math.abs(delta) < 1) return;
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / SETTLE_MS);
        el.scrollLeft = from + delta * (1 - Math.pow(1 - p, 3));
        if (p < 1) settle = requestAnimationFrame(step);
        else settle = 0;
      };
      settle = requestAnimationFrame(step);
    };

    const onTouchStart = (e: TouchEvent) => {
      stopAnimations();
      const t = e.touches[0];
      axis = 'none';
      startX = lastX = t.clientX;
      startY = lastY = t.clientY;
      lastT = performance.now();
      vx = 0;
      vy = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      // touch-action: none — we own this gesture entirely.
      e.preventDefault();
      if (!attachedEl) return;
      const el = attachedEl;
      const t = e.touches[0];
      const now = performance.now();
      const dt = Math.max(1, now - lastT);
      const dx = lastX - t.clientX;
      const dy = lastY - t.clientY;
      lastX = t.clientX;
      lastY = t.clientY;
      lastT = now;
      if (axis === 'none') {
        const dxTotal = lastX - startX;
        const dyTotal = lastY - startY;
        if (Math.max(Math.abs(dxTotal), Math.abs(dyTotal)) < THRESHOLD) return;
        axis = Math.abs(dxTotal) > Math.abs(dyTotal) ? 'x' : 'y';
        vx = 0;
        vy = 0;
      }
      if (axis === 'x') {
        el.scrollLeft = Math.max(0, Math.min(maxLeft(), el.scrollLeft + dx));
        vx = 0.8 * vx + 0.2 * (dx / dt);
      } else {
        el.scrollTop = Math.max(0, Math.min(maxTop(), el.scrollTop + dy));
        vy = 0.8 * vy + 0.2 * (dy / dt);
      }
    };

    const onTouchEnd = () => {
      if (!attachedEl) return;
      const el = attachedEl;
      if (axis === 'x') {
        if (Math.abs(vx) > MOMENTUM_STOP) {
          const step = () => {
            el.scrollLeft = Math.max(0, Math.min(maxLeft(), el.scrollLeft + vx * 16));
            vx *= FRICTION;
            if (Math.abs(vx) > MOMENTUM_STOP) momentum = requestAnimationFrame(step);
            else {
              momentum = 0;
              settleX();
            }
          };
          momentum = requestAnimationFrame(step);
        } else {
          settleX();
        }
      } else if (axis === 'y' && Math.abs(vy) > MOMENTUM_STOP) {
        const step = () => {
          el.scrollTop = Math.max(0, Math.min(maxTop(), el.scrollTop + vy * 16));
          vy *= FRICTION;
          if (Math.abs(vy) > MOMENTUM_STOP) momentum = requestAnimationFrame(step);
          else momentum = 0;
        };
        momentum = requestAnimationFrame(step);
      }
    };

    const attach = (el: HTMLDivElement) => {
      el.addEventListener('touchstart', onTouchStart, { passive: true });
      el.addEventListener('touchmove', onTouchMove, { passive: false });
      el.addEventListener('touchend', onTouchEnd, { passive: true });
      el.addEventListener('touchcancel', onTouchEnd, { passive: true });
      detach = () => {
        el.removeEventListener('touchstart', onTouchStart);
        el.removeEventListener('touchmove', onTouchMove);
        el.removeEventListener('touchend', onTouchEnd);
        el.removeEventListener('touchcancel', onTouchEnd);
      };
    };

    const poll = setInterval(() => {
      const el = ref.current;
      if (el && el !== attachedEl) {
        if (detach) detach();
        attach(el);
        attachedEl = el;
      }
    }, 200);
    return () => {
      clearInterval(poll);
      stopAnimations();
      if (detach) detach();
    };
  }, []);

  return ref;
}
