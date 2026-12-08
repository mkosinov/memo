/**
 * booking-error-l10n.spec.ts — #538 Task 3 file; US-1 rebuilt for #634
 * (honest race): the booking-refusal block renders Russian by server CODE
 * (US-1 409 race pin, US-2 404 dictionary).
 *
 *   US-1 «Недостаточно мест» (#634 rebuild — honest race, US-5): a
 *        capacity-2 activity on the Task-1 two-tariff service gives its
 *        FIRST seat to the client's submit (201 through the real wire).
 *        WITHOUT reloading the page the form reopens (the stale page data
 *        keeps «Участвовать» enabled), and while it stays open a
 *        COMPETITIVE booking takes the LAST seat through the API
 *        (bookViaApi) — the form's submit then answers 409
 *        ACTIVITY_AT_CAPACITY → the booking-error block carries the
 *        server's Russian «Недостаточно мест» and no English ("seats
 *        occupied"/"Activity"). (The pre-#634 variant reopened the form
 *        on an already-exhausted activity — impossible since Task 4:
 *        «Участвовать» is natively disabled at free === 0.)
 *
 *   US-2 «Занятие исчезло» (#538's only behavioral change, untouched):
 *        between the form opening and the submit the test hard-deletes
 *        the activity row straight from the test DB (sqlite-exec — the
 *        admin DELETE's physical end-state) → 404 ACTIVITY_NOT_FOUND →
 *        the block shows the CODE_MESSAGES dictionary text «Занятие не
 *        найдено», not the English server message "Activity not found"
 *        (Task 1 pinned the leak RED on main; Task 2's dictionary fixed
 *        it — this is the E2E pin of the fix). This test is the ONLY
 *        remaining consumer of the seed-individual-activity fixture.
 *
 * US-1 runs on the project-default storageState (globalSetup's OTP login
 * of the seed client c1): the booking form submits through POST
 * /api/v1/my/client/records IMMEDIATELY — no auth step (#584 §4.2 moved
 * the booking branch under /my/client; the waitForResponse filter uses
 * that exact wire). Fixtures (Task 1): createTwoTariffService /
 * createTomorrowActivity / bookViaApi; cleanup drill: the ACTIVITY
 * first (the service is undeletable under a live activity), then the
 * service; a leftover-row check proves the shared test DB stayed clean.
 */
import { test, expect } from 'playwright/test';
import type { Page, Response } from 'playwright/test';
import {
  createTwoTariffService,
  createTomorrowActivity,
  deleteTestActivity,
  deleteTestService,
  type TestActivity,
} from './fixtures/admin-activity';
import { bookViaApi } from './fixtures/api-booking';
import {
  findSeedIndividualActivity,
  relocateSeedActivity,
  restoreSeedActivity,
  deleteActivityRow,
  cleanupActivityBookings,
} from './fixtures/seed-individual-activity';
import { queryDBRow, queryDBRows } from './fixtures/db-query';

/** The booking wire — POST /api/v1/my/client/records (the exact route
 * #584 §4.2 mounted; the response-status/code contract rides on it). */
function isBookingPost(r: Response): boolean {
  return r.url().includes('/api/v1/my/client/records') && r.request().method() === 'POST';
}

/** From the carousel to the filled booking form WITHOUT a reload — the
 * honest-race ACT 2: the card → the detail window → «Участвовать» → one
 * seat + the contact name (the phone is the read-only session phone). */
async function openFormOnCard(page: Page, activityId: string, name: string): Promise<void> {
  const card = page.locator(`[data-card-id="${activityId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  // The card tap opens the activity detail; its footer button books the slot.
  const detail = page.locator('[data-testid="overlay-panel"]');
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: 'Участвовать' }).click();

  // Booking form: one seat + the contact name (booking-closed-activity's
  // authenticated-fill pattern). #697: the form's panel is booking-panel —
  // the detail stays open beneath it.
  const panel = page.locator('[data-testid="booking-panel"]');
  await expect(panel).toBeVisible();
  await panel.locator('#contact-name').fill(name);
  await panel.getByLabel('Increase').first().click();
}

/** Drive the UI up to the filled booking form on a FRESH page load: home
 * → the calendar tab → openFormOnCard. */
async function openBookingForm(
  page: Page,
  activityId: string,
  tab: 'Завтра' | 'Сегодня',
  name: string,
): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: tab }).click();
  await openFormOnCard(page, activityId, name);
}

/** The cascade leftover check (free-slots-capacity's «never a silent
 * leak» drill): after deleteTestActivity the shared test DB must hold
 * NO records for the activity. Loud only when the body passed — a
 * cleanup finding never masks the body's own failure. */
function assertNoLeftoverRecords(activityId: string, bodyError: unknown): void {
  const leftover = queryDBRow(
    `SELECT id FROM records WHERE activity_id = '${activityId}'`,
  );
  if (leftover && bodyError === null) {
    throw new Error(
      `[booking-error-l10n] leftover records for activity ${activityId} — ` +
        'the activity delete cascade failed; the shared test DB leaked rows',
    );
  }
}

test.describe('#538 — блок ошибки брони говорит по-русски (словарь по кодам)', () => {
  test('US-1: честная гонка — конкурентная бронь уносит последнее место при открытой форме: 409 и «Недостаточно мест», без английского', async ({
    page,
  }) => {
    // SETUP: a paid service with two tariffs (Task 1 factory) + a
    // capacity-2 activity on it — the honest race needs a seat to lose.
    const service = await createTwoTariffService();
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 2, serviceId: service.id });

      // ACT 1 — the first submit takes ONE seat (201 via the real wire).
      await openBookingForm(page, activity.id, 'Завтра', 'Тест Гонка');
      const firstPost = page.waitForResponse(isBookingPost);
      await page
        .locator('[data-testid="booking-panel"]')
        .getByRole('button', { name: 'Записаться' })
        .click();
      const firstResp = await firstPost;
      expect(firstResp.status()).toBe(201);

      // One seat taken: the success screen + the DB row.
      await expect(page.locator('[data-testid="booking-success"]')).toBeVisible();
      const record = queryDBRow(
        `SELECT id, seats FROM records WHERE activity_id = '${activity.id}'`,
      );
      expect(record, 'the first booking landed on the factory activity').not.toBeNull();
      expect(Number(record!.seats)).toBe(1);

      // ACT 2 — WITHOUT reloading the page: close the success screen and
      // reopen the form. #697: «Закрыть» exits the WHOLE flow (booking +
      // detail); wait for the exit animations to drain before reopening.
      await page.getByRole('button', { name: 'Закрыть' }).click();
      await expect(page.locator('[data-testid="booking-panel"]')).toHaveCount(0);
      await openFormOnCard(page, activity.id, 'Тест Гонка');

      // THE HONEST RACE: while the form stays open, a competitive
      // booking (seed client c1 via the API) takes the LAST seat.
      await bookViaApi(page, activity.id, [{ name: 'Тест Конкурент' }]);

      // The form's submit now hits the exhausted activity → 409
      // (the waitForResponse is registered BEFORE the submit click).
      const refusalPost = page.waitForResponse(isBookingPost);
      await page
        .locator('[data-testid="booking-panel"]')
        .getByRole('button', { name: 'Записаться' })
        .click();
      const refusal = await refusalPost;
      expect(refusal.status()).toBe(409);
      // The stable, language-independent contract: the guard's code.
      const body = (await refusal.json()) as { detail?: { code?: string } };
      expect(body.detail?.code).toBe('ACTIVITY_AT_CAPACITY');

      // ASSERT UI — the refusal block: the server's Russian, no English.
      const errorBlock = page.locator('[data-testid="booking-error"]');
      await expect(errorBlock).toBeVisible();
      await expect(errorBlock).toContainText('Недостаточно мест');
      await expect(errorBlock).not.toContainText('seats occupied');
      await expect(errorBlock).not.toContainText('Activity');

      // VERIFY DB — the refused submit wrote nothing: exactly the two
      // records (ACT 1's + the competitive one), 2/2 seats committed.
      const rows = queryDBRows(
        `SELECT id, seats FROM records WHERE activity_id = '${activity.id}'`,
      );
      expect(rows, 'the race left exactly two records on the activity').toHaveLength(2);
      expect(rows.reduce((sum, row) => sum + Number(row.seats), 0)).toBe(2);
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      // ORDER CONTRACT (Task 1): the activity FIRST — the service is
      // undeletable under a live activity — then the service.
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('US-2: занятие удалено из БД между формой и отправкой — 404 и «Занятие не найдено», не "Activity not found"', async ({
    page,
  }) => {
    const seed = findSeedIndividualActivity();
    const slot = relocateSeedActivity(seed.id);
    try {
      // The form opens on the live activity; the contact is filled.
      await openBookingForm(page, seed.id, slot.tab, 'Тест Исчез');

      // Mid-form the activity vanishes: a direct test-DB write (the
      // task's sqlite-exec seam) — the admin DELETE's physical end-state.
      deleteActivityRow(seed.id);

      // The submit now hits a missing id → 404 ACTIVITY_NOT_FOUND.
      const submitPost = page.waitForResponse(isBookingPost);
      await page
        .locator('[data-testid="booking-panel"]')
        .getByRole('button', { name: 'Записаться' })
        .click();
      const refusal = await submitPost;
      expect(refusal.status()).toBe(404);
      const body = (await refusal.json()) as { detail?: { code?: string } };
      expect(body.detail?.code).toBe('ACTIVITY_NOT_FOUND');

      // ASSERT UI — the #538 dictionary text, not the English server message.
      const errorBlock = page.locator('[data-testid="booking-error"]');
      await expect(errorBlock).toBeVisible();
      await expect(errorBlock).toContainText('Занятие не найдено');
      await expect(errorBlock).not.toContainText('Activity not found');

      // VERIFY DB — nothing was written for the vanished activity.
      const row = queryDBRow(`SELECT id FROM records WHERE activity_id = '${seed.id}'`);
      expect(row, 'no record may exist for the deleted activity').toBeNull();
    } finally {
      cleanupActivityBookings(seed.id);
      // The row is either deleted (US-2's own maneuver) or still relocated
      // (a failure before the delete): the restore UPDATE is a no-op in
      // the first case and undoes the relocation in the second.
      restoreSeedActivity(seed.id, seed.originalStart);
    }
  });
});
