/**
 * studio-clock.ts — the two studio clocks the #765 lead-window fixtures
 * need: the BACKEND's business «сейчас» (the window math) and the SITE's
 * calendar zone (the day tabs). Planting times derive from the backend
 * clock instead of fixed times-of-day — the GH #708 lesson (a fixed slot
 * like «today 23:30» falls inside the booking lead window when CI runs
 * late).
 *
 * The stand is zone-split BY DESIGN:
 * - BACKEND: `business_now()` is `datetime.now(ZoneInfo(settings.BUSINESS_TIMEZONE))`
 *   (src/util/business_time.py) — the IANA zone from the config default
 *   `Europe/Moscow` (backend/src/core/config.py; backend/.env.test does
 *   NOT override it, and ZoneInfo ignores the process TZ env), so the
 *   window predicates compare the naive `activity.start` against MOSCOW
 *   wall time on ANY container. `E2E_BACKEND_BUSINESS_TIMEZONE` is the
 *   escape hatch for a stand that pins the setting differently.
 * - SITE: the calendar/day-tab zone the web dev server is built with —
 *   the stand pins `NEXT_PUBLIC_BUSINESS_TIMEZONE=UTC`
 *   (scripts/e2e-stack.sh, playwright.config.ts timezoneId: 'UTC'; the
 *   calendar.ts fixture documents the same contract). The site groups
 *   cards by the naive date part of `start` under ITS zone, so the tab
 *   math runs on UTC.
 *
 * The split is harmless for the #765 offsets (≤ 2×lead ≈ hours): a
 * planting's naive date is provably always the site's today or tomorrow,
 * whichever tab exists (see tabForDate).
 *
 * IMPORT-TIME RULE (seed-ids donor): never call at module scope —
 * resolve inside test bodies only.
 */

/** The backend's business zone — the #765 window clock (see header). */
const BACKEND_BUSINESS_ZONE =
  process.env.E2E_BACKEND_BUSINESS_TIMEZONE?.trim() || 'Europe/Moscow';

/** The site's calendar zone on the stand (see header). */
const SITE_ZONE = 'UTC';

/** "YYYY-MM-DDTHH:MM" wall time of an instant in `zone` — the format of
 * the site's businessTimeKey (app/lib/business-time.ts), which this
 * helper mirrors for the Node side (the e2e cannot import the site's
 * module: its zone is baked from the WEB process env at build time,
 * absent from the test process). */
function zonedKey(instant: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${field('year')}-${field('month')}-${field('day')}T${field('hour')}:${field('minute')}`;
}

export interface StudioSlot {
  /** "YYYY-MM-DD" of the naive start (business calendar). */
  date: string;
  /** "HH:MM" wall-clock start. */
  time: string;
}

/**
 * A naive start `offsetMinutes` ahead of the BACKEND's business «сейчас»
 * (Europe/Moscow on the stand), FLOORED to the minute (activity starts
 * are minute-precision "HH:MM"). Flooring pulls the start marginally
 * EARLIER — deeper into the window for in-window plantings, and still a
 * full lead beyond the cutoff for out-of-window ones (callers keep ≥
 * one lead of margin).
 */
export function studioSlot(offsetMinutes: number): StudioSlot {
  const flooredMs =
    Math.floor((Date.now() + offsetMinutes * 60_000) / 60_000) * 60_000;
  const key = zonedKey(new Date(flooredMs), BACKEND_BUSINESS_ZONE);
  return { date: key.slice(0, 10), time: key.slice(11, 16) };
}

/** The SITE's calendar date key for «сегодня» ("YYYY-MM-DD"). */
export function studioToday(): string {
  return zonedKey(new Date(), SITE_ZONE).slice(0, 10);
}

/** The CalendarLine tab label that selects a naive-start date: compare
 * against the SITE's calendar (its today/tomorrow tabs). The #765
 * offsets are ≤ a few hours, so a planting's business date is always
 * the site's today or tomorrow — anything else is a stand drift, and
 * the error is loud instead of a guessed chip. */
export function tabForDate(date: string): 'Сегодня' | 'Завтра' {
  const today = studioToday();
  if (date === today) return 'Сегодня';
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  if (date === tomorrow) return 'Завтра';
  throw new Error(
    `[studio-clock] no CalendarLine tab for ${date} (site today is ${today}, ` +
      `backend business zone ${BACKEND_BUSINESS_ZONE}) — the #765 offsets ` +
      'must land on the site today or tomorrow',
  );
}
