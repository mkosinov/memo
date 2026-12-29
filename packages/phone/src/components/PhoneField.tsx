'use client';

import React, { useRef, useCallback, useState, useEffect } from 'react';
import { AsYouType } from 'libphonenumber-js/min';
import {
  PHONE_COUNTRIES,
  DEFAULT_PHONE_COUNTRY,
  type PhoneCountryIso,
} from '../countries';
import { PhoneCountrySelect } from './CountrySelect';
import { compact, parseStoredPhone } from '../format';
import { phoneIsComplete as strictPhoneIsComplete } from '../completeness';

// GH #414 (spec §Виджет PhoneField) → GH #649 (unified field of the shared
// @memo/phone package): composite phone field —
// `[«+7 ⌄»] │ [remainder input] [×]` in a single frame. The selector
// is the shared PhoneCountrySelect (listbox pattern: own popover, mouse-only,
// click-outside/ESC close, selected row marked). Controlled value
// { country, national, pristine }; derived visible/compact/isComplete live
// beside the component as pure functions.
//
// GH #649 synthesis (stand canon 29.11, spec §Решения — Директивы 5/1):
// - a typed or pasted «+»-string parses as an international number — a known
//   dictionary country re-binds the selector, unknown → the «no country»
//   state with the digits as the remainder;
// - the component owns its error line: «Некорректный номер — введите его в
//   формате +{код} {шаблон страны}» (template from the dictionary) and
//   «Введите номер телефона» for an empty value; shown when the field is
//   filled OR `submitted`; lives until a valid input arrives;
// - a persistent `role="alert"` node (present always, text toggles),
//   `aria-invalid`/`aria-describedby` wiring, optional `errorTestId`;
// - validity is reported outward via optional `onValidityChange`;
// - STRICT validation — `isValidPhoneNumber` on min metadata (the package's
//   `phoneIsComplete`), replacing the admin's `isPossiblePhoneNumber`;
// - pristine mechanics unchanged (canon: docs/domain-rules/clients.md);
// - the trunk «8» echo: the typed 8 stays in the remainder, AsYouType shows
//   «8 999 123-45-67», libphonenumber strips the trunk — the number is valid
//   and canonicalization at save drops it («+7999…»).

/** Controlled state of the field (spec §Виджет PhoneField). */
export interface PhoneFieldValue {
  /** ISO of the bound list country; `null` — the «no country» state. */
  country: PhoneCountryIso | null;
  /** National remainder — digits only, no grouping. */
  national: string;
  /** `true` until the user modifies the number (untouched saves verbatim). */
  pristine: boolean;
}

/** Grouped remainder as shown in the input (`AsYouType(страна)`); raw digits
 *  while unbound — no country, no honest national template. */
export function phoneVisible(value: PhoneFieldValue): string {
  if (!value.national) return '';
  if (value.country === null) return value.national;
  const asyou = new AsYouType(value.country);
  return asyou.input(value.national) || value.national;
}

/** Compact storage form «+79996531803»; '' when unbound or empty (compact is
 *  undefined for the «no country» state by design). */
export function phoneCompact(value: PhoneFieldValue): string {
  if (value.country === null) return '';
  return compact(value.country, value.national);
}

/** Completeness — the one fullness validator: bound country and
 *  `isValidPhoneNumber` (STRICT validity on min metadata, GH #649 — a
 *  «possible but not valid» number is NOT complete). Re-exported from the
 *  package core so consumers import the criterion from one module. */
export const phoneIsComplete = strictPhoneIsComplete;

/** The unified error line, filled case: the stand formula with the calling
 *  code and the honest national template of the country (spec Директива 1). */
export function phoneErrorText(value: PhoneFieldValue, lastCountry: PhoneCountryIso): string {
  const entry = PHONE_COUNTRIES.find((c) => c.iso === (value.country ?? lastCountry));
  if (!entry) return '';
  return `Некорректный номер — введите его в формате +${entry.callingCode} ${entry.placeholder}`;
}

/** The unified error line, empty case (the cabinet login text; the booking
 *  forms' «Обязательное поле» unifies onto it). */
export const PHONE_EMPTY_ERROR = 'Введите номер телефона';

export interface PhoneFieldProps {
  /** Controlled value `{ country, national, pristine }`. */
  value: PhoneFieldValue;
  /** Lifted on every user edit (digits typed/pasted, country picked, ×). */
  onChange: (value: PhoneFieldValue) => void;
  /** Standard input props forwarded to the remainder input. */
  id?: string;
  name?: string;
  autoComplete?: string;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  onFocus?: React.FocusEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  /** Extra classes for the outer frame. */
  className?: string;
  /** Test anchor of the remainder input (E2E/typeahead wiring). */
  inputTestId?: string;
  /** `true` from the first submit attempt of the owner form; the owner never
   *  resets it — the error line then lives until a valid input arrives. */
  submitted?: boolean;
  /** Test anchor of the error line (the cabinet passes «cabinet-phone-error»). */
  errorTestId?: string;
  /** Owner validation message, announced by the field’s existing alert. */
  validationError?: string | null;
  /** Reports strict completeness outward on mount and on every transition
   *  (the booking forms gate the submit button with it, как сегодня). */
  onValidityChange?: (valid: boolean) => void;
  /** Right-side slot rendered INSTEAD of the clear «×» button (GH #759):
   *  the web booking form passes the green «confirmed» check for a
   *  logged-in client. Additive — no other consumer passes it, the admin
   *  keeps the ×. */
  slot?: React.ReactNode;
}

export function PhoneField({
  value,
  onChange,
  id,
  name,
  autoComplete,
  required,
  disabled = false,
  readOnly = false,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  onFocus,
  onBlur,
  className,
  inputTestId = 'phone-input',
  submitted = false,
  errorTestId,
  validationError,
  onValidityChange,
  slot,
}: PhoneFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  // International TYPING mode: the raw input starts with «+» but does not
  // (yet) parse to a dictionary country. The «+» stays visible in the
  // controlled display (`+<digits>`) so the next keystroke re-enters the
  // parse path and the full number re-binds the selector (the same parse
  // as the paste path). Exits when a country re-binds or ordinary digit
  // input resumes.
  const [plusMode, setPlusMode] = useState(false);

  // Last bound country — the error formula's country context for the
  // «no country» state (the selector keeps showing it too).
  const lastCountryRef = useRef<PhoneCountryIso>(DEFAULT_PHONE_COUNTRY);
  if (value.country !== null) {
    lastCountryRef.current = value.country;
  }

  // Country pick: a list country re-binds the field keeping the typed digits
  // (spec §Виджет — country switch mid-entry); re-picking the bound country
  // changes nothing. Also the exit from the «no country» state.
  const handleSelect = useCallback(
    (iso: PhoneCountryIso) => {
      if (iso === value.country) return;
      setPlusMode(false);
      onChange({ country: iso, national: value.national, pristine: false });
    },
    [onChange, value.country, value.national],
  );

  const visible = phoneVisible(value);

  // Honest national template of the bound country — none while unbound.
  const placeholder = value.country === null
    ? ''
    : PHONE_COUNTRIES.find((c) => c.iso === value.country)?.placeholder ?? '';

  // Displayed value: while typing an international «+»-string the raw text
  // with the leading «+» is echoed (no honest template exists unbound);
  // otherwise the grouped remainder.
  const shown = plusMode && value.country === null ? `+${value.national}` : visible;

  // Keystroke loop. A «+»-leading string (typed or the paste fallback) is
  // parsed as a full international number: a dictionary country re-binds the
  // selector; unknown/unparseable → the «no country» state with the digits
  // as the remainder (same as the paste today). Non-plus input strips to
  // digits as before — non-digits are ignored (the selector owns the country
  // code). When the digits did not change the controlled value cannot
  // re-render, so the display is reset imperatively to strip rejected noise.
  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const trimmed = raw.trim();
      if (trimmed.startsWith('+')) {
        const parsed = parseStoredPhone(trimmed);
        if (parsed.country !== null) {
          // Known dictionary country — re-bind and leave the «+» mode.
          setPlusMode(false);
          if (parsed.country === value.country && parsed.national === value.national) {
            if (inputRef.current) inputRef.current.value = visible;
            return;
          }
          onChange({ country: parsed.country, national: parsed.national, pristine: false });
          return;
        }
        // Unknown country / not yet parseable — «без страны» with the digits;
        // keep the «+» visible while the number is being typed.
        setPlusMode(true);
        if (parsed.national === value.national && value.country === null) {
          if (inputRef.current) inputRef.current.value = `+${parsed.national}`;
          return;
        }
        onChange({ country: null, national: parsed.national, pristine: false });
        return;
      }
      if (plusMode) setPlusMode(false);
      const digits = raw.replace(/\D+/g, '');
      if (digits === value.national) {
        if (inputRef.current) inputRef.current.value = visible;
        return;
      }
      onChange({ ...value, national: digits, pristine: false });
    },
    [onChange, value, visible, plusMode],
  );

  // × — clears the remainder, returns to RU and lifts the «no country»
  // state (spec §Виджет). An already fresh field lifts nothing.
  const handleClear = useCallback(() => {
    if (value.country === DEFAULT_PHONE_COUNTRY && value.national === '') return;
    setPlusMode(false);
    onChange({ country: DEFAULT_PHONE_COUNTRY, national: '', pristine: false });
  }, [onChange, value.country, value.national]);

  // «+»-leading PASTE parses as an international number: a list country
  // re-binds the selector, anything else (out-of-list country, unparseable)
  // enters the «no country» state with the pasted digits as the remainder
  // and the selector unchanged. Ordinary paste → the change path above.
  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      const text = e.clipboardData.getData('text');
      if (!text.trim().startsWith('+')) return; // ordinary paste → change path
      e.preventDefault();
      setPlusMode(false);
      const parsed = parseStoredPhone(text);
      if (parsed.country === value.country && parsed.national === value.national) return;
      onChange({ country: parsed.country, national: parsed.national, pristine: false });
    },
    [onChange, value.country, value.national],
  );

  // Strict completeness (isValidPhoneNumber) — the one validity criterion.
  const complete = strictPhoneIsComplete(value);
  const filled = value.national !== '';

  // The unified error line (spec Директива 1): filled (non-empty and
  // invalid) or the submit attempt made — otherwise silent. It lives until
  // a valid input arrives (once submitted, the owner never resets it).
  const showError = Boolean(validationError) || (!complete && (filled || submitted));
  const errorText = validationError || (filled ? phoneErrorText(value, lastCountryRef.current) : PHONE_EMPTY_ERROR);

  // Validity outward — on mount and on every transition only (no
  // per-keystroke spam; the callback identity is not a trigger).
  const reportedRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (reportedRef.current === complete) return;
    reportedRef.current = complete;
    onValidityChange?.(complete);
  }, [complete, onValidityChange]);

  return (
    <>
      <div
        className={`relative flex items-stretch rounded-lg border bg-white transition-shadow focus-within:outline-none focus-within:ring-2 focus-within:ring-[var(--brand)] ${className ?? ''}`}
        style={{ borderColor: showError ? '#C8503C' : 'var(--line)' }}
        data-testid="phone-field"
      >
        <PhoneCountrySelect
          country={value.country}
          onSelect={handleSelect}
          disabled={disabled || readOnly}
        />

        <input
          ref={inputRef}
          id={id}
          name={name}
          type="tel"
          dir="ltr"
          inputMode="tel"
          autoComplete={autoComplete}
          required={required}
          disabled={disabled}
          readOnly={readOnly}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledby}
          aria-invalid={showError}
          aria-describedby={showError && errorTestId ? errorTestId : undefined}
          onFocus={onFocus}
          onBlur={onBlur}
          value={shown}
          onChange={handleInputChange}
          onPaste={handlePaste}
          placeholder={placeholder}
          className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent outline-none rounded-r-lg disabled:opacity-50"
          data-testid={inputTestId}
        />

        {slot ?? (
          <button
            type="button"
            onClick={handleClear}
            disabled={disabled || readOnly}
            aria-label="clear"
            data-testid="phone-clear"
            className="flex items-center px-2 text-ink-mid hover:text-ink transition-colors disabled:opacity-50"
          >
            <svg
              className="w-3 h-3"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        )}
      </div>

      {/* Persistent alert node — present in the DOM always, text toggles
          (the cabinet a11y contract: role="alert" node + errorTestId). */}
      <p
        id={errorTestId}
        role="alert"
        data-testid={errorTestId}
        className="mt-1 text-sm text-[#C8503C]"
      >
        {showError ? errorText : ''}
      </p>
    </>
  );
}
