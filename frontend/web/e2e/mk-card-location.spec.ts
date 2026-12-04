/**
 * mk-card-location.spec.ts — #691 Task 3: the web e2e for the studio pill
 * on the guest home carousel cards (US-1…US-3), on the
 * locations-web-visibility (#601) donor pattern. The implementation
 * already exists (Tasks 1-2: MKCard renders the pill, page.tsx passes
 * `locationTitle` while the location filter is «Все локации»), so a
 * formal RED stage is not required — every new-behaviour assert below
 * still fails by construction on a pre-#691 build: it checks the pill
 * testid AND its exact studio text, never just "some element exists".
 *
 * Stand day: the #691 seed stand parks on carousel-window days
 * WEB_STAND_FIRST_DAY_OFFSET..+5 (backend/src/seed/seed.py) — days 0..5
 * stay EMPTY out of the box (commit ed3f7a3c). The factory specs own
 * days 0-5 and need their card to be the stack's only card (the carousel
 * mounts only cards[0..1] + the custom card), and «Сегодня» must be
 * empty for individual-tariff-group S5 — so this spec looks at the
 * stand's FIRST day, today+6, and selects its numbered calendar chip.
 *
 *   US-1: home page at «Все локации», stand-day chip selected — every
 *         mounted carousel activity card carries
 *         [data-testid="card-location"] whose text equals the record's
 *         studio (location) title; precondition — the stand day spans
 *         ≥2 studios with distinct names (3 studios × 1 activity each).
 *   US-2: a specific studio picked in the location filter — the pills
 *         are gone and the mounted cards are only that studio's.
 *   US-3: back to «Все локации» — the pills return with their texts.
 *   US-4 (#713): the pills sit in DIFFERENT corners of the photo — the
 *         category pill entirely in the right half, the studio pill
 *         entirely in the left half, both near the photo's top edge,
 *         boxes disjoint (they do not overlap each other).
 *
 * Data: read-only through the anonymous public API, composed the same
 * way the page builds the carousel client-side (public activities ×
 * locations × services × masters, ADR-015 #600/#601/#606) — no test
 * data is created, so there is no cleanup. The carousel is a card
 * STACK: at most two regular cards + the custom booking card are
 * mounted at once (MKCarousel regularSlots when a lastCard is passed),
 * so "every card" is asserted over the mounted activity cards after a
 * positive count settle — no snapshot-then-assert (GH #479/#535 canon).
 */
import { test, expect, type Page, type APIRequestContext } from 'playwright/test';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

/** The seed stand's first carousel-window day (see the docstring):
 * mirror of WEB_STAND_FIRST_DAY_OFFSET in backend/src/seed/seed.py. */
const STAND_DAY_OFFSET = 6;

/** UTC ISO date `daysAhead` from now — the same derivation as the page's
 * fetch window (toISOString → UTC date) and the activity-photos fixture's
 * isoDateDaysAhead; the playwright tz is UTC. */
function isoDateDaysAhead(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
}

/** RU day abbreviations — CalendarLine's chip labels (browser tz = UTC;
 * the activity-photos donor). */
const RU_DAY_NAMES = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

/** Role-name matcher for the numbered calendar chip of a UTC ISO date.
 * The chip renders the day name UPPERCASED by CSS with a line break
 * before the number (accessible name «ПТ 13») — match case-insensitively
 * on whitespace-flexible text (the activity-photos donor). */
function dayChipName(isoDate: string): RegExp {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return new RegExp(
    `^${RU_DAY_NAMES[date.getUTCDay()]}\\s+${date.getUTCDate()}$`,
    'i',
  );
}

interface StandDayRecord {
  id: string;
  locationId: string;
  locationTitle: string;
}

/** The stand day's slice of the public schedule joined to studio titles —
 * the same composite the home page builds (activities that survive the
 * public dictionaries' join, date = UTC day of `start`). */
async function fetchStandDaySchedule(
  request: APIRequestContext,
  standDayIso: string,
): Promise<StandDayRecord[]> {
  const today = isoDateDaysAhead(0);
  const windowEnd = isoDateDaysAhead(14);

  const actsResp = await request.get(
    `${BACKEND}/api/v1/public/activities?date_from=${today}&date_to=${windowEnd}&per_page=100`,
  );
  expect(actsResp.status()).toBe(200);
  const acts = (await actsResp.json()) as {
    items: { id: string; service_id: string; master_id: string; location_id: string; start: string }[];
    total: number;
  };
  // The page fetches per_page=100 too — a bigger seed would silently
  // truncate BOTH the page and this expectation; fail loud instead.
  expect(acts.total, 'the 14-day public schedule fits one per_page=100 page').toBeLessThanOrEqual(100);

  const [locations, services, masters] = await Promise.all(
    (['/locations', '/services', '/masters'] as const).map(async (path) => {
      const resp = await request.get(`${BACKEND}/api/v1/public${path}`);
      expect(resp.status()).toBe(200);
      return (await resp.json()) as { id: string; title?: string }[];
    }),
  );
  const locationTitles = new Map(locations.map((l) => [l.id, l.title ?? '']));
  const serviceIds = new Set(services.map((s) => s.id));
  const masterIds = new Set(masters.map((m) => m.id));

  // buildSchedule.ts skips any row a dictionary misses; the date is the
  // UTC day of `start` (extractDate) — keep the stand day's rows only.
  return acts.items
    .filter(
      (a) =>
        serviceIds.has(a.service_id) &&
        masterIds.has(a.master_id) &&
        locationTitles.has(a.location_id) &&
        a.start.slice(0, 10) === standDayIso,
    )
    .map((a) => ({
      id: a.id,
      locationId: a.location_id,
      locationTitle: locationTitles.get(a.location_id) ?? '',
    }));
}

/** Carousel activity cards — excludes the custom booking card (its id is
 * a UI artefact, not a schedule record) and the empty background card
 * (a bare div, no data-testid at all). Neither ever carries a pill. */
function activityCards(page: Page) {
  return page.locator('[data-testid="activity-card"]:not([data-card-id="custom-booking"])');
}

/** The pill on one record's card — located BY the card id, so the
 * per-record asserts stay order-independent. */
function cardPill(page: Page, activityId: string) {
  return page.locator(`[data-card-id="${activityId}"] [data-testid="card-location"]`);
}

/** The workspace location-filter trigger — exact accessible name, so a
 * selected studio never collides with the Hero's «📍 <studio>» pill
 * (substring matching would match both, GH strict-mode lesson). */
function filterTrigger(page: Page, label: string) {
  return page.getByRole('button', { name: label, exact: true });
}

/** An overlay option button, scoped to the open overlay's backdrop —
 * the workspace trigger sits outside it, so the two never collide. */
function overlayOption(page: Page, label: string) {
  return page.locator('[data-testid="overlay-backdrop"]').getByRole('button', {
    name: label,
    exact: true,
  });
}

/** Wait out the overlay's exit animation (AnimatePresence keeps the
 * backdrop mounted until the framer-motion exit completes). The wait
 * polls IN-PAGE on requestAnimationFrame on purpose: an expect-retry
 * loop hammers the page over CDP and starves rAF, stretching the
 * ~0.3 s exit to 10+ s (bisect: opacity crept 0.68 → 0.06 over ~4 s
 * under expect polling — the overlay was closing, just frame-starved). */
async function overlayFullyClosed(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="overlay-backdrop"]'),
    undefined,
    { timeout: 15_000 },
  );
}

/** Pick a studio in the location filter while «Все локации» is selected. */
async function selectStudio(page: Page, studioTitle: string): Promise<void> {
  await filterTrigger(page, 'Все локации').click({ timeout: 30_000 });
  await overlayOption(page, studioTitle).click();
  await overlayFullyClosed(page);
}

/** Select the stand day's calendar chip. Re-clicking after a filter
 * change is deliberate: MKCarousel resets its stack index whenever the
 * cards array identity changes (MKCarousel.tsx:55-60), and a defensive
 * chip re-select re-anchors both the day and the stack top (no-op when
 * the day survived the filter change). */
async function selectStandDay(page: Page, standDayIso: string): Promise<void> {
  await page.getByRole('button', { name: dayChipName(standDayIso) }).click({ timeout: 30_000 });
}

test.describe('#691 US-1 — пилюля студии на карточках в день стенда (+6)', () => {
  // Anonymous guest — the home carousel is a public view (the #601
  // storageState opt-out pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('каждая карточка карусели несёт пилюлю с названием своей студии', async ({
    page,
    request,
  }) => {
    // 1. SETUP (read-only): the stand day's public schedule with studio
    // titles (stand day = today + STAND_DAY_OFFSET).
    const standDayIso = isoDateDaysAhead(STAND_DAY_OFFSET);
    const standRecords = await fetchStandDaySchedule(request, standDayIso);

    // Precondition (the #691 stand contract): the stand day holds
    // activities of ≥2 studios with DISTINCT names — otherwise the
    // pill-text assert could not tell studios apart.
    const studioTitles = new Set(standRecords.map((r) => r.locationTitle));
    expect(standRecords.length, 'the stand day has public activities').toBeGreaterThan(0);
    expect(studioTitles.size, 'the stand day spans ≥2 distinct studios').toBeGreaterThanOrEqual(2);

    // 2. ACT: the home page, location filter untouched («Все локации»),
    // the stand day's chip selected.
    await page.goto('/');
    await selectStandDay(page, standDayIso);

    // 3. VERIFY UI: positive settle on the terminal stack (at most two
    // regular cards are mounted while the custom booking card exists),
    // then per-record pill asserts — presence AND exact studio text.
    const mounted = Math.min(2, standRecords.length);
    await expect(activityCards(page), 'the stand-day stack settled').toHaveCount(mounted, {
      timeout: 30_000, // cold '/' compilation on a fresh stack (the #600 donor budget)
    });
    for (const rec of standRecords.slice(0, mounted)) {
      await expect(cardPill(page, rec.id)).toBeVisible();
      await expect(cardPill(page, rec.id)).toHaveText(rec.locationTitle);
    }
  });
});

test.describe('#691 US-2 — выбранная студия: пилюль нет, карточки только её', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('после выбора студии пилюли исчезают, остаются её карточки', async ({
    page,
    request,
  }) => {
    const standDayIso = isoDateDaysAhead(STAND_DAY_OFFSET);
    const standRecords = await fetchStandDaySchedule(request, standDayIso);
    const STUDIO_TITLE = 'Альпика';
    const studioRecords = standRecords.filter((r) => r.locationTitle === STUDIO_TITLE);
    expect(studioRecords.length, 'the studio has stand-day activities').toBeGreaterThan(0);

    await page.goto('/');
    await selectStandDay(page, standDayIso);
    // ACT: open the location filter (the workspace trigger reads
    // «Все локации» while nothing is selected) and pick the studio; the
    // chip re-click re-anchors the stand day + stack top after the
    // cards-array change (see selectStandDay).
    await selectStudio(page, STUDIO_TITLE);
    await selectStandDay(page, standDayIso);

    // VERIFY UI: only that studio's stand-day cards are mounted (positive
    // settle), then the new-behaviour assert — the pills are GONE.
    await expect(activityCards(page)).toHaveCount(Math.min(2, studioRecords.length));
    for (const rec of studioRecords.slice(0, 2)) {
      await expect(page.locator(`[data-card-id="${rec.id}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="card-location"]')).toHaveCount(0);
  });
});

test.describe('#691 US-3 — возврат к «Все локации»: пилюли вернулись', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('после возврата к «Все локации» пилюли снова на карточках', async ({
    page,
    request,
  }) => {
    const standDayIso = isoDateDaysAhead(STAND_DAY_OFFSET);
    const standRecords = await fetchStandDaySchedule(request, standDayIso);
    const STUDIO_TITLE = 'Альпика';
    const studioRecords = standRecords.filter((r) => r.locationTitle === STUDIO_TITLE);
    expect(studioRecords.length, 'the studio has stand-day activities').toBeGreaterThan(0);

    await page.goto('/');
    await selectStandDay(page, standDayIso);
    // Arrange the US-2 state: a studio is selected, pills are gone.
    await selectStudio(page, STUDIO_TITLE);
    await expect(page.locator('[data-testid="card-location"]')).toHaveCount(0);

    // ACT: return to «Все локации» — reopen via the workspace trigger
    // (exact name; the Hero's «📍 <студия>» pill must not match), pick
    // the overlay's «Все локации» option scoped to the backdrop, then
    // re-anchor the stand day (see selectStandDay).
    await filterTrigger(page, STUDIO_TITLE).click();
    await overlayOption(page, 'Все локации').click();
    await selectStandDay(page, standDayIso);

    // VERIFY UI: the pills are back — same settle + exact texts as US-1.
    const mounted = Math.min(2, standRecords.length);
    await expect(activityCards(page)).toHaveCount(mounted);
    for (const rec of standRecords.slice(0, mounted)) {
      await expect(cardPill(page, rec.id)).toBeVisible();
      await expect(cardPill(page, rec.id)).toHaveText(rec.locationTitle);
    }
    // The overlay's frame-starved exit must finish before the trigger
    // assert — otherwise the still-mounted option collides with the
    // trigger in strict mode (see overlayFullyClosed).
    await overlayFullyClosed(page);
    // The trigger reads «Все локации» again (exact name — the Hero's
    // «📍 …» pill reads «Рядом с вами» once the selection is reset).
    await expect(filterTrigger(page, 'Все локации')).toBeVisible();
  });
});

test.describe('#713 US-4 — пилюли по разным углам фото: тег справа, студия слева', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('на «Все локации» тег целиком в правой половине фото, студия — в левой, без пересечения', async ({
    page,
    request,
  }) => {
    // 1. SETUP (read-only): the stand day's public schedule — the same
    // stand-day mechanics as US-1 (days 0-5 empty, the stand card at
    // today+6, reached by selecting its calendar chip). Every stand-day
    // card carries a category pill too: the pill renders whenever the
    // service has ≥1 tag, and all three stand services are tagged
    // (s7 новинка/хит, s5 для детей, s2 популярное).
    const standDayIso = isoDateDaysAhead(STAND_DAY_OFFSET);
    const standRecords = await fetchStandDaySchedule(request, standDayIso);
    expect(standRecords.length, 'the stand day has public activities').toBeGreaterThan(0);
    expect(
      new Set(standRecords.map((r) => r.locationTitle)).size,
      'the stand day spans ≥2 distinct studios',
    ).toBeGreaterThanOrEqual(2);

    // 2. ACT: the home page, location filter untouched («Все локации»),
    // the stand day's chip selected.
    await page.goto('/');
    await selectStandDay(page, standDayIso);

    // 3. VERIFY UI: the same positive settle as US-1, then per-record
    // geometry — measured with bounding boxes relative to the pills'
    // POSITIONED ANCESTOR (the `relative` photo wrapper, not the whole
    // card). Geometry is asserted per mounted record.
    const mounted = Math.min(2, standRecords.length);
    await expect(activityCards(page), 'the stand-day stack settled').toHaveCount(mounted, {
      timeout: 30_000,
    });
    for (const rec of standRecords.slice(0, mounted)) {
      const categoryPill = page.locator(
        `[data-card-id="${rec.id}"] [data-testid="activity-category"]`,
      );
      const locationPill = cardPill(page, rec.id);
      await expect(categoryPill, `category pill on ${rec.id}`).toBeVisible();
      await expect(locationPill, `location pill on ${rec.id}`).toBeVisible();

      // The photo container = the pills' offsetParent (their nearest
      // positioned ancestor — exactly the `relative` photo wrapper).
      const photoBox = await locationPill.evaluate((el) => {
        const parent = (el as HTMLElement).offsetParent as HTMLElement | null;
        if (!parent) throw new Error('the pill has no positioned ancestor');
        const r = parent.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      });
      const [categoryBox, locationBox] = await Promise.all([
        categoryPill.boundingBox(),
        locationPill.boundingBox(),
      ]);
      expect(categoryBox, `category pill box on ${rec.id}`).not.toBeNull();
      expect(locationBox, `location pill box on ${rec.id}`).not.toBeNull();

      const photoCenterX = photoBox.x + photoBox.width / 2;

      // The category pill lies ENTIRELY in the right half of the photo
      // (its left edge is at or past the photo's horizontal center)…
      expect(
        categoryBox!.x,
        `category pill left edge ≥ photo center (${rec.id})`,
      ).toBeGreaterThanOrEqual(photoCenterX);
      // …in the top area of the photo.
      expect(
        categoryBox!.y - photoBox.y,
        `category pill hugs the photo top (${rec.id})`,
      ).toBeLessThan(photoBox.height / 2);

      // The studio pill lies ENTIRELY in the left half of the photo
      // (its right edge is at or before the photo's horizontal center)…
      expect(
        locationBox!.x + locationBox!.width,
        `location pill right edge ≤ photo center (${rec.id})`,
      ).toBeLessThanOrEqual(photoCenterX);
      // …in the top area of the photo.
      expect(
        locationBox!.y - photoBox.y,
        `location pill hugs the photo top (${rec.id})`,
      ).toBeLessThan(photoBox.height / 2);

      // The two rectangles do not intersect (disjoint boxes) — by
      // design both sit in the same top row, so this pins "the pills
      // do not overlap each other" (spec US-4).
      const disjoint =
        categoryBox!.x >= locationBox!.x + locationBox!.width ||
        locationBox!.x >= categoryBox!.x + categoryBox!.width ||
        categoryBox!.y >= locationBox!.y + locationBox!.height ||
        locationBox!.y >= categoryBox!.y + categoryBox!.height;
      expect(disjoint, `the pills do not overlap (${rec.id})`).toBe(true);
    }
  });
});
