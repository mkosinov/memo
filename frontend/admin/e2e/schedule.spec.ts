import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import {
  waitForScheduleReady,
  installReferenceWeekClock,
} from './fixtures/helpers';

/**
 * E2E tests for Schedule page: week navigation, today button,
 * activity cards, day columns, and drag-and-drop.
 *
 * Requires: dev server on :3001, backend on :8000
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Click the "next period" arrow in the topbar. */
async function clickNextWeek(page: import('@playwright/test').Page) {
  await page.locator('[data-testid="date-nav-next"]').click();
}

/** Click the "previous period" arrow in the topbar. */
async function clickPrevWeek(page: import('@playwright/test').Page) {
  await page.locator('[data-testid="date-nav-prev"]').click();
}

// ---------------------------------------------------------------------------
// Tests — Schedule Page
// ---------------------------------------------------------------------------

test.describe('Schedule — Week Navigation and UI', () => {
  test.beforeEach(async ({ page }) => {
    // GH #422: the page's «today» IS the reference week (install-before-
    // goto — must precede the beforeEach's first navigation). «Сегодня»
    // lands back on the seed week the grid opens on; the now-line renders
    // deterministically (10:00 > 09:00 grid start).
    await installReferenceWeekClock(page);
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);
  });

  test('the schedule scrolls vertically in week and day views', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const grid = page.getByTestId('schedule-grid-scroll');

    for (const view of ['week', 'day']) {
      if (view === 'day') {
        await page.getByTestId('week-day-header-0').click();
        await expect(page.locator('[data-testid^="day-view-column-"]').first()).toBeVisible();
      }

      // Wheel over the time scale, outside the overlapping-card carousel.
      await grid.hover({ position: { x: 30, y: 120 } });
      await page.mouse.wheel(0, 480);
      await expect.poll(() => grid.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    }
  });

  // ── 1. Week navigation — arrows change displayed week ──────────────────

  test('week navigation — arrows change displayed week', async ({ page }) => {
    const dateRange = page.locator('[data-testid="date-nav-text"]');
    await expect(dateRange).toBeVisible();

    const initialText = await dateRange.textContent();

    // Click next week arrow
    await clickNextWeek(page);

    // Date range should change — auto-retrying assert (#535 canon: a raw
    // one-shot read after a fixed 500ms sleep races the URL-driven
    // re-render under load and read a stale «1-7 июня» on a cold server).
    await expect(dateRange).not.toHaveText(initialText ?? '');

    // Click back to previous week
    await clickPrevWeek(page);

    // Should restore the original week (same auto-retry).
    await expect(dateRange).toHaveText(initialText ?? '');
  });

  // ── 2. Today button — returns to current week ──────────────────────────

  test('today button — returns to current week', async ({ page }) => {
    const dateRange = page.locator('[data-testid="date-nav-text"]');
    await expect(dateRange).toBeVisible();

    // The reference week (the page clock is pinned to it — beforeEach's
    // installReferenceWeekClock — so «сегодня» IS SEED_WEEK_MONDAY).
    const currentWeekText = await dateRange.textContent();

    // Navigate to different week
    await clickNextWeek(page);
    await page.waitForTimeout(500);

    const nextWeekText = await dateRange.textContent();
    expect(nextWeekText).not.toBe(currentWeekText);

    // Click today button
    await page.locator('button:has-text("Сегодня")').click();
    await page.waitForTimeout(500);

    // Should be back on current week
    const restoredText = await dateRange.textContent();
    expect(restoredText).toBe(currentWeekText);

    // Now-line renders only on current week AND only after 09:00 local time
    // (gridStartMinutes=540 → nowPos < 0 before 09:00 → component hides the line),
    // so we don't hard-assert here.
  });

  // ── 3. Activity cards — visible on schedule ────────────────────────────

  test('activity cards — visible on schedule', async ({ page }) => {
    const cards = page.locator('[data-testid^="activity-"]');

    // At least one activity card should be visible
    await expect(cards.first()).toBeVisible({ timeout: 15_000 });

    // Each card should have a quick-add button
    const firstCard = cards.first();
    await expect(firstCard.locator('[data-testid="btn-quick-add"]')).toBeVisible();
  });

  // ── 4. Day columns — 7 columns for Mon-Sun ────────────────────────────

  test('day columns — 7 columns for Mon-Sun', async ({ page }) => {
    await page.waitForSelector('[data-testid="center-content"]', { timeout: 15_000 });

    // Should have 7 day columns (0=Mon through 6=Sun)
    for (let i = 0; i < 7; i++) {
      await expect(page.locator(`[data-testid="day-column-${i}"]`)).toBeVisible();
    }
  });

  // ── 5. Drag and drop — activity moves (card still visible after drag) ─

  test('drag and drop — activity card remains visible after drag', async ({ page }) => {
    const firstCard = page.locator('[data-testid^="activity-"]').first();
    await expect(firstCard).toBeVisible({ timeout: 15_000 });

    const box = await firstCard.boundingBox();
    expect(box).not.toBeNull();

    // Activate draggable (need >5px movement for PointerSensor activation)
    const startX = box!.x + box!.width / 2;
    const startY = box!.y + box!.height / 2;
    const endY = startY + 120; // drag down by 120px (well past 5px threshold)

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    // Move in steps so @dnd-kit detects the drag gesture
    await page.mouse.move(startX, endY, { steps: 10 });
    await page.mouse.up();

    // Card should still be visible (either moved to new slot or snapped back)
    await expect(firstCard).toBeVisible();
  });

  // ── 6. Now-line — visible on current week after 09:00 local ────────────

  test('now-line — visible on current week (after 09:00 grid start)', async ({ page }) => {
    const nowLine = page.locator('[data-testid="now-line"]');

    // Component dependency: the schedule grid starts at 09:00 local
    // (gridStartMinutes = 540). Before 09:00 nowPos is negative and the
    // component legitimately hides the now-line (GH #247). The page clock
    // is pinned to the reference Monday 10:00 (beforeEach) — past the grid
    // start on the displayed (== page-current) week — so visibility is
    // deterministic, no wall-clock branch needed (GH #422).
    await expect(nowLine).toBeVisible({ timeout: 5_000 });
  });

  // ── 7. Week navigation — round trip integrity ──────────────────────────

  test('week navigation — multiple round trips preserve consistency', async ({ page }) => {
    const dateRange = page.locator('[data-testid="date-nav-text"]');
    await expect(dateRange).toBeVisible();

    const originalText = await dateRange.textContent();

    // Navigate forward twice
    await clickNextWeek(page);
    await page.waitForTimeout(300);
    await clickNextWeek(page);
    await page.waitForTimeout(300);

    const twoWeeksAhead = await dateRange.textContent();
    expect(twoWeeksAhead).not.toBe(originalText);

    // Navigate back twice — should return to original
    await clickPrevWeek(page);
    await page.waitForTimeout(300);
    await clickPrevWeek(page);
    await page.waitForTimeout(300);

    const restoredText = await dateRange.textContent();
    expect(restoredText).toBe(originalText);
  });
});
