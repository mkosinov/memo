/**
 * client-name-booking.spec.ts — #759: the name typed into the booking
 * form reaches the client card as a STANDALONE PUT /api/v1/my/client
 * right after phone confirmation, BEFORE the record request.
 *
 * - US-1 + US-2 (one test, anonymous start): a NEW client books with the
 *   name «Максим» — the name PUT lands before the record POST on the
 *   wire, the card in the test DB carries «Максим»; the SAME client
 *   reopens the form (a second factory activity): the saved name and the
 *   session phone are prefilled, the phone shows the green «confirmed»
 *   check; the corrected name lands in the card and the audit journal
 *   carries the old and the new value.
 * - US-3: a client who logged in earlier and never named themselves —
 *   the phone is prefilled (with the check), the name field is EMPTY;
 *   the typed name is saved.
 * - US-4: the name request FAILS (route abort, PUT only — the session
 *   GET must survive) — the booking still succeeds and the helper logs
 *   exactly one console warning (the degradation contract).
 *
 * Anonymous flows: opt out of the project-level storageState (the
 * globalSetup c1 session) — the booking-callcheck pattern; API login via
 * the OTP dance — the booking-unified-phone pattern. Every test books a
 * factory activity for TOMORROW and cleans its client rows by the
 * unique phone.
 */
import { test, expect } from 'playwright/test';
import type { Page, Request } from 'playwright/test';
import { createTomorrowActivity, deleteTestActivity } from './fixtures/admin-activity';
import { uniqueTestPhone, cleanupCallcheckData, escSql } from './fixtures/callcheck';
import { readOtpCode } from './fixtures/otp-code';
import { queryDBRow } from './fixtures/db-query';
import { resolveBackendUrl } from './lib/backend-url';
import { resolveWebPort } from './lib/stack-port';

const BACKEND = resolveBackendUrl();

/** Anonymous start: the project-level c1 storageState is opted out. */
test.use({ storageState: { cookies: [], origins: [] } });

/** The name save wire — PUT /api/v1/my/client (the #759 request). */
function isNamePut(r: Request): boolean {
  return r.url().endsWith('/api/v1/my/client') && r.method() === 'PUT';
}

/** The booking wire — POST /api/v1/my/client/records. */
function isRecordPost(r: Request): boolean {
  return (
    r.url().includes('/api/v1/my/client/records') && r.method() === 'POST'
  );
}

/** The LINKED client card row under the confirmed phone (a unique test
 * phone has exactly one card, linked to its auth user at first login). */
function linkedCardRow(phone: string): Record<string, any> | null {
  return queryDBRow(
    `SELECT c.id, c.name FROM clients c ` +
      `JOIN users u ON c.user_id = u.id WHERE u.phone = '${escSql(phone)}'`,
  );
}

/** API login for the page's own context (the cookie lands in the shared
 * jar — booking-unified-phone pattern): request the code, read it from
 * the test DB, verify. */
async function apiLogin(page: Page, phone: string): Promise<void> {
  const origin = `http://127.0.0.1:${resolveWebPort()}`;
  const requestResp = await page.request.post(`${BACKEND}/api/v1/auth/otp/request`, {
    data: { phone },
    headers: { Origin: origin },
  });
  expect(requestResp.status(), 'OTP request').toBe(202);
  const code = readOtpCode(phone);
  const verifyResp = await page.request.post(`${BACKEND}/api/v1/auth/otp/verify`, {
    data: { phone, code },
    headers: { Origin: origin },
  });
  expect(verifyResp.ok(), 'OTP verify established the session').toBeTruthy();
}

/** Open a factory activity's booking form from the «Завтра» tab
 * (card → detail → «Участвовать»). */
async function openBookingForm(page: Page, activityId: string) {
  await page.getByRole('button', { name: 'Завтра' }).click();
  const card = page.locator(`[data-card-id="${activityId}"]`);
  await expect(card).toBeVisible();
  await card.click();
  const detail = page.locator('[data-testid="overlay-panel"]');
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: 'Участвовать' }).click();
  const panel = page.locator('[data-testid="booking-panel"]');
  await expect(panel).toBeVisible();
  return panel;
}

/** One seat + the contact name; the phone rides the session (or is typed
 * by the caller in the anonymous path before this). */
async function fillAndSubmit(panel: ReturnType<Page['locator']>, name: string) {
  await panel.locator('#contact-name').fill(name);
  await panel.getByLabel('Increase').first().click();
  await panel.getByRole('button', { name: 'Записаться' }).click();
}

/** The SMS leg of the in-form login: method picker → code → verify. */
async function verifySmsInForm(page: Page, phone: string) {
  await page.locator('[data-testid="auth-method-sms"]').click();
  await page.getByRole('button', { name: /Отправить код/i }).click();
  const code = readOtpCode(phone);
  await page.getByTestId('otp-code-input').fill(code);
  await page.getByRole('button', { name: /Подтвердить/i }).click();
}

test.describe('#759 — имя клиента из формы записи', () => {
  test('US-1+US-2: новое имя доходит до карточки; повторное открытие подставляет имя и телефон с галочкой', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    // The wire order log: the name PUT must precede the record POST.
    const wireOrder: string[] = [];
    page.on('request', (r) => {
      if (isNamePut(r)) wireOrder.push('name');
      if (isRecordPost(r)) wireOrder.push('record');
    });

    let secondActivity: Awaited<ReturnType<typeof createTomorrowActivity>> | null = null;
    try {
      // ── US-1: anonymous booking with the typed name ────────────────────
      await page.goto('/');
      const panel = await openBookingForm(page, activity.id);
      // The trunk-«8» dial (the field lifts the canonical onto the wire —
      // the #649 pattern); the typed name is the complaint's «Максим».
      await panel.locator('#contact-phone').fill(`8${phone.slice(2)}`);
      await fillAndSubmit(panel, 'Максим');

      // In-form login: SMS method → dev code from the test DB → verify.
      await verifySmsInForm(page, phone);

      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      // The name request went out BEFORE the record request — the «new
      // record» snapshot then already carries the new name.
      expect(wireOrder, 'PUT name precedes POST record').toEqual(['name', 'record']);
      // The card in the test DB carries the typed name.
      expect(linkedCardRow(phone)?.name).toBe('Максим');

      // ── US-2: the same client reopens the form ─────────────────────────
      secondActivity = await createTomorrowActivity();
      await page.goto('/');
      const panel2 = await openBookingForm(page, secondActivity.id);

      // Prefill: the saved name; the session phone readonly WITH the
      // green «confirmed» check instead of the clear ×.
      await expect(panel2.locator('#contact-name')).toHaveValue('Максим');
      const phoneInput = panel2.locator('#contact-phone');
      await expect(phoneInput).toHaveAttribute('readonly');
      await expect(panel2.locator('[data-testid="phone-confirmed"]')).toHaveAttribute(
        'aria-label',
        'Номер подтверждён',
      );

      // The corrected name lands in the card; the journal carries both.
      await fillAndSubmit(panel2, 'Максим Новый');
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      expect(linkedCardRow(phone)?.name).toBe('Максим Новый');

      const audit = queryDBRow(
        `SELECT changes FROM audit_logs WHERE entity = 'clients' ` +
          `AND entity_id = '${linkedCardRow(phone)!.id}' ` +
          `ORDER BY rowid DESC LIMIT 1`,
      );
      expect(JSON.parse(String(audit?.changes))).toEqual({
        name: ['Максим', 'Максим Новый'],
      });
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
      if (secondActivity) await deleteTestActivity(secondActivity.id);
    }
  });

  test('US-3: клиент без имени — поле имени пустое, введённое имя сохраняется', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    try {
      // Login via API BEFORE the page opens: a fresh account whose card
      // is the «Гость» stub — the client surface reads it as no name.
      await apiLogin(page, phone);

      await page.goto('/');
      const panel = await openBookingForm(page, activity.id);

      await expect(panel.locator('#contact-name')).toHaveValue('');
      const phoneInput = panel.locator('#contact-phone');
      await expect(phoneInput).toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toBeVisible();

      await fillAndSubmit(panel, 'Пётр');
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      expect(linkedCardRow(phone)?.name).toBe('Пётр');
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });

  test('US-4: запрос имени оборвался — запись создана, в консоли одно предупреждение', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    // Abort the NAME request only — method-filtered, or the session GET
    // would break too and the failure would not localize to the name save.
    await page.route('**/api/v1/my/client', async (route) => {
      if (route.request().method() === 'PUT') await route.abort();
      else await route.continue();
    });
    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    try {
      await apiLogin(page, phone);

      await page.goto('/');
      const panel = await openBookingForm(page, activity.id);

      await fillAndSubmit(panel, 'Сергей');
      // The degradation contract: the booking still lands, one warning.
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      expect(warnings.filter((t) => t.includes('saveClientName'))).toHaveLength(1);

      const row = queryDBRow(
        `SELECT r.id FROM records r JOIN clients c ON r.client_id = c.id ` +
          `JOIN users u ON c.user_id = u.id WHERE u.phone = '${escSql(phone)}'`,
      );
      expect(row, 'the booking record exists despite the name failure').not.toBeNull();
      // The name did not reach the card (the request was aborted).
      expect(linkedCardRow(phone)?.name).not.toBe('Сергей');
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });
});
