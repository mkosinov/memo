import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { waitForScheduleReady, openModal, withUndoWindow } from './fixtures/helpers';
import { switchToRecordsTab } from './fixtures/scenarios';
import { openRecordTab } from './helpers/anonymous-visits';
import {
  createTestClient,
  createTestActivity,
  createTestRecord,
  createTestRecordWithClient,
  createTestPayment,
  cleanup,
  cleanupRecord,
  CASHBOX_CARD_ID,
} from './fixtures/factories';
import { queryDBRow } from './fixtures/db-query';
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

/**
 * Add a payment via the record modal's inline form (#850 US-3): amount +
 * cashbox picked BY NAME in the form's select. Returns the created payment
 * id (from the POST response).
 */
async function payViaForm(
  page: import('@playwright/test').Page,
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

/** The saved row's cashbox select — its CHECKED option is the shown name. */
function rowCashboxSelection(
  page: import('@playwright/test').Page,
  paymentId: string,
): ReturnType<import('@playwright/test').Page['locator']> {
  return page
    .locator(`[data-testid="payment-${paymentId}"] [data-testid="payment-cashbox-select"]`)
    .locator('option:checked');
}

/** Open the cashbox history page directly (the ledger for assertions). */
async function openHistory(
  page: import('@playwright/test').Page,
  cashboxId: string,
  name: string,
): Promise<void> {
  await page.goto(`/cashboxes/${cashboxId}`);
  await expect(page.locator('h1')).toContainText(`История кассы — ${name}`);
}

/** Receipt rows in a ledger (badge testid — «Отмена поступления» shares the word). */
function receiptRows(page: import('@playwright/test').Page): ReturnType<import('@playwright/test').Page['locator']> {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-payment"]') });
}

/** Commission rows. */
function commissionRows(page: import('@playwright/test').Page): ReturnType<import('@playwright/test').Page['locator']> {
  return page
    .locator('[data-testid^="cashbox-operation-row-"]')
    .filter({ has: page.locator('[data-testid="operation-type-commission"]') });
}

/**
 * US-M06: Admin can manage multiple payments (add and delete).
 * #243 S1 added the deferred-contract test below; the delete step here is
 * audited for the deferred window (optimistic removal + toast → real DELETE
 * after the 5s window, asserted via the commit response).
 *
 * #850 US-3 update: every payment now picks its cashbox BY NAME in the
 * form's select — the saved row renders the picked cashbox (the row select
 * shows the chosen option). `btn-add-payment` / `add-payment-amount`
 * survive the cashbox contract; `add-payment-cashbox` joined them.
 */
test('US-M06: Admin can manage multiple payments (add and delete)', async ({
  page,
}) => {
  await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
  await waitForScheduleReady(page);

  await openModal(page);
  await switchToRecordsTab(page);

  // The RecordPaymentsTable is directly visible in the client tab (no expand needed).
  // Wait for the payments table to be visible
  const paymentsTable = page.locator('[data-testid="record-payments-table"]');
  await expect(paymentsTable).toBeVisible({ timeout: 5_000 });

  // Click "+ Добавить" to open the inline add form
  const addBtn = page.locator('[data-testid="btn-add-payment"]');
  await expect(addBtn).toBeVisible();
  await addBtn.click();

  // Fill amount, pick «Карта» by name in the form's cashbox select, commit
  // via Enter (blur-to-commit).
  const amountInput = page.locator('[data-testid="add-payment-amount"]');
  await expect(amountInput).toBeVisible();
  const post1 = page.waitForResponse(
    (r) => r.url().includes('/api/v1/payments') && r.request().method() === 'POST',
    { timeout: 20_000 },
  );
  await amountInput.fill('1000');
  await page
    .locator('[data-testid="add-payment-cashbox"]')
    .selectOption({ label: 'Карта' });
  await amountInput.press('Enter');
  const resp1 = await post1;
  expect(resp1.ok()).toBeTruthy();
  const payment1 = (await resp1.json()) as { id: string };

  // Wait for payment to be saved (the new-row input disappears after commit)
  await expect(amountInput).not.toBeVisible({ timeout: 5_000 });
  // The saved row shows the picked cashbox by name.
  await expect(rowCashboxSelection(page, payment1.id)).toHaveText('Карта');

  // Add 2nd payment — re-locate amountInput since DOM changed after save —
  // on a DIFFERENT cashbox («Наличные») to prove the form select drives the
  // saved row (not a prefilled default).
  await addBtn.click();
  await expect(amountInput).toBeVisible();
  const post2 = page.waitForResponse(
    (r) => r.url().includes('/api/v1/payments') && r.request().method() === 'POST',
    { timeout: 20_000 },
  );
  await amountInput.fill('500');
  await page
    .locator('[data-testid="add-payment-cashbox"]')
    .selectOption({ label: 'Наличные' });
  await amountInput.press('Enter');
  const resp2 = await post2;
  expect(resp2.ok()).toBeTruthy();
  const payment2 = (await resp2.json()) as { id: string };
  await expect(amountInput).not.toBeVisible({ timeout: 5_000 });
  await expect(rowCashboxSelection(page, payment2.id)).toHaveText('Наличные');

  // Delete the 2nd payment — deferred contract (#243): the row disappears
  // optimistically with the undo toast, the real DELETE fires only after the
  // 5s window expires (GH #261 pattern: wait for the real DELETE request,
  // never a fixed sleep).
  const row2 = page.locator(`[data-testid="payment-${payment2.id}"]`);
  const commitDelete = page.waitForResponse(
    (resp) =>
      resp.url().includes(`/api/v1/payments/${payment2.id}`) &&
      resp.request().method() === 'DELETE',
    { timeout: 15_000 },
  );

  // Optimistic removal starts the undo toast («Отменить» button inside).
  await row2.locator(`[data-testid="payment-${payment2.id}-delete"]`).click();
  const undoToast = page
    .locator('[data-testid="toast-info"]')
    .filter({ hasText: 'Удалено. Отменить' });
  await expect(undoToast).toBeVisible();

  // Window expires → the deferred commit runs the real DELETE.
  const commit = await commitDelete;
  expect([200, 204]).toContain(commit.status());
});

/**
 * #243 S1: deleting a payment on the client-record tab runs the DEFERRED
 * contract — the row disappears optimistically, the undo toast («Удалено.
 * Отменить» + countdown ring) opens the 5s window, and «Отменить» restores
 * the row WITHOUT any server write (the payment stays alive in the DB).
 *
 * Full cycle: factories seed client + activity + record + payment via API →
 * UI deletes → UI verifies undo → API/DB verifies the payment survived.
 * The toast locator is scoped to the toast-info testid — the «Удалено.
 * Отменить» text is shared with the visits surface, but only the payment
 * delete is triggered inside this test.
 */
test('S1: delete payment — undo toast, «Отменить» returns the row, no server DELETE fired', async ({
  page,
  request,
}) => {
  const clientName = `S1 Payments ${Date.now()}`;
  const client = await createTestClient(request, { name: clientName });
  const activity = await createTestActivity(request);
  const record = await createTestRecord(request, activity.id, client.id, {
    visits: [],
  });
  const payment = await createTestPayment(request, record.id, { amount: 1000 });

  try {
    await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
    await waitForScheduleReady(page);
    await openRecordTab(page, record.id);

    const row = page.locator(`[data-testid="payment-${payment.id}"]`);
    await expect(row).toBeVisible({ timeout: 10_000 });

    // Network counter for the payment's DELETE — registered BEFORE the click.
    const paymentDeletes: string[] = [];
    const onRequest = (req: { method(): string; url(): string }) => {
      if (
        req.method() === 'DELETE' &&
        req.url().includes(`/api/v1/payments/${payment.id}`)
      ) {
        paymentDeletes.push(req.url());
      }
    };
    page.on('request', onRequest);

    // The undo window under the paused page clock (#417): the 5s commit
    // window is expired by the wrapper's instant rewind, not by a real
    // 5.5s sleep. The DELETE tracker above was registered before the
    // «×» click, as the helper contract requires.
    await withUndoWindow(page, async () => {
      // #417: no micro-advance needed — the record tab owns its data; the
      // enqueue/undo churn of PendingActionsContext re-renders the tab,
      // which re-reads the query cache synchronously (the frozen
      // notifyManager flush is bypassed — same surface as the US-3 pilot).
      // LOAD-BEARING (both row assertions below): this holds only while
      // the PendingActionsContext value stays unmemoized — a standard
      // memoization cleanup would reintroduce the notify-freeze, and the
      // row-return would need the post-wrapper placement (pilot #291
      // order) or an in-window micro-advance.

      // ACTION: delete the payment.
      await page.locator(`[data-testid="payment-${payment.id}-delete"]`).click();

      // Optimistic removal + the undo toast with the countdown ring.
      await expect(row).not.toBeVisible({ timeout: 5_000 });
      const toast = page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: 'Удалено. Отменить' });
      await expect(toast).toBeVisible();
      await expect(toast.getByRole('button', { name: 'Отменить' })).toBeVisible();

      // Undo inside the window: the row returns, the toast hides.
      await toast.getByRole('button', { name: 'Отменить' }).click();
      await expect(row).toBeVisible({ timeout: 5_000 });
      await expect(toast).toBeHidden();
    });

    // The window expired via the wrapper's rewind and the drainMs buffer
    // already elapsed inside it — no server DELETE may have been sent
    // (#417 step 5, negative-case sync).
    expect(paymentDeletes).toHaveLength(0);
    page.off('request', onRequest);

    // The payment is alive in the DB (undo never touched the server).
    const dbPayment = queryDBRow(`SELECT id FROM payments WHERE id='${payment.id}'`);
    expect(dbPayment).not.toBeNull();
    expect(dbPayment!.id).toBe(payment.id);
  } finally {
    await cleanupRecord(request, record.id);
    await cleanup(request, `/api/v1/clients/${client.id}`);
    await cleanup(request, `/api/v1/activities/${activity.id}`);
  }
});

/**
 * #850 US-3: a payment on a ZERO-commission built-in cashbox. The saved row
 * shows the picked cashbox name; the ledger answers with EXACTLY ONE
 * «Поступление» row carrying the sold service's snapshot — no «Комиссия»
 * row exists (0% never mints one).
 */
test('US-3: payment on a zero-commission cashbox — one «Поступление» row with the service, no «Комиссия»', async ({
  page,
  request,
}) => {
  const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
  const serviceTitle = recordServiceTitle(recordId);

  const paymentId = await payViaForm(page, recordId, 3500, 'Карта');
  await expect(rowCashboxSelection(page, paymentId)).toHaveText('Карта');

  // The ledger: exactly one receipt row — full amount, the service name in
  // the snapshot, the «К записи» link; no commission row, balance = full.
  await openHistory(page, CASHBOX_CARD_ID, 'Карта');
  const receipts = receiptRows(page);
  await expect(receipts).toHaveCount(1);
  await expect(receipts).toContainText(rub(350000));
  await expect(receipts).toContainText(serviceTitle);
  await expect(page.locator('[data-testid="operation-payment-link"]').first()).toBeVisible();
  await expect(commissionRows(page)).toHaveCount(0);
  await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
    rub(350000),
  );
});

/**
 * #850 US-3: a payment on a PERCENT-commission cashbox (created in-spec —
 * the built-ins are all 0%). The ledger carries BOTH rows: «Поступление»
 * with the full amount and «Комиссия» with the negated 2.50% (2 000 ₽ →
 * −50,00 ₽); the header balance is the net (1 950,00 ₽).
 */
test('US-3: payment on a percent-commission cashbox — «Поступление» and «Комиссия» rows', async ({
  page,
  request,
}) => {
  const commissionBox = await (await request.post(`${BACKEND}/api/v1/cashboxes`, {
    data: {
      name: `Процентная ${Date.now()}`,
      commission_kind: 'percent',
      commission_basis_points: 250,
    },
  })).json();
  const { recordId } = await createTestRecordWithClient(request, `Клиент ${Date.now()}`);
  const serviceTitle = recordServiceTitle(recordId);

  const paymentId = await payViaForm(page, recordId, 2000, commissionBox.name);
  await expect(rowCashboxSelection(page, paymentId)).toHaveText(commissionBox.name);

  // The ledger: receipt (full amount, service snapshot) AND the commission
  // row (−2.50%); the balance is the net the cashbox keeps.
  await openHistory(page, commissionBox.id, commissionBox.name);
  const receipts = receiptRows(page);
  await expect(receipts).toHaveCount(1);
  await expect(receipts).toContainText(rub(200000));
  await expect(receipts).toContainText(serviceTitle);
  const commissions = commissionRows(page);
  await expect(commissions).toHaveCount(1);
  await expect(commissions).toContainText(rub(-5000));
  await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
    rub(195000),
  );
});

/**
 * #850 US-3: the LEGACY seed payment (no cashbox) shows «Касса не указана»
 * and the row select IS the assign affordance — picking an active cashbox
 * PATCHes it onto the payment and posts the receipt into that cashbox's
 * ledger (with the current service snapshot).
 */
test('US-3: legacy payment shows «Касса не указана» — assigning a cashbox via the row select posts the receipt', async ({
  page,
  request,
}) => {
  // The canonical seed carries exactly one cashbox-less payment (record
  // «Частично» — 1 500 ₽ on «Наличные» + 500 ₽ legacy).
  const legacy = queryDBRow(
    `SELECT id, record_id FROM payments WHERE cashbox_id IS NULL LIMIT 1`,
  );
  expect(legacy, 'the seed must carry one legacy cashbox-less payment').toBeTruthy();
  const legacyId = String(legacy!.id);
  const recordId = String(legacy!.record_id);
  const serviceTitle = recordServiceTitle(recordId);

  await openRecordTab(page, recordId);
  const row = page.locator(`[data-testid="payment-${legacyId}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });

  // The empty select IS the legacy label: nothing chosen, «Касса не указана»
  // rendered as the checked option.
  const select = row.locator('[data-testid="payment-cashbox-select"]');
  await expect(select).toHaveValue('');
  await expect(select.locator('option:checked')).toHaveText('Касса не указана');

  // Assign «Карта» via the row select → PATCH carries only the cashbox.
  const patch = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v1/payments/${legacyId}`) &&
      ['PATCH', 'PUT'].includes(r.request().method()),
    { timeout: 20_000 },
  );
  await select.selectOption({ label: 'Карта' });
  const resp = await patch;
  expect(resp.ok()).toBeTruthy();

  // The row now shows the assigned cashbox by name.
  await expect(select).toHaveValue(CASHBOX_CARD_ID);
  await expect(select.locator('option:checked')).toHaveText('Карта');

  // The ledger received the assign receipt: one «Поступление» 500,00 ₽ with
  // the service snapshot — no commission (0% built-in), balance follows.
  await openHistory(page, CASHBOX_CARD_ID, 'Карта');
  const receipts = receiptRows(page);
  await expect(receipts).toHaveCount(1);
  await expect(receipts).toContainText(rub(50000));
  await expect(receipts).toContainText(serviceTitle);
  await expect(commissionRows(page)).toHaveCount(0);
  await expect(page.locator('[data-testid="cashbox-history-balance"]')).toContainText(
    rub(50000),
  );
});
