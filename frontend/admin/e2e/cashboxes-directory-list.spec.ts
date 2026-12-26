/**
 * cashboxes-directory-list.spec.ts — #850 US-1 (desktop project).
 *
 * «Администратор открывает "Справочники → Кассы", видит три встроенные
 * кассы, баланс и комиссию каждой; открывает историю, листает страницы
 * и видит остаток после каждой операции, а у пустой кассы — понятное
 * пустое состояние» (spec User Scenarios 1).
 *
 * Canonical seed state (#850): the three built-in cashboxes — Карта,
 * Наличные, Перевод (fixed UUIDs, 0% commission) — carry NO ledger rows,
 * so every balance reads «0,00 ₽» right after the per-test reset; the
 * ledger fills only through the API posting engine (each payment POST
 * writes receipt + commission rows).
 *
 * Covered:
 *  - the REAL menu path (sidebar «Справочники» → «Кассы») lands on the
 *    directory and the table lists the three built-ins in the server's
 *    name ASC order with «Без комиссии», «Активна» and «0,00 ₽»;
 *  - a fresh cashbox's history page renders the empty state
 *    («Операций ещё не было») and the zero balance header;
 *  - pagination: 12 same-amount receipts at DISTINCT created_at stamps
 *    (page 1 = 10 newest, page 2 = 2 oldest) and the page-2 running
 *    balance counts every earlier operation (2 000,00 ₽ / 1 000,00 ₽).
 */
import { test, expect } from './fixtures/test';
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import {
  createTestClient,
  createTestActivity,
  createTestRecord,
  CASHBOX_CARD_ID,
  CASHBOX_CASH_ID,
  CASHBOX_TRANSFER_ID,
} from './fixtures/factories';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

const RUB = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * ru-RU money matcher for toContainText: builds the exact Intl string in
 * the Node process, then relaxes every space-ish char to the NBSP/narrow
 * group (the #535 lesson — Chromium and Node may pick different Unicode
 * spaces for the ru-RU group separator).
 */
function rub(kopecks: number): RegExp {
  const raw = RUB.format(kopecks / 100);
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped.replace(/[\u00A0\u202F ]/g, '[\\u00A0\\u202F ]'));
}

async function createCashboxViaApi(
  request: any,
  name: string,
): Promise<{ id: string; name: string }> {
  const resp = await request.post(`${BACKEND}/api/v1/cashboxes`, {
    data: { name, commission_kind: 'percent', commission_basis_points: 0 },
  });
  expect(resp.ok()).toBeTruthy();
  return resp.json();
}

/** Open the cashbox directory through the sidebar collapsible (real path). */
async function openCashboxesViaMenu(page: import('@playwright/test').Page): Promise<void> {
  await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
  await page.locator('button[aria-label="Справочники"]').click();
  await page.locator('a[href="/cashboxes"]').click();
  await expect(page.locator('h1')).toHaveText('Управление кассами');
}

test.describe('#850 US-1 — cashboxes directory and history', () => {
  test('menu «Справочники → Кассы» lists the three built-ins with «Без комиссии» and balances', async ({
    page,
  }) => {
    await openCashboxesViaMenu(page);

    // The three built-ins render as rows (fixed UUIDs — factories constants).
    const nameCells = page.locator('tbody tr td:nth-child(1)');
    await expect(nameCells).toHaveText(['Карта', 'Наличные', 'Перевод']);

    // Every built-in is 0% («Без комиссии»), active, and — the canonical
    // seed carries no ledger rows — shows the empty «0,00 ₽» balance.
    for (const id of [CASHBOX_CARD_ID, CASHBOX_CASH_ID, CASHBOX_TRANSFER_ID]) {
      const row = page.locator(`[data-testid="cashbox-row-${id}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText('Без комиссии');
      await expect(row).toContainText('Активна');
      await expect(row).toContainText(rub(0));
    }
    // The balance column holds exactly the three zero balances in row order.
    await expect(page.locator('tbody tr td:nth-child(4)')).toHaveText([
      rub(0),
      rub(0),
      rub(0),
    ]);
  });

  test('a fresh cashbox opens a history page with the explainable empty state', async ({
    page,
    request,
  }) => {
    const fresh = await createCashboxViaApi(request, `Пустая касса ${Date.now()}`);

    await page.goto('/cashboxes');
    const row = page.locator(`[data-testid="cashbox-row-${fresh.id}"]`);
    await expect(row).toBeVisible();
    await row.locator(`[data-testid="cashbox-history-link-${fresh.id}"]`).click();

    // Header: the cashbox name, the zero balance — and the ledger answers
    // with its own empty state (no rows yet).
    await expect(page.locator('h1')).toContainText(`История кассы — ${fresh.name}`);
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(0),
    );
    await expect(page.getByText('Операций ещё не было')).toBeVisible();
    await expect(page.locator('[data-testid^="cashbox-operation-row-"]')).toHaveCount(0);
  });

  test('history pagination — the page-2 running balance counts every earlier operation', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const paged = await createCashboxViaApi(request, `Пагинация ${Date.now()}`);
    const client = await createTestClient(request);
    const activity = await createTestActivity(request);
    const record = await createTestRecord(request, activity.id, client.id);

    // 12 receipts of 1 000 ₽ each (0% commission → exactly one ledger row
    // per payment), at DISTINCT created_at stamps a minute apart — the
    // posted_at DESC order (and so the page split) stays deterministic.
    const baseMs = Date.now() - 13 * 60_000;
    for (let i = 0; i < 12; i++) {
      const resp = await request.post(`${BACKEND}/api/v1/payments`, {
        data: {
          record_id: record.id,
          amount: 1000,
          cashbox_id: paged.id,
          created_at: new Date(baseMs + i * 60_000).toISOString(),
        },
      });
      expect(resp.ok()).toBeTruthy();
    }

    await page.goto('/cashboxes');
    const row = page.locator(`[data-testid="cashbox-row-${paged.id}"]`);
    await expect(row).toBeVisible();
    await row.locator(`[data-testid="cashbox-history-link-${paged.id}"]`).click();

    const rows = page.locator('[data-testid^="cashbox-operation-row-"]');
    await expect(page.getByText('12 всего')).toBeVisible();

    // Page 1: the ten NEWEST rows, each +1 000,00 ₽ (receipt only — 0%
    // commission never mints a commission row).
    await expect(rows).toHaveCount(10);
    await expect(rows.first()).toContainText(rub(100000));

    // Page 2: the two OLDEST rows. The running balance must include every
    // earlier operation: the first page-2 row (11th of 12) sits after one
    // earlier receipt → 2 000,00 ₽; the last row (the oldest) → 1 000,00 ₽.
    await page.getByRole('button', { name: '2', exact: true }).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Поступление');
    await expect(rows.first()).toContainText(rub(100000));
    await expect(rows.first()).toContainText(rub(200000));
    await expect(rows.last()).toContainText(rub(100000));

    // The header shows the whole-ledger balance (12 × 1 000 ₽).
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(1200000),
    );
  });
});
