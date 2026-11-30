/**
 * api-booking.ts — API booking helper for the web-e2e (GH #634 Task 1).
 *
 * `bookViaApi` performs an AUTHORIZED client booking
 * (`POST /api/v1/my/client/records`, #499 §5) as seed client c1: the
 * project storageState (playwright.config.ts) already carries the
 * `memo_client_session` cookie in the test's browser context, and
 * `page.request.post` shares that cookie storage — the owner of the
 * record is the SESSION's client card, never the wire (the schema is
 * strict `MyRecordCreate`, extra="forbid": no client_id / visitor_id /
 * price / seats / status pass through).
 *
 * The NUMBER OF SEATS is encoded as the LENGTH of `visits` (seats =
 * len(visits) server-side; there is no `seats` wire field). Each visit
 * may carry `name`/`age`/`tariff_id`; a visit WITHOUT `tariff_id` gets
 * the activity's service's FIRST active tariff auto-resolved (one DB
 * read via db-query — the web form's own first-tariff default), which
 * makes `[{}]` work on paid seed services; a service without tariffs
 * books at price 0 (the server's contract, US-2).
 *
 * Errors surface LOUD: 409 capacity / 404 unknown-private activity /
 * 422 tariff+phone validation throw with the status in the message.
 * Soft anti-spam ceiling: 20 records / 40 visits per account per
 * 15 min → 429 (fixture volumes stay far below).
 *
 * IMPORT-TIME RULE (seed-ids donor): never call at module scope —
 * resolve inside test bodies only.
 */
import type { Page } from 'playwright/test';
import { resolveBackendUrl } from '../lib/backend-url';
import { resolveWebPort } from '../lib/stack-port';
import { queryDBRow } from './db-query';

/** Seed client c1 «Анна Иванова» — the record's contact phone (the
 * #499 wire requires one; it is domain-validated only, never a lookup
 * key — the owner comes from the session). */
export const BOOKING_PHONE = '+79001234567';

/** One seat of the booking wire (the strict `MyVisitCreate` fields). */
export interface ApiVisit {
  name?: string;
  age?: number;
  tariff_id?: string;
}

/** One created visit as the 201 body echoes it. */
export interface ApiBookingVisit {
  name: string | null;
  age: number | null;
  tariff_id: string | null;
  price: number;
}

/** The 201 body of `POST /api/v1/my/client/records` (`MyRecordResponse`). */
export interface ApiBooking {
  id: string;
  activity_id: string;
  start: string;
  comment: string | null;
  visits: ApiBookingVisit[];
}

const esc = (value: string): string => value.replace(/'/g, "''");

/**
 * Book `visits.length` seats on the activity as seed client c1 via the
 * API (pre-bookings and competitive bookings for the free-slots specs —
 * no UI needed). Returns the parsed 201 body; any non-201 throws.
 */
export async function bookViaApi(
  page: Page,
  activityId: string,
  visits: ApiVisit[],
): Promise<ApiBooking> {
  if (visits.length === 0) {
    throw new Error('[api-booking] visits must carry at least one seat');
  }

  // Auto-tariff: one shared id for every visit that omits tariff_id (the
  // paid-service contract makes it mandatory — a tariff-free service yields
  // null and the server prices the seat 0). #676: GROUP tariffs are preferred
  // — the booking form's own default now resolves over the group rows only,
  // so the API booking mirrors it (an all-individual service falls back to
  // its only tariff, the private-МК path unchanged).
  let firstTariffId: string | null = null;
  if (visits.some((visit) => !visit.tariff_id)) {
    const row = queryDBRow(
      `SELECT t.id FROM tariffs t ` +
        `JOIN activities a ON a.service_id = t.service_id ` +
        `WHERE a.id = '${esc(activityId)}' AND t.is_active = 1 ` +
        `ORDER BY CASE WHEN t.tariff_type = 'group' THEN 0 ELSE 1 END, t.id ` +
        `LIMIT 1`,
    );
    firstTariffId = row ? String(row.id) : null;
  }

  const wire = visits.map((visit) => ({
    name: visit.name,
    age: visit.age,
    tariff_id: visit.tariff_id ?? firstTariffId ?? undefined,
  }));

  // Origin = the WEB origin (in the stack's CORS list — the same header
  // the globalSetup login rides); a present Origin must match, a missing
  // one passes the login-CSRF line. The Sec-Fetch-Site secondary line
  // only rejects `cross-site`, which an API request context never sends.
  const resp = await page.request.post(
    `${resolveBackendUrl()}/api/v1/my/client/records`,
    {
      headers: { Origin: `http://127.0.0.1:${resolveWebPort()}` },
      data: {
        activity_id: activityId,
        phone: BOOKING_PHONE,
        // JSON.stringify drops undefined keys — the strict schema only
        // ever sees the fields actually set.
        visits: wire,
      },
    },
  );
  if (resp.status() !== 201) {
    throw new Error(
      `[api-booking] booking failed: HTTP ${resp.status()} ` +
        (await resp.text()).slice(0, 200),
    );
  }
  return (await resp.json()) as ApiBooking;
}
