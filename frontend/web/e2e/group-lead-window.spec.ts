/**
 * group-lead-window.spec.ts — GH #765: the booking lead window on the
 * public site (the web side — the backend behaviour is already merged;
 * no site production code is touched here).
 *
 *   US-1 (real server, real clocks — the GH #708 rule: must hold at ANY
 *        wall-clock hour): the plantings derive from the studio «сейчас»
 *        (fixtures/studio-clock.ts — the stand's UTC zone contract) and
 *        the FACTUAL lead (GET /api/v1/public/individual-booking-options
 *        → schedule.lead_minutes — never hard-coded): an EMPTY session
 *        at now + lead/2 is ABSENT from the public list (inside the
 *        window), an empty session at now + 2×lead is PRESENT (beyond
 *        it). The browser clock is never frozen; each activity is found
 *        on ITS studio day tab («Сегодня»/«Завтра») the way a user
 *        reaches a day — late-evening runs spill into tomorrow.
 *
 *   US-3 (list + booking response mocked with route.fulfill — the
 *        «crossed the lead mark» moment cannot be waited out in real
 *        time): the schedule shows the session as it looked BEFORE the
 *        crossing (the stale page data keeps «Участвовать» enabled — the
 *        booking-error-l10n US-1 honest-race shape), the submit then
 *        answers 422 BOOKING_TOO_LATE, and the booking-error block
 *        carries the server's dynamic Russian phrase. The mock body is
 *        NOT hand-written: it is the refusal contract pinned by the
 *        backend contract test TestLeadWindowRefusal.
 *        test_empty_in_window_422_dynamic_body
 *        (backend/tests/test_my_records_api.py) — {"detail": {"code":
 *        "BOOKING_TOO_LATE", "message": "До начала занятия осталось
 *        менее 2 часов"}} at the stand's lead 120.
 *
 *   US-6 (real server): the staff books a seat in the hidden in-window
 *        session (fixtures/admin-activity.ts createStaffRecord —
 *        POST /api/v1/records, the seed admin session, phone-based
 *        find-or-create): an active record keeps a session visible up to
 *        and including its start — the session is back in the list
 *        (payload + rendered card).
 *
 * RED vehicle (once per branch, never in CI): revert the two #765
 * backend files to 5c23d73b (activity.py list predicate + my_booking.py
 * refusal) with uvicorn --reload live — US-1's payload asserts and
 * US-6's pre-state assert fail; restore HEAD and the spec greens again.
 * US-3's negative control: fulfill the booking route with a foreign
 * body — the text assert fails.
 */
import { test, expect } from 'playwright/test';
import type { APIRequestContext, Page, Response } from 'playwright/test';
import { randomUUID } from 'crypto';
import {
  createLeadWindowService,
  createStaffRecord,
  deleteTestActivity,
  deleteTestService,
  firstPublicStudio,
  plantActivity,
} from './fixtures/admin-activity';
import { cleanupCallcheckData, uniqueTestPhone } from './fixtures/callcheck';
import { studioSlot, tabForDate } from './fixtures/studio-clock';
import { resolveBackendUrl } from './lib/backend-url';
import { resolveWebPort } from './lib/stack-port';

const BACKEND = resolveBackendUrl();

/** The seeded name of client c1 — the form's #759 name-save PUTs the
 * contact name on EVERY authenticated submit (even a mocked refusal —
 * the save precedes the wire), so US-3 restores it (the
 * restoreSeedClientName drill of individual-booking.spec.ts). */
const SEED_CLIENT_NAME = 'Анна Иванова';

/** Best-effort restore of c1's seeded name (a failed restore must not
 * mask the test's own result — the callcheck cleanup policy). */
async function restoreSeedClientName(page: Page): Promise<void> {
  try {
    const resp = await page.request.put(`${BACKEND}/api/v1/my/client`, {
      headers: { Origin: `http://127.0.0.1:${resolveWebPort()}` },
      data: { name: SEED_CLIENT_NAME },
    });
    if (!resp.ok()) {
      console.warn(
        `[group-lead-window] seed-name restore failed: HTTP ${resp.status()}`,
      );
    }
  } catch (err) {
    console.warn(`[group-lead-window] seed-name restore threw: ${String(err).slice(0, 120)}`);
  }
}

/** The FACTUAL booking lead of the stand (US-1/US-6 derive plantings
 * from it — GH #765: never hard-code 120). */
async function fetchLeadMinutes(request: APIRequestContext): Promise<number> {
  const resp = await request.get(`${BACKEND}/api/v1/public/individual-booking-options`);
  if (!resp.ok()) {
    throw new Error(`[group-lead-window] booking options failed: HTTP ${resp.status()}`);
  }
  const lead = ((await resp.json()) as { schedule?: { lead_minutes?: number } })
    .schedule?.lead_minutes;
  if (typeof lead !== 'number' || lead <= 0) {
    throw new Error(`[group-lead-window] lead_minutes missing/invalid: ${String(lead)}`);
  }
  return lead;
}

/** The schedule card of an activity (home grid), addressed by its unique
 * activity id (cards have no per-activity title — the heading is the
 * service title, shared by both plantings). */
function card(page: Page, activityId: string) {
  return page.locator(`[data-card-id="${activityId}"]`);
}

/** The ids of a list payload. */
function idsOf(payload: { items: Array<{ id: string }> }): string[] {
  return payload.items.map((item) => item.id);
}

/** Home page → the studio day tab that selects `date` (the user's way to
 * reach a day; late-evening plantings live on «Завтра»). The 30 s click
 * budget absorbs the cold '/' route compile on a fresh stack. */
async function openDay(page: Page, date: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: tabForDate(date) }).click({ timeout: 30_000 });
}

/** The ONE activities response of a page open ('/' mounts twice — the
 * Suspense fallback passes enabled: false — so exactly one list fetch
 * rides each goto; #680/#708). Register BEFORE goto. */
function waitForActivities(page: Page): Promise<Response> {
  return page.waitForResponse((r) => r.url().includes('/api/v1/public/activities'));
}

test.describe('#765 — окно запаса: реальный сервер (анонимный посетитель)', () => {
  // Anonymous: the public list is the visitor's view (the
  // activity-visibility/booking spec opt-out pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('US-1: пустое занятие внутри окна запаса скрыто, за окном — в списке', async ({
    page,
    request,
  }) => {
    const lead = await fetchLeadMinutes(request);
    const studio = await firstPublicStudio();
    const service = await createLeadWindowService();
    // Plantings from the studio «сейчас». The floor-to-minute slot pulls
    // a start marginally EARLIER — deeper into the window for the hidden
    // one, still a full lead beyond the cutoff for the visible one. The
    // offsets cross midnight on late runs — each activity is asserted on
    // its OWN day tab, never assumed «today».
    const hiddenSlot = studioSlot(lead / 2);
    const visibleSlot = studioSlot(lead * 2);
    let hiddenId: string | null = null;
    let visibleId: string | null = null;
    try {
      const hidden = await plantActivity({
        date: hiddenSlot.date,
        start: hiddenSlot.time,
        duration: 90,
        isPrivate: false,
        locationId: studio.id,
        serviceId: service.id,
      });
      const visible = await plantActivity({
        date: visibleSlot.date,
        start: visibleSlot.time,
        duration: 90,
        isPrivate: false,
        locationId: studio.id,
        serviceId: service.id,
      });
      hiddenId = hidden.id;
      visibleId = visible.id;

      // One list fetch answers for the whole date window (today+30): its
      // payload IS the server's verdict — the hidden one out, the visible
      // one in. Assert the payload first (no render race), then the grid.
      const activities = waitForActivities(page);
      await openDay(page, visibleSlot.date);
      const payload = (await (await activities).json()) as {
        items: Array<{ id: string }>;
      };
      expect(idsOf(payload)).toContain(visible.id);
      expect(idsOf(payload)).not.toContain(hidden.id);

      // The grid: the visible card on its day...
      await expect(card(page, visible.id)).toBeVisible();

      // ...the hidden one never renders — the tab click filters the
      // ALREADY-SETTLED data client-side (no reload, no second fetch to
      // race the negative assert; the activity-visibility shape).
      const hiddenTab = tabForDate(hiddenSlot.date);
      if (hiddenTab !== tabForDate(visibleSlot.date)) {
        await page.getByRole('button', { name: hiddenTab }).click();
      }
      await expect(card(page, hidden.id)).toHaveCount(0);
    } finally {
      // ORDER CONTRACT: the activities first — the service is
      // undeletable under a live activity (deleteTestService's 409 drill).
      if (hiddenId) await deleteTestActivity(hiddenId);
      if (visibleId) await deleteTestActivity(visibleId);
      await deleteTestService(service.id);
    }
  });

  test('US-6: запись персонала возвращает скрытое занятие в список', async ({
    page,
    request,
  }) => {
    const lead = await fetchLeadMinutes(request);
    const studio = await firstPublicStudio();
    const service = await createLeadWindowService();
    const slot = studioSlot(lead / 2); // inside the window → hidden while empty
    const phone = uniqueTestPhone();
    let activityId: string | null = null;
    try {
      const hidden = await plantActivity({
        date: slot.date,
        start: slot.time,
        duration: 90,
        isPrivate: false,
        locationId: studio.id,
        serviceId: service.id,
      });
      activityId = hidden.id;

      // Pre-state (the #765 hide rule): the EMPTY in-window session is
      // out of the public list — asserted on the payload (server truth,
      // no render race).
      const before = waitForActivities(page);
      await openDay(page, slot.date);
      const beforePayload = (await (await before).json()) as {
        items: Array<{ id: string }>;
      };
      expect(idsOf(beforePayload)).not.toContain(hidden.id);

      // STAFF ACTION: an active record (status waiting, one seat) on the
      // session through POST /api/v1/records — «с активной записью
      // можно вплоть до начала», and the session takes place.
      const record = await createStaffRecord(hidden.id, { phone });
      expect(record.activity_id).toBe(hidden.id);

      // The session is back: in the payload AND rendered on its day tab.
      const after = waitForActivities(page);
      await openDay(page, slot.date);
      const afterPayload = (await (await after).json()) as {
        items: Array<{ id: string }>;
      };
      expect(idsOf(afterPayload)).toContain(hidden.id);
      await expect(card(page, hidden.id)).toBeVisible();
    } finally {
      // The record's client/visitor rows first (best-effort SQL by
      // phone), then the activity (a clean preview keeps the
      // deferred-delete drill simple), then the dedicated service.
      cleanupCallcheckData(phone);
      if (activityId) await deleteTestActivity(activityId);
      await deleteTestService(service.id);
    }
  });
});

test.describe('#765 US-3 — отказ у границы окна рендерится по-русски (список и запись подменены)', () => {
  // The project-default storageState (c1): the form submits immediately —
  // no auth step (the booking-error-l10n US-1 shape).

  test('пустое занятие перешло границу окна — «Записаться» отвечает 422 BOOKING_TOO_LATE, блок ошибки несёт текст сервера', async ({
    page,
    request,
  }) => {
    // The mocked card must join the site's REAL dictionaries to render —
    // its ids ride the public services/masters/locations the schedule
    // page loads anyway; the service needs a GROUP tariff (the seat
    // stepper of the booking form).
    const [servicesResp, mastersResp, locationsResp] = await Promise.all([
      request.get(`${BACKEND}/api/v1/public/services`),
      request.get(`${BACKEND}/api/v1/public/masters`),
      request.get(`${BACKEND}/api/v1/public/locations`),
    ]);
    if (!servicesResp.ok() || !mastersResp.ok() || !locationsResp.ok()) {
      throw new Error(
        `[group-lead-window] public dictionaries failed: HTTP ` +
          `${servicesResp.status()}/${mastersResp.status()}/${locationsResp.status()}`,
      );
    }
    const services = (await servicesResp.json()) as Array<{
      id: string;
      tariffs?: Array<{ tariff_type?: string }>;
    }>;
    const masters = (await mastersResp.json()) as Array<{ id: string }>;
    const locations = (await locationsResp.json()) as Array<{ id: string }>;
    const service = services.find((s) =>
      (s.tariffs ?? []).some((t) => t.tariff_type === 'group'),
    );
    if (!service || masters.length === 0 || locations.length === 0) {
      throw new Error(
        '[group-lead-window] no group-tariff public service / master / location in the dictionaries',
      );
    }

    const cardId = randomUUID();
    // The stale-page narrative: the form opened while the session was
    // still beyond the mark — minutes later the window has crossed it.
    // The static mock list IS that stale page; now + 90 min puts the
    // card on a real day tab (today or tomorrow — same tab logic as the
    // real scenarios).
    const slot = studioSlot(90);
    const mockCard = {
      id: cardId,
      service_id: service.id,
      master_id: masters[0].id,
      location_id: locations[0].id,
      start: `${slot.date}T${slot.time}:00`,
      duration: 90,
      capacity: 8,
      occupied: 0,
    };

    /** The refusal contract — NOT hand-written: this is the body the
     * backend contract test asserts (TestLeadWindowRefusal.
     * test_empty_in_window_422_dynamic_body, backend/tests/
     * test_my_records_api.py): 422, code BOOKING_TOO_LATE, the dynamic
     * lead phrase at the stand's lead 120 — «...менее 2 часов». */
    const contractRefusal = {
      detail: {
        code: 'BOOKING_TOO_LATE',
        message: 'До начала занятия осталось менее 2 часов',
      },
    };

    // The schedule list — always the stale-page payload. Other methods
    // are CORS preflights (the api client sets Content-Type on GETs too)
    // — pass them to the network (the client-name-booking pattern).
    await page.route('**/api/v1/public/activities*', (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [mockCard], total: 1, page: 1, per_page: 100 }),
      });
    });
    // The booking wire — the server AFTER the crossing.
    await page.route('**/api/v1/my/client/records', (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify(contractRefusal),
      });
    });

    // The visitor opens the schedule and the form on the mocked card.
    // The name is unique per run — the #759 name-save PUTs it to c1 on
    // the submit; the finally restores the seeded name.
    try {
      await openDay(page, slot.date);
      await card(page, cardId).click();
      const detail = page.locator('[data-testid="overlay-panel"]');
      await expect(detail).toBeVisible();
      await detail.getByRole('button', { name: 'Участвовать' }).click();
      const panel = page.locator('[data-testid="booking-panel"]');
      await expect(panel).toBeVisible();
      await panel.locator('#contact-name').fill('Тест Окно');
      await panel.getByLabel('Increase').first().click();

      // The submit rides the mocked wire: 422 BOOKING_TOO_LATE.
      await panel.getByRole('button', { name: 'Записаться' }).click();

      // ASSERT UI — the refusal block carries the server's dynamic phrase,
      // not the localized fallback (the structured {code, message} won).
      const errorBlock = page.locator('[data-testid="booking-error"]');
      await expect(errorBlock).toBeVisible();
      await expect(errorBlock).toContainText('До начала занятия осталось менее 2 часов');
      await expect(errorBlock).not.toContainText('Не удалось создать запись');
    } finally {
      await restoreSeedClientName(page);
    }
  });
});
