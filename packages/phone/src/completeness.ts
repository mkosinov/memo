// GH #649: the completeness validator of the phone field (moved out of the
// admin's PhoneField.tsx so StaffModal / login / ClientInfoTab call the one
// package helper — the criterion changes in a single point). Semantics are
// STRICT: `isValidPhoneNumber` — a «possible but not valid» number (right
// length, unassigned prefix) is NOT complete.

import { isValidPhoneNumber } from 'libphonenumber-js/min';
import type { PhoneCountryIso } from './countries';

/** Minimal shape the check needs — admin's `PhoneFieldValue` (with its
 * `pristine` flag) and format's `StoredPhone` are both assignable. */
export interface PhoneCompletenessInput {
  /** ISO of the bound list country; `null` — the «no country» state. */
  country: PhoneCountryIso | null;
  /** National remainder — digits only. */
  national: string;
}

/**
 * Completeness — the one fullness validator: a bound list country and
 * `isValidPhoneNumber` (strict validity for the country). The «no country»
 * state is never complete.
 */
export function phoneIsComplete(value: PhoneCompletenessInput): boolean {
  return value.country !== null && isValidPhoneNumber(value.national, value.country);
}
