import { test, expect } from '../fixtures/test';
import { installReferenceWeekClock } from '../fixtures/helpers';
import { SEED_WEEK_MONDAY } from '../fixtures/seed-week';
import { gotoMobileScheduleWeek, gotoMobileScheduleDay } from './helpers';

/**
 * #808 Task 9 — MOBILE visual regression (the mobile twin of the desktop
 * visual-regression.spec.ts, project `mobile`, 390×844): the four surfaces
 * the spec names — «Неделя», «День», record cards, the fullscreen create
 * modal. Baselines live in ./visual-regression.spec.ts-snapshots/ and are
 * written ONLY by the update-snapshots.yml workflow (scope=admin covers the
 * mobile leg) on the CI runner image — local runs are environment noise
 * (#278), so VISUAL_SPECS filtering (playwright.config.ts) keeps this file
 * out of every local run unless E2E_VISUAL=1 opts in deliberately.
 *
 * Determinism contract (mirrors the desktop spec):
 *   - the auto seedReset fixture restores the canonical seed before every
 *     test, so every surface shows seed data only;
 *   - the clock is pinned to the seed's reference Monday (10:00Z, browser
 *     TZ is UTC per playwright.config) BEFORE goto — the week's initial
 *     scroll, the today highlight and the current-time line (drawn from the
 *     faked Date) are all deterministic;
 *   - the Next.js dev overlay is hidden declaratively via
 *     expect.toHaveScreenshot.stylePath (playwright.config.ts).
 *
 * Baseline updates: `gh workflow run update-snapshots.yml --ref <branch>`
 * (see docs/tests_workflow.md — baselines are never written by hand).
 */

/**
 * Mobile landing for /records: the desktop waitForRecordsReady waits for a
 * `table`, which the mobile JS branch never renders — the landing marker is
 * the first mobile surface (a card or the empty state), like the mobile
 * records.spec's twin (kept file-local per the helpers' rule).
 */
async function gotoMobileRecords(page: import('@playwright/test').Page, query = '') {
  await page.goto(`/records${query}`);
  await page.waitForSelector('h1:has-text("Управление записями")', { timeout: 60_000 });
  await page.waitForSelector(
    '[data-testid="records-mobile-empty"], [data-testid^="record-card-"]',
    { timeout: 30_000 },
  );
}

test.beforeEach(async ({ page }) => {
  // Pin «today» to the seed's reference Monday (install-before-goto): the
  // week starts unscrolled on «сегодня + завтра», the today highlight lands
  // on the first column, and the current-time line sits at 10:00.
  await installReferenceWeekClock(page);
});

test.describe('#808 mobile visual regression', () => {
  test('mobile week view — «сегодня + завтра», ruler, seed cards', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // The initial position is the deterministic anchor: today's column is
    // the first (pinned Monday) and the restore-proof effect keeps the
    // scroller there for ~1.5 s — the shot fires well inside that window.
    await expect(page.getByTestId('mobile-week-view')).toHaveAttribute('data-initial-day', '0');
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-week.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });

  test('mobile day view — busy location columns, seed cards', async ({ page }) => {
    await gotoMobileScheduleDay(page, SEED_WEEK_MONDAY);

    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-day.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });

  test('mobile records — record cards list (seed data)', async ({ page }) => {
    await gotoMobileRecords(page);

    // Guard: the seed carries records on the reference week — never let this
    // baseline silently capture the «Нет записей» empty state (the desktop
    // records-table-filled test's rule, applied to the card list).
    await expect(page.locator('[data-testid^="record-card-"]').first()).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-records.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });

  test('mobile create modal — fullscreen stage from the header «+»', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // The header «+» opens the create form with NO substitution (the day
    // spec's scenario-3 entry) — the most deterministic modal state (no
    // slot/date prefill varies with the press position).
    const createBtn = page.getByTestId('mobile-create-btn');
    await expect(createBtn).toBeVisible();
    await createBtn.tap();

    await expect(page.getByTestId('activity-details-modal')).toBeVisible();
    await expect(page.getByTestId('activity-details-modal-container')).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-create-modal.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });
});
