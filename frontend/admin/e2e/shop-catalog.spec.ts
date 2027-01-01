import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures/test';
import { createTestLocation } from './fixtures/factories';
import { resolveBackendUrl } from './lib/backend-url';

const backend = resolveBackendUrl();
const offers = `${backend}/api/v1/shop/offers`;

test('painting_publish and painting_move_and_hide', async ({ page, request }) => {
  const studio = await createTestLocation(request, { kind: 'studio', is_public: true });
  const nextStudio = await createTestLocation(request, { kind: 'studio', is_public: true });
  const library = `${backend}/api/v1/photo-library`;
  const folder = await (await request.get(`${library}?purpose=painting`)).json();
  const upload = await request.post(`${library}/upload`, { multipart: {
    purpose: 'painting', folder_id: folder.folder_id, operation_id: randomUUID(),
    file: { name: 'Картина.jpg', mimeType: 'image/jpeg', buffer: readFileSync(path.resolve(__dirname, '../public/images/card-watercolor.jpg')) },
  } });
  expect(upload.status(), await upload.text()).toBe(201);

  await page.goto('/shop');
  await page.getByRole('button', { name: 'Создать предложение' }).click();
  await page.getByLabel('Название').fill('Картина для витрины');
  await page.getByLabel('Материалы').fill('Акрил');
  await page.getByLabel('Цена, ₽').fill('4500');
  await page.getByLabel('Ширина, см').fill('40,5');
  await page.getByLabel('Высота, см').fill('30');
  await page.getByLabel('Студия').selectOption(studio.id);
  await page.getByRole('button', { name: 'Добавить фото' }).click();
  await page.getByRole('checkbox', { name: 'Картина.jpg' }).check();
  await page.getByRole('button', { name: 'Выбрать (1)', exact: true }).click();
  const create = page.waitForResponse((response) =>
    response.url() === offers && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const created = await create;
  expect(created.status(), await created.text()).toBe(201);
  const { id } = await created.json();
  await expect(page.getByRole('button', { name: 'Закрыть', exact: true })).toHaveCount(0);

  async function checkCatalog(expectedStudio: string | null) {
    const response = await request.get(`${backend}/api/v1/public/shop/paintings`);
    expect(response.ok(), await response.text()).toBeTruthy();
    const item = (await response.json()).items.find((offer: { id: string }) => offer.id === id);
    if (expectedStudio) expect(item.details.studio.id).toBe(expectedStudio);
    else expect(item).toBeUndefined();
  }

  async function submit(name: string) {
    const response = page.waitForResponse((result) =>
      result.url() === `${offers}/${id}` && result.request().method() === 'PATCH');
    await page.getByRole('button', { name, exact: true }).click();
    const result = await response;
    expect(result.ok(), await result.text()).toBeTruthy();
    await expect(page.getByRole('button', { name: 'Закрыть', exact: true })).toHaveCount(0);
  }

  const open = () => page.getByRole('button', { name: 'Картина для витрины', exact: true }).click();
  await checkCatalog(null);
  await open();
  await submit('Опубликовать');
  await checkCatalog(studio.id);
  await open();
  await page.getByLabel('Студия').selectOption(nextStudio.id);
  await submit('Сохранить');
  await checkCatalog(nextStudio.id);
  await open();
  await submit('Скрыть');
  await checkCatalog(null);
});

test('certificate_offer_edit and catalog_conflict', async ({ page, request }) => {
  let releaseInitialList!: () => void;
  const initialListHeld = new Promise<void>((resolve) => { releaseInitialList = resolve; });
  let markInitialListRead!: () => void;
  const initialListRead = new Promise<void>((resolve) => { markInitialListRead = resolve; });
  let firstList = true;
  await page.route(/\/api\/v1\/shop\/offers\?/, async (route) => {
    if (!firstList || route.request().method() !== 'GET') return route.fallback();
    firstList = false;
    const stale = await route.fetch();
    markInitialListRead();
    await initialListHeld;
    await route.fulfill({ response: stale });
  });

  await page.goto('/shop');
  await initialListRead;
  let offer;
  try {
    await page.getByRole('button', { name: 'Создать предложение' }).click();
    await page.getByLabel('Тип товара').selectOption('certificate');
    await page.getByLabel('Цена, ₽').fill('2800');
    await page.getByLabel('Номинал, ₽').fill('3000');
    const save = page.waitForResponse((response) =>
      response.url() === offers && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    const created = await save;
    expect(created.status(), await created.text()).toBe(201);
    offer = await created.json();
    await expect(page.getByRole('button', { name: 'Закрыть', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Сертификат 3000 ₽' })).toBeVisible();
  } finally {
    releaseInitialList();
  }

  await page.getByRole('button', { name: 'Сертификат 3000 ₽' }).click();
  await page.getByLabel('Цена, ₽').fill('2700');
  const remote = await request.patch(`${offers}/${offer.id}`, {
    data: { expected_revision: offer.revision, published: true },
  });
  expect(remote.ok(), await remote.text()).toBeTruthy();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Товар уже изменён' })).toBeVisible();
  await expect(page.getByLabel('Цена, ₽')).toHaveValue('2700');
  await page.getByRole('button', { name: 'Загрузить актуальные данные' }).click();
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Цена, ₽')).toHaveValue('2700');

  const patch = page.waitForResponse((response) =>
    response.url() === `${offers}/${offer.id}` && response.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const result = await patch;
  expect(result.ok(), await result.text()).toBeTruthy();
  const published = await (await request.get(`${backend}/api/v1/public/shop/offers`)).json();
  expect(published).toEqual(expect.arrayContaining([expect.objectContaining({ id: offer.id, price_rub: 2700 })]));
});
