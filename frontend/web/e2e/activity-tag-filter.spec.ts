/**
 * activity-tag-filter.spec.ts — #713: селектор «Для кого» на главной,
 * сценарии 1–3 (мок-подход из спеки, рев.3).
 *
 * The dev seed has NO tag matching any selector option (it has «для детей»
 * with a space, not «детям») — without substitution the filter scenarios
 * are either empty or filter nothing out. So the public schedule API is
 * substituted with a self-contained 2-card day: one card whose FIRST tag
 * is «детям», another with a different tag («взрослым»). One
 * fulfill({ json }) per public route (activities + the 3 dictionaries),
 * installed before page.goto — the mocked schedule fully decides what the
 * page shows, no dependence on the seed stand days.
 *
 *   US-1: the pill reads «Без фильтра»; the overlay lists the reset entry
 *         («Без фильтра» + «Показать все мастер-классы»), EXACTLY 6
 *         category options, no weather options.
 *   US-2: picking «детям» leaves only the kids card (count: 1, the other
 *         card is gone); the pill reads «детям».
 *   US-3: picking «Без фильтра» resets the filter — both cards again.
 *
 * Locators: option buttons scope to the overlay backdrop and match by
 * substring/regex — a card option's accessible name is glued from emoji +
 * label + description, so an exact full-name match never resolves.
 * Read-only spec: the API is mocked, no seed data is touched, no cleanup.
 */
import { test, expect, type Page } from 'playwright/test';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

/** The mock day's two cards — both on today (the calendar's default chip;
 * the playwright tz is UTC, same as the page's toISOString date key). */
const KIDS = {
  activityId: 'act-713-kids',
  serviceId: 'svc-713-kids',
  title: 'Керамика для малышей',
  tag: 'детям',
  image: '/images/card-animals.jpg',
  time: '10:00',
};
const ADULTS = {
  activityId: 'act-713-adults',
  serviceId: 'svc-713-adults',
  title: 'Акварельный пейзаж',
  tag: 'взрослым',
  image: '/images/card-watercolor.jpg',
  time: '14:00',
};

/** The six surviving selector options (#713). */
const SIX_OPTIONS = [
  'детям',
  'взрослым',
  'вместе',
  'вдвоём',
  'есть только 1 час',
  'для компаний',
] as const;

/** The two weather options removed by #713. */
const REMOVED_WEATHER_OPTIONS = ['в дождливую погоду', 'на свежем воздухе'] as const;

/** UTC ISO date of "now" — the page derives its date keys the same way. */
function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Substitute every public endpoint the home schedule reads with ready
 * JSON (one fulfill per route, before goto): the activities page envelope
 * plus the bare dictionaries the buildWebSchedule join requires — a row
 * whose service/master/location is missing is silently skipped. */
async function mockScheduleRoutes(page: Page): Promise<void> {
  const today = isoToday();
  const start = (time: string) => `${today}T${time}:00`;

  await page.route(`${BACKEND}/api/v1/public/activities*`, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: KIDS.activityId,
            service_id: KIDS.serviceId,
            master_id: 'mst-713',
            location_id: 'loc-713',
            start: start(KIDS.time),
            duration: 120,
            capacity: 12,
            occupied: 3,
          },
          {
            id: ADULTS.activityId,
            service_id: ADULTS.serviceId,
            master_id: 'mst-713',
            location_id: 'loc-713',
            start: start(ADULTS.time),
            duration: 120,
            capacity: 12,
            occupied: 3,
          },
        ],
        total: 2,
        page: 1,
        per_page: 100,
      },
    }),
  );
  await page.route(`${BACKEND}/api/v1/public/services`, (route) =>
    route.fulfill({
      json: [KIDS, ADULTS].map((card) => ({
        id: card.serviceId,
        title: card.title,
        description: '',
        image_url: card.image,
        specialty: '',
        min_age: 0,
        max_age: null,
        tariffs: [
          { id: `tar-${card.serviceId}`, title: 'Групповой', price: 2500, tariff_type: 'group' },
        ],
        materials: [],
        tags: [card.tag],
      })),
    }),
  );
  await page.route(`${BACKEND}/api/v1/public/masters`, (route) =>
    route.fulfill({
      json: [
        {
          id: 'mst-713',
          first_name: 'Анна',
          last_name: 'Иванова',
          specialty: '',
          avatar_url: null,
        },
      ],
    }),
  );
  await page.route(`${BACKEND}/api/v1/public/locations`, (route) =>
    route.fulfill({
      json: [
        {
          id: 'loc-713',
          title: 'Студия на Арбате',
          short_title: 'arb',
          address: 'ул. Арбат, 1',
          location_hint: null,
        },
      ],
    }),
  );
}

/** Carousel activity cards — excludes the custom booking card (its id is
 * a UI artefact) and the empty background card (no data-testid at all). */
function activityCards(page: Page) {
  return page.locator(
    '[data-testid="activity-card"]:not([data-card-id="custom-booking"])',
  );
}

/** The «Для кого» pill — exact accessible name: while nothing is selected
 * it reads «Без фильтра», with an option selected it reads that option. */
function tagPill(page: Page, label: string) {
  return page.getByRole('button', { name: label, exact: true });
}

/** An overlay option/reset button, scoped to the open overlay's backdrop
 * (the pill trigger sits outside it) and matched by substring — glued
 * accessible names (emoji + label + description) never match exactly. */
function overlayOption(page: Page, name: string | RegExp) {
  return page
    .locator('[data-testid="overlay-backdrop"]')
    .getByRole('button', { name });
}

/** Wait out the overlay's exit animation (AnimatePresence keeps the
 * backdrop mounted until the framer-motion exit completes) — the
 * mk-card-location donor pattern. */
async function overlayFullyClosed(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="overlay-backdrop"]'),
    undefined,
    { timeout: 15_000 },
  );
}

/** Open the home page on the mocked schedule and settle both cards. */
async function openHome(page: Page): Promise<void> {
  await mockScheduleRoutes(page);
  await page.goto('/');
  await expect(activityCards(page), 'both mock cards settled').toHaveCount(2, {
    timeout: 30_000, // cold '/' compilation on a fresh stack (the #600 donor budget)
  });
}

test.describe('#713 — селектор «Для кого»: 6 опций, сброс «Без фильтра»', () => {
  // Anonymous guest — the home carousel is a public view (the #601
  // storageState opt-out pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('сценарий 1: пилюля «Без фильтра», в оверлее ровно 6 опций без погодных', async ({
    page,
  }) => {
    await openHome(page);

    // The pill reads «Без фильтра» while nothing is selected.
    const pill = tagPill(page, 'Без фильтра');
    await expect(pill).toBeVisible();

    // ACT: open the overlay.
    await pill.click();
    const backdrop = page.locator('[data-testid="overlay-backdrop"]');

    // The reset entry: renamed title + the preserved description line.
    const resetEntry = backdrop.getByRole('button', {
      name: /показать все мастер-классы/i,
    });
    await expect(resetEntry).toBeVisible();
    await expect(resetEntry).toContainText('Без фильтра');

    // Exactly 6 options remain: 6 option buttons + the reset entry + the
    // overlay close button = 8 buttons inside the backdrop.
    await expect(backdrop.getByRole('button')).toHaveCount(8);
    for (const label of SIX_OPTIONS) {
      await expect(backdrop.getByText(label, { exact: true })).toBeVisible();
    }
    for (const label of REMOVED_WEATHER_OPTIONS) {
      await expect(backdrop.getByText(label)).toHaveCount(0);
    }
  });

  test('сценарий 2: выбор «детям» оставляет только карточку с тегом «детям»', async ({
    page,
  }) => {
    await openHome(page);

    // ACT: pick «детям» in the overlay.
    await tagPill(page, 'Без фильтра').click();
    await overlayOption(page, /детям/).click();
    await overlayFullyClosed(page);

    // The pill reads the selected option.
    await expect(tagPill(page, 'детям')).toBeVisible();

    // Only the kids card survives; the adults card is gone.
    await expect(activityCards(page)).toHaveCount(1);
    await expect(page.locator(`[data-card-id="${KIDS.activityId}"]`)).toBeVisible();
    await expect(page.getByText(ADULTS.title)).toHaveCount(0);
  });

  test('сценарий 3: выбор «Без фильтра» возвращает обе карточки', async ({
    page,
  }) => {
    await openHome(page);

    // Arrange: the filter is active — only the kids card shows.
    await tagPill(page, 'Без фильтра').click();
    await overlayOption(page, /детям/).click();
    await overlayFullyClosed(page);
    await expect(activityCards(page)).toHaveCount(1);

    // ACT: reset via «Без фильтра».
    await tagPill(page, 'детям').click();
    await overlayOption(page, /без фильтра/i).click();
    await overlayFullyClosed(page);

    // Both mock cards are back.
    await expect(activityCards(page)).toHaveCount(2);
    await expect(page.locator(`[data-card-id="${KIDS.activityId}"]`)).toBeVisible();
    await expect(page.locator(`[data-card-id="${ADULTS.activityId}"]`)).toBeVisible();
  });
});
