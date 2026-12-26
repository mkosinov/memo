/**
 * cashbox-manual-operations.spec.ts — #850 US-5 (desktop project).
 *
 * «Администратор фиксирует начальный остаток, снятие или корректировку
 * с причиной и видит новый баланс; мастер не получает доступа к этим
 * данным» (spec User Scenarios 5).
 *
 * The admin test runs the spec's canonical sequence on a NEW 10% cashbox:
 *   «Начальный остаток» 500 ₽ → payment 100 ₽ (590 ₽ = 500 + 100 − 10
 *   commission) → «Снять» 90 ₽ (500 ₽) → «Сверить остаток» 450 ₽;
 * every submission passes its own confirmation dialog (cashbox name,
 * balance before → after, reason). The master test pins the NO-access
 * side: 403 on the ledger list/operations API (with the contrast 200 on
 * the payment-form's /active list) and the «Нет доступа» screen on both
 * deep-linked pages.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import {
  createTestRecordWithClient,
  CASHBOX_CASH_ID,
} from './fixtures/factories';
import { openRecordTab } from './helpers/anonymous-visits';
import { useMasterSession } from './fixtures/master-session';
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

/** A 10% percent cashbox created straight through the API (focus: manual ops). */
async function createTenPercentCashbox(request: any, name: string): Promise<string> {
  const resp = await request.post(`${BACKEND}/api/v1/cashboxes`, {
    data: { name, commission_kind: 'percent', commission_basis_points: 1000 },
  });
  expect(resp.ok()).toBeTruthy();
  const cashbox = (await resp.json()) as { id: string };
  return cashbox.id;
}

interface ManualOpStep {
  kind: 'initial' | 'withdraw' | 'reconcile';
  amount: string;
  /** Expected confirmation-dialog figures (kopecks). */
  before: number;
  after: number;
  /** Expected header balance after the posting (kopecks). */
  balanceAfter: number;
}

/**
 * One manual operation through the layered forms: header button → form
 * modal (amount; the reason stays prefilled/typed) → «Продолжить» → the
 * confirmation dialog asserts name + before → after + reason →
 * «Подтвердить» → toast + refreshed header balance.
 */
async function runManualOp(
  page: Page,
  cashboxName: string,
  step: ManualOpStep,
  reason: string,
): Promise<void> {
  const buttonTestId = {
    initial: 'cashbox-op-initial-btn',
    reconcile: 'cashbox-op-reconcile-btn',
    withdraw: 'cashbox-op-withdraw-btn',
  }[step.kind];

  await page.locator(`[data-testid="${buttonTestId}"]`).click();

  // Form modal: amount + reason (the reason prefill for «Начальный остаток»).
  await expect(page.locator('[data-testid="cashbox-op-form-dialog"]')).toBeVisible();
  const reasonInput = page.locator('[data-testid="cashbox-op-reason-input"]');
  if (step.kind === 'initial') {
    await expect(reasonInput).toHaveValue('Начальный остаток');
  }
  if (step.kind === 'reconcile') {
    // The reconciliation shows the current balance and the computed
    // difference BEFORE posting.
    await expect(
      page.locator('[data-testid="cashbox-op-current-balance"]'),
    ).toContainText(rub(step.before));
    await page.locator('[data-testid="cashbox-op-amount-input"]').fill(step.amount);
    await expect(page.locator('[data-testid="cashbox-op-difference"]')).toContainText(
      rub((step.after - step.before)),
    );
  } else {
    await page.locator('[data-testid="cashbox-op-amount-input"]').fill(step.amount);
  }
  if (reason !== 'Начальный остаток' || step.kind !== 'initial') {
    await reasonInput.fill(reason);
  }
  await page.locator('[data-testid="cashbox-op-form-submit"]').click();

  // Confirmation dialog: cashbox name, before → after, reason.
  const confirm = page.locator('[data-testid="cashbox-confirm-dialog"]');
  await expect(confirm).toBeVisible();
  await expect(confirm.locator('[data-testid="cashbox-confirm-name"]')).toHaveText(
    cashboxName,
  );
  await expect(confirm.locator('[data-testid="cashbox-confirm-before"]')).toContainText(
    rub(step.before),
  );
  await expect(confirm.locator('[data-testid="cashbox-confirm-after"]')).toContainText(
    rub(step.after),
  );
  await expect(confirm.locator('[data-testid="cashbox-confirm-reason"]')).toHaveText(
    reason,
  );
  await confirm.locator('[data-testid="cashbox-confirm-submit"]').click();

  // Success: the toast + both dialogs closed + the header balance moved.
  await expect(page.locator('[role="status"]').first()).toContainText('Операция проведена');
  await expect(confirm).toHaveCount(0);
  await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
    rub(step.balanceAfter),
  );
}

/** Receipt rows in the ledger (badge-based — see cashbox-payment-correction). */
function receiptRows(page: Page) {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-payment"]') });
}
function commissionRows(page: Page) {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-commission"]') });
}
function manualRows(page: Page, badgeText: string) {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ hasText: badgeText });
}

test.describe('#850 US-5 — manual operations, master has no access', () => {
  test('admin runs 500 → 590 → 500 → 450 ₽ with confirmations on every step', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const name = `Ручная ${Date.now()}`;
    const cashboxId = await createTenPercentCashbox(request, name);
    const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);

    await page.goto('/cashboxes');
    const row = page.locator(`[data-testid="cashbox-row-${cashboxId}"]`);
    await expect(row).toBeVisible();
    await row.locator(`[data-testid="cashbox-history-link-${cashboxId}"]`).click();
    await expect(page.locator('h1')).toContainText(`История кассы — ${name}`);

    // Step 1: «Начальный остаток» → 500,00 ₽ (reason prefilled by the form).
    await runManualOp(
      page,
      name,
      { kind: 'initial', amount: '500', before: 0, after: 50000, balanceAfter: 50000 },
      'Начальный остаток',
    );
    const rows = page.locator('[data-testid^="cashbox-operation-row-"]');
    await expect(rows).toHaveCount(1);
    await expect(manualRows(page, 'Начальный остаток')).toContainText(rub(50000));

    // Step 2: a 100 ₽ payment on THIS cashbox via the record's payment
    // form; 10% commission → the ledger lands at 590,00 ₽.
    await openRecordTab(page, recordId);
    const post = page.waitForResponse(
      (r) => r.url().includes('/api/v1/payments') && r.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await page.locator('[data-testid="btn-add-payment"]').click();
    const amountInput = page.locator('[data-testid="add-payment-amount"]');
    await expect(amountInput).toBeVisible();
    await amountInput.fill('100');
    await page
      .locator('[data-testid="add-payment-cashbox"]')
      .selectOption({ label: name });
    await amountInput.press('Enter');
    const resp = await post;
    expect(resp.ok()).toBeTruthy();

    await page.goto(`/cashboxes/${cashboxId}`);
    await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
      rub(59000),
    );
    await expect(receiptRows(page)).toContainText(rub(10000));
    await expect(commissionRows(page)).toContainText(rub(-1000));

    // Step 3: «Снять» 90 ₽ → 500,00 ₽.
    await runManualOp(
      page,
      name,
      { kind: 'withdraw', amount: '90', before: 59000, after: 50000, balanceAfter: 50000 },
      'Инкассация',
    );
    await expect(manualRows(page, 'Снятие')).toContainText(rub(-9000));

    // Step 4: «Сверить остаток» to 450,00 ₽ → 450,00 ₽ (difference −50,00 ₽).
    await runManualOp(
      page,
      name,
      { kind: 'reconcile', amount: '450', before: 50000, after: 45000, balanceAfter: 45000 },
      'Ревизия',
    );
    await expect(manualRows(page, 'Корректировка')).toContainText(rub(-5000));
    // 5 ledger rows: initial + the payment's receipt/commission pair (the
    // 10% rule) + withdrawal + reconciliation.
    await expect(rows).toHaveCount(5);
  });

  test.describe('master: no directory, no history, no manual operations', () => {
    useMasterSession();

    test('API answers 403 (the /active payment list stays readable), UI deep-links answer «Нет доступа»', async ({
      page,
      request,
    }) => {
      // The full directory list and the ledger are admin-only.
      const list = await request.get(`${BACKEND}/api/v1/cashboxes`);
      expect(list.status()).toBe(403);
      const operations = await request.get(
        `${BACKEND}/api/v1/cashboxes/${CASHBOX_CASH_ID}/operations`,
      );
      expect(operations.status()).toBe(403);

      // A manual withdrawal POST: the permission gate fires (proper
      // same-origin metadata — the 403 is the ROLE, not CSRF).
      const withdraw = await request.post(
        `${BACKEND}/api/v1/cashboxes/${CASHBOX_CASH_ID}/operations`,
        {
          headers: { Origin: BACKEND, 'Sec-Fetch-Site': 'same-origin' },
          data: {
            kind: 'withdrawal',
            operation_id: crypto.randomUUID(),
            amount_kopecks: 100,
            reason: 'мастер не должен уметь',
          },
        },
      );
      expect(withdraw.status()).toBe(403);

      // Contrast: the ACTIVE list feeds the master's payment form — 200.
      const active = await request.get(`${BACKEND}/api/v1/cashboxes/active`);
      expect(active.ok()).toBeTruthy();

      // UI: neither screen ever mounts for the master.
      for (const url of ['/cashboxes', `/cashboxes/${CASHBOX_CASH_ID}`]) {
        await page.goto(url);
        const noAccess = page.locator('[data-testid="no-access"]');
        await expect(noAccess).toBeVisible({ timeout: 30_000 });
        await expect(noAccess).toContainText('Нет доступа к разделу');
        expect(new URL(page.url()).pathname).toBe(url);
        await expect(page.locator('h1')).toHaveCount(0);
        await expect(
          page.locator('[data-testid^="cashbox-op-"], [data-testid="cashbox-history-balance"]'),
        ).toHaveCount(0);
      }
    });
  });
});
