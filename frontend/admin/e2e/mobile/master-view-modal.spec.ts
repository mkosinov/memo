/**
 * mobile/master-view-modal.spec.ts — GH #809, spec scenario 2 (mobile
 * project, fullscreen modal).
 *
 * The master's event modal on the phone: the strip is the single READ tab
 * («Записи»), the feed shows the master's own records (client · masked
 * phone, named visitors), the pinned «Новая запись» button and the
 * deletion footer do NOT render, and no profile jumps exist. The desktop
 * half lives in e2e/master-view-modal.spec.ts.
 */
import { SEED_WEEK_MONDAY } from '../fixtures/seed-week';
import { test, expect } from '../fixtures/test';
import { useMasterSession } from '../fixtures/master-session';
import { adminApiContext } from '../fixtures/admin-context';
import { createTestClient, createTestActivity, createTestRecord, cleanup } from '../fixtures/factories';
import { seedId } from '../fixtures/seed-ids';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

test.describe('GH #809 scenario 2 — read-only event modal (mobile)', () => {
  useMasterSession();

  test('read feed with masked phone; no «Новая запись», no delete footer', async ({
    page,
  }) => {
    const admin = await adminApiContext();
    const fullPhone = `+7999${String(Date.now()).slice(-7)}`;
    const client = await createTestClient(admin, {
      name: `Моб Клиент ${Date.now()}`,
      phone: fullPhone,
    });
    // 16:00 — off the seeded slots (10:00–13:00 and 14:00–15:30 on the
    // seed Monday): an overlapping card intercepts the tap (explicit
    // z-index stacking — the top card wins the pointer).
    const activity = await createTestActivity(admin, {
      master_id: M1,
      capacity: 5,
      start: `${SEED_WEEK_MONDAY}T16:00:00`,
    });
    const record = await createTestRecord(admin, activity.id, client.id, {
      visitor_name: 'Моб Гость',
    });
    try {
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.locator(`[data-testid="activity-${activity.id}"]`).click();
      const modal = page.locator('[data-testid="activity-details-modal"]');
      await expect(modal).toBeVisible({ timeout: 15_000 });

      // The read feed with the masked phone (the full number never renders).
      const feed = page.locator('[data-testid="master-records-feed"]');
      await expect(feed).toBeVisible({ timeout: 15_000 });
      const card = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(card).toBeVisible();
      await expect(card).toContainText(client.name!);
      await expect(card).not.toContainText(fullPhone);
      await expect(card).toContainText('Моб Гость');

      // NO creation entry (the pinned button) and NO deletion footer.
      await expect(page.getByRole('button', { name: 'Новая запись' })).toHaveCount(0);
      await expect(page.locator('[data-testid="modal-footer"]')).toHaveCount(0);
      await expect(page.getByText('Настройка', { exact: true })).toHaveCount(0);
      await expect(page.locator('[data-testid^="open-profile-"]')).toHaveCount(0);

      // The composition expands read-only.
      await card.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();
      await expect(page.locator('[data-testid="record-summary"]')).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await cleanup(admin, `/api/v1/records/${record.id}`);
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await cleanup(admin, `/api/v1/clients/${client.id}`);
      await admin.dispose();
    }
  });
});
