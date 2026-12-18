import { test, expect } from '../fixtures/test';
import type { Page } from '@playwright/test';
import { installReferenceWeekClock, clickActivityCard } from '../fixtures/helpers';
import { resolveBackendUrl } from '../lib/backend-url';
import { createTestActivity, cleanup } from '../fixtures/factories';
import { queryDBRow, queryDBRows } from '../fixtures/db-query';
import { SEED_WEEK_MONDAY, addDaysIso } from '../fixtures/seed-week';
import { gotoMobileScheduleDay, MOBILE_VIEWPORT } from './helpers';
import { pickComboboxOption } from '../helpers/combobox';
import { locationCheckByTitle } from '../helpers/location-group';

const BACKEND = resolveBackendUrl();

/**
 * #808 Task 7 (part b) — completing User Scenarios 2–3 on the mobile
 * schedule (spec lines 135–136). The ENTRY points and prefill were proven
 * by the Task 5 day spec (form opens, substitution checked); this spec
 * walks each flow TO THE APPLIED OUTCOME:
 *
 *   Scenario 2 «Создать запись с телефона»:
 *     - LONG-PRESSING (1000ms since acceptance 18.12; the simple tap does
 *       nothing) an EMPTY slot in a mobile day column opens the create form
 *       FULLSCREEN (Task 7a stage: the container spans the 390×844
 *       viewport), the slot's location pre-checked and date/time prefilled;
 *       saving (service → master, capacity autofilled by the single-hall
 *       rule §4.2) closes the modal and the new card renders in the mobile
 *       grid (same day column);
 *     - the header «+» opens the SAME form with NO substitution; choosing
 *       a hall + the minimum fields and saving lands the card in the
 *       (previously idle) hall's column.
 *   Scenario 3 «Перенести или отменить запись с телефона»:
 *     - tapping an activity card opens the details FULLSCREEN — on the
 *       «Записи» tab (the mobile default since acceptance 18.12); the
 *       settings live on the «Настройка» tab, so both flows below tap it
 *       first; editing the datetime transfers the activity (instant PATCH,
 *       desktop test 16–18 mechanics) and the card sits on the new day in
 *       the mobile grid;
 *     - the modal's «Удалить активность» (settings tab ONLY on mobile since
 *       acceptance 18.12) cancels it through the shared deferred-delete
 *       pipeline (undo toast → commit DELETE → card gone), exactly the
 *       desktop S1m flow.
 *
 * Per the spec's E2E split, form/dialog INTERNALS (validation, dependency
 * trees, undo mechanics) stay with the desktop e2e — here only «точка
 * входа → форма/диалог открыт → действие применилось».
 *
 * Data rules of the sibling mobile specs apply: the reference week is the
 * seed's fixed Monday (installReferenceWeekClock in beforeEach), every
 * expectation is computed from the DB by business keys (no literal seed
 * ids), disposable activities come from the repo factories (createTestActivity
 * → locations[0] = idle «Альпика», Monday 10:00) and are cleaned via API in
 * finally; the per-test seed reset (fixtures/test) restores canon anyway.
 */

/** The drilled-into day: the seed's reference Monday. */
const SEED_DAY = SEED_WEEK_MONDAY;
/** Transfer target: Tuesday of the reference week (grid-aligned 14:00). */
const TUESDAY = addDaysIso(SEED_WEEK_MONDAY, 1);

/** Default grid geometry (GridSettingsContext defaults + GRID_FREQUENCY_DEFAULT). */
const GRID_START_MINUTES = 9 * 60;
const GRID_FREQUENCY_MINUTES = 30;

/** Sub-pixel room for the fullscreen box-fit assertions (dvh/rounding drift). */
const BOX_EPSILON = 2;

/** Day-window predicate shared by the fixture queries. */
const ON_SEED_DAY = `substr(a.start, 1, 10) = '${SEED_DAY}'`;

interface DayLocation {
  id: string;
  /** Full directory title — the create-form checkbox label text. */
  title: string;
}

/** A location's default capacity from the DB truth (0/NULL = no default). */
function locationCapacity(locationId: string): number {
  const row = queryDBRow(`SELECT capacity FROM locations WHERE id='${locationId}'`);
  return Number(row?.capacity ?? 0);
}

/**
 * Split the location dictionary into busy/idle on the seed day, both in
 * dictionary order. Mirrors MobileDayView's busyLocations computation
 * (the day-view spec's twin helper — kept file-local per the mobile
 * helpers' «each spec's specifics stay in its file» rule).
 */
function resolveDayLocations(): { busy: DayLocation[]; idle: DayLocation[] } {
  const rows = queryDBRows(
    `SELECT l.id AS id, l.title AS title,
            EXISTS (SELECT 1 FROM activities a WHERE a.location_id = l.id AND ${ON_SEED_DAY}) AS busy
     FROM locations l
     ORDER BY l.title`,
  );
  if (rows.length === 0) throw new Error('record spec: the location dictionary is empty');
  const busy = rows.filter((r) => Number(r.busy) === 1);
  const idle = rows.filter((r) => Number(r.busy) !== 1);
  if (busy.length === 0) throw new Error('record spec: the seed day has no busy locations');
  if (idle.length === 0) throw new Error('record spec: the seed day has no idle location');
  return { busy, idle } as { busy: DayLocation[]; idle: DayLocation[] };
}

/** Starts+durations (minutes from midnight) of the day's activities in a location. */
function dayActivitySpans(locationId: string): Array<{ start: number; duration: number }> {
  const rows = queryDBRows(
    `SELECT a.start AS start, a.duration AS duration
     FROM activities a
     WHERE a.location_id = '${locationId}' AND ${ON_SEED_DAY}`,
  );
  return rows.map((r) => {
    const m = / (\d{2}):(\d{2}):/.exec(String(r.start));
    if (!m) throw new Error(`record spec: unparsable activity start ${r.start}`);
    return { start: Number(m[1]) * 60 + Number(m[2]), duration: Number(r.duration) };
  });
}

/** First grid slot index whose vertical range no activity overlaps. */
function firstFreeSlotIndex(locationId: string): number {
  const spans = dayActivitySpans(locationId);
  for (let i = 0; i < 24; i++) {
    const slotStart = GRID_START_MINUTES + i * GRID_FREQUENCY_MINUTES;
    const slotEnd = slotStart + GRID_FREQUENCY_MINUTES;
    if (!spans.some((s) => s.start < slotEnd && s.start + s.duration > slotStart)) return i;
  }
  throw new Error(`record spec: location ${locationId} has no free slot in the default grid`);
}

/** Slot minutes → the datetime-local value the create form prefills. */
function slotDatetimeValue(slotIndex: number): string {
  const minutes = GRID_START_MINUTES + slotIndex * GRID_FREQUENCY_MINUTES;
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${SEED_DAY}T${hh}:${mm}`;
}

/** SQLite `start` storage prefix for a datetime-local value ('T' → space). */
const startPrefix = (datetimeLocal: string) => datetimeLocal.replace('T', ' ');

/** The undo toast that carries the deferred-delete message (#94 countdown). */
function undoToast(page: Page) {
  return page.locator('[data-testid="toast-info"]').filter({ hasText: 'Удалено. Отменить' });
}

/**
 * COMMIT-DELETE listener: the deferred commit carries a JSON body
 * (`expected`); the click's dry-run (?dry_run=true) has none —
 * postData() === null, so the predicate cannot match the preview
 * (activity-deferred-delete.spec.ts idiom).
 */
function commitDeleteWait(page: Page, activityId: string) {
  return page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v1/activities/${activityId}`) &&
      r.request().method() === 'DELETE' &&
      r.request().postData() !== null,
    { timeout: 20_000 },
  );
}

/**
 * Assert the create/details modal is the FULLSCREEN mobile stage (Task 7a):
 * the container spans the 390×844 viewport, anchored at (0, 0) — the
 * records.spec geometry asserts, applied to the schedule modal.
 */
async function expectFullScreenStage(page: Page): Promise<void> {
  const container = page.getByTestId('activity-details-modal-container');
  await expect(container).toBeVisible();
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
}

test.describe('#808 сценарии 2–3 — создание, перенос и отмена записи с телефона', () => {
  test.beforeEach(async ({ page }) => {
    // Pin «today» to the seed's reference Monday (install-before-goto) —
    // the sibling mobile specs' rule.
    await installReferenceWeekClock(page);
  });

  test('scenario 2: empty-slot long-press → fullscreen create form → save → the new card renders in the tapped column', async ({
    page,
    request,
  }) => {
    // The column to tap: a busy location whose FIRST grid slot (09:00) is
    // free AND which carries a default capacity ≥ 1 — the single-hall rule
    // §4.2 autofills it, unblocking «Создать» without manual capacity input
    // (seed: «Гранд Отель Поляна», busy 10:00+3h).
    const { busy } = resolveDayLocations();
    const target = busy.find(
      (l) => firstFreeSlotIndex(l.id) === 0 && locationCapacity(l.id) >= 1,
    );
    if (!target) {
      throw new Error('record spec: no busy location with a free 09:00 slot and default capacity');
    }
    const prefill = slotDatetimeValue(0);
    const createdQuery = (extra: string) =>
      queryDBRows(
        `SELECT id, location_id FROM activities
         WHERE substr(start,1,16)='${startPrefix(prefill)}' AND ${extra}`,
      );
    const sameStartBefore = createdQuery(`location_id='${target.id}'`).length;

    // Locations mode pinned — the URL hook defaults ?view=day to col=masters
    // (the desktop #138 default the mobile day view follows), and every
    // location-column locator below depends on it.
    await gotoMobileScheduleDay(page, SEED_DAY, 'locations');

    let createdId: string | undefined;
    try {
      // Mobile entry: LONG-PRESS the EMPTY slot (1300ms > LONG_PRESS_MS
      // 1000 — the simple tap does nothing since acceptance 18.12; the
      // dispatched pointerdown/up idiom, same as the day spec).
      const slot = page.getByTestId(`mobile-day-slot-${target.id}-0`);
      await expect(slot).toBeVisible();
      await slot.dispatchEvent('pointerdown');
      await page.waitForTimeout(1300);
      await slot.dispatchEvent('pointerup');

      // The shared create form opens as the FULLSCREEN stage.
      const container = page.getByTestId('activity-details-modal-container');
      await expect(page.getByTestId('activity-details-modal')).toBeVisible();
      await expectFullScreenStage(page);

      // Slot substitution: the tapped column's hall pre-checked, the slot's
      // calendar date+time prefilled (the day spec proves the same prefills
      // — re-asserted here as the flow's premise, not as its subject).
      await expect(locationCheckByTitle(container, target.title)).toBeChecked();
      await expect(page.getByTestId('create-datetime')).toHaveValue(prefill);

      // Minimum fields of the desktop create flow: service → master (the
      // service autofills the duration; the checked hall autofills the
      // capacity — asserted, since an empty capacity would block «Создать»).
      const service = await pickComboboxOption(page, 'create-service');
      await pickComboboxOption(page, 'create-master');
      await expect(page.getByTestId('create-capacity')).toHaveValue(
        String(locationCapacity(target.id)),
      );

      await page.getByTestId('btn-create-activity').tap();
      // Success toast names the created service (CreateActivityTab «Создано:»).
      await expect(
        page.locator('[data-testid="toast-info"]').filter({ hasText: `Создано: ${service.label}` }),
      ).toBeVisible();
      // The modal closes on full success.
      await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);

      // The created row: exactly one more activity on the prefilled start
      // in the checked hall carrying the picked service.
      const createdRows = createdQuery(`location_id='${target.id}' AND service_id='${service.id}'`);
      expect(createdRows).toHaveLength(sameStartBefore + 1);
      createdId = String(createdRows[createdRows.length - 1].id);

      // The new card renders in the MOBILE grid — the tapped day column.
      const column = page.getByTestId(`mobile-day-location-${target.id}`);
      await expect(column.getByTestId(`activity-${createdId}`)).toBeVisible();
    } finally {
      if (createdId) await cleanup(request, `/api/v1/activities/${createdId}`);
    }
  });

  test('scenario 2b: header «+» → fullscreen create WITHOUT substitution → save → the card renders in the chosen hall column', async ({
    page,
    request,
  }) => {
    // The hall to choose: an IDLE location with a default capacity ≥ 1 —
    // its column does not exist yet, so the saved card must MOUNT it
    // (the strongest form of «карточка появляется в сетке»; seed: «Альпика»).
    const { idle } = resolveDayLocations();
    const target = idle.find((l) => locationCapacity(l.id) >= 1);
    if (!target) throw new Error('record spec: no idle location with a default capacity');
    const directorySize = Number(queryDBRow('SELECT COUNT(*) AS c FROM locations')!.c);

    await gotoMobileScheduleDay(page, SEED_DAY, 'locations');

    let createdId: string | undefined;
    try {
      // Mobile entry: the header «+» (self-filled on /schedule below md).
      const createBtn = page.getByTestId('mobile-create-btn');
      await expect(createBtn).toBeVisible();
      await createBtn.tap();

      await expect(page.getByTestId('activity-details-modal')).toBeVisible();
      await expectFullScreenStage(page);
      const container = page.getByTestId('activity-details-modal-container');

      // No substitution: the full dictionary renders, NOTHING pre-checked
      // (the settle anchor is the directory count).
      const checks = page.locator(
        '[data-testid="create-location"] [data-testid="create-location-check"]',
      );
      await expect(checks).toHaveCount(directorySize);
      for (let i = 0; i < directorySize; i++) {
        await expect(checks.nth(i)).not.toBeChecked();
      }

      // No slot minutes — the form prefills the selected day at 00:00, which
      // sits OUTSIDE the rendered day grid (starts 09:00): set a grid-visible
      // time so the saved card can appear in the mobile grid at all.
      await page.getByTestId('create-datetime').fill(slotDatetimeValue(0));
      await expect(page.getByTestId('create-datetime')).toHaveValue(slotDatetimeValue(0));

      // Minimum fields: location chosen explicitly + service → master.
      const service = await pickComboboxOption(page, 'create-service');
      await pickComboboxOption(page, 'create-master');
      await locationCheckByTitle(container, target.title).check();
      await expect(page.getByTestId('create-capacity')).toHaveValue(
        String(locationCapacity(target.id)),
      );

      await page.getByTestId('btn-create-activity').tap();
      await expect(
        page.locator('[data-testid="toast-info"]').filter({ hasText: `Создано: ${service.label}` }),
      ).toBeVisible();
      await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);

      // The created row: exactly one more activity at the chosen start in
      // the chosen hall (the idle hall had none).
      const createdRows = queryDBRows(
        `SELECT id, location_id FROM activities
         WHERE substr(start,1,16)='${startPrefix(slotDatetimeValue(0))}'
           AND location_id='${target.id}' AND service_id='${service.id}'`,
      );
      expect(createdRows).toHaveLength(1);
      createdId = String(createdRows[0].id);

      // The previously IDLE hall's column mounts with the new card.
      const column = page.getByTestId(`mobile-day-location-${target.id}`);
      await expect(column.getByTestId(`activity-${createdId}`)).toBeVisible();
    } finally {
      if (createdId) await cleanup(request, `/api/v1/activities/${createdId}`);
    }
  });

  test('scenario 3: card → fullscreen details → transfer to another day → the card lands on the new day', async ({
    page,
    request,
  }) => {
    // Factory activity: seed Monday 10:00 in locations[0] (idle «Альпика»).
    const activity = await createTestActivity(request);
    // The service's API title feeds the expected toast text (transformService:
    // title → name; the desktop transfer tests use the same mirror).
    const servicesResp = await request.get(`${BACKEND}/api/v1/services`);
    const servicesJson = await servicesResp.json();
    const services: Array<{ id: string; title: string }> = servicesJson.items || servicesJson;
    const service = services.find((s) => s.id === activity.service_id);
    expect(service).toBeTruthy();
    const locationId = String(
      queryDBRow(`SELECT location_id FROM activities WHERE id='${activity.id}'`)!.location_id,
    );
    /** Grid-aligned target — the instant-patch payload is exactly this. */
    const MOVE_TO = `${TUESDAY}T14:00`;

    try {
      await gotoMobileScheduleDay(page, SEED_DAY, 'locations');
      const column = page.getByTestId(`mobile-day-location-${locationId}`);
      const card = column.getByTestId(`activity-${activity.id}`);
      await expect(card).toBeVisible();

      // Mobile entry: tap the record's card → the details modal.
      await clickActivityCard(page, card);
      await expect(page.getByTestId('activity-details-modal')).toBeVisible();
      // Details mode is the fullscreen stage too (the scenario 3 proof).
      await expectFullScreenStage(page);

      // Acceptance 18.12: the mobile default tab is «Записи»; the datetime
      // field lives on «Настройка» — the fixed strip's tab switch (a real
      // tap: it pushes a history entry, the ✕ below unwinds them all).
      const settingsTab = page.getByTestId('tab-settings');
      await expect(settingsTab).toBeVisible();
      await settingsTab.tap();

      // Transfer the desktop way: the datetime edit instant-patches.
      const patchDone = page.waitForResponse(
        (r) =>
          r.request().method() === 'PATCH' &&
          r.url().includes(`/api/v1/activities/${activity.id}`),
        { timeout: 15_000 },
      );
      await page.getByTestId('input-datetime').fill(MOVE_TO);
      await patchDone;

      // Success toast names the chosen date (GH #553: «Сохранено: …»).
      const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: 'Сохранено' });
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(`${service!.title} — вторник, 2 июня, 14:00`);

      // DB: the activity starts on the chosen date-time.
      const row = queryDBRow(`SELECT start FROM activities WHERE id='${activity.id}'`);
      expect(String(row!.start)).toContain(`${TUESDAY} 14:00`);

      // Close the details (mobile: the ✕ button — the fullscreen stage has
      // no free backdrop corner) and land on the target day: the card sits
      // in ITS hall column there (a fresh navigation = server truth).
      await page
        .getByTestId('activity-details-modal-container')
        .getByTestId('modal-close-btn')
        .tap();
      await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
      // The TARGET-day navigation needs the locations mode too (the URL
      // hook defaults ?view=day to col=masters — the column locator below).
      await gotoMobileScheduleDay(page, TUESDAY, 'locations');
      await expect(
        page
          .getByTestId(`mobile-day-location-${locationId}`)
          .getByTestId(`activity-${activity.id}`),
      ).toBeVisible();
    } finally {
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  test('scenario 3: card → fullscreen details → «Удалить активность» → card removed after the deferred commit', async ({
    page,
    request,
  }) => {
    // Factory activity on the seed Monday (idle hall — a clean delete: no
    // records → dry-run 204 → optimistic removal + undo toast → commit).
    const activity = await createTestActivity(request);
    const locationId = String(
      queryDBRow(`SELECT location_id FROM activities WHERE id='${activity.id}'`)!.location_id,
    );

    try {
      await gotoMobileScheduleDay(page, SEED_DAY, 'locations');
      const card = page
        .getByTestId(`mobile-day-location-${locationId}`)
        .getByTestId(`activity-${activity.id}`);
      await expect(card).toBeVisible();

      // Listener BEFORE the click: the COMMIT delete (non-null body).
      const commitWait = commitDeleteWait(page, activity.id);

      // Mobile entry: tap the record's card → the details modal.
      await clickActivityCard(page, card);
      await expect(page.getByTestId('activity-details-modal')).toBeVisible();

      // Acceptance 18.12: on mobile the footer «Удалить активность» renders
      // ONLY on the «Настройка» tab (the default «Записи» tab has no footer)
      // — the fixed strip's tab switch first.
      const settingsTab = page.getByTestId('tab-settings');
      await expect(settingsTab).toBeVisible();
      await settingsTab.tap();

      // The modal footer «Удалить активность» routes into the SAME deferred
      // pipeline as the desktop (S1m): the modal closes immediately, the
      // undo toast fires, the commit lands at the window end.
      await page.getByTestId('btn-delete-activity').tap();
      await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
      await expect(undoToast(page)).toBeVisible();
      const commit = await commitWait;
      expect(commit.status()).toBe(204);

      // The card is gone from the mobile grid; the DB row is gone too.
      await expect(card).toHaveCount(0);
      expect(queryDBRow(`SELECT id FROM activities WHERE id='${activity.id}'`)).toBeNull();
    } finally {
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });
});
