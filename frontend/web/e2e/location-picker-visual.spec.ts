import { test, expect } from 'playwright/test';

const LOCATIONS = [
  { id: 'visual-studio-1', title: 'Альпика', kind: 'studio', short_title: 'alpika', address: 'Адрес студии', location_hint: 'У входа в отель' },
  { id: 'visual-studio-2', title: 'Гранд Отель Поляна', kind: 'studio', short_title: 'grand', address: 'Адрес студии', location_hint: null },
  { id: 'visual-point-1', title: 'Арт-поинт в холле', kind: 'art_point', short_title: 'visual-point', address: 'Адрес поинта', location_hint: null },
];

test.describe('location picker visual states (linux)', () => {
  test.skip(process.platform !== 'linux', 'Visual baselines are recorded on the Linux CI runner');

  test('collapsed studios and art points scrolled to the map', async ({ page }) => {
    await page.route('**/api/v1/public/locations', (route) => route.fulfill({ json: LOCATIONS }));
    await page.goto('/');
    await page.getByTestId('location-filter-trigger').click();
    const panel = page.getByTestId('overlay-panel');
    await expect(panel.getByRole('tab', { name: 'Студии' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Гранд Отель Поляна', exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await expect(panel).toHaveScreenshot('location-picker-collapsed.png', { maxDiffPixels: 2000 });

    await panel.getByRole('tab', { name: 'Арт-поинты' }).click();
    await expect(panel.getByRole('button', { name: 'О поинте Арт-поинт в холле' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Что такое арт-поинты' }).click();
    await expect(panel.getByRole('tooltip')).toHaveText('Импровизированная студия рисования в холле отеля');
    await page.mouse.move(0, 0);
    await expect(panel).toHaveScreenshot('location-picker-art-points.png', { maxDiffPixels: 2000 });
    const content = panel.getByTestId('overlay-content');
    await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect.poll(async () => {
      const [mapBox, contentBox] = await Promise.all([
        panel.getByRole('link', { name: 'Посмотреть все локации (На карте)' }).boundingBox(),
        content.boundingBox(),
      ]);
      return Boolean(mapBox && contentBox && mapBox.y + mapBox.height <= contentBox.y + contentBox.height);
    }).toBe(true);
    await page.mouse.move(0, 0);
    await expect(panel).toHaveScreenshot('location-picker-scrolled.png', { maxDiffPixels: 2000 });
  });
});
