// GH #649: the web #593 call-auth canonicalization helper, EXTENDED for the
// package: the allowlist check keys off the country DERIVED FROM PARSING
// (web's original compared against a hardcoded 'RU'), the curated dictionary
// (phone/countries) acts as the allowlist, and a number of any other country
// — even a valid one — yields null. RU and KZ share the +7 calling code:
// each resolves by the parsed country, never by the code alone.

import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { PHONE_COUNTRIES, DEFAULT_PHONE_COUNTRY } from './countries';

/** ISO set of the curated list — the allowlist membership check. */
const LIST_ISOS = new Set<string>(PHONE_COUNTRIES.map((c) => c.iso));

/**
 * Canonical E.164 form («+79991234567») of a dictionary-country number, or
 * null: unparseable/garbage → null, invalid → null, a valid number of a
 * country outside the curated list → null. The default country (RU) only
 * seeds the parse of national writings («8 999 …») — for «+…» input the
 * country is derived from the number itself, so a KZ «+7 701 …» resolves
 * as KZ and passes the allowlist.
 */
export function toCanonicalPhone(raw: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, DEFAULT_PHONE_COUNTRY);
  if (!parsed) return null;
  if (!parsed.isValid()) return null;
  if (!parsed.country || !LIST_ISOS.has(parsed.country)) return null;
  return parsed.number;
}
