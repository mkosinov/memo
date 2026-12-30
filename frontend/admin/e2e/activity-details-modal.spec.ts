import { resolveBackendUrl } from './lib/backend-url';
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import type { APIRequestContext } from '@playwright/test';
import { queryDB, queryDBRow, queryDBRows } from './fixtures/db-query';
import { createTestClient, createTestActivity, createTestRecord, createTestPayment, cleanup, cleanupRecord } from './fixtures/factories';
import { waitForScheduleReady, openModal, openAddTab, getFirstActivity, confirmDeleteDialog, clickActivityCard, closeModal } from './fixtures/helpers';
import { searchAndSelect } from './helpers/combobox';

/**
 * E2E tests for ActivityDetailsModal — full user scenarios with DB verification.
 *
 * Each test follows the Full Cycle pattern:
 *   1. SETUP:     Create test data via API (factories)
 *   2. ACTION:    User interaction in browser (click, type, navigate)
 *   3. VERIFY UI: What the user SEES (toHaveText, toHaveValue)
 *   4. VERIFY DB: What's STORED in backend (SQL via queryDB/queryDBRow)
 *   5. CLEANUP:   Delete test data via API (cleanup helper)
 *
 * Requires: dev server on :3001, backend on :8000
 */

const BACKEND = resolveBackendUrl();

// ---------------------------------------------------------------------------
// Tests — Full User Scenarios with DB Verification
// ---------------------------------------------------------------------------

test.describe('ActivityDetailsModal — Real User Scenarios', () => {
  test.beforeEach(async ({ page }) => {
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);
  });

  // ── Scenario 1: Create record — verify DB persistence ─────────────────

  test('1. Create new record — data persists in DB (records, clients, visits)', async ({ page, request }) => {
    // Use unique suffix based on timestamp + random to avoid collisions in parallel runs
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    // Phone: 10 DIGITS only — the AsYouType mask strips letters, so the
    // stored value derives from the digits the field ends up holding.
    const nationalDigits = `999${String(Date.now()).slice(-7)}`;
    const testPhone = `+7${nationalDigits}`;
    // GH #414 storage contract: filling the composite field with a «+»
    // string is a PASTE — the widget binds RU and commits the national
    // remainder, and the save stores the COMPACT «+7…» (not the visible
    // grouped string of the #221 WYSIWYG era).
    const expectedStoredPhone = `+7${nationalDigits}`;
    const testClientName = `E2E Client ${uid}`;
    const testVisitorName = `E2E Visitor ${uid}`;

    // Declare cleanup targets outside try so finally can access them
    let recordRow: any = null;
    let clientRow: any = null;

    try {
      // 1. ACTION — open add tab and fill form
      await openAddTab(page);

      await page.locator('[data-testid="input-phone"]').fill(testPhone);
      await page.locator('[data-testid="input-phone"]').blur();

      await page.locator('[data-testid="input-client-name"]').fill(testClientName);

      // Add visitor
      await page
        .locator('[data-testid="new-record-tab"]')
        .locator('button:has-text("Добавить посетителя")')
        .click();
      const visitorRow = page.locator('[data-testid="visitor-form-row"]').first();
      await visitorRow.locator('input').first().fill(testVisitorName);

      // Verify channel select is visible
      await expect(page.locator('[data-testid="select-channel"]')).toBeVisible();

      // Submit
      await page.locator('[data-testid="btn-create-record"]').click();

      // 2. VERIFY UI — success toast "Запись создана" appears (not just any toast)
      await expect(page.locator('text=Запись создана')).toBeVisible({ timeout: 10_000 });

      // 3. VERIFY DB — client was created (retry until DB commit lands).
      //    GH #414: the stored phone is the COMPACT «+7…».
      await expect.poll(async () => {
        clientRow = queryDBRow(`SELECT * FROM clients WHERE phone='${expectedStoredPhone}' AND is_active=1`);
        return clientRow !== null;
      }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe(true);
      expect(clientRow!.name).toBe(testClientName);
      expect(clientRow!.channel).toBeTruthy();

      // 4. VERIFY DB — record was created for this client
      await expect.poll(async () => {
        recordRow = queryDBRow(
          `SELECT * FROM records WHERE client_id='${clientRow!.id}'`,
        );
        return recordRow !== null;
      }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe(true);
      expect(recordRow!.status).toBeTruthy();

      // 5. VERIFY DB — visit was created for this record
      await expect.poll(async () => {
        const visits = queryDBRows(
          `SELECT * FROM visits WHERE record_id='${recordRow!.id}'`,
        );
        return visits.length > 0;
      }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe(true);
    } finally {
      // CLEANUP — always runs, even if test fails
      if (recordRow?.id) await cleanupRecord(request, recordRow.id);
      if (clientRow?.id) await cleanup(request, `/api/v1/clients/${clientRow.id}`);
    }
  });

  // ── Scenario 2 (spec §6 S3): Delete record via DeleteDialog — deferred ──
  // GH #285 (D3/D9): the record keeps its visits + payments → dry-run 409 →
  // DeleteDialog lists the dependencies as ONE-LINERS (D9в): group header
  // «{plural} — будут удалены:» + one line per item — visits carry
  // «{service.title}, {price}» (backend deletion.py _items_r_visits),
  // payments «{amount}, {method}». Confirm enqueues a DEFERRED delete: the
  // dialog closes instantly, the undo toast «Удалено. Отменить» opens the 5s
  // window, and the commit DELETE (resolutions + expected) runs at window
  // end — record and its cascade are hard-deleted from the DB.

  /** Cascade seed for the S3/S4 dialog tests (shared by scenarios 2 and 2b):
   *  a client, the first on-screen activity's service with its first seed
   *  tariff, a record carrying one visit on that tariff (label source
   *  «{service.title}, {price}», D9б) and a factory payment (3500, Карта —
   *  #850: the dialog names the payment's cashbox, not the legacy method). */
  async function createCascadeSeedRecord(
    api: APIRequestContext,
    activity: unknown,
  ) {
    const client = await createTestClient(api);
    // Card DTO is camelCase (lib/buildSchedule.ts) — the visit label is
    // «{service.title}, {tariff.price}» (backend deletion.py _items_r_visits).
    const serviceResp = await api.get(
      `${BACKEND}/api/v1/services/${(activity as any).serviceId}`,
    );
    expect(serviceResp.ok()).toBeTruthy();
    const service = (await serviceResp.json()) as {
      title: string;
      tariffs: Array<{ id: string; price: number }>;
    };
    const tariff = service.tariffs[0];
    const record = await createTestRecord(api, (activity as any).id, client.id, {
      visits: [
        { name: `Test Visitor ${Date.now()}`, tariff_id: tariff.id, price: tariff.price },
      ],
    });
    await createTestPayment(api, record.id);
    return { client, service, tariff, record };
  }

  test('2. Delete record — dialog confirm removes it (row gone from DB)', async ({
    page,
    request,
  }) => {
    // 1. SETUP — record with a visit on a seed tariff (the D9б label source)
    //    AND a payment (both dialog deps)
    const activity = await getFirstActivity(page);
    const { client, service, tariff, record } = await createCascadeSeedRecord(
      request,
      activity,
    );

    try {
      // Verify it exists before delete
      const beforeRow = queryDBRow(
        `SELECT id FROM records WHERE id='${record.id}'`,
      );
      expect(beforeRow).not.toBeNull();

      // Reload to pick up new data
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      // 2. ACTION — open modal, navigate to client tab, click delete
      await openModal(page, { recordId: record.id });

      const clientTab = page.locator(`[data-testid="tab-client-${record.id}"]`);
      await expect(clientTab).toBeVisible({ timeout: 15_000 });
      await clientTab.click();
      await page.locator('[data-testid="btn-delete-record"]').click();

      // 3. VERIFY UI — DeleteDialog opens listing visits + payments as
      // one-liners (D9в): the header + the seeded tariff/service + price for
      // the visit, «{amount}, {method}» for the factory payment.
      await expect(page.locator('[data-testid="delete-dialog"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-testid="dep-visits"]')).toContainText('Посещения — будут удалены:');
      await expect(page.locator('[data-testid="dep-visits"]')).toContainText(
        `${service.title}, ${tariff.price}`,
      );
      await expect(page.locator('[data-testid="dep-payments"]')).toContainText('Платежи — будут удалены:');
      await expect(page.locator('[data-testid="dep-payments"]')).toContainText('3500, Карта');

      // Confirm is gated on the single "Подтверждаю удаление зависимостей" checkbox.
      await expect(page.locator('[data-testid="delete-dialog-confirm-btn"]')).toBeDisabled();
      await confirmDeleteDialog(page);

      // Deferred flow (D3): the enqueue is synchronous — the dialog closes
      // instantly and the undo toast opens the 5s window (NOT the legacy
      // instant «Запись удалена»). toast-info testid — the generic
      // [role="status"] also matches dnd-kit's empty live region.
      await expect(page.locator('[data-testid="delete-dialog"]')).toHaveCount(0);
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Удалено' });
      await expect(toast).toBeVisible();
      await expect(toast.getByRole('button', { name: 'Отменить' })).toBeVisible();

      // 4. VERIFY DB — the poll waits out the 5s undo window; after the
      // commit the row is gone and the cascade (visits/payments) with it.
      await expect.poll(async () => {
        const afterRow = queryDBRow(
          `SELECT id FROM records WHERE id='${record.id}'`,
        );
        return afterRow === null;
      }, { timeout: 30_000, intervals: [500, 1000, 2000] }).toBe(true);
      expect(queryDBRows(`SELECT * FROM visits WHERE record_id='${record.id}'`)).toHaveLength(0);
      expect(queryDBRows(`SELECT * FROM payments WHERE record_id='${record.id}'`)).toHaveLength(0);
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  // ── Scenario 2b (spec §6 S4): undo the cascade delete inside the window ──
  // Same flow as scenario 2 up to the confirm; then «Отменить» in the undo
  // toast: the row/details return, the toast hides, and the DB poll proves
  // the record, its visit and its payment are all alive (no server write
  // happened — the deferred commit never fired).

  test('2b. Delete record — undo in the window restores record, visits, payments', async ({
    page,
    request,
  }) => {
    // 1. SETUP — the same cascade seed as scenario 2 (seed-tariff visit +
    //    payment): the dry-run returns 409 → DeleteDialog.
    const activity = await getFirstActivity(page);
    const { client, record } = await createCascadeSeedRecord(request, activity);

    try {
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      // 2. ACTION — open modal → client tab → «Удалить запись» → dialog →
      // confirm (enqueue is sync: dialog closes at once).
      await openModal(page, { recordId: record.id });

      const clientTab = page.locator(`[data-testid="tab-client-${record.id}"]`);
      await expect(clientTab).toBeVisible({ timeout: 15_000 });
      await clientTab.click();
      await page.locator('[data-testid="btn-delete-record"]').click();
      await expect(page.locator('[data-testid="delete-dialog"]')).toBeVisible({ timeout: 10_000 });
      await confirmDeleteDialog(page);

      // Deferred flow: the dialog closes, the client tab disappears
      // optimistically (row removed from the ['records',…] caches), and the
      // undo toast opens the 5s window.
      await expect(page.locator('[data-testid="delete-dialog"]')).toHaveCount(0);
      await expect(clientTab).toBeHidden();
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Удалено' });
      await expect(toast).toBeVisible();

      // 3. ACTION — undo inside the window: the row returns…
      await toast.getByRole('button', { name: 'Отменить' }).click();
      // …and the toast hides.
      await expect(toast).toBeHidden();
      await expect(clientTab).toBeVisible({ timeout: 10_000 });

      // The details came back too — reopen the record's client tab.
      await clientTab.click();
      await expect(page.locator('[data-testid="client-tab"]')).toBeVisible();

      // 4. VERIFY DB — record, visit and payment all still alive (the
      // deferred commit never fired: no server write happened in the window).
      await expect.poll(async () => {
        const row = queryDBRow(`SELECT id FROM records WHERE id='${record.id}'`);
        const visits = queryDBRows(`SELECT id FROM visits WHERE record_id='${record.id}'`);
        const payments = queryDBRows(`SELECT id FROM payments WHERE record_id='${record.id}'`);
        return row !== null && visits.length === 1 && payments.length === 1;
      }, { timeout: 15_000, intervals: [500, 1000, 2000] }).toBe(true);
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  // ── Scenario 3: Add payment — verify DB persistence ────────────────────

  test('3. Add payment — payment row exists in DB with correct amount', async ({
    page,
    request,
  }) => {
    // 1. SETUP — create record via API
    const client = await createTestClient(request);
    const activity = await getFirstActivity(page);
    const record = await createTestRecord(request, activity.id, client.id);

    try {
      // Verify no payments initially
      const beforePayments = queryDBRows(
        `SELECT * FROM payments WHERE record_id='${record.id}'`,
      );
      expect(beforePayments.length).toBe(0);

      // Reload to pick up new data
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      // 2. ACTION — open modal, go to client tab, add payment
      await openModal(page);

      const clientTab = page.locator(`[data-testid="tab-client-${record.id}"]`);
      if (await clientTab.isVisible()) {
        await clientTab.click();

        // Read footer before
        await expect(page.locator('[data-testid="modal-footer"]')).toBeVisible();

        // Add payment — click "Добавить" to reveal inline row, fill amount & commit via Enter
        await page.locator('[data-testid="btn-add-payment"]').click();
        const amountInput = page.locator('[data-testid="add-payment-amount"]');
        await expect(amountInput).toBeVisible();
        await page.getByTestId('add-payment-cashbox').selectOption({ label: 'Наличные' });
        await amountInput.fill('1500');
        await amountInput.press('Enter');
        // Wait for save (new-row input disappears after commit)
        await expect(amountInput).not.toBeVisible({ timeout: 5_000 });

        // Wait for UI update
        await expect(page.locator('[data-testid="modal-footer"]')).toBeVisible();

        // 3. VERIFY UI — footer is still visible (summary updated)
        await expect(page.locator('[data-testid="modal-footer"]')).toBeVisible();

        // 4. VERIFY DB — payment row exists with amount=1500 (retry until commit lands)
        await expect.poll(async () => {
          const payments = queryDBRows(
            `SELECT * FROM payments WHERE record_id='${record.id}'`,
          );
          return payments.length > 0 && payments[0].amount === 1500;
        }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe(true);
      }
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  // ── Scenario 4: Settings update — verify DB service_id change ──────────

  test('4. Settings update — service_id changes in DB', async ({ page, request }) => {
    // 1. ACTION — open modal on Settings tab
    const activity = await openModal(page);

    // Read initial service from DB via the activity that has the modal open
    const beforeRow = queryDBRow(
      `SELECT service_id FROM activities WHERE id='${(activity as any).id}'`,
    );
    expect(beforeRow).not.toBeNull();
    const originalServiceId = beforeRow!.service_id;

    // Get a different service to switch to
    const servicesResp = await request.get(`${BACKEND}/api/v1/services`);
    const servicesJson = await servicesResp.json();
    // #182: services list is paginated ({items,total,page,per_page}) — unwrap envelope
    const services: any[] = servicesJson.items || servicesJson;
    const differentService = services.find(
      (s: any) => s.id !== originalServiceId,
    );

    if (differentService) {
      // 2. ACTION — change service via the Combobox inside the select-service
      // wrapper (onChange triggers auto-save via onUpdate). The Combobox search
      // filters by the full service title.
      const serviceTrigger = page.locator(
        '[data-testid="select-service"] [data-testid="combobox-trigger"]',
      );
      await expect(serviceTrigger).toBeVisible();
      await searchAndSelect(page, serviceTrigger, differentService.title, differentService.id);

      // 3. VERIFY DB — service_id was updated (retry until API commit lands)
      await expect.poll(async () => {
        const afterRow = queryDBRow(
          `SELECT service_id FROM activities WHERE id='${(activity as any).id}'`,
        );
        return afterRow?.service_id;
      }, { timeout: 30_000, intervals: [200, 500, 1000] }).toBe(differentService.id);

      // Restore original service — search by the original title
      const origSvc = services.find((s: any) => s.id === originalServiceId);
      await searchAndSelect(page, serviceTrigger, origSvc?.title ?? '', originalServiceId);
    }
  });

  // ── Scenario 5: Age display — verify no "++" ──────────────────────────

  test('5. Age display — correct format, no "++"', async ({ page }) => {
    // 1. ACTION — open modal
    await openModal(page);

    // 2. VERIFY UI — age display exists and has correct format
    const ageDisplay = page.locator('[data-testid="age-display"]');
    if (await ageDisplay.isVisible()) {
      const text = await ageDisplay.textContent();
      expect(text).toBeTruthy();

      // Must NOT contain "++"
      expect(text).not.toContain('++');

      // Must match either "N–M" or "N+" pattern
      const isValidRange = /^\d+[–+]\d+$/.test(text!);
      const isValidPlus = /^\d+\+$/.test(text!);
      expect(isValidRange || isValidPlus).toBeTruthy();
    }
  });

  // ── Scenario 6: Admin opens activity — sees correct settings ──────────

  test('6. Admin opens activity — sees correct settings', async ({ page }) => {
    await openModal(page);

    // Context header shows service name + date
    // The Modal renders context as a <span> sibling after the <h2> title (no testid)
    const context = page.locator('[data-testid="activity-details-modal-container"] h2 + span');
    await expect(context).toBeVisible();
    const contextText = await context.textContent();
    expect(contextText).toBeTruthy();

    // Settings tab is active by default
    await expect(page.locator('[data-testid="settings-tab"]')).toBeVisible();

    // Date/time field has a value (not empty)
    const datetime = page.locator('[data-testid="input-datetime"]');
    await expect(datetime).not.toHaveValue('');

    // Duration field shows HH:MM format
    const duration = page.locator('[data-testid="input-duration"]');
    await expect(duration).toBeVisible();
    const durationValue = await duration.inputValue();
    expect(durationValue).toMatch(/^\d{2}:\d{2}$/);
  });

  // ── Scenario 7: Settings tab shows real values ────────────────────────

  test('7. Settings tab shows real values from activity', async ({ page }) => {
    await openModal(page);

    // Service Combobox trigger shows the selected service title (not empty)
    const serviceTrigger = page.locator(
      '[data-testid="select-service"] [data-testid="combobox-trigger"]',
    );
    await expect(serviceTrigger).toBeVisible();
    const serviceText = (await serviceTrigger.textContent())?.trim();
    expect(serviceText).toBeTruthy();
    expect(serviceText).not.toBe('Выберите');

    // Master picker (MasterPicker → Combobox trigger). Scoped to the
    // master-location row; the row renders master BEFORE location, and the
    // location trigger lives in the select-location wrapper — first() is the
    // master trigger.
    const masterPicker = page
      .locator('[data-testid="settings-row-master-location"] [data-testid="combobox-trigger"]')
      .first();
    const masterText = await masterPicker.textContent();
    // The trigger shows the selected master name (not placeholder "—")
    expect(masterText).toBeTruthy();
    expect(masterText).not.toBe('—');

    // Capacity shows a number > 0
    const capacity = page.locator('[data-testid="input-capacity"]');
    const capacityValue = await capacity.inputValue();
    expect(Number(capacityValue)).toBeGreaterThan(0);
  });

  // ── Scenario 8: Delete dialog cancel — record survives (Addendum 13) ───

  test('8. Delete record — dialog cancel preserves it in DB', async ({
    page,
    request,
  }) => {
    // 1. SETUP — the factory always creates a visit, so the seeded record
    // has dependencies and the dry-run returns 409 → dialog.
    const client = await createTestClient(request);
    const activity = await getFirstActivity(page);
    const record = await createTestRecord(request, activity.id, client.id);

    try {
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      // 2. ACTION — open modal → client tab → «Удалить запись» → dialog
      await openModal(page, { recordId: record.id });

      const clientTab = page.locator(`[data-testid="tab-client-${record.id}"]`);
      await expect(clientTab).toBeVisible({ timeout: 15_000 });
      await clientTab.click();
      await expect(page.locator('[data-testid="client-tab"]')).toBeVisible();

      // Verify the client resolves on the record tab (GH #140 US-2: name+phone
      // render in the tab-strip label — ClientLabelById; the tab content no
      // longer duplicates them). Scoped to the tab testid — an unscoped
      // getByText(name) strict-mode-collides with other matches.
      await expect(clientTab).toContainText(client.name, { timeout: 10_000 });

      await page.locator('[data-testid="btn-delete-record"]').click();

      // 3. VERIFY UI — DeleteDialog opens with the visit dependency as a
      // one-liner group (GH #285 D9в): header + the factory-visit line (no
      // tariff → «Без тарифа, {price}» D9б fallback).
      await expect(page.locator('[data-testid="delete-dialog"]')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-testid="dep-visits"]')).toContainText('Посещения — будут удалены:');
      await expect(page.locator('[data-testid="dep-visits"]')).toContainText('Без тарифа, 3500');

      // Cancel — dialog closes, nothing deleted.
      await page.locator('[data-testid="delete-dialog-cancel-btn"]').click();
      await expect(page.locator('[data-testid="delete-dialog"]')).toHaveCount(0);

      // 4. VERIFY DB — record (and its visit) still exist
      const row = queryDBRow(`SELECT id FROM records WHERE id='${record.id}'`);
      expect(row).not.toBeNull();
      const visits = queryDBRows(`SELECT * FROM visits WHERE record_id='${record.id}'`);
      expect(visits).toHaveLength(1);
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  // ── Scenario 9: Tab navigation — content changes ──────────────────────

  test('9. Tab navigation — each tab shows different content', async ({ page }) => {
    await openModal(page);

    // Settings tab is visible
    await expect(page.locator('[data-testid="settings-tab"]')).toBeVisible();

    // Click "+" tab
    await page.locator('[data-testid="tab-add"]').click();
    await expect(page.locator('[data-testid="new-record-tab"]')).toBeVisible();
    await expect(page.locator('[data-testid="input-phone"]')).toBeVisible();

    // Click back to settings
    await page.locator('[data-testid="tab-settings"]').click();
    await expect(page.locator('[data-testid="settings-tab"]')).toBeVisible();
  });

  // ── Scenario 10: Validation — cannot submit without name ──────────────

  test('10. Requires a client name and allows booking without a phone (#813)', async ({ page }) => {
    await openAddTab(page);
    const name = page.getByTestId('input-client-name');
    const submit = page.getByTestId('btn-create-record');
    const countClients = () => queryDBRow('SELECT COUNT(*) AS count FROM clients')?.count;
    const countRecords = () => queryDBRow('SELECT COUNT(*) AS count FROM records')?.count;
    const clientsBefore = countClients();
    const recordsBefore = countRecords();

    await name.fill('   ');
    await submit.click();

    await expect(page.getByText('Укажите имя клиента', { exact: true })).toBeVisible();
    await expect(page.getByTestId('new-record-tab')).toBeVisible();
    expect(countClients()).toBe(clientsBefore);
    expect(countRecords()).toBe(recordsBefore);

    const clientName = 'Гость без телефона — E2E #813';
    await name.fill(clientName);
    await submit.click();

    await expect(page.getByText('Запись создана', { exact: true })).toBeVisible();
    const saved = queryDBRow(
      `SELECT clients.phone FROM records JOIN clients ON clients.id = records.client_id WHERE clients.name = '${clientName}'`,
    );
    expect(saved).not.toBeNull();
    expect(saved?.phone || null).toBeNull();
  });

  // ── Scenario 11: Channel select always visible ────────────────────────

  test('11. Channel select visible without checkbox', async ({ page }) => {
    await openAddTab(page);

    // Channel select should be visible
    await expect(page.locator('[data-testid="select-channel"]')).toBeVisible();

    // Checkbox should be checked by default
    const checkbox = page.locator('[data-testid="checkbox-notifications"]');
    await expect(checkbox).toBeChecked();
  });

  // ── Scenario 12: Private toggle works ─────────────────────────────────

  test('12. Private toggle changes state', async ({ page }) => {
    await openModal(page);

    const toggle = page.locator('[data-testid="toggle-private"]');
    await expect(toggle).toBeVisible();

    const initialState = await toggle.getAttribute('aria-checked');
    await toggle.click();
    const newState = await toggle.getAttribute('aria-checked');
    expect(newState).not.toBe(initialState);
  });

  // ── Scenario 13: Duration displays as HH:MM ──────────────────────────

  test('13. Duration displays as HH:MM, not decimal', async ({ page }) => {
    await openModal(page);

    const duration = page.locator('[data-testid="input-duration"]');
    const value = await duration.inputValue();
    expect(value).toMatch(/^\d{2}:\d{2}$/);
    expect(value).not.toContain('.');
  });

  // ── Scenario 14 (GH #140 US-2): a record's client beyond the first 20 of
  //    the clients list still resolves to name+phone on the tab. Pre-refactor
  //    the modal looked clients up in a paged map (first 20 active only) →
  //    beyond-page-1 clients rendered «Без контакта». Now every tab mounts its
  //    own useClient(record.client_id) point observer, so the client resolves
  //    regardless of list position. The name+phone carrier is the tab-strip
  //    label (ClientLabelById) — the tab content does not duplicate them.

  test('14. US-2: record tab resolves a client beyond the first 20 (name+phone on the tab strip)', async ({
    page,
    request,
  }) => {
    const ts = Date.now();
    const seeded: Awaited<ReturnType<typeof createTestClient>>[] = [];
    let activity: any = null;
    let record: any = null;
    let target: any = null;

    try {
      // Seed 22 active clients. Latin "us2-client-NN" sorts BEFORE the
      // Cyrillic seed names (c1-c5) under SQLite BINARY collation, so the 22nd
      // (the target) has ≥21 predecessors → list position ≥22 under the
      // default name/asc sort, i.e. beyond page 1 (per_page=20).
      for (let i = 1; i <= 22; i++) {
        const n = String(i).padStart(2, '0');
        const c = await createTestClient(request, {
          name: `us2-client-${n}`,
          phone: `+7900${String(ts).slice(-6)}${n}`,
        });
        seeded.push(c);
        if (i === 22) target = c;
      }

      // Premise self-check: the target must NOT be on unfiltered page 1 —
      // otherwise this test silently degrades to the page-1 path.
      const resp = await request.get(
        `${BACKEND}/api/v1/clients?sort_by=name&sort_order=asc&per_page=20`,
      );
      expect(resp.ok()).toBeTruthy();
      const page1 = await resp.json();
      expect(page1.items.some((c: { id: string }) => c.id === target.id)).toBe(false);

      // One activity + one record whose client is the LAST seeded one.
      activity = await createTestActivity(request);
      record = await createTestRecord(request, activity.id, target.id);

      // Reload /schedule so the freshly created activity is fetched into the
      // current week (beforeEach already primed a now-stale activityRange
      // cache). Mirrors scenarios 2/3/8.
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15_000 });

      // Open that activity's modal, scoped to the record (navigates to the
      // record's week + selects the activity card by id).
      await openModal(page, { recordId: record.id });

      // Tab-strip label resolves name+phone (NOT «Без контакта»).
      const tabLabel = page.locator(`[data-testid="tab-client-${record.id}"]`);
      await expect(tabLabel).toBeVisible({ timeout: 15_000 });
      await expect(tabLabel).toContainText(target.name);
      await expect(tabLabel).toContainText(target.phone);
      await expect(tabLabel).not.toContainText('Без контакта');

      // Select the record tab — the content opens without a duplicated
      // client header (name+phone live only in the tab-strip label above).
      await tabLabel.click();
      await expect(page.locator('[data-testid="client-tab"]')).toBeVisible();
      await expect(
        page.locator('[data-testid="client-tab-header"]'),
      ).toHaveCount(0);
    } finally {
      if (record) await cleanupRecord(request, record.id);
      if (activity) await cleanup(request, `/api/v1/activities/${activity.id}`);
      for (const c of seeded) {
        await cleanup(request, `/api/v1/clients/${c.id}`);
      }
    }
  });

  // ── Scenario 15 (GH #598 US-3): a long client tab scrolls to its LAST
  //    element — the pre-#598 shell could clip overflow content out of
  //    reach (#262 дефект-2); with the scroll owner moved to the inner
  //    panels every element stays reachable.

  /**
   * Rect of the client tab's inner scroll owner (GH #598): the
   * `.overflow-y-auto` div inside `client-tab` — document order makes it
   * the tab's content scroller (the delete footer band sits outside it).
   * Falls back to the `client-tab` root if the class lookup ever drifts.
   */
  async function clientTabScrollAreaRect(
    page: import('@playwright/test').Page,
  ): Promise<{ top: number; bottom: number } | null> {
    return page.evaluate(() => {
      const tab = document.querySelector('[data-testid="client-tab"]');
      const scroller = tab?.querySelector('.overflow-y-auto');
      const el = (scroller ?? tab) as HTMLElement | null;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
  }

  test('15. US-3: long client tab — last visit row and comments reachable by scroll (no clipping)', async ({
    page,
    request,
  }) => {
    // 1. SETUP — client + activity + a 15-visit record: each visit is a
    //    table row, so the client tab's content runs far past the fixed
    //    modal body (deliberately long tab, spec §6 US-3). Capacity is
    //    raised for the factory activity — the create guard 409s on
    //    occupied+seats > capacity (domain records.md), and the default
    //    capacity 8 cannot host 15 seats.
    const ts = Date.now();
    const client = await createTestClient(request);
    const activity = await createTestActivity(request, { capacity: 20 });
    const visits = Array.from({ length: 15 }, (_, i) => ({
      name: `us3-visit-${i}-${ts}`,
      price: 3500,
    }));
    const record: any = await createTestRecord(request, activity.id, client.id, {
      visits,
    });
    const lastVisitId = record.visits[record.visits.length - 1].id;

    try {
      // 2. ACTION — open the modal scoped to the record, switch to its
      //    client tab, settle on the LAST factory visit row.
      await openModal(page, { recordId: record.id });

      const clientTab = page.locator(`[data-testid="tab-client-${record.id}"]`);
      await expect(clientTab).toBeVisible({ timeout: 15_000 });
      await clientTab.click();
      await expect(page.locator('[data-testid="client-tab"]')).toBeVisible();

      // Settle on the LAST factory visit row (InlineEditRow renders the
      // mode-independent per-row testid `visit-row-{visitId}`).
      const lastRow = page.locator(`[data-testid="visit-row-${lastVisitId}"]`);
      await expect(lastRow).toBeVisible({ timeout: 15_000 });

      // Discrimination precheck: the tab genuinely overflows — the last
      // row starts BELOW the visible scroll area (otherwise the reach
      // assertions below degrade to no-ops on short content).
      const area = await clientTabScrollAreaRect(page);
      expect(area).not.toBeNull();
      const foldedBox = await lastRow.boundingBox();
      expect(foldedBox!.y).toBeGreaterThan(area!.bottom - 2);

      // 3. VERIFY UI — the last visit row scrolls into the visible area:
      //    under the #262 clipping regime (overflow-hidden shell with no
      //    scroll owner) scrollIntoViewIfNeeded would time out.
      await lastRow.scrollIntoViewIfNeeded();
      const rowBox = await lastRow.boundingBox();
      expect(rowBox!.y).toBeGreaterThanOrEqual(area!.top - 2);
      expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(area!.bottom + 2);

      // …and so does the literal last element of the scroll content —
      //    the comments block below the visits/payments tables.
      const comments = page.locator('[data-testid="record-comments"]');
      await comments.scrollIntoViewIfNeeded();
      const commentsBox = await comments.boundingBox();
      expect(commentsBox!.y).toBeGreaterThanOrEqual(area!.top - 2);
      expect(commentsBox!.y + commentsBox!.height).toBeLessThanOrEqual(
        area!.bottom + 2,
      );
    } finally {
      // CLEANUP — always runs, even if the test fails
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  // ── Scenario 16 (GH #553 US-1): date edit moves the activity to ANOTHER
  //    week — the chosen calendar date is honored (pre-#553 the choice was
  //    silently folded into the open week), the modal stays open (gate B),
  //    the card leaves the open week only via the post-invalidation refetch
  //    (cache-transient risk — settle on the GET activities response, not
  //    the toast), the toast names the chosen date, and date-nav-next shows
  //    the activity on the chosen date.

  test('16. US-1: move activity to another week — modal stays open, card leaves open week on refetch, toast names date', async ({
    page,
    request,
  }) => {
    // Tuesday of the week AFTER the seed week. 14:00 is grid-aligned (30-min
    // grid) — the instant-patch payload is exactly 2026-06-09T14:00:00.
    const MOVE_TO = '2026-06-09T14:00';

    // 1. SETUP — factory activity on the seed week (default start
    //    2026-06-01T10:00:00). The factory picks services[0]; its API title
    //    feeds the expected toast text (transformService: title → name).
    const activity = await createTestActivity(request);
    const servicesResp = await request.get(`${BACKEND}/api/v1/services`);
    const servicesJson = await servicesResp.json();
    // #182: services list is paginated ({items,total,page,per_page}) — unwrap envelope
    const services: any[] = servicesJson.items || servicesJson;
    const service = services.find((s: any) => s.id === activity.service_id);
    expect(service).toBeTruthy();

    try {
      // Reload to pick up the factory activity (mirrors scenarios 2/3/8/14)
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      const card = page.locator(`[data-testid="activity-${activity.id}"]`);
      await expect(card).toBeVisible();

      // 2. ACTION — open the modal on the factory card, set the date-time to
      //    the next week's Tuesday (instant-patch fires on the change).
      await clickActivityCard(page, card);

      // Listeners BEFORE the patch fires: the PATCH itself, then the
      // cache-transient settle — the open week's GET activities response
      // (the optimistic patch keeps the card in the open-week cache; only
      // the post-invalidation refetch removes it — spec §Риски).
      const patchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'PATCH' &&
          r.url().includes(`/api/v1/activities/${activity.id}`),
        { timeout: 15_000 },
      );
      const refetchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'GET' &&
          r.url().includes('/api/v1/activities') &&
          r.url().includes(`date_from=${SEED_WEEK_MONDAY}`),
        { timeout: 15_000 },
      );
      await page.locator('[data-testid="input-datetime"]').fill(MOVE_TO);

      // 3. VERIFY UI — PATCH resolved → the success toast fires in its
      //    .then (4.5s auto-dismiss: assert it right after the patch,
      //    before the refetch wait). Info kind: «Сохранено: <услуга> —
      //    <дата по-русски>, <ЧЧ:ММ>» (GH #553).
      await patchDone;
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Сохранено' });
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(`${service!.title} — вторник, 9 июня, 14:00`);

      // The refetched open-week list no longer has the activity — the card
      // is gone from the open week (asserted AFTER the GET landed, not off
      // the toast alone — the cache-transient requirement).
      await refetchDone;
      await expect(card).toHaveCount(0);

      // Gate B: the modal stays open on a date-time patch outcome.
      await expect(page.locator('[data-testid="activity-details-modal"]')).toBeVisible();

      // 4. VERIFY DB — the activity starts on the chosen date-time
      //    (SQLite datetime format: 'YYYY-MM-DD HH:MM:SS.ffffff').
      const row = queryDBRow(`SELECT start FROM activities WHERE id='${activity.id}'`);
      expect(String(row!.start)).toContain('2026-06-09 14:00');

      // 5. Next week via date-nav-next — the activity stands on the chosen
      //    date: the Tuesday column (Mon-indexed day-column-1) of the
      //    2026-06-08 week. The nested locator discriminates: the open
      //    week's Tuesday column never contains the card.
      await closeModal(page);
      await page.locator('[data-testid="date-nav-next"]').click();
      await expect(
        page
          .locator('[data-testid="day-column-1"]')
          .locator(`[data-testid="activity-${activity.id}"]`),
      ).toBeVisible();
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  // ── Scenario 17 (GH #553 US-2): a same-week day move via the form — the
  //    honest-date change must not disturb the legacy in-week path: the
  //    activity lands in the new day column of the SAME open week, the
  //    toast names the chosen date, the modal stays open (gate B applies
  //    to ANY successful date-time patch), and the DB holds the chosen
  //    date-time.

  test('17. US-2: move activity to another day of the same week — card lands in the new day column', async ({
    page,
    request,
  }) => {
    // Wednesday of the OPEN seed week at a grid-aligned time (30-min
    // grid) — the instant-patch payload is exactly 2026-06-03T14:00:00.
    const MOVE_TO = '2026-06-03T14:00';

    // 1. SETUP — factory activity on the seed week Monday (default start
    //    2026-06-01T10:00:00). The factory picks services[0]; its API
    //    title feeds the expected toast text.
    const activity = await createTestActivity(request);
    const servicesResp = await request.get(`${BACKEND}/api/v1/services`);
    const servicesJson = await servicesResp.json();
    // #182: services list is paginated ({items,total,page,per_page}) — unwrap envelope
    const services: any[] = servicesJson.items || servicesJson;
    const service = services.find((s: any) => s.id === activity.service_id);
    expect(service).toBeTruthy();

    try {
      // Reload to pick up the factory activity (mirrors scenarios 2/3/8/14/16)
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      // Premise self-check: the card starts in the Monday column —
      // otherwise the «moved to Wednesday» assertions below would be
      // vacuous.
      const card = page.locator(`[data-testid="activity-${activity.id}"]`);
      await expect(
        page
          .locator('[data-testid="day-column-0"]')
          .locator(`[data-testid="activity-${activity.id}"]`),
      ).toBeVisible();

      // 2. ACTION — open the modal on the factory card, set the date-time
      //    to the same week's Wednesday (instant-patch fires on the change).
      await clickActivityCard(page, card);

      // Listeners BEFORE the patch fires: the PATCH itself, then the open
      // week's GET activities refetch — the card's new-column position is
      // asserted off the refetched data, not the optimistic cache entry.
      const patchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'PATCH' &&
          r.url().includes(`/api/v1/activities/${activity.id}`),
        { timeout: 15_000 },
      );
      const refetchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'GET' &&
          r.url().includes('/api/v1/activities') &&
          r.url().includes(`date_from=${SEED_WEEK_MONDAY}`),
        { timeout: 15_000 },
      );
      await page.locator('[data-testid="input-datetime"]').fill(MOVE_TO);

      // 3. VERIFY UI — PATCH resolved → the success toast fires in its
      //    .then (4.5s auto-dismiss: assert it right after the patch,
      //    before the refetch wait). Info kind: «Сохранено: <услуга> —
      //    <дата по-русски>, <ЧЧ:ММ>» naming the CHOSEN same-week date.
      await patchDone;
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Сохранено' });
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(`${service!.title} — среда, 3 июня, 14:00`);

      // The card stands in the Wednesday column (Mon-indexed
      // day-column-2) of the SAME open week, and is gone from Monday —
      // asserted AFTER the GET landed.
      await refetchDone;
      await expect(
        page
          .locator('[data-testid="day-column-2"]')
          .locator(`[data-testid="activity-${activity.id}"]`),
      ).toBeVisible();
      await expect(
        page
          .locator('[data-testid="day-column-0"]')
          .locator(`[data-testid="activity-${activity.id}"]`),
      ).toHaveCount(0);

      // Gate B: the modal stays open on a date-time patch outcome.
      await expect(page.locator('[data-testid="activity-details-modal"]')).toBeVisible();

      // 4. VERIFY DB — the activity starts on the chosen same-week
      //    date-time (SQLite datetime format: 'YYYY-MM-DD HH:MM:SS.ffffff').
      const row = queryDBRow(`SELECT start FROM activities WHERE id='${activity.id}'`);
      expect(String(row!.start)).toContain('2026-06-03 14:00');
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  // ── Scenario 18 (GH #553 US-3): a time-only edit — the date part is
  //    preserved while the time changes (the honest-date form must not
  //    distort a same-day time pick): the card stays in the SAME day
  //    column through the post-invalidation refetch, the toast names the
  //    same date with the NEW time, and the DB keeps the date, changes
  //    the time.

  test('18. US-3: edit time only — date preserved, time changed', async ({
    page,
    request,
  }) => {
    // Same Monday as the factory default, new grid-aligned time — the
    // instant-patch payload is exactly 2026-06-01T12:30:00.
    const MOVE_TO = '2026-06-01T12:30';

    // 1. SETUP — factory activity on the seed week Monday; its API
    //    service title feeds the expected toast text.
    const activity = await createTestActivity(request);
    const servicesResp = await request.get(`${BACKEND}/api/v1/services`);
    const servicesJson = await servicesResp.json();
    // #182: services list is paginated ({items,total,page,per_page}) — unwrap envelope
    const services: any[] = servicesJson.items || servicesJson;
    const service = services.find((s: any) => s.id === activity.service_id);
    expect(service).toBeTruthy();

    try {
      // Premise self-check: the factory start is Monday 10:00 — the date
      // this test must prove PRESERVED (assert on the DB source of
      // truth, not the UI cache).
      const beforeRow = queryDBRow(`SELECT start FROM activities WHERE id='${activity.id}'`);
      expect(String(beforeRow!.start)).toContain('2026-06-01 10:00');

      // Reload to pick up the factory activity (mirrors scenarios 2/3/8/14/16)
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      const card = page.locator(`[data-testid="activity-${activity.id}"]`);
      await expect(card).toBeVisible();

      // 2. ACTION — open the modal, change ONLY the time part of the
      //    date-time field (same date; instant-patch fires on the change).
      await clickActivityCard(page, card);

      const patchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'PATCH' &&
          r.url().includes(`/api/v1/activities/${activity.id}`),
        { timeout: 15_000 },
      );
      const refetchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'GET' &&
          r.url().includes('/api/v1/activities') &&
          r.url().includes(`date_from=${SEED_WEEK_MONDAY}`),
        { timeout: 15_000 },
      );
      await page.locator('[data-testid="input-datetime"]').fill(MOVE_TO);

      // 3. VERIFY UI — the toast names the SAME date with the NEW time.
      await patchDone;
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Сохранено' });
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(`${service!.title} — понедельник, 1 июня, 12:30`);

      // The card never leaves its Monday column — asserted AFTER the
      // post-invalidation refetch landed (a distorted date would have
      // moved it out of day-column-0).
      await refetchDone;
      await expect(
        page
          .locator('[data-testid="day-column-0"]')
          .locator(`[data-testid="activity-${activity.id}"]`),
      ).toBeVisible();

      // Gate B: the modal stays open on a date-time patch outcome.
      await expect(page.locator('[data-testid="activity-details-modal"]')).toBeVisible();

      // 4. VERIFY DB — the date survived, the time changed (SQLite
      //    datetime format: 'YYYY-MM-DD HH:MM:SS.ffffff').
      const row = queryDBRow(`SELECT start FROM activities WHERE id='${activity.id}'`);
      expect(String(row!.start)).toContain('2026-06-01 12:30');
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  // ── Scenario 19 (GH #553 US-5): open + close the edit form WITHOUT
  //    changes — not a single PATCH leaves the page. Instant-patch fields
  //    fire only on change, so the counter must stay empty across
  //    open → settle → close → settle. Counting uses network events
  //    (page.on('request')) — NOT route interception, which could alter
  //    behavior.

  test('19. US-5: open and close the form without changes — no PATCH request fires', async ({
    page,
    request,
  }) => {
    // 1. SETUP — factory activity on the seed week Monday.
    const activity = await createTestActivity(request);

    try {
      // Reload to pick up the factory activity (mirrors scenarios 2/3/8/14/16)
      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15000 });

      const card = page.locator(`[data-testid="activity-${activity.id}"]`);
      await expect(card).toBeVisible();

      // Network-event counter: every PATCH the page issues is recorded
      // verbatim; page behavior is completely untouched.
      const patchUrls: string[] = [];
      page.on('request', (req) => {
        if (req.method() === 'PATCH') patchUrls.push(req.url());
      });

      // 2. ACTION — open the modal, let the form settle, close it — no
      //    field is touched.
      await clickActivityCard(page, card);
      await expect(page.locator('[data-testid="settings-tab"]')).toBeVisible();
      await expect(page.locator('[data-testid="input-datetime"]')).not.toHaveValue('');
      await closeModal(page);

      // Observation window for the negative assertion (class 2): the
      // patches are instant-on-change, so any PATCH past this point
      // would be a genuine «fires on open/close» bug — 500ms makes
      // «never» observable rather than «not yet».
      await page.waitForTimeout(500);

      // 3. VERIFY — zero PATCHes of any kind left the page.
      expect(
        patchUrls,
        `PATCH fired on a no-change open/close: ${patchUrls.join(', ')}`,
      ).toEqual([]);
    } finally {
      // CLEANUP — always runs, even if test fails
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  test('20. US-6 (GH #761): the «Записался онлайн» icon — on a site record, absent on a staff record', async ({
    page,
    request,
  }) => {
    const seeded: Awaited<ReturnType<typeof createTestClient>>[] = [];
    let activity: any = null;
    const records: any[] = [];
    try {
      const online = await createTestClient(request, { name: 'us6-online' });
      const staff = await createTestClient(request, { name: 'us6-staff' });
      seeded.push(online, staff);
      activity = await createTestActivity(request);
      const siteRecord = await createTestRecord(request, activity.id, online.id);
      const staffRecord = await createTestRecord(request, activity.id, staff.id);
      records.push(siteRecord, staffRecord);
      // Provenance is not a wire field (records.md): the staff API has no way
      // to set it — the site marker is planted by a direct update.
      queryDB(`UPDATE records SET source = 'site' WHERE id = '${siteRecord.id}'`);

      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15_000 });
      await openModal(page, { recordId: siteRecord.id });

      const siteTab = page.locator(`[data-testid="tab-client-${siteRecord.id}"]`);
      await expect(siteTab).toBeVisible({ timeout: 15_000 });
      await expect(siteTab).toContainText('us6-online');
      const icon = siteTab.locator('[data-testid="icon-online-booking"]');
      await expect(icon).toHaveCount(1);
      await expect(icon).toHaveAttribute('aria-label', 'Записался онлайн');

      const staffTab = page.locator(`[data-testid="tab-client-${staffRecord.id}"]`);
      await expect(staffTab).toContainText('us6-staff');
      await expect(staffTab.locator('[data-testid="icon-online-booking"]')).toHaveCount(0);
    } finally {
      for (const record of records) await cleanupRecord(request, record.id);
      if (activity) await cleanup(request, `/api/v1/activities/${activity.id}`);
      for (const c of seeded) {
        await cleanup(request, `/api/v1/clients/${c.id}`);
      }
    }
  });
});
