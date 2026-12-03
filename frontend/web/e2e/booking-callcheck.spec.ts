/**
 * booking-callcheck.spec.ts — #593 Task 6, rev.9 updates (#651 Task 9).
 *
 * Dev transport (CALLCHECK_TRANSPORT=dev): initiate hands out the fixed
 * dev number; the client's call is imitated through POST /auth/call/dev-done.
 *
 * - US-1 «Запись после входа звонком»: anonymous booking form → method
 *   picker → «Подтвердить звонком» → the call screen (the tel number as
 *   the primary link + the honest call facts + the timer) → dev-done →
 *   poll `confirmed` → the record is sent through the AUTHORIZED path →
 *   «Вы записаны!» — and the record/client land in the test DB under the
 *   confirmed phone.
 * - US-3 «Пикер показывает только живые методы»: the picker mirrors
 *   GET /auth/methods — the call button always (dev transport on), the
 *   SMS button exactly when the registry reports it available.
 * - US-4 «Связаться» (#648): the toggle opens the contact block — four
 *   channel icons named by their captions, NO prefilled booking-request
 *   text and NO copy button.
 *
 * The seed schedule lives in the past while the home page lists
 * today+30 days — each test plants a factory activity for TOMORROW
 * (fixtures/admin-activity.ts, the admin donor's createTestActivity
 * pattern) and books it through the «Завтра» tab.
 */
import { test, expect } from 'playwright/test';
import type { Page } from 'playwright/test';
import {
  DEV_CALL_PHONE,
  DEV_CALL_PRETTY,
  initiateViaUi,
  imitateDevCall,
  cleanupCallcheckData,
  escSql,
  uniqueTestPhone,
} from './fixtures/callcheck';
import { createTomorrowActivity, deleteTestActivity } from './fixtures/admin-activity';
import { queryDBRow } from './fixtures/db-query';
import { resolveBackendUrl } from './lib/backend-url';

/** Anonymous flows: opt out of the project-level storageState (the
 * globalSetup c1 session) — the admin e2e opt-out pattern. */
test.use({ storageState: { cookies: [], origins: [] } });

const BACKEND = resolveBackendUrl();

/** Drive the UI up to the booking overlay's auth step: open the factory
 * activity's card (tap → ActivityDetail → «Записаться»), fill one seat
 * plus the contact form, submit as an anonymous client.
 *
 * GH #649 (Task 5): the contact form is the unified package PhoneField.
 * The phone is dialed as NATIONAL trunk-«8» digits («8909…», the US-1
 * «8»-dial) — never the old canonical «+7»-prefilled string — so the
 * normalization is exercised for real; the field lifts the canonical
 * compact onto the wire (pinned by the specs' DB and requestPhone
 * asserts). Before filling, the unified field's own state is asserted:
 * the pristine RU selector «+7 ⌄» and the honest placeholder. */
async function openAuthStep(
  page: Page,
  activityId: string,
  phone: string,
  name: string,
): Promise<void> {
  await page.getByRole('button', { name: 'Завтра' }).click();
  const card = page.locator(`[data-card-id="${activityId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  // The card tap opens the activity detail; its footer button books the slot.
  const detail = page.locator('[data-testid="overlay-panel"]');
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: 'Участвовать' }).click();

  // Booking form: one seat + valid contacts → anonymous submit → auth step.
  // (#697: the form's panel is booking-panel — the detail stays open beneath.)
  const panel = page.locator('[data-testid="booking-panel"]');
  await expect(panel).toBeVisible();

  // GH #649: the unified field — RU selector and the honest national
  // template on a pristine field.
  const phoneInput = panel.locator('#contact-phone');
  await expect(phoneInput).toHaveAttribute('placeholder', '999 123-45-67');
  await expect(panel.locator('[data-testid="phone-country-select"]')).toContainText('+7');
  // The US-1 «8»-dial: national trunk digits, the display then echoes the
  // carrier rendering («8 (909) …») while the wire value stays canonical.
  await phoneInput.fill(`8${phone.slice(2)}`);

  await panel.locator('#contact-name').fill(name);
  await panel.getByLabel('Increase').first().click();
  await panel.getByRole('button', { name: 'Записаться' }).click();
  await expect(page.locator('[data-testid="auth-method-picker"]')).toBeVisible();
}

test.describe('#593 booking callcheck (dev transport)', () => {
  test('US-1: anonymous booking confirmed by call → record created under the session', async ({
    page,
    request,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    try {
      await page.goto('/');
      await openAuthStep(page, activity.id, phone, 'Тест Звонок');

      // ── US-3: the picker offers the live methods only ─────────────────
      const callButton = page.locator('[data-testid="auth-method-call"]');
      await expect(callButton).toBeVisible();
      await expect(callButton).toHaveText('Подтвердить звонком');

      // The SMS button mirrors the honest registry (GET /auth/methods):
      // shown only when the sms_otp transport resolves.
      const methods = (await (
        await request.get(`${BACKEND}/api/v1/auth/methods`)
      ).json()) as Array<{ id: string; available: boolean }>;
      const smsAvailable = methods.some((m) => m.id === 'sms_otp' && m.available);
      await expect(page.locator('[data-testid="auth-method-sms"]')).toHaveCount(
        smsAvailable ? 1 : 0,
      );

      // ── US-1: initiate → the call screen with the dev number ──────────
      const initiation = await initiateViaUi(page, 'booking', phone);
      expect(initiation.call.phone).toBe(DEV_CALL_PHONE);
      // GH #649: the initiate REQUEST body carried the CANONICAL phone —
      // the trunk-«8» dial was reduced by the unified field's lift, never
      // forwarded as typed.
      expect(initiation.requestPhone).toBe(phone);

      // The number is the primary tel: link — plus+digits in the href
      // (some operators reject the plus-less form), pretty form visible.
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      const number = page.locator('[data-testid="auth-call-number"]');
      await expect(number).toHaveAttribute('href', `tel:${DEV_CALL_PHONE}`);
      await expect(number).toHaveText(DEV_CALL_PRETTY);

      // The honest call facts stay where the removed heading-duplicate
      // hint used to be (rev.9, unit-mirrored).
      await expect(page.getByText(/Звонок бесплатен/)).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      // The dev call imitation → the poll confirms → the session lands →
      // the pending record goes out through the authorized path.
      await imitateDevCall(request, initiation.handle);
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      await expect(page.getByText('Вы записаны!')).toBeVisible();

      // VERIFY DB: the record + the find-or-created client + the confirmed
      // auth user, all under the CANONICAL test phone — the row only lands
      // here if the trunk-«8» dial was lifted to «+7909…» on the wire
      // (GH #649 normalization, end-to-end).
      const row = queryDBRow(
        `SELECT r.id AS record_id, r.activity_id, r.seats, u.phone_is_confirmed ` +
          `FROM records r ` +
          `JOIN clients c ON r.client_id = c.id ` +
          `LEFT JOIN users u ON u.phone = c.phone ` +
          `WHERE c.phone = '${escSql(phone)}'`,
      );
      expect(row, 'the booking record exists under the test phone').not.toBeNull();
      expect(row!.activity_id).toBe(activity.id);
      expect(Number(row!.seats)).toBe(1);
      expect(Number(row!.phone_is_confirmed), 'phone_is_confirmed stamped').toBe(1);
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });

  test('US-4: «Связаться с нами» — the contact block: four channel icons, no request text, no copy', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    try {
      await page.goto('/');
      await page.getByRole('button', { name: 'Завтра' }).click();
      const card = page.locator(`[data-card-id="${activity.id}"]`);
      await expect(card).toBeVisible();
      const activityTitle = (await card.locator('h3').innerText()).trim();

      await openAuthStep(page, activity.id, phone, 'Тест Связь');

      // The entry point (#648): the «Связаться с нами» toggle.
      const toggle = page.locator('[data-testid="contact-toggle"]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();

      const block = page.locator('[data-testid="contact-channels"]');
      await expect(block).toBeVisible();
      await expect(block.getByRole('group', { name: 'Всегда на связи:' })).toBeVisible();

      // Four channel icons named by their visible captions (the full href
      // matrix is pinned by contact-channels.spec.ts); the messengers open
      // safely in a new tab.
      await expect(block.locator('a')).toHaveCount(4);
      for (const caption of ['Max', 'Telegram', 'Телефон', 'Почта']) {
        await expect(block.getByRole('link', { name: new RegExp(`^${caption}`) })).toBeVisible();
      }
      for (const caption of ['Max', 'Telegram']) {
        await expect(block.getByRole('link', { name: new RegExp(`^${caption}`) })).toHaveAttribute(
          'rel',
          'noopener noreferrer',
        );
      }

      // No copy button and NO prefilled booking-request text — neither the
      // greeting nor the request details leak into the block.
      await expect(block.locator('[data-testid="auth-contact-copy"]')).toHaveCount(0);
      await expect(block).not.toContainText('Хочу записаться');
      await expect(block).not.toContainText(activityTitle);
      await expect(block).not.toContainText(phone);

      // #697: the same menu opens from the panel header of the booking flow —
      // the contact block is reachable there too.
      await page.getByRole('button', { name: 'Меню' }).click();
      await expect(page.getByTestId('menu-contact-channels')).toBeVisible();
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });
});
