import crypto from "node:crypto";

import { type APIRequestContext } from "@playwright/test";

import { resolveBackendUrl } from "./lib/backend-url";
import { test, expect } from "./fixtures/test";
import {
  createTestActivity,
  createTestClient,
  createTestLocation,
  createTestMaster,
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
 * #817 Task 6 — User Scenario US-6 «journal recipient and skip labels»
 * (spec §User Scenarios 6, §Журнал): the operator opens the delivery
 * journal and sees, on EVERY row, the recipient (type label «Клиент»/
 * «Мастер»/«Администратор» + name; an empty name renders the type label
 * only) and the CORRECTED skip-reason labels matching the backend values:
 * ``notify_off`` «Оповещения выключены», ``no_recipient`` «Нет
 * получателя», ``no_consent`` «Нет согласия», ``past_event`` «Событие в
 * прошлом» (the #486 key map did not match any backend value — #817 fixes
 * it). The details panel opens on a row click and shows the same label.
 *
 * THE MIX (five records, one client context each — every journal row is
 * uniquely filterable by a uid-suffixed name):
 *   R1 site booking, NO admin card yet    → client+master DELIVERED, the
 *                                            admin branch is ONE UNBOUND
 *                                            no_recipient skip (empty
 *                                            recipient name);
 *   R2 site booking, the admin card       → client+master+admin all
 *                     created in between    DELIVERED (name per type);
 *   R3 staff record, consent OFF, master  → client skip no_consent,
 *      WITHOUT an account                   master skip no_recipient
 *                                           (card-bound name);
 *   R4 staff record, notify flag OFF      → client skip notify_off,
 *      (master1 with an account)            master DELIVERED;
 *   R5 staff record on a PAST activity    → client+master both skip
 *                                            past_event.
 *
 * CONTROLLED SEEDS mirror line 1 (#817 Task 6 first wave): staff cards
 * through the composite POST /api/v1/staff (linked accounts where an
 * address is needed), the client session for the two site bookings is
 * MINTED directly (the OTP login is fail-closed in the test env — no OTP
 * transport outside exact development): the seed mirrors the OTP
 * finalizer's end state — a client-only user row (role NULL, phone
 * confirmed), the card-side link (``clients.user_id``) and a
 * CLIENT-audience session row; the token IS the cookie value.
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
 *           pnpm exec playwright test e2e/recipients-journal-recipient-and-skip-labels.spec.ts
 * (both URL vars, same host — GH #387; no SHARD_ID so the standalone
 * TEST_DB_PATH resolution applies).
 */

/** A start N days ahead of (or before) today at a fixed UTC hour —
 *  safely future/past for the business_now (Europe/Moscow) predicate;
 *  staggered hours so the one shared location never sees overlapping
 *  sessions. */
function startAt(daysAhead: number, hour: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  const date = d.toISOString().slice(0, 10);
  return `${date}T${String(hour).padStart(2, "0")}:00:00`;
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

test.describe("Notification #817 — US-6 journal recipient and skip labels", () => {
  test.skip(
    process.env.NOTIFICATION_E2E_ENABLED !== "1",
    "targets the enabled notification stack: run with NOTIFICATION_E2E_ENABLED=1 against scripts/e2e-shard-start.sh in enabled mode (#817 plan Task 6)",
  );

  test("every journal row shows the recipient type label + name and the corrected skip labels", async ({
    playwright,
    request,
    page,
  }) => {
    // 1. CONTROLLED SEEDS — master1 WITH a linked account (delivered
    //    master rows + past_event skips), master2 WITHOUT an account (the
    //    card-bound no_recipient skip), one service in one fresh public
    //    location, staggered activities, five one-per-record clients
    //    (cC's consent switched OFF — the live-read gate).
    const uid = Date.now();
    const master1LastName = `Мастеров US6a ${uid}`;
    const master2LastName = `Мастеров US6b ${uid}`;
    const adminLastName = `Администраторов US6 ${uid}`;
    const master1Phone = `+7991${String(uid).slice(-7)}`;
    const adminPhone = `+7992${String(uid).slice(-7)}`;
    const clientAPhone = `+7993${String(uid).slice(-7)}`;
    const clientBPhone = `+7995${String(uid).slice(-7)}`;

    const master1 = await createTestStaff(request, {
      last_name: master1LastName,
      master: { specialty: "керамика", color: "#5B8C7A" },
      user: { phone: master1Phone, password: E2E_PASSWORD },
    });
    const master2 = await createTestMaster(request, {
      last_name: master2LastName,
    });
    const service = await createTestService(request);
    const location = await createTestLocation(request);
    const actR1 = await createTestActivity(request, {
      master_id: master1.id,
      service_id: service.id,
      location_id: location.id,
      start: startAt(3, 10),
    });
    const actR2 = await createTestActivity(request, {
      master_id: master1.id,
      service_id: service.id,
      location_id: location.id,
      start: startAt(3, 12),
    });
    const actR3 = await createTestActivity(request, {
      master_id: master2.id,
      service_id: service.id,
      location_id: location.id,
      start: startAt(3, 14),
    });
    const actR4 = await createTestActivity(request, {
      master_id: master1.id,
      service_id: service.id,
      location_id: location.id,
      start: startAt(4, 10),
    });
    const actR5 = await createTestActivity(request, {
      master_id: master1.id,
      service_id: service.id,
      location_id: location.id,
      start: startAt(-3, 10),
    });
    const clientA = await createTestClient(request, {
      name: `Клиент US6a ${uid}`,
      phone: clientAPhone,
    });
    const clientB = await createTestClient(request, {
      name: `Клиент US6b ${uid}`,
      phone: clientBPhone,
    });
    const clientC = await createTestClient(request, {
      name: `Клиент US6c ${uid}`,
      phone: `+7996${String(uid).slice(-7)}`,
    });
    const clientD = await createTestClient(request, {
      name: `Клиент US6d ${uid}`,
      phone: `+7997${String(uid).slice(-7)}`,
    });
    const clientE = await createTestClient(request, {
      name: `Клиент US6e ${uid}`,
      phone: `+7998${String(uid).slice(-7)}`,
    });
    queryDB(
      `UPDATE clients SET notification_enabled=0 WHERE id='${clientC.id}'`,
    );

    let clientApi: APIRequestContext | null = null;
    let recordR1: string | null = null;
    let recordR2: string | null = null;
    let recordR3: string | null = null;
    let recordR4: string | null = null;
    let recordR5: string | null = null;

    /** Poll the fan-out for a client context until EXACTLY `count` root
     *  tasks exist (the handler ran once; per-event idempotency keeps the
     *  set stable afterwards) and return them keyed by scenario code. */
    async function waitRoots(
      clientId: string,
      count: number,
    ): Promise<Record<string, any>> {
      let roots: Record<string, any>[] = [];
      await expect
        .poll(() => {
          roots = queryDBRows(
            `SELECT id, scenario, recipient_type, staff_id, address, status, skip_reason
             FROM notification_tasks
             WHERE client_id='${clientId}' AND parent_task_id IS NULL
               AND scenario IN ('new_record_client','new_record_master','new_record_admin')`,
          );
          return roots.length;
        }, { timeout: 45_000, intervals: [500, 1000, 2000] })
        .toBe(count);
      return Object.fromEntries(
        roots.map((r) => [r.scenario as string, r]),
      );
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
      // 2. R1 — the site booking while NO admin card exists: client and
      //    master deliver, the admin branch is ONE UNBOUND no_recipient
      //    skip (empty recipient name, §Матрица row 3). Waiting for the
      //    roots here closes the race BEFORE the admin card is created —
      //    the unbound skip root also blocks any later re-processing of
      //    this event from creating a bound admin root (functional index
      //    COALESCE(staff_id,'')).
      const tokenA = mintClientSession(clientA.id, clientAPhone);
      clientApi = await playwright.request.newContext({
        baseURL: BACKEND,
        extraHTTPHeaders: { cookie: `memo_client_session=${tokenA}` },
      });
      recordR1 = await bookOnSite(
        clientApi,
        actR1.id,
        clientAPhone,
        `Гость US6a ${uid % 100000}`,
      );
      const r1 = await waitRoots(clientA.id, 3);
      expect(r1.new_record_admin.status).toBe("skipped");
      expect(r1.new_record_admin.skip_reason).toBe("no_recipient");
      expect(r1.new_record_admin.staff_id).toBeNull();

      // 3. R2 — the admin card (linked admin-role account) is created
      //    AFTER R1's fan-out: this booking delivers to all three roles.
      const admin = await createTestStaff(request, {
        last_name: adminLastName,
        positions: ["admin"],
        user: { phone: adminPhone, password: E2E_PASSWORD },
      });
      const tokenB = mintClientSession(clientB.id, clientBPhone);
      const clientApiB = await playwright.request.newContext({
        baseURL: BACKEND,
        extraHTTPHeaders: { cookie: `memo_client_session=${tokenB}` },
      });
      try {
        recordR2 = await bookOnSite(
          clientApiB,
          actR2.id,
          clientBPhone,
          `Гость US6b ${uid % 100000}`,
        );
      } finally {
        await clientApiB.dispose();
      }
      const r2 = await waitRoots(clientB.id, 3);
      expect(r2.new_record_admin.recipient_type).toBe("admin");
      expect(r2.new_record_admin.staff_id).toBe(admin.id);
      expect(r2.new_record_admin.address).toBe(adminPhone);

      // 4. R3 — the consent-off client, staff-created WITH the flag, on
      //    master2 (no account): client skip no_consent + master skip
      //    no_recipient bound to the known card.
      const record3 = await createTestRecord(request, actR3.id, clientC.id, {
        notify: true,
      });
      recordR3 = record3.id;
      const r3 = await waitRoots(clientC.id, 2);
      expect(r3.new_record_client.status).toBe("skipped");
      expect(r3.new_record_client.skip_reason).toBe("no_consent");
      expect(r3.new_record_master.status).toBe("skipped");
      expect(r3.new_record_master.skip_reason).toBe("no_recipient");
      expect(r3.new_record_master.staff_id).toBe(master2.id);

      // 5. R4 — the notify flag OFF (staff-created): client skip
      //    notify_off, master1 still delivers (no flag gate for staff).
      const record4 = await createTestRecord(request, actR4.id, clientD.id, {
        notify: false,
      });
      recordR4 = record4.id;
      const r4 = await waitRoots(clientD.id, 2);
      expect(r4.new_record_client.status).toBe("skipped");
      expect(r4.new_record_client.skip_reason).toBe("notify_off");
      expect(r4.new_record_master.address).toBe(master1Phone);

      // 6. R5 — a record on the PAST activity: every task closes as a
      //    past_event skip («Событие в прошлом»), nobody is notified.
      const record5 = await createTestRecord(request, actR5.id, clientE.id, {
        notify: true,
      });
      recordR5 = record5.id;
      const r5 = await waitRoots(clientE.id, 2);
      expect(r5.new_record_client.status).toBe("skipped");
      expect(r5.new_record_client.skip_reason).toBe("past_event");
      expect(r5.new_record_master.status).toBe("skipped");
      expect(r5.new_record_master.skip_reason).toBe("past_event");

      // 7. Wait for every delivered row to reach the terminal sent state.
      for (const taskId of [
        r1.new_record_client.id,
        r1.new_record_master.id,
        r2.new_record_client.id,
        r2.new_record_master.id,
        r2.new_record_admin.id,
        r4.new_record_master.id,
      ]) {
        await waitSent(taskId);
      }

      // 8. VERIFY JOURNAL API — every row carries the recipient
      //    projection with the DISPLAY name composition (#817 §Журнал):
      //    client rows the client's name, master/admin rows the card's
      //    «Фамилия Имя», the unbound admin skip an empty name.
      const list = await request.get(
        `${BACKEND}/api/v1/notifications/deliveries?per_page=100`,
      );
      expect(list.ok()).toBeTruthy();
      const items = (await list.json()).items as Array<Record<string, any>>;
      const byClient = (clientId: string) =>
        items.filter((i) => i.client?.id === clientId);
      const r1api = byClient(clientA.id);
      expect(r1api).toHaveLength(3);
      expect(
        r1api.find((i) => i.recipient.type === "admin")?.recipient.name,
      ).toBe("");
      expect(
        r1api.find((i) => i.recipient.type === "client")?.recipient.name,
      ).toBe(`Клиент US6a ${uid}`);
      expect(
        r1api.find((i) => i.recipient.type === "master")?.recipient.name,
      ).toBe(`${master1LastName} Тест`);
      const r2api = byClient(clientB.id);
      expect(
        r2api.find((i) => i.recipient.type === "admin")?.recipient.name,
      ).toBe(`${adminLastName} Тест`);
      const r3api = byClient(clientC.id);
      expect(
        r3api.find((i) => i.recipient.type === "master")?.recipient.name,
      ).toBe(`${master2LastName} Тест`);

      // 9. VERIFY SCREEN — the journal table: the «Получатель» column
      //    (type label + name; an empty name renders the type only) and
      //    the corrected skip labels in the «Причина» column. The checks
      //    run BEFORE cleanup: the journal projection reads the client
      //    and staff rows live, so the names must still exist.
      await page.goto("/notifications/deliveries");
      const table = page.getByTestId("notifications-deliveries-table");
      await expect(table).toContainText("Получатель");
      const rows = page.getByTestId("notifications-delivery-row");
      //      The recipient cell is the 3rd column (Время, Событие,
      //      Получатель, ...).
      const cellOf = (row: ReturnType<typeof rows.filter>) =>
        row.locator("td").nth(2);

      const rowA = rows.filter({ hasText: `Клиент US6a ${uid}` });
      await expect(rowA).toHaveCount(1);
      await expect(rowA).toContainText("Отправлено");
      await expect(cellOf(rowA)).toContainText("Клиент");
      await expect(cellOf(rowA)).toContainText(`Клиент US6a ${uid}`);

      const masterDeliveredRows = rows
        .filter({ hasText: master1LastName })
        .filter({ hasText: "Отправлено" });
      await expect(masterDeliveredRows).toHaveCount(3);
      await expect(cellOf(masterDeliveredRows.first())).toContainText(
        "Мастер",
      );
      await expect(cellOf(masterDeliveredRows.first())).toContainText(
        `${master1LastName} Тест`,
      );

      const adminDeliveredRow = rows.filter({ hasText: adminLastName });
      await expect(adminDeliveredRow).toHaveCount(1);
      await expect(adminDeliveredRow).toContainText("Отправлено");
      await expect(cellOf(adminDeliveredRow)).toContainText("Администратор");
      await expect(cellOf(adminDeliveredRow)).toContainText(
        `${adminLastName} Тест`,
      );

      //      The EMPTY name renders the type label only: the unbound
      //      admin skip row (R1) — «Администратор» without any card name.
      //      The journal ACCUMULATES rows across runs (finished runs
      //      leave orphaned rows that render the same way), so the check
      //      is FEATURE-scoped: among the matching skip candidates at
      //      least one row must carry the type label WITHOUT a name, and
      //      that row is the one verified and clicked.
      const adminSkipCandidates = rows
        .filter({ hasText: "Администратор" })
        .filter({ hasText: "Пропущено" })
        .filter({ hasText: "Нет получателя" })
        .filter({ hasNotText: adminLastName });
      const candidateCount = await adminSkipCandidates.count();
      expect(candidateCount).toBeGreaterThanOrEqual(1);
      let emptyNameIndex = -1;
      for (let i = 0; i < candidateCount; i += 1) {
        const cellText = (
          await adminSkipCandidates
            .nth(i)
            .locator("td")
            .nth(2)
            .innerText()
        ).trim();
        if (cellText === "Администратор") {
          emptyNameIndex = i;
          break;
        }
      }
      expect(emptyNameIndex).toBeGreaterThanOrEqual(0);
      const adminNoCardRow = adminSkipCandidates.nth(emptyNameIndex);
      await expect(cellOf(adminNoCardRow)).toHaveText("Администратор");

      //      The card-bound master skip (R3): «Мастер» + the card's name.
      const masterSkipRow = rows.filter({ hasText: master2LastName });
      await expect(masterSkipRow).toHaveCount(1);
      await expect(masterSkipRow).toContainText("Пропущено");
      await expect(cellOf(masterSkipRow)).toContainText("Мастер");
      await expect(cellOf(masterSkipRow)).toContainText(
        `${master2LastName} Тест`,
      );

      //      The corrected skip labels in the «Причина» column.
      const clientCRow = rows.filter({ hasText: `Клиент US6c ${uid}` });
      await expect(clientCRow).toHaveCount(1);
      await expect(clientCRow).toContainText("Нет согласия");
      const clientDRow = rows.filter({ hasText: `Клиент US6d ${uid}` });
      await expect(clientDRow).toHaveCount(1);
      await expect(clientDRow).toContainText("Оповещения выключены");
      const clientERow = rows.filter({ hasText: `Клиент US6e ${uid}` });
      await expect(clientERow).toHaveCount(1);
      await expect(clientERow).toContainText("Событие в прошлом");

      // 10. VERIFY SCREEN — the details panel opens on a row click and
      //     shows the same corrected labels (§Visual Compliance: панель
      //     деталей открывается кликом).
      const panel = page.getByTestId("notifications-detail-panel");
      for (const [rowLocator, label] of [
        [clientCRow, "Нет согласия"],
        [clientDRow, "Оповещения выключены"],
        [clientERow, "Событие в прошлом"],
        [adminNoCardRow, "Нет получателя"],
      ] as const) {
        await rowLocator.click();
        await expect(panel).toBeVisible();
        await expect(panel).toContainText("Пропущено");
        await expect(panel).toContainText(label);
      }
    } finally {
      // 11. CLEANUP — safe AFTER the terminal states (the s1/s6 rule: the
      //     dispatcher reads the record LIVE; a deleted record would
      //     close a still-queued event without tasks).
      if (clientApi) await clientApi.dispose();
      if (recordR1) await cleanupRecord(request, recordR1);
      if (recordR2) await cleanupRecord(request, recordR2);
      if (recordR3) await cleanupRecord(request, recordR3);
      if (recordR4) await cleanupRecord(request, recordR4);
      if (recordR5) await cleanupRecord(request, recordR5);
      await cleanup(request, `/api/v1/activities/${actR1.id}`);
      await cleanup(request, `/api/v1/activities/${actR2.id}`);
      await cleanup(request, `/api/v1/activities/${actR3.id}`);
      await cleanup(request, `/api/v1/activities/${actR4.id}`);
      await cleanup(request, `/api/v1/activities/${actR5.id}`);
      await cleanup(request, `/api/v1/clients/${clientA.id}`);
      await cleanup(request, `/api/v1/clients/${clientB.id}`);
      await cleanup(request, `/api/v1/clients/${clientC.id}`);
      await cleanup(request, `/api/v1/clients/${clientD.id}`);
      await cleanup(request, `/api/v1/clients/${clientE.id}`);
      await cleanup(request, `/api/v1/staff/${master1.id}`);
      await cleanup(request, `/api/v1/staff/${master2.id}`);
    }
  });
});
