/**
 * master-view-admin-regression.spec.ts — GH #809, spec scenario 6 (admin
 * regression).
 *
 * «Администратор входит и не видит никаких изменений»: the menu, the
 * schedule header, the record creation surfaces, the admin /records screen
 * and the event modal stay exactly as they were — the master branching is
 * role-scoped and the persisted offline cache never applies to an admin.
 * The reference VISUAL baselines (desktop + mobile) run separately in CI —
 * this spec pins the FUNCTIONAL surfaces the baselines capture.
 */
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { waitForScheduleReady } from './fixtures/helpers';

test.describe('GH #809 scenario 6 — admin regression', () => {
  test('admin menu, schedule header and creation surfaces are unchanged', async ({
    page,
  }) => {
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);

    // The menu: every admin destination intact.
    const menubar = page.locator('[data-testid="menubar"]');
    await expect(menubar).toBeVisible({ timeout: 30_000 });
    for (const label of ['Расписание', 'Записи', 'Клиенты', 'Фото', 'Журнал']) {
      await expect(menubar.locator(`a[aria-label="${label}"]`)).toHaveCount(1);
    }
    await expect(menubar.getByRole('button', { name: 'Справочники' })).toHaveCount(1);
    await expect(menubar.getByRole('button', { name: 'Мастера', exact: true })).toHaveCount(1);

    // The schedule header: filters + stamp toggle stay; NO offline banner.
    await expect(page.locator('[data-testid="topbar-filters-area"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="stamp-toggle"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="offline-banner"]')).toHaveCount(0);

    // The persisted offline cache never writes on an admin session.
    const entries = await page.evaluate(() =>
      Object.keys(window.localStorage).filter((k) =>
        k.startsWith('memo-master-offline:'),
      ),
    );
    expect(entries).toEqual([]);
  });

  test('admin /records keeps the admin screen (filters + table, no master variant)', async ({
    page,
  }) => {
    await page.goto('/records');
    await expect(page.locator('h1')).toHaveText('Управление записями', {
      timeout: 30_000,
    });
    await expect(page.locator('table')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="master-records-list"]')).toHaveCount(0);
  });

  test('admin event modal keeps the edit tabs (Настройка, deletion footer)', async ({
    page,
  }) => {
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);
    await page.locator('[data-testid^="activity-"]').first().click();
    const modal = page.locator('[data-testid="activity-details-modal"]');
    await expect(modal).toBeVisible({ timeout: 15_000 });
    // The admin modal: the settings tab, the add-record entry and the
    // delete footer — every surface the master modal must NOT render.
    await expect(page.getByText('Настройка', { exact: true }).first()).toBeVisible();
    await expect(page.locator('[data-testid="modal-footer"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Новая запись' }).or(page.getByRole('button', { name: 'Записать' })).first()).toBeVisible();
    await expect(page.locator('[data-testid="master-records-feed"]')).toHaveCount(0);
  });
});
