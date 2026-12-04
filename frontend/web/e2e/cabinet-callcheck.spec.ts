/**
 * cabinet-callcheck.spec.ts — #593 Task 6, rev.9 rework (#651 Task 9).
 *
 * Dev transport (CALLCHECK_TRANSPORT=dev): initiate hands out the fixed
 * dev number; the client's call is imitated through POST /auth/call/dev-done.
 *
 * - US-2 «Вход в кабинет звонком» (рев.9): /cabinet has NO method picker —
 *   the masked phone + ONE «Подтвердить звонком» submit launches the call
 *   at once: the launching skeleton («Запускаем звонок…») covers the whole
 *   initiate flight, then the call screen; dev-done → poll `confirmed` →
 *   the session flips the cabinet to «Мои записи» (redirect to
 *   /cabinet/records) with the auth user's phone confirmed in the DB.
 * - US-4 (#649): the unified field — «Беларусь» picked in the «+7 ⌄»
 *   selector, a canonical «+37529…» number takes the FULL path on the dev
 *   transport (the backend accepts any dictionary-country E.164; the dev
 *   confirmation works for any country).
 * - US-5 «Окно истекло»: a dev check expires ONLY through the local
 *   window (the dev provider always answers waiting), so the spec
 *   time-travels the check row's created_at past the 300-s window
 *   (inside the 360-s purge TTL) → the dead phase: «Время вышло» in the
 *   persistent status slot + «Обновить», the number is gone; «Обновить»
 *   issues a FRESH initiate (new handle + window) which confirms fine.
 * - US-5b «Проверка недействительна» (A.4): invalid is proven ONLY via a
 *   repeated initiate (a second tab): the same POST the UI sends
 *   replaces the phone's live check — the page's old handle starts
 *   answering 404 → «Проверка недействительна — …» + «Обновить», the
 *   number is gone; «Обновить» opens a fresh call screen. Natural expiry
 *   never proves invalidity (the spec's explicit constraint).
 */
import { test, expect } from 'playwright/test';
import {
  DEV_CALL_PHONE,
  DEV_CALL_PRETTY,
  initiateViaUi,
  initiateRepeat,
  captureInitiate,
  imitateDevCall,
  backdateAuthCallWindow,
  cleanupCallcheckData,
  readAuthCallRow,
  escSql,
  uniqueTestPhone,
  uniqueTestPhoneBy,
} from './fixtures/callcheck';
import { queryDBRow } from './fixtures/db-query';

/** Anonymous flows: opt out of the project-level storageState (the
 * globalSetup c1 session) — the admin e2e opt-out pattern. */
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('#651 cabinet callcheck (dev transport)', () => {
  test('US-2: submit launches the call — skeleton → call screen → «Мои записи»', async ({
    page,
    request,
  }) => {
    const phone = uniqueTestPhone();
    try {
      await page.goto('/cabinet');

      // Rev.9: the cabinet never shows the method picker — one phone form.
      await expect(page.locator('[data-testid="cabinet-phone-input"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-method-picker"]')).toHaveCount(0);

      // Hold the initiate wire so the launching skeleton is OBSERVABLE:
      // a fast local backend resolves the check before an assertion could
      // see the skeleton — the hold makes the frame deterministic.
      // (The holder object defeats TS's closure-blind narrowing of a
      // plain `let` assigned from inside the route handler.)
      const INITIATE_ROUTE = /\/api\/v1\/auth\/call\/initiate$/;
      const releaseRef: { current: (() => void) | null } = { current: null };
      await page.route(INITIATE_ROUTE, async (route) => {
        await new Promise<void>((resolve) => {
          releaseRef.current = resolve;
        });
        await route.continue();
      });

      const initiationPromise = captureInitiate(page);
      await page.locator('[data-testid="cabinet-phone-input"]').fill(phone);
      await page.locator('[data-testid="cabinet-phone-submit"]').click();

      // The launching skeleton covers the whole initiate flight (rev.9:
      // the submit IS the launch — no picker in between).
      await expect(page.locator('[data-testid="auth-call-launching"]')).toBeVisible();
      releaseRef.current?.();
      const initiation = await initiationPromise;
      await page.unroute(INITIATE_ROUTE);
      expect(initiation.call.phone).toBe(DEV_CALL_PHONE);

      // The call screen replaces the skeleton: the tel number (the
      // visual-compliance check «экран звонка в кабинете») + the timer.
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      const number = page.locator('[data-testid="auth-call-number"]');
      await expect(number).toHaveAttribute('href', `tel:${DEV_CALL_PHONE}`);
      await expect(number).toHaveText(DEV_CALL_PRETTY);
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      // #648: the bottom bar's «Связаться с нами» — collapsed on arrival,
      // four channel icons when opened, each found by its visible caption.
      const toggle = page.locator('[data-testid="contact-toggle"]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      const contactBlock = page.locator('[data-testid="contact-channels"]');
      await expect(contactBlock).toBeVisible();
      await expect(contactBlock.locator('a')).toHaveCount(4);
      for (const caption of ['Max', 'Telegram', 'Телефон', 'Почта']) {
        await expect(
          contactBlock.getByRole('link', { name: new RegExp(`^${caption}`) }),
        ).toBeVisible();
      }

      // Dev call imitation → the poll confirms → the session lands → the
      // cabinet redirects to its first section. The 30-s budget absorbs a
      // fresh dev server's first-hit compile of the target route (the
      // 10-s default proved too tight under load).
      await imitateDevCall(request, initiation.handle);
      await expect(page).toHaveURL(/\/cabinet\/records/, { timeout: 30_000 });
      await expect(page.locator('[data-testid="cabinet-nav"]')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Мои записи' })).toBeVisible();
      await expect(page.locator('[data-testid="my-records-empty"]')).toBeVisible();

      // VERIFY DB: the finalizer find-or-created the auth user with the
      // phone confirmed (the shared client-login finalizer, #593).
      const user = queryDBRow(
        `SELECT phone_is_confirmed FROM users WHERE phone = '${escSql(phone)}'`,
      );
      expect(user, 'the auth user exists under the test phone').not.toBeNull();
      expect(Number(user!.phone_is_confirmed)).toBe(1);
    } finally {
      cleanupCallcheckData(phone);
    }
  });

  test('US-4 (#649): «Беларусь» in the selector — «+375…» takes the full path on the dev transport', async ({
    page,
    request,
  }) => {
    const phone = uniqueTestPhoneBy();
    try {
      await page.goto('/cabinet');

      // The unified field (#649): the country is chosen in the «+7 ⌄»
      // selector (the click-open popover), then the BY number goes in.
      await expect(page.locator('[data-testid="cabinet-phone-input"]')).toBeVisible();
      await expect(page.locator('[data-testid="phone-country-select"]')).toHaveText(
        '+7',
      );

      // The helper picks «Беларусь» in the selector, fills the canonical
      // «+37529…» (the international parse re-binds the same country) and
      // submits — the call launches at once (rev.9: no picker).
      const initiation = await initiateViaUi(page, 'cabinet', phone, 'BY');

      // The wire accepted the dictionary-country number; the dev transport
      // hands out its fixed service number as before.
      expect(initiation.call.phone).toBe(DEV_CALL_PHONE);

      // The call screen (the «экран звонка в кабинете» VC check) —
      // full path: the client confirms via the dev-call imitator, the
      // session lands, the cabinet redirects to «Мои записи».
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-number"]')).toHaveText(
        DEV_CALL_PRETTY,
      );
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      await imitateDevCall(request, initiation.handle);
      await expect(page).toHaveURL(/\/cabinet\/records/, { timeout: 30_000 });
      await expect(page.locator('[data-testid="cabinet-nav"]')).toBeVisible();

      // VERIFY DB: the finalizer find-or-created the auth user under the
      // canonical BY phone, confirmed (the shared client-login finalizer).
      const user = queryDBRow(
        `SELECT phone_is_confirmed FROM users WHERE phone = '${escSql(phone)}'`,
      );
      expect(user, 'the auth user exists under the BY test phone').not.toBeNull();
      expect(Number(user!.phone_is_confirmed)).toBe(1);
    } finally {
      cleanupCallcheckData(phone);
    }
  });

  test('US-5: окно истекло → «Время вышло» + «Обновить» → fresh call screen confirms', async ({
    page,
    request,
  }) => {
    const phone = uniqueTestPhone();
    try {
      await page.goto('/cabinet');
      const first = await initiateViaUi(page, 'cabinet', phone);
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      // The time-travel needs a LIVE row: assert it exists and is still
      // `pending` BEFORE backdating — a no-op UPDATE (the row already
      // purged or consumed) must fail HERE, not as a later «Время вышло»
      // timeout with no cause.
      const checkRow = readAuthCallRow(phone);
      expect(checkRow, 'the live check row exists before the time-travel').not.toBeNull();
      expect(checkRow!.status).toBe('pending');

      // Time-travel the live check past its 300-s window (the dev check
      // expires through the local window only — see the fixture). The
      // next browser poll reports `expired` → the screen flips.
      backdateAuthCallWindow(phone);

      // The dead phase: «Время вышло» in the persistent status slot,
      // «Обновить» instead of the number — the number is GONE.
      await expect(page.getByRole('status')).toHaveText('Время вышло');
      const refresh = page.locator('[data-testid="auth-call-refresh"]');
      await expect(refresh).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-number"]')).toHaveCount(0);

      // The refresh: a FRESH initiate — new handle, new window, live screen.
      const retryPromise = captureInitiate(page);
      await refresh.click();
      const second = await retryPromise;
      expect(second.handle).not.toBe(first.handle);
      expect(second.call.phone).toBe(DEV_CALL_PHONE);
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-number"]')).toHaveText(
        DEV_CALL_PRETTY,
      );
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      // The retried check is fully functional: imitate the call → the
      // session lands → the cabinet redirects to «Мои записи».
      await imitateDevCall(request, second.handle);
      await expect(page).toHaveURL(/\/cabinet\/records/, { timeout: 30_000 });
      await expect(page.locator('[data-testid="cabinet-nav"]')).toBeVisible();
    } finally {
      cleanupCallcheckData(phone);
    }
  });

  test('US-5b: повторный initiate → 404 опроса → «Проверка недействительна» + «Обновить»', async ({
    page,
    request,
  }) => {
    const phone = uniqueTestPhone();
    try {
      await page.goto('/cabinet');
      const first = await initiateViaUi(page, 'cabinet', phone);
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();

      // The replacement initiate over the SAME wire the UI uses (what a
      // second tab does): the upsert replaces the phone's live check —
      // the page's old handle starts answering 404. Natural expiry never
      // proves invalidity here (the spec's A.4 constraint).
      const replacement = await initiateRepeat(request, phone);
      expect(replacement.handle).not.toBe(first.handle);

      // The page's next poll of the dead handle → the invalid phase
      // (budget: one 4-s poll cadence + the debounce window + load).
      await expect(page.getByRole('status')).toHaveText(
        'Проверка недействительна — обновите, чтобы получить новый номер',
        { timeout: 15_000 },
      );
      await expect(page.locator('[data-testid="auth-call-refresh"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-number"]')).toHaveCount(0);

      // «Обновить» re-initiates: a fresh handle and a live call screen.
      const retryPromise = captureInitiate(page);
      await page.locator('[data-testid="auth-call-refresh"]').click();
      const third = await retryPromise;
      expect(third.handle).not.toBe(first.handle);
      expect(third.handle).not.toBe(replacement.handle);
      await expect(page.locator('[data-testid="auth-call-screen"]')).toBeVisible();
      await expect(page.locator('[data-testid="auth-call-number"]')).toHaveText(
        DEV_CALL_PRETTY,
      );
      await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();
    } finally {
      cleanupCallcheckData(phone);
    }
  });
});
