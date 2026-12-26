/**
 * location-link.spec.ts — #708: прямая ссылка на расписание студии
 * (?locations=<ключ>), сценарии 1–7 (спека рев.3, «User Scenarios»).
 *
 * Written RED-first (план 3.8, подзадача 3a): at the commit this spec
 * landed the site ignores short_title, has no
 * data-testid="location-filter-trigger" pill and no address-driven
 * selection — every scenario must FAIL for a feature-missing reason.
 *
 * Data independence (спека, предусловия сценариев 1–7): the public
 * schedule API is substituted with a self-contained 3-studio day — one
 * route.fulfill({ json }) per route installed before page.goto (the
 * mockScheduleRoutes donor, activity-tag-filter.spec.ts); the
 * substitution survives page.reload, so scenarios 3/4/6/7 re-drive the
 * SAME mocks with no re-registration. Dictionary: keys grand / alpika /
 * 1389 → «Гранд Отель Поляна» / «Альпика» / «Поляна 1389», the 5-field
 * public location shape (id, title, short_title, address, location_hint;
 * backend 5ff5a611). One activity per studio, each joined to its own
 * service whose unique h3 title («Занятие grand» / «Занятие alpika» /
 * «Занятие 1389») discriminates the cards.
 *
 * Locators (план 3.8): the pill = page.getByTestId('location-filter-trigger');
 * a selector list item = getByRole('button', { name: <title>, exact: true });
 * the address keys = new URL(page.url()).searchParams.getAll('locations').
 * Anonymous visitor — the project-level c1 storageState is opted out
 * (the locations-web-visibility.spec.ts donor pattern). Each scenario is
 * a separate test with its own page open; scroll GEOMETRY (план 4.6,
 * Task 4): сценарии 1/3/6 assert the schedule block sits at the top of
 * the screen via expectScheduleOnScreen; сценарий 2 compares
 * window.scrollY before/after selection. RED-first for the scroll step:
 * until the block carries data-testid="schedule-section", the helper's
 * element lookup fails (plan 4.6, подзадача 3a).
 * Read-only spec: the API is mocked, no seed data touched, no cleanup.
 */
import { test, expect, type Page } from 'playwright/test';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

/** The three mock studios — the array order is the DICTIONARY order,
 * which drives the multi-key pill label («Гранд Отель Поляна, Альпика»,
 * сценарий 7) regardless of the URL key order. */
const STUDIOS = [
  { id: 'loc-708-grand', title: 'Гранд Отель Поляна', short_title: 'grand' },
  { id: 'loc-708-alpika', title: 'Альпика', short_title: 'alpika' },
  { id: 'loc-708-1389', title: 'Поляна 1389', short_title: '1389' },
];

/** UTC ISO date of "now" — the page derives its date keys the same way
 * (the donor's isoToday; the playwright tz is UTC). */
function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Substitute every public endpoint the home schedule reads with ready
 * JSON (one fulfill per route, before goto): the activities page envelope
 * plus the bare dictionaries the buildWebSchedule join requires — a row
 * whose service/master/location is missing is silently skipped. */
async function mockLocationLinkRoutes(page: Page): Promise<void> {
  const today = isoToday();
  const start = (time: string) => `${today}T${time}:00`;
  const times = ['10:00', '12:00', '14:00'];

  await page.route(`${BACKEND}/api/v1/public/activities*`, (route) =>
    route.fulfill({
      json: {
        items: STUDIOS.map((studio, i) => ({
          id: `act-708-${studio.short_title}`,
          service_id: `svc-708-${studio.short_title}`,
          master_id: 'mst-708',
          location_id: studio.id,
          start: start(times[i]),
          duration: 120,
          capacity: 12,
          occupied: 3,
        })),
        total: STUDIOS.length,
        page: 1,
        per_page: 100,
      },
    }),
  );
  await page.route(`${BACKEND}/api/v1/public/services`, (route) =>
    route.fulfill({
      json: STUDIOS.map((studio) => ({
        id: `svc-708-${studio.short_title}`,
        title: `Занятие ${studio.short_title}`,
        description: '',
        image_url: '/images/card-animals.jpg',
        specialty: '',
        min_age: 0,
        max_age: null,
        tariffs: [
          {
            id: `tar-708-${studio.short_title}`,
            title: 'Групповой',
            price: 2500,
            tariff_type: 'group',
          },
        ],
        materials: [],
        tags: [],
      })),
    }),
  );
  await page.route(`${BACKEND}/api/v1/public/masters`, (route) =>
    route.fulfill({
      json: [
        {
          id: 'mst-708',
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
      json: STUDIOS.map((studio) => ({
        id: studio.id,
        title: studio.title,
        short_title: studio.short_title,
        address: 'ул. Тестовая, 1',
        location_hint: null,
      })),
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

/** The studio pill — the #708 trigger of the location selector. */
function pill(page: Page) {
  return page.getByTestId('location-filter-trigger');
}

/** The `locations` keys of the current address, in URL order. */
function locationKeys(page: Page): string[] {
  return new URL(page.url()).searchParams.getAll('locations');
}

/** Install the route mocks and open the home page; settled = at least
 * one schedule card rendered (the buildWebSchedule join completed, so
 * all four queries are done and the pill label is final). 30s budget:
 * cold '/' compilation on a fresh stack (the #600 donor budget). */
async function openHome(page: Page, query?: string): Promise<void> {
  await mockLocationLinkRoutes(page);
  await page.goto(query ? `/?${query}` : '/');
  await expect(activityCards(page).first(), 'mock schedule settled').toBeVisible({
    timeout: 30_000,
  });
}

/** The studio's activity card, identified by its unique activity id and
 * its unique h3 (= the joined service title). */
function studioCard(page: Page, key: string) {
  return page.locator(`[data-card-id="act-708-${key}"]`);
}

async function expectStudioCard(page: Page, key: string): Promise<void> {
  const card = studioCard(page, key);
  await expect(card, `карточка «Занятие ${key}» в карусели`).toBeVisible();
  await expect(card.locator('h3')).toHaveText(`Занятие ${key}`);
}

async function expectNoStudioCard(page: Page, key: string): Promise<void> {
  await expect(studioCard(page, key)).toHaveCount(0);
  await expect(
    page.locator('h3').filter({ hasText: `Занятие ${key}` }),
  ).toHaveCount(0);
}

/** Scroll geometry (план 4.6; спека «Тесты»): the schedule block's top
 * edge coincides with the top of the screen (2 px tolerance). Wait chain:
 * fonts loaded → network settled → the block's viewport-relative box
 * (boundingBox is viewport-relative, so y ≈ 0 right after the scroll). */
async function expectScheduleOnScreen(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  const box = await page.getByTestId('schedule-section').boundingBox();
  expect(box, 'блок расписания присутствует на странице').not.toBeNull();
  expect(
    Math.abs(box!.y),
    'верх блока расписания совпадает с верхним краем экрана (±2 px)',
  ).toBeLessThanOrEqual(2);
}

/** Select a studio in the selector: open the pill, click the list item
 * (exact accessible name = the studio's full title), wait out the
 * overlay's exit animation (the mk-card-location donor pattern — the
 * backdrop can swallow the next pill click while exiting). */
async function selectStudio(page: Page, title: string): Promise<void> {
  await pill(page).click();
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="overlay-backdrop"]'),
    undefined,
    { timeout: 15_000 },
  );
}

/** Swipe the carousel's top card away (left drag > the 80 px threshold)
 * to surface the next stack card. The MKCarousel is a swipe stack: with
 * the always-present lastCard it renders only the TOP-2 real cards, so
 * «видны все N занятий» is verified across the swipe sequence, not in a
 * single state (probe-validated: the fly commits after ~250 ms and the
 * next card takes the freed slot). */
async function swipeTopCard(page: Page): Promise<void> {
  const top = activityCards(page).first();
  const box = await top.boundingBox();
  if (!box) throw new Error('top card has no bounding box');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 60, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, y, { steps: 10 });
  await page.mouse.up();
}

test.describe('#708 — прямая ссылка на расписание студии (?locations=<ключ>)', () => {
  // Anonymous guest — the home carousel is a public view (the #601
  // storageState opt-out pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('сценарий 1: /?locations=grand — пилюля «Гранд Отель Поляна», одно занятие, по одному запросу', async ({
    page,
  }) => {
    await mockLocationLinkRoutes(page);

    // Request counter — installed BEFORE goto (план 3.8): one dictionary
    // call and one activities call per page open (no double-mount refetch).
    let locationsCalls = 0;
    let activitiesCalls = 0;
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (pathname === '/api/v1/public/locations') locationsCalls += 1;
      if (pathname === '/api/v1/public/activities') activitiesCalls += 1;
    });

    await page.goto('/?locations=grand');
    await expect(activityCards(page).first(), 'mock schedule settled').toBeVisible({
      timeout: 30_000,
    });

    // The pill carries the studio's full title.
    await expect(pill(page)).toHaveText('Гранд Отель Поляна');

    // Only the grand studio's activity is on the carousel.
    await expectStudioCard(page, 'grand');
    await expectNoStudioCard(page, 'alpika');

    // The schedule block sits at the top of the screen on open (план 4.6).
    await expectScheduleOnScreen(page);

    // Exactly one call per endpoint for this page open.
    expect(locationsCalls, 'одно обращение к справочнику за открытие').toBe(1);
    expect(activitiesCalls, 'одно обращение к занятиям за открытие').toBe(1);
  });

  test('сценарий 2: выбор «Альпика» пишет ?locations=alpika и не двигает прокрутку', async ({
    page,
  }) => {
    await openHome(page);

    const scrollBefore = await page.evaluate(() => window.scrollY);

    await selectStudio(page, 'Альпика');

    await expect.poll(() => locationKeys(page)).toEqual(['alpika']);
    await expect(pill(page)).toHaveText('Альпика');

    const scrollAfter = await page.evaluate(() => window.scrollY);
    expect(scrollAfter, 'прокрутка не изменилась при выборе').toBe(scrollBefore);
  });

  test('сценарий 3: перезагрузка страницы сохраняет выбор студии', async ({
    page,
  }) => {
    await openHome(page, 'locations=grand');

    // Arrange guard: the choice is applied BEFORE the reload.
    await expect(pill(page)).toHaveText('Гранд Отель Поляна');
    await expectScheduleOnScreen(page);

    await page.reload();
    await expect(activityCards(page).first(), 'mock schedule settled').toBeVisible({
      timeout: 30_000,
    });

    // The pill still reads the studio after the reload.
    await expect(pill(page)).toHaveText('Гранд Отель Поляна');
    await expectScheduleOnScreen(page);
  });

  test('сценарий 4: «назад» возвращает предыдущую студию без перезагрузки, «вперёд» — следующую', async ({
    page,
  }) => {
    await openHome(page);

    await selectStudio(page, 'Альпика');
    await expect.poll(() => locationKeys(page)).toEqual(['alpika']);

    await selectStudio(page, 'Гранд Отель Поляна');
    await expect.poll(() => locationKeys(page)).toEqual(['grand']);

    // Marker: if a real reload happened, the flag is gone.
    await page.evaluate(() => {
      (window as unknown as { __memo708?: number }).__memo708 = 1;
    });

    await page.goBack();
    await expect.poll(() => locationKeys(page)).toEqual(['alpika']);
    await expect(pill(page)).toHaveText('Альпика');
    expect(
      await page.evaluate(() => (window as unknown as { __memo708?: number }).__memo708),
    ).toBe(1);

    await page.goForward();
    await expect.poll(() => locationKeys(page)).toEqual(['grand']);
    await expect(pill(page)).toHaveText('Гранд Отель Поляна');
  });

  test('сценарий 5: выбор всех студий возвращает общий студийный фильтр, видны все 3 занятия', async ({
    page,
  }) => {
    await openHome(page, 'locations=grand');

    await pill(page).click();
    await page.getByRole('button', { name: 'Выбрать все: Студии' }).click();

    await expect.poll(() => locationKeys(page)).toEqual([]);
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="overlay-backdrop"]'),
      undefined,
      { timeout: 15_000 },
    );

    // The stack renders the top-2 real cards first; the swipe sequence
    // proves ALL THREE studios' activities are on the carousel.
    await expectStudioCard(page, 'grand');
    await expectStudioCard(page, 'alpika');
    await swipeTopCard(page);
    await expectStudioCard(page, 'alpika');
    await expectStudioCard(page, '1389');
  });

  test('сценарий 6: незнакомый ключ — общий каталог; смешанный адрес не переписывается', async ({
    page,
  }) => {
    // 6a: an unknown key alone degrades to the full catalog.
    await openHome(page, 'locations=old-name');
    await expect(pill(page)).toHaveText('Все локации');
    await expectStudioCard(page, 'grand');
    await expectStudioCard(page, 'alpika');
    await swipeTopCard(page);
    await expectStudioCard(page, 'alpika');
    await expectStudioCard(page, '1389');
    await expectScheduleOnScreen(page);

    // 6b: unknown + known — only the known studio's activity, and the
    // address keeps BOTH keys verbatim (no rewrite/normalization).
    await page.goto('/?locations=old-name&locations=grand');
    await expect(activityCards(page).first(), 'mock schedule settled').toBeVisible({
      timeout: 30_000,
    });
    await expectStudioCard(page, 'grand');
    await expectNoStudioCard(page, 'alpika');
    await expectNoStudioCard(page, '1389');
    expect(locationKeys(page), 'оба ключа на месте, порядок URL').toEqual([
      'old-name',
      'grand',
    ]);
    await expectScheduleOnScreen(page);
  });

  test('сценарий 7: две студии в адресе — пилюля из двух названий, выбор одной и «назад»', async ({
    page,
  }) => {
    await openHome(page, 'locations=alpika&locations=grand');

    // Two studios' activities together; the third is out.
    await expectStudioCard(page, 'grand');
    await expectStudioCard(page, 'alpika');
    await expectNoStudioCard(page, '1389');

    // The pill joins the titles in DICTIONARY order (grand, alpika, 1389) —
    // not the URL order (alpika first here).
    await expect(pill(page)).toHaveText('Гранд Отель Поляна, Альпика');

    await selectStudio(page, 'Альпика');
    await expect.poll(() => locationKeys(page)).toEqual(['alpika']);

    await page.goBack();
    await expect.poll(() => locationKeys(page)).toEqual(['alpika', 'grand']);
    await expectStudioCard(page, 'grand');
    await expectStudioCard(page, 'alpika');
    await expectNoStudioCard(page, '1389');
  });
});
