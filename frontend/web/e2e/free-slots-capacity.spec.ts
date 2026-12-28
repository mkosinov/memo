/**
 * free-slots-capacity.spec.ts — GH #634 Task 2: the web e2e for the
 * free-slots product change (US-1/US-3/US-4), committed RED on main BY
 * DESIGN — this file is the RED stage of RED-GREEN-REFACTOR. Today the
 * schedule card shows «Уже N гостя/гостей» (MKCard, guestsCount =
 * occupied) and the booking form's tariff counters are each capped at
 * 99 independently (the Counter default), so every NEW-behaviour assert
 * below fails on main for exactly that reason; the spec turns GREEN as
 * Tasks 3-5 land:
 *
 *   US-1 (Task 3): capacity 10, 3 seats pre-booked via bookViaApi
 *        (three c1 records × 1 seat) → the «Завтра» card reads
 *        «Свободно 7 из 10» and never «Уже».
 *   US-3 (Task 3): capacity 1, its only seat pre-booked → the card
 *        reads «Мест нет».
 *   US-4 (Task 5, riding Task 1's two-tariff service): capacity 3, no
 *        pre-bookings — the form's tariff counters are capped by the
 *        SUM of seats against the free slots: raising the first counter
 *        to 2 and the second to 1 is bookable, while the third
 *        increment on EITHER counter is disabled («+» native disabled);
 *        submit → 201, the success screen, and a record with
 *        seats = 3 in the test DB (queryDBRow).
 *
 * Every step BEFORE a new-behaviour assert works on main today (card
 * render, form open, counter increments, the «Итого» sum) — the RED
 * failures are the behaviour asserts themselves, never timeouts,
 * selectors or fixture errors. No positive assert on «Уже N»: that
 * text disappears when Task 3 lands, and asserting it would keep the
 * spec red after GREEN.
 *
 * Fixtures (Task 1): createTomorrowActivity / createTwoTariffService /
 * bookViaApi / deleteTestActivity / deleteTestService. The UI path
 * (open «Завтра» card → detail overlay → booking form → tariff
 * counters) is shared with the visual-baseline spec via
 * fixtures/free-slots-flow.ts (Task 9 extraction — assertions here are
 * unchanged). The project
 * storageState is the authenticated seed client c1 — the booking form
 * submits without an auth step. Cleanup drill per test: delete the
 * ACTIVITY first (its records ride the cascade), then the service;
 * a leftover-row check proves the shared test DB stayed clean.
 */
import { test, expect } from 'playwright/test';
import type { Response } from 'playwright/test';
import {
  createTomorrowActivity,
  deleteTestActivity,
  createTwoTariffService,
  deleteTestService,
  TARIFF_BASIC_TITLE,
  TARIFF_PREMIUM_TITLE,
  TWO_TARIFF_SERVICE_TITLE,
  type TestActivity,
} from './fixtures/admin-activity';
import { bookViaApi } from './fixtures/api-booking';
import {
  openTomorrowCard,
  openDetailOverlay,
  openBookingForm,
  tariffIncreaseButton,
  assertNoLeftoverRecords,
} from './fixtures/free-slots-flow';
import { queryDBRow } from './fixtures/db-query';
import { uniqueTestPhone } from './fixtures/callcheck';
import { cleanupMintedLogin, mintClientLogin } from './fixtures/minted-client';

/** The booking wire — POST /api/v1/my/client/records (the route the
 * authenticated form submits to; booking-error-l10n's filter). */
function isBookingPost(r: Response): boolean {
  return r.url().includes('/api/v1/my/client/records') && r.request().method() === 'POST';
}

test.describe('#634 — свободные места на карточке и лимит суммы счётчиков (RED на main)', () => {
  test('US-1: вместимость 10, занято 3 — карточка «Свободно 7 из 10», без «Уже»', async ({
    page,
  }) => {
    // SETUP: an open activity tomorrow with 10 seats, 3 of them taken
    // by seed client c1 through the real booking API (one seat each).
    const activity = await createTomorrowActivity({ capacity: 10 });
    let bodyError: unknown = null;
    try {
      for (let seat = 1; seat <= 3; seat++) {
        await bookViaApi(page, activity.id, [{ name: `Тест Гость ${seat}` }]);
      }

      // ACT: the «Завтра» calendar tab, the card located by its id
      // (shared UI path — fixtures/free-slots-flow.ts).
      const card = await openTomorrowCard(page, activity.id);

      // NEW BEHAVIOUR (#634 Task 3): free/capacity phrasing instead of
      // the social-proof «Уже N». RED on main: the card still shows
      // «Уже 3 гостя».
      await expect(card).toContainText('Свободно 7 из 10');
      await expect(card).not.toContainText('Уже');
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('US-3: вместимость 1, единственное место занято — карточка «Мест нет»', async ({
    page,
  }) => {
    // SETUP: a one-seat activity tomorrow; its only seat is gone.
    const activity = await createTomorrowActivity({ capacity: 1 });
    let bodyError: unknown = null;
    try {
      await bookViaApi(page, activity.id, [{ name: 'Тест Гость 1' }]);

      // ACT: the «Завтра» tab, the card by its id (shared UI path).
      const card = await openTomorrowCard(page, activity.id);

      // NEW BEHAVIOUR (#634 Task 3): a full activity declares «Мест
      // нет». RED on main: the card still shows «Уже 1 гостя».
      await expect(card).toContainText('Мест нет');
      await expect(card).not.toContainText('Уже');
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('US-4: два тарифа, вместимость 3 — сумма счётчиков ограничена, в БД seats=3', async ({
    page,
  }) => {
    // SETUP: a public paid service with exactly two tariffs (order NOT
    // guaranteed — pick by the canon titles), an activity on it with
    // 3 free seats and no pre-bookings.
    const service = await createTwoTariffService();
    const clientPhone = uniqueTestPhone();
    let clientToken: string | null = null;
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      const basic = service.tariffs.find((t) => t.title === TARIFF_BASIC_TITLE);
      const premium = service.tariffs.find((t) => t.title === TARIFF_PREMIUM_TITLE);
      if (!basic || !premium) {
        throw new Error(
          `[free-slots] two-tariff service lacks the canon tariffs: ` +
            `${JSON.stringify(service.tariffs)}`,
        );
      }
      // The form saves the name before every booking. Use a fresh account
      // so this test does not rename c1 or spend its rename quota.
      clientToken = await mintClientLogin(page, clientPhone, 'Тест Клиент');
      activity = await createTomorrowActivity({ capacity: 3, serviceId: service.id });

      // ACT: card → detail → booking form (shared UI path —
      // fixtures/free-slots-flow.ts); one counter per tariff.
      const card = await openTomorrowCard(page, activity.id);
      // Positive control: THIS card is the two-tariff service's.
      await expect(card.locator('h3')).toHaveText(TWO_TARIFF_SERVICE_TITLE);
      const detail = await openDetailOverlay(card);
      const panel = await openBookingForm(detail);

      // US-3 (#649) + #771: the logged-in client's session phone is shown
      // FORMATTED in the composite field — «+7 ⌄» selector + the grouped
      // remainder of the test client's session phone, never the raw
      // wire string — and it is EDITABLE (the #499 lock is revoked); the
      // untouched value matches the session → the green check.
      const phoneInput = panel.locator('#contact-phone');
      const national = clientPhone.slice(2);
      await expect(phoneInput).toHaveValue(
        `${national.slice(0, 3)} ${national.slice(3, 6)}-${national.slice(6, 8)}-${national.slice(8)}`,
      );
      await expect(phoneInput).not.toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toHaveAttribute(
        'aria-label',
        'Номер подтверждён',
      );
      await expect(panel.locator('[data-testid="phone-country-select"]')).toContainText('+7');

      await panel.locator('#contact-name').fill('Тест Лимит');

      // Raise the basic counter to 2 and the premium counter to 1.
      const basicPlus = tariffIncreaseButton(panel, basic.id);
      const premiumPlus = tariffIncreaseButton(panel, premium.id);
      await basicPlus.click();
      await basicPlus.click();
      await premiumPlus.click();

      // Checkpoint (works on main too): both counters registered —
      // the «Итого» line carries 2×1500 + 1×2500 = 5500 ₽ (ru-RU
      // thousands separator is a space/NBSP).
      await expect(panel.getByText(/Итого:/)).toHaveText(/Итого: 5[\u00A0\u202F ]500 ₽/);

      // NEW BEHAVIOUR (#634 Task 5): the SUM of the counters is capped
      // to the free slots (3) — the third increment is unavailable on
      // EITHER counter. RED on main: each counter is independently
      // capped at 99, both «+» buttons are still enabled.
      await expect(basicPlus).toBeDisabled();
      await expect(premiumPlus).toBeDisabled();

      // SUBMIT: the separate name write succeeds before the booking POST.
      const namePut = page.waitForResponse(
        (response) => response.url().endsWith('/api/v1/my/client') &&
          response.request().method() === 'PUT',
      );
      const bookingPost = page.waitForResponse(isBookingPost);
      await panel.getByRole('button', { name: 'Записаться' }).click();
      const [nameResponse, bookingResponse] = await Promise.all([namePut, bookingPost]);
      expect(nameResponse.status()).toBe(200);
      expect(bookingResponse.status()).toBe(201);

      // VERIFY UI: the success screen the other booking specs assert.
      // (#697: the «Вы записаны!» title moved into the panel header —
      // assert it on the panel, not inside the success content block.)
      const success = page.locator('[data-testid="booking-success"]');
      await expect(success).toBeVisible();
      await expect(page.locator('[data-testid="booking-panel"]')).toContainText('Вы записаны!');

      // VERIFY DB: ONE record for the activity with seats = 3.
      const row = queryDBRow(
        `SELECT id, seats FROM records WHERE activity_id = '${activity.id}'`,
      );
      expect(row, 'the 3-seat booking landed on the two-tariff activity').not.toBeNull();
      expect(Number(row!.seats)).toBe(3);
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      // ORDER CONTRACT (Task 1): the activity FIRST — the service is
      // undeletable under a live activity — then the service.
      try {
        if (activity) await deleteTestActivity(activity.id);
        await deleteTestService(service.id);
        if (activity) assertNoLeftoverRecords(activity.id, bodyError);
      } finally {
        if (clientToken) cleanupMintedLogin(clientPhone, clientToken);
      }
    }
  });
});
