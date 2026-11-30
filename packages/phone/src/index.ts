/**
 * @memo/phone — core entry.
 *
 * Phone domain shared by web and admin (GH #649): the curated country
 * dictionary, the digit-reduction/formatting domain, the call-auth
 * canonicalization, the strict completeness check and the typed-search
 * national-digit reduction. No react here — components live in the
 * `@memo/phone/components` entry (subtask 3).
 */

// Curated country dictionary (verbatim from admin's phone/countries.ts).
export { PHONE_COUNTRIES, DEFAULT_PHONE_COUNTRY } from './countries';
export type { PhoneCountry, PhoneCountryIso } from './countries';

// Digit domain: reduction, compact storage, stored-value parsing, display.
export { toNationalDigits, compact, parseStoredPhone, formatPhoneDisplay } from './format';
export type { StoredPhone } from './format';

// Call-auth canonicalization (parsed country + dictionary allowlist).
export { toCanonicalPhone } from './canonical';

// Strict completeness check (`isValidPhoneNumber`).
export { phoneIsComplete } from './completeness';
export type { PhoneCompletenessInput } from './completeness';

// National digits of a partial input (typed-search reduction).
export { nationalDigitsOf } from './national';
