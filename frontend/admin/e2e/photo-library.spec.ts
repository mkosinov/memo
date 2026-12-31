import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures/test';
import { cleanup, createTestPhoto } from './fixtures/factories';

const root = { id: 'root', name: 'Медиатека' };
const folder = { id: 'work', name: 'Работы' };
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==',
  'base64',
);
const file = (id: string, name: string) => ({
  id,
  name,
  preview_url: `/api/v1/photo-library/files/${id}/preview`,
});

function htmlOrigin(route: Route) {
  return {
    'access-control-allow-origin': route.request().headers().origin,
    'access-control-allow-credentials': 'true',
  };
}

async function setupLibrary(page: Page) {
  const rootFile = file('root-photo', 'Корень.png');
  const nested = [file('nested-photo', 'Папка.png')];
  await page.route(/\/api\/v1\/photo-library\?/, async (route) => {
    const currentFolder = new URL(route.request().url()).searchParams.get('folder_id');
    const inFolder = currentFolder === folder.id;
    await route.fulfill({
      headers: htmlOrigin(route),
      json: {
        folder_id: inFolder ? folder.id : root.id,
        breadcrumbs: inFolder ? [root, folder] : [root],
        folders: inFolder ? [] : [folder],
        files: inFolder ? nested : [rootFile],
        has_more: false,
        writable: true,
        can_create_folder: true,
      },
    });
  });
  await page.route('**/api/v1/photo-library/files/*/preview', (route) => route.fulfill({
    contentType: 'image/png',
    body: png,
  }));
  return nested;
}

test('uploads to the opened folder, retries a failure and saves checked photos across folders', async ({ page }) => {
  const nested = await setupLibrary(page);
  const uploadKeys: string[] = [];
  let uploadAttempts = 0;
  await page.route('**/api/v1/photo-library/upload', async (route) => {
    const multipart = route.request().postData() ?? '';
    expect(multipart).toMatch(/name="folder_id"\r?\n\r?\nwork\r?\n/);
    const key = multipart.match(/name="operation_id"\r?\n\r?\n([^\r\n]+)/)?.[1];
    if (!key) throw new Error('В запросе загрузки отсутствует operation_id');
    uploadKeys.push(key);
    uploadAttempts++;
    if (uploadAttempts === 1) {
      await route.fulfill({
        status: 503,
        headers: htmlOrigin(route),
        json: { detail: { code: 'photo_upload_storage_error', message: 'Хранилище недоступно' } },
      });
      return;
    }
    const uploaded = file('uploaded-photo', 'Новая.png');
    nested.unshift(uploaded);
    await route.fulfill({ status: 201, headers: htmlOrigin(route), json: uploaded });
  });

  const submitted: Array<{ image_id: string; filename?: string }> = [];
  await page.route(/\/api\/v1\/photos(?:\?|$)/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const data = route.request().postDataJSON();
    submitted.push(data);
    await route.fulfill({
      status: 201,
      headers: htmlOrigin(route),
      json: {
        ...data,
        id: `photo-${data.image_id}`,
        filename: data.image_id,
        tags: [],
        client_name: null,
        created_at: '2026-12-31T12:00:00Z',
        updated_at: '2026-12-31T12:00:00Z',
      },
    });
  });

  await page.goto('/photos');
  await page.getByText('+ Добавить фото', { exact: true }).click();
  await page.getByRole('button', { name: 'Выбрать файл' }).click();
  const library = page.getByRole('dialog', { name: 'Медиатека' });
  await library.getByRole('checkbox', { name: 'Корень.png' }).check();
  await library.getByRole('button', { name: 'Работы', exact: true }).click();
  await expect(library.getByRole('navigation', { name: 'Текущий путь' })).toContainText('Работы');
  const fileChooser = page.waitForEvent('filechooser');
  await library.getByRole('button', { name: 'Загрузить файлы' }).click();
  await (await fileChooser).setFiles({ name: 'Новая.png', mimeType: 'image/png', buffer: png });
  await expect(library.getByText('Хранилище недоступно')).toBeVisible();

  await library.getByRole('navigation', { name: 'Текущий путь' }).getByRole('button', { name: 'Медиатека' }).click();
  await library.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(library.getByText('Загружен', { exact: true })).toBeVisible();
  expect(uploadKeys).toEqual([uploadKeys[0], uploadKeys[0]]);
  await expect(library.getByRole('checkbox', { name: 'Корень.png' })).toBeChecked();
  await expect(library.getByRole('checkbox', { name: 'Новая.png' })).toHaveCount(0);

  await library.getByRole('button', { name: 'Работы', exact: true }).click();
  await library.getByRole('checkbox', { name: 'Новая.png' }).check();
  await library.getByRole('button', { name: 'Выбрать (2)', exact: true }).click();
  await expect(library).toBeHidden();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect.poll(() => submitted.map((data) => data.image_id)).toEqual(['root-photo', 'uploaded-photo']);
  expect(submitted.every((data) => data.filename === undefined)).toBe(true);
});

test('editing one photo opens single selection and choosing in another folder replaces it', async ({ page, request }) => {
  const photo = await createTestPhoto(request);
  try {
    await setupLibrary(page);
    await page.goto(`/photos?q=${encodeURIComponent(photo.filename)}`);
    await page.getByTestId(`photo-row-${photo.id}`).click();
    await page.getByRole('button', { name: 'Выбрать файл' }).click();
    const library = page.getByRole('dialog', { name: 'Медиатека' });
    await library.getByRole('radio', { name: 'Корень.png' }).check();
    await library.getByRole('button', { name: 'Работы', exact: true }).click();
    await library.getByRole('radio', { name: 'Папка.png' }).check();
    await library.getByRole('button', { name: 'Выбрать (1)', exact: true }).click();
    const selection = page.getByRole('list', { name: 'Выбранные фото' });
    await expect(selection.getByText('Папка.png')).toBeVisible();
    await expect(selection.getByText('Корень.png')).toHaveCount(0);
  } finally {
    await cleanup(request, `/api/v1/photos/${photo.id}`);
  }
});
