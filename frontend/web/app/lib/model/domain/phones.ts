import { AsYouType, parsePhoneNumberFromString } from "libphonenumber-js";

/**
 * Client-side phone normalization for the call-auth initiate (#593):
 * `POST /auth/call/initiate` demands the CANONICAL `+7XXXXXXXXXX` string —
 * anything else answers 422 before the gates. The existing phone input keeps
 * its free format; this helper canonicalizes at the call boundary. Returns
 * null for a value that is not a valid RU number (no request is sent — the
 * server 422 stays the backstop, not the primary check).
 */
export function toCanonicalPhone(raw: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, "RU");
  if (!parsed) return null;
  if (!parsed.isValid()) return null;
  if (parsed.country !== "RU") return null;
  return parsed.format("E.164");
}

/**
 * Live-typing display mask for the phone input (#651 cabinet form): a pure
 * function from the raw value so far to its formatted form. Letters and
 * punctuation are stripped before parsing; caret tracking is out of scope
 * (the caret jumps to the end after formatting). A fresh `AsYouType` per
 * call keeps it stateless and re-render safe.
 *
 * - starts with «+» and 7 → «+7 DDD DDD-DD-DD» (11 digits after «+»);
 * - starts with «+» otherwise → AsYouType with the typed country code kept
 *   («+375 …»), capped at the E.164 15 digits;
 * - leading «7» → auto-«+7 » with the same RU grouping (11 digits cap);
 * - leading «8» → the «8 DDD DDD-DD-DD» form is kept while typing (national
 *   part capped at 10 digits);
 * - any other digit start (e.g. «9…») → auto-«+7 » (national part capped
 *   at 10 digits);
 * - empty → empty.
 *
 * The RU branches are formatted by hand: libphonenumber-js metadata formats
 * RU with plain spaces, while the API `pretty` (and this mask) use the
 * backend display form «DDD DDD-DD-DD».
 */

/** RU national part, progressively grouped «DDD DDD-DD-DD». */
function formatRuNsn(digits: string): string {
  const d = digits.slice(0, 10);
  let out = d.slice(0, 3);
  if (d.length > 3) out += ` ${d.slice(3, 6)}`;
  if (d.length > 6) out += `-${d.slice(6, 8)}`;
  if (d.length > 8) out += `-${d.slice(8, 10)}`;
  return out;
}

export function maskRuPhone(raw: string): string {
  const cleaned = raw.replace(/[^\d+]/g, "");
  if (cleaned.startsWith("+")) {
    const digits = cleaned.slice(1).replace(/\D/g, "");
    if (digits === "") return "";
    if (digits.startsWith("7")) {
      return `+7 ${formatRuNsn(digits.slice(1, 11))}`;
    }
    return new AsYouType("RU").input(`+${digits.slice(0, 15)}`);
  }
  const digits = cleaned.replace(/\D/g, "");
  if (digits === "") return "";
  if (digits.startsWith("8")) {
    const national = digits.slice(1, 11);
    if (national === "") return "8";
    return `8 ${formatRuNsn(national)}`;
  }
  if (digits.startsWith("7")) {
    return `+7 ${formatRuNsn(digits.slice(1, 11))}`;
  }
  return `+7 ${formatRuNsn(digits.slice(0, 10))}`;
}
