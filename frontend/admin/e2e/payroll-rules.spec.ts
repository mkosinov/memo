import { test, expect } from './fixtures/test';
import { resolveBackendUrl } from './lib/backend-url';
import { createTestClient, createTestActivity, createTestRecord } from './fixtures/factories';
import type { Page } from '@playwright/test';

const backend = resolveBackendUrl();

async function openRules(page: Page) {
  await page.goto('/payroll/rules');
  await expect(page.getByRole('heading', { name: 'Правила расчёта' })).toBeVisible();
}

async function startRule(page: Page, name: string) {
  await page.getByRole('button', { name: 'Создать правило' }).click();
  const dialog = page.getByTestId('modal-container');
  await dialog.getByLabel('Название').fill(name);
  await dialog.getByLabel('Действует с').fill('2027-01-01');
  await dialog.getByText('Стандартная ставка').locator('..').getByRole('combobox').selectOption('percent');
  await dialog.getByText('Стандартная ставка').locator('..').getByRole('textbox').fill('20');
  return dialog;
}

test('payroll-rule-versions: publish and reopen history from finance menu', async ({ page }) => {
  await page.goto('/schedule');
  await page.getByRole('button', { name: 'Финансы' }).click();
  await page.getByText('Расчёт зарплат', { exact: true }).click();
  await page.locator('a[href="/payroll/rules"]').click();
  const dialog = await startRule(page, 'Версии');
  await dialog.getByRole('button', { name: 'Опубликовать' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Версии', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Действия — строка/ }).first().click();
  await page.getByRole('menuitem', { name: 'История' }).click();
  await page.getByRole('button', { name: /2027-01-01 · Версии/ }).click();
  await expect(page.getByText('Опубликованная версия')).toBeVisible();
});

test('payroll-rule-visit-base: save tariff and service rates and update visit base', async ({ page, request }) => {
  await openRules(page);
  const dialog = await startRule(page, 'Стоимость визита');
  const services = await (await request.get(backend + '/api/v1/services')).json();
  const service = services.items.find((s: { tariffs: unknown[] }) => s.tariffs.length > 0);
  expect(service).toBeTruthy();
  await dialog.getByText('Исключения по услугам').locator('..').getByRole('combobox').selectOption(service.id);
  await dialog.getByText('Исключения по услугам').locator('..').getByRole('button', { name: 'Добавить' }).click();
  await dialog.getByText('Процент по тарифам').locator('..').getByRole('combobox').selectOption(service.tariffs[0].id);
  await dialog.getByText('Процент по тарифам').locator('..').getByRole('button', { name: 'Добавить' }).click();
  await dialog.getByRole('button', { name: 'Опубликовать' }).click();
  await expect(dialog).toHaveCount(0);
  const client = await createTestClient(request);
  const activity = await createTestActivity(request);
  const record = await createTestRecord(request, activity.id, client.id);
  const visit = record.visits[0];
  const response = await request.patch(backend + '/api/v1/visits/' + visit.id, { data: { price: 1500, custom_price: 0 } });
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toMatchObject({ price: 1500, custom_price: 0 });
});

test('payroll-rule-thresholds-and-royalty: publish both grids and author percentage', async ({ page, request }) => {
  await openRules(page);
  const dialog = await startRule(page, 'Минималка');
  for (const label of ['Дневная минималка', 'Дальние локации']) {
    const grid = dialog.getByText(label, { exact: true }).locator('..');
    await grid.getByRole('button', { name: 'Добавить порог' }).click();
    await grid.getByLabel('Сумма в рублях').nth(1).fill('500');
  }
  await dialog.getByLabel('Процент автору').fill('10,50');
  await dialog.getByRole('button', { name: 'Опубликовать' }).click();
  await expect(dialog).toHaveCount(0);
  const rows = await (await request.get(backend + '/api/v1/payroll/rules')).json();
  const rule = rows.find((r: { name: string }) => r.name === 'Минималка');
  expect(rule.published.rules).toMatchObject({ author_basis_points: 1050,
    ordinary: [{ count: 1, amount_kopecks: 0 }, { count: 2, amount_kopecks: 50000 }],
    remote: [{ count: 1, amount_kopecks: 0 }, { count: 2, amount_kopecks: 50000 }] });
});
