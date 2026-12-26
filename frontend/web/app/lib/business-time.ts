/**
 * Calendar dates of the site live in the studio's time zone (GH #727, owner
 * decision 2026-12-05): lesson times are entered by the studio's own wall
 * clock and the API returns them as naive strings, so "today" is the studio's
 * calendar date — the same date for every visitor, whatever the browser's zone.
 *
 * The zone is a build-time setting: `NEXT_PUBLIC_BUSINESS_TIMEZONE` (inlined
 * by Next at compile time), default Europe/Moscow. The e2e stand sets UTC to
 * stay in step with its UTC-dated seed. The backend keeps its own
 * `BUSINESS_TIMEZONE` — one zone in two settings until GH #732.
 *
 * A calendar date is represented as a `Date` at the machine's local midnight
 * whose fields (year, month, day) are the calendar date. Only the fields are
 * meaningful: `toISOString()` on such a value yields the UTC date and is off by
 * one day east of the machine's midnight — build date keys with
 * `calendarDateKey` instead.
 */

export const DEFAULT_BUSINESS_TIMEZONE = "Europe/Moscow";

function resolveBusinessTimezone(value: string | undefined): string {
  const candidate = value?.trim();
  if (!candidate) return DEFAULT_BUSINESS_TIMEZONE;
  try {
    // Throws a RangeError on an unknown zone name.
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    console.warn(
      `[business-time] unknown NEXT_PUBLIC_BUSINESS_TIMEZONE "${candidate}", using ${DEFAULT_BUSINESS_TIMEZONE}`,
    );
    return DEFAULT_BUSINESS_TIMEZONE;
  }
}

export const BUSINESS_TIMEZONE = resolveBusinessTimezone(
  process.env.NEXT_PUBLIC_BUSINESS_TIMEZONE,
);

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Studio wall clock of an instant, "YYYY-MM-DDTHH:MM" (GH #761): the "now"
 * the individual booking form counts the lead time from — the same scale
 * as the API's naive `start` strings. */
export function businessTimeKey(instant: Date = new Date()): string {
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    timeFormatter.formatToParts(instant).find((part) => part.type === type)?.value ?? "";
  return `${field("year")}-${field("month")}-${field("day")}T${field("hour")}:${field("minute")}`;
}

/** Studio wall clock to the second for local art-point visibility cutoffs. */
export function businessTimeSecondKey(instant: Date = new Date()): string {
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    timeSecondFormatter.formatToParts(instant).find((part) => part.type === type)?.value ?? "";
  return `${field("year")}-${field("month")}-${field("day")}T${field("hour")}:${field("minute")}:${field("second")}`;
}

const timeSecondFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Calendar date of the studio zone for an instant, as a "YYYY-MM-DD" key. */
export function businessDateKey(instant: Date = new Date()): string {
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    dateFormatter.formatToParts(instant).find((part) => part.type === type)?.value ?? "";
  return `${field("year")}-${field("month")}-${field("day")}`;
}

/** "YYYY-MM-DD" key of a calendar date, read from its fields. */
export function calendarDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** A "YYYY-MM-DD" key as a calendar date. */
export function dateFromKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/** Calendar date of the studio zone for an instant, as a calendar date. */
export function businessDate(instant: Date = new Date()): Date {
  return dateFromKey(businessDateKey(instant));
}

/** The calendar date `days` after (or, when negative, before) `date`. */
export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(date.getDate() + days);
  return result;
}

/** Same calendar date, compared by fields. */
export function isSameCalendarDate(a: Date, b: Date): boolean {
  return calendarDateKey(a) === calendarDateKey(b);
}
