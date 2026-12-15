import { test, expect } from '../fixtures/test';
import type { Page } from '@playwright/test';
import { installReferenceWeekClock, closeModal } from '../fixtures/helpers';
import { queryDBRow, queryDBRows } from '../fixtures/db-query';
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
 *   - the Day columns are ONLY the locations busy on the selected day —
 *     a location without activities that day is absent, every remaining
 *     column header shows its location NAME (shortTitle || title, the week
 *     chip lexicon), and each column carries its own activity cards;
 *   - the desktop chrome (view selector, date arrows, stamp toggle) and
 *     both desktop grids (week `day-column-*`, day `day-view-column-*`)
 *     are absent below md (JS content branch);
 *   - scenario 2 entry: tapping an EMPTY slot in a day column opens the
 *     create form (activity-details-modal) with the tapped column's
 *     location pre-checked and the slot's calendar date+time;
 *   - scenario 3 entry: the header «+» opens the SAME create form with NO
 *     location checked and the selected day at 00:00 (no substitution).
 *
 * Data is resolved from the seeded reference week by business keys
 * (GH #491 style — SQL over the fixed Monday 2026-06-01), no literal seed
 * ids: 3 locations exist, exactly 2 are busy on the reference Monday
 * (Гранд Отель Поляна 10:00+180min, Поляна 1389 14:00+120min), Альпика is
 * idle — the empty-day-location absence and the 2-named-columns assertions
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

/** Seeded location count — the create form renders one checkbox per dictionary row. */
function resolveLocationCount(): number {
  const row = queryDBRow('SELECT COUNT(*) AS c FROM locations');
  return Number(row?.c ?? 0);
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

  test('day columns are ONLY the busy locations, headers show location names', async ({ page }) => {
    const { busy, idle } = resolveDayLocations();
    await gotoMobileScheduleDay(page, SEED_DAY);

    await expectDesktopChromeAbsent(page);

    // JS content branch: neither desktop grid is in the DOM (week columns
    // nor the day view's `day-view-column-*`), same rule as the Week spec.
    await expect(page.getByTestId('day-column-0')).toHaveCount(0);
    await expect(page.locator('[data-testid^="day-view-column-"]')).toHaveCount(0);

    // Exact column testids only — the header testids share the
    // `mobile-day-location-` prefix (`mobile-day-location-header-<id>`),
    // so the bare prefix match would double-count (Week spec precedent).
    const columns = page.locator(
      '[data-testid^="mobile-day-location-"]:not([data-testid^="mobile-day-location-header-"])',
    );
    await expect(columns).toHaveCount(busy.length);
    // The idle location has no column at all (absent, not hidden).
    await expect(page.getByTestId(`mobile-day-location-${idle[0].id}`)).toHaveCount(0);

    // Every busy column: header carries the location NAME, canvas carries
    // that location's own activity card(s).
    for (const location of busy) {
      const header = page.getByTestId(`mobile-day-location-header-${location.id}`);
      await expect(header).toBeVisible();
      await expect(header).toHaveText(location.headerLabel);
    }
    const dayActivities = queryDBRows(
      `SELECT a.id AS id, a.location_id AS location_id FROM activities a WHERE ${ON_SEED_DAY}`,
    );
    if (dayActivities.length === 0) throw new Error('mobile day spec: the seed day has no activities');
    for (const activity of dayActivities) {
      const column = page.getByTestId(`mobile-day-location-${activity.location_id}`);
      await expect(column.getByTestId(`activity-${activity.id}`)).toBeVisible();
    }
  });
});

test.describe('#808 — входы создания (сценарии 2–3): открытие формы и подстановка', () => {
  test.beforeEach(async ({ page }) => {
    await installReferenceWeekClock(page);
  });

  test('tapping an EMPTY slot opens the create form with the column location pre-checked', async ({ page }) => {
    const { busy, idle } = resolveDayLocations();
    // The column to tap: a busy location whose first grid slot is free
    // (computed from the seed rows — occupied slots are pointer-events-none,
    // so the tap must target a slot the view itself considers empty).
    const target = busy.find((location) => firstFreeSlotIndex(location.id) === 0);
    if (!target) throw new Error('mobile day spec: no busy location with the 09:00 slot free');
    const others = [...busy.filter((l) => l.id !== target.id), ...idle];

    await gotoMobileScheduleDay(page, SEED_DAY);

    // Tap the empty slot (project has hasTouch — tap, like every mobile spec).
    const slot = page.getByTestId(`mobile-day-slot-${target.id}-0`);
    await expect(slot).toBeVisible();
    await slot.tap();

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

  test('the header «+» opens the create form with NO location and the selected day', async ({ page }) => {
    const locationCount = resolveLocationCount();
    if (locationCount === 0) throw new Error('mobile day spec: the location dictionary is empty');

    await gotoMobileScheduleDay(page, SEED_DAY);

    // The «+» lives in the mobile header (self-filled on /schedule below md).
    const createBtn = page.getByTestId('mobile-create-btn');
    await expect(createBtn).toBeVisible();
    await createBtn.tap();

    // Same create-form dialog — no substitution this time.
    await expect(page.getByTestId('activity-details-modal')).toBeVisible();

    // The full dictionary renders, NOTHING pre-checked.
    const checks = page.locator('[data-testid="create-location"] [data-testid="create-location-check"]');
    await expect(checks).toHaveCount(locationCount);
    for (let i = 0; i < locationCount; i++) {
      await expect(checks.nth(i)).not.toBeChecked();
    }

    // No slot minutes — the selected day at 00:00 (createDefaults.startMinutes=0).
    await expect(page.getByTestId('create-datetime')).toHaveValue(`${SEED_DAY}T00:00`);

    await closeModal(page);
    await expect(page.getByTestId('activity-details-modal')).toHaveCount(0);
  });
});
