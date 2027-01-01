import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { resolveBackendUrl } from './lib/backend-url';

async function openPrintDialog(page: Page, date = '2026-12-30', view = 'week') {
  await page.goto(`/schedule?view=${view}&date=${date}`);
  await page.getByRole('button', { name: 'Печать расписания' }).click();
  const dialog = page.getByRole('dialog', { name: 'Печать расписания' });
  const studios = dialog.getByLabel('Студия');
  await expect.poll(() => studios.locator('option').count()).toBeGreaterThan(1);
  await studios.selectOption({ index: 1 });
  return dialog;
}

// PDF rendering and font provisioning are verified by the backend suites.
async function mockDownloads(page: Page, failFirst = false) {
  const calls: URLSearchParams[] = [];
  await page.route('**/api/v1/locations/print-schedule?*', async (route) => {
    const headers = {
      'Access-Control-Allow-Origin': new URL(page.url()).origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Expose-Headers': 'Content-Disposition',
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const params = new URL(route.request().url()).searchParams;
    calls.push(params);
    if (failFirst && calls.length === 1) {
      await route.fulfill({
        status: 422,
        headers,
        json: { detail: { code: 'PRINT_SCHEDULE_OVERFLOW', message: 'Текст не помещается на афише' } },
      });
      return;
    }
    const format = params.get('format');
    await route.fulfill({
      contentType: format === 'pdf' ? 'application/pdf' : 'image/jpeg',
      headers: { ...headers, 'Content-Disposition': `attachment; filename="schedule-studio.${format}"` },
      body: 'print-schedule-test',
    });
  });
  return calls;
}

test('print-studio-week', async ({ page }) => {
  const calls = await mockDownloads(page);
  const dialog = await openPrintDialog(page);
  for (const format of ['PDF', 'JPG']) {
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: `Скачать ${format}` }).click();
    expect((await download).suggestedFilename()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`));
  }
  expect(calls.map((params) => params.get('format'))).toEqual(['pdf', 'jpg']);
  expect(calls[0].get('start')).toBe('2026-12-28');
});

test('print-studio-branding', async ({ page, request }) => {
  const backend = resolveBackendUrl();
  const response = await request.get(`${backend}/api/v1/locations/all`);
  expect(response.ok()).toBeTruthy();
  const locations: Array<{ id: string; title: string; kind: string; is_public: boolean }> = await response.json();
  const studio = locations.find((location) => location.kind === 'studio' && location.is_public);
  expect(studio).toBeDefined();
  await page.goto('/locations');
  await page.getByText(studio!.title, { exact: true }).first().click();
  const logoPath = `${backend}/api/v1/locations/${studio!.id}/print-logos/hotel`;
  const uploaded = page.waitForResponse((response) =>
    response.url().endsWith('/print-logos/hotel') && response.request().method() === 'PUT');
  await page.getByLabel('Логотип локации').setInputFiles({
    name: 'hotel.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGMUMgljYGBgYgADAAc2AKDFzusaAAAAAElFTkSuQmCC', 'base64'),
  });
  expect((await uploaded).status()).toBe(204);
  expect((await request.get(logoPath)).status()).toBe(200);
  const removed = page.waitForResponse((response) =>
    response.url().endsWith('/print-logos/hotel') && response.request().method() === 'DELETE');
  await page.getByRole('group', { name: 'Логотип локации' }).getByRole('button', { name: 'Удалить' }).click();
  expect((await removed).status()).toBe(204);
  expect((await request.get(logoPath)).status()).toBe(404);
});

test('print-from-day-view', async ({ page }) => {
  const calls = await mockDownloads(page);
  const dialog = await openPrintDialog(page, '2027-01-02', 'day');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Скачать PDF' }).click();
  await download;
  expect(calls[0].get('mode')).toBe('week');
  expect(calls[0].get('start')).toBe('2026-12-28');
});

test('print-empty-and-overflow', async ({ page }) => {
  const calls = await mockDownloads(page, true);
  const dialog = await openPrintDialog(page);
  const button = dialog.getByRole('button', { name: 'Скачать PDF' });
  await button.click();
  await expect(dialog.getByRole('alert')).toHaveText('Текст не помещается на афише');
  await dialog.getByLabel('Понедельник недели').fill('2027-01-04');
  const download = page.waitForEvent('download');
  await button.click();
  await download;
  expect(calls[1].get('start')).toBe('2027-01-04');
});

test('print-studio-custom-period', async ({ page }) => {
  const calls = await mockDownloads(page);
  const dialog = await openPrintDialog(page);
  await dialog.getByRole('radio', { name: 'Период' }).check();
  await expect(dialog.getByLabel('Начало периода')).toHaveValue('2026-12-30');
  await dialog.getByLabel('Количество дней').fill('10');
  await dialog.getByRole('radio', { name: 'Неделя' }).check();
  await dialog.getByRole('radio', { name: 'Период' }).check();
  await expect(dialog.getByLabel('Количество дней')).toHaveValue('10');
  await expect(dialog.getByText(/Окончание.*8 января/)).toBeVisible();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Скачать JPG' }).click();
  await download;
  expect(calls[0].get('days')).toBe('10');
  expect(calls[0].get('start')).toBe('2026-12-30');
});

test.describe('master print permissions', () => {
  useMasterSession();

  test('print-studio-role-boundary', async ({ page, request }) => {
    await page.goto('/schedule?view=week&date=2026-12-28');
    await expect(page.getByTestId('topbar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Печать расписания' })).toHaveCount(0);
    const response = await request.get(`${resolveBackendUrl()}/api/v1/locations/print-schedule`, {
      params: { location_id: 'any', mode: 'week', start: '2026-12-28', format: 'pdf' },
    });
    expect(response.status()).toBe(403);
  });
});
