import { test, expect } from '../fixtures/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { installReferenceWeekClock } from '../fixtures/helpers';
import { resolveBackendUrl } from '../lib/backend-url';
import {
  createTestClient,
  createTestActivity,
  createTestRecord,
  cleanup,
  cleanupRecord,
} from '../fixtures/factories';
import { SEED_WEEK_MONDAY, addDaysIso } from '../fixtures/seed-week';
import { MOBILE_VIEWPORT } from './helpers';

const BACKEND = resolveBackendUrl();

/**
 * #808 Task 6 (part 2) — User Scenario 4 «Посмотреть список записей
 * с телефона» (spec «Записи (/records)», plan Task 6 DoD):
 *   - below md the table is replaced by record cards (client, service/
 *     activity, date-time, master, status badge, price); an empty result
 *     shows the unified «Нет записей» empty state;
 *   - a card tap opens the details FULLSCREEN (the opted-in Modal stage:
 *     full height, max-w removed, safe-area paddings); closing clears the
 *     selection; the desktop 360px side panel never renders below md;
 *   - ClientQuickCard opens ABOVE the fullscreen details; closing it
 *     returns to the same record's details;
 *   - RecordsFilters collapse into a session-only disclosure section
 *     (default collapsed; applied values keep living in the URL);
 *   - the UNCHANGED DeleteDialog fits the 390px viewport.
 *
 * Data comes from the repo factories (client + activity + record created
 * via API after globalSetup's canonical seed reset); every assertion is
 * scoped to the factory ids/names — the seed itself carries records on the
 * reference week, so list-length assertions are never absolute. Display
 * strings (client/service/master/status/date/price) are mirrored from the
 * denormalized /records/view response, not from literals.
 */

/** Thursday of the seed week — the second record's day (filter contrast). */
const SEED_THURSDAY = addDaysIso(SEED_WEEK_MONDAY, 3);

/** Sub-pixel room for the 390px box-fit assertions (dvh/rounding drift). */
const BOX_EPSILON = 2;

/** The fields the card and the details body render (subset of RecordView). */
interface RecordViewLite {
  id: string;
  client_name: string | null;
  service_title: string | null;
  master_name: string | null;
  activity_start: string | null;
  status: string;
  visits: Array<{ id: string; price: number }>;
}

/**
 * One client + activity (seed reference Monday 10:00 by default) + record
 * chain — the exact desktop records.spec idiom (see its test 22/23 setup).
 * `activityOverrides.start` moves the record's day (test 4's contrast).
 */
async function createRecordChain(
  api: APIRequestContext,
  clientName: string,
  activityOverrides?: Record<string, unknown>,
) {
  const client = await createTestClient(api, { name: clientName });
  const activity = await createTestActivity(api, activityOverrides);
  const record = await createTestRecord(api, activity.id, client.id);
  return { client, activity, record };
}

/**
 * Set one visit's status (PUT /visits/{id}/status) — the server re-derives
 * the record status from it (domain rule: record status is display-only).
 */
async function setVisitStatus(
  api: APIRequestContext,
  visitId: string,
  status: 'waiting' | 'visited' | 'missed' | 'cancelled',
) {
  const resp = await api.put(`${BACKEND}/api/v1/visits/${visitId}/status`, {
    data: { status },
  });
  expect(resp.ok()).toBeTruthy();
}

/** Read the denormalized view row for one record (the card's data source). */
async function fetchRecordView(
  api: APIRequestContext,
  recordId: string,
): Promise<RecordViewLite> {
  const resp = await api.get(`${BACKEND}/api/v1/records/view?per_page=100`);
  expect(resp.ok()).toBeTruthy();
  const body = (await resp.json()) as { items: RecordViewLite[] };
  const row = body.items.find((i) => i.id === recordId);
  if (!row) throw new Error(`mobile records spec: view row ${recordId} not found`);
  return row;
}

/**
 * Mirror of recordColumns.formatDateRu (day numeric + long month, ru-RU) as
 * a whitespace-tolerant regex — the DOM may carry NBSP where the mirror
 * computes a plain space. The mirror makes the SAME COMBINED format call as
 * the component: requesting month ALONE yields the nominative («июнь»),
 * while the day+month format context yields the genitive actually rendered
 * («июня») — first-run RED proof for exactly this distinction.
 */
function expectedDateLabel(activityStart: string): RegExp {
  const isoDate = activityStart.slice(0, 10);
  const d = new Date(`${isoDate}T00:00:00`);
  const label = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  return new RegExp(label.split(/\s+/).join('\\s*'));
}

/**
 * Mobile landing for /records: the desktop waitForRecordsReady waits for a
 * `table`, which the mobile JS branch never renders — the landing marker
 * here is the first MOBILE surface (a card or the mobile empty state), plus
 * the composite /records/view response (registered BEFORE the goto, like
 * the desktop helper).
 */
async function gotoMobileRecords(page: Page, query = '') {
  const viewResponse = page.waitForResponse(
    (resp) => resp.url().includes('/api/v1/records/view') && resp.status() === 200,
    { timeout: 60_000 },
  );
  await page.goto(`/records${query}`);
  await page.waitForSelector('h1:has-text("Управление записями")', { timeout: 60_000 });
  await page.waitForSelector(
    '[data-testid="records-mobile-empty"], [data-testid^="record-card-"]',
    { timeout: 30_000 },
  );
  await viewResponse;
}

/** `from`/`to` page-URL pair (useRecordsUrlState ports the legacy ?from=&to=). */
function periodUrlPair(page: Page): string {
  const params = new URL(page.url()).searchParams;
  return `${params.get('from') ?? ''}|${params.get('to') ?? ''}`;
}

/** Assert a bounding box lies fully inside the given viewport (390×844). */
function expectBoxWithinViewport(
  box: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
  label: string,
) {
  expect(box.x, `${label}: x ≥ 0`).toBeGreaterThanOrEqual(-BOX_EPSILON);
  expect(box.y, `${label}: y ≥ 0`).toBeGreaterThanOrEqual(-BOX_EPSILON);
  expect(
    box.x + box.width,
    `${label}: right edge ≤ viewport width`,
  ).toBeLessThanOrEqual(viewport.width + BOX_EPSILON);
  expect(
    box.y + box.height,
    `${label}: bottom edge ≤ viewport height`,
  ).toBeLessThanOrEqual(viewport.height + BOX_EPSILON);
}

test.describe('#808 scenario 4 — записи на мобильном', () => {
  test.beforeEach(async ({ page }) => {
    // Pin «today» to the seed's reference Monday (install-before-goto) —
    // the default records period (page-clock week) then covers the factory
    // records without widening any filters (desktop records.spec rule, #422).
    await installReferenceWeekClock(page);
  });

  test('cards replace the table — same data vocabulary; empty result shows «Нет записей»', async ({
    page,
    request,
  }) => {
    // ≥2 records, ≥2 different statuses: A's visit → visited («Посетил»),
    // B stays on the created default waiting («Ожидание»).
    const stamp = Date.now();
    const { client: clientA, record: recordA } = await createRecordChain(
      request,
      `MobCardA-${stamp}`,
    );
    const { client: clientB, record: recordB } = await createRecordChain(
      request,
      `MobCardB-${stamp}`,
    );
    await setVisitStatus(request, recordA.visits[0].id, 'visited');
    const viewA = await fetchRecordView(request, recordA.id);
    const viewB = await fetchRecordView(request, recordB.id);
    const priceA = viewA.visits.reduce((s, v) => s + v.price, 0);

    try {
      await gotoMobileRecords(page);

      // The mobile JS branch renders NO desktop table at all (the two
      // markups never coexist — RecordsTable `mobileContent` gate).
      await expect(page.locator('table')).toHaveCount(0);

      const cardA = page.getByTestId(`record-card-${recordA.id}`);
      const cardB = page.getByTestId(`record-card-${recordB.id}`);
      await expect(cardA).toBeVisible();
      await expect(cardB).toBeVisible();

      // Card A — every field the card promises, mirrored from the view row:
      // client, service/activity, date-time, master, status badge, price.
      await expect(cardA).toContainText(viewA.client_name ?? '—');
      await expect(cardA).toContainText(viewA.service_title ?? '—');
      await expect(cardA).toContainText(viewA.master_name ?? '—');
      await expect(cardA).toContainText(expectedDateLabel(viewA.activity_start ?? ''));
      await expect(cardA).toContainText('10:00'); // activity start time
      await expect(
        cardA.locator('[data-testid="status-badge-visited"]'),
      ).toBeVisible(); // the PUT-derived status, not the created default
      // ru-RU grouping: 3500 renders «3 500₽» — the mirror mirrors the SAME
      // toLocaleString and tolerates the separator width (NBSP vs space).
      const priceLabel = priceA.toLocaleString('ru-RU');
      await expect(cardA).toContainText(
        new RegExp(`${priceLabel.split(/\s/).join('\\s*')}\\s*₽`),
      );

      // Card B — created default status (waiting → «Ожидание»).
      await expect(cardB).toContainText(viewB.client_name ?? '—');
      await expect(
        cardB.locator('[data-testid="status-badge-waiting"]'),
      ).toBeVisible();

      // Empty result: a deep-linked period with no records swaps the list
      // for the unified mobile empty state (cards gone, still no table).
      await gotoMobileRecords(page, '?from=2020-01-01&to=2020-01-02');
      const empty = page.getByTestId('records-mobile-empty');
      await expect(empty).toBeVisible();
      await expect(empty).toHaveText('Нет записей');
      await expect(page.locator('[data-testid^="record-card-"]')).toHaveCount(0);
      await expect(page.locator('table')).toHaveCount(0);
    } finally {
      await cleanupRecord(request, recordA.id);
      await cleanupRecord(request, recordB.id);
      await cleanup(request, `/api/v1/clients/${clientA.id}`);
      await cleanup(request, `/api/v1/clients/${clientB.id}`);
    }
  });

  test('card tap opens FULLSCREEN details; close clears the selection; no 360px side panel', async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    const { client, record } = await createRecordChain(request, `MobDetails-${stamp}`);
    const view = await fetchRecordView(request, record.id);

    try {
      await gotoMobileRecords(page);
      const card = page.getByTestId(`record-card-${record.id}`);
      await expect(card).toBeVisible();
      await card.tap();

      // The fullscreen stage: shared Modal overlay + opted-in container.
      const overlay = page.getByTestId('record-details-modal');
      const container = page.getByTestId('record-details-modal-container');
      await expect(overlay).toBeVisible();
      await expect(container).toBeVisible();

      // Fullscreen geometry: the container spans the viewport (100dvh, max-w
      // removed) — width ≈ 390, height ≈ 844, anchored at (0, 0).
      const box = await container.boundingBox();
      expect(box, 'fullscreen container has a bounding box').not.toBeNull();
      expect(Math.abs(box!.width - MOBILE_VIEWPORT.width), 'width ≈ 390').toBeLessThanOrEqual(
        BOX_EPSILON,
      );
      expect(Math.abs(box!.height - MOBILE_VIEWPORT.height), 'height ≈ 844').toBeLessThanOrEqual(
        BOX_EPSILON,
      );
      expect(Math.abs(box!.x), 'x ≈ 0').toBeLessThanOrEqual(BOX_EPSILON);
      expect(Math.abs(box!.y), 'y ≈ 0').toBeLessThanOrEqual(BOX_EPSILON);

      // The details show THE TAPPED record's data (shared RecordDetailsBody).
      await expect(container).toContainText(view.client_name ?? '—');
      await expect(container).toContainText(view.service_title ?? '—');
      await expect(container).toContainText(view.master_name ?? '—');

      // The desktop side panel (360px, `selectedRecord && !mobileContent`)
      // is NOT rendered below md — asserted WITH a live selection, the only
      // state in which the panel could exist at all.
      await expect(page.locator('[class*="w-[360px]"]')).toHaveCount(0);

      // Close via the shared modal close button (scoped to the container —
      // the quick card of test 3 carries its own modal-close-btn).
      await container.getByTestId('modal-close-btn').tap();
      await expect(overlay).toHaveCount(0);
      await expect(container).toHaveCount(0);
      // Closing cleared the selection; the list is still there.
      await expect(card).toBeVisible();
    } finally {
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  test('ClientQuickCard opens ABOVE the fullscreen details; closing returns to the same record', async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    const { client, record } = await createRecordChain(request, `MobQuick-${stamp}`);
    const view = await fetchRecordView(request, record.id);

    try {
      await gotoMobileRecords(page);
      const card = page.getByTestId(`record-card-${record.id}`);
      await expect(card).toBeVisible();
      await card.tap();

      const overlay = page.getByTestId('record-details-modal');
      const container = page.getByTestId('record-details-modal-container');
      await expect(overlay).toBeVisible();

      // The client name button inside the details body opens the quick card.
      await container
        .getByRole('button', { name: view.client_name ?? '—' })
        .tap();

      // Both modals alive at once — the quick card ABOVE the details.
      const quick = page.getByTestId('client-quick-card');
      await expect(quick).toBeVisible();
      await expect(overlay).toBeVisible();

      // Stacking proof: at the quick card's center the top element belongs
      // to IT, not to the details overlay underneath (same z-token — the
      // later sibling wins; this is what «поверх деталей» means).
      const quickBox = await quick.boundingBox();
      expect(quickBox, 'quick card has a bounding box').not.toBeNull();
      const coversDetails = await page.evaluate(
        ([cx, cy]) => {
          const el = document.elementFromPoint(cx as number, cy as number);
          return Boolean(el?.closest('[data-testid="client-quick-card"]'));
        },
        [quickBox!.x + quickBox!.width / 2, quickBox!.y + quickBox!.height / 2],
      );
      expect(coversDetails, 'quick card paints over the details').toBe(true);
      await expect(quick).toContainText(view.client_name ?? '—');

      // Close the quick card (its own close button) — the details survive
      // WITH THE SAME RECORD (service title still rendered).
      await quick.getByTestId('modal-close-btn').tap();
      await expect(quick).toHaveCount(0);
      await expect(overlay).toBeVisible();
      await expect(container).toContainText(view.service_title ?? '—');

      // Hygiene: close the details the usual way, nothing lingers.
      await container.getByTestId('modal-close-btn').tap();
      await expect(overlay).toHaveCount(0);
    } finally {
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });

  test('filters collapse into a session-only section; applied values stay in the URL', async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    // Two records on DIFFERENT days of the seed week — the narrowed period
    // (Monday only) must keep A and drop B.
    const { client: clientA, record: recordA } = await createRecordChain(
      request,
      `MobFilterA-${stamp}`,
    );
    const { client: clientB, record: recordB } = await createRecordChain(
      request,
      `MobFilterB-${stamp}`,
      { start: `${SEED_THURSDAY}T10:00:00` },
    );

    try {
      await gotoMobileRecords(page);
      const cardA = page.getByTestId(`record-card-${recordA.id}`);
      const cardB = page.getByTestId(`record-card-${recordB.id}`);
      await expect(cardA).toBeVisible();
      await expect(cardB).toBeVisible();

      // The mobile filter section mounts above the card list; the toggle
      // starts COLLAPSED with the bare label (nothing applied yet).
      const section = page.getByTestId('records-filters-section');
      const toggle = page.getByTestId('records-filters-toggle');
      const panel = page.getByTestId('records-filters-panel');
      await expect(section).toBeVisible();
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toHaveText('Фильтры');
      await expect(panel).toBeHidden(); // collapsed: max-md:hidden, not unmounted

      // Expand → the panel with the date inputs becomes visible.
      await toggle.tap();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(panel).toBeVisible();

      // Apply ONE filter — the period Sun May 31..Tue Jun 2: it covers the
      // Monday record (A) and excludes the Thursday one (B), and BOTH sides
      // differ from the pinned-clock defaults (Mon Jun 1 / Sun Jun 7). The
      // defaults matter: a fill whose value equals the input's effective
      // display value never fires a change (second-run RED: «от» settled at
      // the already-default «2026-06-01» → no URL write at all), so the
      // narrowed period must be written through NON-default sides.
      // The fills are also serialized by URL polls: each input's onChange
      // writes the FULL pair (setPeriod(explicitOther, value)) — filling
      // «до» before the first write committed reads a stale explicitFrom
      // and wipes the from side (first-run RED: URL settled at
      // "|2026-06-01").
      const fromDay = addDaysIso(SEED_WEEK_MONDAY, -1); // 2026-05-31, Sunday
      const toDay = addDaysIso(SEED_WEEK_MONDAY, 1); // 2026-06-02, Tuesday
      await page.getByLabel('Фильтр по дате от').fill(fromDay);
      await expect.poll(() => periodUrlPair(page), { timeout: 5_000 }).toBe(`${fromDay}|`);
      await page.getByLabel('Фильтр по дате до').fill(toDay);

      // The URL is the source of truth — Next.js router writes it async.
      await expect.poll(() => periodUrlPair(page), { timeout: 5_000 }).toBe(`${fromDay}|${toDay}`);

      // The list narrowed to the period: A stays, B's card unmounts.
      await expect(cardA).toBeVisible();
      await expect(cardB).toHaveCount(0);
      // The applied period counts as ONE filter in the toggle label.
      await expect(toggle).toHaveText('Фильтры · 1');

      // Collapse again — the APPLIED VALUE persists (URL + narrowed list).
      await toggle.tap();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(panel).toBeHidden();
      await expect.poll(() => periodUrlPair(page), { timeout: 5_000 }).toBe(`${fromDay}|${toDay}`);
      await expect(cardA).toBeVisible();
      await expect(cardB).toHaveCount(0);

      // Reload: collapsedness is SESSION-ONLY (collapsed again) while the
      // URL value (and the narrowed list it produces) persists. reload()
      // keeps the URL — only the re-render needs waiting for.
      await page.reload();
      await page.waitForSelector(
        'h1:has-text("Управление записями"), [data-testid="records-filters-toggle"]',
        { timeout: 30_000 },
      );
      const reloadedToggle = page.getByTestId('records-filters-toggle');
      await expect(reloadedToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('records-filters-panel')).toBeHidden();
      await expect.poll(() => periodUrlPair(page), { timeout: 5_000 }).toBe(`${fromDay}|${toDay}`);
      // Fresh mount: the narrowed period re-applies from the URL params.
      await expect(page.getByTestId(`record-card-${recordA.id}`)).toBeVisible();
      await expect(page.getByTestId(`record-card-${recordB.id}`)).toHaveCount(0);
    } finally {
      await cleanupRecord(request, recordA.id);
      await cleanupRecord(request, recordB.id);
      await cleanup(request, `/api/v1/clients/${clientA.id}`);
      await cleanup(request, `/api/v1/clients/${clientB.id}`);
    }
  });

  test('DeleteDialog fits the 390px viewport (unchanged centered modal)', async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    // Disposable record — the factory record always carries one visit, so
    // the delete dry-run is a non-empty dependency tree → DeleteDialog
    // (desktop records.spec test 22 idiom).
    const { client, record } = await createRecordChain(request, `MobDelete-${stamp}`);
    const view = await fetchRecordView(request, record.id);

    try {
      await gotoMobileRecords(page);
      const card = page.getByTestId(`record-card-${record.id}`);
      await expect(card).toBeVisible();
      await card.tap();

      // The REAL mobile delete path: the «Удалить» footer action inside the
      // fullscreen details (≥44px target) wires the SAME handleDelete the
      // desktop ⋯ menu item uses — the dry-run 409 opens the unchanged
      // centered DeleteDialog on the phone.
      const overlay = page.getByTestId('record-details-modal');
      const container = page.getByTestId('record-details-modal-container');
      await expect(overlay).toBeVisible();
      const deleteBtn = container.getByTestId('record-details-delete-btn');
      await expect(deleteBtn).toBeVisible();
      await expect(deleteBtn).toContainText('Удалить');
      await deleteBtn.tap();

      const dialog = page.getByTestId('delete-dialog');
      await expect(dialog).toBeVisible();

      // The dialog is the UNCHANGED centered modal and must fit the phone.
      const box = await dialog.boundingBox();
      expect(box, 'delete dialog has a bounding box').not.toBeNull();
      expectBoxWithinViewport(box!, MOBILE_VIEWPORT, 'delete dialog');

      // Its buttons are visible and in the viewport (Mode A: the record has
      // a visit → checkbox + confirm; confirm starts disabled until checked).
      const cancelBtn = page.getByTestId('delete-dialog-cancel-btn');
      const confirmBtn = page.getByTestId('delete-dialog-confirm-btn');
      const checkbox = page.getByTestId('delete-dialog-confirm-checkbox');
      await expect(cancelBtn).toBeVisible();
      await expect(checkbox).toBeVisible();
      await expect(confirmBtn).toBeVisible();
      await expect(confirmBtn).toBeDisabled();
      const cancelBox = await cancelBtn.boundingBox();
      const confirmBox = await confirmBtn.boundingBox();
      expect(cancelBox).not.toBeNull();
      expect(confirmBox).not.toBeNull();
      expectBoxWithinViewport(cancelBox!, MOBILE_VIEWPORT, 'cancel button');
      expectBoxWithinViewport(confirmBox!, MOBILE_VIEWPORT, 'confirm button');

      // Cancel — nothing is deleted (the desktop cleanup idiom: cancel, then
      // API cleanup in finally). Closing the dialog returns to the details
      // with the SAME record still open (the selection was never cleared).
      await cancelBtn.tap();
      await expect(dialog).toHaveCount(0);
      await expect(overlay).toBeVisible();
      // The details still show THE SAME record (service title from its row).
      await expect(container).toContainText(view.service_title ?? '—');

      // Hygiene: close the details the usual way; the list is intact.
      await container.getByTestId('modal-close-btn').tap();
      await expect(overlay).toHaveCount(0);
      await expect(card).toBeVisible();
    } finally {
      await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
    }
  });
});
