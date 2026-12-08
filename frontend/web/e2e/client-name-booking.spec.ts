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
import { randomBytes, randomUUID } from 'crypto';
import { createTomorrowActivity, deleteTestActivity } from './fixtures/admin-activity';
import { uniqueTestPhone, cleanupCallcheckData, escSql } from './fixtures/callcheck';
import { queryDB, queryDBRow } from './fixtures/db-query';
import { verifySmsInForm } from './fixtures/otp-in-form';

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
function linkedCardRow(phone: string): ReturnType<typeof queryDBRow> {
  return queryDBRow(
    `SELECT c.id, c.name FROM clients c ` +
      `JOIN users u ON c.user_id = u.id WHERE u.phone = '${escSql(phone)}'`,
  );
}

/** Mint a live CLIENT-audience login DIRECTLY in the test DB (the
 * backend suite's `_client_session` pattern): passwordless user + linked
 * card + session row, cookie set on the page's context. ZERO OTP sends —
 * the suite shares one 20-sends-per-15-min-per-IP wire (auth/service.py
 * §4.1) and a fresh OTP dance per test trips it near the suite's tail
 * (the US-4 429 lesson). The minted login is indistinguishable from an
 * OTP login for every route the #759 flow touches (the resolver checks
 * audience + active user + the card link). */
function mintClientLogin(
  page: Page,
  phone: string,
  cardName: string,
): string {
  const userId = randomUUID();
  const cardId = randomBytes(16).toString('hex');
  const token = randomBytes(32).toString('base64url');
  queryDB(
    `INSERT INTO users (id, phone, password_hash, role, ` +
      `email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at) ` +
      `VALUES ('${userId}', '${phone}', NULL, NULL, 0, 1, 1, ` +
      `datetime('now'), datetime('now'))`,
  );
  queryDB(
    `INSERT INTO clients (id, name, phone, user_id, is_active, created_at, updated_at) ` +
      `VALUES ('${cardId}', '${cardName}', '${phone}', '${userId}', 1, ` +
      `datetime('now'), datetime('now'))`,
  );
  queryDB(
    `INSERT INTO sessions (token, user_id, audience, created_at, ` +
      `last_extended_at, idle_deadline, absolute_deadline) VALUES ` +
      `('${token}', '${userId}', 'client', datetime('now'), datetime('now'), ` +
      `datetime('now', '+6 days'), datetime('now', '+29 days'))`,
  );
  page.context().addCookies([
    {
      name: 'memo_client_session',
      value: token,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    },
  ]);
  return token;
}

/** Remove the minted login rows (the session token first). */
function cleanupMintedLogin(phone: string, token: string): void {
  queryDB(`DELETE FROM sessions WHERE token = '${token}'`);
  cleanupCallcheckData(phone);
}

/** Open a factory activity's booking form from the «Завтра» tab
 * (card → detail → «Участвовать»). */
async function openBookingForm(page: Page, activityId: string) {
  await page.getByRole('button', { name: 'Завтра' }).click();
  const card = page.locator(`[data-card-id="${activityId}"]`);
  await expect(card).toBeVisible();
  // The other site specs open a carousel card with a plain whole-card
  // click, which lands only while the card is the deck's TOP card: a
  // buried card is covered at its centre (and at every inner element —
  // the covering slide spans the full stack height) by the card above,
  // and no UI gesture surfaces it (the stack's drag handling degrades a
  // synthetic mouse swipe into a tap on the covering card, proven in
  // the #759 US-2 deflake probes). This spec's US-2 legitimately holds
  // a SECOND factory card in the deck — the US-1 activity leaves the DB
  // only in the test's finally, and page.goto refetches it back on top.
  // So surface the target the way the other specs do: make it the deck's
  // only real card. The sibling factory activity (its id is read off the
  // deck DOM, never guessed) goes through the admin-API fixture drill,
  // then a reload rebuilds a clean deck and the plain click lands.
  const realCards = page.locator(
    '[data-testid="activity-card"]:not([data-card-id="custom-booking"])',
  );
  if ((await realCards.first().getAttribute('data-card-id')) !== activityId) {
    const deckIds = await realCards.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-card-id')),
    );
    for (const id of deckIds) {
      if (id && id !== activityId) await deleteTestActivity(id);
    }
    await page.goto('/');
    await page.getByRole('button', { name: 'Завтра' }).click();
    await expect(card).toBeVisible();
  }
  // Урок #706: под нагрузкой CI колода гидрируется/дозагружается и бокс
  // карточки плывёт — сырой клик падает на «element is not stable» (флейк
  // 08.12 на US-1+US-2). Ждём успокоения бокса до клика.
  await expect(async () => {
    const before = await card.boundingBox();
    await page.waitForTimeout(150);
    const after = await card.boundingBox();
    expect(after).toEqual(before);
  }).toPass({ timeout: 15_000 });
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

test.describe('#759 — имя клиента из формы записи', () => {
  // Дефлейк #761: помощник держит в колоде одну карточку — цель клика не накрыта соседней (#782).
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
      // Exit the success screen via «Закрыть» — it clears the booking AND
      // the activity card beneath (#697), so the home page keeps exactly
      // ONE tomorrow card for the second form: two factory cards land in
      // the MKCarousel deck and the side card intercepts the click.
      await page.getByRole('button', { name: 'Закрыть' }).click();
      secondActivity = await createTomorrowActivity();
      await page.goto('/');
      const panel2 = await openBookingForm(page, secondActivity.id);

      // Prefill: the saved name; the session phone WITH the green
      // «confirmed» check — editable since #771, the check marks the
      // untouched value as the session one.
      await expect(panel2.locator('#contact-name')).toHaveValue('Максим');
      const phoneInput = panel2.locator('#contact-phone');
      await expect(phoneInput).not.toHaveAttribute('readonly');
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
    let token: string | null = null;
    try {
      // Logged-in BEFORE the page opens (minted session — no OTP send):
      // a fresh account whose card is the «Гость» stub — the client
      // surface reads it as no name.
      token = mintClientLogin(page, phone, 'Гость');

      await page.goto('/');
      const panel = await openBookingForm(page, activity.id);

      await expect(panel.locator('#contact-name')).toHaveValue('');
      const phoneInput = panel.locator('#contact-phone');
      await expect(phoneInput).not.toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toBeVisible();

      await fillAndSubmit(panel, 'Пётр');
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      expect(linkedCardRow(phone)?.name).toBe('Пётр');
    } finally {
      if (token) cleanupMintedLogin(phone, token);
      await deleteTestActivity(activity.id);
    }
  });

  test('#771 смена номера: вошедший ввёл другой номер — вход по нему, имя и запись в новой учётке, старая сессия погашена', async ({
    page,
  }) => {
    const phoneA = uniqueTestPhone();
    const phoneB = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    let tokenA: string | null = null;
    try {
      // Logged-in under phone A (minted session — no OTP send).
      tokenA = mintClientLogin(page, phoneA, 'Старая учётка');

      await page.goto('/');
      const panel = await openBookingForm(page, activity.id);

      // The session phone prefills with the check; retyping another
      // number drops the check (the × returns).
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toBeVisible();
      await panel.locator('#contact-phone').fill(`8${phoneB.slice(2)}`);
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toHaveCount(0);

      await fillAndSubmit(panel, 'Новый Клиент');
      // The in-form login by the ENTERED number: SMS method → dev code → verify.
      await verifySmsInForm(page, phoneB);

      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      // The device handover (the backend revoked the presented foreign
      // session in the verify commit): A's minted session is gone.
      expect(
        queryDBRow(`SELECT token FROM sessions WHERE token = '${tokenA}'`),
      ).toBeNull();
      // The name PUT and the record live under B's (new) account.
      expect(linkedCardRow(phoneB)?.name).toBe('Новый Клиент');
      const row = queryDBRow(
        `SELECT r.id FROM records r JOIN clients c ON r.client_id = c.id ` +
          `JOIN users u ON c.user_id = u.id WHERE u.phone = '${escSql(phoneB)}'`,
      );
      expect(row, 'the record exists under the new account').not.toBeNull();
    } finally {
      if (tokenA) cleanupMintedLogin(phoneA, tokenA);
      cleanupCallcheckData(phoneB);
      await deleteTestActivity(activity.id);
    }
  });

  test('US-4: запрос имени оборвался — запись создана, в консоли одно предупреждение', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    let token: string | null = null;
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
      token = mintClientLogin(page, phone, 'Гость');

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
      if (token) cleanupMintedLogin(phone, token);
      await deleteTestActivity(activity.id);
    }
  });
});
