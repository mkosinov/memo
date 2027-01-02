import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTouchPanScroll } from './useTouchPanScroll';

function Scroller({ next }: { next: (direction: 'previous' | 'next') => void }) {
  const ref = useTouchPanScroll(() => 100, next);
  return <div ref={ref} data-testid="scroller" />;
}
function touch(el: HTMLElement, type: string, x: number, y = 10) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : [{clientX: x, clientY: y}] });
  el.dispatchEvent(event);
}
function setup(next: (direction: 'previous' | 'next') => void) {
  vi.useFakeTimers();
  render(<Scroller next={next} />);
  const el = screen.getByTestId('scroller');
  Object.defineProperties(el, { scrollWidth: { value: 700 }, clientWidth: { value: 200 },
    scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  act(() => vi.advanceTimersByTime(200));
  return el;
}
afterEach(() => vi.useRealTimers());
describe('edge swipe', () => {
  it('requires a separate strong outward swipe started at the right boundary', () => {
    const next = vi.fn(); const el = setup(next);
    el.scrollLeft = 430;
    touch(el, 'touchstart', 180); touch(el, 'touchmove', 30); touch(el, 'touchend', 30);
    expect(next).not.toHaveBeenCalled();
    el.scrollLeft = 500;
    touch(el, 'touchstart', 180); touch(el, 'touchmove', 80); touch(el, 'touchend', 80);
    expect(next).toHaveBeenCalledExactlyOnceWith('next');
  });
  it('left-boundary swipe opens previous week; short or vertical gesture does not', () => {
    const next = vi.fn(); const el = setup(next);
    touch(el, 'touchstart', 40); touch(el, 'touchmove', 70); touch(el, 'touchend', 70);
    touch(el, 'touchstart', 40, 10); touch(el, 'touchmove', 50, 130); touch(el, 'touchend', 50);
    expect(next).not.toHaveBeenCalled();
    touch(el, 'touchstart', 40); touch(el, 'touchmove', 140); touch(el, 'touchend', 140);
    expect(next).toHaveBeenCalledExactlyOnceWith('previous');
  });
  it('cancelled touch does not change weeks', () => {
    const next = vi.fn(); const el = setup(next);
    touch(el, 'touchstart', 40); touch(el, 'touchmove', 140); touch(el, 'touchcancel', 140);
    expect(next).not.toHaveBeenCalled();
  });
});
