import crypto from "node:crypto";

import { type APIRequestContext } from "@playwright/test";

import { resolveBackendUrl } from "./lib/backend-url";
import { test, expect } from "./fixtures/test";
import {
  createTestActivity,
  createTestClient,
  createTestLocation,
  createTestMaster,
  createTestService,
  createTestStaff,
  cleanup,
  cleanupRecord,
  E2E_PASSWORD,
} from "./fixtures/factories";
import { queryDB, queryDBRow, queryDBRows } from "./fixtures/db-query";

const BACKEND = resolveBackendUrl();
void BACKEND; // GH #387 fence — both URL vars must be present and same-host

/**
 * #817 Task 6 — User Scenario US-4 «recipients-master-no-address» (spec
 * §User Scenarios 4): the record's master has NO linked account — the
 * master delivery closes as a SKIP with reason ``no_recipient``
 * («Нет получателя», bound to the known card), while the client still
 * gets the message and the administrator gets it too (the booking is a
 * site booking — ``source='site'``).
 *
 * CONTROLLED SEEDS: the master card is created WITHOUT an account
 * (``staff.user_id`` NULL — the no_recipient corridor of the master
 * task, spec §Матрица row 2); the admin card carries a LINKED
 * admin-role account (phone) so the online-booking admin delivery
 * exists. The client session for the booking is MINTED directly (the
 * OTP login is fail-closed in the test env): the seed mirrors the OTP
 * finalizer's end state — a client-only user row (role NULL), the
 * card-side link (``clients.user_id``) and a CLIENT-audience session
 * row; the token IS the cookie value.
 *
 * REAL SENDS ARE IMPOSSIBLE: the enabled stack runs the mock channel
 * priority (``NOTIFICATION_CHANNEL_PRIORITY=mock,mock2``) — every
 * assertion reads the mock deliveries in ``notification_tasks`` / the
 * journal, never Telegram.
 *
 * Run against the enabled notification stack only (skipped everywhere
 * else — the standard shards stay byte-identical, S2):
 *   stack:  NOTIFICATION_E2E_ENABLED=1 SHARD_ID=notification \
 *           TEST_DB_PATH=backend/test_memo_notification_e2e.db \
 *           bash scripts/e2e-shard-start.sh
 *   run:    cd frontend/admin && NOTIFICATION_E2E_ENABLED=1 SHARD_PORT=3006 \
 *           BACKEND_URL=http://127.0.0.1:8005 \
 *           NEXT_PUBLIC_API_URL=http://127.0.0.1:8005 \
 *           TEST_DB_PATH=backend/test_memo_notification_e2e.db \
 *           pnpm exec playwright test e2e/recipients-master-no-address.spec.ts
 * (both URL vars, same host — GH #387; no SHARD_ID so the standalone
 * TEST_DB_PATH resolution applies).
 */

/** A start ~3 days ahead at 12:00 UTC — safely future for the
 *  business_now (Europe/Moscow) predicate, never crossing a local
 *  midnight (UTC noon = Moscow 15:00, same date part). */
function futureStart(): { date: string; start: string } {
  const d = new Date(Date.now() + 3 * 86_400_000);
  const date = d.toISOString().slice(0, 10);
  return { date, start: `${date}T12:00:00` };
}

/**
 * Mint a CLIENT-audience session for the client card without the OTP
 * round-trip — the finalizer's end state seeded directly (see the file
 * header). The user row mirrors ``client_login._create_client_user``:
 * role NULL (client-only account), confirmed phone, no password.
 */
function mintClientSession(clientId: string, clientPhone: string): string {
  const userId = crypto.randomUUID();
  queryDB(
    `INSERT INTO users (id, phone, email, password_hash, role, email_is_confirmed, phone_is_confirmed, failed_login_attempts, lock_level, locked_until, is_active, created_at, updated_at)
     VALUES ('${userId}', '${clientPhone}', NULL, NULL, NULL, 0, 1, 0, 0, NULL, 1, datetime('now'), datetime('now'))`,
  );
  // The card-side link (#611) — the client token's validity anchor.
  queryDB(`UPDATE clients SET user_id='${userId}' WHERE id='${clientId}'`);
  const token = crypto.randomBytes(32).toString("base64url");
  queryDB(
    `INSERT INTO sessions (token, user_id, audience, created_at, last_extended_at, idle_deadline, absolute_deadline)
     VALUES ('${token}', '${userId}', 'client', datetime('now'), datetime('now'), datetime('now', '+7 days'), datetime('now', '+30 days'))`,
  );
  return token;
}

/**
 * The web booking wire itself: POST /api/v1/my/client/records under the
 * minted client session (the CSRF lines pass for a non-browser client —
 * no Origin, no Sec-Fetch-Site headers). The server creates the record
 * with source='site' and emits the ``new_record`` domain event.
 */
async function bookOnSite(
  clientApi: APIRequestContext,
  activityId: string,
  contactPhone: string,
  visitorName: string,
): Promise<string> {
  const resp = await clientApi.post(`${BACKEND}/api/v1/my/client/records`, {
    data: {
      activity_id: activityId,
      phone: contactPhone,
      visits: [{ name: visitorName }],
    },
  });
  expect(resp.status()).toBe(201);
  const booking = await resp.json();
  expect(booking.id).toBeTruthy();
  return booking.id as string;
}

test.describe("Notification #817 — US-4 recipients-master-no-address", () => {
  test.skip(
    process.env.NOTIFICATION_E2E_ENABLED !== "1",
    "targets the enabled notification stack: run with NOTIFICATION_E2E_ENABLED=1 against scripts/e2e-shard-start.sh in enabled mode (#817 plan Task 6)",
  );

  test("a master without an account skips «Нет получателя» — client and admin still deliver", async ({
    playwright,
    request,
  }) => {
    // 1. CONTROLLED SEEDS — master card WITHOUT a linked account (the
    //    skip corridor), admin card WITH a linked admin-role account,
    //    a tariff-free service in a fresh public location, a FUTURE
    //    activity on the master, a fresh client (consent ON).
    const uid = Date.now();
    const { start } = futureStart();
    const masterLastName = `Мастеров US4 ${uid}`;
    const adminPhone = `+7992${String(uid).slice(-7)}`;
    const clientPhone = `+7993${String(uid).slice(-7)}`;

    const master = await createTestMaster(request, {
      last_name: masterLastName,
    });
    const admin = await createTestStaff(request, {
      last_name: `Администраторов US4 ${uid}`,
      positions: ["admin"],
      user: { phone: adminPhone, password: E2E_PASSWORD },
    });
    const service = await createTestService(request);
    const location = await createTestLocation(request);
    const activity = await createTestActivity(request, {
      master_id: master.id,
      service_id: service.id,
      location_id: location.id,
      start,
    });
    const client = await createTestClient(request, {
      name: `Клиент US4 ${uid}`,
      phone: clientPhone,
    });

    // `any` (house pattern, notification-s1 spec): rows are assigned
    // inside expect.poll callbacks — a `T | null` annotation narrows to
    // `never` in the finally block and breaks the optional chains.
    let roots: Record<string, any>[] = [];
    let recordId: string | null = null;
    let clientApi: APIRequestContext | null = null;

    try {
      // 2. ACTION — the client books themselves on the site (the record
      //    lands with source='site', so the admin branch fans out too).
      const token = mintClientSession(client.id, clientPhone);
      clientApi = await playwright.request.newContext({
        baseURL: BACKEND,
        extraHTTPHeaders: { cookie: `memo_client_session=${token}` },
      });
      recordId = await bookOnSite(
        clientApi,
        activity.id,
        clientPhone,
        `Гость US4 ${uid % 100000}`,
      );

      // 3. VERIFY DB — the fan-out is EXACTLY THREE root tasks: the
      //    master SKIP (bound to the known card, no address), the client
      //    and the admin deliveries (frozen addresses).
      await expect
        .poll(() => {
          roots = queryDBRows(
            `SELECT id, scenario, recipient_type, staff_id, address, status, skip_reason
             FROM notification_tasks
             WHERE client_id='${client.id}' AND parent_task_id IS NULL
               AND scenario IN ('new_record_client','new_record_master','new_record_admin')`,
          );
          return roots.length;
        }, { timeout: 45_000, intervals: [500, 1000, 2000] })
        .toBe(3);
      const byScenario = Object.fromEntries(
        roots.map((r) => [r.scenario as string, r]),
      );
      expect(byScenario.new_record_master.recipient_type).toBe("master");
      expect(byScenario.new_record_master.staff_id).toBe(master.id);
      expect(byScenario.new_record_master.status).toBe("skipped");
      expect(byScenario.new_record_master.skip_reason).toBe("no_recipient");
      expect(byScenario.new_record_master.address).toBeNull();
      expect(byScenario.new_record_client.recipient_type).toBe("client");
      expect(byScenario.new_record_client.address).toBe(clientPhone);
      expect(byScenario.new_record_admin.recipient_type).toBe("admin");
      expect(byScenario.new_record_admin.staff_id).toBe(admin.id);
      expect(byScenario.new_record_admin.address).toBe(adminPhone);

      // 4. VERIFY DB — client and admin deliver through the mock
      //    channel (the master skip is already terminal).
      for (const scenario of ["new_record_client", "new_record_admin"]) {
        await expect
          .poll(
            async () =>
              queryDBRow(
                `SELECT status FROM notification_tasks WHERE id='${byScenario[scenario].id}'`,
              )?.status,
            { timeout: 45_000, intervals: [500, 1000, 2000] },
          )
          .toBe("sent");
      }

      // 5. VERIFY JOURNAL API — three deliveries on the client context:
      //    the master row is the card-bound skip, client + admin rows
      //    are delivered (the admin name is the admin card's).
      const list = await request.get(
        `${BACKEND}/api/v1/notifications/deliveries?per_page=100`,
      );
      expect(list.ok()).toBeTruthy();
      const items = (await list.json()).items as Array<Record<string, any>>;
      const mine = items.filter((i) => i.client?.id === client.id);
      expect(mine).toHaveLength(3);
      const byType = Object.fromEntries(
        mine.map((i) => [i.recipient.type as string, i]),
      );
      expect(byType.master.state).toBe("skipped");
      expect(byType.master.skip_reason).toBe("no_recipient");
      expect(byType.master.recipient.name).toBe(`${masterLastName} Тест`);
      expect(byType.client.state).toBe("sent");
      expect(byType.admin.state).toBe("sent");
    } finally {
      // 6. CLEANUP — safe AFTER the terminal states (the s1/s6 rule).
      if (clientApi) await clientApi.dispose();
      if (recordId) await cleanupRecord(request, recordId);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/staff/${master.id}`);
      await cleanup(request, `/api/v1/staff/${admin.id}`);
    }
  });
});
