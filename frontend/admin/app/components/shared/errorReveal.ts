'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// GH #839 — reveal the first errored field after a failed save.
//
// The DOM anchor is `[aria-invalid="true"]`: every keyed-error form marks its
// errored control (or the field wrapper, for composite widgets), so the FIRST
// match in DOM order is always the first errored field in form order — no
// per-form key→id mapping. The helper scrolls the field into view inside the
// modal's scroll container and plays a short shake so the eye catches it.

const SHAKE_CLASS = 'shake-error';
const SHAKE_MS = 500; // > the 400ms CSS animation; removes the class even if animationend is missed

/** Per-element cleanup timer: a repeated reveal restarts the animation and
 *  the old timer must not strip the fresh class mid-shake. */
const shakeTimers = new WeakMap<HTMLElement, number>();

export function revealFirstInvalid(container: HTMLElement | null): void {
  if (!container) return;
  const el = container.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!el) return;
  // Optional call (Combobox precedent): jsdom has no scrollIntoView.
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });

  el.classList.remove(SHAKE_CLASS);
  void el.offsetWidth; // force reflow so a running animation restarts
  el.classList.add(SHAKE_CLASS);

  window.clearTimeout(shakeTimers.get(el));
  shakeTimers.set(
    el,
    window.setTimeout(() => {
      el.classList.remove(SHAKE_CLASS);
      shakeTimers.delete(el);
    }, SHAKE_MS),
  );
}

/**
 * Wire-once helper for keyed-error forms: attach `ref` to the dialog root
 * element and call `revealAfterSubmit()` right after a failed `validate()`.
 * The reveal runs in an effect AFTER the state update commits — the
 * `aria-invalid` attributes do not exist in the DOM at validate() time.
 */
export function useErrorReveal() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pulse, setPulse] = useState(0);
  const revealAfterSubmit = useCallback(() => setPulse((p) => p + 1), []);
  useEffect(() => {
    if (pulse > 0) revealFirstInvalid(ref.current);
  }, [pulse]);
  return { ref, revealAfterSubmit };
}
