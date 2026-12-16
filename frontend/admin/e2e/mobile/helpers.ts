import { expect, type Locator, type Page } from '@playwright/test';
import { SEED_WEEK_MONDAY } from '../fixtures/seed-week';

/**
 * Shared helpers for the mobile e2e project (#808, spec «Тесты» §E2E project
 * `mobile`). Kept deliberately small — only what is obviously shared across
 * the mobile scenarios (1–4 + manifest); each spec's specifics stay in its
 * file. Tasks 4–7 extend this module only for genuinely repeated mechanics.
 *
 * Project context: the `mobile` project is Chromium at MOBILE_VIEWPORT with
 * isMobile/hasTouch emulation, the SAME storageState as desktop (globalSetup
 * session). The shell switches desktop/mobile markups by CSS classes only —
 * BOTH markups live in the DOM — which is why "desktop control is absent"
 * means toBeHidden(), not toHaveCount(0).
 */

/** Mobile viewport of the `mobile` project (spec: Chromium 390×844). */
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

/**
 * Open the mobile drawer: hamburger in the mobile header → the shared Drawer.
 * Uses tap() — the project has hasTouch: true, and on a desktop-project run
 * (no touch) tap fails loudly instead of silently exercising the wrong shell.
 * Returns the drawer panel locator.
 */
export async function openMobileDrawer(page: Page): Promise<Locator> {
  const menuBtn = page.locator('[data-testid="mobile-menu-btn"]');
  await expect(menuBtn).toBeVisible();
  await menuBtn.tap();
  const drawer = page.locator('[data-testid="mobile-drawer"]');
  await expect(drawer).toBeVisible();
  return drawer;
}

/**
 * Assert a desktop-only control is ABSENT on the mobile viewport. The shell
 * switch is CSS-only (both markups in the DOM), so absence = hidden —
 * toBeHidden() also passes when the element does not exist at all.
 */
export async function expectDesktopOnlyAbsent(locator: Locator): Promise<void> {
  await expect(locator).toBeHidden();
}

/**
 * #808 Task 4: deep-link the MOBILE week view of the given date. The
 * schedule content branches in JS (spec line 51 — the two markups never
 * coexist), so the mobile view itself is the landing marker; the desktop
 * grid (`day-column-*`) must not render below md. Cards rely on locator
 * auto-waiting, like the desktop gotoScheduleWeek.
 */
export async function gotoMobileScheduleWeek(page: Page, date: string = SEED_WEEK_MONDAY): Promise<void> {
  await page.goto(`/schedule?view=week&date=${date}`);
  await page.waitForSelector('[data-testid="mobile-week-view"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="mobile-week-scroll"]', { timeout: 10_000 });
}

/**
 * #808 Task 5: deep-link the MOBILE day view of the given date — the Day
 * twin of {@link gotoMobileScheduleWeek}. The schedule content branches in
 * JS (both markups never coexist), so `mobile-day-view` is the landing
 * marker; `mobile-day-scroll` (the columns canvas) proves the loading state
 * has cleared — columns may legitimately be zero on an empty day, so the
 * scroll container is the last always-present anchor. `col` carries the day
 * column mode (?col=locations|masters — #808 acceptance: the day view is
 * available «по мастерам» too); omit it for the default locations mode.
 */
export async function gotoMobileScheduleDay(
  page: Page,
  date: string = SEED_WEEK_MONDAY,
  col?: 'locations' | 'masters',
): Promise<void> {
  await page.goto(`/schedule?view=day&date=${date}${col ? `&col=${col}` : ''}`);
  await page.waitForSelector('[data-testid="mobile-day-view"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="mobile-day-scroll"]', { timeout: 10_000 });
}

/**
 * #808 Task 4/5: assert the desktop-only schedule chrome is ABSENT below md.
 * The schedule page's chrome (Topbar) branches in JS on the same
 * `useIsMobile` hook as the content (Topbar's `desktopOnly` guard), so the
 * controls are NOT in the DOM — absence = toHaveCount(0), not toBeHidden
 * (the general shell rule in this module's header does NOT apply to the
 * schedule chrome; see Topbar.tsx line ~77). `date-nav-text` STAYS — the
 * date label lives in the mobile header too (spec line 70). The view
 * selector ALSO stays on phones since acceptance 16.12 (owner decision: the
 * implicit switching felt inconvenient) — it is not desktop chrome anymore.
 */
export async function expectDesktopChromeAbsent(page: Page): Promise<void> {
  await expect(page.getByTestId('date-nav-prev')).toHaveCount(0);
  await expect(page.getByTestId('date-nav-next')).toHaveCount(0);
  await expect(page.getByTestId('stamp-toggle')).toHaveCount(0);
  await expect(page.getByTestId('date-nav-text')).toBeVisible();
  // The desktop selector lives in the mobile topbar now — its presence here
  // is asserted by the specs that exercise it (not chrome-absence material).
}
