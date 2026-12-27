/**
 * individual-booking.spec.ts — GH #761: the «Индивидуальный мастер-класс»
 * form on the home page books for real — a private activity + the client's
 * record in one server transaction.
 *
 * - US-1 (anonymous start): service, studio, date, time, name, phone and
 *   comment → the in-form SMS login → «Вы записаны!»; the DB holds exactly
 *   one private activity with one seat and one record of that client with
 *   source = site.
 * - US-2 (saved session): name and phone prefilled, the green «confirmed»
 *   check, no login step.
 * - US-3: a time overlapping a group activity of the studio is absent from
 *   the list; a PRIVATE activity (invisible to the site) is refused by the
 *   server — «Студия занята в это время».
 * - US-4: the same booking sent again — «Вы уже записаны на это время», no
 *   second activity.
 * - US-5: the cabinet's «Мои записи» lists the individual booking.
 *
 * #831: the studio picker is collapsed — the trigger opens the half-screen
 * location sheet (the home filter's pattern, its own panelTestId).
 *
 * Dates: every booking is 3 days ahead at 12:00 — away from the lead
 * boundary, so the stand's clocks cannot move a slot in or out. Run (the
 * recipe of e2e/lib/backend-url.ts): `cd frontend/web && bash scripts/test-e2e.sh
 * e2e/individual-booking.spec.ts`.
 */
import { test, expect } from 'playwright/test';
import type { Locator, Page, Request } from 'playwright/test';
import { plantActivity, firstPublicStudio, deleteTestActivity } from './fixtures/admin-activity';
import { uniqueTestPhone, cleanupCallcheckData, escSql } from './fixtures/callcheck';
import { verifySmsInForm } from './fixtures/otp-in-form';
import { BOOKING_PHONE } from './fixtures/api-booking';
import { isoDateDaysAhead } from './fixtures/calendar';
import { resolveBackendUrl } from './lib/backend-url';
import { resolveWebPort } from './lib/stack-port';
import { queryDB, queryDBRow, queryDBRows } from './fixtures/db-query';
import { cleanupActivityBookings } from './fixtures/seed-individual-activity';

/** A start far from the lead boundary and inside the working day. */
const TIME = '12:00';

/** The seeded name of client c1 — what US-2 asserts on the form prefill. */
const SEED_CLIENT_NAME = 'Анна Иванова';

/** The booking day — 3 days ahead, resolved at call time (never at import). */
function bookingDay(): string {
  return isoDateDaysAhead(3);
}

function isBookingPost(r: Request): boolean {
  return (
    r.url().includes('/api/v1/my/client/individual-bookings') && r.method() === 'POST'
  );
}

/** Open the home page and the individual form from its card; the panel is
 * the generic overlay-panel (the private form passes no panelTestId). */
async function openIndividualForm(page: Page): Promise<Locator> {
  await page.goto('/');
  const card = page.locator('[data-card-id="custom-booking"]');
  await card.click({ timeout: 30_000 }); // first hit compiles the route
  const panel = page.locator('[data-testid="overlay-panel"]');
  await expect(panel).toBeVisible();
  return panel;
}

/** Pick the first service, the studio, the date and a start time. The studio
 * is a collapsed trigger (#831) — the list opens in its own half-screen sheet
 * (a distinct panelTestId, since both panels are `overlay-panel`s). */
async function fillBooking(page: Page, panel: Locator, studioTitle: string, date: string, time: string) {
  await panel.locator('[data-testid="individual-service"]').selectOption({ index: 1 });
  await panel.locator('[data-testid="individual-location-trigger"]').click();
  await page
    .locator('[data-testid="individual-location-panel"]')
    .getByRole('button', { name: studioTitle })
    .click();
  await panel.locator('[data-testid="individual-date"]').fill(date);
  await panel.locator('[data-testid="individual-time"]').selectOption(time);
}

type Booked = { activity_id: string; record_id: string };

/** Book through the form under the current session; the 201 body is the proof. */
async function bookThroughForm(
  page: Page,
  studio: { id: string; title: string },
  time: string = TIME,
): Promise<Booked> {
  const panel = await openIndividualForm(page);
  await fillBooking(page, panel, studio.title, bookingDay(), time);
  const created = page.waitForResponse(
    (r) => isBookingPost(r.request()) && r.status() === 201,
  );
  await panel.locator('[data-testid="individual-submit"]').click();
  const body = (await (await created).json()) as Booked;
  await expect(page.locator('[data-testid="individual-success"]')).toBeVisible();
  return body;
}

/** Visitors of the seed client — to drop the ones a test created. */
function visitorIds(): string[] {
  return queryDBRows(
    `SELECT v.id FROM visitors v JOIN clients c ON c.id = v.client_id` +
      ` WHERE c.phone = '${escSql(BOOKING_PHONE)}'`,
  ).map((row) => String(row.id));
}

function removeNewVisitors(before: string[]): void {
  for (const id of visitorIds()) {
    if (!before.includes(id)) queryDB(`DELETE FROM visitors WHERE id = '${id}'`);
  }
}

/** Private activities of the seed client's records — the count US-4 checks. */
function privateActivitiesOfSeedClient(): number {
  return Number(
    queryDBRow(
      `SELECT COUNT(*) AS n FROM activities a` +
        ` JOIN records r ON r.activity_id = a.id` +
        ` JOIN clients c ON c.id = r.client_id` +
        ` WHERE c.phone = '${escSql(BOOKING_PHONE)}' AND a.is_private = 1`,
    )?.n,
  );
}

test.describe('#761 — анонимный старт', () => {
  // The project-level c1 storageState is opted out (the booking-callcheck pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('US-1: новый клиент записывается из формы — занятие и запись созданы', async ({ page }) => {
    const phone = uniqueTestPhone();
    const studio = await firstPublicStudio();
    let activityId: string | null = null;
    try {
      const panel = await openIndividualForm(page);
      await fillBooking(page, panel, studio.title, bookingDay(), TIME);
      await panel.locator('#contact-name').fill('Максим');
      await panel.locator('#contact-phone').fill(`8${phone.slice(2)}`);
      await panel.locator('#contact-comment').fill('Позвоните мне заранее');

      const created = page.waitForResponse(
        (r) => isBookingPost(r.request()) && r.status() === 201,
      );
      await panel.locator('[data-testid="individual-submit"]').click();
      await verifySmsInForm(page, phone);
      const body = (await (await created).json()) as Booked;
      activityId = body.activity_id;

      const success = page.locator('[data-testid="individual-success"]');
      await expect(success).toBeVisible();
      // The heading renders in the overlay panel header (the Overlay title
      // prop), not inside the success block — assert it on the panel scope.
      await expect(page.locator('[data-testid="overlay-panel"]')).toContainText(
        'Вы записаны!',
      );
      await expect(success).toContainText(studio.title);
      await expect(success).toContainText('Итого:');

      const activity = queryDBRow(
        `SELECT is_private, capacity FROM activities WHERE id = '${activityId}'`,
      );
      expect(activity).toMatchObject({ is_private: 1, capacity: 1 });
      const record = queryDBRow(
        `SELECT r.seats, r.source, r.comment FROM records r` +
          ` JOIN clients c ON c.id = r.client_id` +
          ` WHERE r.id = '${body.record_id}' AND c.phone = '${escSql(phone)}'`,
      );
      expect(record).toMatchObject({
        seats: 1, source: 'site', comment: 'Позвоните мне заранее',
      });
    } finally {
      cleanupCallcheckData(phone);
      if (activityId) await deleteTestActivity(activityId);
    }
  });
});

test.describe('#761 — под сохранённым состоянием клиента', () => {
/** Restore the seeded name of client c1 through the authenticated wire
 * (PUT /my/client, #759). Foreign specs that submit the group form as c1
 * (free-slots-capacity, individual-tariff-group) rename the card and
 * never restore it — the overwrite is unconditional by design — and US-2
 * asserts the SEED name on the form prefill. page.request shares the c1
 * session cookie (project storageState); the Origin header is the same
 * the booking fixture rides (fetch-metadata/origin CSRF posture).
 *
 * Called ONLY before US-2: every successful PUT registers in the shared
 * 10-renames-per-15-min window (#759) — the booking forms' own
 * name-saves fire the same PUT on every authenticated submit, so extra
 * restores would steal the budget from later tests of the suite (a
 * whole-describe beforeEach did exactly that and tripped the gate). The
 * other tests of this describe never assert the name. */
async function restoreSeedClientName(page: Page): Promise<void> {
  const resp = await page.request.put(`${resolveBackendUrl()}/api/v1/my/client`, {
    headers: { Origin: `http://127.0.0.1:${resolveWebPort()}` },
    data: { name: SEED_CLIENT_NAME },
  });
  if (resp.status() !== 200) {
    throw new Error(
      `[individual-booking] seed-name restore failed: HTTP ${resp.status()} ` +
        (await resp.text()).slice(0, 200),
    );
  }
}

  test('US-2: вошедший клиент — без шага входа, имя и телефон подставлены', async ({ page }) => {
    await restoreSeedClientName(page); // foreign specs may have renamed c1 (see the helper)
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      const panel = await openIndividualForm(page);
      await expect(panel.locator('#contact-name')).toHaveValue(SEED_CLIENT_NAME);
      // #771: the prefilled session phone is EDITABLE; the untouched value
      // matches the session → the green «confirmed» check.
      await expect(panel.locator('#contact-phone')).not.toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toHaveAttribute(
        'aria-label', 'Номер подтверждён',
      );

      await fillBooking(page, panel, studio.title, bookingDay(), TIME);
      const created = page.waitForResponse(
        (r) => isBookingPost(r.request()) && r.status() === 201,
      );
      await panel.locator('[data-testid="individual-submit"]').click();
      booked = (await (await created).json()) as Booked;
      await expect(page.locator('[data-testid="individual-success"]')).toBeVisible();

      // No login step ever opened.
      await expect(page.locator('[data-testid="auth-method-picker"]')).toHaveCount(0);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });

  test('US-3: время группового занятия отсутствует в списке; приватное занятие отсекает сервер', async ({ page }) => {
    const day = bookingDay();
    const studio = await firstPublicStudio();
    const group = await plantActivity({
      date: day, start: '12:00', duration: 120, isPrivate: false, locationId: studio.id,
    });
    const hidden = await plantActivity({
      date: day, start: '15:00', duration: 60, isPrivate: true, locationId: studio.id,
    });
    try {
      const panel = await openIndividualForm(page);
      await panel.locator('[data-testid="individual-service"]').selectOption({ index: 1 });
      await panel.locator('[data-testid="individual-location-trigger"]').click();
      await page
        .locator('[data-testid="individual-location-panel"]')
        .getByRole('button', { name: studio.title })
        .click();
      await panel.locator('[data-testid="individual-date"]').fill(day);

      const options = await panel
        .locator('[data-testid="individual-time"] option')
        .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
      // Positive control first: the day is bookable at all. The service is
      // 150 min, so every start before 14:00 ends inside the group
      // 12:00–14:00 — 14:00 (boundary touch, allowed) is the first slot.
      expect(options).toContain('14:00');
      // The group activity (12:00–14:00) is known to the site — its time is gone.
      expect(options).not.toContain('12:00');
      expect(options).not.toContain('12:30');
      // The private one (15:00–16:00) is invisible — the site still offers 15:00.
      expect(options).toContain('15:00');

      await panel.locator('[data-testid="individual-time"]').selectOption('15:00');
      await panel.locator('[data-testid="individual-submit"]').click();

      const error = page.locator('[data-testid="individual-error"]');
      await expect(error).toContainText(
        'Студия занята в это время. Выберите другое время или другую студию.',
      );
      // Nothing was created: the two planted rows are the only ones of that
      // studio and day. SQLite stores DATETIME with a SPACE before the time
      // ("2026-12-11 15:00:00.000000") — a 'T' pattern never matches.
      const count = queryDBRow(
        `SELECT COUNT(*) AS n FROM activities` +
          ` WHERE location_id = '${studio.id}' AND start LIKE '${day} %'`,
      );
      expect(Number(count?.n)).toBe(2);
    } finally {
      await deleteTestActivity(group.id);
      await deleteTestActivity(hidden.id);
    }
  });

  test('US-4: повторная запись отклонена — второго занятия нет', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      booked = await bookThroughForm(page, studio);
      expect(privateActivitiesOfSeedClient()).toBe(1);

      // The same booking again, through the form (the success screen closed
      // the first one; a fresh open starts with empty fields).
      const panel = await openIndividualForm(page);
      await fillBooking(page, panel, studio.title, bookingDay(), TIME);
      await panel.locator('[data-testid="individual-submit"]').click();

      await expect(page.locator('[data-testid="individual-error"]')).toContainText(
        'Вы уже записаны на это время.',
      );
      expect(privateActivitiesOfSeedClient()).toBe(1);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });

  test('US-5: индивидуальная запись видна в «Мои записи»', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      booked = await bookThroughForm(page, studio);
      const serviceTitle = String(
        queryDBRow(
          `SELECT s.title FROM activities a JOIN services s ON s.id = a.service_id` +
            ` WHERE a.id = '${booked.activity_id}'`,
        )?.title,
      );

      await page.goto('/cabinet/records');

      const card = page.locator('[data-testid="my-record-card"]').first();
      await expect(card).toBeVisible();
      await expect(card).toContainText(serviceTitle);
      await expect(card.locator('[data-testid="my-record-time"]')).toContainText(TIME);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });

  test('US-6 (#832): дополнительные гости — места и посещения по тарифам', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      const panel = await openIndividualForm(page);
      await fillBooking(page, panel, studio.title, bookingDay(), TIME);
      await panel.getByRole('button', { name: 'Указать дополнительных гостей' }).click();
      // +1 adult extra: the first guest rides the individual tariff, the
      // extra one rides the service's cheapest group adult tariff.
      await panel
        .locator('[data-testid="individual-extra-adults"]')
        .getByRole('button', { name: 'Increase' })
        .click();

      const created = page.waitForResponse(
        (r) => isBookingPost(r.request()) && r.status() === 201,
      );
      await panel.locator('[data-testid="individual-submit"]').click();
      booked = (await (await created).json()) as Booked;
      await expect(page.locator('[data-testid="individual-success"]')).toBeVisible();

      // Two seats, two visits.
      const activityId = booked.activity_id;
      const recordId = booked.record_id;
      const activity = queryDBRow(
        `SELECT capacity FROM activities WHERE id = '${activityId}'`,
      );
      expect(activity).toMatchObject({ capacity: 2 });
      const record = queryDBRow(
        `SELECT seats FROM records WHERE id = '${recordId}'`,
      );
      expect(record).toMatchObject({ seats: 2 });
      const visitPrices = queryDBRows(
        `SELECT price FROM visits WHERE record_id = '${recordId}'`,
      )
        .map((row) => Number(row.price))
        .sort((a, b) => a - b);
      const tariffPrices = (where: string) =>
        queryDBRows(
          `SELECT t.price FROM tariffs t` +
            ` JOIN activities a ON a.service_id = t.service_id` +
            ` WHERE a.id = '${activityId}' AND t.is_active = 1 AND ${where}`,
        ).map((row) => Number(row.price));
      // The multiset {fixed individual price, cheapest group adult} — the
      // visitors table is hidden (#698), so the extra seat is anonymous.
      const expected = [
        8200,
        Math.min(...tariffPrices(`t.tariff_type = 'group' AND t.audience = 'adult'`)),
      ].sort((a, b) => a - b);
      expect(visitPrices).toEqual(expected);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });
});
