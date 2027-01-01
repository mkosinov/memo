import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { resolveBackendUrl } from './lib/backend-url';

async function openPrintDialog(page: Page, date = '2026-12-30', view = 'week') {
  await page.goto(`/schedule?view=${view}&date=${date}`);
  await expect(page.getByTestId('topbar')).toBeVisible();
  const panel = page.getByTestId('right-panel');
  if (!(await panel.isVisible())) await page.getByTestId('stamp-toggle').click();
  const week = panel.getByRole('button', { name: 'Неделя', exact: true });
  await expect(week).toBeVisible();
  if (await week.getAttribute('aria-expanded') === 'false') await week.click();
  await panel.getByRole('button', { name: 'Печать расписания' }).click();
  const dialog = page.getByRole('dialog', { name: 'Печать расписания' });
  const studios = dialog.getByLabel('Локация');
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

test('saves an uploaded print template from the fullscreen location editor', async ({ page, request }) => {
  const backend = resolveBackendUrl();
  const response = await request.get(`${backend}/api/v1/locations/all`);
  expect(response.ok()).toBeTruthy();
  const locations: Array<{ id: string; title: string; kind: string; is_public: boolean }> = await response.json();
  const studio = locations.find((location) => location.kind === 'studio' && location.is_public);
  expect(studio).toBeDefined();
  const locationUrl = `${backend}/api/v1/locations/${studio!.id}`;
  try {
    await page.goto('/locations');
    await page.getByText(studio!.title, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Выбрать изображение', exact: true }).click();
    const library = page.getByRole('dialog', { name: 'Медиатека' });
    const file = 'print-schedule-e2e-a4.jpg';
    const background = await readFile(resolve(__dirname, '../../../backend/src/services/print_schedule_assets/background.jpg'));
    const chooser = page.waitForEvent('filechooser');
    await library.getByRole('button', { name: 'Загрузить файлы' }).click();
    await (await chooser).setFiles({ name: file, mimeType: 'image/jpeg', buffer: background });
    await library.getByRole('radio', { name: file }).check();
    await library.getByRole('button', { name: 'Выбрать (1)', exact: true }).click();

    const editor = page.getByRole('dialog', { name: 'Печатный макет расписания' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Переместить область' }).press('ArrowRight');
    await editor.getByRole('button', { name: 'Готово' }).click();
    await expect(editor).toBeHidden();

    const saving = page.waitForResponse((response) =>
      response.url() === locationUrl && response.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    const saved = await saving;
    expect(saved.ok()).toBeTruthy();
    const persisted = await request.get(locationUrl);
    const location = await persisted.json();
    expect(location.print_template_image_id).toBeTruthy();
    expect(location.print_template_layout.day_x).toBeCloseTo(15.5);
  } finally {
    await request.delete(`${locationUrl}/print-template`);
  }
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
