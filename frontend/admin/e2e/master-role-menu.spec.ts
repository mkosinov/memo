/**
 * master-role-menu.spec.ts — GH #809 (rewritten from the GH #263 S4 shape):
 * the master menu is EXACTLY two items and every route outside the master
 * whitelist answers with the «Нет доступа» screen.
 *
 * Uses the live master session (useMasterSession → storageState logged in by
 * globalSetup, +79990000002/master12345, linked staff card m1).
 *
 * Covered:
 *  - menu filtering — the sidebar renders «Расписание» + «Мои записи» ONLY
 *    (the /records route keeps the role-dependent label); «Клиенты», the
 *    «Справочники» collapsible, «Мастера», «Фото» and «Журнал» are gone;
 *  - the whitelist guard — every former section (directories, «Фото»,
 *    «Клиенты», former blacklist entries) deep-links to NoAccessScreen
 *    (data-testid="no-access"), the URL stays (no redirect), and the
 *    section's own UI never mounts.
 *
 * The old S4c «read-only services screen» checks died with the feature:
 * /services is not on the master whitelist anymore (owner decision 18.12 —
 * the master menu carries two items only), so services → «Нет доступа».
 */
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';

const FORBIDDEN_ROUTES: Array<{ url: string; screenMarker: RegExp }> = [
  // screenMarker: text unique to the section's real UI — it must NEVER appear
  // when the guard holds (markers mirror the section pages' own headings /
  // toolbar buttons).
  { url: '/clients', screenMarker: /Новый клиент/ },
  { url: '/locations', screenMarker: /Добавить локацию/ },
  { url: '/tags', screenMarker: /Управление тегами/ },
  { url: '/staff', screenMarker: /Управление сотрудниками/ },
  { url: '/positions', screenMarker: /Добавить должность/ },
  { url: '/services', screenMarker: /Управление услугами/ },
  { url: '/photos', screenMarker: /Управление фото|Загрузить фото/ },
  { url: '/audit', screenMarker: /Журнал действий|Аудит/ },
];

test.describe('GH #809 — master menu: two items, whitelist guard', () => {
  useMasterSession();

  test.describe.configure({ mode: 'serial' });

  test('menu: exactly «Расписание» + «Мои записи», everything else gone', async ({ page }) => {
    await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
    const menubar = page.locator('[data-testid="menubar"]');
    await expect(menubar).toBeVisible({ timeout: 30_000 });

    await expect(menubar.locator('a[aria-label="Расписание"]')).toHaveCount(1);
    await expect(menubar.locator('a[aria-label="Мои записи"]')).toHaveCount(1);
    for (const label of ['Записи', 'Клиенты', 'Фото', 'Журнал']) {
      await expect(menubar.locator(`a[aria-label="${label}"]`)).toHaveCount(0);
    }
    await expect(menubar.getByRole('button', { name: 'Справочники' })).toHaveCount(0);
    await expect(menubar.getByRole('button', { name: 'Мастера', exact: true })).toHaveCount(0);
  });

  test('every non-whitelisted route answers «Нет доступа к разделу»', async ({ page }) => {
    for (const { url, screenMarker } of FORBIDDEN_ROUTES) {
      await page.goto(url);
      const noAccess = page.locator('[data-testid="no-access"]');
      await expect(noAccess).toBeVisible({ timeout: 30_000 });
      await expect(noAccess).toContainText('Нет доступа к разделу');
      // No redirect — the URL stays on the deep link.
      expect(new URL(page.url()).pathname).toBe(url);
      // Children are withheld — the section's own UI never mounts.
      await expect(page.getByText(screenMarker)).toHaveCount(0);
    }
  });
});
