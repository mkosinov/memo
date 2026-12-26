/**
 * cabinet-payments.spec.ts — #513 Task 9: the «Мои платежи» screen
 * (User Scenario С4), extended by #850 Task 11 (US-6: the cashbox
 * label; commission and balance never reach the cabinet).
 *
 *   С4 — the logged-in seed client (c1 «Анна Иванова», the project's
 *        storageState default) opens /cabinet/payments and sees her
 *        payments with lesson context: amount, method, payment date and
 *        the record's service title + lesson date.
 *   US-6 — each row labels the payment's CASHBOX (its display name,
 *        e.g. «Карта»); a legacy payment without a cashbox falls back
 *        per the label priority (cashbox_name → method label →
 *        «Способ не указан»); NO commission or balance figure exists
 *        anywhere on the page.
 *
 * Seed facts (backend/src/seed/seed.py; sort = created_at DESC, id ASC):
 *   p1 → r1: 6 000 ₽, cashbox «Карта» (fixed #850 uuid), record
 *        «Морской пейзаж» 2026-06-15
 *   p4 → r4: 2 000 ₽, cashbox «Наличные», record «Мини-картина
 *        акрилом» 2026-06-16
 *   Both payments share the seed-time created_at, so ROW ORDER is not
 *   pinned — rows are located by amount. The payment's own date is the
 *   seed time (stack-start dependent) — asserted by its formatted shape,
 *   not an exact value.
 *   The legacy payment (#850) is p7 → r6: 500 ₽ with cashbox_id = NULL
 *   AND method = NULL (the pre-#850 shape the migration backfill leaves
 *   for unassigned rows) — the seed yields the «Способ не указан» label,
 *   and the spec pins exactly that. r6 belongs to client c4 «Дмитрий
 *   Козлов» (+79004567890), next to his p6 → r6: 1 500 ₽, cashbox
 *   «Наличные», record «Морской пейзаж» 2026-06-20 — so the legacy
 *   assertion rides a MINTED c4 session (no OTP send: the OTP wire
 *   allows 5 distinct phones per IP per 15 min and the full serial suite
 *   rides at that boundary; c1 reuses the saved globalSetup session and
 *   burns no OTP budget). A pre-#850 NULL-cashbox payment cannot be
 *   created through the API anymore (every POST resolves a cashbox),
 *   so the seed row is the only legacy specimen a browser can see.
 *
 *   The seed has no method-only fallback specimen (method is now a
 *   derived adapter of the cashbox — a payment with a cashbox always
 *   carries cashbox_name), so the middle label-priority tier has no
 *   seed representation; it stays covered by component tests
 *   (to-my-payment-vm.test.ts).
 */
import { test, expect, type Page } from 'playwright/test';
import { randomBytes, randomUUID } from 'crypto';
import { queryDB } from './fixtures/db-query';

/** Seed client c4 «Дмитрий Козлов» — the only cabinet client carrying
 * the legacy NULL-cashbox payment p7 (seed _RECORD_RAW: r6 → c4). The
 * seed mints RANDOM client uuids per database (only the built-in
 * cashboxes carry fixed ids) — the PHONE is the stable key. */
const SEED_CLIENT_C4_PHONE = '+79004567890';

/**
 * Mint c4's client session straight into the test DB (the client-name-
 * booking mintClientLogin idiom, linked to the EXISTING seed card): a
 * user row for c4's phone, the card's user_id link, the session row, the
 * cookie on the context. NO OTP send — the backend's OTP wire allows
 * 5 distinct phones per IP per 15 min (src/auth/service.py «не более 5
 * разных номеров на один IP») and the full serial suite rides at that
 * boundary: the former dedicated OTP login for c4 was the run's 6th
 * distinct phone and tripped 429, starving this very test. The screen
 * under test is the payments page, not the login flow (real OTP logins
 * stay covered by the auth and booking specs).
 */
function mintC4ClientLogin(page: Page): string {
  const userId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  queryDB(
    `INSERT INTO users (id, phone, password_hash, role, ` +
      `email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at) ` +
      `VALUES ('${userId}', '${SEED_CLIENT_C4_PHONE}', NULL, NULL, 0, 1, 1, ` +
      `datetime('now'), datetime('now'))`,
  );
  queryDB(
    `UPDATE clients SET user_id = '${userId}', updated_at = datetime('now') ` +
      `WHERE phone = '${SEED_CLIENT_C4_PHONE}'`,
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

/** Remove the minted rows (unlink the seed card first — FK order). */
function cleanupC4Login(token: string): void {
  queryDB(`DELETE FROM sessions WHERE token = '${token}'`);
  queryDB(`UPDATE clients SET user_id = NULL WHERE phone = '${SEED_CLIENT_C4_PHONE}'`);
  queryDB(`DELETE FROM users WHERE phone = '${SEED_CLIENT_C4_PHONE}'`);
}

/**
 * US-6 money discipline: the page's ONLY money figures are the rows'
 * rubles amounts (exact texts, order-free), and the words «Комиссия»,
 * «Баланс», «Остаток» plus any kopecks-formatted string («… коп.»,
 * decimal-comma money) are absent page-wide — a commission or a
 * cashbox balance leaking into the cabinet fails at least one probe.
 */
async function assertRublesOnlyMoney(page: Page, amounts: string[]): Promise<void> {
  const rubles = page.getByText('₽');
  await expect(rubles).toHaveCount(amounts.length);
  const texts = (await rubles.allTextContents()).map((t) => t.replace(/\u00A0/g, ' ').trim());
  expect(texts.sort()).toEqual([...amounts].sort());
  for (const word of ['Комиссия', 'Баланс', 'Остаток', 'коп.']) {
    await expect(page.getByText(word)).toHaveCount(0);
  }
  await expect(page.getByText(/,\d{2}\s?[₽к]/)).toHaveCount(0);
}

test.describe('#513 С4 — client sees the payment history with lesson context', () => {
  // Runs with the project-default storageState: globalSetup's OTP login
  // as seed client c1 (+79001234567) — the saved session is REUSED, no
  // fresh OTP send (the 20/15-min per-phone budget stays untouched).
  test('cabinet shows the seed payments with amount, method, date and service context', async ({ page }) => {
    await page.goto('/cabinet/payments');
    await expect(page).toHaveURL(/\/cabinet\/payments$/);

    // The section nav: «Мои платежи» active.
    const nav = page.locator('[data-testid="cabinet-nav"]');
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Мои платежи' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Exactly c1's two seed payments (isolation: c2/c3/c4/c5 payments
    // ride their own records and must never appear).
    const rows = page.locator('[data-testid="my-payment-row"]');
    await expect(rows).toHaveCount(2);

    // p1 — 6 000 ₽ via the «Карта» cashbox (#850 US-6: the label is the
    // cashbox's display NAME), for «Морской пейзаж» on 15 июня.
    const byCard = rows.filter({ hasText: '6 000 ₽' });
    await expect(byCard).toHaveCount(1);
    await expect(byCard.locator('[data-testid="my-payment-method"]')).toHaveText(
      'Карта',
    );
    const cardLesson = byCard.locator('[data-testid="my-payment-lesson"]');
    await expect(cardLesson).toHaveText('Морской пейзаж, 15 июня');

    // p4 — 2 000 ₽ via the «Наличные» cashbox, for «Мини-картина
    // акрилом» on 16 июня.
    const byCash = rows.filter({ hasText: '2 000 ₽' });
    await expect(byCash).toHaveCount(1);
    await expect(byCash.locator('[data-testid="my-payment-method"]')).toHaveText(
      'Наличные',
    );
    await expect(byCash.locator('[data-testid="my-payment-lesson"]')).toHaveText(
      'Мини-картина акрилом, 16 июня',
    );

    // The payment's own date renders in the cabinet's «D месяц» shape
    // (value = seed time — not pinned).
    for (const row of await rows.all()) {
      await expect(row.locator('[data-testid="my-payment-date"]')).toHaveText(
        /^\d{1,2} [а-яё]+$/,
      );
    }

    // One page — no pagination, no empty state.
    await expect(page.locator('[data-testid="list-pagination"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="my-payments-empty"]')).toHaveCount(0);

    // #850 US-6: the ONLY money on the page is the two rubles amounts —
    // no commission, no cashbox balance, no kopecks anywhere.
    await assertRublesOnlyMoney(page, ['6 000 ₽', '2 000 ₽']);
  });
});

test.describe('#850 US-6 — the legacy payment shows «Способ не указан»', () => {
  // ANONYMOUS start, deliberately: the c4 session is MINTED (see
  // mintC4ClientLogin) instead of riding the project-default c1
  // storageState — presenting a live session to a login for ANOTHER
  // phone retires it (the #771/#584 device-handover contract — «старая
  // сессия погашена»), which would kill the saved c1 storageState for
  // every later test of the serial local run.
  test.use({ storageState: { cookies: [], origins: [] } });
  test('c4 legacy p7 (no cashbox) falls back to «Способ не указан»; sibling p6 shows the cashbox name', async ({ page }) => {
    const token = mintC4ClientLogin(page);
    try {
      await page.goto('/cabinet/payments');
      await expect(page).toHaveURL(/\/cabinet\/payments$/);

      // Identity pin: the session card is c4 — the minted link took effect.
      await expect(page.locator('[data-testid="cabinet-phone"]')).toHaveText(
        SEED_CLIENT_C4_PHONE,
      );

      // Exactly c4's two payments: p6 (cashbox) + p7 (legacy).
      const rows = page.locator('[data-testid="my-payment-row"]');
      await expect(rows).toHaveCount(2);

      // Row locating rides the amount CELL with an anchored regex, not a
      // row hasText: «500 ₽» is a substring of «1 500 ₽» and would match
      // both rows (the c1 amounts above have no such collision).
      const amountCell = (rx: RegExp) =>
        rows.filter({
          has: page.locator('[data-testid="my-payment-amount"]', { hasText: rx }),
        });

      // p6 — 1 500 ₽ via the «Наличные» cashbox, «Морской пейзаж» on
      // 20 июня (r6 = ev_fixed_8, day 5 of the fixed week 2026-06-15).
      const byCash = amountCell(/^1 500 ₽$/);
      await expect(byCash).toHaveCount(1);
      await expect(byCash.locator('[data-testid="my-payment-method"]')).toHaveText(
        'Наличные',
      );
      await expect(byCash.locator('[data-testid="my-payment-lesson"]')).toHaveText(
        'Морской пейзаж, 20 июня',
      );

      // p7 — 500 ₽, the legacy payment: cashbox_id NULL and the derived
      // method NULL (the seed yields the last label-priority tier) →
      // «Способ не указан», same lesson.
      const legacy = amountCell(/^500 ₽$/);
      await expect(legacy).toHaveCount(1);
      await expect(legacy.locator('[data-testid="my-payment-method"]')).toHaveText(
        'Способ не указан',
      );
      await expect(legacy.locator('[data-testid="my-payment-lesson"]')).toHaveText(
        'Морской пейзаж, 20 июня',
      );

      // Same money discipline for the legacy mix: two rubles amounts, no
      // commission/balance figures anywhere.
      await assertRublesOnlyMoney(page, ['1 500 ₽', '500 ₽']);
    } finally {
      // Leave the seed canon intact: unlink the card, drop the minted
      // user and session (the web suite has no per-test DB reset).
      cleanupC4Login(token);
    }
  });
});
