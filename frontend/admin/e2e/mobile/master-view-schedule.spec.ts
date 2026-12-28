/**
 * mobile/master-view-schedule.spec.ts — GH #809, spec scenario 1 (mobile
 * project, 390×844).
 *
 * The master's mobile schedule: the drawer is EXACTLY two items
 * («Расписание», «Мои записи»), the header «+» create button is GONE, the
 * master filter is hidden, and only the master's own cards render. The desktop
 * half lives in e2e/master-view-schedule.spec.ts.
 */
import { SEED_WEEK_MONDAY, addDaysIso } from '../fixtures/seed-week';
import { test, expect } from '../fixtures/test';
import { useMasterSession } from '../fixtures/master-session';
import { adminApiContext } from '../fixtures/admin-context';
import { waitForScheduleReady } from '../fixtures/helpers';
import { createTestActivity, createTestMaster, cleanup } from '../fixtures/factories';
import { seedId } from '../fixtures/seed-ids';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

test.describe('GH #809 scenario 1 — master schedule (mobile)', () => {
  useMasterSession();

  test('drawer shows exactly two items; only the location filter is available', async ({ page }) => {
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);

    // No create button in the header (the master gets no creation entry).
    await expect(page.locator('[data-testid="mobile-create-btn"]')).toHaveCount(0);
    const filters = page.getByTestId('topbar-filters-area');
    await expect(filters.getByRole('button', { name: 'Мастера' })).toHaveCount(0);
    await expect(filters.getByRole('button', { name: 'Локации' })).toBeVisible();

    // The drawer: EXACTLY the two master items.
    await page.locator('[data-testid="mobile-menu-btn"]').click();
    const drawer = page.locator('[data-testid="mobile-drawer"]');
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    await expect(drawer.getByRole('link', { name: 'Расписание' })).toHaveAttribute(
      'href',
      '/schedule',
    );
    await expect(drawer.getByRole('link', { name: 'Мои записи' })).toHaveAttribute(
      'href',
      '/records',
    );
    // exact: true — getByRole name matching is substring-based, and
    // «Мои записи» contains «Записи» (the former label must stay gone).
    for (const label of ['Записи', 'Клиенты', 'Сотрудники', 'Услуги', 'Фото', 'Журнал']) {
      await expect(drawer.getByRole('link', { name: label, exact: true })).toHaveCount(0);
    }
    // The mobile section title resolves the master label («Мои записи»).
    await expect(page.locator('[data-testid="mobile-header-title"]')).toHaveText(
      'Расписание',
    );
  });

  test('master links open location day view with only occupied columns', async ({ page }) => {
    await page.goto(`/schedule?view=day&date=${SEED_WEEK_MONDAY}&col=masters`);
    await expect(page.getByTestId('view-selector')).toHaveText('День локаций');
    await page.getByTestId('view-selector').click();
    await expect(page.getByTestId('view-masters')).toHaveCount(0);
    await expect(page.getByTestId('view-week')).toBeVisible();
    await page.getByTestId('view-selector').click();

    const columns = page.locator('[data-testid^="mobile-day-location-"][data-entity-id]');
    await expect(columns.first()).toBeVisible();
    for (const column of await columns.all()) {
      await expect(column.locator('[data-testid^="activity-"]').first()).toBeVisible();
    }

    const emptyDate = addDaysIso(SEED_WEEK_MONDAY, 365);
    await page.goto(`/schedule?view=day&date=${emptyDate}&col=masters`);
    await expect(page.getByTestId('schedule-empty-hint')).toHaveText('Нет занятий на этот день');
    await expect(columns).toHaveCount(0);
  });

  test('own cards render; foreign master cards never appear', async ({ page }) => {
    const admin = await adminApiContext();
    const foreignMaster = await createTestMaster(admin, {
      first_name: 'Чужой',
      last_name: `Моб-вид ${Date.now()}`,
    });
    const foreignActivity = await createTestActivity(admin, {
      master_id: foreignMaster.id,
    });
    const ownActivity = await createTestActivity(admin, { master_id: M1 });
    try {
      await waitForScheduleReady(page, SEED_WEEK_MONDAY);
      await expect(
        page.locator(`[data-testid="activity-${ownActivity.id}"]`),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        page.locator(`[data-testid="activity-${foreignActivity.id}"]`),
      ).toHaveCount(0);
    } finally {
      await cleanup(admin, `/api/v1/activities/${ownActivity.id}`);
      await cleanup(admin, `/api/v1/activities/${foreignActivity.id}`);
      await cleanup(admin, `/api/v1/staff/${foreignMaster.id}`);
      await admin.dispose();
    }
  });
});
