import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React, { useState } from 'react';
import { revealFirstInvalid, useErrorReveal } from '../app/components/shared/errorReveal';

// GH #839 — the scroll-to-error + shake helper. jsdom has no scrollIntoView
// (the helper calls it optionally, Combobox precedent), so the unit tests
// stub it on the prototype to assert the call and the shake class lifecycle.

const scrollMock = vi.fn();

beforeEach(() => {
  scrollMock.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrollMock,
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runAllTimers(); // let pending shake timers settle before teardown
  vi.useRealTimers();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
  vi.restoreAllMocks();
});

describe('revealFirstInvalid', () => {
  it('scrolls to the FIRST [aria-invalid=true] and shakes it', () => {
    const { container } = render(
      <div>
        <input data-testid="first" aria-invalid="true" />
        <input data-testid="second" aria-invalid="true" />
        <input data-testid="clean" />
      </div>,
    );

    revealFirstInvalid(container);

    const first = screen.getByTestId('first');
    expect(scrollMock).toHaveBeenCalledTimes(1);
    expect(scrollMock).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(first).toHaveClass('shake-error');
    expect(screen.getByTestId('second')).not.toHaveClass('shake-error');
    expect(screen.getByTestId('clean')).not.toHaveClass('shake-error');
  });

  it('no invalid element → no scroll, no shake', () => {
    const { container } = render(
      <div>
        <input data-testid="clean" />
      </div>,
    );

    revealFirstInvalid(container);

    expect(scrollMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('clean')).not.toHaveClass('shake-error');
  });

  it('null container is a no-op', () => {
    expect(() => revealFirstInvalid(null)).not.toThrow();
    expect(scrollMock).not.toHaveBeenCalled();
  });

  it('shake class is removed after the cleanup timer', () => {
    const { container } = render(<input aria-invalid="true" data-testid="field" />);
    revealFirstInvalid(container);

    expect(screen.getByTestId('field')).toHaveClass('shake-error');
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('field')).not.toHaveClass('shake-error');
  });

  it('a repeated reveal restarts the shake (class stays through the old timer)', () => {
    const { container } = render(<input aria-invalid="true" data-testid="field" />);
    revealFirstInvalid(container);

    act(() => {
      vi.advanceTimersByTime(300); // old timer (500ms) NOT elapsed yet
    });
    revealFirstInvalid(container); // re-submit with the same errors

    act(() => {
      vi.advanceTimersByTime(300); // old cleanup point (600 total) — passed
    });
    // the SECOND timer (from the re-reveal) keeps the class
    expect(screen.getByTestId('field')).toHaveClass('shake-error');
    act(() => {
      vi.advanceTimersByTime(300); // second cleanup at ~600ms after re-reveal
    });
    expect(screen.getByTestId('field')).not.toHaveClass('shake-error');
  });
});

describe('useErrorReveal wiring', () => {
  /** Minimal form harness shaped like the dictionary modals. */
  function Harness({ valid }: { valid: boolean }) {
    const { ref, revealAfterSubmit } = useErrorReveal();
    return (
      <div ref={ref}>
        <input data-testid="field" aria-invalid={valid ? undefined : true} />
        <button
          type="button"
          data-testid="save"
          onClick={() => {
            if (!valid) revealAfterSubmit();
          }}
        >
          save
        </button>
      </div>
    );
  }

  it('failed submit shakes the field (reveal deferred to the post-commit effect)', () => {
    render(<Harness valid={false} />);
    fireEvent.click(screen.getByTestId('save'));
    expect(screen.getByTestId('field')).toHaveClass('shake-error');
  });

  it('the pulse starts at 0 — mount alone never shakes', () => {
    render(<Harness valid={false} />);
    expect(screen.getByTestId('field')).not.toHaveClass('shake-error');
    expect(scrollMock).not.toHaveBeenCalled();
  });

  it('valid submit (no reveal call) → no shake', () => {
    function CleanHarness() {
      const { ref } = useErrorReveal();
      const [saved, setSaved] = useState(false);
      return (
        <div ref={ref}>
          <input data-testid="field" />
          <button type="button" data-testid="save" onClick={() => setSaved(true)}>
            save
          </button>
          {saved && <span data-testid="done">done</span>}
        </div>
      );
    }
    render(<CleanHarness />);
    fireEvent.click(screen.getByTestId('save'));
    expect(screen.getByTestId('done')).toBeInTheDocument();
    expect(screen.getByTestId('field')).not.toHaveClass('shake-error');
  });
});
