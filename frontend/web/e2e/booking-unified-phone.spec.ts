/**
 * booking-unified-phone.spec.ts — GH #649 Task 5: the unified contact
 * field's BY case rides the RECORD-ONLY booking path.
 *
 * Why record-only: the backend's call-check initiate accepts only the
 * canonical +7 until Task 6 (`validate_canonical_phone` → 422
 * PHONE_INVALID), so the non-RU normalization must be proven on a booking
 * POST with NO auth-transport leg. The BY client session is established
 * over the OTP API dance instead — the globalSetup pattern: POST
 * /auth/otp/request → the code read straight from the test DB → POST
 * /auth/otp/verify. `page.request` shares the browser context's cookie
 * jar, so the issued memo_client_session cookie lands in the page's own
 * context (the stack pins BACKEND_URL to the web origin's host — the
 * backend-url.ts guard).
 *
 * The scenario (US-3 semantics for a non-RU session + the US-1 BY carry):
 * the logged-in BY client opens a factory activity's booking form — the
 * composite field shows the session phone EDITABLE (#771 — the #499 lock
 * is revoked) on the re-bound «+375» selector with the green «confirmed»
 * check (untouched = matches the session; BY carries no AsYouType national
 * template for the 29-prefix digits — the pretty «29 123 45 67» is the
 * dictionary placeholder, not a grouping rule) — and the booking POST
 * carries the canonical BY phone, with the record + client landing in the
 * test DB under it.
 */
import { test, expect } from 'playwright/test';
import type { Page, Response } from 'playwright/test';
import { createTomorrowActivity, deleteTestActivity } from './fixtures/admin-activity';
import { uniqueTestPhoneBy, cleanupCallcheckData, escSql } from './fixtures/callcheck';
import { readOtpCode } from './fixtures/otp-code';
import { queryDBRow } from './fixtures/db-query';
import { resolveBackendUrl } from './lib/backend-url';
import { resolveWebPort } from './lib/stack-port';

const BACKEND = resolveBackendUrl();

/** The booking wire — POST /api/v1/my/client/records (booking-error-l10n's filter). */
function isBookingPost(r: Response): boolean {
  return r.url().includes('/api/v1/my/client/records') && r.request().method() === 'POST';
}

test.describe('#649 — единое поле: BY-кейс записи на record-only пути', () => {
  // Anonymous start: opt out of the project-level storageState (the c1
  // session). MANDATORY since #771: this spec's OTP verify must not ride
  // c1's cookie — the verify would treat it as a foreign-account handover
  // and revoke c1's session for every later spec of the run (the lesson
  // of the 08.12 CI red: this spec poisoned the shared c1 session).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('вошедший BY-клиент: телефон сессии подставлен на «+375» и редактируемый, запись уносит канонический +375', async ({
    page,
  }) => {
    const phone = uniqueTestPhoneBy();
    const activity = await createTomorrowActivity();
    try {
      // ── SETUP: the BY client session over the OTP API dance ────────────
      // Origin = the WEB origin (the OTP routes carry verify_origin — the
      // header must be in the stack's CORS list; the globalSetup trick).
      const origin = `http://127.0.0.1:${resolveWebPort()}`;
      const requestResp = await page.request.post(`${BACKEND}/api/v1/auth/otp/request`, {
        data: { phone },
        headers: { Origin: origin },
      });
      expect(requestResp.status(), 'OTP request for the BY phone').toBe(202);
      const code = readOtpCode(phone);
      const verifyResp = await page.request.post(`${BACKEND}/api/v1/auth/otp/verify`, {
        data: { phone, code },
        headers: { Origin: origin },
      });
      expect(verifyResp.ok(), 'OTP verify established the BY session').toBeTruthy();

      // ── ACT: the booking form on a factory activity ────────────────────
      await page.goto('/');
      await page.getByRole('button', { name: 'Завтра' }).click({ timeout: 30_000 });
      const card = page.locator(`[data-card-id="${activity.id}"]`);
      await expect(card).toBeVisible();
      await card.click();
      const detail = page.locator('[data-testid="overlay-panel"]');
      await expect(detail).toBeVisible();
      await detail.getByRole('button', { name: 'Участвовать' }).click();

      // #697: the form's panel is booking-panel — the detail stays open beneath.
      const panel = page.locator('[data-testid="booking-panel"]');
      await expect(panel).toBeVisible();

      // US-3 for a non-RU session: the phone is prefilled with the session
      // number (#771: EDITABLE), the selector shows «+375», the remainder
      // shows the national digits of the SESSION phone (derived from the
      // fixture's own +375 number — never hardcoded; BY carries no
      // AsYouType grouping for the 29-prefix digits, so the honest display
      // is the raw remainder), and the untouched value matches the session
      // → the green «confirmed» check.
      const expectedRemainder = phone.slice('+375'.length);
      const phoneInput = panel.locator('#contact-phone');
      await expect(phoneInput).toHaveValue(expectedRemainder);
      await expect(phoneInput).not.toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-country-select"]')).toContainText('+375');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toHaveAttribute(
        'aria-label',
        'Номер подтверждён',
      );

      await panel.locator('#contact-name').fill('Тест Беларус');
      await panel.getByLabel('Increase').first().click();

      // ── The record-only submit: one POST, no auth-transport leg ────────
      const bookingPost = page.waitForResponse(isBookingPost);
      await panel.getByRole('button', { name: 'Записаться' }).click();
      const resp = await bookingPost;
      expect(resp.status()).toBe(201);
      // The wire carries the CANONICAL BY phone.
      const body = (await resp.request().postDataJSON()) as { phone?: string };
      expect(body.phone).toBe(phone);

      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();

      // VERIFY DB: the record + the client under the canonical BY phone.
      const row = queryDBRow(
        `SELECT r.id AS record_id, r.activity_id FROM records r ` +
          `JOIN clients c ON r.client_id = c.id WHERE c.phone = '${escSql(phone)}'`,
      );
      expect(row, 'the booking record exists under the BY phone').not.toBeNull();
      expect(row!.activity_id).toBe(activity.id);
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });
});
