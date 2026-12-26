/**
 * factories.ts — Data creation factories for Playwright E2E tests.
 *
 * Each factory creates test data via the backend API.
 * Always use these instead of hardcoding test data.
 *
 * Usage:
 *   const client = await createTestClient(request);
 *   const activity = await createTestActivity(request);
 *   const record = await createTestRecord(request, activity.id, client.id);
 *   await cleanupRecord(request, record.id); // records: resolutions needed (Addendum 13)
 *   await cleanup(request, `/api/v1/clients/${client.id}`);
 */

import crypto from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import { sqliteExecWithRetry } from "./sqlite-exec";
import { resolveTestDbPath } from "../lib/db-path";
import { resolveBackendUrl } from "../lib/backend-url";
import { SEED_WEEK_MONDAY } from "./seed-week";

// GH #387: single resolver — no silent :8000 default; the guard errors
// carry the canonical standalone recipe.
const BACKEND = resolveBackendUrl();

/**
 * #850: built-in cashbox ids (FIXED uuids — the #850 migration
 * c8a4e2f6b0d9 and backend seed insert them deterministically, so the
 * payment factories can target «Карта» by id without a seed lookup).
 * `payments.method` is gone from the DB; the API keeps it only as a
 * legacy adapter.
 */
export const CASHBOX_CARD_ID = "fee1289b-d6b8-5e88-8761-68a098e0d315"; // «Карта»
export const CASHBOX_CASH_ID = "b86e9bfe-1e0b-580b-a7d4-286a2e47f625"; // «Наличные»
export const CASHBOX_TRANSFER_ID = "e061c273-a91e-50ad-8145-d6a7724ad3b1"; // «Перевод»

let testCounter = 0;
function uid(): string {
  testCounter++;
  return `e2e_${Date.now()}_${testCounter}`;
}

/**
 * Create a test client via backend API.
 * Always use this instead of hardcoding client data.
 */
export async function createTestClient(
  api: APIRequestContext,
  overrides?: { name?: string; phone?: string },
) {
  const name = overrides?.name || `Test Client ${uid()}`;
  const phone = overrides?.phone || `+7999${String(Date.now()).slice(-7)}`;
  const resp = await api.post(`${BACKEND}/api/v1/clients`, {
    data: { name, phone, channel: "telegram" },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/**
 * Create a test activity via backend API.
 * Uses first available master, service, location from seed data.
 *
 * GH #422: the default `start` is pinned to the seed's reference week
 * (SEED_WEEK_MONDAY 10:00) — specs open the grid on that week, so a
 * factory activity must land on it to be visible (the old UTC-now default
 * dated activities outside every fixed seed week). Callers passing an
 * explicit `start` keep their own time of day — only the DEFAULT moved.
 */
export async function createTestActivity(
  api: APIRequestContext,
  overrides?: Record<string, any>,
) {
  const [mastersResp, servicesResp, locationsResp] = await Promise.all([
    api.get(`${BACKEND}/api/v1/masters`),
    api.get(`${BACKEND}/api/v1/services`),
    api.get(`${BACKEND}/api/v1/locations`),
  ]);
  const mastersJson = await mastersResp.json();
  const servicesJson = await servicesResp.json();
  const locationsJson = await locationsResp.json();
  // #182: list endpoints are paginated ({items,total,page,per_page}) — unwrap envelopes
  const masters = mastersJson.items || mastersJson;
  const services = servicesJson.items || servicesJson;
  const locations = locationsJson.items || locationsJson;

  const resp = await api.post(`${BACKEND}/api/v1/activities`, {
    data: {
      master_id: masters[0].id,
      service_id: services[0].id,
      location_id: locations[0].id,
      start: `${SEED_WEEK_MONDAY}T10:00:00`,
      duration: services[0].duration || 90,
      capacity: 8,
      is_private: false,
      ...overrides,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/**
 * Create a test record via backend API.
 */
export async function createTestRecord(
  api: APIRequestContext,
  activityId: string,
  clientId: string,
  overrides?: Record<string, any>,
) {
  const visitorName = overrides?.visitor_name || `Test Visitor ${uid()}`;
  // Remove visitor_name from overrides so it doesn't leak into the API payload
  const { visitor_name: _unused, ...apiOverrides } = overrides || {};
  const resp = await api.post(`${BACKEND}/api/v1/records`, {
    data: {
      activity_id: activityId,
      client_id: clientId,
      visits: [{ name: visitorName, price: 3500 }],
      ...apiOverrides,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/**
 * Create a client + activity + record in one call.
 * Useful for tests that need records with known client names (e.g., sort tests).
 *
 * GH #422: `activityOverrides` forwards to {@link createTestActivity} — e.g.
 * pagination/ordering tests pass distinct `start`s (the shared factory-default
 * timestamp makes same-second ties undeterministic under server pagination).
 */
export async function createTestRecordWithClient(
  api: APIRequestContext,
  clientName: string,
  activityOverrides?: Record<string, any>,
) {
  const client = await createTestClient(api, { name: clientName });
  const activity = await createTestActivity(api, activityOverrides);
  const record = await createTestRecord(api, activity.id, client.id);
  return { clientId: client.id, recordId: record.id, activityId: activity.id };
}

/**
 * Create a client + activity + record + payment in one call.
 * Useful for tests that need records with known payment status.
 */
export async function createTestRecordWithPayment(
  api: APIRequestContext,
  paymentStatus?: "Оплачено" | "Частично" | "Не оплачено",
) {
  const client = await createTestClient(api, {
    name: `Payment Test ${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
  });
  const activity = await createTestActivity(api);
  const record = await createTestRecord(api, activity.id, client.id);

  // Determine payment amount based on the status
  let amount = 3500; // full price = "Оплачено"
  if (paymentStatus === "Частично") {
    amount = 1500;
  } else if (paymentStatus === "Не оплачено") {
    amount = 0;
  }

  let paymentId: string | null = null;
  if (amount > 0) {
    const paymentResp = await api.post(`${BACKEND}/api/v1/payments`, {
      data: {
        record_id: record.id,
        amount,
        cashbox_id: CASHBOX_CARD_ID,
      },
    });
    if (paymentResp.ok()) {
      const payment = await paymentResp.json();
      paymentId = payment.id;
    }
  }

  return {
    clientId: client.id,
    recordId: record.id,
    activityId: activity.id,
    paymentId,
  };
}

// ─── #207 entity factories (E2E scenarios S1–S7) ───────────────────────────
//
// `uid()` makes names globally unique across shards, so a leaked row from a
// previous run can never collide with the current test's search/seed name.

/** Options for {@link createTestStaff} (mirrors the StaffCreate schema, #266). */
export interface StaffOverrides {
  first_name?: string;
  last_name?: string;
  avatar_url?: string | null;
  sort_order?: number;
  /** Master section (D5): present → the card is an acting schedule master.
   *  GH #599: the wire speaks `specialty_ids` (dictionary UUIDs); the legacy
   *  `specialty` title string (single or CSV, case-insensitive) resolves
   *  through the dictionary, and an unknown title is CREATED there first
   *  (see resolveSpecialtyIds) — legacy call shapes keep working. */
  master?: { specialty?: string; specialty_ids?: string[]; color: string } | null;
  /** Position ids (M2M staff_positions); seed dictionary: master/admin/smm. */
  positions?: string[];
  /** Account checkbox (D6, create-only): phone + password, or `false`. */
  user?: { phone: string; password: string } | false;
}

/**
 * GH #599: resolve specialty TITLES into dictionary ids via the bare
 * /specialties/all list (fixed server order title ASC). Case-insensitive
 * (the reference-loader contract); an unknown title is CREATED in the
 * dictionary first (POST /api/v1/specialties — legacy fixture titles like
 * «тест-специальность» keep working; the per-test seed reset wipes the
 * entry with the rest of the table, so nothing accumulates).
 */
async function resolveSpecialtyIds(
  api: APIRequestContext,
  titles: string[],
): Promise<string[]> {
  const resp = await api.get(`${BACKEND}/api/v1/specialties/all`);
  expect(resp.ok(), "resolveSpecialtyIds: GET /specialties/all").toBeTruthy();
  const all = (await resp.json()) as { id: string; title: string }[];
  const byLower = new Map(all.map((s) => [s.title.toLowerCase(), s.id]));
  const ids: string[] = [];
  for (const title of titles) {
    const trimmed = title.trim();
    const existing = byLower.get(trimmed.toLowerCase());
    if (existing) {
      ids.push(existing);
      continue;
    }
    const created = await api.post(`${BACKEND}/api/v1/specialties`, {
      data: { title: trimmed },
    });
    expect(
      created.ok(),
      `resolveSpecialtyIds: create specialty «${trimmed}» via POST /specialties`,
    ).toBeTruthy();
    ids.push(((await created.json()) as { id: string }).id);
  }
  return ids;
}

/**
 * Create a test staff card via the composite POST /api/v1/staff (GH #266).
 *
 * One transaction writes the person (staff) + optional master section
 * (masters extension) + position links (staff_positions) + optional account
 * (users). Defaults: no master section, no positions, no account — a plain
 * person. Pass `master` to make it an acting schedule master, `positions`
 * to attach dictionary entries, `user` to create a login.
 *
 * #348 cleanup note: the passworded-`user` corridor (link + public setup)
 * leaves a CONSUMED password_setup_tokens row behind (used_at set). The
 * CLI reset runs with foreign_keys=OFF, so callers' cleanup that deletes
 * users rows should sweep `password_setup_tokens WHERE user_id = …` too
 * (the #348 specs do this in their finally blocks).
 */
export async function createTestStaff(
  api: APIRequestContext,
  overrides: StaffOverrides = {},
) {
  const {
    first_name = "Тест",
    last_name = `Сотрудников ${uid()}`,
    avatar_url = "",
    sort_order = 999,
    master = null,
    positions = [],
    user = false,
  } = overrides;
  // #348: the composite create is PASSWORDLESS (`create_user: {phone}` —
  // the wire schema is extra=forbid, no password key). When a caller asks
  // for a passworded account, install it through the #348 corridor: issue
  // the one-time link (admin endpoint) + set the password through the
  // PUBLIC setup endpoint. Same end state the pre-#348 factory produced,
  // and exactly what a real passworded account looks like now.
  const userWire = user
    ? { phone: user.phone }
    : false;
  // GH #599: the master section wire carries `specialty_ids` (hard-replace
  // M2M). Explicit ids pass through; the legacy `specialty` title(s) —
  // single or CSV, e.g. "живопись, керамика" — resolve through the
  // dictionary (case-insensitive). Absent both → the seed default
  // «керамика» (the pre-#599 factory default title).
  let masterWire: { specialty_ids: string[]; color: string } | null = null;
  if (master) {
    let ids = master.specialty_ids;
    if (!ids) {
      const titles = (master.specialty ?? "керамика")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      ids = await resolveSpecialtyIds(api, titles);
    }
    masterWire = { specialty_ids: ids, color: master.color };
  }
  const resp = await api.post(`${BACKEND}/api/v1/staff`, {
    data: {
      first_name,
      last_name,
      avatar_url,
      sort_order,
      master: masterWire,
      position_ids: positions,
      create_user: userWire,
    },
  });
  expect(resp.ok()).toBeTruthy();
  const staff = await resp.json();
  if (user) {
    const accountId: string | undefined = staff.account?.id;
    expect(accountId, 'createTestStaff: the created card must expose account.id').toBeTruthy();
    const link = await api.post(`${BACKEND}/api/v1/users/${accountId}/password-link`);
    expect(link.ok(), 'createTestStaff: password-link issuance').toBeTruthy();
    const { token } = await link.json();
    const setup = await api.post(`${BACKEND}/api/v1/auth/password-setup`, {
      data: { token, password: user.password },
    });
    expect(setup.ok(), 'createTestStaff: password install via public setup').toBeTruthy();
  }
  return staff;
}

/**
 * Create a test master via the staff directory (GH #266).
 *
 * A «master» is no longer its own table — it is a staff card WITH a master
 * section, and `/api/v1/masters` is read-only (D8). This wrapper preserves
 * the legacy call shape (`createTestMaster(api, { color, specialty, … })`)
 * by folding the top-level `color`/`specialty` overrides into the master
 * block and creating through `/api/v1/staff`.
 */
export async function createTestMaster(
  api: APIRequestContext,
  overrides: Record<string, unknown> = {},
) {
  return createTestStaff(api, {
    first_name: (overrides.first_name as string) ?? "Тест",
    last_name: (overrides.last_name as string) ?? `Мастеров ${uid()}`,
    avatar_url: (overrides.avatar_url as string | undefined) ?? "",
    sort_order: (overrides.sort_order as number | undefined) ?? 999,
    master: {
      specialty: (overrides.specialty as string) ?? "керамика",
      color: (overrides.color as string) ?? "#5B8C7A",
    },
    positions: ["master"],
  });
}

/**
 * Create a test location via backend API (capacity is the only required field).
 *
 * GH #708: the server requires a link key (short_title) for a VISIBLE
 * studio (default is_public=true) — format ^[A-Za-z0-9-]{1,50}$ and
 * globally unique. The default key derives from uid() (call counter →
 * globally unique); underscores are replaced because the key format
 * forbids them (loc-e2e-<ms>-<n>). Callers that need a specific key pass
 * `short_title` in overrides; a hidden studio (is_public: false) may
 * still override it away explicitly.
 */
export async function createTestLocation(
  api: APIRequestContext,
  overrides?: Record<string, unknown>,
) {
  const resp = await api.post(`${BACKEND}/api/v1/locations`, {
    data: {
      title: `Локация ${uid()}`,
      short_title: `loc-${uid().replace(/_/g, '-')}`,
      capacity: 8,
      ...overrides,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test service via backend API (no tags/tariffs → zero deps).
 *  GH #599: the wire requires the dictionary FK `specialty_id`. An explicit
 *  `specialty_id` override passes through; the legacy `specialty` title
 *  override (string, case-insensitive) — and the pre-#599 default
 *  «керамика» — resolve through /specialties/all. */
export async function createTestService(
  api: APIRequestContext,
  overrides?: Record<string, unknown>,
) {
  const { specialty: legacyTitle, ...rest } = overrides ?? {};
  const data: Record<string, unknown> = {
    title: `Услуга ${uid()}`,
    description: "e2e seed service",
    image_url: "",
    min_age: 5,
    max_age: null,
    duration: 90,
    record_info: "e2e seed",
    tariffs: [],
    tag_ids: [],
    ...rest,
  };
  if (!("specialty_id" in data)) {
    [data.specialty_id] = await resolveSpecialtyIds(api, [
      typeof legacyTitle === "string" && legacyTitle !== ""
        ? legacyTitle
        : "керамика",
    ]);
  }
  const resp = await api.post(`${BACKEND}/api/v1/services`, { data });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/**
 * Create a test photo via backend API (GH #211 Task 10).
 * The 4-owner model allows AT MOST ONE of client_id/service_id/activity_id/
 * location_id — sending ≥2 yields a server 422 (used by the modal error e2e).
 */
export async function createTestPhoto(
  api: APIRequestContext,
  overrides?: Record<string, unknown>,
) {
  const resp = await api.post(`${BACKEND}/api/v1/photos`, {
    data: {
      filename: `/images/e2e-photo-${uid()}.jpg`,
      is_public: true,
      ...overrides,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test tag via backend API ({ id, title }) — #172: tag → title. */
export async function createTestTag(
  api: APIRequestContext,
  overrides?: { title?: string },
) {
  const resp = await api.post(`${BACKEND}/api/v1/tags`, {
    data: { title: overrides?.title || `test-tag ${uid()}` },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test visitor linked to a client via backend API. */
export async function createTestVisitor(
  api: APIRequestContext,
  clientId: string,
  overrides?: { name?: string },
) {
  const resp = await api.post(`${BACKEND}/api/v1/visitors`, {
    data: {
      name: overrides?.name || `Test Visitor ${uid()}`,
      client_id: clientId,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test visit for a record (optionally linked to a visitor). */
export async function createTestVisit(
  api: APIRequestContext,
  recordId: string,
  visitorId?: string,
  overrides?: Record<string, unknown>,
) {
  const resp = await api.post(`${BACKEND}/api/v1/visits`, {
    data: {
      record_id: recordId,
      visitor_id: visitorId ?? null,
      price: 3500,
      ...overrides,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test payment for a record via backend API. */
export async function createTestPayment(
  api: APIRequestContext,
  recordId: string,
  overrides?: { amount?: number },
) {
  const resp = await api.post(`${BACKEND}/api/v1/payments`, {
    data: {
      record_id: recordId,
      amount: overrides?.amount ?? 3500,
      cashbox_id: CASHBOX_CARD_ID,
    },
  });
  expect(resp.ok()).toBeTruthy();
  return await resp.json();
}

/** Create a test tag and link it to a master (master_tags join row). */
export async function createTestMasterTag(
  api: APIRequestContext,
  masterId: string,
) {
  const tag = await createTestTag(api);
  linkTag("master_tags", masterId, tag.id);
  return tag;
}

/** Create a test tag and link it to a client (client_tags join row). */
export async function createTestClientTag(
  api: APIRequestContext,
  clientId: string,
) {
  const tag = await createTestTag(api);
  linkTag("client_tags", clientId, tag.id);
  return tag;
}

// ─── Direct DB writes (rows with no API writer) ─────────────────────────────
//
// users / join tables have no create endpoint — backend E2E tests insert them
// the same way via raw SQL. The sqlite3 CLI is available in the image (used
// by db-query.ts / sqlite-exec.ts for DB verification).

function resolveDBPath(): string {
  return resolveTestDbPath({
    shardId: process.env.SHARD_ID,
    testDbPath: process.env.TEST_DB_PATH,
  });
}

function sqlValue(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "NULL";
  return `'${String(v).replace(/'/g, "''")}'`;
}

function executeSQL(sql: string): void {
  // The SQL rides inside a DOUBLE-QUOTED shell command — escape shell
  // metacharacters: `"` ends the command, `$` would be variable-expanded
  // (the Argon2 hash `$argon2id$v=19$m=65536…` lost its `$` markers that
  // way and the backend 500'd verifying the mangled hash — T14).
  const shellSafe = sql.replace(/"/g, '\\"').replace(/\$/g, "\\$");
  sqliteExecWithRetry(`sqlite3 "${resolveDBPath()}" "${shellSafe}"`);
}

/** Link an entity to a tag via the join table (backend tests do the same via raw SQL). */
export function linkTag(
  table: "master_tags" | "client_tags",
  entityId: string,
  tagId: string,
): void {
  executeSQL(
    table === "master_tags"
      ? `INSERT INTO master_tags (master_id, tag_id) VALUES (${sqlValue(entityId)}, ${sqlValue(tagId)})`
      : `INSERT INTO client_tags (client_id, tag_id) VALUES (${sqlValue(entityId)}, ${sqlValue(tagId)})`,
  );
}

/** Link a photo to a tag via the photo_tags join table (GH #211 Task 10). */

/** Link a record to a tag via the record_tags join table (GH #318 — the
 *  table has no API writer; backend domain tests insert the same way). */
export function linkRecordTag(recordId: string, tagId: string): void {
  executeSQL(
    `INSERT INTO record_tags (record_id, tag_id) VALUES (${sqlValue(recordId)}, ${sqlValue(tagId)})`,
  );
}

export function linkPhotoTag(photoId: string, tagId: string): void {
  executeSQL(
    `INSERT INTO photo_tags (photo_id, tag_id) VALUES (${sqlValue(photoId)}, ${sqlValue(tagId)})`,
  );
}

/**
 * Link an already-seeded user to a staff card by phone (users have no create
 * endpoint; backend tests link via UPDATE staff SET user_id=…). Renamed from
 * `linkUserToMaster` (#266: users.master_id → users.staff_id). #611: the
 * link lives on the CARD side — staff.user_id (users.staff_id is gone).
 */
export function linkUserToStaff(phone: string, staffId: string): void {
  executeSQL(
    `UPDATE staff SET user_id=(SELECT id FROM users WHERE phone=${sqlValue(phone)}) WHERE id=${sqlValue(staffId)}`,
  );
}

/**
 * Fixed e2e plaintext password + its precomputed Argon2id hash (GH #247
 * §4.8, T14). The hash was generated once with the pinned parameters from
 * backend/src/auth/passwords.py (Argon2id v=19 m=65536 t=3 p=4 — the salt
 * lives inside the hash string, so the fixed constant verifies fine) via:
 *   cd backend && uv run python -c \
 *     "from src.auth.passwords import hash_password; print(hash_password('e2e-pass-91d8ac5e'))"
 * Obviously-fake demo password, same spirit as the seeded admin12345
 * (public repo, dev/test only).
 */
export const E2E_PASSWORD = "e2e-pass-91d8ac5e";
export const E2E_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$/CDip4z1urPp5KFuifw3sA$Df8mLeKc4FqU12J2R34WMkhm9nhH2blGceK5G9yfHXQ";

/**
 * Create a staff user row directly (no API writer exists; mirrors the raw
 * INSERT used by backend tests). Defaults: is_active=1, role='master',
 * email/password/confirmation flags NULL/false. `password_hash` is the
 * precomputed Argon2 constant (GH #247 §4.8) — NOT a literal — so the row
 * can actually authenticate with `E2E_PASSWORD` (T14 login-flow specs);
 * the hash is deterministic to verify because the salt is embedded.
 *
 * #611: the card link lives on the card side (`staff.user_id`) —
 * `users.staff_id`/`users.client_id` are gone. The `masterId` param stays as
 * the legacy alias for the linked staff card id; when supplied (and not
 * suppressed by `noStaffId`) the link is written via {@link linkUserToStaff}.
 */
export function seedUser(overview: {
  phone: string;
  role?: "admin" | "master";
  masterId?: string;
  isActive?: number;
  /**
   * GH #262 S6 — explicit "no staff card". Suppresses the card-side link
   * (`staff.user_id`) even when `masterId` is supplied, so the scenario reads
   * clearly at the call site (a user may legitimately have no card — spec
   * D7/D9, «Аноним» fallback). Without the flag `masterId` links the card.
   */
  noStaffId?: boolean;
}): string {
  const id = crypto.randomUUID();
  executeSQL(
    // GH #247 T1 added the lockout-ladder columns (failed_login_attempts,
    // lock_level, locked_until) — NOT NULL, so the INSERT must set them.
    // #611: no staff_id/client_id here — the link lives on the card side.
    `INSERT INTO users (id, phone, email, password_hash, role, email_is_confirmed, phone_is_confirmed, failed_login_attempts, lock_level, locked_until, is_active, created_at, updated_at) VALUES (${sqlValue(id)}, ${sqlValue(overview.phone)}, NULL, ${sqlValue(E2E_PASSWORD_HASH)}, ${sqlValue(overview.role ?? "master")}, 0, 0, 0, 0, NULL, ${overview.isActive ?? 1}, datetime('now'), datetime('now'))`,
  );
  // noStaffId wins over masterId: a cardless user links to NO staff row.
  if (!overview.noStaffId && overview.masterId) {
    linkUserToStaff(overview.phone, overview.masterId);
  }
  return id;
}

/**
 * Create a staff user that can LOG IN with `E2E_PASSWORD` (T14). Alias of
 * seedUser with an explicit name at call sites that care about login flows
 * (the hash is the precomputed Argon2 constant — no hashing at test time).
 */
export function seedStaffUser(overview: {
  phone: string;
  role?: "admin" | "master";
  masterId?: string;
  isActive?: number;
}): string {
  return seedUser(overview);
}

/**
 * Hard-delete an activity in cleanup under the GH #286 deferred-delete
 * contract (mirror of {@link cleanupRecord} for the unified DELETE contract).
 *
 * The unified route has NO bare-DELETE execution anymore (bare → 422
 * `expected_state_required`). Flow (plan Task 7 (а)):
 *   1. `?dry_run=true` preview — pure, never deletes:
 *        404 → already gone, done;
 *        204 → clean activity → commit with `{expected: {}}`;
 *        409 → tree: build `expected` from the `items` ids of ALL nodes
 *              (records + aggregated visits/payments — the recursive
 *              two-level subtree) → commit.
 * The execute DELETE carries `{expected}` (NO resolutions — activities
 * have no resolution flow; the handwritten ActivityService.delete
 * cascades records/visits/payments + photo SET NULL + join rows).
 * Swallowed outcomes: 404 (already deleted — a re-cleanup of a succeeded
 * test, idempotent) and 409 `stale_dependencies` (deps changed between the
 * preview and the commit — e.g. the test's own UI deleted them mid-flight;
 * the tree re-previewed milliseconds earlier cannot otherwise 409). Every
 * OTHER error (422 contract break, 5xx, network) THROWS — a silently
 * broken contract must not look like a green cleanup.
 */
export async function cleanupActivity(
  api: APIRequestContext,
  activityId: string,
) {
  const preview = await api.delete(
    `${BACKEND}/api/v1/activities/${activityId}?dry_run=true`,
  );
  if (preview.status() === 404) return; // already deleted — nothing to clean
  let payload: Record<string, unknown> = { expected: {} };
  if (preview.status() === 409) {
    const body = (await preview.json().catch(() => null)) as {
      dependencies?: Array<{
        entity: string;
        items?: Array<{ id: string }> | null;
      }>;
    } | null;
    // expected = ids from the items of EVERY node (records + the recursive
    // visits/payments levels); auto deps (photos/activity_tags) carry no
    // items → excluded, matching the backend subset-check.
    const expected: Record<string, string[]> = {};
    for (const dep of body?.dependencies ?? []) {
      if (dep.items && dep.items.length > 0) {
        expected[dep.entity] = dep.items.map((item) => item.id);
      }
    }
    payload = { expected };
  } else if (preview.status() !== 204) {
    throw new Error(
      `cleanupActivity: dry-run preview failed with HTTP ${preview.status()}`,
    );
  }
  const commit = await api.delete(
    `${BACKEND}/api/v1/activities/${activityId}`,
    { data: payload },
  );
  // Re-cleanup semantics: 404 (already gone) + 409 (mid-cleanup drift) are
  // swallowed; everything else must surface.
  if (commit.status() === 404 || commit.status() === 409) return;
  if (!commit.ok()) {
    throw new Error(
      `cleanupActivity: commit DELETE failed with HTTP ${commit.status()}`,
    );
  }
}

/**
 * Delete entity via API (ignore errors — used in cleanup).
 * Always call this in test cleanup to prevent data leaking between tests.
 *
 * Addendum 13 / GH #139 T8: bodyless DELETE is a DRY-RUN. On 409
 * (entity has dependencies) the body lists them, and a second DELETE with
 * `{"resolutions": {"<entity>": "cascade"}}` executes for real. Without the
 * retry, cleanup silently 409s and test data leaks between tests (the exact
 * leak `cleanupRecord` was added for — generalized here so client/master/
 * service cleanups cascade their blocking deps too; e.g. a client keeps its
 * `visitors` after its records were deleted). Only deps whose
 * allowed_actions include "cascade" are resolved (Mode-B archive-only deps
 * stay blocked, same as today's silent behavior).
 *
 * GH #286: the `/api/v1/activities/{id}` branch routes to
 * {@link cleanupActivity} — the unified deferred-delete contract replaced
 * the bare-DELETE execution (which would 422 now).
 */
export async function cleanup(api: APIRequestContext, path: string) {
  const activityMatch = path.match(/^\/api\/v1\/activities\/([^/?]+)$/);
  if (activityMatch) {
    // #286 unified DELETE contract — the generic resolutions flow does not
    // apply (bare DELETE → 422 expected_state_required).
    return cleanupActivity(api, activityMatch[1]);
  }
  const tagMatch = path.match(/^\/api\/v1\/tags\/([^/?]+)$/);
  if (tagMatch) {
    // #318 unified DELETE contract — same as records/activities: the bare
    // DELETE (and the resolutions-only retry below) would 422 now.
    return cleanupTag(api, tagMatch[1]);
  }
  // GH #324 delete-family subjects — the same unified contract (bare DELETE
  // → 422, resolutions-only retry → 422): route to the dry-run-then-commit
  // cleaner instead of the generic path below. Settings ride the #584
  // branch paths (/api/v1/my/{master,admin,client}/settings/{id} — the
  // same family transport mounted under the branch prefixes); the former
  // flat /api/v1/user-settings/{id} no longer exists.
  if (
    /^\/api\/v1\/(photos|visitors|positions|visits|payments)\/[^/?]+$/.test(
      path,
    )
  ) {
    return cleanupFamilySubject(api, path);
  }
  if (/^\/api\/v1\/my\/(master|admin|client)\/settings\/[^/?]+$/.test(path)) {
    return cleanupFamilySubject(api, path);
  }
  // GH #345 archivable family (staff/clients/services/locations/materials)
  // — the same unified contract: the bare DELETE → 422
  // `expected_state_required` (form check precedes the probe — even a
  // 404-eligible id 422s), so the generic path below silently no-ops and
  // leaks rows. Route to the dry-run-then-commit cleaner instead.
  if (
    /^\/api\/v1\/(staff|clients|services|locations|materials)\/[^/?]+$/.test(
      path,
    )
  ) {
    return cleanupArchivableSubject(api, path);
  }
  try {
    const resp = await api.delete(`${BACKEND}${path}`);
    if (resp.status() === 409) {
      const body = (await resp.json().catch(() => null)) as {
        dependencies?: Array<{ entity: string; allowed_actions?: string[] }>;
      } | null;
      const resolutions: Record<string, string> = {};
      for (const dep of body?.dependencies ?? []) {
        if ((dep.allowed_actions ?? []).includes("cascade")) {
          resolutions[dep.entity] = "cascade";
        }
      }
      if (Object.keys(resolutions).length > 0) {
        await api.delete(`${BACKEND}${path}`, { data: { resolutions } });
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Hard-delete a record in cleanup under the GH #285 rev7 DELETE contract.
 *
 * The OLD shape (resolutions-only body) is REJECTED now: every record DELETE
 * must carry `expected` — the uuid id-sets snapshotted from the dependency
 * tree (bare no-body DELETE → 422 `expected_state_required`, resolutions-only
 * body → 422 too). Flow:
 *   1. `?dry_run=true` preview — pure, never deletes:
 *        404 → already gone, done;
 *        204 → clean record → execute with `{expected: {}}`;
 *        409 → tree: build `expected` from the nodes' `items` ids (auto
 *              nodes carry none → excluded from the check per rev8) and
 *              `resolutions` = cascade for every dep whose allowed_actions
 *              include it (same policy as `cleanup`) → execute.
 * 409 `stale_dependencies` at execute-time is impossible here: `expected` is
 * built from the tree fetched milliseconds earlier. record_tags is auto=True
 * server-side; user-sent resolutions for auto deps are silently ignored
 * (deletion.py §16). Safe for dep-free records (204) and already-deleted rows
 * (404 — swallowed), so it is a drop-in replacement for
 * `cleanup(api, \`/api/v1/records/{id}\`)`.
 */
export async function cleanupRecord(api: APIRequestContext, recordId: string) {
  try {
    const preview = await api.delete(
      `${BACKEND}/api/v1/records/${recordId}?dry_run=true`,
    );
    if (preview.status() === 404) return; // already deleted — nothing to clean
    let payload: Record<string, unknown> = { expected: {} };
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{
          entity: string;
          allowed_actions?: string[];
          items?: Array<{ id: string }> | null;
        }>;
      } | null;
      const expected: Record<string, string[]> = {};
      const resolutions: Record<string, string> = {};
      for (const dep of body?.dependencies ?? []) {
        if (dep.items && dep.items.length > 0) {
          expected[dep.entity] = dep.items.map((item) => item.id);
        }
        if ((dep.allowed_actions ?? []).includes("cascade")) {
          resolutions[dep.entity] = "cascade";
        }
      }
      payload =
        Object.keys(resolutions).length > 0
          ? { resolutions, expected }
          : { expected };
    }
    await api.delete(`${BACKEND}/api/v1/records/${recordId}`, {
      data: payload,
    });
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Hard-delete a tag in cleanup under the GH #318 DELETE contract (a mirror
 * of {@link cleanupRecord} — the tag route is the same family shape).
 *
 * The bare DELETE is rejected now (422 `expected_state_required`; the old
 * `cleanup` resolutions-only retry too). Flow:
 *   1. `?dry_run=true` preview — pure, never deletes:
 *        404 → already gone, done;
 *        204 → clean tag → execute with `{expected: {}}`;
 *        409 → tree: build `expected` from the nodes' `items` ids (every
 *              tag dep is non-auto and carries items) and `resolutions` =
 *              cascade for every dep → execute.
 * All 8 tag deps are cascade + items-carrying, so the busy path always
 * sends both maps. `stale_dependencies` at execute-time is impossible:
 * `expected` is built from the tree fetched milliseconds earlier.
 */
export async function cleanupTag(api: APIRequestContext, tagId: string) {
  try {
    const preview = await api.delete(
      `${BACKEND}/api/v1/tags/${tagId}?dry_run=true`,
    );
    if (preview.status() === 404) return; // already deleted — nothing to clean
    let payload: Record<string, unknown> = { expected: {} };
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{
          entity: string;
          allowed_actions?: string[];
          items?: Array<{ id: string }> | null;
        }>;
      } | null;
      const expected: Record<string, string[]> = {};
      const resolutions: Record<string, string> = {};
      for (const dep of body?.dependencies ?? []) {
        if (dep.items && dep.items.length > 0) {
          expected[dep.entity] = dep.items.map((item) => item.id);
        }
        if ((dep.allowed_actions ?? []).includes("cascade")) {
          resolutions[dep.entity] = "cascade";
        }
      }
      payload =
        Object.keys(resolutions).length > 0
          ? { resolutions, expected }
          : { expected };
    }
    await api.delete(`${BACKEND}/api/v1/tags/${tagId}`, { data: payload });
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Hard-delete a delete-family subject (photos/visitors/positions/visits/
 * payments — GH #324) in cleanup under the unified deferred-delete contract.
 *
 * Structural mirror of {@link cleanupTag}: the bare DELETE is rejected now
 * (422 `expected_state_required`) and the generic {@link cleanup}'s
 * resolutions-only retry is too, so without this branch every photo/
 * position/visitor cleanup across the suite would silently 422 and leak
 * rows into later tests.
 *
 * Flow: 1. `?dry_run=true` preview — pure, never deletes:
 *          404 → already gone, done; 204 → clean row → `{expected: {}}`;
 *          409 → tree: `expected` = ids from the nodes' `items` (nodes
 *                without items are skipped — auto deps never verify) +
 *          `resolutions` = cascade for every dep that allows it.
 *       2. commit DELETE with the payload. 422 POSITION_IS_SYSTEM (a seed
 *          built-in slipped into cleanup) is swallowed — nothing to delete.
 */
export async function cleanupFamilySubject(
  api: APIRequestContext,
  path: string,
) {
  try {
    const preview = await api.delete(`${BACKEND}${path}?dry_run=true`);
    if (preview.status() === 404) return; // already deleted — nothing to clean
    let payload: Record<string, unknown> = { expected: {} };
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{
          entity: string;
          allowed_actions?: string[];
          items?: Array<{ id: string }> | null;
        }>;
      } | null;
      const expected: Record<string, string[]> = {};
      const resolutions: Record<string, string> = {};
      for (const dep of body?.dependencies ?? []) {
        if (dep.items && dep.items.length > 0) {
          expected[dep.entity] = dep.items.map((item) => item.id);
        }
        if ((dep.allowed_actions ?? []).includes("cascade")) {
          resolutions[dep.entity] = "cascade";
        }
      }
      payload =
        Object.keys(resolutions).length > 0
          ? { resolutions, expected }
          : { expected };
    } else if (preview.status() === 422) {
      return; // e.g. a seed system position — protected by design
    }
    await api.delete(`${BACKEND}${path}`, { data: payload });
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Hard-delete an archivable-family subject (staff/clients/services/
 * locations/materials — GH #345) in cleanup under the unified
 * deferred-delete contract.
 *
 * Structural mirror of {@link cleanupTag}: the bare DELETE is rejected now
 * (422 `expected_state_required`) and the generic {@link cleanup}'s
 * resolutions-only retry is too, so without this branch every client/
 * staff/material/service/location cleanup across the suite would silently
 * 422 and leak rows into later tests (resetToSeed only wipes the
 * transactional tables — the dictionaries accumulate).
 *
 * Flow: 1. `?dry_run=true` preview — pure, never deletes:
 *          404 → already gone, done; 204 → clean row → `{expected: {}}`;
 *          409 → tree: `expected` = ids from the nodes' `items` (nodes
 *                without items are skipped — auto deps never verify) +
 *          `resolutions` = cascade/nullify per each dep's only allowed
 *          action (choice deps carry exactly one today).
 *       2. commit DELETE with the payload. A blocked tree (staff with
 *          activities) 422s — cleanup must first remove the activities
 *          (caller's ordering), else the row survives intentionally.
 */
export async function cleanupArchivableSubject(
  api: APIRequestContext,
  path: string,
) {
  try {
    const preview = await api.delete(`${BACKEND}${path}?dry_run=true`);
    if (preview.status() === 404) return; // already deleted — nothing to clean
    let payload: Record<string, unknown> = { expected: {} };
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{
          entity: string;
          allowed_actions?: string[];
          items?: Array<{ id: string }> | null;
        }>;
      } | null;
      const expected: Record<string, string[]> = {};
      const resolutions: Record<string, string> = {};
      for (const dep of body?.dependencies ?? []) {
        if (dep.items && dep.items.length > 0) {
          expected[dep.entity] = dep.items.map((item) => item.id);
        }
        const action = dep.allowed_actions?.[0];
        if (action) {
          resolutions[dep.entity] = action;
        }
      }
      payload =
        Object.keys(resolutions).length > 0
          ? { resolutions, expected }
          : { expected };
    }
    await api.delete(`${BACKEND}${path}`, { data: payload });
  } catch {
    // Ignore cleanup errors
  }
}
