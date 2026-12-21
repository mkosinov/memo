import crypto from "node:crypto";

import { type APIRequestContext } from "@playwright/test";

import { resolveBackendUrl } from "./lib/backend-url";
import { test, expect } from "./fixtures/test";
import {
  createTestActivity,
  createTestClient,
  createTestLocation,
  createTestRecord,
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
 * #817 Task 6 — User Scenario US-7 «manual resend per recipient» (spec
 * §User Scenarios 7, §Журнал): the operator resends a MASTER delivery and
 * an ADMIN delivery from the journal — the resend root INHERITS the
 * source's recipient (``recipient_type`` + ``staff_id``) and re-resolves
 * the address LIVE at resend time. The live re-resolution is proven by
 * changing the linked user's phone BEFORE the resend (spec §Журнал:
 * «повтор уйдёт новому держателю» — par with the client resend behavior,
 * no extra ownership re-check): the new root lands with the CURRENT
 * phone, the details panel shows it, and the journal grows a new row
 * with the SAME recipient type label. Skip rows and in-work chains stay
 * non-resendable (§Журнал: «пропуски и цепочки в работе повтору не
 * подлежат»): the UI hides the button for a skipped row and the live
 * POST /send on the skip answers 409 ``NOTIFICATION_RESEND_STATE_INVALID``.
 *
 * CONTROLLED SEEDS: master and admin cards WITH linked accounts (phones),
 * a future activity, a fresh client; the site booking fans out to THREE
 * delivered roots; a later staff-created record WITHOUT the notify flag
 * gives the notify_off skip row for the non-resendable check.
 *
 * REAL SENDS ARE IMPOSSIBLE: the enabled stack runs the mock channel
 * priority (``NOTIFICATION_CHANNEL_PRIORITY=mock,mock2``, #485) — every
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
 *           pnpm exec playwright test e2e/recipients-manual-resend-per-recipient.spec.ts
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
 * minted client session (the owner comes ONLY from the session; the
 * CSRF lines pass for a non-browser client — no Origin, no
 * Sec-Fetch-Site headers). The server creates the record with
 * source='site' and emits the ``new_record`` domain event.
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

test.describe("Notification #817 — US-7 manual resend per recipient", () => {
  test.skip(
    process.env.NOTIFICATION_E2E_ENABLED !== "1",
    "targets the enabled notification stack: run with NOTIFICATION_E2E_ENABLED=1 against scripts/e2e-shard-start.sh in enabled mode (#817 plan Task 6)",
  );

  test("a master and an admin resend go to the CURRENT account phones; skips stay non-resendable", async ({
    playwright,
    request,
    page,
  }) => {
    // 1. CONTROLLED SEEDS — master and admin cards WITH linked accounts,
    //    a FUTURE activity on the master, a fresh client (consent ON).
    const uid = Date.now();
    const { start } = futureStart();
    const masterLastName = `Мастеров US7 ${uid}`;
    const adminLastName = `Администраторов US7 ${uid}`;
    const masterPhone1 = `+7991${String(uid).slice(-7)}`;
    const adminPhone1 = `+7992${String(uid).slice(-7)}`;
    const masterPhone2 = `+7981${String(uid).slice(-7)}`;
    const adminPhone2 = `+7982${String(uid).slice(-7)}`;
    const clientPhone = `+7993${String(uid).slice(-7)}`;
    const clientName = `Клиент US7 ${uid}`;

    const master = await createTestStaff(request, {
      last_name: masterLastName,
      master: { specialty: "керамика", color: "#5B8C7A" },
      user: { phone: masterPhone1, password: E2E_PASSWORD },
    });
    const admin = await createTestStaff(request, {
      last_name: adminLastName,
      positions: ["admin"],
      user: { phone: adminPhone1, password: E2E_PASSWORD },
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
      name: clientName,
      phone: clientPhone,
    });

    let recordId: string | null = null;
    let skipRecordId: string | null = null;
    let clientApi: APIRequestContext | null = null;

    /** Poll for the manual_send root of a given recipient type and
     *  return it (the resend is a root — scenario manual_send, outside
     *  the functional unique index, repeatable by design). */
    async function waitManualRoot(
      recipientType: string,
      staffId: string,
    ): Promise<Record<string, any>> {
      let root: Record<string, any> | null = null;
      await expect
        .poll(() => {
          root = queryDBRow(
            `SELECT id, scenario, recipient_type, staff_id, client_id, address, status
             FROM notification_tasks
             WHERE parent_task_id IS NULL AND scenario='manual_send'
               AND recipient_type='${recipientType}' AND staff_id='${staffId}'
             ORDER BY created_at DESC, id DESC LIMIT 1`,
          );
          return root ? 1 : 0;
        }, { timeout: 45_000, intervals: [500, 1000, 2000] })
        .toBe(1);
      return root!;
    }

    /** Poll one root task to the terminal delivered state (mock
     *  channel — the enabled stack never sends for real). */
    async function waitSent(taskId: string) {
      await expect
        .poll(
          async () =>
            queryDBRow(
              `SELECT status FROM notification_tasks WHERE id='${taskId}'`,
            )?.status,
          { timeout: 45_000, intervals: [500, 1000, 2000] },
        )
        .toBe("sent");
    }

    try {
      // 2. ACTION — the client books themselves on the site: THREE
      //    delivered roots (client, master on the frozen account phone,
      //    admin likewise).
      const token = mintClientSession(client.id, clientPhone);
      clientApi = await playwright.request.newContext({
        baseURL: BACKEND,
        extraHTTPHeaders: { cookie: `memo_client_session=${token}` },
      });
      recordId = await bookOnSite(
        clientApi,
        activity.id,
        clientPhone,
        `Гость US7 ${uid % 100000}`,
      );
      let roots: Record<string, any>[] = [];
      await expect
        .poll(() => {
          roots = queryDBRows(
            `SELECT id, scenario, recipient_type, staff_id, address, status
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
      expect(byScenario.new_record_master.address).toBe(masterPhone1);
      expect(byScenario.new_record_admin.address).toBe(adminPhone1);
      for (const root of roots) await waitSent(root.id);

      // 3. VERIFY SCREEN — the master resend. The linked user's phone is
      //    changed FIRST (the live re-resolution the manual resend is
      //    required to do): a frozen address would send the OLD phone.
      queryDB(
        `UPDATE users SET phone='${masterPhone2}', updated_at=datetime('now')
         WHERE id=(SELECT user_id FROM staff WHERE id='${master.id}')`,
      );
      await page.goto("/notifications/deliveries");
      const rows = page.getByTestId("notifications-delivery-row");
      const masterRow = rows.filter({ hasText: masterLastName });
      await expect(masterRow).toHaveCount(1);
      await masterRow.click();
      const panel = page.getByTestId("notifications-detail-panel");
      //      The panel-switch guard: the frozen address of the ORIGINAL
      //      root proves the panel shows THAT row before the resend.
      await expect(panel).toContainText(masterPhone1);
      await expect(panel).toContainText("Отправлено");
      await page.getByTestId("notifications-resend-button").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(
        "Текст и адрес могут измениться",
      );
      await expect(dialog).toContainText(
        "Получатель может получить его повторно",
      );
      await dialog
        .getByRole("button", { name: "Отправить повторно" })
        .click();
      //    The panel switches to the NEW root and shows the CURRENT
      //    phone (the re-resolved address, «повтор уйдёт новому
      //    держателю»).
      await expect(panel).toContainText(masterPhone2);

      // 4. VERIFY DB — the manual root INHERITS the recipient (type
      //    master, the card, the record's client context) and carries the
      //    CURRENT phone; then it delivers through the mock channel.
      const masterResend = await waitManualRoot("master", master.id);
      expect(masterResend.client_id).toBe(client.id);
      expect(masterResend.address).toBe(masterPhone2);
      await waitSent(masterResend.id);

      //    The journal grows a second master row with the SAME recipient
      //    type (the new root appears with «Мастер» + the card's name).
      //    The list does not poll — a reload brings the settled state in.
      await page.reload();
      await expect(
        page.getByTestId("notifications-delivery-row")
          .filter({ hasText: masterLastName })
          .filter({ hasText: "Отправлено" }),
      ).toHaveCount(2, { timeout: 45_000 });

      // 5. The ADMIN resend — same wire, the admin's linked user phone
      //    changed before the resend.
      queryDB(
        `UPDATE users SET phone='${adminPhone2}', updated_at=datetime('now')
         WHERE id=(SELECT user_id FROM staff WHERE id='${admin.id}')`,
      );
      const adminRow = rows.filter({ hasText: adminLastName });
      await expect(adminRow).toHaveCount(1);
      await adminRow.click();
      //      Panel-switch guard: the ORIGINAL admin root's frozen address.
      await expect(panel).toContainText(adminPhone1);
      await expect(panel).toContainText("Отправлено");
      await page.getByTestId("notifications-resend-button").click();
      await expect(dialog).toContainText(
        "Получатель может получить его повторно",
      );
      await dialog
        .getByRole("button", { name: "Отправить повторно" })
        .click();
      await expect(panel).toContainText(adminPhone2);
      const adminResend = await waitManualRoot("admin", admin.id);
      expect(adminResend.client_id).toBe(client.id);
      expect(adminResend.address).toBe(adminPhone2);
      await waitSent(adminResend.id);
      await page.reload();
      await expect(
        page.getByTestId("notifications-delivery-row")
          .filter({ hasText: adminLastName })
          .filter({ hasText: "Отправлено" }),
      ).toHaveCount(2, { timeout: 45_000 });

      // 6. SKIP ROWS STAY NON-RESENDABLE — a staff-created record WITHOUT
      //    the notify flag puts the client delivery into the notify_off
      //    skip; the UI hides the resend button for that row and the
      //    live POST /send answers 409 NOTIFICATION_RESEND_STATE_INVALID
      //    (§Журнал: пропуски и цепочки в работе повтору не подлежат).
      //    The journal ACCUMULATES rows across runs (finished runs leave
      //    orphaned rows whose client is gone), so the row is scoped by
      //    THIS run's client name and the list is re-fetched AFTER the
      //    skip exists.
      const skipRecord = await createTestRecord(
        request,
        activity.id,
        client.id,
        { notify: false },
      );
      skipRecordId = skipRecord.id;
      let skipRoot: Record<string, any> | null = null;
      await expect
        .poll(() => {
          skipRoot = queryDBRow(
            `SELECT id FROM notification_tasks
             WHERE client_id='${client.id}' AND parent_task_id IS NULL
               AND scenario='new_record_client' AND status='skipped'
               AND skip_reason='notify_off'`,
          );
          return skipRoot ? 1 : 0;
        }, { timeout: 45_000, intervals: [500, 1000, 2000] })
        .toBe(1);
      await page.reload();
      const skipRow = rows
        .filter({ hasText: clientName })
        .filter({ hasText: "Оповещения выключены" });
      await expect(skipRow).toHaveCount(1);
      await skipRow.click();
      //      Panel-switch guard: the corrected skip label of THIS row.
      await expect(panel).toContainText("Оповещения выключены");
      await expect(panel).toContainText("Пропущено");
      await expect(page.getByTestId("notifications-resend-button")).toHaveCount(
        0,
      );
      const forbidden = await request.post(
        `${BACKEND}/api/v1/notifications/send`,
        { data: { delivery_id: skipRoot!.id } },
      );
      expect(forbidden.status()).toBe(409);
      const forbiddenBody = await forbidden.json();
      expect(forbiddenBody.detail?.code).toBe(
        "NOTIFICATION_RESEND_STATE_INVALID",
      );
    } finally {
      // 7. CLEANUP — safe AFTER the terminal states (the s1/s6 rule: the
      //    dispatcher reads the record LIVE; a deleted record would close
      //    a still-queued event without tasks).
      if (clientApi) await clientApi.dispose();
      if (recordId) await cleanupRecord(request, recordId);
      if (skipRecordId) await cleanupRecord(request, skipRecordId);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/staff/${master.id}`);
      await cleanup(request, `/api/v1/staff/${admin.id}`);
    }
  });
});
