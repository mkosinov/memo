/** Calendar helpers of the home-page day strip (#727): the labels the chips
 * render, a chip's role-name matcher and a UTC ISO date N days ahead. The
 * page's calendar zone is a build-time setting (GH #727); the e2e stand sets
 * it to UTC (scripts/e2e-stack.sh) and the web playwright config runs the
 * browser in UTC too, so "today" here and in the page agree. */

/** RU day abbreviations — CalendarLine's chip labels (stand zone = UTC). */
export const RU_DAY_NAMES = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

/** UTC ISO date `daysAhead` from now — the stand's zone is UTC, so this is
 * the page's own calendar date N days ahead. */
export function isoDateDaysAhead(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
}

/** Role-name matcher for the numbered calendar chip of a UTC ISO date.
 * The chip renders the day name UPPERCASED by CSS with a line break
 * before the number (accessible name «ПТ 13») — match case-insensitively
 * on whitespace-flexible text. */
export function dayChipName(isoDate: string): RegExp {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return new RegExp(
    `^${RU_DAY_NAMES[date.getUTCDay()]}\\s+${date.getUTCDate()}$`,
    'i',
  );
}
