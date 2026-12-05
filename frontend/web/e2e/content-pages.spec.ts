/**
 * content-pages.spec.ts — #731: страницы с содержанием, перенесённым с
 * прежнего сайта («Студии», три страницы студий, «Услуги», «О нас»,
 * «Корпоративы»), и переходы к ним — пункты меню и селектор студий.
 *
 * The pages are static and anonymous: the project-level c1 storageState is
 * opted out (the contact-channels.spec.ts donor pattern). Photos are the
 * repo mirror of the media volume (frontend/web/public/images/public — the
 * #685 pattern), so the site serves them at their production addresses.
 * The selector scenario substitutes ONE route — the public locations
 * dictionary (a single route.fulfill before page.goto) — so the list holds
 * exactly the three studios that have pages plus a studio without one; the
 * rest of the home page reads the real test backend.
 * Read-only spec: no seed data touched, no cleanup.
 */
import { test, expect, type Page } from 'playwright/test';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

test.use({ storageState: { cookies: [], origins: [] } });

const CONTENT_PAGES = [
  { path: '/locations', heading: 'Студии' },
  { path: '/locations/grand', heading: 'Арт-студия в Гранд Отель Поляна' },
  { path: '/locations/1389', heading: 'Арт-студия в отеле Поляна 1389' },
  { path: '/locations/alpika', heading: 'Арт-студия на Альпике' },
  { path: '/services', heading: 'Услуги' },
  { path: '/about', heading: 'О нас' },
  { path: '/corporate', heading: 'Корпоративные мероприятия' },
];

/** Three studios with a static page + one without (the 5-field public
 * location shape; keys = the page addresses). */
const SELECTOR_STUDIOS = [
  { id: 'loc-731-grand', title: 'Гранд Отель Поляна', short_title: 'grand' },
  { id: 'loc-731-alpika', title: 'Альпика', short_title: 'alpika' },
  { id: 'loc-731-1389', title: 'Поляна 1389', short_title: '1389' },
  { id: 'loc-731-rosa', title: 'Роза Хутор', short_title: 'rosa' },
];

/** The first photo of the page content (the header logo is an <img> too). */
function firstContentPhoto(page: Page) {
  return page.locator('main img[src^="/images/public/"]').first();
}

for (const { path, heading } of CONTENT_PAGES) {
  test(`${path}: heading, no placeholder, photo loads`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.getByText(/в разработке/i)).toHaveCount(0);
    await expect
      .poll(() =>
        firstContentPhoto(page).evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
  });
}

test('hamburger menu shows the content pages and leads to the studios list', async ({
  page,
}) => {
  await page.goto('/about');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const menu = page.getByRole('navigation');
  for (const label of ['Услуги', 'Студии', 'Корпоративы', 'О нас']) {
    await expect(menu.getByRole('link', { name: label, exact: true })).toBeVisible();
  }
  await menu.getByRole('link', { name: 'Студии', exact: true }).click();
  await expect(page).toHaveURL(/\/locations$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Студии');
});

test('studio page opens the home schedule with the studio selected', async ({
  page,
}) => {
  await page.goto('/locations/alpika');
  await page.getByRole('link', { name: 'Открыть расписание в этой студии' }).click();
  await expect(page).toHaveURL(/\/\?locations=alpika/);
  await expect(page.getByTestId('schedule-section')).toBeVisible();
});

test('home studio selector links to the studio page; a studio without a page gets no link', async ({
  page,
}) => {
  await page.route(`${BACKEND}/api/v1/public/locations`, (route) =>
    route.fulfill({
      json: SELECTOR_STUDIOS.map((studio) => ({
        id: studio.id,
        title: studio.title,
        short_title: studio.short_title,
        address: 'ул. Тестовая, 1',
        location_hint: null,
      })),
    }),
  );
  await page.goto('/');
  await page.getByTestId('location-filter-trigger').click();

  // The row itself stays a button named by the studio title; the page link is
  // a separate control beside it.
  await expect(
    page.getByRole('button', { name: 'Роза Хутор', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'О студии Роза Хутор' })).toHaveCount(0);

  await page.getByRole('link', { name: 'О студии Альпика' }).click();
  await expect(page).toHaveURL(/\/locations\/alpika$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Арт-студия на Альпике',
  );
});
