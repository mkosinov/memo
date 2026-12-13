/**
 * admin-activity.ts — the web-e2e activity factory (#593 Task 6) plus
 * the #634 two-tariff service factory.
 *
 * The booking flow needs a FUTURE activity: the home page lists
 * today+30 days only, while the seed schedule lives in the past — out
 * of the box the carousel shows just the private-booking last card.
 * Mirroring the admin donor's `createTestActivity`
 * (frontend/admin/e2e/fixtures/factories.ts), the factory logs the seed
 * ADMIN in via the API and POSTs an activity for tomorrow; the spec
 * reaches it through the «Завтра» calendar tab and books THAT card.
 *
 * #634: `overrides.serviceId` — plant the activity on a NON-default
 * service (e.g. `createTwoTariffService()`'s); the duration then comes
 * from THAT service (GET /services/{id}), not from seed services[0].
 * The two-tariff service factory POSTs a service with two distinct
 * tariffs through the same admin session (the booking form's tariff
 * picker and the free-slots math need a PAID service whose tariff ids
 * the spec holds); `deleteTestService` mirrors `deleteTestActivity`'s
 * deferred-delete drill — ALWAYS delete the activity FIRST (activities
 * is a blocked non-auto dep: the service cannot be deleted under it).
 *
 * IMPORT-TIME RULE (seed-ids donor): never call at module scope —
 * resolve inside test bodies only.
 */
import { request as playwrightRequest } from 'playwright/test';
import type { APIRequestContext } from 'playwright/test';
import { resolveBackendUrl } from '../lib/backend-url';
import { resolveWebPort } from '../lib/stack-port';

/** Seed admin (backend/src/seed; the admin donor globalSetup's creds). */
const ADMIN_PHONE = '+79990000001';
const ADMIN_PASSWORD = 'admin12345';

/** The created activity, as the booking spec consumes it. */
export interface TestActivity {
  id: string;
  start: string;
}

/** An admin API context: one login, cookie inside the context. */
async function adminContext(): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({
    baseURL: resolveBackendUrl(),
    extraHTTPHeaders: { Origin: `http://127.0.0.1:${resolveWebPort()}` },
  });
  const resp = await ctx.post('/api/v1/auth/login', {
    data: { phone: ADMIN_PHONE, password: ADMIN_PASSWORD },
  });
  if (!resp.ok()) {
    const body = (await resp.text()).slice(0, 200);
    await ctx.dispose();
    throw new Error(
      `[admin-activity] seed admin login failed: HTTP ${resp.status()} ${body}`,
    );
  }
  return ctx;
}

/** First page of a paginated list ({items} envelope or bare array). */
async function firstItems(ctx: APIRequestContext, path: string): Promise<Array<Record<string, any>>> {
  const resp = await ctx.get(path);
  if (!resp.ok()) {
    throw new Error(`[admin-activity] GET ${path} failed: HTTP ${resp.status()}`);
  }
  const json = (await resp.json()) as any;
  return json.items || json;
}

/**
 * Create a bookable activity TOMORROW at 12:00 UTC (the first seed
 * master/location — the admin donor's payload), return its id.
 *
 * GH #551: `overrides.capacity` — the factory default is 8; pass 0 to
 * plant a CLOSED activity («запись закрыта», booking → 409).
 * GH #634: `overrides.serviceId` — the activity lands on THAT service
 * (its duration is fetched from the service; unknown id → loud error).
 * Without the override the first seed service is used, as before.
 */
export async function createTomorrowActivity(
  overrides?: { capacity?: number; serviceId?: string },
): Promise<TestActivity> {
  const ctx = await adminContext();
  try {
    const [masters, locations, service] = await Promise.all([
      firstItems(ctx, '/api/v1/masters'),
      firstItems(ctx, '/api/v1/locations'),
      resolveService(ctx, overrides?.serviceId),
    ]);
    if (masters.length === 0 || locations.length === 0) {
      throw new Error('[admin-activity] seed masters/locations are empty');
    }
    // Tomorrow's UTC date (+24 h from now keeps the date part stable even
    // near midnight); noon keeps the slot safely in the future.
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    const resp = await ctx.post('/api/v1/activities', {
      data: {
        master_id: masters[0].id,
        service_id: service.id,
        location_id: locations[0].id,
        start: `${tomorrow}T12:00:00`,
        duration: service.duration || 90,
        capacity: overrides?.capacity ?? 8,
        is_private: false,
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] activity create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    const created = (await resp.json()) as TestActivity;
    return created;
  } finally {
    await ctx.dispose();
  }
}

/** Options of `plantActivity` (GH #761). */
export interface PlantActivityOptions {
  /** ISO date "YYYY-MM-DD" of the stand's zone. */
  date: string;
  /** Wall-clock start "HH:MM". */
  start: string;
  /** Minutes. */
  duration: number;
  isPrivate: boolean;
  locationId: string;
  capacity?: number;
  /** The #634 override: the activity lands on THAT service. */
  serviceId?: string;
}

/** Plant an activity at an explicit date, time and studio (GH #761: the
 * busy-time fixtures of the individual booking) — the seed's first master
 * and, unless overridden, the first seed service. Returns the created row. */
export async function plantActivity(options: PlantActivityOptions): Promise<TestActivity> {
  const ctx = await adminContext();
  try {
    const [masters, service] = await Promise.all([
      firstItems(ctx, '/api/v1/masters'),
      resolveService(ctx, options.serviceId),
    ]);
    if (masters.length === 0) {
      throw new Error('[admin-activity] seed masters are empty');
    }
    const resp = await ctx.post('/api/v1/activities', {
      data: {
        master_id: masters[0].id,
        service_id: service.id,
        location_id: options.locationId,
        start: `${options.date}T${options.start}:00`,
        duration: options.duration,
        capacity: options.capacity ?? 8,
        is_private: options.isPrivate,
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] activity create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    return (await resp.json()) as TestActivity;
  } finally {
    await ctx.dispose();
  }
}

/** The first studio of the ANONYMOUS dictionary (GH #761) — a studio the
 * site form can offer for sure. */
export async function firstPublicStudio(): Promise<{ id: string; title: string }> {
  const ctx = await playwrightRequest.newContext();
  try {
    const resp = await ctx.get(`${resolveBackendUrl()}/api/v1/public/locations`);
    if (!resp.ok()) {
      throw new Error(`[admin-activity] public studios failed: HTTP ${resp.status()}`);
    }
    const locations = (await resp.json()) as Array<{ id: string; title: string }>;
    if (locations.length === 0) {
      throw new Error('[admin-activity] public studios are empty');
    }
    return locations[0];
  } finally {
    await ctx.dispose();
  }
}

/** The service an activity is planted on: the explicit #634 override
 * (fetched by id — the paginated list may not contain a fresh service)
 * or, by default, the admin donor's first seed service. */
async function resolveService(
  ctx: APIRequestContext,
  serviceId?: string,
): Promise<Record<string, any>> {
  if (serviceId) {
    const resp = await ctx.get(`/api/v1/services/${serviceId}`);
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] service ${serviceId} lookup failed: HTTP ${resp.status()}`,
      );
    }
    return (await resp.json()) as Record<string, any>;
  }
  const services = await firstItems(ctx, '/api/v1/services');
  if (services.length === 0) {
    throw new Error('[admin-activity] seed services are empty');
  }
  return services[0];
}

/** Delete a factory activity — the admin donor's `cleanupActivity` drill
 * (dry-run preview → real DELETE with the `expected` dependency state;
 * bodyless DELETE is only a dry-run, GH #139 T8). The booking's records
 * were already cleaned by the callcheck fixture, so the common case is a
 * dependency-free `{expected: {}}` commit; 404 (already gone) and 409
 * (mid-cleanup drift) are swallowed like the donor's. */
export async function deleteTestActivity(activityId: string): Promise<void> {
  const ctx = await adminContext();
  try {
    const preview = await ctx.delete(`/api/v1/activities/${activityId}?dry_run=true`);
    if (preview.status() === 404) return;
    const payload: Record<string, unknown> = { expected: {} };
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{ entity: string; items?: Array<{ id: string }> | null }>;
      } | null;
      const expected: Record<string, string[]> = {};
      for (const dep of body?.dependencies ?? []) {
        if (dep.items && dep.items.length > 0) {
          expected[dep.entity] = dep.items.map((item) => item.id);
        }
      }
      payload.expected = expected;
    } else if (preview.status() !== 204) {
      throw new Error(
        `[admin-activity] dry-run preview failed: HTTP ${preview.status()}`,
      );
    }
    const commit = await ctx.delete(`/api/v1/activities/${activityId}`, {
      data: payload,
    });
    if (commit.status() === 404 || commit.status() === 409) return;
    if (!commit.ok()) {
      throw new Error(
        `[admin-activity] activity delete failed: HTTP ${commit.status()} ` +
          (await commit.text()).slice(0, 200),
      );
    }
  } finally {
    await ctx.dispose();
  }
}

// ── #676: the group+individual tariff service ──────────────────────────────

/** Deterministic, unmistakable titles — the spec picks tariffs by these
 * substrings (the schedule card heading is the service title). */
export const INDIVIDUAL_SERVICE_TITLE = '676-E2E-УСЛУГА';
export const TARIFF_GROUP_A_TITLE = '676-E2E-ТАРИФ ГРУППОВОЙ БАЗОВЫЙ';
export const TARIFF_GROUP_B_TITLE = '676-E2E-ТАРИФ ГРУППОВОЙ ПРЕМИУМ';
export const TARIFF_INDIVIDUAL_TITLE = '676-E2E-ТАРИФ ИНДИВИДУАЛЬНЫЙ';
/** Distinct non-zero prices — the group range is A..B; the individual row
 * must never stretch it (#676). */
export const TARIFF_GROUP_A_PRICE = 2500;
export const TARIFF_GROUP_B_PRICE = 3500;
export const TARIFF_INDIVIDUAL_PRICE = 5000;

/**
 * Create a PUBLIC paid service with TWO group tariffs and ONE individual
 * tariff (#676: the web range / group counters see the group rows only,
 * the price hint keeps all three) via the admin API, return its id +
 * ALL tariff ids. Tariff types ride the create payload explicitly —
 * NOT derived from titles (the seed/migration title heuristics are a
 * data-migration concern, not a factory one).
 */
export async function createServiceWithIndividualTariff(): Promise<TestServiceWithTariffs> {
  const ctx = await adminContext();
  try {
    const specialties = await firstItems(ctx, '/api/v1/specialties/all');
    if (specialties.length === 0) {
      throw new Error('[admin-activity] seed specialties are empty');
    }
    const resp = await ctx.post('/api/v1/services', {
      data: {
        specialty_id: specialties[0].id,
        title: INDIVIDUAL_SERVICE_TITLE,
        description: 'E2E #676: услуга с групповыми и индивидуальным тарифами',
        image_url: '/images/card-watercolor.jpg',
        min_age: 6,
        duration: 90,
        record_info: '',
        tariffs: [
          { title: TARIFF_GROUP_A_TITLE, price: TARIFF_GROUP_A_PRICE, tariff_type: 'group' },
          { title: TARIFF_GROUP_B_TITLE, price: TARIFF_GROUP_B_PRICE, tariff_type: 'group' },
          { title: TARIFF_INDIVIDUAL_TITLE, price: TARIFF_INDIVIDUAL_PRICE, tariff_type: 'individual' },
        ],
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] individual-tariff service create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    const created = (await resp.json()) as {
      id: string;
      title: string;
      tariffs: TestTariff[];
    };
    return {
      id: created.id,
      title: created.title,
      tariffs: created.tariffs.map((t) => ({
        id: t.id,
        title: t.title,
        price: t.price,
      })),
    };
  } finally {
    await ctx.dispose();
  }
}

/**
 * Flip ONE tariff's `tariff_type` on an existing factory service (#676
 * scenario 6 — the admin toggles the type, the web range/counters react).
 * Full PUT (the service update contract is a full re-create, GH #357):
 * the current row is fetched first and written back with the SAME ids —
 * only the target tariff's type changes. Loud on any non-OK.
 */
export async function setTariffType(
  serviceId: string,
  tariffId: string,
  tariffType: 'group' | 'individual',
): Promise<void> {
  const ctx = await adminContext();
  try {
    const resp = await ctx.get(`/api/v1/services/${serviceId}`);
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] service ${serviceId} lookup failed: HTTP ${resp.status()}`,
      );
    }
    const svc = (await resp.json()) as Record<string, any>;
    const tariffs = (svc.tariffs ?? []).map((t: Record<string, any>) => ({
      id: t.id as string,
      title: t.title as string,
      description: (t.description ?? '') as string,
      price: t.price as number,
      audience: t.audience as string,
      tariff_type: t.id === tariffId ? tariffType : (t.tariff_type ?? 'group'),
    }));
    const put = await ctx.put(`/api/v1/services/${serviceId}`, {
      data: {
        title: svc.title,
        description: svc.description ?? '',
        image_url: svc.image_url ?? '',
        specialty_id: svc.specialty_id,
        min_age: svc.min_age ?? 0,
        max_age: svc.max_age ?? 18,
        duration: svc.duration,
        record_info: svc.record_info ?? '',
        tariffs,
        tag_ids: (svc.tags ?? []).map((t: Record<string, any>) => t.id),
        materials: (svc.materials ?? []).map((m: Record<string, any>) =>
          m.note ? { material_id: m.id, note: m.note } : { material_id: m.id },
        ),
        is_public: svc.is_public ?? true,
      },
    });
    if (!put.ok()) {
      throw new Error(
        `[admin-activity] tariff type flip failed: HTTP ${put.status()} ` +
          (await put.text()).slice(0, 200),
      );
    }
  } finally {
    await ctx.dispose();
  }
}

// ── GH #634: the two-tariff service ────────────────────────────────────────

/** Deterministic, unmistakable titles — the specs pick tariffs by these
 * substrings (the schedule card heading is the service title). */
export const TWO_TARIFF_SERVICE_TITLE = '634-E2E-УСЛУГА';
export const TARIFF_BASIC_TITLE = '634-E2E-ТАРИФ БАЗОВЫЙ';
export const TARIFF_PREMIUM_TITLE = '634-E2E-ТАРИФ ПРЕМИУМ';
/** Distinct non-zero prices — asserting which tariff was picked. */
export const TARIFF_BASIC_PRICE = 1500;
export const TARIFF_PREMIUM_PRICE = 2500;

/** One created tariff, as the specs consume it. */
export interface TestTariff {
  id: string;
  title: string;
  price: number;
}

/** The created two-tariff service: its id and BOTH tariff ids (the
 * booking wire needs a tariff_id per visit on a paid service — a
 * tariff-less visit 422s TARIFF_REQUIRED). */
export interface TestServiceWithTariffs {
  id: string;
  title: string;
  /** Exactly the two created tariffs (order NOT guaranteed — pick by
   * title or id, never by index). */
  tariffs: TestTariff[];
}

/**
 * Create a PUBLIC paid service with exactly two tariffs via the admin
 * API (`POST /api/v1/services` — the direction rides the first seed
 * specialty), return its id + tariff ids. is_public defaults true (GH
 * #606) — the booking probe requires an active+public service, so the
 * defaults are exactly right; tariffs are created nested (ids are
 * server-assigned, GH #357).
 */
export async function createTwoTariffService(): Promise<TestServiceWithTariffs> {
  const ctx = await adminContext();
  try {
    const specialties = await firstItems(ctx, '/api/v1/specialties/all');
    if (specialties.length === 0) {
      throw new Error('[admin-activity] seed specialties are empty');
    }
    const resp = await ctx.post('/api/v1/services', {
      data: {
        specialty_id: specialties[0].id,
        title: TWO_TARIFF_SERVICE_TITLE,
        description: 'E2E #634: услуга с двумя тарифами',
        image_url: '/images/card-watercolor.jpg',
        min_age: 6,
        duration: 90,
        record_info: '',
        tariffs: [
          { title: TARIFF_BASIC_TITLE, price: TARIFF_BASIC_PRICE },
          { title: TARIFF_PREMIUM_TITLE, price: TARIFF_PREMIUM_PRICE },
        ],
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] two-tariff service create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    const created = (await resp.json()) as {
      id: string;
      title: string;
      tariffs: TestTariff[];
    };
    return {
      id: created.id,
      title: created.title,
      tariffs: created.tariffs.map((t) => ({
        id: t.id,
        title: t.title,
        price: t.price,
      })),
    };
  } finally {
    await ctx.dispose();
  }
}

// ── GH #765: the lead-window service + staff-record helpers ────────────────

/** Unmistakable title — the #765 spec's cards carry it as the heading. */
export const LEAD_WINDOW_SERVICE_TITLE = '765-E2E-ОКНО-ЗАПИСИ';
export const LEAD_WINDOW_TARIFF_TITLE = '765-E2E-ТАРИФ БАЗОВЫЙ';
export const LEAD_WINDOW_TARIFF_PRICE = 3000;

/**
 * Create a PUBLIC paid service dedicated to the #765 lead-window spec
 * (one group tariff — the activity cards render the title as the
 * heading; activities carry no title of their own). Mirrors
 * `createTwoTariffService`'s admin-API drill with a single tariff.
 */
export async function createLeadWindowService(): Promise<TestServiceWithTariffs> {
  const ctx = await adminContext();
  try {
    const specialties = await firstItems(ctx, '/api/v1/specialties/all');
    if (specialties.length === 0) {
      throw new Error('[admin-activity] seed specialties are empty');
    }
    const resp = await ctx.post('/api/v1/services', {
      data: {
        specialty_id: specialties[0].id,
        title: LEAD_WINDOW_SERVICE_TITLE,
        description: 'E2E #765: услуга окна записи групповых занятий',
        image_url: '/images/card-watercolor.jpg',
        min_age: 6,
        duration: 90,
        record_info: '',
        tariffs: [
          { title: LEAD_WINDOW_TARIFF_TITLE, price: LEAD_WINDOW_TARIFF_PRICE, tariff_type: 'group' },
        ],
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] lead-window service create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    const created = (await resp.json()) as {
      id: string;
      title: string;
      tariffs: TestTariff[];
    };
    return {
      id: created.id,
      title: created.title,
      tariffs: created.tariffs.map((t) => ({
        id: t.id,
        title: t.title,
        price: t.price,
      })),
    };
  } finally {
    await ctx.dispose();
  }
}

/** A staff-created record, as the #765 spec consumes it. */
export interface StaffRecord {
  id: string;
  activity_id: string;
  status: string;
  seats: number;
}

/**
 * Create ONE record on an activity through the STAFF API
 * (`POST /api/v1/records`, permission `records:write` — the seed admin
 * session this fixture logs in, the `adminContext` pattern). Phone-based
 * mode: the server find-or-creates the client; the visit's `name`
 * find-or-creates its visitor (the admin donor's createTestRecord shape
 * — `price` is REQUIRED on the staff wire, unlike the client one where
 * the server computes it). Clean the client-side rows with
 * `cleanupCallcheckData(phone)`; the activity delete cascades the record
 * itself. GH #765 US-6: an active record (status `waiting`) on an
 * in-lead-window session makes it visible in the public list again.
 */
export async function createStaffRecord(
  activityId: string,
  options?: { phone?: string; visitorName?: string; price?: number; comment?: string },
): Promise<StaffRecord> {
  const ctx = await adminContext();
  try {
    const resp = await ctx.post('/api/v1/records', {
      data: {
        activity_id: activityId,
        phone: options?.phone,
        comment: options?.comment,
        notify: false,
        visits: [
          {
            name: options?.visitorName ?? 'Тест Гость',
            price: options?.price ?? 0,
          },
        ],
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] staff record create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    const created = (await resp.json()) as Record<string, unknown>;
    return {
      id: String(created.id),
      activity_id: String(created.activity_id),
      status: String(created.status),
      seats: Number(created.seats),
    };
  } finally {
    await ctx.dispose();
  }
}

/**
 * Delete a factory service — `deleteTestActivity`'s deferred-delete
 * drill against `DELETE /api/v1/services/{id}` (dry-run preview → real
 * commit with the `expected` state; bodyless DELETE is rejected, GH
 * #345 §4.1). 404 (already gone) is swallowed.
 *
 * ORDER CONTRACT: delete the ACTIVITY first — activities is the
 * service's BLOCKED non-auto dep, undeletable under a live activity
 * (commit → 422 «archive instead»). A paid service ALSO previews 409
 * with only AUTO deps (tariffs/service_tags/service_materials always
 * hang off it) — that tree is fine: the commit `{expected: {}}` passes
 * the expected check (auto nodes are exempt) and resolve_delete
 * cascades them. So the 409 preview is loud ONLY when a non-auto node
 * rides in the tree — never a silent leak into the shared test DB.
 */
export async function deleteTestService(serviceId: string): Promise<void> {
  const ctx = await adminContext();
  try {
    const preview = await ctx.delete(`/api/v1/services/${serviceId}?dry_run=true`);
    if (preview.status() === 404) return;
    if (preview.status() === 409) {
      const body = (await preview.json().catch(() => null)) as {
        dependencies?: Array<{ entity: string; auto?: boolean }>;
      } | null;
      const blocked = (body?.dependencies ?? []).find((dep) => dep.auto === false);
      if (blocked) {
        throw new Error(
          `[admin-activity] service still depends on ${blocked.entity} (an ` +
            `activity?) — delete the activity FIRST, then the service`,
        );
      }
      // All-auto tree (tariffs et al.) — the commit below cascades them.
    } else if (preview.status() !== 204) {
      throw new Error(
        `[admin-activity] service dry-run preview failed: HTTP ${preview.status()}`,
      );
    }
    const commit = await ctx.delete(`/api/v1/services/${serviceId}`, {
      data: { expected: {} },
    });
    if (commit.status() === 404 || commit.status() === 409) return;
    if (!commit.ok()) {
      throw new Error(
        `[admin-activity] service delete failed: HTTP ${commit.status()} ` +
          (await commit.text()).slice(0, 200),
      );
    }
  } finally {
    await ctx.dispose();
  }
}
