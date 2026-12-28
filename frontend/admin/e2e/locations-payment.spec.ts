import { test, expect } from './fixtures/test';
import type { Page } from '@playwright/test';
import { waitForLocationsReady } from './fixtures/helpers';
import { cleanup, createTestLocation } from './fixtures/factories';

/**
 * GH #854 — User Scenario 4: the location «Оплата» field (location.payment).
 *
 * Owner flow: open a location card in the locations table, fill «Оплата»,
 * save — the value survives a reopen; clearing the field persists too.
 * Contract (design decision 5): the value is stored AS ENTERED — a cleared
 * field rides the canonical PUT as '' (empty string), never NULL; the
 * notification template treats both as falsy, so the E2E asserts the UI
 * round-trip plus the wire value on each save.
 *
 * Requires: dev server + backend (standalone recipe in e2e/lib/backend-url.ts).
 */

const PROVIDER_URL = 'https://yookassa.ru/my/i/example/l';
const PROVIDER_LABEL = 'Ссылка платежного провайдера';

const PAYMENT_TEXT = 'Оплата производится в студии наличными или картой.';

/** Save the open edit modal and assert the canonical PUT carries `expected`
 * as the `payment` wire value. The app closes the modal after a successful
 * mutate (failed saves keep it open — GH #708 contract); the caller reopens
 * it after a fresh waitForLocationsReady navigation, so the reopen always
 * reads committed data — never the pre-refetch React Query cache (the modal
 * freezes its form values at mount). */
async function saveAndAssertPayment(
  page: Page,
  locationId: string,
  expectedWireValue: string,
  expectedProviderUrl: string | null,
): Promise<void> {
  const dialog = page.getByRole('dialog');
  const put = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v1/locations/${locationId}`) &&
      r.request().method() === 'PUT',
    { timeout: 15_000 },
  );
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  const putResp = await put;
  expect(putResp.status()).toBe(200);
  expect(putResp.request().postDataJSON()).toMatchObject({
    payment: expectedWireValue,
    payment_redirect_url: expectedProviderUrl,
  });
  await expect(dialog).toBeHidden();
}

test.describe('GH #854 — location «Оплата» field', () => {
  test('fills, saves, survives reopen; clears, saves, reopens empty', async ({
    page,
    request,
  }) => {
    const location = await createTestLocation(request);
    try {
      // 1. Locations page → open the location's edit modal.
      await waitForLocationsReady(page);
      const row = page.locator(`[data-testid="location-row-${location.id}"]`);
      await expect(row).toBeVisible();
      await row.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Редактирование локации')).toBeVisible();
      const payment = dialog.getByTestId('location-payment-input');
      await expect(payment).toHaveValue('');
      await expect(dialog.getByLabel(PROVIDER_LABEL)).toHaveValue('');

      // 2. Fill «Оплата», save.
      await payment.fill(PAYMENT_TEXT);
      await dialog.getByLabel(PROVIDER_LABEL).fill(PROVIDER_URL);
      await saveAndAssertPayment(page, location.id, PAYMENT_TEXT, PROVIDER_URL);

      // 3. Reopen the same location — the textarea shows the saved value.
      await waitForLocationsReady(page);
      await row.click();
      await expect(
        page
          .getByRole('dialog')
          .getByTestId('location-payment-input'),
      ).toHaveValue(PAYMENT_TEXT);
      await expect(dialog.getByLabel(PROVIDER_LABEL)).toHaveValue(PROVIDER_URL);

      // 4. Clear the field, save, reopen — empty again.
      await waitForLocationsReady(page);
      await row.click();
      await page
        .getByRole('dialog')
        .getByTestId('location-payment-input')
        .fill('');
      await dialog.getByLabel(PROVIDER_LABEL).fill('');
      await saveAndAssertPayment(page, location.id, '', null);
      await waitForLocationsReady(page);
      await row.click();
      await expect(
        page
          .getByRole('dialog')
          .getByTestId('location-payment-input'),
      ).toHaveValue('');
      await expect(dialog.getByLabel(PROVIDER_LABEL)).toHaveValue('');
    } finally {
      await cleanup(request, `/api/v1/locations/${location.id}`);
    }
  });
});
