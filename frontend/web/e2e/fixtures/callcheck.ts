/**
 * callcheck.ts — #593 dev-transport helpers for the call-auth e2e specs.
 *
 * The dev transport (CALLCHECK_TRANSPORT=dev, ENV=development — the double
 * gate) hands out a FIXED fake number and confirms checks only via the
 * `POST /auth/call/dev-done` imitator. The frontend never renders the raw
 * one-time handle, so the specs capture it from the initiate RESPONSE in
 * the browser (`waitForResponse`) — the same wire the app itself uses.
 *
 * US-5 (window expiry) needs no backend seam: the dev provider's status()
 * answer is always `waiting`, so a dev check expires ONLY through the
 * LOCAL window check (`created_at` + 300 s in poll_auth_call_status). The
 * `backdateAuthCallWindow` helper time-travels the row's `created_at`
 * past the window but INSIDE the purge TTL (window 300 s + margin 60 s =
 * 360 s) — the semantic-time canon (never wait real seconds for a timer).
 *
 * LOCAL ITERATION BUDGET: the initiate gates are in-memory per backend
 * process (5 initiates per phone / 15 min, at most 5 DISTINCT phones per
 * IP / 15 min — repeats to the same phone add no distinct phone). One
 * full suite run spends 4 fresh phones (booking US-1, cabinet US-2,
 * US-5, US-5b; US-5/US-5b re-initiate the same phone 2-3 times, under
 * the per-phone 5) — a CI stack (fresh process) never trips; a
 * long-lived standalone backend saturates after ~2 consecutive local
 * runs (429 AUTH_LOCKED_OUT on initiate) — restart it between
 * full-suite reruns.
 */
import type { APIRequestContext, Page, Response } from 'playwright/test';
import { queryDB, queryDBRow } from './db-query';
import { resolveBackendUrl } from '../lib/backend-url';
import { resolveWebPort } from '../lib/stack-port';

/** The dev transport's fixed fake number (callcheck_provider._DEV_CALL_PHONE). */
export const DEV_CALL_PHONE = '+78005553535';
/** Its pretty display form (domain.phones.pretty_phone). */
export const DEV_CALL_PRETTY = '+7 800 555-35-35';

/** The check window constant the backdate helper must respect
 * (backend/src/auth/callcheck_provider.py; the purge TTL is window+60 s). */
const CALLCHECK_WINDOW_SECONDS = 300;

/** SQL string escaper — the otp-code.ts donor convention (a phone with a
 * quote must never smuggle SQL into the CLI invocation). Exported for the
 * specs' own DB asserts, which build SQL with the same phones. */
export const escSql = (value: string): string => value.replace(/'/g, "''");

/** Synchronous sleep (the helpers run in sync contexts). */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run one SQL WRITE against the shared test DB with lock backoff.
 *
 * The stack backend writes to the same SQLite file, and FastAPI commits
 * some transactions AFTER the response was sent (the get_db_session
 * teardown) — a CLI write can collide with an in-flight backend commit
 * ("database is locked"). The donor's 5×200 ms busy-wait is too tight
 * under that contention, so the callcheck writes carry their own budget:
 * 6 attempts with growing between-attempt sleeps (200..1000 ms, ~3 s
 * total — never a sleep AFTER the last try), then the caller's policy
 * (the backdate FAILS loud — it is the test path; the cleanup warns and
 * moves on — it must never mask a test result).
 */
const WRITE_ATTEMPTS = 6;

function writeWithBackoff(sql: string, what: string): boolean {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    try {
      queryDB(sql);
      return true;
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      if (!msg.includes('database is locked')) throw err;
      if (attempt < WRITE_ATTEMPTS - 1) {
        sleepSync(200 * (attempt + 1));
      }
    }
  }
  console.warn(`[callcheck] SQL write gave up on a locked DB (${what})`);
  return false;
}

/** A unique valid RU mobile per call — `+7` + `909` + 7 random digits
 * (11 digits after the plus, the canonical `+7XXXXXXXXXX` form). Random
 * phones never collide with the seed (staff silence skips staff numbers
 * only) and never hit the in-memory 5-initiates-per-phone gate across
 * spec reruns. */
export function uniqueTestPhone(): string {
  const digits = Math.floor(1_000_000 + Math.random() * 9_000_000);
  return `+7909${digits}`;
}

/** A unique valid BY mobile per call — `+375` + `29` + 7 random digits
 * (the canonical `+37529XXXXXXX` form; 29 is a BY mobile prefix, the
 * national number is 9 digits). US-4 (#649): the cabinet login with
 * «Беларусь» picked in the unified field's selector. */
export function uniqueTestPhoneBy(): string {
  const digits = Math.floor(1_000_000 + Math.random() * 9_000_000);
  return `+37529${digits}`;
}

/** The initiate 202 body the app itself consumes (schemas.ts AuthCallInitiate). */
export interface CallInitiation {
  handle: string;
  call: { phone: string; pretty: string; expires_at: string };
}

/** {@link initiateViaUi}'s result: the parsed 202 body PLUS the phone the
 *  UI actually sent in the initiate REQUEST body — the #649 normalization
 *  pin (a trunk-«8» dial from the unified booking field must arrive on the
 *  wire as the canonical «+7…», never as typed). */
export interface CallInitiationWithRequest extends CallInitiation {
  requestPhone: string | null;
}

/** The initiate response predicate: the app's own POST wire. */
function isInitiateResponse(r: Response): boolean {
  return (
    r.url().includes('/api/v1/auth/call/initiate') &&
    r.request().method() === 'POST'
  );
}

/** Validate an initiate response into a {@link CallInitiation}.
 *
 * One shared validator for EVERY capture path: non-202 (gate 429,
 * transport 503, validation 422) and the empty-202 staff skip both fail
 * loud with the response body — the caller never proceeds with a handle
 * it does not have. */
async function parseInitiate(resp: Response): Promise<CallInitiation> {
  const bodyText = await resp.text();
  if (resp.status() !== 202) {
    throw new Error(
      `[callcheck] initiate answered HTTP ${resp.status()}: ${bodyText.slice(0, 200)}`,
    );
  }
  let body: Partial<CallInitiation>;
  try {
    body = JSON.parse(bodyText) as Partial<CallInitiation>;
  } catch {
    throw new Error(
      `[callcheck] initiate 202 body is not JSON: ${bodyText.slice(0, 200)}`,
    );
  }
  if (!body.handle || !body.call) {
    // The silent staff skip — an indistinguishable empty 202 (nothing to poll).
    throw new Error(
      `[callcheck] initiate 202 body has no handle/call (staff skip?): ${bodyText.slice(0, 200)}`,
    );
  }
  return body as CallInitiation;
}

/** Launch the check from the UI and capture the initiate response — the
 * RAW handle exists ONLY on this wire (the DB stores its HMAC digest),
 * so response interception is the only way the spec can imitate the call.
 *
 * The rev.9 fork (#651): the booking form still shows the method picker —
 * the flow launches by clicking «Подтвердить звонком» in the picker (the
 * picker stays). The cabinet login has NO picker — the submit of the phone
 * form launches the call at once.
 *
 * The unified field (#649): both flows render the package PhoneField. The
 * cabinet fills the canonical `phone` argument into the remainder input; a
 * «+»-string parses as an international number, so a non-RU dictionary
 * country re-binds the «+7 ⌄» selector by itself. `country` additionally
 * drives the USER path first — the selector opens by click and the country
 * row is picked (US-4: «Беларусь»), the fill then matches the same country.
 * The booking flow collects the phone in its own contact form (Task 5 put
 * that form on the same field) — its spec dials NATIONAL trunk-«8» digits,
 * and this helper then pins the canonical phone the UI lifted onto the
 * initiate wire (`requestPhone` in the result). */
export async function initiateViaUi(
  page: Page,
  flow: 'booking' | 'cabinet',
  phone: string,
  country?: string,
): Promise<CallInitiationWithRequest> {
  const respPromise = page.waitForResponse(isInitiateResponse);
  if (flow === 'booking') {
    await page.locator('[data-testid="auth-method-call"]').click();
  } else {
    if (country) {
      await page.locator('[data-testid="phone-country-select"]').click();
      await page
        .locator(`[data-testid="phone-country-select-option-${country}"]`)
        .click();
    }
    await page.locator('[data-testid="cabinet-phone-input"]').fill(phone);
    await page.locator('[data-testid="cabinet-phone-submit"]').click();
  }
  const resp = await respPromise;
  const body = await parseInitiate(resp);
  // The request body's phone — undefined keys (a malformed body) → null.
  const requestData = resp.request().postDataJSON() as { phone?: string } | null;
  return { ...body, requestPhone: requestData?.phone ?? null };
}

/** Await an initiate response around an action the spec itself triggers
 * (the «Обновить» refresh from a dead phase, or a launch whose wire the
 * spec holds mid-flight to observe the launching skeleton). */
export async function captureInitiate(page: Page): Promise<CallInitiation> {
  return parseInitiate(await page.waitForResponse(isInitiateResponse));
}

/** The dev call imitation: `POST /auth/call/dev-done` with the web Origin
 * (the route carries verify_origin — the header must be in the stack's
 * CORS list, exactly what the browser sends). 204 flips the check. */
export async function imitateDevCall(
  request: APIRequestContext,
  handle: string,
): Promise<void> {
  const origin = `http://127.0.0.1:${resolveWebPort()}`;
  const resp = await request.post(
    `${resolveBackendUrl()}/api/v1/auth/call/dev-done`,
    {
      data: { handle },
      headers: { Origin: origin, 'Content-Type': 'application/json' },
    },
  );
  if (resp.status() !== 204) {
    throw new Error(
      `[callcheck] dev-done answered HTTP ${resp.status()}: ${(await resp.text()).slice(0, 200)}`,
    );
  }
}

/**
 * US-5b (A.4): a SECOND initiate for the same phone straight over the
 * wire — exactly what a second tab does: the same POST the UI itself
 * sends (canonical phone in the body, the web Origin — the route carries
 * verify_origin, the header must be in the stack's CORS list). The
 * upsert REPLACES the phone's live check: the page's old handle starts
 * answering 404 on its next poll → the screen flips to the invalid
 * phase. Underscored by the spec: invalid in e2e is proven ONLY this
 * way — never by natural expiry.
 */
export async function initiateRepeat(
  request: APIRequestContext,
  phone: string,
): Promise<CallInitiation> {
  const origin = `http://127.0.0.1:${resolveWebPort()}`;
  const resp = await request.post(
    `${resolveBackendUrl()}/api/v1/auth/call/initiate`,
    {
      data: { phone },
      headers: { Origin: origin, 'Content-Type': 'application/json' },
    },
  );
  const bodyText = await resp.text();
  if (resp.status() !== 202) {
    throw new Error(
      `[callcheck] repeated initiate answered HTTP ${resp.status()}: ${bodyText.slice(0, 200)}`,
    );
  }
  let body: Partial<CallInitiation>;
  try {
    body = JSON.parse(bodyText) as Partial<CallInitiation>;
  } catch {
    throw new Error(
      `[callcheck] repeated initiate 202 body is not JSON: ${bodyText.slice(0, 200)}`,
    );
  }
  if (!body.handle || !body.call) {
    // The silent staff skip — an indistinguishable empty 202 (nothing to poll).
    throw new Error(
      `[callcheck] repeated initiate 202 body has no handle/call: ${bodyText.slice(0, 200)}`,
    );
  }
  return body as CallInitiation;
}

/**
 * Time-travel the phone's live check past the 300-s window (US-5).
 *
 * Default offset 320 s: beyond the window (expired) but inside the 360-s
 * purge TTL (the row survives `find_by_handle`'s purge-on-touch, so the
 * next browser poll — not a 404 — reports `expired` → «Время вышло»).
 * The dev provider always answers `waiting`, so this local-window path
 * is exactly how a real dev-transport check expires.
 */
export function backdateAuthCallWindow(phone: string): void {
  const ok = writeWithBackoff(
    `UPDATE auth_calls SET created_at = datetime('now', '-${CALLCHECK_WINDOW_SECONDS + 20} seconds') ` +
      `WHERE phone = '${escSql(phone)}'`,
    `backdate auth_calls for ${phone}`,
  );
  if (!ok) {
    throw new Error(
      `[callcheck] could not backdate the check row for '${phone}' — the DB stayed locked`,
    );
  }
}

/** Read the phone's live check row (null = none). A backdate caller MUST
 * assert a `pending` row BEFORE time-travelling: a silent no-op UPDATE
 * (the row already purged/consumed) would surface only later as an
 * unexplained «Время вышло»/404 timeout instead of failing at the cause. */
export function readAuthCallRow(phone: string): Record<string, any> | null {
  return queryDBRow(`SELECT * FROM auth_calls WHERE phone = '${escSql(phone)}'`);
}

/** Purge everything a callcheck spec created (Full Cycle cleanup):
 * the record chain (visits → records → client), the auth user the
 * finalizer find-or-created, and both auth_call tables. Lock-resilient
 * and BEST-EFFORT: a locked statement is skipped with a warning — a
 * cleanup failure must never mask the test's own result (the leftover
 * rows are inert: random phones, self-purging auth_calls). */
export function cleanupCallcheckData(phone: string): void {
  const p = escSql(phone);
  writeWithBackoff(
    `DELETE FROM visits WHERE record_id IN ` +
      `(SELECT r.id FROM records r JOIN clients c ON r.client_id = c.id WHERE c.phone = '${p}')`,
    `visits for ${phone}`,
  );
  writeWithBackoff(
    `DELETE FROM records WHERE client_id IN (SELECT id FROM clients WHERE phone = '${p}')`,
    `records for ${phone}`,
  );
  writeWithBackoff(`DELETE FROM clients WHERE phone = '${p}'`, `client ${phone}`);
  writeWithBackoff(`DELETE FROM users WHERE phone = '${p}'`, `user ${phone}`);
  writeWithBackoff(`DELETE FROM auth_calls WHERE phone = '${p}'`, `auth_calls ${phone}`);
  writeWithBackoff(
    `DELETE FROM auth_call_attempts WHERE phone = '${p}'`,
    `auth_call_attempts ${phone}`,
  );
}
