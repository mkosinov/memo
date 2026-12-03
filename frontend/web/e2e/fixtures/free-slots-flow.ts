/**
 * free-slots-flow.ts — shared UI-path helpers for the #634 free-slots
 * specs (extracted from free-slots-capacity.spec.ts so the behavioural
 * spec and the visual-baseline spec drive the SAME route through the
 * product: «Завтра» calendar tab → card by data-card-id → detail
 * overlay ([data-testid="overlay-panel"]) → booking form (its own
 * [data-testid="booking-panel"] panel, #697) → tariff counters).
 *
 * Each helper RETURNS the locator the caller asserts on — the specs'
 * assertions stay in the specs (the behavioural spec's asserts are
 * unchanged by the extraction). Helpers that act ON a locator derive
 * the Page from it (`locator.page()`); only the entry point
 * (openTomorrowCard — it navigates before any locator exists) takes an
 * explicit `page`.
 */
import { expect } from 'playwright/test';
import type { Locator, Page } from 'playwright/test';
import { queryDBRow } from './db-query';
import type { TestActivity } from './admin-activity';

/** The first calendar day-strip button («Завтра») compiles the home
 * route on a cold Next dev server — the 30 s click timeout is the
 * compile headroom, not an action retry. */
const FIRST_HIT_TIMEOUT = 30_000;

/**
 * Open the home page, switch to the «Завтра» calendar tab and return
 * the activity's card (located by its data-card-id) once visible.
 */
export async function openTomorrowCard(
  page: Page,
  activityId: string,
): Promise<Locator> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Завтра' }).click({ timeout: FIRST_HIT_TIMEOUT });
  const card = page.locator(`[data-card-id="${activityId}"]`);
  await expect(card).toBeVisible();
  return card;
}

/**
 * Open the detail window by clicking the card; returns the overlay
 * panel locator ([data-testid="overlay-panel"]) once visible.
 */
export async function openDetailOverlay(card: Locator): Promise<Locator> {
  await card.click();
  const detail = card.page().locator('[data-testid="overlay-panel"]');
  await expect(detail).toBeVisible();
  return detail;
}

/**
 * Move from the detail window to the booking form («Участвовать»);
 * returns the form's panel locator once visible. #697: the booking
 * overlay opens ON TOP of the still-mounted detail — its panel carries
 * the dedicated booking-panel testid. Derives the Page from the
 * locator — the same convention as openDetailOverlay.
 */
export async function openBookingForm(detail: Locator): Promise<Locator> {
  await detail.getByRole('button', { name: 'Участвовать' }).click();
  const panel = detail.page().locator('[data-testid="booking-panel"]');
  await expect(panel).toBeVisible();
  return panel;
}

/** The tariff counter's «+» (Increase) button inside the booking form. */
export function tariffIncreaseButton(panel: Locator, tariffId: string): Locator {
  return panel
    .getByTestId(`tariff-counter-${tariffId}`)
    .getByRole('button', { name: 'Increase' });
}

// ── Cleanup drill ──────────────────────────────────────────────────────────

/**
 * The cascade leftover check (Task 1's «never a silent leak» drill,
 * shared by the free-slots behavioural and visual specs): after
 * deleteTestActivity the shared test DB must hold NO records for the
 * activity — API pre-bookings and any UI-created booking must not leak.
 * `bodyError` gates the throw exactly like the behavioural spec: LOUD
 * only when the test body went green — a cleanup finding never masks
 * the body's own failure.
 */
export function assertNoLeftoverRecords(
  activityId: string,
  bodyError: unknown,
): void {
  const leftover = queryDBRow(
    `SELECT id FROM records WHERE activity_id = '${activityId}'`,
  );
  if (leftover && bodyError === null) {
    throw new Error(
      `[free-slots] leftover records for activity ${activityId} — ` +
        'the activity delete cascade failed; the shared test DB leaked rows',
    );
  }
}

// ── Date labels for the visual spec's masks ────────────────────────────────
// The detail window and the booking form render TOMORROW's date
// (activity.dateFormatted) — live dates must never land in a baseline,
// so the visual spec masks those elements. The helpers below mirror the
// app's formatters exactly (frontend/web/app/lib/mappers/format.ts
// formatDate + buildSchedule.ts extractTime): under the pinned-UTC
// browser (playwright.config.ts timezoneId: 'UTC') string-slicing the
// same ISO fields is exactly equivalent and TZ-independent on the Node
// side. If the app format drifts, the mask locator matches NOTHING —
// and Playwright SILENTLY IGNORES a zero-match mask (the mask array is
// passed through unvalidated), so the caller MUST assert the mask
// target visible BEFORE the shot: assertMaskTargets below keeps that
// invariant in one place.

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
] as const;

/** «29 ноября» — the detail window's date span text. */
export function activityDateLabel(activity: TestActivity): string {
  const day = Number(activity.start.slice(8, 10));
  const month = Number(activity.start.slice(5, 7)) - 1;
  return `${day} ${MONTHS_GENITIVE[month]}`;
}

/** «29 ноября, 12:00» — the booking form's date line text. */
export function activityDateLineLabel(activity: TestActivity): string {
  return `${activityDateLabel(activity)}, ${activity.start.slice(11, 16)}`;
}

/**
 * Hard visibility guard for screenshot masks (Playwright 1.60): a mask
 * locator with ZERO matches is silently ignored — the mask array is
 * passed through unvalidated — so an unguarded mask neither fails nor
 * masks anything, and a drifted/missing date element would leak into a
 * re-recorded baseline (its day-to-day diffs absorbed under
 * maxDiffPixels). Every locator destined for toHaveScreenshot's `mask`
 * MUST go through here first: a missing/drifted target fails the test
 * BEFORE any screenshot is taken or compared.
 */
export async function assertMaskTargets(...locators: Locator[]): Promise<void> {
  for (const locator of locators) {
    await expect(locator).toBeVisible();
  }
}
