import { test, expect } from './fixtures/test';
import { installReferenceWeekClock, waitForScheduleReady } from './fixtures/helpers';
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';

for (const timezoneId of ['UTC', 'Europe/Berlin']) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId, viewport: { width: 1440, height: 1100 } });
    test('drops on the 09:00 ruler line and keeps that time after reload', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('memo-working-hours-start', '8');
        localStorage.setItem('memo-grid-frequency', '30');
      });
      await installReferenceWeekClock(page);
      await waitForScheduleReady(page, SEED_WEEK_MONDAY);
      const column = page.getByTestId('day-column-0');
      const id = await column.locator('[data-drag-id]').first().getAttribute('data-drag-id');
      expect(id).toBeTruthy();
      const card = page.getByTestId(`activity-${id}`);
      const ruler = page.getByText('09:00', { exact: true });
      const slot = column.locator('[data-slot-index="2"]');
      await expect(slot).toHaveAttribute('data-testid', 'empty-slot');
      const source = (await card.boundingBox())!;
      const destination = (await slot.boundingBox())!;
      const rulerBox = (await ruler.boundingBox())!;
      expect(Math.abs(destination.y - (rulerBox.y + rulerBox.height))).toBeLessThan(8);
      const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith(`/activities/${id}`));
      await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
      await page.mouse.down();
      await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 15 });
      await expect(page.locator('[data-drag-ghost]')).toContainText('09:00');
      await page.mouse.up();
      const response = await saved;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON().start).toContain('T09:00');
      await expect(card).toContainText('09:00');
      await page.reload();
      await expect(card).toContainText('09:00', { timeout: 30_000 });
      const savedPosition = (await card.boundingBox())!;
      const savedRuler = (await page.getByText('09:00', { exact: true }).boundingBox())!;
      expect(Math.abs(savedPosition.y - (savedRuler.y + savedRuler.height))).toBeLessThan(12);
    });
  });
}
