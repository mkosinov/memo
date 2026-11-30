// GH #649: national digits of a PARTIAL input under the selected country —
// the typed-search reduction the admin's PhoneInput computes today via
// `AsYouType(country).getNationalNumber()` (moved out of PhoneInput.tsx).
// Digits come from the parser — never scraped off the display — so a typed
// trunk «8» cannot leak into the query and break tail-of-number search
// (GH #221 G1b invariant).

import { AsYouType } from 'libphonenumber-js/min';
import type { CountryCode } from 'libphonenumber-js/min';

// Upstream typing gap: `getNationalNumber()` exists at runtime (this is the
// documented digits source for search queries) but is missing from the
// shipped .d.ts. The augmentation lives HERE — the package is the isolation
// seam (GH #221 decision 8), consumers need no module augmentation of
// their own (moved from admin's PhoneInput.tsx).
declare module 'libphonenumber-js/min' {
  interface AsYouType {
    getNationalNumber(): string | undefined;
  }
}

/**
 * National digits of the (possibly partial) input under `country` — the
 * value to send as `?phone=`. Noise is stripped first; the AsYouType
 * parser drops the trunk prefix and returns the national digits typed so
 * far ('' when nothing parses).
 */
export function nationalDigitsOf(country: string, text: string): string {
  const digits = text.replace(/\D+/g, '');
  const asyou = new AsYouType(country as CountryCode);
  asyou.input(digits);
  return asyou.getNationalNumber() ?? '';
}
