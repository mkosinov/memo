/**
 * cashboxes-create-and-archive.spec.ts — #850 US-2 (desktop project).
 *
 * «Администратор создаёт новую кассу с процентной либо фиксированной
 * комиссией и архивирует старую после изменения ставки, затем при
 * свободном имени восстанавливает её; исторические платежи и баланс
 * старой кассы сохраняются, а после восстановления она снова доступна
 * для новой оплаты» (spec User Scenarios 2).
 *
 * Covered:
 *  - create via the CashboxModal: a percent rule typed as «2,50» and a
 *    fixed rule typed as «30,00» — the form conversions land in the
 *    directory («2,50%» / «30,00 ₽») AND in the posting engine's ledger
 *    (100 ₽ @ 2,50% → +100,00/−2,50 → 97,50 ₽; 100 ₽ @ 30,00 ₽ fixed →
 *    +100,00/−30,00 → 70,00 ₽ — the spec's «Комиссия и единицы» numbers);
 *  - archiving removes the cashbox from the payment-form select while its
 *    history page stays reachable (the «Архив» filter, the archived badge);
 *  - restoring under a still-free name makes it selectable again.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { createTestRecordWithClient } from './fixtures/factories';
import { openRecordTab } from './helpers/anonymous-visits';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

const RUB = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** ru-RU money matcher robust to the NBSP/narrow-NBSP group separators. */
function rub(kopecks: number): RegExp {
  const raw = RUB.format(kopecks / 100);
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped.replace(/[\u00A0\u202F ]/g, '[\\u00A0\\u202F ]'));
}

interface CashboxRule {
  kind: 'percent' | 'fixed';
  /** Form input text: «2,50» for percent, «30,00» for fixed. */
  rate: string;
}

/** Create a cashbox through the real CashboxModal on the directory page. */
async function createCashboxViaModal(
  page: Page,
  name: string,
  rule: CashboxRule,
): Promise<void> {
  await page.getByRole('button', { name: '+ Создать кассу' }).click();
  await page.getByLabel('Название').fill(name);
  if (rule.kind === 'fixed') {
    await page.locator('[data-testid="cashbox-kind-fixed"]').check();
  }
  const rateLabel = rule.kind === 'percent' ? 'Ставка, %' : 'Сумма, ₽';
  await page.getByLabel(rateLabel).fill(rule.rate);
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  // Success toast + modal close — the row itself is asserted by the caller.
  await expect(page.locator('[role="status"]').first()).toContainText('Касса создана');
  await expect(page.getByLabel('Название')).toHaveCount(0);
}

/** Resolve a cashbox id by name via the admin list API (no search param). */
async function cashboxIdByName(request: any, name: string): Promise<string> {
  const resp = await request.get(`${BACKEND}/api/v1/cashboxes?per_page=100`);
  expect(resp.ok()).toBeTruthy();
  const { items } = (await resp.json()) as { items: Array<{ id: string; name: string }> };
  const found = items.find((c) => c.name === name);
  expect(found, `cashbox «${name}» must exist`).toBeTruthy();
  return found!.id;
}

/**
 * Add one payment through the record modal's inline payment form.
 * Returns the created payment id (from the POST response).
 */
async function payViaForm(
  page: Page,
  recordId: string,
  amount: number,
  cashboxName: string,
): Promise<string> {
  await openRecordTab(page, recordId);
  const post = page.waitForResponse(
    (r) => r.url().includes('/api/v1/payments') && r.request().method() === 'POST',
    { timeout: 20_000 },
  );
  await page.locator('[data-testid="btn-add-payment"]').click();
  const amountInput = page.locator('[data-testid="add-payment-amount"]');
  await expect(amountInput).toBeVisible();
  await amountInput.fill(String(amount));
  await page
    .locator('[data-testid="add-payment-cashbox"]')
    .selectOption({ label: cashboxName });
  await amountInput.press('Enter');
  const resp = await post;
  expect(resp.ok()).toBeTruthy();
  const payment = (await resp.json()) as { id: string };
  await expect(page.locator(`[data-testid="payment-${payment.id}"]`)).toBeVisible();
  return payment.id;
}

/** Open a cashbox history page by clicking its directory row «История» link. */
async function openHistory(page: Page, cashboxId: string, name: string): Promise<void> {
  await page.goto('/cashboxes');
  const row = page.locator(`[data-testid="cashbox-row-${cashboxId}"]`);
  await expect(row).toBeVisible();
  await row.locator(`[data-testid="cashbox-history-link-${cashboxId}"]`).click();
  await expect(page.locator('h1')).toContainText(`История кассы — ${name}`);
}

test.describe('#850 US-2 — create, archive, restore a cashbox', () => {
  test('percent (2,50%) and fixed (30,00 ₽) rules — form conversions reach the directory and the ledger', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const percentName = `Процентная ${Date.now()}`;
    const fixedName = `Фиксированная ${Date.now()}`;

    await page.goto('/cashboxes');
    await createCashboxViaModal(page, percentName, { kind: 'percent', rate: '2,50' });
    const percentRow = page.locator('tbody tr').filter({ hasText: percentName });
    await expect(percentRow).toContainText('2,50%');

    // Second create in the same session — the modal reopened from the toolbar.
    await createCashboxViaModal(page, fixedName, { kind: 'fixed', rate: '30,00' });
    const fixedRow = page.locator('tbody tr').filter({ hasText: fixedName });
    await expect(fixedRow).toContainText(rub(3000));

    // Conversion proof through the REAL posting engine: one 100 ₽ payment
    // per cashbox. 2,50% → receipt 10 000 kop + commission −250 kop;
    // fixed 30,00 ₽ → receipt 10 000 kop + commission −3 000 kop.
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    await payViaForm(page, recordId, 100, percentName);
    await payViaForm(page, recordId, 100, fixedName);

    const percentId = await cashboxIdByName(request, percentName);
    await openHistory(page, percentId, percentName);
    const percentRows = page.locator('[data-testid^="cashbox-operation-row-"]');
    await expect(percentRows).toHaveCount(2);
    await expect(percentRows.filter({ hasText: 'Поступление' })).toContainText(rub(10000));
    await expect(percentRows.filter({ hasText: 'Комиссия' })).toContainText(rub(-250));
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(9750),
    );

    const fixedId = await cashboxIdByName(request, fixedName);
    await openHistory(page, fixedId, fixedName);
    const fixedRows = page.locator('[data-testid^="cashbox-operation-row-"]');
    await expect(fixedRows).toHaveCount(2);
    await expect(fixedRows.filter({ hasText: 'Поступление' })).toContainText(rub(10000));
    await expect(fixedRows.filter({ hasText: 'Комиссия' })).toContainText(rub(-3000));
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(7000),
    );
  });

  test('archive → gone from the payment select, history stays reachable; restore → selectable again', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const name = `Архивная ${Date.now()}`;

    // Create through the modal (the US-2 path) and anchor the id.
    await page.goto('/cashboxes');
    await createCashboxViaModal(page, name, { kind: 'percent', rate: '5' });
    const id = await cashboxIdByName(request, name);

    // The fresh cashbox IS offered on the payment form.
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    await openRecordTab(page, recordId);
    await page.locator('[data-testid="btn-add-payment"]').click();
    const select = page.locator('[data-testid="add-payment-cashbox"]');
    await expect(select.locator('option', { hasText: name })).toHaveCount(1);

    // Archive it via the row ⋯ menu (no confirmation — a directory toggle).
    await page.goto('/cashboxes');
    const row = page.locator(`[data-testid="cashbox-row-${id}"]`);
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: `Действия — строка ${id}` }).click();
    await page
      .locator(`[data-testid="dropdown-${id}"]`)
      .getByRole('menuitem', { name: 'В архив' })
      .click();
    // The row leaves the default «Активные» view.
    await expect(row).toHaveCount(0);

    // The payment form no longer offers the archived cashbox.
    await openRecordTab(page, recordId);
    await page.locator('[data-testid="btn-add-payment"]').click();
    await expect(
      page.locator('[data-testid="add-payment-cashbox"] option', { hasText: name }),
    ).toHaveCount(0);

    // Its history STAYS reachable: «Архив» filter → archived badge → «История».
    await page.goto('/cashboxes');
    await page.locator('select[aria-label="Статус"]').selectOption('archived');
    const archivedRow = page.locator(`[data-testid="cashbox-row-${id}"]`);
    await expect(archivedRow).toBeVisible();
    await expect(archivedRow.locator('[data-testid="archived-badge"]')).toBeVisible();
    await archivedRow.locator(`[data-testid="cashbox-history-link-${id}"]`).click();
    await expect(page.locator('h1')).toContainText(`История кассы — ${name}`);
    await expect(page.getByText('Операций ещё не было')).toBeVisible();

    // Restore under the still-free name via the archived row's ⋯ menu.
    await page.goto('/cashboxes');
    await page.locator('select[aria-label="Статус"]').selectOption('archived');
    await archivedRow.getByRole('button', { name: `Действия — строка ${id}` }).click();
    await page
      .locator(`[data-testid="dropdown-${id}"]`)
      .getByRole('menuitem', { name: 'Восстановить' })
      .click();
    // The row leaves the «Архив» view (active again).
    await expect(archivedRow).toHaveCount(0);

    // The payment form offers it again.
    await openRecordTab(page, recordId);
    await page.locator('[data-testid="btn-add-payment"]').click();
    await expect(
      page.locator('[data-testid="add-payment-cashbox"] option', { hasText: name }),
    ).toHaveCount(1);
  });
});
