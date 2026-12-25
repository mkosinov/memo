import { test, expect } from '../fixtures/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { installReferenceWeekClock, clickActivityCard } from '../fixtures/helpers';
import {
  createTestClient,
  createTestActivity,
  createTestRecord,
  cleanup,
  cleanupRecord,
  CASHBOX_CARD_ID,
  CASHBOX_CASH_ID,
} from '../fixtures/factories';
import { gotoMobileScheduleDay } from './helpers';

/**
 * #850 Task 11 — the payment form's MOBILE projection (US-3).
 *
 * The desktop spec (admin-manages-payments.spec.ts) covers the cashbox
 * contract on the full ClientTab; this spec runs the SAME flow once through
 * the MOBILE surface — the schedule's ActivityDetailsModal at 390×844 mounts
 * the «рабочий экран» RecordMobileView, which carries its own payment form
 * (`record-mark-paid-btn` → amount input + cashbox select + «Внести оплату»).
 *
 * One focused flow: pick «Наличные» BY NAME in the mobile select (the
 * prefill is the first active cashbox — «Карта»), submit, and the saved
 * payment row reads the picked cashbox name. The desktop ledger side of the
 * same posting is US-3's desktop coverage — here only the mobile form and
 * the mobile row rendering are on trial.
 */

/** Open the record's mobile «рабочий экран» through the real mobile path. */
async function openMobileRecordView(
  page: Page,
  activityId: string,
  recordId: string,
): Promise<void> {
  await gotoMobileScheduleDay(page);
  // Card click opens the ActivityDetailsModal (the shared helper — the
  // dnd-kit distance constraint swallows raw taps on draggable cards). On
  // mobile the modal lands on the «Записи» list (its mobile default), and
  // the record row opens the RecordMobileView strip.
  await clickActivityCard(
    page,
    page.locator(`[data-testid="activity-${activityId}"]`),
  );
  const list = page.getByTestId('records-list');
  await expect(list).toBeVisible({ timeout: 15_000 });
  await page.getByTestId(`records-list-item-${recordId}`).tap();
  // The mobile strip's payments section is the form's home.
  await expect(page.getByTestId('record-payments-section')).toBeVisible({
    timeout: 15_000,
  });
}

/** Create one client + activity (seed Monday 10:00) + record (3 500 ₽). */
async function createRecordChain(api: APIRequestContext, clientName: string) {
  const client = await createTestClient(api, { name: clientName });
  const activity = await createTestActivity(api);
  const record = await createTestRecord(api, activity.id, client.id);
  return { client, activity, record };
}

test.describe('#850 US-3 mobile — payment form picks the cashbox by name', () => {
  test.beforeEach(async ({ page }) => {
    // Pin «today» to the seed's reference Monday — the factory activity and
    // the default schedule date then share one day (#422 clock canon).
    await installReferenceWeekClock(page);
  });

  test('mobile payment form: cashbox picked by name, submitted, shown on the row', async ({
    page,
    request,
  }) => {
    const { client, activity, record } = await createRecordChain(
      request,
      `MobPay ${Date.now()}`,
    );

    try {
      await openMobileRecordView(page, activity.id, record.id);
      const section = page.getByTestId('record-payments-section');

      // No payments yet — the one-tap entry button is on (the form closed)
      // and the total line reads the unpaid record.
      const markBtn = page.getByTestId('record-mark-paid-btn');
      await expect(markBtn).toBeVisible();
      await expect(section).toContainText('0 ₽ из 3500 ₽');

      // Open the form: the amount prefills with the remaining «к оплате»,
      // the cashbox select prefills with the FIRST ACTIVE cashbox («Карта»
      // — the server's name ASC order over the three built-ins).
      await markBtn.tap();
      const amountInput = page.getByTestId('record-payment-amount');
      const cashboxSelect = page.getByTestId('record-payment-cashbox');
      await expect(amountInput).toBeVisible();
      await expect(amountInput).toHaveValue('3500');
      await expect(cashboxSelect).toHaveValue(CASHBOX_CARD_ID);

      // Pick «Наличные» BY NAME and submit.
      const post = page.waitForResponse(
        (r) => r.url().includes('/api/v1/payments') && r.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await cashboxSelect.selectOption({ label: 'Наличные' });
      await expect(cashboxSelect).toHaveValue(CASHBOX_CASH_ID);
      await page.getByTestId('record-payment-submit').tap();
      const resp = await post;
      expect(resp.ok()).toBeTruthy();
      const payment = (await resp.json()) as { id: string };

      // Success: the form closes (the entry button returns), the toast
      // confirms, and the payment row reads the picked cashbox NAME.
      await expect(page.getByTestId('record-payment-submit')).toBeHidden();
      await expect(markBtn).toBeVisible();
      await expect(
        page.locator('[data-testid="toast-info"]').filter({ hasText: 'Оплата внесена' }),
      ).toBeVisible();
      await expect(
        section.locator(`[data-testid="record-payment-delete-${payment.id}"]`),
      ).toBeVisible();
      await expect(section).toContainText('Наличные · ');
      await expect(section).toContainText('3500 ₽ из 3500 ₽');
    } finally {
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });
});
