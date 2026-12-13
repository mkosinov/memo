/**
 * visibility-pair.ts — #600 Task 6 seed fixture: the «private + regular»
 * activity pair on the CURRENT week.
 *
 * SQL seeding (queryDB/sqliteExecWithRetry — the callcheck.ts write
 * pattern): the fixed visual week 06-15 is NEVER touched (adding a row
 * there breaks the admin visual baselines), and the admin e2e DB is out
 * of scope by construction — the pair lands in whatever TEST_DB_PATH the
 * run resolves (the web-e2e DB; the US-2 RED variant points it at the
 * dev memo.db, where the same fixture works verbatim).
 *
 * Titles live on SERVICES (activities carry no title — the schedule card
 * heading is the service title, buildSchedule.ts), so the pair is TWO
 * dedicated services with unmistakable titles plus ONE activity each:
 *   «600-E2E-PUBLIC»  → is_private = 0 (must render in the grid)
 *   «600-E2E-PRIVATE» → is_private = 1 (must be invisible + unbookable)
 * FK columns (master_id/location_id) are copied from an existing activity
 * row — the admin factory's «first seed entity» discipline, minus the
 * API round-trip (the private half has no admin-API factory here). The
 * service direction is a dictionary reference (GH #599): find-or-create
 * «живопись» → ``specialty_id`` (ensureSpecialtyId).
 *
 * Slot: tomorrow 12:00 UTC, ALWAYS (GH #708/#765 time-proof rule). The
 * former shape — tomorrow 12:00 while inside THIS ISO week, else today
 * 23:30 — was a wall-clock bomb: at a late run the Sunday fallback
 * landed INSIDE the booking lead window (an EMPTY session within
 * SITE_BOOKING_LEAD_MINUTES of the studio «сейчас» is hidden from the
 * public list — the visible twin vanished) and an hour from starting.
 * Tomorrow 12:00 is ≥ 12 h ahead of «сейчас» at ANY run hour — never
 * started, never inside any plausible lead window — and stays reachable
 * (the strip's «Завтра» tab always exists; the public list window is
 * date_from = today, open-ended). No time-proof slot exists on a Sunday
 * (even «now + lead + margin» spills past the week), so the current-week
 * constraint dies deliberately: it was never load-bearing. The Calendar
 * tab label is always «Завтра».
 *
 * IMPORT-TIME RULE (seed-ids donor): never call at module scope —
 * resolve inside test bodies only.
 */
import { randomUUID } from 'crypto';
import { queryDB, queryDBRows, queryDBRow } from './db-query';

/** Unmistakable service titles — the specs select on these substrings. */
export const PUBLIC_TITLE = '600-E2E-PUBLIC';
export const PRIVATE_TITLE = '600-E2E-PRIVATE';

/** The seeded pair as the specs consume it. */
export interface VisibilityPair {
  publicServiceId: string;
  privateServiceId: string;
  publicActivityId: string;
  privateActivityId: string;
  /** CalendarLine tab label that selects the seeded day. */
  tab: 'Завтра' | 'Сегодня';
  /** The seeded day (YYYY-MM-DD, UTC). */
  date: string;
}

const esc = (value: string): string => value.replace(/'/g, "''");

/**
 * Resolve the direction dictionary id for a title (GH #599): the service
 * INSERTs no longer carry the dropped ``specialty`` column — the service
 * gets its direction via ``specialty_id`` (find-or-create against
 * ``specialties``, the seeded «живопись» row is reused).
 *
 * Case-insensitive match IN JS: sqlite3 CLI's ``lower()`` is ASCII-only,
 * Cyrillic titles never fold in SQL — fetch the small dictionary and
 * compare here.
 */
export function ensureSpecialtyId(title: string): string {
  const rows = queryDBRows('SELECT id, title FROM specialties');
  const wanted = title.trim().toLowerCase();
  const hit = rows.find((row) => String(row.title).trim().toLowerCase() === wanted);
  if (hit) return String(hit.id);
  const id = randomUUID();
  queryDB(
    `INSERT INTO specialties (id, title, created_at, updated_at) VALUES ` +
      `('${id}', '${esc(title.trim())}', datetime('now'), datetime('now'))`,
  );
  return id;
}

/**
 * The time-proof future slot: ALWAYS tomorrow at 12:00 UTC (GH #708/#765
 * — see the header: ≥ 12 h ahead of «сейчас» at any run hour, never
 * started, never inside the lead window). #601: exported for
 * location-visibility-pair.ts (the location edition of this fixture) —
 * one slot rule, two fixtures.
 */
export function weekSlot(): { date: string; time: string; tab: 'Завтра' | 'Сегодня' } {
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  return { date: tomorrow, time: '12:00', tab: 'Завтра' };
}

/** Insert the pair into the run's test DB; loud on a missing template row. */
export function seedVisibilityPair(): VisibilityPair {
  const template = queryDBRow(
    'SELECT master_id, location_id FROM activities WHERE is_private = 0 LIMIT 1',
  );
  if (!template) {
    throw new Error('[visibility-pair] no seed activity row to copy FKs from — DB unseeded?');
  }
  const masterId = esc(String(template.master_id));
  const locationId = esc(String(template.location_id));

  const slot = weekSlot();
  const start = `${slot.date} ${slot.time}:00`;

  const pair: VisibilityPair = {
    publicServiceId: randomUUID(),
    privateServiceId: randomUUID(),
    publicActivityId: randomUUID(),
    privateActivityId: randomUUID(),
    tab: slot.tab,
    date: slot.date,
  };

  const insertService = (id: string, title: string): void => {
    // GH #599: ``specialty`` is gone — the direction rides the
    // ``specialty_id`` dictionary reference (ensureSpecialtyId).
    const specialtyId = esc(ensureSpecialtyId('живопись'));
    queryDB(
      `INSERT INTO services (id, title, description, image_url, specialty_id, ` +
        `min_age, max_age, duration, record_info, is_active, created_at, updated_at) VALUES ` +
        `('${id}', '${title}', 'E2E #600', '/images/card-watercolor.jpg', ` +
        `'${specialtyId}', 6, NULL, 90, '', 1, datetime('now'), datetime('now'))`,
    );
  };
  insertService(pair.publicServiceId, PUBLIC_TITLE);
  insertService(pair.privateServiceId, PRIVATE_TITLE);

  const insertActivity = (id: string, serviceId: string, isPrivate: 0 | 1): void => {
    queryDB(
      `INSERT INTO activities (id, master_id, service_id, location_id, start, ` +
        `duration, capacity, is_private, created_at, updated_at) VALUES ` +
        `('${id}', '${masterId}', '${serviceId}', '${locationId}', '${start}', ` +
        `90, 8, ${isPrivate}, datetime('now'), datetime('now'))`,
    );
  };
  insertActivity(pair.publicActivityId, pair.publicServiceId, 0);
  insertActivity(pair.privateActivityId, pair.privateServiceId, 1);

  return pair;
}

/** Purge the pair and anything a stray booking created for it (Full
 * Cycle cleanup): visits → records → activities → services. Lock-resilient
 * and BEST-EFFORT (the callcheck cleanup policy): a locked statement is
 * skipped with a warning — a cleanup failure must never mask the test's
 * own result. */
export function cleanupVisibilityPair(pair: VisibilityPair): void {
  const p = esc(pair.publicActivityId);
  const v = esc(pair.privateActivityId);
  const stmts: Array<[string, string]> = [
    [
      `DELETE FROM visits WHERE record_id IN ` +
        `(SELECT id FROM records WHERE activity_id IN ('${p}', '${v}'))`,
      'visits of the pair',
    ],
    [`DELETE FROM records WHERE activity_id IN ('${p}', '${v}')`, 'records of the pair'],
    [`DELETE FROM activities WHERE id IN ('${p}', '${v}')`, 'pair activities'],
    [
      `DELETE FROM services WHERE id IN ('${esc(pair.publicServiceId)}', '${esc(pair.privateServiceId)}')`,
      'pair services',
    ],
  ];
  for (const [sql, what] of stmts) {
    try {
      queryDB(sql);
    } catch (err) {
      console.warn(`[visibility-pair] cleanup gave up on ${what}: ${String(err).slice(0, 120)}`);
    }
  }
}
