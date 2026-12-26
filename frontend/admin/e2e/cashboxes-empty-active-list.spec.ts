/**
 * cashboxes-empty-active-list.spec.ts — #850 US-7 (desktop project).
 *
 * «Когда все кассы архивированы, администратор и мастер видят уже
 * принятые платежи, но форма новой оплаты отключена: администратор
 * получает ссылку "Создать кассу", мастер — сообщение "Обратитесь к
 * администратору". После создания активной кассы выбор снова доступен»
 * (spec User Scenarios 7).
 *
 * Admin leg: all three built-ins archived THROUGH THE DIRECTORY UI → the
 * record's payment form shows the «Нет активных касс» banner with the
 * «Создать кассу» link (no add button), the saved payment stays visible;
 * the link lands on /cashboxes, a fresh cashbox created there brings the
 * select back.
 *
 * Master leg: the same archived state (API setup — archiving is not the
 * scenario) → the master's read-only record card keeps showing the
 * accepted payment with its cashbox name, carries the
 * «Обратитесь к администратору» message, and the banner clears once an
 * active cashbox exists again.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import {
  createTestRecordWithPayment,
  createTestClient,
  createTestActivity,
  createTestRecord,
  createTestPayment,
  cleanupRecord,
  cleanup,
  CASHBOX_CARD_ID,
  CASHBOX_CASH_ID,
  CASHBOX_TRANSFER_ID,
} from './fixtures/factories';
import { adminApiContext } from './fixtures/admin-context';
import { useMasterSession } from './fixtures/master-session';
import { openRecordTab } from './helpers/anonymous-visits';
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { seedId } from './fixtures/seed-ids';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

/** Archive one cashbox through the directory row ⋯ menu (real UI path). */
async function archiveViaRowMenu(page: Page, id: string): Promise<void> {
  const row = page.locator(`[data-testid="cashbox-row-${id}"]`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: `Действия — строка ${id}` }).click();
  await page
    .locator(`[data-testid="dropdown-${id}"]`)
    .getByRole('menuitem', { name: 'В архив' })
    .click();
  await expect(row).toHaveCount(0);
}

test.describe('#850 US-7 — empty active-cashbox list', () => {
  test('admin: «Создать кассу» link on the blocked payment form; a new cashbox brings the select back', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    // A record with a SAVED payment — it must stay visible while creation
    // is blocked.
    const saved = await createTestRecordWithPayment(request, 'Оплачено');
    const savedPaymentId = saved.paymentId;
    expect(savedPaymentId).toBeTruthy();

    // Archive ALL three built-ins through the directory UI.
    await page.goto('/cashboxes');
    for (const id of [CASHBOX_CARD_ID, CASHBOX_CASH_ID, CASHBOX_TRANSFER_ID]) {
      await archiveViaRowMenu(page, id);
    }

    // The payment form is blocked: banner + the admin link, no add button,
    // the saved payment still visible.
    await openRecordTab(page, saved.recordId);
    const banner = page.locator('[data-testid="payments-no-active-cashboxes"]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Нет активных касс — новая оплата недоступна.');
    const createLink = page.locator('[data-testid="payments-create-cashbox-link"]');
    await expect(createLink).toBeVisible();
    await expect(createLink).toHaveText('Создать кассу');
    await expect(page.locator('[data-testid="btn-add-payment"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="payment-${savedPaymentId}"]`)).toBeVisible();

    // The link leads to the directory…
    await createLink.click();
    await expect(page.locator('h1')).toHaveText('Управление кассами');

    // …where a new cashbox is created through the modal.
    const name = `Новая ${Date.now()}`;
    await page.getByRole('button', { name: '+ Создать кассу' }).click();
    await page.getByLabel('Название').fill(name);
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.locator('[role="status"]').first()).toContainText('Касса создана');

    // The select is back on the payment form (banner gone).
    await openRecordTab(page, saved.recordId);
    await expect(page.locator('[data-testid="payments-no-active-cashboxes"]')).toHaveCount(0);
    const select = page.locator('[data-testid="add-payment-cashbox"]');
    await page.locator('[data-testid="btn-add-payment"]').click();
    await expect(select.locator('option', { hasText: name })).toHaveCount(1);
  });

  test.describe('master: the read-only card under an empty active list', () => {
    useMasterSession();

    test('master: «Обратитесь к администратору» on the read-only card; a new cashbox clears it', async ({
      page,
    }) => {
    test.setTimeout(180_000);
    // SETUP (admin pen): the seed master's own activity + record + payment
    // (master-role specs create foreign data as admin — adminApiContext).
    const admin = await adminApiContext();
    const m1 = seedId('staff', 'last_name', 'Середа');
    const client = await createTestClient(admin, { name: `Клиент мастера ${Date.now()}` });
    const activity = await createTestActivity(admin, {
      master_id: m1,
      start: `${SEED_WEEK_MONDAY}T16:00:00`,
    });
    const record = await createTestRecord(admin, activity.id, client.id);
    const payment = await createTestPayment(admin, record.id, { amount: 3500 });

    // All three built-ins go to the archive (setup via API).
    for (const id of [CASHBOX_CARD_ID, CASHBOX_CASH_ID, CASHBOX_TRANSFER_ID]) {
      const resp = await admin.post(`${BACKEND}/api/v1/cashboxes/${id}/archive`);
      expect(resp.ok()).toBeTruthy();
    }

    try {
      // The master opens the own record card (read-only composition).
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.locator(`[data-testid="activity-${activity.id}"]`).click();
      const card = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();

      // The accepted payment stays visible with its cashbox name…
      const payments = card.locator('[data-testid="record-payments-table"]');
      await expect(payments).toBeVisible();
      await expect(payments).toContainText('Карта');
      await expect(payments).toContainText(/3[\u00A0 ]500/);

      // …and the blocked form explains itself: master → escalate message.
      const banner = payments.locator('[data-testid="payments-no-active-cashboxes"]');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Нет активных касс — новая оплата недоступна.');
      await expect(banner.locator('[data-testid="payments-no-cashboxes-master"]')).toHaveText(
        'Обратитесь к администратору',
      );
      await expect(banner.locator('[data-testid="payments-create-cashbox-link"]')).toHaveCount(0);
      await expect(payments.locator('[data-testid="btn-add-payment"]')).toHaveCount(0);

      // An active cashbox exists again → the banner clears on the card.
      const resp = await admin.post(`${BACKEND}/api/v1/cashboxes`, {
        data: { name: `Возрождённая ${Date.now()}`, commission_kind: 'percent', commission_basis_points: 0 },
      });
      expect(resp.ok()).toBeTruthy();

      await page.reload();
      await page.locator(`[data-testid="activity-${activity.id}"]`).click();
      const cardAgain = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(cardAgain).toBeVisible({ timeout: 30_000 });
      await cardAgain.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();
      await expect(
        cardAgain.locator('[data-testid="record-payments-table"]').locator(
          '[data-testid="payments-no-active-cashboxes"]',
        ),
      ).toHaveCount(0);
      await expect(
        cardAgain.locator('[data-testid="record-payments-table"]'),
      ).toContainText('Карта');
    } finally {
      await cleanupRecord(admin, record.id);
      await cleanup(admin, `/api/v1/clients/${client.id}`);
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await admin.dispose();
    }
    });
  });
});
