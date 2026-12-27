import { test, expect } from 'playwright/test';
import { resolveBackendUrl } from './lib/backend-url';
import { seedArtPoints, cleanupArtPoints, ART_POINT_TITLE, ART_ONLINE_TITLE, STUDIO_TITLE, type ArtPointsSeed } from './fixtures/art-points';
import { queryDBRow } from './fixtures/db-query';
import { resolveWebPort } from './lib/stack-port';

const BACKEND = resolveBackendUrl();

async function withSeed<T>(run: (seed: ArtPointsSeed) => Promise<T>): Promise<T> {
  const seed = seedArtPoints();
  try { return await run(seed); } finally { cleanupArtPoints(seed); }
}

test.describe('#865 арт-поинты — public E2E', () => {
  test('map link follows the studio list and the sheet can expand', async ({ page }) => {
    await withSeed(async () => {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto('/');
      await page.getByTestId('location-filter-trigger').click();
      const panel = page.getByTestId('overlay-panel');
      const content = panel.getByTestId('overlay-content');
      const map = panel.getByRole('link', { name: 'Посмотреть все локации на карте' });
      const studios = panel.getByRole('tabpanel', { name: 'Студии' });
      await expect.poll(async () => {
        const [mapBox, studiosBox] = await Promise.all([map.boundingBox(), studios.boundingBox()]);
        return mapBox && studiosBox ? mapBox.y - studiosBox.y - studiosBox.height : Infinity;
      }).toBeLessThanOrEqual(20);

      await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await expect.poll(async () => {
        const [mapBox, contentBox] = await Promise.all([map.boundingBox(), content.boundingBox()]);
        return Boolean(mapBox && contentBox && mapBox.y + mapBox.height <= contentBox.y + contentBox.height);
      }).toBe(true);

      await content.evaluate((element) => { element.scrollTop = 0; });
      const grabber = panel.getByTestId('overlay-grabber');
      // Wait until the sheet's opening animation has settled and the
      // pointer is over the grabber. A bounding box can exist mid-animation.
      await grabber.hover();
      const bounds = await grabber.boundingBox();
      if (!bounds) throw new Error('The overlay grabber has no bounding box');
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      await page.mouse.down();
      await page.mouse.move(x, y - 150, { steps: 12 });
      await page.mouse.up();
      await expect(panel).toHaveAttribute('data-expanded', 'true');
      await expect.poll(async () => {
        const [mapBox, contentBox] = await Promise.all([map.boundingBox(), content.boundingBox()]);
        return Boolean(mapBox && contentBox && mapBox.y + mapBox.height <= contentBox.y + contentBox.height);
      }).toBe(true);
    });
  });

  test('US-1 art-point-shared-schedule-and-filter: общий список и обе группы фильтра', async ({ page }) => {
    await withSeed(async (s) => {
      await page.goto('/');
      await page.getByRole('button', { name: /Завтра/ }).click({ timeout: 30_000 });
      await expect(page.locator(`[data-card-id="${s.studioActivityId}"]`)).toBeVisible();
      await expect(page.locator(`[data-card-id="${s.artActivityId}"]`)).toHaveCount(0);
      await page.getByRole('button', { name: 'Все студии' }).click();
      await expect(page.getByRole('tab', { name: 'Студии' })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Арт-поинты' })).toBeVisible();
      await expect(page.getByRole('button', { name: STUDIO_TITLE })).toBeVisible();
      await page.getByRole('tab', { name: 'Арт-поинты' }).click();
      await expect(page.getByRole('button', { name: ART_POINT_TITLE, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: `О поинте ${ART_POINT_TITLE}` })).toBeDisabled();
      await expect(page.getByRole('link', { name: 'Посмотреть все локации на карте' })).toHaveAttribute('href', /constructor%3A2382ba872218326dca1dc2de72f6caccf3d1fbffd2ee4199279926c294b9d04f/);
      await page.getByRole('button', { name: 'Выбрать все: Арт-поинты' }).click();
      await expect(page.getByTestId('location-filter-trigger')).toHaveText('Все локации');
      await expect(page.locator(`[data-card-id="${s.artActivityId}"]`)).toBeVisible();
      await expect(page.locator(`[data-card-id="${s.artActivityId}"] [data-testid="card-location"]`)).toHaveText(/Арт-поинт.*865-E2E-Арт-поинт/);
      await expect(page.getByTestId('location-filter-trigger')).toBeVisible();
    });
  });

  test('US-2 art-point-visibility-boundary: ночная смена доступна на обеих датах до cutoff', async ({ request }) => {
    await withSeed(async (s) => {
      const next = new Date(Date.parse(`${s.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const first = await request.get(`${BACKEND}/api/v1/public/activities?date_from=${s.date}&date_to=${s.date}`);
      const second = await request.get(`${BACKEND}/api/v1/public/activities?date_from=${next}&date_to=${next}`);
      expect(first.ok()).toBeTruthy(); expect(second.ok()).toBeTruthy();
      expect((await first.json()).items.some((a: { id: string }) => a.id === s.artActivityId)).toBe(true);
      expect((await second.json()).items.some((a: { id: string }) => a.id === s.artActivityId)).toBe(true);
      const span = await request.get(`${BACKEND}/api/v1/public/activities?date_from=${s.date}&date_to=${next}`);
      const payload = await span.json();
      expect(payload.items.filter((a: { id: string }) => a.id === s.artActivityId)).toHaveLength(1);
      expect(payload.total).toBeGreaterThanOrEqual(1);
    });
  });

  test('US-3 art-point-details-no-booking: детали показывают адрес, hint и только групповой тариф', async ({ page }) => {
    await withSeed(async (s) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto('/');
      await page.getByRole('button', { name: /Завтра/ }).click({ timeout: 30_000 });
      await page.getByTestId('location-filter-trigger').click();
      await page.getByRole('button', { name: 'Выбрать все: Арт-поинты' }).click();
      await page.locator(`[data-card-id="${s.artActivityId}"]`).getByRole('button', { name: 'Подробнее' }).click();
      await expect(page.getByTestId('overlay-panel').getByText('Без предварительной записи', { exact: true })).toBeVisible();
      await expect(page.getByText('E2E address', { exact: true })).toBeVisible();
      await expect(page.getByTestId('art-point-location-hint')).toContainText('Вход со двора');
      await expect(page.getByTestId('art-point-tariffs')).toContainText('длинный тариф на вечер');
      await expect(page.getByTestId('art-point-tariffs')).not.toContainText('Индивидуальный');
      await expect(page.getByTestId('art-point-tariffs').locator('> div > div')).toHaveCount(9);
      await expect(page.getByTestId('art-point-tariffs')).toContainText('Размер холста');
      await expect(page.getByTestId('art-point-tariffs')).toContainText('Детский тариф');
      await expect(page.getByTestId('art-point-tariffs')).toContainText('Взрослый тариф');
      const scrollContent = page.getByTestId('overlay-scroll-content');
      await expect.poll(() => scrollContent.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
      await scrollContent.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await expect.poll(() => scrollContent.evaluate((element) => element.scrollTop > 0)).toBe(true);
      const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(noHorizontalOverflow).toBe(true);
      await expect(page.getByRole('button', { name: 'Участвовать' })).toHaveCount(0);
    });
  });

  test('US-4 art-point-direct-booking-refused: прямой клиентский POST отклонён без Record', async ({ page }) => {
    await withSeed(async (s) => {
      const before = await page.request.get(`${BACKEND}/api/v1/public/activities?id=${s.artActivityId}`);
      const post = await page.request.post(`${BACKEND}/api/v1/my/client/records`, {
        data: { activity_id: s.artActivityId, phone: '+79001234567', visits: [{ name: '865 E2E' }] },
        headers: { Origin: `http://127.0.0.1:${resolveWebPort()}` },
      });
      expect(post.status()).toBe(422);
      expect((await post.json()).detail.code).toBe('ART_POINT_ONLINE_BOOKING_DISABLED');
      expect(before.ok()).toBeTruthy();
      expect(queryDBRow(`SELECT id FROM records WHERE activity_id='${s.artActivityId}'`)).toBeNull();
    });
  });

  test('US-5 art-point-title-audiences: online title is public and staff title stays private', async ({ request }) => {
    await withSeed(async (s) => {
      const pub = await request.get(`${BACKEND}/api/v1/public/services`);
      const service = (await pub.json()).find((x: { id: string }) => x.id === s.artServiceId);
      expect(service.title).toBe(ART_ONLINE_TITLE);
      expect(service).not.toHaveProperty('online_title');
      expect(service).not.toHaveProperty('use_online_title');
    });
  });

  test('US-6 art-point-studio-and-marriott-parity: скрытая арт-локация исключена, студия остаётся доступной', async ({ request }) => {
    await withSeed(async (s) => {
      const locations = await request.get(`${BACKEND}/api/v1/public/locations`);
      const locationRows = await locations.json();
      expect(locationRows.some((l: { id: string }) => l.id === s.artLocationId)).toBe(true);
      expect(locationRows.some((l: { id: string }) => l.id === s.hiddenLocationId)).toBe(false);
      const acts = await request.get(`${BACKEND}/api/v1/public/activities?date_from=${s.date}&date_to=${s.date}`);
      const activityRows = (await acts.json()).items;
      expect(activityRows.some((a: { id: string }) => a.id === s.studioActivityId)).toBe(true);
      expect(activityRows.some((a: { id: string }) => a.id === s.hiddenActivityId)).toBe(false);
    });
  });
});
