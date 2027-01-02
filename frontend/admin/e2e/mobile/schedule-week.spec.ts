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
 *   - the topbar «Локации» filter narrows the whole week to the chosen
 *     location (acceptance 16.12: the dedicated chip row was removed —
 *     the compact topbar filter is the single location filter; its state is
 *     session-only React state, so the DOM is asserted, not the URL);
 *   - the week scrolls horizontally with two day columns on screen and
 *     settles one day per swipe (acceptance 16.12: touch-action none + the
 *     manual pan engine useTouchPanScroll — axis lock, momentum, column
 *     snap settle; a programmatic scroll exercises the same scroller);
 *   - a card tap opens the booking modal (the same modal the desktop card
 *     opens);
 *   - the date arrows and the stamp toggle are ABSENT below md (JS content
 *     branch — spec line 51: the markups never coexist, so absence =
 *     toHaveCount(0), not toBeHidden); the desktop view selector RENDERS on
 *     phones since acceptance 16.12 (owner decision);
 *   - the location row is BACK on week cards (owner request 16.12: with
 *     the chips gone a week column mixes locations, the row carries real
 *     information); the calendar popover trigger stays in the header.
 *
 * Data is resolved from the seeded reference week by business keys
 * (GH #491 style: SQL by location/activity rows of the fixed week
 * 2026-06-01…07) — no literal seed ids.
 */

/** Week-window predicate shared by all fixture queries. */
const IN_SEED_WEEK = `substr(a.start, 1, 10) BETWEEN '${SEED_WEEK_MONDAY}' AND '${SEED_WEEK_SUNDAY}'`;

/** A location that has activities in the seeded week (filter target). */
function resolveWeekLocation(): { id: string; card_label: string; title: string; short_title: string | null } {
    const row = queryDBRow(
    `SELECT l.id, l.title, l.short_title,
            COALESCE(NULLIF(trim(l.short_title), ''), l.title) AS card_label
     FROM locations l
     WHERE EXISTS (
       SELECT 1 FROM activities a
       WHERE a.location_id = l.id AND ${IN_SEED_WEEK}
     )
     LIMIT 1`,
  );
  if (!row) throw new Error('mobile week spec: no seeded location with activities in the reference week');
  return row as { id: string; card_label: string; title: string; short_title: string | null };
}

/** The FULL location dictionary — the filter starts ALL-selected, so
    narrowing to one location means unchecking every OTHER row. */
function resolveAllLocations(): Array<{ id: string; title: string }> {
  const rows = queryDBRows('SELECT id, title FROM locations ORDER BY title');
  if (rows.length < 2) throw new Error('mobile week spec: the location dictionary must span ≥2 rows');
  return rows as Array<{ id: string; title: string }>;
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

/** Below md the desktop-only chrome is branch-REMOVED (JS), not CSS-hidden. */
async function expectDesktopChromeAbsent(page: Page): Promise<void> {
  await expect(page.getByTestId('date-nav-prev')).toHaveCount(0);
  await expect(page.getByTestId('date-nav-next')).toHaveCount(0);
  await expect(page.getByTestId('stamp-toggle')).toHaveCount(0);
  // The calendar popover STAYS in the header (spec line 70).
  await expect(page.getByTestId('date-nav-text')).toBeVisible();
  // The view selector stays too since acceptance 16.12 (owner decision) —
  // its mobile presence is exercised in the day spec, not re-asserted here.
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

  test('the topbar «Локации» filter narrows the week to the chosen location', async ({ page }) => {
    await gotoMobileScheduleWeek(page);
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    const location = resolveWeekLocation();
    const locationIds = weekActivityIds(location.id);
    const otherId = weekActivityIds().find((id) => !locationIds.includes(id));
    expect(otherId, 'the seed week must span more than one location').toBeDefined();

    // The compact topbar filter: the icon trigger keeps its aria-label while
    // the label text is hidden below md (MultiSelect compactBelowMd).
    const trigger = page.getByRole('button', { name: 'Локации', exact: true });
    await expect(trigger).toBeVisible();
    await trigger.tap();

    // The filter initializes ALL-SELECTED (ScheduleDataContext seeds it with
    // the full dictionary once loaded — the desktop semantic «unchecked =
    // hidden»; a fresh state shows NO badge because count === total).
    // Narrowing to ONE location = unchecking every OTHER row.
    for (const other of resolveAllLocations()) {
      if (other.id === location.id) continue;
      const otherOption = page.getByTestId(`multiselect-option-${other.id}`);
      await expect(otherOption).toBeVisible();
      await otherOption.tap();
    }

    // The filter state is SESSION-ONLY (ScheduleViewContext useState) —
    // no URL write. The narrowed selection shows in the trigger's badge.
    await expect(trigger).toContainText('1/');
    // Every rendered card belongs to the chosen location; the other
    // location's card is gone (auto-retrying asserts).
    await expect(page.locator('[data-testid^="activity-"]')).toHaveCount(locationIds.length);
    await expect(page.getByTestId(`activity-${locationIds[0]}`)).toBeVisible();
    await expect(page.getByTestId(`activity-${otherId}`)).toHaveCount(0);

    // Re-checking the unchecked rows restores the full selection — the
    // badge disappears (count === total again) and the whole week returns.
    for (const other of resolveAllLocations()) {
      if (other.id === location.id) continue;
      await page.getByTestId(`multiselect-option-${other.id}`).tap();
    }
    await expect(trigger).not.toContainText('1/');
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();
    await expect(page.getByTestId(`activity-${otherId}`)).toBeVisible();
  });

  test('week cards DO render the location row (the chips are gone)', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    const location = resolveWeekLocation();
    const activityId = weekActivityIds(location.id)[0];
    const card = page.getByTestId(`activity-${activityId}`);
    await expect(card).toBeVisible();

    // Owner request 16.12: a week column mixes locations, so the card's
    // location row carries real information again — the pin row shows the
    // short title (falling back to the full title, the ActivityCard lexicon).
    await expect(card).toContainText(location.card_label);
  });

  test('a swipe scrolls the week exactly one day (pan scroller with column settle)', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // Clock is pinned to the reference Monday — today's column is the first,
    // so the week starts unscrolled («сегодня + завтра» рядом).
    await expect(page.getByTestId('mobile-week-view')).toHaveAttribute('data-initial-day', '0');

    const scroller = page.getByTestId('mobile-week-scroll');
    const width = (await scroller.boundingBox())?.width ?? 0;
    expect(width).toBeGreaterThan(0);
    // Two columns on screen: one day column is half the scroller (the time
    // ruler is a sibling pane and does not enter this box).
    const column = await page.getByTestId('mobile-week-day-0').boundingBox();
    expect(column?.width ?? 0).toBeCloseTo(width / 2, 0);

    // Acceptance 16.12: touch-action none — the manual pan engine
    // (useTouchPanScroll) owns touch gestures (axis lock, momentum, column
    // snap settle); a programmatic half-column scroll exercises the same
    // scroller and settles on the next day boundary.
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

test('a firm second swipe at the week edge navigates one week and lands at the near edge', async ({ page }) => {
  await installReferenceWeekClock(page);
  await gotoMobileScheduleWeek(page);
  const scroller = page.getByTestId('mobile-week-scroll');
  const cdp = await page.context().newCDPSession(page);
  const swipe = async (direction: 'next' | 'previous') => {
    const box = (await scroller.boundingBox())!;
    const startX = box.x + box.width * (direction === 'next' ? 0.8 : 0.2);
    const endX = box.x + box.width * (direction === 'next' ? 0.2 : 0.8);
    const y = box.y + Math.min(box.height / 2, 60);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: endX, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth - el.clientWidth; });
  await expect.poll(() => scroller.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(3);
  await swipe('next');
  await expect(page).toHaveURL(new RegExp(`date=${addDaysIso(SEED_WEEK_MONDAY, 7)}`));
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeLessThan(3);
  await swipe('previous');
  await expect(page).toHaveURL(new RegExp(`date=${SEED_WEEK_MONDAY}`));
  await expect.poll(() => scroller.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(3);
  await cdp.detach();
});
