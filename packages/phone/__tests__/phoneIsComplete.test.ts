import { describe, it, expect } from 'vitest';
import { isPossiblePhoneNumber } from 'libphonenumber-js/min';
import { phoneIsComplete } from '../src/index';

// GH #649: the package's phoneIsComplete — the admin PhoneField helper with
// STRICT semantics: `isValidPhoneNumber` (not `isPossiblePhoneNumber`).
// A «possible but not valid» number is NOT complete.

describe('phoneIsComplete (strict isValidPhoneNumber)', () => {
  it('complete RU number → true', () => {
    expect(phoneIsComplete({ country: 'RU', national: '9991234567' })).toBe(true);
  });

  it('complete KZ number → true (shared +7, country decides)', () => {
    expect(phoneIsComplete({ country: 'KZ', national: '7011234567' })).toBe(true);
  });

  it('incomplete (too short) number → false', () => {
    expect(phoneIsComplete({ country: 'RU', national: '999' })).toBe(false);
  });

  it('a POSSIBLE but not VALID number is NOT complete (strictness)', () => {
    // RU national digits of correct length (possible) but an unassigned
    // prefix (not valid) — the old isPossible-based check said «complete».
    expect(isPossiblePhoneNumber('2111234567', 'RU')).toBe(true);
    expect(phoneIsComplete({ country: 'RU', national: '2111234567' })).toBe(false);
  });

  it('the «no country» state is never complete', () => {
    expect(phoneIsComplete({ country: null, national: '9991234567' })).toBe(false);
  });

  it('empty remainder → false', () => {
    expect(phoneIsComplete({ country: 'RU', national: '' })).toBe(false);
  });
});
