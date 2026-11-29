import { describe, it, expect } from 'vitest';
import { nationalDigitsOf } from '../src/index';

// GH #649: national digits of a PARTIAL input under the selected country —
// what the admin typeahead computes today via `AsYouType(country)` in
// PhoneInput (the typed trunk «8» must not leak into the search query,
// GH #221 G1b). Digits come from `AsYouType(country).getNationalNumber()`,
// never scraped off the display.

describe('nationalDigitsOf (partial input, AsYouType under the country)', () => {
  it('returns the national digits of a full RU number, trunk «8» stripped', () => {
    expect(nationalDigitsOf('RU', '89991234567')).toBe('9991234567');
    expect(nationalDigitsOf('RU', '9991234567')).toBe('9991234567');
  });

  it('returns the digits typed so far for a PARTIAL input', () => {
    expect(nationalDigitsOf('RU', '9991')).toBe('9991');
    expect(nationalDigitsOf('RU', '9')).toBe('9');
  });

  it('strips noise from a formatted partial input', () => {
    expect(nationalDigitsOf('RU', '999 123-45')).toBe('99912345');
  });

  it('works for other dictionary countries (BY, KZ)', () => {
    expect(nationalDigitsOf('BY', '29123456')).toBe('29123456');
    expect(nationalDigitsOf('KZ', '7011234')).toBe('7011234');
  });

  it('empty input → empty string', () => {
    expect(nationalDigitsOf('RU', '')).toBe('');
  });
});
