import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { isPossiblePhoneNumber, isValidPhoneNumber } from 'libphonenumber-js/min';
import {
  PhoneField,
  phoneVisible,
  phoneCompact,
  phoneIsComplete,
  type PhoneFieldValue,
} from '../src/components';
import { PHONE_COUNTRIES, type PhoneCountryIso } from '../src/countries';

// GH #414 Task 2 → GH #649 Task 2: the admin PhoneField suite moved into the
// @memo/phone package (the component lives here now — import ../src/components).
// PhoneField — composite field `[«+7 ⌄»] │ [remainder] [×]` (spec §Виджет
// PhoneField). Controlled value { country, national, pristine }; derived
// visible/compact/isComplete. Country selector follows the admin listbox
// pattern (StatusPicker): own popover, mouse-only, click-outside/ESC close,
// selected row marked. Every unchanged contract keeps its assertion verbatim;
// the two deliberate synthesis changes are adapted in place with a reason
// comment each (typed «+» parses as international — was rejected; strict
// isValidPhoneNumber — was isPossible). The planned new cases live in the
// trailing describes (exact error formula RU/BY/KZ, the discriminating
// «possible, но не valid» fixture, the pristine ↔ strict branch); the
// dedicated «+»-input / a11y / «8»-echo cases live in
// phoneField.synthesis.test.tsx — no copies.

const FRESH: PhoneFieldValue = { country: 'RU', national: '', pristine: true };

// Spec Директива 1 — the exact stand string for RU (дословно из спеки).
const RU_FORMULA = 'Некорректный номер — введите его в формате +7 999 123-45-67';

interface Harness {
  /** Latest controlled value (mirrors the owner's state). */
  value: () => PhoneFieldValue;
  /** Change spy — every onChange the widget lifted. */
  onChange: Mock;
  /** Validity spy — every onValidityChange the widget lifted. */
  onValidityChange: Mock;
}

interface RenderOptions {
  /** Test anchor of the error line (the a11y contract). */
  errorTestId?: string;
}

function renderPhoneField(initial: PhoneFieldValue = FRESH, opts: RenderOptions = {}): Harness {
  const harness: Harness = {
    value: () => initial,
    onChange: vi.fn(),
    onValidityChange: vi.fn(),
  };
  function Owner() {
    const [value, setValue] = useState(initial);
    harness.value = () => value;
    return (
      <PhoneField
        value={value}
        errorTestId={opts.errorTestId}
        onValidityChange={harness.onValidityChange}
        onChange={(v) => {
          harness.onChange(v);
          setValue(v);
        }}
      />
    );
  }
  render(<Owner />);
  return harness;
}

function openCountryList() {
  act(() => {
    fireEvent.click(screen.getByTestId('phone-country-select'));
  });
}

function selectCountry(iso: string) {
  openCountryList();
  act(() => {
    fireEvent.click(screen.getByTestId(`phone-country-select-option-${iso}`));
  });
}

function typeIntoInput(raw: string) {
  const input = screen.getByTestId('phone-input');
  act(() => {
    fireEvent.change(input, { target: { value: raw } });
  });
  return screen.getByTestId('phone-input') as HTMLInputElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PhoneField — selector shell (spec §Виджет PhoneField)', () => {
  it('renders the selector «+7 ⌄» (no country name — #428) and the remainder input (type=tel, dir=ltr, honest RU placeholder)', () => {
    renderPhoneField();
    const trigger = screen.getByTestId('phone-country-select');
    expect(trigger).toHaveTextContent('+7');
    expect(trigger).not.toHaveTextContent('Россия');

    const input = screen.getByTestId('phone-input') as HTMLInputElement;
    expect(input).toHaveAttribute('type', 'tel');
    expect(input).toHaveAttribute('dir', 'ltr');
    expect(input).toHaveAttribute('placeholder', '999 123-45-67');
    expect(input).toHaveValue('');
  });

  it('opens the listbox with the 9 dictionary countries, RU first, the bound row marked selected', () => {
    renderPhoneField();
    openCountryList();
    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeInTheDocument();

    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([
      '+7 Россия',
      '+375 Беларусь',
      '+49 Германия',
      '+7 Казахстан',
      '+371 Латвия',
      '+370 Литва',
      '+48 Польша',
      '+380 Украина',
      '+372 Эстония',
    ]);
    expect(screen.getByTestId('phone-country-select-option-RU')).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('selects a country: lifts { country, national, pristine:false }, shows it in the trigger, closes the listbox', () => {
    const h = renderPhoneField();
    selectCountry('BY');
    expect(h.onChange).toHaveBeenCalledWith({
      country: 'BY',
      national: '',
      pristine: false,
    });
    expect(h.value()).toEqual({ country: 'BY', national: '', pristine: false });
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+375');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('re-picking the already bound country changes nothing', () => {
    const h = renderPhoneField();
    selectCountry('RU');
    expect(h.onChange).not.toHaveBeenCalled();
    expect(h.value()).toEqual(FRESH);
  });

  it('closes the listbox on ESC and on click outside', () => {
    renderPhoneField();
    openCountryList();
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    openCountryList();
    act(() => {
      fireEvent.mouseDown(document.body);
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});

describe('PhoneField — remainder typing (spec §Виджет PhoneField)', () => {
  it('lifts digits and groups them as-you-type for RU (9991234 → «999 123-4»), flipping pristine', () => {
    const h = renderPhoneField();
    const input = typeIntoInput('9991234');
    expect(h.onChange).toHaveBeenCalledWith({ country: 'RU', national: '9991234', pristine: false });
    expect(h.value()).toEqual({ country: 'RU', national: '9991234', pristine: false });
    expect(input.value).toBe('999 123-4');
  });

  it('ignores typed letters (display stays grouped); a typed «+» now parses as international (was rejected)', () => {
    const h = renderPhoneField({ country: 'RU', national: '9991234', pristine: false });
    const before = h.onChange.mock.calls.length;

    const input = typeIntoInput('999 123-4abc');
    expect(input.value).toBe('999 123-4');
    expect(h.onChange.mock.calls.length).toBe(before);

    // GH #649 synthesis: a typed «+» is now parsed as an international number
    // (was rejected) — an unparseable code enters the «без страны» state with
    // the same digits and the «+» visible until a known number completes.
    const plus = typeIntoInput('+999 123-4');
    expect(h.value()).toEqual({ country: null, national: '9991234', pristine: false });
    expect(plus.value).toBe('+9991234');
  });

  it('groups a BY remainder under Belarus (min metadata keeps BY digits plain)', () => {
    const by = renderPhoneField({ country: 'BY', national: '291234567', pristine: false });
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('291234567');
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+375');
    expect(by.value()).toEqual({ country: 'BY', national: '291234567', pristine: false });
  });

  it('groups an LV remainder as «23 123 456»', () => {
    renderPhoneField({ country: 'LV', national: '23123456', pristine: false });
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('23 123 456');
  });

  it('switches the placeholder to the honest template of the chosen country', () => {
    renderPhoneField();
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '999 123-45-67');
    selectCountry('BY');
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '29 123 45 67');
    selectCountry('LV');
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '23 123 456');
  });

  it('keeps the bound value verbatim while pristine (no reformat on render)', () => {
    renderPhoneField({ country: 'RU', national: '9996531803', pristine: true });
    expect(screen.getByTestId('phone-input')).toHaveValue('999 653-18-03');
  });
});

describe('PhoneField — paste of a «+»-leading string (spec §Виджет PhoneField)', () => {
  function pasteIntoInput(text: string) {
    const input = screen.getByTestId('phone-input');
    act(() => {
      fireEvent.paste(input, { clipboardData: { getData: () => text } });
    });
    return screen.getByTestId('phone-input') as HTMLInputElement;
  }

  it('a list-country paste selects the country and the parsed national remainder', () => {
    const h = renderPhoneField();
    pasteIntoInput('+375 29 123-45-67');
    expect(h.onChange).toHaveBeenCalledWith({
      country: 'BY',
      national: '291234567',
      pristine: false,
    });
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+375');
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('291234567');
  });

  it('an out-of-list paste («+1 …») enters the «no country» state: digits stay, selector unchanged', () => {
    const h = renderPhoneField();
    pasteIntoInput('+1 555 123-45-67');
    expect(h.onChange).toHaveBeenCalledWith({
      country: null,
      national: '15551234567',
      pristine: false,
    });
    expect(h.value()).toEqual({ country: null, national: '15551234567', pristine: false });
    // Selector does not move (still RU — trigger code +7) and the remainder shows raw digits.
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+7');
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('15551234567');
    // No honest template while unbound.
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '');
  });

  it('a paste equal to the current value lifts nothing (pristine survives)', () => {
    const h = renderPhoneField();
    pasteIntoInput('+7 999 653-18-03');
    expect(h.onChange).toHaveBeenCalledTimes(1);
    pasteIntoInput('+79996531803');
    expect(h.onChange).toHaveBeenCalledTimes(1); // identical digits+country — no second lift
    expect(h.value()).toEqual({ country: 'RU', national: '9996531803', pristine: false });
  });

  it('a non-«+» paste goes through the ordinary change path (digits only, no country switch)', () => {
    const h = renderPhoneField();
    const input = screen.getByTestId('phone-input') as HTMLInputElement;
    act(() => {
      fireEvent.paste(input, { clipboardData: { getData: () => '9991234567' } });
      fireEvent.change(input, { target: { value: '9991234567' } });
    });
    expect(h.value()).toEqual({ country: 'RU', national: '9991234567', pristine: false });
    expect(input.value).toBe('999 123-45-67');
  });
});

describe('PhoneField — × clear and «без страны» exit (spec §Виджет PhoneField)', () => {
  it('× clears the remainder, resets to RU and lifts { RU, "", pristine:false }', () => {
    const h = renderPhoneField({ country: 'BY', national: '291234567', pristine: false });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    });
    expect(h.onChange).toHaveBeenCalledWith({ country: 'RU', national: '', pristine: false });
    expect(h.value()).toEqual({ country: 'RU', national: '', pristine: false });
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+7');
    expect(screen.getByTestId('phone-input')).toHaveValue('');
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '999 123-45-67');
  });

  it('× leaves a no-country state too (reset covers it)', () => {
    const h = renderPhoneField({ country: null, national: '15551234567', pristine: false });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    });
    expect(h.value()).toEqual({ country: 'RU', national: '', pristine: false });
  });

  it('× on an already fresh field lifts nothing', () => {
    const h = renderPhoneField();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    });
    expect(h.onChange).not.toHaveBeenCalled();
    expect(h.value()).toEqual(FRESH);
  });

  it('× on a pristine loaded number makes it dirty-empty (a save must not rewrite silently)', () => {
    const h = renderPhoneField({ country: 'RU', national: '9996531803', pristine: true });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    });
    expect(h.onChange).toHaveBeenCalledWith({ country: 'RU', national: '', pristine: false });
  });

  it('choosing a country exits «без страны»: binds, keeps digits, regroups under the new country', () => {
    const h = renderPhoneField({ country: null, national: '15551234567', pristine: false });
    selectCountry('DE');
    expect(h.onChange).toHaveBeenCalledWith({
      country: 'DE',
      national: '15551234567',
      pristine: false,
    });
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('15551234567');
    expect(screen.getByTestId('phone-input')).toHaveAttribute('placeholder', '1512 3456789');
  });

  it('switching the country mid-entry keeps the typed digits and reformats (RU → LV)', () => {
    const h = renderPhoneField();
    act(() => {
      fireEvent.change(screen.getByTestId('phone-input'), { target: { value: '9991234567' } });
    });
    expect(h.value()).toEqual({ country: 'RU', national: '9991234567', pristine: false });

    selectCountry('LV');
    expect(h.value()).toEqual({ country: 'LV', national: '9991234567', pristine: false });
    // LV min metadata does not group a 10-digit tail — digits shown as typed.
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('9991234567');
  });
});

describe('PhoneField — derived visible/compact/isComplete (spec §Виджет PhoneField)', () => {
  it('phoneVisible groups per the bound country and degrades to raw digits unbound', () => {
    expect(phoneVisible({ country: 'RU', national: '9991234567', pristine: false })).toBe(
      '999 123-45-67',
    );
    expect(phoneVisible({ country: 'LV', national: '23123456', pristine: false })).toBe(
      '23 123 456',
    );
    expect(phoneVisible({ country: 'BY', national: '291234567', pristine: true })).toBe(
      '291234567',
    );
    expect(phoneVisible({ country: null, national: '15551234567', pristine: false })).toBe(
      '15551234567',
    );
    expect(phoneVisible({ country: 'RU', national: '', pristine: true })).toBe('');
  });

  it('phoneCompact builds «+<код><национальные>» and is undefined (») for «без страны»', () => {
    expect(phoneCompact({ country: 'RU', national: '9996531803', pristine: false })).toBe(
      '+79996531803',
    );
    expect(phoneCompact({ country: 'BY', national: '291234567', pristine: false })).toBe(
      '+375291234567',
    );
    expect(phoneCompact({ country: 'KZ', national: '7011234567', pristine: false })).toBe(
      '+77011234567',
    );
    // «без страны» → compact не определён (пустая строка), даже с цифрами.
    expect(phoneCompact({ country: null, national: '15551234567', pristine: false })).toBe('');
    // пустой остаток → тоже ''.
    expect(phoneCompact({ country: 'RU', national: '', pristine: true })).toBe('');
  });

  // GH #649 synthesis: completeness is STRICT `isValidPhoneNumber` (was
  // `isPossiblePhoneNumber`). Every assertion below holds under the strict
  // criterion; the possible-vs-valid discrimination is pinned by the
  // fixture test in the trailing describes.
  it('phoneIsComplete = bound country && isValidPhoneNumber(остаток, страна) — strict (was isPossible)', () => {
    // Full RU number.
    expect(phoneIsComplete({ country: 'RU', national: '9991234567', pristine: false })).toBe(true);
    // Too short.
    expect(phoneIsComplete({ country: 'RU', national: '9991234', pristine: false })).toBe(false);
    // Too long (11 national digits for RU).
    expect(phoneIsComplete({ country: 'RU', national: '99999999999', pristine: false })).toBe(
      false,
    );
    // BY/LV full numbers.
    expect(phoneIsComplete({ country: 'BY', national: '291234567', pristine: false })).toBe(true);
    expect(phoneIsComplete({ country: 'LV', national: '23123456', pristine: false })).toBe(true);
    // «без страны» → never complete.
    expect(phoneIsComplete({ country: null, national: '15551234567', pristine: false })).toBe(
      false,
    );
    // Empty.
    expect(phoneIsComplete({ country: 'RU', national: '', pristine: true })).toBe(false);
  });
});

describe('PhoneField — forwarded input props (consumers: Tasks 4/6/7/8)', () => {
  it('forwards id, autoComplete, name, required and aria-label to the remainder input', () => {
    render(
      <PhoneField
        value={FRESH}
        onChange={vi.fn()}
        id="login-phone"
        name="phone"
        autoComplete="tel"
        required
        aria-label="Телефон"
      />,
    );
    const input = screen.getByTestId('phone-input');
    expect(input).toHaveAttribute('id', 'login-phone');
    expect(input).toHaveAttribute('name', 'phone');
    expect(input).toHaveAttribute('autocomplete', 'tel');
    expect(input).toHaveAttribute('required');
    expect(input).toHaveAttribute('aria-label', 'Телефон');
  });

  it('readOnly freezes the whole field: input readonly, selector and × disabled', () => {
    render(<PhoneField value={FRESH} onChange={vi.fn()} readOnly />);
    expect(screen.getByTestId('phone-input')).toHaveAttribute('readonly');
    expect(screen.getByTestId('phone-country-select')).toBeDisabled();
    expect(screen.getByTestId('phone-clear')).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByTestId('phone-country-select'));
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('disabled disables the input, selector and ×', () => {
    render(<PhoneField value={FRESH} onChange={vi.fn()} disabled />);
    expect(screen.getByTestId('phone-input')).toBeDisabled();
    expect(screen.getByTestId('phone-country-select')).toBeDisabled();
    expect(screen.getByTestId('phone-clear')).toBeDisabled();
  });

  it('forwards onFocus/onBlur from the remainder input', () => {
    const onFocus = vi.fn();
    const onBlur = vi.fn();
    render(<PhoneField value={FRESH} onChange={vi.fn()} onFocus={onFocus} onBlur={onBlur} />);
    const input = screen.getByTestId('phone-input');
    act(() => {
      fireEvent.focus(input);
    });
    expect(onFocus).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.blur(input);
    });
    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});

// ── GH #649 planned new cases (spec §Тесты) ─────────────────────────────────

/** The unified error formula of a country (spec Директива 1) — derived from
 *  the dictionary entry (calling code + honest national template). */
function errorFormula(iso: PhoneCountryIso): string {
  const entry = PHONE_COUNTRIES.find((c) => c.iso === iso);
  expect(entry, `dictionary entry for ${iso}`).toBeDefined();
  return `Некорректный номер — введите его в формате +${entry!.callingCode} ${entry!.placeholder}`;
}

describe('PhoneField — формула текста ошибки по стране (spec Директива 1)', () => {
  it.each([
    ['RU', '9991234', RU_FORMULA],
    ['BY', '29123', 'Некорректный номер — введите его в формате +375 29 123 45 67'],
    ['KZ', '70112', 'Некорректный номер — введите его в формате +7 701 123 4567'],
  ] as const)(
    '%s: filled-invalid shows EXACTLY the dictionary formula (template from the country entry)',
    (iso, fill, expected) => {
      // The formula is DERIVED from the dictionary — the pinned stand strings
      // above must equal the derivation for every listed country (RU/KZ share
      // «+7» and differ only by the template).
      expect(errorFormula(iso)).toBe(expected);

      renderPhoneField();
      if (iso !== 'RU') selectCountry(iso);
      typeIntoInput(fill);
      // EXACT node text — no substring leniency.
      expect(screen.getByRole('alert').textContent).toBe(expected);
    },
  );
});

describe('PhoneField — различающая фикстура «possible, но не valid» (spec §Тесты)', () => {
  it('a corrupted-range valid-length number is rejected with the exact RU formula (strict ≠ possible)', () => {
    // Built programmatically (spec: берётся валидный по длине номер, портится
    // цифра диапазона с сохранением длины): one leading RANGE digit of the
    // valid «9991234567» corrupted, length preserved. The precondition asserts
    // keep the fixture from rotting silently into a non-discriminating case.
    const validLength = '9991234567';
    const fixture = '1' + validLength.slice(1);
    expect(fixture).toHaveLength(validLength.length);
    expect(isPossiblePhoneNumber(fixture, 'RU')).toBe(true);
    expect(isValidPhoneNumber(fixture, 'RU')).toBe(false);
    // The discriminator: the old possible-based completeness said «complete» —
    // the strict criterion must not.
    expect(phoneIsComplete({ country: 'RU', national: fixture, pristine: false })).toBe(false);

    // In the field: the errorTestId node is the persistent role="alert" node
    // and carries the EXACT RU formula for this possible-but-invalid value.
    renderPhoneField(FRESH, { errorTestId: 'phone-err' });
    typeIntoInput(fixture);
    const alert = screen.getByTestId('phone-err');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('alert')).toBe(alert);
    expect(alert.textContent).toBe(RU_FORMULA);
  });
});

describe('PhoneField — ветка старых записей: pristine ↔ строгая валидация (spec §Тесты)', () => {
  it('an untouched pristine legacy value is kept verbatim — the widget rewrites nothing', () => {
    // A legacy row stored «как набрано»: strictly invalid (unassigned prefix).
    const legacy: PhoneFieldValue = { country: 'RU', national: '1234567890', pristine: true };
    const h = renderPhoneField(legacy);
    // Mount lifts nothing — the owner's value survives with pristine=true, so
    // the save keeps it verbatim (clients.md: no re-canonicalization, no
    // validation; strict validation applies to edited values only).
    expect(h.onChange).not.toHaveBeenCalled();
    expect(h.value()).toEqual(legacy);
    // The display passes the stored digits through unchanged — a number off
    // the RU plan has no AsYouType grouping, so it shows exactly «как набрано».
    expect((screen.getByTestId('phone-input') as HTMLInputElement).value).toBe('1234567890');
  });

  it('editing the stored value applies STRICT validation to the edited value (invalid → field error, gate false)', () => {
    const h = renderPhoneField({ country: 'RU', national: '9996531803', pristine: true });
    // Untouched: a valid pristine value is silent and the gate is open.
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(h.onValidityChange).toHaveBeenCalledWith(true);

    // The first edit flips pristine — from now on strict validity governs.
    typeIntoInput('9996531');
    expect(h.value()).toEqual({ country: 'RU', national: '9996531', pristine: false });
    expect(screen.getByRole('alert').textContent).toBe(RU_FORMULA);
    expect(h.onValidityChange).toHaveBeenLastCalledWith(false);
  });
});

describe('PhoneField — slot вместо крестика (#759)', () => {
  it('renders the passed slot INSTEAD of the clear × button', () => {
    render(
      <PhoneField
        value={FRESH}
        onChange={vi.fn()}
        slot={<span data-testid="phone-slot">✓</span>}
      />,
    );
    expect(screen.getByTestId('phone-slot')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-clear')).not.toBeInTheDocument();
  });

  it('keeps the clear × when no slot is passed (the admin path unchanged)', () => {
    render(<PhoneField value={FRESH} onChange={vi.fn()} />);
    expect(screen.getByTestId('phone-clear')).toBeInTheDocument();
    expect(screen.queryByTestId('phone-slot')).not.toBeInTheDocument();
  });
});
