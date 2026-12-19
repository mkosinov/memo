/**
 * master-view-modal.spec.ts — GH #809, spec scenario 2 (desktop project).
 *
 * «Мастер тапает занятие и видит состав клиентов с записями (телефон в
 * маске); „Настройка", „Записать", удаление и правки недоступны» — the
 * modal opens in the READ-ONLY mode: the «Записи» feed of the master's
 * own records (client · masked phone, named visitors), the record card
 * expands into the read composition (summary + visits + payments tables
 * in their read-only shapes), and NO edit surface renders: no «Настройка»
 * tab, no «+ запись» button, no «Удалить активность» footer, no profile
 * jumps.
 *
 * The mobile half of scenario 2 lives in e2e/mobile/master-view-modal.spec.ts
 * (the fullscreen layout, the same contract).
 */
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { adminApiContext } from './fixtures/admin-context';
import { createTestClient, createTestActivity, createTestRecord, cleanup } from './fixtures/factories';
import { seedId } from './fixtures/seed-ids';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

test.describe('GH #809 scenario 2 — read-only event modal (desktop)', () => {
  useMasterSession();

  test('feed renders own records with masked phone; no edit surfaces', async ({
    page,
  }) => {
    // SETUP (admin pen): the master's own activity with a record of a known
    // client — two named visits + a payment so the composition has content.
    const admin = await adminApiContext();
    const fullPhone = `+7999${String(Date.now()).slice(-7)}`;
    const client = await createTestClient(admin, {
      name: `Клиент ${Date.now()}`,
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
      visitor_name: 'Анна Гость',
    });
    try {
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.locator(`[data-testid="activity-${activity.id}"]`).click();
      const modal = page.locator('[data-testid="activity-details-modal"]');
      await expect(modal).toBeVisible({ timeout: 15_000 });

      // The READ feed: the master's records list with the masked phone.
      const feed = page.locator('[data-testid="master-records-feed"]');
      await expect(feed).toBeVisible({ timeout: 15_000 });
      await expect(feed).toContainText('Места занятия');
      const card = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(card).toBeVisible();
      await expect(card).toContainText(client.name!);
      // The phone exists ONLY in the mask — the full number never renders.
      await expect(card).not.toContainText(fullPhone);
      await expect(card).toContainText('•');

      // The visitor composition rides the LIST row (named visitor line).
      await expect(card).toContainText('Анна Гость');

      // NO edit surfaces anywhere in the modal (desktop side strip + footer):
      await expect(page.locator('[data-testid="modal-footer"]')).toHaveCount(0);
      await expect(page.getByText('Настройка', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Новая запись' })).toHaveCount(0);
      await expect(page.locator('[data-testid^="open-profile-"]')).toHaveCount(0);

      // The composition expands read-only: visits + payments tables without
      // mutational rows.
      await card.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();
      await expect(page.getByText('Стоимость:')).toBeVisible({ timeout: 15_000 });
      // The status renders as a plain badge (no interactive picker).
      await expect(page.locator('[data-testid="record-summary"]')).toBeVisible();
    } finally {
      await cleanup(admin, `/api/v1/records/${record.id}`);
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await cleanup(admin, `/api/v1/clients/${client.id}`);
      await admin.dispose();
    }
  });

  test('empty activity shows the empty feed; modal stays read-only', async ({ page }) => {
    const admin = await adminApiContext();
    const activity = await createTestActivity(admin, {
      master_id: M1,
      start: `${SEED_WEEK_MONDAY}T15:00:00`,
    });
    try {
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.locator(`[data-testid="activity-${activity.id}"]`).click();
      const modal = page.locator('[data-testid="activity-details-modal"]');
      await expect(modal).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-testid="master-records-feed"]')).toContainText(
        'Записей ещё нет',
        { timeout: 15_000 },
      );
      await expect(page.locator('[data-testid="modal-footer"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Новая запись' })).toHaveCount(0);
    } finally {
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await admin.dispose();
    }
  });
});
