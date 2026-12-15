import { test, expect } from '../fixtures/test';
import type { Page } from '@playwright/test';
import { installReferenceWeekClock, clickActivityCard, closeModal } from '../fixtures/helpers';
import { queryDBRow, queryDBRows } from '../fixtures/db-query';
import { SEED_WEEK_MONDAY, SEED_WEEK_SUNDAY, addDaysIso } from '../fixtures/seed-week';
import { gotoMobileScheduleWeek } from './helpers';

/**
 * #808 scenario 1 — part «Неделя» (mobile week overview; spec
 * «Расписание — вид «Неделя»», plan Task 4 DoD).
 *
 * Covered here:
 *   - the location chip row filters the whole week through ?location=
 *     (URL is the source of truth — the param is asserted, not just the DOM);
 *   - the week scrolls horizontally with two day columns on screen and
 *     snaps one day per swipe (CSS scroll-snap);
 *   - a card tap opens the booking modal (the same modal the desktop card
 *     opens);
 *   - the desktop view selector, the date arrows and the stamp toggle are
 *     ABSENT below md (JS content branch — spec line 51: the markups never
 *     coexist, so absence = toHaveCount(0), not toBeHidden);
 *   - the location row is hidden on week cards (one location is chosen by
 *     the chip; the calendar popover trigger stays in the header).
 *
 * Data is resolved from the seeded reference week by business keys
 * (GH #491 style: SQL by location/activity rows of the fixed week
 * 2026-06-01…07) — no literal seed ids.
 */

/** Week-window predicate shared by all fixture queries. */
const IN_SEED_WEEK = `substr(a.start, 1, 10) BETWEEN '${SEED_WEEK_MONDAY}' AND '${SEED_WEEK_SUNDAY}'`;

/** A location that has activities in the seeded week (chip-filter target). */
function resolveWeekLocation(): { id: string; chip_label: string; title: string; short_title: string | null } {
    const row = queryDBRow(
    `SELECT l.id, l.title, l.short_title,
            COALESCE(NULLIF(trim(l.short_title), ''), l.title) AS chip_label
     FROM locations l
     WHERE EXISTS (
       SELECT 1 FROM activities a
       WHERE a.location_id = l.id AND ${IN_SEED_WEEK}
     )
     LIMIT 1`,
  );
  if (!row) throw new Error('mobile week spec: no seeded location with activities in the reference week');
  return row as { id: string; chip_label: string; title: string; short_title: string | null };
}

function weekActivityIds(locationId?: string): string[] {
  // NB: activities have NO soft-delete column (models/activity.py — plain
  // AbstractModel, deletion is hard/deferred) — every row is a live activity.
  const rows = queryDBRows(
    `SELECT a.id FROM activities a
     WHERE ${IN_SEED_WEEK}
     ${locationId ? `AND a.location_id = '${locationId}'` : ''}
     ORDER BY a.start, a.id`,
  );
  return rows.map((r) => String(r.id));
}

async function expectOnMobileWeek(page: Page): Promise<void> {
  await expectDesktopChromeAbsent(page);
  // Two day columns fit the viewport («сегодня + завтра» рядом); seven exist.
  await expect(page.getByTestId('mobile-week-scroll')).toBeVisible();
  // Exact column testids only — the header buttons share the
  // `mobile-week-day-` prefix (`mobile-week-day-header-<i>`), so the bare
  // prefix match counts 14, not 7.
  await expect(
    page.locator('[data-testid^="mobile-week-day-"]:not([data-testid^="mobile-week-day-header-"])'),
  ).toHaveCount(7);
}

/** Below md the desktop chrome is branch-REMOVED (JS), not CSS-hidden. */
async function expectDesktopChromeAbsent(page: Page): Promise<void> {
  await expect(page.getByTestId('view-selector')).toHaveCount(0);
  await expect(page.getByTestId('date-nav-prev')).toHaveCount(0);
  await expect(page.getByTestId('date-nav-next')).toHaveCount(0);
  await expect(page.getByTestId('stamp-toggle')).toHaveCount(0);
  // The calendar popover STAYS in the header (spec line 70).
  await expect(page.getByTestId('date-nav-text')).toBeVisible();
}

test.describe('#808 scenario 1 — вид «Неделя»', () => {
  test.beforeEach(async ({ page }) => {
    // Pin «today» to the seed's reference Monday (install-before-goto):
    // the initial scroll and the today-highlight become deterministic.
    await installReferenceWeekClock(page);
  });

  test('mobile week renders instead of the desktop grid; desktop chrome is absent', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    await expectOnMobileWeek(page);

    // JS content branch: the desktop week grid is NOT in the DOM (not merely
    // hidden — spec line 51: обе разметки одновременно в DOM не живут).
    await expect(page.getByTestId('day-column-0')).toHaveCount(0);
  });

  test('tapping a location chip filters the whole week and writes ?location=', async ({ page }) => {
    await gotoMobileScheduleWeek(page);
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    const location = resolveWeekLocation();
    const locationIds = weekActivityIds(location.id);
    const otherId = weekActivityIds().find((id) => !locationIds.includes(id));
    expect(otherId, 'the seed week must span more than one location').toBeDefined();

    // Tap the chip of the target location.
    const chip = page
      .locator('[data-testid="mobile-week-location-chip"]')
      .filter({ hasText: location.chip_label });
    await expect(chip).toBeVisible();
    await chip.tap();

    // URL is the source of truth (?location=<id>, written with replace).
    // router.replace updates the address bar ASYNCronously — a bare
    // page.url() read races it; poll until the param lands.
    await expect
      .poll(() => new URL(page.url()).searchParams.get('location'), { timeout: 5_000 })
      .toBe(location.id);

    // The chip is marked active; every rendered card belongs to the chosen
    // location; the other location's card is gone (auto-retrying asserts).
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid^="activity-"]')).toHaveCount(locationIds.length);
    await expect(page.getByTestId(`activity-${locationIds[0]}`)).toBeVisible();
    await expect(page.getByTestId(`activity-${otherId}`)).toHaveCount(0);

    // Tapping the active chip clears the filter — the full week returns and
    // the URL loses the param (same async-replace race → poll).
    await chip.tap();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('location'), { timeout: 5_000 })
      .toBeNull();
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();
    await expect(page.getByTestId(`activity-${otherId}`)).toBeVisible();
  });

  test('week cards do NOT render the location row', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    const location = resolveWeekLocation();
    const activityId = weekActivityIds(location.id)[0];
    const card = page.getByTestId(`activity-${activityId}`);
    await expect(card).toBeVisible();

    // The location (chip label AND raw title) appears nowhere inside the
    // card — the pin row is hidden; the chips row above may still show it.
    await expect(card).not.toContainText(location.chip_label);
    await expect(card).not.toContainText(location.title);
  });

  test('a swipe scrolls the week exactly one day (scroll-snap columns)', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // Clock is pinned to the reference Monday — today's column is the first,
    // so the week starts unscrolled («сегодня + завтра» рядом).
    await expect(page.getByTestId('mobile-week-view')).toHaveAttribute('data-initial-day', '0');

    const scroller = page.getByTestId('mobile-week-scroll');
    const width = (await scroller.boundingBox())?.width ?? 0;
    expect(width).toBeGreaterThan(0);
    // Two columns on screen: one day column is half the scroller.
    const column = await page.getByTestId('mobile-week-day-0').boundingBox();
    expect(column?.width ?? 0).toBeCloseTo(width / 2, 0);

    // A horizontal swipe of one column snaps to the next day boundary
    // (scroll-snap-mandatory; programmatic scroll settles the same way).
    await scroller.evaluate((el) => el.scrollBy({ left: el.clientWidth / 2 }));
    await expect
      .poll(async () => scroller.evaluate((el) => el.scrollLeft), { timeout: 5_000 })
      .toBeGreaterThan(width / 2 - 5);
  });

  test('tapping a card opens the booking modal', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    const activityId = weekActivityIds()[0];
    const card = page.getByTestId(`activity-${activityId}`);
    await expect(card).toBeVisible();

    // Real user interaction (desktop helper: click with a dispatch fallback
    // against the dnd distance constraint) + waits for the modal's records
    // fetch — the same modal the desktop card opens.
    await clickActivityCard(page, card);
    await expect(page.getByTestId('activity-details-modal')).toBeVisible();

    await closeModal(page);
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });
});

test.describe('#808 — cold load on a mid-week «today» (initial scroll)', () => {
  test('a cold load with today mid-week opens on «сегодня + завтра», not Monday', async ({ page }) => {
    // Pin «today» to the seed week's WEDNESDAY (install-before-goto, same
    // rule as installReferenceWeekClock). The Monday clock of the other
    // tests would take the initialDay <= 0 no-op path — only a mid-week
    // today exercises the initial positioning. 10:00Z is past the 09:00
    // grid start and the browser TZ is pinned to UTC (playwright.config).
    const referenceWednesday = addDaysIso(SEED_WEEK_MONDAY, 2);
    await page.clock.install({ time: `${referenceWednesday}T10:00:00Z` });

    await gotoMobileScheduleWeek(page);

    // The view knows today is Wednesday (column index 2)…
    await expect(page.getByTestId('mobile-week-view')).toHaveAttribute('data-initial-day', '2');

    // …and the first screen is «сегодня + завтра»: the cold load mounts the
    // scroller only after the loading state clears, and it must position on
    // today's column — Monday's column scrolled out of the viewport.
    await expect(page.getByTestId('mobile-week-day-2')).toBeInViewport();
    await expect(page.getByTestId('mobile-week-day-0')).not.toBeInViewport();
  });
});
