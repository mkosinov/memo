/**
 * master-view-schedule.spec.ts — GH #809, spec scenario 1 (desktop project).
 *
 * «Мастер входит и видит только своё расписание»: меню из ровно двух
 * пунктов («Расписание», «Мои записи»), чужих разделов нет; на странице
 * расписания — карточки только его занятий, поверхности создания и
 * фильтры скрыты (шапка без фильтров мастеров/локаций, без панели
 * штампа и «копировать неделю»).
 *
 * Desktop companion: the MOBILE half of scenario 1 lives in
 * e2e/mobile/master-view-schedule.spec.ts (drawer + «+» button).
 *
 * Setup roles: data creation rides the ADMIN context (the master token
 * matrix has no activities:write — spec D7); every page assertion rides
 * the master session. fixtures/test.ts resets the DB to seed before every
 * test; factories clean up in `finally`.
 */
import { SEED_WEEK_MONDAY, SEED_WEEK_SUNDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { adminApiContext } from './fixtures/admin-context';
import { waitForScheduleReady } from './fixtures/helpers';
import { createTestActivity, createTestMaster, cleanup } from './fixtures/factories';
import { seedId } from './fixtures/seed-ids';
import { resolveBackendUrl } from './lib/backend-url';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

test.describe('GH #809 scenario 1 — master schedule (desktop)', () => {
  useMasterSession();

  test('menu is exactly two items; creation surfaces and the master filter are hidden', async ({
    page,
  }) => {
    await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
    const menubar = page.locator('[data-testid="menubar"]');
    await expect(menubar).toBeVisible({ timeout: 30_000 });

    // The menu: EXACTLY «Расписание» + «Мои записи» — no «Записи» label,
    // no «Клиенты», no «Фото», no «Журнал», no «Справочники» collapsible.
    await expect(menubar.locator('a[aria-label="Расписание"]')).toHaveCount(1);
    await expect(menubar.locator('a[aria-label="Мои записи"]')).toHaveCount(1);
    for (const label of ['Записи', 'Клиенты', 'Фото', 'Журнал']) {
      await expect(menubar.locator(`a[aria-label="${label}"]`)).toHaveCount(0);
    }
    await expect(menubar.getByRole('button', { name: 'Справочники' })).toHaveCount(0);
    await expect(menubar.getByRole('button', { name: 'Мастера', exact: true })).toHaveCount(0);

    const filters = page.getByTestId('topbar-filters-area');
    await expect(filters.getByRole('button', { name: 'Мастера' })).toHaveCount(0);
    await expect(filters.getByRole('button', { name: 'Локации' })).toBeVisible();
    await expect(page.locator('[data-testid="stamp-toggle"]')).toHaveCount(0);
    // The view selector and the calendar STAY (spec: the header keeps them).
    await expect(page.locator('[data-testid="topbar-view-area"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="date-nav"]')).toHaveCount(1);
  });

  test('own cards render; foreign master cards never appear (no client master filter)', async ({
    page,
    request,
  }) => {
    // SETUP (admin pen): a foreign master with an activity of his own and
    // the session master's own activity — both inside the seed week.
    const admin = await adminApiContext();
    const foreignMaster = await createTestMaster(admin, {
      first_name: 'Чужой',
      last_name: `Мастер-вид ${Date.now()}`,
    });
    const foreignActivity = await createTestActivity(admin, {
      master_id: foreignMaster.id,
    });
    const ownActivity = await createTestActivity(admin, { master_id: M1 });
    try {
      // The NEW master contract is the schedule's source: the /my/master
      // activities list returns ONLY the master's own rows.
      const listResp = await request.get(
        `${resolveBackendUrl()}/api/v1/my/master/activities?date_from=${SEED_WEEK_MONDAY}&date_to=${SEED_WEEK_SUNDAY}`,
      );
      expect(listResp.status()).toBe(200);
      const list = await listResp.json();
      const ids: Array<string> = list.items.map((a: { id: string }) => a.id);
      expect(ids).toContain(ownActivity.id);
      expect(ids).not.toContain(foreignActivity.id);

      // VERIFY UI — the grid shows the own card only.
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
