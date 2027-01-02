import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { CASHBOX_CASH_ID, createTestActivity, createTestClient, createTestRecord } from './fixtures/factories';
import { sqliteExecWithRetry } from './fixtures/sqlite-exec';
import { resolveTestDbPath } from './lib/db-path';
import { resolveBackendUrl } from './lib/backend-url';
import { masterAuthStatePath } from './fixtures/auth-state';
import { seedId } from './fixtures/seed-ids';

const backend = resolveBackendUrl();
const registry = `${backend}/api/v1/certificates`;
const testDb = () => resolveTestDbPath({ shardId: process.env.SHARD_ID, testDbPath: process.env.TEST_DB_PATH });
const future = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

async function issue(request: APIRequestContext, number = 'Ab123Z') {
  const response = await request.post(registry, {
    data: { request_id: randomUUID(), number, nominal_rub: 5000, expires_at: future() },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as { id: string; number: string };
}

async function setupRecord(request: APIRequestContext, masterId?: string) {
  const client = await createTestClient(request);
  const activity = await createTestActivity(request, masterId ? { master_id: masterId } : {});
  const record = await createTestRecord(request, activity.id, client.id, {
    visits: [{ name: 'Гость', price: 2000, status: 'waiting' }],
  });
  return record.id as string;
}

async function debitInForm(page: Page) {
  await page.getByTestId('btn-add-payment').click();
  await page.getByTestId('add-payment-cashbox').selectOption({ label: 'Сертификат' });
  await page.getByLabel('Номер сертификата').fill('Ab123Z');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.getByLabel('Сумма списания, ₽')).toHaveValue('2000');
  await page.getByLabel('Сумма списания, ₽').fill('1500');
  await page.getByRole('button', { name: 'Списать', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Удалить оплату сертификатом' })).toBeVisible();
}

async function addCash(page: Page) {
  await page.getByTestId('btn-add-payment').click();
  const amount = page.getByTestId('add-payment-amount');
  await expect(amount).toHaveValue('500');
  await page.getByTestId('add-payment-cashbox').selectOption({ label: 'Наличные' });
  await amount.press('Enter');
  await expect(amount).not.toBeVisible();
}

test('admin-certificate-registry', async ({ page }) => {
  const certificate = { id: randomUUID() };
  sqliteExecWithRetry(`sqlite3 "${testDb()}" "INSERT INTO certificates
    (id, number, legacy_sale_id, nominal, balance, inscription, issued_at, expires_at)
    VALUES ('${certificate.id}', 'Ab123Z', '${randomUUID()}', 5000, 5000, '',
            '2025-01-01 00:00:00.000000', '2025-01-02 00:00:00.000000');
    INSERT INTO certificate_operations (certificate_id, kind, amount, balance_after, operation_at)
    VALUES ('${certificate.id}', 'issue', 5000, 5000, '2025-01-01 00:00:00.000000')"`);
  await page.goto('/certificates');
  await page.getByLabel('Номер сертификата').fill('ab123Z');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.getByText('Сертификат не найден')).toBeVisible();
  await page.getByLabel('Номер сертификата').fill('Ab123Z');
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Истёк', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Ab123Z', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/certificates/${certificate.id}$`));
  await expect(page.getByText(/^Выпуск ·/)).toBeVisible();
});

test('admin-certificate-manual-issue', async ({ page, request }) => {
  await issue(request);
  await page.goto('/certificates');
  await page.getByRole('button', { name: 'Выпустить сертификат' }).click();
  await page.getByLabel('Номер', { exact: true }).fill('Ab123Z');
  await page.getByLabel('Номинал, ₽').fill('3750');
  await page.getByLabel(/^Действует до/).fill(future().slice(0, 16));
  await page.getByRole('button', { name: 'Выпустить', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Этот номер уже занят' })).toBeVisible();
  await expect(page.getByLabel('Номинал, ₽')).toHaveValue('3750');
  await page.getByLabel('Номер', { exact: true }).fill('CD456E');
  await page.getByRole('button', { name: 'Выпустить', exact: true }).click();
  await page.getByRole('link', { name: 'CD456E', exact: true }).click();
  await expect(page.getByText(/^Выпуск · 3\s750 ₽$/)).toBeVisible();
});

test('admin-certificate-settings', async ({ page, request }) => {
  const offerId = randomUUID();
  sqliteExecWithRetry(`sqlite3 "${testDb()}" "INSERT INTO shop_offers (id, kind, price_kopecks, nominal_rub, published) VALUES ('${offerId}', 'certificate', 300000, 3750, false)"`);
  await page.goto('/certificates');
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const offer = page.getByRole('checkbox', { name: /3\s750 ₽/ });
  await expect(offer).toBeVisible();
  await expect(offer).not.toBeChecked();
  await page.getByLabel('Срок по умолчанию, дней').fill('90');

  const save = page.waitForResponse((response) =>
    response.url().endsWith('/certificates/settings') && response.request().method() === 'PATCH');
  const reload = page.waitForResponse((response) =>
    response.url().endsWith('/certificates/settings') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const saved = await save;
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const reloaded = await reload;
  expect(reloaded.ok(), await reloaded.text()).toBeTruthy();
  expect(await reloaded.json()).toMatchObject({ validity_days: 90 });

  const publish = page.waitForResponse((response) =>
    response.url().endsWith(`/certificates/settings/offers/${offerId}`) &&
    response.request().method() === 'PATCH');
  await offer.click();
  const published = await publish;
  expect(published.ok(), await published.text()).toBeTruthy();
  expect(await published.json()).toMatchObject({ id: offerId, published: true });
  await expect(offer).toBeChecked();
  const offers = await (await request.get(`${backend}/api/v1/public/shop/offers`)).json();
  expect(offers).toEqual(expect.arrayContaining([expect.objectContaining({
    details: expect.objectContaining({ validity_days: 90, nominal_rub: 3750 }),
  })]));
});

test('admin-certificate-split-payment', async ({ page, request }) => {
  await issue(request);
  const recordId = await setupRecord(request);
  await page.goto(`/records/${recordId}`);
  await debitInForm(page);
  await expect(page.getByText(/^Оплачено 1\s500 ₽ из 2\s000 ₽$/)).toBeVisible();
  await addCash(page);
  await expect(page.getByText(/^Оплачено 2\s000 ₽ из 2\s000 ₽$/)).toBeVisible();
});

test('admin-certificate-reversal', async ({ page, request }) => {
  const certificate = await issue(request);
  const recordId = await setupRecord(request);
  await page.goto(`/records/${recordId}`);
  await debitInForm(page);
  await addCash(page);
  await page.getByRole('button', { name: 'Удалить оплату сертификатом' }).click();
  await expect(page.getByRole('dialog')).toContainText('Денежная доплата останется проведённой');
  await page.getByRole('button', { name: 'Подтвердить возврат' }).click();
  await expect(page.getByText(/^Оплачено 500 ₽ из 2\s000 ₽$/)).toBeVisible();
  await page.goto(`/certificates/${certificate.id}`);
  await expect(page.getByText(/^Возврат · 1\s500 ₽$/)).toBeVisible();
});

test('admin-certificate-permissions', async ({ playwright, request }) => {
  const master = await playwright.request.newContext({ storageState: masterAuthStatePath() });
  try {
    expect((await master.get(registry)).status()).toBe(403);
    const recordId = await setupRecord(request, seedId('staff', 'last_name', 'Середа'));
    const certificate = await issue(request);
    const url = `${backend}/api/v1/records/${recordId}/certificate-payments`;
    const data = { request_id: randomUUID(), certificate_number: certificate.number, amount_rub: 1500 };
    expect((await master.post(url, { data })).status()).toBe(403);
    expect((await request.post(url, { data })).ok()).toBeTruthy();
    const history = await master.get(url);
    expect(history.ok()).toBeTruthy();
    const [row] = await history.json();
    expect(row.amount_rub).toBe(1500);
    expect(row).not.toHaveProperty('certificate_number');
    expect(row).not.toHaveProperty('certificate_id');
    expect((await master.post(`${backend}/api/v1/payments`, {
      data: { record_id: recordId, amount: 500, cashbox_id: CASHBOX_CASH_ID },
    })).status()).toBe(201);
  } finally {
    await master.dispose();
  }
});
