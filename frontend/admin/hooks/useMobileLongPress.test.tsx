import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOBILE_LONG_PRESS_MS, useMobileLongPress } from './useMobileLongPress';

function Target({ activate }: { activate: (value: string) => void }) {
  const press = useMobileLongPress(activate);
  return <div data-testid="target"
    onPointerDown={(e) => press.start(e, 'pressed')}
    onPointerMove={press.move}
    onPointerUp={press.cancel}
    onPointerCancel={press.cancel}
    onContextMenu={press.contextMenu} />;
}
const pointer = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 10, clientY: 10 };

afterEach(() => vi.useRealTimers());
describe('mobile long press recognizer', () => {
  it('native contextmenu activates immediately and cancels fallback', () => {
    vi.useFakeTimers();
    const activate = vi.fn();
    render(<Target activate={activate} />);
    const target = screen.getByTestId('target');
    fireEvent.pointerDown(target, pointer);
    act(() => vi.advanceTimersByTime(250));
    fireEvent.contextMenu(target);
    expect(activate).toHaveBeenCalledWith('pressed');
    act(() => vi.advanceTimersByTime(MOBILE_LONG_PRESS_MS));
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('fallback activates on 500ms, not before, and contextmenu does not repeat it', () => {
    vi.useFakeTimers();
    const activate = vi.fn();
    render(<Target activate={activate} />);
    const target = screen.getByTestId('target');
    fireEvent.pointerDown(target, pointer);
    act(() => vi.advanceTimersByTime(MOBILE_LONG_PRESS_MS - 1));
    expect(activate).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    fireEvent.contextMenu(target);
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('movement or early release prevent activation', () => {
    vi.useFakeTimers();
    const activate = vi.fn();
    render(<Target activate={activate} />);
    const target = screen.getByTestId('target');
    fireEvent.pointerDown(target, pointer);
    fireEvent.pointerMove(target, { ...pointer, clientX: 30 });
    act(() => vi.advanceTimersByTime(600));
    fireEvent.pointerDown(target, pointer);
    fireEvent.pointerUp(target, pointer);
    act(() => vi.advanceTimersByTime(600));
    expect(activate).not.toHaveBeenCalled();
  });
});
