/**
 * mobile/master-view-records.spec.ts — GH #809, spec scenario 3 (mobile
 * project).
 *
 * The master's «Мои записи» on the phone: the own records grouped by day
 * from the nearest, the period pager, the masked phone, the read-only
 * composition; NO admin filters and NO admin table. The desktop half
 * lives in e2e/master-view-records.spec.ts.
 */
import { test, expect } from '../fixtures/test';
import { useMasterSession } from '../fixtures/master-session';
import { adminApiContext } from '../fixtures/admin-context';
import { createTestClient, createTestActivity, createTestRecord, cleanup } from '../fixtures/factories';
import { seedId } from '../fixtures/seed-ids';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

/** A record created for TODAY always lands in the screen's default period
 * (the current week) — visible without paging. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

test.describe('GH #809 scenario 3 — «Мои записи» (mobile)', () => {
  useMasterSession();

  test('own record card with masked phone expands read-only; no admin filters', async ({
    page,
  }) => {
    const admin = await adminApiContext();
    const fullPhone = `+7999${String(Date.now()).slice(-7)}`;
    const client = await createTestClient(admin, {
      name: `Моб Записи ${Date.now()}`,
      phone: fullPhone,
    });
    const activity = await createTestActivity(admin, {
      master_id: M1,
      start: `${todayIso()}T10:00:00`,
    });
    const record = await createTestRecord(admin, activity.id, client.id, {
      visitor_name: 'Гость Моб-Записей',
    });
    try {
      await page.goto('/records');
      const list = page.locator('[data-testid="master-records-list"]');
      await expect(list).toBeVisible({ timeout: 30_000 });

      // The master screen — not the admin cards/filters.
      await expect(page.locator('h1')).toHaveText('Мои записи');
      await expect(page.locator('[data-testid="records-filters-section"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="records-table"]')).toHaveCount(0);

      const card = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card).toContainText(client.name!);
      await expect(card).not.toContainText(fullPhone);
      await expect(card).toContainText('Гость Моб-Записей');

      // The composition expands read-only (visits + payments online-only).
      await card.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();
      await expect(page.locator('[data-testid="record-summary"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(card).not.toContainText(fullPhone);
    } finally {
      await cleanup(admin, `/api/v1/records/${record.id}`);
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await cleanup(admin, `/api/v1/clients/${client.id}`);
      await admin.dispose();
    }
  });
});
