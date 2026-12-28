/**
 * gallery-placeholder.spec.ts — #694: the home-page guest gallery never
 * disappears. With photos — the strip; without — a band of the strip's exact
 * height whose text names the state.
 *
 *   US-1  — photos are published: the strip renders, no band.
 *   US-2  — no photo is published: the band, "Скоро здесь будут фотографии…".
 *   US-2b — the server returned records, but the url allowlist dropped every
 *           one: for the visitor the gallery is empty → the same band.
 *   US-3  — the answer is still on its way: the band says "Загружаем фото…".
 *   US-4  — the server answered with an error: the band names the failure.
 *
 * The seeded stack always has public photos, so US-2..US-4 substitute the
 * answer for GET /api/v1/public/photos. That request is cross-origin and
 * credentialed; Playwright answers the CORS preflight itself and adds the
 * CORS headers to a fulfilled response (it echoes the page Origin) — as long
 * as the handler sets no access-control-allow-origin of its own.
 */
import { test, expect, type Page } from 'playwright/test';

const PUBLIC_PHOTOS = /\/api\/v1\/public\/photos(\?|$)/;
const PLACEHOLDER_TEXT = 'Скоро здесь будут фотографии с наших мастер-классов';
const LOADING_TEXT = 'Загружаем фото…';
const ERROR_TEXT = 'Ошибка загрузки фотографий…';

/** Replace the public-photos answer with the given records. */
async function substitutePublicPhotos(page: Page, items: unknown[]) {
  await page.route(PUBLIC_PHOTOS, (route) =>
    route.fulfill({
      status: 200,
      json: { items, page: 1, per_page: 12, total: items.length },
    }),
  );
}

/** The placeholder band: visible inside the gallery section, with its exact
 * text and the tokens of the carousel's grey card; no tiles. */
async function expectPlaceholder(page: Page, text: string) {
  const gallery = page.locator('[data-testid="guest-gallery"]');
  const band = gallery.getByTestId('guest-gallery-placeholder');
  await expect(band).toBeVisible();
  await expect(band).toHaveText(text);
  await expect(band).toHaveCSS('height', '128px');
  await expect(band).toHaveCSS('background-color', 'rgb(244, 244, 246)');
  await expect(band).toHaveCSS('border-top-style', 'dashed');
  await expect(band.locator('p')).toHaveCSS('font-size', '14px');
  await expect(band.locator('p')).toHaveCSS('color', 'rgb(85, 85, 85)');
  await expect(gallery.locator('img')).toHaveCount(0);
}

test.describe('guest gallery placeholder (GH #694)', () => {
  test('US-1: published photos — the strip, no placeholder', async ({ page }) => {
    await page.goto('/');
    const gallery = page.locator('[data-testid="guest-gallery"]');
    await expect(gallery).toBeVisible();
    // Element count, not image load: some seed photo urls are dead (#547).
    // The band may show first, while the answer is on its way.
    await expect(gallery.locator('img').first()).toBeAttached();
    await expect(gallery.getByTestId('guest-gallery-placeholder')).toHaveCount(0);
  });

  test('US-2: no photo is published — the band says photos are coming', async ({ page }) => {
    await substitutePublicPhotos(page, []);
    await page.goto('/');
    await expectPlaceholder(page, PLACEHOLDER_TEXT);
  });

  test('US-2b: every record dropped by the url allowlist — the same band', async ({ page }) => {
    await substitutePublicPhotos(page, [{ id: 'x1', filename: 'javascript:alert(1)', tags: [] }]);
    await page.goto('/');
    await expectPlaceholder(page, PLACEHOLDER_TEXT);
  });

  test('US-3: the answer is on its way — the band says it is loading', async ({ page }) => {
    // Hold the answer so the loading band is OBSERVABLE: a fast local backend
    // resolves before an assertion could see it (cabinet-callcheck.spec.ts).
    // The server-rendered page carries the same band, so the first check can
    // pass before the app has even asked for photos: wait until the request
    // is in the handler's hands, and only then let it go.
    let requestHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      requestHeld = resolve;
    });
    let letGo!: () => void;
    const released = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    await page.route(PUBLIC_PHOTOS, async (route) => {
      requestHeld();
      await released;
      await route.continue();
    });

    // The test releases the photo response after checking the loading state.
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expectPlaceholder(page, LOADING_TEXT);
    await held;
    await expectPlaceholder(page, LOADING_TEXT);

    letGo();
    const gallery = page.locator('[data-testid="guest-gallery"]');
    await expect(gallery.locator('img').first()).toBeAttached();
    await expect(gallery.getByTestId('guest-gallery-placeholder')).toHaveCount(0);
  });

  test('US-4: the server answered with an error — the band names the failure', async ({ page }) => {
    // The site's query client retries a failed request twice (waits of 1 and
    // 2 seconds) before the query gives up: the band names the failure only
    // after that — inside the default 10-second expect timeout.
    await page.route(PUBLIC_PHOTOS, (route) =>
      route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' }),
    );

    await page.goto('/');
    await expectPlaceholder(page, ERROR_TEXT);
  });
});
