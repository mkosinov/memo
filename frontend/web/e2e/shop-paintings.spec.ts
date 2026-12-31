import { expect, test } from 'playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });

const studio = { id: 'studio', title: 'Студия', address: 'Красная Поляна' };
const paintings = [
  { id: 'first', kind: 'painting', price_rub: 4500, details: {
    title: 'Горы', materials: 'Акрил', width_cm: '40.5', height_cm: '30',
    sold: true, studio, photo_urls: ['/logo.png'],
  } },
  { id: 'second', kind: 'painting', price_rub: 6200, details: {
    title: 'Закат', materials: 'Масло', width_cm: '30', height_cm: '20',
    sold: false, studio, photo_urls: ['/logo.png'],
  } },
];

test('catalog_filter_and_sell', async ({ page }) => {
  await page.route('**/api/v1/public/shop/paintings?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const items = paintings.filter((item) => item.details.materials.toLowerCase().includes(params.get('materials') ?? ''));
    return route.fulfill({ json: { items, total: items.length, page: 1, per_page: 24 } });
  });
  await page.goto('/shop');
  await page.getByRole('link', { name: 'Картины' }).click();
  const carousel = page.getByRole('region', { name: 'Карусель картин' });
  await expect(carousel.getByRole('heading', { name: 'Горы' })).toBeVisible();
  await expect(carousel.getByText('Продано')).toBeVisible();
  await carousel.getByRole('button', { name: 'Далее' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(carousel.getByRole('heading', { name: 'Закат' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Материалы' }).fill('акрил');
  await page.getByRole('button', { name: 'Найти' }).click();
  await expect(carousel.getByText('40,5 × 30 см')).toBeVisible();
  await page.getByRole('button', { name: 'Сетка', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Сетка', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Продано')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Закат' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Сетка', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'Материалы' })).toHaveValue('акрил');
  await page.getByRole('button', { name: 'Сбросить фильтр' }).click();
  await expect(page.getByRole('heading', { name: 'Закат' })).toBeVisible();

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const first = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Горы' }) });
    const second = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Закат' }) });
    await expect(first.getByRole('img')).toHaveCSS('object-fit', 'contain');
    const firstBounds = await first.boundingBox();
    const secondBounds = await second.boundingBox();
    expect(firstBounds).not.toBeNull();
    expect(secondBounds).not.toBeNull();
    if (width === 390) expect(secondBounds!.y).toBeGreaterThan(firstBounds!.y);
    else expect(secondBounds!.x).toBeGreaterThan(firstBounds!.x);
  }
  await page.getByRole('link', { name: 'Сертификаты' }).click();
  await expect(page).toHaveURL(/category=certificates$/);
  await expect(page.getByLabel('Материалы')).toHaveCount(0);
});
