import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PhoneField, type PhoneFieldValue } from '../src/components';
import { toNationalDigits } from '../src/format';

// GH #649 Task 2 (subtask 1): synthesis of the stand rules onto the ported
// admin field — ввод/вставка строки с «+» разбирается как международный
// номер; единая строка ошибки компонента («Некорректный номер — введите его
// в формате +{код} {шаблон страны}», «Введите номер телефона» для пустого);
// момент показа — заполнено или submitted; постоянный узел role="alert";
// aria-invalid/aria-describedby; onValidityChange наружу; строгая валидация
// phoneIsComplete; эхо «8».

const FRESH: PhoneFieldValue = { country: 'RU', national: '', pristine: true };

const RU_FORMULA = 'Некорректный номер — введите его в формате +7 999 123-45-67';
const BY_FORMULA = 'Некорректный номер — введите его в формате +375 29 123 45 67';
const EMPTY_TEXT = 'Введите номер телефона';

interface Harness {
  /** Latest controlled value (mirrors the owner's state). */
  value: () => PhoneFieldValue;
  /** Change spy — every onChange the widget lifted. */
  onChange: Mock;
  /** Validity spy — every onValidityChange the widget lifted. */
  onValidityChange: Mock;
}

interface RenderOptions {
  initial?: PhoneFieldValue;
  submitted?: boolean;
  errorTestId?: string;
}

function renderPhoneField(opts: RenderOptions = {}): Harness {
  const {
    initial = FRESH,
    submitted = false,
    errorTestId,
  } = opts;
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
        submitted={submitted}
        errorTestId={errorTestId}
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

function selectCountry(iso: string) {
  act(() => {
    fireEvent.click(screen.getByTestId('phone-country-select'));
  });
  act(() => {
    fireEvent.click(screen.getByTestId(`phone-country-select-option-${iso}`));
  });
}

function typeIntoInput(raw: string) {
  act(() => {
    fireEvent.change(screen.getByTestId('phone-input'), { target: { value: raw } });
  });
  return screen.getByTestId('phone-input') as HTMLInputElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PhoneField synthesis — ввод строки с «+» (spec Директива 5)', () => {
  it('a typed «+»-string re-binds the field to the known dictionary country (BY)', () => {
    const h = renderPhoneField();
    const input = typeIntoInput('+375291234567');
    expect(h.value()).toEqual({ country: 'BY', national: '291234567', pristine: false });
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+375');
    expect(input.value).toBe('291234567');
  });

  it('a typed unknown «+»-string enters «без страны»: digits stay, selector unchanged', () => {
    const h = renderPhoneField();
    const input = typeIntoInput('+14085551234');
    expect(h.value()).toEqual({ country: null, national: '14085551234', pristine: false });
    expect(screen.getByTestId('phone-country-select')).toHaveTextContent('+7');
    expect(input.value).toBe('+14085551234');
  });

  it('keystroke-by-keystroke «+» typing keeps the «+» visible in «без страны», then re-binds on the full number', () => {
    const h = renderPhoneField();

    // The lone «+» enters the international-typing mode («без страны», empty).
    let input = typeIntoInput('+');
    expect(h.value()).toEqual({ country: null, national: '', pristine: false });
    expect(input.value).toBe('+');

    // Digits accumulate while the number does not yet parse.
    input = typeIntoInput('+37');
    expect(h.value()).toEqual({ country: null, national: '37', pristine: false });
    expect(input.value).toBe('+37');

    // The full BY number parses — the selector re-binds and the «+» is gone.
    input = typeIntoInput('+375291234567');
    expect(h.value()).toEqual({ country: 'BY', national: '291234567', pristine: false });
    expect(input.value).toBe('291234567');
  });
});

describe('PhoneField synthesis — строка ошибки (spec Директива 1)', () => {
  it('RU filled-invalid shows the exact stand formula «+7 999 123-45-67»', () => {
    renderPhoneField();
    typeIntoInput('9991234');
    expect(screen.getByRole('alert')).toHaveTextContent(RU_FORMULA);
  });

  it('BY filled-invalid shows the per-country formula «+375 29 123 45 67» (template from the dictionary)', () => {
    renderPhoneField();
    selectCountry('BY');
    typeIntoInput('29123');
    expect(screen.getByRole('alert')).toHaveTextContent(BY_FORMULA);
  });

  it('empty + submitted shows «Введите номер телефона»; empty + no submit shows nothing', () => {
    const { unmount } = render(<PhoneField value={FRESH} onChange={vi.fn()} submitted />);
    expect(screen.getByRole('alert')).toHaveTextContent(EMPTY_TEXT);
    unmount();

    render(<PhoneField value={FRESH} onChange={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toBe('');
  });

  it('strict validation: a possible-but-not-valid RU number shows the error (isValidPhoneNumber, not isPossible)', () => {
    renderPhoneField();
    // 1234567890 — right length for RU (possible), unassigned prefix (invalid).
    typeIntoInput('1234567890');
    expect(screen.getByRole('alert')).toHaveTextContent(RU_FORMULA);
  });

  it('submitted + filled-invalid shows the formula (filled wins over the empty text)', () => {
    renderPhoneField({ submitted: true });
    typeIntoInput('9991234');
    expect(screen.getByRole('alert')).toHaveTextContent(RU_FORMULA);
    expect(screen.getByRole('alert').textContent).not.toBe(EMPTY_TEXT);
  });
});

describe('PhoneField synthesis — момент показа: ошибка живёт до валидного ввода', () => {
  it('filled-invalid shows, valid input clears, invalid input re-shows', () => {
    renderPhoneField();
    const alert = screen.getByRole('alert');

    typeIntoInput('9991234');
    expect(alert).toHaveTextContent(RU_FORMULA);

    typeIntoInput('9991234567');
    expect(alert.textContent).toBe('');

    typeIntoInput('99912');
    expect(alert).toHaveTextContent(RU_FORMULA);
  });

  it('after a submitted attempt the error returns when the field is cleared again', () => {
    renderPhoneField({ submitted: true, initial: { country: 'RU', national: '9991234567', pristine: false } });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('');

    act(() => {
      fireEvent.click(screen.getByTestId('phone-clear'));
    });
    expect(alert).toHaveTextContent(EMPTY_TEXT);
  });
});

describe('PhoneField synthesis — a11y: errorTestId, постоянный узел role="alert", aria', () => {
  it('renders the errorTestId node persistently (valid value → empty node, invalid → text)', () => {
    renderPhoneField({ errorTestId: 'phone-err' });
    const alert = screen.getByTestId('phone-err');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert.textContent).toBe('');

    typeIntoInput('9991234');
    expect(screen.getByTestId('phone-err')).toHaveTextContent(RU_FORMULA);
  });

  it('the error line carries the stand accent #C8503C and the frame border turns red while invalid', () => {
    renderPhoneField();
    typeIntoInput('9991234');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('text-[#C8503C]');

    const frame = screen.getByTestId('phone-field');
    expect(frame).toHaveStyle({ borderColor: '#C8503C' });
  });

  it('wires aria-invalid and aria-describedby to the remainder input while invalid', () => {
    renderPhoneField({ errorTestId: 'phone-err' });
    const input = screen.getByTestId('phone-input');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');

    typeIntoInput('9991234');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'phone-err');
  });
});

describe('PhoneField synthesis — onValidityChange наружу', () => {
  it('reports the initial validity on mount, then every transition', () => {
    const h = renderPhoneField();
    // Mount: fresh empty field — not complete.
    expect(h.onValidityChange).toHaveBeenCalledWith(false);

    typeIntoInput('9991234567');
    expect(h.onValidityChange).toHaveBeenLastCalledWith(true);

    typeIntoInput('9991234');
    expect(h.onValidityChange).toHaveBeenLastCalledWith(false);
    // No per-keystroke spam: only transitions are reported.
    expect(h.onValidityChange).toHaveBeenCalledTimes(3);
  });

  it('reports true on mount for a valid loaded value', () => {
    const h = renderPhoneField({ initial: { country: 'RU', national: '9991234567', pristine: true } });
    expect(h.onValidityChange).toHaveBeenCalledTimes(1);
    expect(h.onValidityChange).toHaveBeenCalledWith(true);
  });
});

describe('PhoneField synthesis — эхо «8» (US-4/US-1)', () => {
  it('a national input starting with the trunk «8» echoes it in the display, stays valid and keeps the digits', () => {
    const h = renderPhoneField();
    const input = typeIntoInput('89991234567');
    // The echo: the trunk 8 is shown in the display (the AsYouType grouping
    // of the mature admin model — «8 (999) 123-45-67»).
    expect(input.value).toBe('8 (999) 123-45-67');
    // …the remainder keeps the typed digits…
    expect(h.value().national).toBe('89991234567');
    // …libphonenumber strips the trunk, so the number is strictly VALID…
    expect(h.onValidityChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('alert').textContent).toBe('');
    // …and the save-side canonicalization drops the trunk («+7999…» result).
    expect(toNationalDigits('89991234567')).toBe('9991234567');
  });
});
