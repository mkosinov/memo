/**
 * cashbox-payment-correction.spec.ts — #850 US-4 (desktop project).
 *
 * «Администратор исправляет сумму/кассу или удаляет платёж; баланс
 * изменяется обратными операциями, история сохраняется, статус оплаты
 * записи остаётся корректным» (spec User Scenarios 4).
 *
 * Every step asserts against the REAL rendered ledger (the history page)
 * and the record's payment summary («К оплате») — no API-only checks:
 *  - a 3 500 ₽ payment via «Карта» mints a «Поступление» row with the
 *    sold service snapshot and the «К записи» link;
 *  - an amount edit (3 500 → 1 000) appends «Отмена поступления» −3 500,00 ₽
 *    plus a fresh «Поступление» 1 000,00 ₽ — history keeps ALL rows;
 *  - a cashbox switch empties «Карта» (reversal) and fills «Наличные»;
 *  - deleting the payment (deferred contract) reverses the last receipt —
 *    the ledger only grows, the record returns to «Не оплачено» money.
 *
 * Row-set assertions (filters by badge/amount) instead of exact row order:
 * same-second postings tie-break by id DESC, which is not test-stable.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import {
  createTestRecordWithClient,
  CASHBOX_CARD_ID,
  CASHBOX_CASH_ID,
} from './fixtures/factories';
import { queryDBRow } from './fixtures/db-query';
import { openRecordTab } from './helpers/anonymous-visits';
import { withUndoWindow } from './fixtures/helpers';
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

/** The sold service title of a record (record → activity → service). */
function recordServiceTitle(recordId: string): string {
  const row = queryDBRow(
    `SELECT s.title AS t FROM records r
     JOIN activities a ON r.activity_id = a.id
     JOIN services s ON a.service_id = s.id
     WHERE r.id = '${recordId}'`,
  );
  expect(row, `record ${recordId} must link to a service`).toBeTruthy();
  return String(row!.t);
}

/** Add a payment via the record modal's inline form (cashbox picked by label). */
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

/** Open the cashbox history page directly (the ledger for assertions). */
async function openHistory(page: Page, cashboxId: string, name: string): Promise<void> {
  await page.goto(`/cashboxes/${cashboxId}`);
  await expect(page.locator('h1')).toContainText(`История кассы — ${name}`);
}

/**
 * Assert the record's «К оплате» (remaining) figure in the open modal.
 * The summary renders INTEGERS (`toLocaleString('ru-RU')` — no decimals,
 * unlike the ledger's two-decimal money). Anchored to the «К оплате: …»
 * block: a bare substring like «0 ₽» would also match the
 * «Стоимость: 3 500 ₽» span, and when remaining == total both spans read
 * alike — so the block, not the text alone, is the anchor.
 */
async function expectRemaining(page: Page, rubles: number): Promise<void> {
  const escaped = rubles
    .toLocaleString('ru-RU')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[\u00A0\u202F ]/g, '[\\u00A0\\u202F ]');
  const block = page
    .locator('[data-testid="record-summary"] div')
    .filter({ hasText: /^К оплате:/ });
  await expect(block.locator('span').nth(1)).toContainText(
    new RegExp(`${escaped} \u20BD`),
  );
}

/** Receipt rows in a ledger (badge testid — «Отмена поступления» shares the word). */
function receiptRows(page: Page): ReturnType<Page['locator']> {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-payment"]') });
}

/** Reversal rows (the negated original posting). */
function reversalRows(page: Page): ReturnType<Page['locator']> {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-reversal"]') });
}

/** Commission rows. */
function commissionRows(page: Page): ReturnType<Page['locator']> {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-commission"]') });
}

test.describe('#850 US-4 — payment corrections keep the ledger complete', () => {
  test('a new payment posts a receipt with the service snapshot and the record link', async ({
    page,
    request,
  }) => {
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    const serviceTitle = recordServiceTitle(recordId);
    await payViaForm(page, recordId, 3500, 'Карта');

    // The record is fully paid now.
    await expectRemaining(page, 0);

    // The ledger: one receipt row — the service name in the snapshot and
    // the «К записи» link pointing at the record.
    await openHistory(page, CASHBOX_CARD_ID, 'Карта');
    const receipts = receiptRows(page);
    await expect(receipts).toHaveCount(1);
    await expect(receipts).toContainText(rub(350000));
    await expect(receipts).toContainText(serviceTitle);
    await expect(page.locator('[data-testid="operation-payment-link"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(350000),
    );
  });

  test('amount edit appends a reversal and a fresh receipt — history keeps every row', async ({
    page,
    request,
  }) => {
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    const paymentId = await payViaForm(page, recordId, 3500, 'Карта');

    // Fix the amount to 1 000 ₽ on the saved row (inline amount cell).
    await openRecordTab(page, recordId);
    const row = page.locator(`[data-testid="payment-${paymentId}"]`);
    const patch = page.waitForResponse(
      (r) =>
        r.url().includes(`/api/v1/payments/${paymentId}`) &&
        ['PATCH', 'PUT'].includes(r.request().method()),
      { timeout: 20_000 },
    );
    const amountInput = row.locator('input[type="number"]');
    await amountInput.fill('1000');
    await amountInput.press('Enter');
    const resp = await patch;
    expect(resp.ok()).toBeTruthy();

    // The record shows the corrected remaining cost (3 500 − 1 000).
    await expectRemaining(page, 2500);

    // The ledger grew, nothing was rewritten: the original receipt, its
    // reversal and the new 1 000 ₽ receipt all stay visible; the header
    // balance follows the live amount.
    await openHistory(page, CASHBOX_CARD_ID, 'Карта');
    await expect(page.locator('[data-testid^="cashbox-operation-row-"]')).toHaveCount(3);
    await expect(reversalRows(page)).toHaveCount(1);
    await expect(reversalRows(page)).toContainText(rub(-350000));
    await expect(receiptRows(page)).toHaveCount(2);
    await expect(receiptRows(page).filter({ hasText: rub(350000) })).toHaveCount(1);
    await expect(receiptRows(page).filter({ hasText: rub(100000) })).toHaveCount(1);
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(100000),
    );
  });

  test('switching the cashbox empties the old one and fills the new one', async ({
    page,
    request,
  }) => {
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    const paymentId = await payViaForm(page, recordId, 3500, 'Карта');

    // Re-point the saved payment to «Наличные» via the row's cashbox select.
    await openRecordTab(page, recordId);
    const patch = page.waitForResponse(
      (r) =>
        r.url().includes(`/api/v1/payments/${paymentId}`) &&
        ['PATCH', 'PUT'].includes(r.request().method()),
      { timeout: 20_000 },
    );
    await page
      .locator(`[data-testid="payment-${paymentId}"] [data-testid="payment-cashbox-select"]`)
      .selectOption({ label: 'Наличные' });
    const resp = await patch;
    expect(resp.ok()).toBeTruthy();

    // «Карта» keeps the history: the receipt AND its reversal, zero balance.
    await openHistory(page, CASHBOX_CARD_ID, 'Карта');
    await expect(page.locator('[data-testid^="cashbox-operation-row-"]')).toHaveCount(2);
    await expect(receiptRows(page)).toHaveCount(1);
    await expect(receiptRows(page)).toContainText(rub(350000));
    await expect(reversalRows(page)).toHaveCount(1);
    await expect(reversalRows(page)).toContainText(rub(-350000));
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(0),
    );

    // «Наличные» received the re-pointed receipt.
    await openHistory(page, CASHBOX_CASH_ID, 'Наличные');
    const cashReceipts = receiptRows(page);
    await expect(cashReceipts).toHaveCount(1);
    await expect(cashReceipts).toContainText(rub(350000));
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(350000),
    );

    // The record payment status did not move: still fully paid.
    await openRecordTab(page, recordId);
    await expectRemaining(page, 0);
  });

  test('deleting the payment reverses the receipt — the record turns unpaid again', async ({
    page,
    request,
  }) => {
    const client = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
    const payment = await (await request.post(`${BACKEND}/api/v1/payments`, {
      data: { record_id: client.recordId, amount: 3500, cashbox_id: CASHBOX_CARD_ID },
    })).json();

    await openRecordTab(page, client.recordId);
    const row = page.locator(`[data-testid="payment-${payment.id}"]`);
    await expect(row).toBeVisible();

    // Deferred delete: the row disappears optimistically under the undo
    // toast; the real DELETE fires when the window expires (the #243
    // contract — expire it instantly under the paused page clock).
    const commitDelete = page.waitForResponse(
      (r) =>
        r.url().includes(`/api/v1/payments/${payment.id}`) &&
        r.request().method() === 'DELETE' &&
        r.request().postData() !== null,
      { timeout: 30_000 },
    );
    await withUndoWindow(page, async () => {
      await row.locator(`[data-testid="payment-${payment.id}-delete"]`).click();
      await expect(row).not.toBeVisible({ timeout: 10_000 });
      const toast = page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: 'Удалено. Отменить' });
      await expect(toast).toBeVisible();
    });
    const commit = await commitDelete;
    expect([200, 204]).toContain(commit.status());

    // The record is unpaid again: no payment rows, «К оплате» back at 3 500 ₽.
    await expect(page.locator('[data-testid="payment-list-empty"]')).toBeVisible();
    await expectRemaining(page, 3500);

    // The ledger only grows: receipt + its reversal, zero balance.
    await openHistory(page, CASHBOX_CARD_ID, 'Карта');
    await expect(page.locator('[data-testid^="cashbox-operation-row-"]')).toHaveCount(2);
    await expect(receiptRows(page)).toHaveCount(1);
    await expect(receiptRows(page)).toContainText(rub(350000));
    await expect(reversalRows(page)).toHaveCount(1);
    await expect(reversalRows(page)).toContainText(rub(-350000));
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(0),
    );
  });
});
