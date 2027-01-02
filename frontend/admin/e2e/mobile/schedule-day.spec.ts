import { test, expect } from '../fixtures/test';
import type { Page } from '@playwright/test';
import { installReferenceWeekClock, closeModal } from '../fixtures/helpers';
import { queryDBRows } from '../fixtures/db-query';
import { SEED_WEEK_MONDAY } from '../fixtures/seed-week';
import { gotoMobileScheduleDay, gotoMobileScheduleWeek, expectDesktopChromeAbsent } from './helpers';

/**
 * #808 Task 5 — scenario 1, part «День» (mobile day overview; spec
 * «Расписание — вид «День»», plan Task 5 DoD) + the creation ENTRIES of
 * scenarios 2–3 (form opening and prefill only — fullscreen geometry is
 * Task 7's, form submit is not part of this spec).
 *
 * Covered here:
 *   - tapping a day-column header in the mobile Week view drills into the
 *     Day view of that date (URL = source of truth: ?view=day&date= polled,
 *     not a bare address-bar read);
 *   - acceptance 18.12 (owner decision): the Day columns = the desktop
 *     mechanism — the topbar filter selection, ALL ACTIVE entities when the
 *     selection is empty. A location WITHOUT activities that day still has
 *     its (empty) column; every column header shows the entity NAME
 *     (shortTitle || title), and each busy column carries its own cards;
 *   - the day view is ALSO available «по мастерам» (?col=masters through
 *     the view selector) — the columns are ALL ACTIVE masters
 *     (`mobile-day-master-*`), and a LONG-PRESS (500ms fallback since 02.01; the simple tap does nothing) on an empty slot opens the create
 *     form with the COLUMN's entity substituted (locations mode → locationId
 *     pre-checked, masters mode → masterId preselected);
 *   - the desktop-only chrome (date arrows, stamp toggle) and both desktop
 *     grids (week `day-column-*`, day `day-view-column-*`) are absent below
 *     md (JS content branch); the view selector RENDERS on phones since
 *     acceptance 16.12;
 *   - scenario 2 entry: LONG-PRESSING an EMPTY slot in a day column opens
 *     the create form (activity-details-modal) with the tapped column's
 *     location pre-checked and the slot's calendar date+time;
 *   - a short tap on an empty slot does not open the create form.
 *
 * Data is resolved from the seeded reference week by business keys
 * (GH #491 style — SQL over the fixed Monday 2026-06-01), no literal seed
 * ids: 3 active locations exist, 2 are busy on the reference Monday
 * (Гранд Отель Поляна 10:00+180min, Поляна 1389 14:00+120min), Альпика is
 * idle — the idle column's presence (empty) and the busy columns' cards
 * are computed from these rows, not from literals.
 */

/** The drilled-into day: the seed's reference Monday. */
const SEED_DAY = SEED_WEEK_MONDAY;

/** Day-window predicate shared by all fixture queries. */
const ON_SEED_DAY = `substr(a.start, 1, 10) = '${SEED_DAY}'`;

/** Default grid geometry (GridSettingsContext defaults + GRID_FREQUENCY_DEFAULT). */
const GRID_START_MINUTES = 9 * 60;
const GRID_FREQUENCY_MINUTES = 30;

interface DayLocation {
  id: string;
  /** Full title — the create-form checkbox label text. */
  title: string;
  /** Header text — shortTitle fits the narrow header (chip lexicon). */
  headerLabel: string;
}

/**
 * Split the location dictionary into busy/idle on the seed day, both in
 * dictionary order. Mirrors MobileDayView's busyLocations computation
 * (locations.filter(id ∈ dayActivities)) — the component consumes the same
 * sort-ordered dictionary the API serves.
 */
function resolveDayLocations(): { busy: DayLocation[]; idle: DayLocation[] } {
  const rows = queryDBRows(
    `SELECT l.id AS id, l.title AS title,
            COALESCE(NULLIF(trim(l.short_title), ''), l.title) AS headerLabel,
            EXISTS (SELECT 1 FROM activities a WHERE a.location_id = l.id AND ${ON_SEED_DAY}) AS busy
     FROM locations l
     ORDER BY l.title`,
  );
  if (rows.length === 0) throw new Error('mobile day spec: the location dictionary is empty');
  const busy = rows.filter((r) => Number(r.busy) === 1);
  const idle = rows.filter((r) => Number(r.busy) !== 1);
  if (busy.length < 2) throw new Error('mobile day spec: the seed day must have ≥2 busy locations (two named columns)');
  if (idle.length === 0) throw new Error('mobile day spec: the seed day must have an idle location (absence case)');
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
    if (!m) throw new Error(`mobile day spec: unparsable activity start ${r.start}`);
    return { start: Number(m[1]) * 60 + Number(m[2]), duration: Number(r.duration) };
  });
}

/** First grid slot index whose vertical range no activity overlaps (the component's overlap rule). */
function firstFreeSlotIndex(locationId: string): number {
  const spans = dayActivitySpans(locationId);
  for (let i = 0; i < 24; i++) {
    const slotStart = GRID_START_MINUTES + i * GRID_FREQUENCY_MINUTES;
    const slotEnd = slotStart + GRID_FREQUENCY_MINUTES;
    if (!spans.some((s) => s.start < slotEnd && s.start + s.duration > slotStart)) return i;
  }
  throw new Error(`mobile day spec: location ${locationId} has no free slot in the default grid`);
}

/** Slot minutes → the datetime-local value the create form prefills (create-datetime). */
function slotDatetimeValue(slotIndex: number): string {
  const minutes = GRID_START_MINUTES + slotIndex * GRID_FREQUENCY_MINUTES;
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${SEED_DAY}T${hh}:${mm}`;
}

/**
 * The create form's checkbox for one location. All checkboxes share the
 * `create-location-check` testid; the accessible row is the <label> wrapping
 * the location title (ActivityForm §4.1 fieldset markup).
 */
function locationCheckbox(page: Page, title: string) {
  return page
    .locator('[data-testid="create-location"] label')
    .filter({ hasText: title })
    .getByTestId('create-location-check');
}

/**
 * Busy MASTERS of the seed day (mirrors dayActivities grouped by master).
 * Schema truth (GH #266): masters has NO id/name of its own — the master id
 * IS staff.id (activities.master_id = staff.id) and the display name is the
 * frontend's displayMasterName = last_name + ' ' + first_name («Середа
 * Ольга»), which the column header renders.
 */
function resolveDayMasters(): Array<{ id: string; name: string }> {
  const rows = queryDBRows(
    `SELECT DISTINCT s.id AS id, s.last_name || ' ' || s.first_name AS name
     FROM activities a JOIN staff s ON s.id = a.master_id
     WHERE ${ON_SEED_DAY}
     ORDER BY name`,
  );
  if (rows.length === 0) throw new Error('mobile day spec: the seed day has no busy masters');
  return rows as Array<{ id: string; name: string }>;
}

/**
 * The masters-mode column set (acceptance 18.12: the columns follow the
 * desktop mechanism, empty filter = the FULL schedule dictionary, not just
 * the busy masters). Mirrors MobileDayView's source: `useScheduleMasters` =
 * GET /masters/all?status=all — the `masters` rows INNER JOINed to staff, NO
 * archive filter (GH #267: archived entities stay visible in the schedule
 * grid; pk IS staff.id per GH #266). Staff without a master card
 * (admin/smm logins) render no column.
 */
function resolveAllMasters(): Array<{ id: string; name: string }> {
  const rows = queryDBRows(
    `SELECT m.staff_id AS id, s.last_name || ' ' || s.first_name AS name
     FROM masters m JOIN staff s ON s.id = m.staff_id
     ORDER BY name`,
  );
  if (rows.length === 0) throw new Error('mobile day spec: no masters in the dictionary');
  return rows as Array<{ id: string; name: string }>;
}

/** Starts+durations (minutes from midnight) of the day's activities of a master. */
function masterActivitySpans(masterId: string): Array<{ start: number; duration: number }> {
  const rows = queryDBRows(
    `SELECT a.start AS start, a.duration AS duration
     FROM activities a
     WHERE a.master_id = '${masterId}' AND ${ON_SEED_DAY}`,
  );
  return rows.map((r) => {
    const m = / (\d{2}):(\d{2}):/.exec(String(r.start));
    if (!m) throw new Error(`mobile day spec: unparsable activity start ${r.start}`);
    return { start: Number(m[1]) * 60 + Number(m[2]), duration: Number(r.duration) };
  });
}

/** First grid slot index whose vertical range no activity of the master overlaps. */
function firstFreeMasterSlotIndex(masterId: string): number {
  const spans = masterActivitySpans(masterId);
  for (let i = 0; i < 24; i++) {
    const slotStart = GRID_START_MINUTES + i * GRID_FREQUENCY_MINUTES;
    const slotEnd = slotStart + GRID_FREQUENCY_MINUTES;
    if (!spans.some((s) => s.start < slotEnd && s.start + s.duration > slotStart)) return i;
  }
  throw new Error(`mobile day spec: master ${masterId} has no free slot in the default grid`);
}

test.describe('#808 scenario 1 — вид «День» (часть сценария 1)', () => {
  test.beforeEach(async ({ page }) => {
    // Pin «today» to the seed's reference Monday (install-before-goto) —
    // the same rule as the Week spec: today's column is the first, the
    // Monday header is on screen without scrolling.
    await installReferenceWeekClock(page);
  });

  test('tapping a week day-column header drills into the mobile day view of that date', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // Monday's header («today» under the pinned clock — first column).
    await page.getByTestId('mobile-week-day-header-0').tap();

    // URL is the source of truth (?view=day&date=, written with push).
    // Next.js router updates the address bar ASYNCronously — poll, as the
    // Week spec does; col=locations rides along (openDayView), not asserted.
    await expect
      .poll(() => {
        const params = new URL(page.url()).searchParams;
        return `${params.get('view')}|${params.get('date')}`;
      }, { timeout: 5_000 })
      .toBe(`day|${SEED_DAY}`);

    // The mobile day view replaced the week one.
    await expect(page.getByTestId('mobile-day-view')).toBeVisible();
    await expect(page.getByTestId('mobile-day-scroll')).toBeVisible();
    await expect(page.getByTestId('mobile-week-view')).toHaveCount(0);
  });

  test('day columns = ALL active locations (filters), idle column renders empty', async ({ page }) => {
    const { busy, idle } = resolveDayLocations();
    // col is pinned EXPLICITLY: the URL hook defaults ?view=day to col=masters
    // (the desktop #138 default the mobile day view follows since the
    // acceptance commit) — the locations mode must not lean on that default.
    await gotoMobileScheduleDay(page, SEED_DAY, 'locations');

    await expectDesktopChromeAbsent(page);

    // JS content branch: neither desktop grid is in the DOM (week columns
    // nor the day view's `day-view-column-*`), same rule as the Week spec.
    await expect(page.getByTestId('day-column-0')).toHaveCount(0);
    await expect(page.locator('[data-testid^="day-view-column-"]')).toHaveCount(0);

    // Acceptance 18.12: the columns = the desktop mechanism — with an empty
    // filter EVERY active location has its column, busy or not (exact
    // testids only — the header testids SUFFIX the column testid, so the
    // bare prefix match would double-count without the suffix exclusion).
    const columns = page.locator(
      '[data-testid^="mobile-day-location-"]:not([data-testid$="-header"])',
    );
    await expect(columns).toHaveCount(busy.length + idle.length);

    // Every column header carries the location NAME (shortTitle || title).
    for (const location of [...busy, ...idle]) {
      const header = page.getByTestId(`mobile-day-location-${location.id}-header`);
      await expect(header).toBeVisible();
      await expect(header).toHaveText(location.headerLabel);
    }

    // Every busy column's canvas carries that location's own activity cards.
    const dayActivities = queryDBRows(
      `SELECT a.id AS id, a.location_id AS location_id FROM activities a WHERE ${ON_SEED_DAY}`,
    );
    if (dayActivities.length === 0) throw new Error('mobile day spec: the seed day has no activities');
    for (const activity of dayActivities) {
      const column = page.getByTestId(`mobile-day-location-${activity.location_id}`);
      await expect(column.getByTestId(`activity-${activity.id}`)).toBeVisible();
    }

    // The idle location HAS its column (present, not hidden) — and it is
    // EMPTY: no activity cards landed in it.
    const idleColumn = page.getByTestId(`mobile-day-location-${idle[0].id}`);
    await expect(idleColumn).toBeVisible();
    await expect(idleColumn.locator('[data-testid^="activity-"]')).toHaveCount(0);
  });
});

test.describe('#808 — входы создания (сценарии 2–3): открытие формы и подстановка', () => {
  test.beforeEach(async ({ page }) => {
    await installReferenceWeekClock(page);
  });

  test('LONG-PRESSING an EMPTY slot opens the create form with the column location pre-checked', async ({ page }) => {
    const { busy, idle } = resolveDayLocations();
    // The column to press: a busy location whose first grid slot is free
    // (computed from the seed rows — occupied slots are pointer-events-none,
    // so the press must target a slot the view itself considers empty).
    const target = busy.find((location) => firstFreeSlotIndex(location.id) === 0);
    if (!target) throw new Error('mobile day spec: no busy location with the 09:00 slot free');
    const others = [...busy.filter((l) => l.id !== target.id), ...idle];

    // Locations mode pinned (the URL default is col=masters — see the twin
    // test above); the substitution under test is locationId → column entity.
    await gotoMobileScheduleDay(page, SEED_DAY, 'locations');

    // Press the slot 1300ms (MOBILE_LONG_PRESS_MS = 500;
    // the simple tap intentionally does nothing — the same dispatched
    // pointerdown/up idiom as the masters-mode test below: a real wait
    // passes the threshold, the release click is never dispatched).
    const slot = page.getByTestId(`mobile-day-slot-${target.id}-0`);
    await expect(slot).toBeVisible();
    await slot.dispatchEvent('pointerdown');
    await page.waitForTimeout(1300);
    await slot.dispatchEvent('pointerup');

    // The create form dialog opens (same modal the desktop slot-tap opens).
    await expect(page.getByTestId('activity-details-modal')).toBeVisible();

    // The tapped COLUMN's location is the one pre-checked (createDefaults
    // locationId → §4.4 prefill); RED-control run proof: asserting the idle
    // location here instead fails (expected checked / received unchecked).
    await expect(locationCheckbox(page, target.title)).toBeChecked();

    // Every OTHER location stays unchecked — the substitution is exact.
    for (const other of others) {
      await expect(locationCheckbox(page, other.title)).not.toBeChecked();
    }

    // The slot's calendar date+time is prefilled (defaults.startMinutes).
    await expect(page.getByTestId('create-datetime')).toHaveValue(slotDatetimeValue(0));

    // Hygiene: the form closes the usual way (backdrop), nothing lingers.
    await closeModal(page);
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });

  test('a short tap on a free slot does not open the create form', async ({ page }) => {
    const { idle } = resolveDayLocations();
    expect(idle.length).toBeGreaterThan(0);
    await gotoMobileScheduleDay(page, SEED_DAY, 'locations');
    await expect(page.getByTestId('mobile-create-btn')).toHaveCount(0);
    const slot = page.getByTestId(`mobile-day-slot-${idle[0].id}-0`);
    await slot.tap();
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });
});

test.describe('#808 acceptance 16.12 — день по мастерам и долгий тап', () => {
  test.beforeEach(async ({ page }) => {
    await installReferenceWeekClock(page);
  });

  test('col=masters renders ALL active masters as columns, busy ones carry cards', async ({ page }) => {
    const busyMasters = resolveDayMasters();
    const allMasters = resolveAllMasters();
    await gotoMobileScheduleDay(page, SEED_DAY, 'masters');

    await expectDesktopChromeAbsent(page);
    // The desktop selector is IN the mobile topbar now — visible proof of
    // the acceptance-16.12 owner decision (absence was asserted before it).
    await expect(page.getByTestId('view-selector')).toBeVisible();

    // JS content branch: neither desktop grid is in the DOM.
    await expect(page.getByTestId('day-column-0')).toHaveCount(0);
    await expect(page.locator('[data-testid^="day-view-column-"]')).toHaveCount(0);

    // Acceptance 18.12: the columns = the desktop mechanism — with an empty
    // filter EVERY master of the schedule dictionary has its column (the
    // context serves status=all — GH #267 keeps archived entities visible in
    // the schedule grid), busy or not.
    await expect(
      page.locator('[data-testid^="mobile-day-master-"]:not([data-testid$="-header"])'),
    ).toHaveCount(allMasters.length);
    for (const master of allMasters) {
      // The rewritten Day view renders the headers as a SEPARATE row above
      // the grid (sticky header mechanic) — a header is a SIBLING of its
      // column, not a child; the assertion targets it page-wide.
      await expect(page.getByTestId(`mobile-day-master-${master.id}`)).toBeVisible();
      const header = page.getByTestId(`mobile-day-master-${master.id}-header`);
      await expect(header).toBeVisible();
      await expect(header).toHaveText(master.name);
    }

    // Every day activity card sits in ITS master's column.
    const dayActivities = queryDBRows(
      `SELECT a.id AS id, a.master_id AS master_id FROM activities a WHERE ${ON_SEED_DAY}`,
    );
    for (const activity of dayActivities) {
      await expect(
        page.getByTestId(`mobile-day-master-${activity.master_id}`).getByTestId(`activity-${activity.id}`),
      ).toBeVisible();
    }
    expect(busyMasters.length, 'the seed day has busy masters (card assertions above are real)').toBeGreaterThan(0);
  });

  test('LONG-PRESS on an empty slot in masters mode opens create with the column master preselected', async ({ page }) => {
    const busyMasters = resolveDayMasters();
    // The column to press: a busy master whose FIRST grid slot is free.
    const target = busyMasters.find((m) => firstFreeMasterSlotIndex(m.id) === 0);
    if (!target) throw new Error('mobile day spec: no busy master with the 09:00 slot free');

    await gotoMobileScheduleDay(page, SEED_DAY, 'masters');

    // Press the slot 1300ms (MOBILE_LONG_PRESS_MS = 500):
    // a dispatched pointerdown starts the timer, a real wait passes it,
    // pointerup releases — the release click is never dispatched, so nothing
    // can swallow it. (Playwright's tap has no delay option in the installed
    // version's tap types.)
    const slot = page.getByTestId(`mobile-day-slot-${target.id}-0`);
    await expect(slot).toBeVisible();
    await slot.dispatchEvent('pointerdown');
    await page.waitForTimeout(1300);
    await slot.dispatchEvent('pointerup');

    await expect(page.getByTestId('activity-details-modal')).toBeVisible();

    // Masters-mode substitution: the COLUMN's master is preselected in the
    // picker (createDefaults.masterId), locations stay UNtouched.
    const masterTrigger = page.getByTestId('create-master').getByTestId('combobox-trigger');
    await expect(masterTrigger).toContainText(target.name);
    const locationChecks = page.locator(
      '[data-testid="create-location"] [data-testid="create-location-check"]',
    );
    const count = await locationChecks.count();
    for (let i = 0; i < count; i++) {
      await expect(locationChecks.nth(i)).not.toBeChecked();
    }

    await closeModal(page);
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });

  test('LONG-PRESS on the week canvas opens create for that day without entity substitution', async ({ page }) => {
    await gotoMobileScheduleWeek(page);

    // The card canvas of today's column (the first — the clock is pinned to
    // the seed Monday): the direct relative div inside the column.
    const canvas = page.locator('[data-testid="mobile-week-day-0"] > div.relative');
    await expect(canvas).toBeVisible();

    // Hold 1300ms at the canvas top edge (the 09:00 grid start — the seed's
    // earliest card is 10:00, so the press point is empty background and
    // hits the canvas element itself, the startCanvasPress guard;
    // MOBILE_LONG_PRESS_MS = 500). The press is dispatched
    // with real coordinates (startCanvasPress derives the snapped minutes
    // from clientY); only the DAY is asserted exactly here, the
    // position-derived time is not.
    const box = await canvas.boundingBox();
    expect(box, 'week canvas has a bounding box').not.toBeNull();
    const press = { clientX: box!.x + 60, clientY: box!.y + 10, isPrimary: true, pointerId: 1 };
    await canvas.dispatchEvent('pointerdown', press);
    await page.waitForTimeout(1300);
    await canvas.dispatchEvent('pointerup', press);

    await expect(page.getByTestId('activity-details-modal')).toBeVisible();
    const locationChecks = page.locator(
      '[data-testid="create-location"] [data-testid="create-location-check"]',
    );
    const count = await locationChecks.count();
    for (let i = 0; i < count; i++) {
      await expect(locationChecks.nth(i)).not.toBeChecked();
    }
    // The pressed COLUMN's day (today = the seed Monday), the time comes
    // from the press position (snapped) — assert the date prefix only.
    await expect(page.getByTestId('create-datetime')).toHaveValue(new RegExp(`^${SEED_DAY}T`));

    await closeModal(page);
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });
});

test('mobile day and week keep the final hour fully visible after scrolling to the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  for (const view of ['week', 'day'] as const) {
    await page.goto(`/schedule?view=${view}&date=${SEED_DAY}&col=locations`);
    const scroller = page.getByTestId(`mobile-${view}-scroll`);
    const ruler = page.getByTestId(`mobile-${view}-time-ruler`);
    const end = ruler.getByTestId('schedule-grid-end-time');
    await expect(end).toHaveText('21:00');
    await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(end).toBeInViewport({ ratio: 1 });
    await expect(ruler.getByText('20:00', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(scroller).toBeInViewport({ ratio: 1 });
  }
});

test('mobile day can hide empty columns and retains preference when switching day modes', async ({ page }) => {
  await installReferenceWeekClock(page);
  const { idle } = resolveDayLocations();
  await gotoMobileScheduleDay(page, SEED_DAY, 'locations');
  const idleHeader = page.getByTestId(`mobile-day-location-${idle[0].id}-header`);
  await expect(idleHeader).toBeAttached();
  await page.getByTestId('view-selector').tap();
  const toggle = page.getByRole('menuitemcheckbox', { name: 'Скрывать пустые столбцы' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.tap();
  await expect(idleHeader).toHaveCount(0);
  await page.getByTestId('view-masters').tap();
  await page.getByTestId('view-selector').tap();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('view-locations').tap();
  await expect(idleHeader).toHaveCount(0);
  await page.getByTestId('view-selector').tap();
  await toggle.tap();
  await expect(idleHeader).toBeAttached();
});

test('mobile location column can be long-pressed and reordered; user order survives reload', async ({ page }) => {
  await installReferenceWeekClock(page);
  await gotoMobileScheduleDay(page, SEED_DAY, 'locations');
  const headers = page.locator('[data-testid^="mobile-day-location-"][data-testid$="-header"]');
  await expect(headers.nth(1)).toBeVisible();
  const before = await headers.evaluateAll(els => els.map(el => el.getAttribute('data-testid')));
  const first = (await headers.nth(0).boundingBox())!;
  const second = (await headers.nth(1).boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const y = first.y + first.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: first.x + first.width / 2, y }] });
  await expect(page.getByTestId('mobile-day-header-drag-ghost')).toBeVisible({ timeout: 3000 });
  const saved = page.waitForResponse(resp => resp.url().includes('/api/v1/my/admin/settings') && resp.request().method() === 'PATCH', { timeout: 30_000 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: second.x + second.width / 2, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  expect((await saved).ok()).toBeTruthy();
  await expect.poll(() => headers.evaluateAll(els => els.map(el => el.getAttribute('data-testid'))))
    .toEqual([before[1], before[0], ...before.slice(2)]);
  await page.reload();
  await expect.poll(() => headers.evaluateAll(els => els.map(el => el.getAttribute('data-testid'))))
    .toEqual([before[1], before[0], ...before.slice(2)]);
  await cdp.detach();
});

test('zoom popup is painted above the mobile toolbar', async ({ page }) => {
  await installReferenceWeekClock(page);
  await gotoMobileScheduleDay(page);
  await page.getByTestId('zoom-button').tap();
  const popup = page.getByTestId('zoom-popup');
  await expect(popup).toBeVisible();
  const firstOption = popup.getByRole('menuitem').first();
  // Element hit test checks that the sibling toolbar does not cover the
  // popup, rather than only testing CSS visibility.
  expect(await firstOption.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return top !== null && el.contains(top);
  })).toBe(true);
  await firstOption.tap();
  await expect(popup).toHaveCount(0);
});
