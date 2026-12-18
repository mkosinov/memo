'use client';

import { useEffect, useRef, useState } from 'react';

interface StepperInputProps {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  id?: string;
  testId?: string;
  decrementLabel: string;
  incrementLabel: string;
}

/**
 * Numeric input with visible − / + buttons (#808, owner request 18.12):
 * the native number spinners are invisible on a phone, and clearing the
 * field snapped the value to 0 mid-edit («0» could not be deleted — the
 * same flaw existed on desktop, both used the raw number input).
 *
 * The field holds the RAW text while the user types: an empty field keeps
 * the last valid value (no snap-to-zero), and the value normalizes on blur
 * (empty or junk → the last valid value, out-of-range → clamped). The ±
 * buttons step the clamped value directly. min/max default to 1..99.
 */
export function StepperInput({ value, onChange, min = 1, max = 99, id, testId, decrementLabel, incrementLabel }: StepperInputProps) {
  const [raw, setRaw] = useState(String(value));
  const focused = useRef(false);

  // External value changes (reset, form prefill) repaint the field while
  // the user is not mid-edit.
  useEffect(() => {
    if (!focused.current) setRaw(String(value));
  }, [value]);

  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const apply = (next: number) => {
    setRaw(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div
      className="flex items-stretch rounded-lg border overflow-hidden max-md:min-h-11"
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--white)' }}
      data-testid={testId ? `${testId}-stepper` : undefined}
    >
      <button
        type="button"
        aria-label={decrementLabel}
        data-testid={testId ? `${testId}-decrement` : undefined}
        onClick={() => apply(clamp(value - 1))}
        disabled={value <= min}
        className="flex items-center justify-center w-11 shrink-0 text-lg font-medium select-none transition-colors hover:bg-surface disabled:opacity-40"
      >
        −
      </button>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        className="flex-1 min-w-0 text-center px-2 py-2 text-sm outline-none max-md:min-h-11"
        value={raw}
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(e) => {
          const digits = e.target.value.replace(/[^\d]/g, '');
          setRaw(digits);
          // Live-commit only complete parsable numbers; an empty field keeps
          // the previous value until blur.
          if (digits !== '' && Number.isFinite(Number(digits))) {
            const next = clamp(Number(digits));
            if (next !== value) onChange(next);
          }
        }}
        onBlur={() => {
          focused.current = false;
          if (raw.trim() === '' || !Number.isFinite(Number(raw))) {
            setRaw(String(value)); // empty/junk → the last valid value
            return;
          }
          apply(clamp(Number(raw)));
        }}
        data-testid={testId}
      />
      <button
        type="button"
        aria-label={incrementLabel}
        data-testid={testId ? `${testId}-increment` : undefined}
        onClick={() => apply(clamp(value + 1))}
        disabled={value >= max}
        className="flex items-center justify-center w-11 shrink-0 text-lg font-medium select-none transition-colors hover:bg-surface disabled:opacity-40"
      >
        +
      </button>
    </div>
  );
}
