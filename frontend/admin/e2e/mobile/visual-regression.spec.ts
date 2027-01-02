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
 *   - the clock is pinned BEFORE goto (10:00Z, browser TZ is UTC per
 *     playwright.config) to the week the surface's seed data lives on: the
 *     schedule tests pin the reference Monday 2026-06-01 (schedule
 *     activities' functional week — the week's initial scroll, today
 *     highlight and current-time line all become deterministic), the records
 *     test pins 2026-06-15 (WEEK_FIXED_START — where the records seed
 *     r1..r6 lives, the desktop visual spec's pin);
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

test.describe('#808 mobile visual regression', () => {
  // Clock pins per test (install BEFORE goto — clock.install injects an init
  // script): the schedule surfaces pin «today» to the seed's reference Monday
  // 2026-06-01 (the schedule activities' functional week), the records test
  // pins 2026-06-15 (WEEK_FIXED_START — the records seed r1..r6's week, the
  // desktop visual spec's pin).

  test('mobile week view — «сегодня + завтра», ruler, seed cards', async ({ page }) => {
    await installReferenceWeekClock(page);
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

  test('mobile day view — location columns (all active, filters), seed cards', async ({ page }) => {
    await installReferenceWeekClock(page);
    // The SPEC-NAMED day surface is the locations mode; pinned explicitly —
    // the URL hook defaults ?view=day to col=masters (desktop #138 default).
    await gotoMobileScheduleDay(page, SEED_WEEK_MONDAY, 'locations');

    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-day.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });

  test('mobile records — record cards list (seed data)', async ({ page }) => {
    // The records seed (r1..r6) lives on WEEK_FIXED_START = 2026-06-15 — pin
    // «today» there so the default period covers it (the desktop visual
    // spec's pin; the schedule beforeEach above pinned 2026-06-01 — a per-
    // test override is the only way to serve both seeds in one file).
    await page.clock.install({ time: '2026-06-15T10:00:00Z' });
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

  test('mobile create modal — fullscreen stage from a long press', async ({ page }) => {
    await installReferenceWeekClock(page);
    await gotoMobileScheduleWeek(page);
    const canvas = page.locator('[data-testid="mobile-week-day-0"] > div.relative');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Week canvas has no bounding box');
    const press = { clientX: box.x + 60, clientY: box.y + 10, isPrimary: true, pointerId: 1 };
    await canvas.dispatchEvent('pointerdown', press);
    await page.waitForTimeout(1300);
    await canvas.dispatchEvent('pointerup', press);

    await expect(page.getByTestId('activity-details-modal')).toBeVisible();
    await expect(page.getByTestId('activity-details-modal-container')).toBeVisible();

    await expect(page).toHaveScreenshot('mobile-create-modal.png', {
      fullPage: false,
      maxDiffPixels: 2000,
    });
  });

  test('mobile activity settings — compact field rows', async ({ page }) => {
    const { clickActivityCard } = await import('../fixtures/helpers');
    await installReferenceWeekClock(page);
    await gotoMobileScheduleDay(page, SEED_WEEK_MONDAY, 'locations');
    const card = page.locator('[data-testid^="activity-"]').first();
    await expect(card).toBeVisible();
    await clickActivityCard(page, card);
    await page.getByTestId('tab-settings').tap();
    const settings = page.getByTestId('settings-tab');
    await expect(settings).toBeVisible();
    const [date, toggle, service, seats, duration, age, location, master] = await Promise.all([
      settings.getByTestId('input-datetime').boundingBox(),
      settings.getByTestId('toggle-private').boundingBox(),
      settings.getByTestId('select-service').boundingBox(),
      settings.getByTestId('input-capacity').boundingBox(),
      settings.getByTestId('input-duration').boundingBox(),
      settings.getByTestId('age-display').boundingBox(),
      settings.getByTestId('select-location').boundingBox(),
      settings.getByTestId('settings-row-master-location').locator('div').first().boundingBox(),
    ]);
    expect(date && toggle && service && seats && duration && age && location && master).toBeTruthy();
    expect(toggle!.x).toBeGreaterThan(date!.x + date!.width);
    expect(toggle!.y).toBeLessThan(date!.y + date!.height);
    expect(service!.y).toBeGreaterThan(date!.y);
    expect(seats!.x).toBeLessThan(duration!.x);
    expect(duration!.x).toBeLessThan(age!.x);
    expect(seats!.y).toBeCloseTo(duration!.y, 0);
    expect(duration!.y).toBeCloseTo(age!.y, 0);
    expect(location!.y).toBeLessThan(master!.y);
    await expect(settings.getByLabel('Мест', { exact: true })).toBeVisible();
    await expect(page).toHaveScreenshot('mobile-activity-settings.png', { fullPage: false, maxDiffPixels: 2000 });
  });
});
