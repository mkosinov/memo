import { resolveBackendUrl } from "./lib/backend-url";
import { test, expect } from "./fixtures/test";
import {
  createTestActivity,
  createTestClient,
  createTestRecord,
  createTestStaff,
  cleanup,
  cleanupRecord,
  E2E_PASSWORD,
} from "./fixtures/factories";
import { queryDBRow, queryDBRows } from "./fixtures/db-query";

const BACKEND = resolveBackendUrl();
void BACKEND; // GH #387 fence — both URL vars must be present and same-host

/**
 * #817 Task 6 — User Scenario US-3 «recipients-staff-without-flag» (spec
 * §User Scenarios 3): a staff-created record WITHOUT the «отправлять
 * оповещения» flag delivers ONLY to the record's master — the client
 * delivery closes as a SKIP with reason ``notify_off`` («Оповещения
 * выключены» in the journal), and the administrator gets nothing
 * (``source=staff`` — no admin recipients in the matrix at all).
 *
 * CONTROLLED SEEDS: the master card carries a LINKED account (phone) so
 * the master delivery exists; an admin card WITH a linked admin-role
 * account is present so the zero-admin assertion is sharp. Real sends
 * are impossible: the enabled stack runs the mock channel priority
 * (``NOTIFICATION_CHANNEL_PRIORITY=mock,mock2``).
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
 *           pnpm exec playwright test e2e/recipients-staff-without-flag.spec.ts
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

test.describe("Notification #817 — US-3 recipients-staff-without-flag", () => {
  test.skip(
    process.env.NOTIFICATION_E2E_ENABLED !== "1",
    "targets the enabled notification stack: run with NOTIFICATION_E2E_ENABLED=1 against scripts/e2e-shard-start.sh in enabled mode (#817 plan Task 6)",
  );

  test("an unflagged staff record delivers to the master only — client skips «Оповещения выключены»", async ({
    request,
    page,
  }) => {
    // 1. CONTROLLED SEEDS — master card WITH a linked account, admin
    //    card WITH a linked admin-role account (the sharp negative), a
    //    FUTURE activity on the master, a fresh client (consent ON — the
    //    gate that must bite is the flag, not consent).
    const uid = Date.now();
    const { start } = futureStart();
    const masterLastName = `Мастеров US3 ${uid}`;
    const masterPhone = `+7991${String(uid).slice(-7)}`;
    const clientPhone = `+7993${String(uid).slice(-7)}`;
    const clientName = `Клиент US3 ${uid}`;

    const master = await createTestStaff(request, {
      last_name: masterLastName,
      master: { specialty: "керамика", color: "#5B8C7A" },
      user: { phone: masterPhone, password: E2E_PASSWORD },
    });
    const admin = await createTestStaff(request, {
      last_name: `Администраторов US3 ${uid}`,
      positions: ["admin"],
      user: { phone: `+7992${String(uid).slice(-7)}`, password: E2E_PASSWORD },
    });
    const activity = await createTestActivity(request, {
      master_id: master.id,
      start,
    });
    const client = await createTestClient(request, {
      name: clientName,
      phone: clientPhone,
    });

    // `any` (house pattern, notification-s1 spec): rows are assigned
    // inside expect.poll callbacks — a `T | null` annotation narrows to
    // `never` in the finally block and breaks the optional chains.
    let roots: Record<string, any>[] = [];
    let record: any = null;

    try {
      // 2. ACTION — the staff-created record WITHOUT the flag (the
      //    explicit notify=false is the record's stored default).
      record = await createTestRecord(request, activity.id, client.id, {
        notify: false,
      });
      expect(record.id).toBeTruthy();

      // 3. VERIFY DB — the fan-out is EXACTLY TWO root tasks: the master
      //    delivery AND the client SKIP (the skip is a terminal root row,
      //    never queued).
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
        .toBe(2);
      const byScenario = Object.fromEntries(
        roots.map((r) => [r.scenario as string, r]),
      );
      expect(byScenario.new_record_client.recipient_type).toBe("client");
      expect(byScenario.new_record_client.status).toBe("skipped");
      expect(byScenario.new_record_client.skip_reason).toBe("notify_off");
      expect(byScenario.new_record_client.address).toBeNull();
      expect(byScenario.new_record_master.recipient_type).toBe("master");
      expect(byScenario.new_record_master.staff_id).toBe(master.id);
      expect(byScenario.new_record_master.address).toBe(masterPhone);

      // 4. VERIFY DB — the master delivers through the mock channel;
      //    the admin recipient count stays ZERO despite the eligible
      //    card (source=staff has no admin branch — spec §Матрица).
      await expect
        .poll(
          async () =>
            queryDBRow(
              `SELECT status FROM notification_tasks WHERE id='${byScenario.new_record_master.id}'`,
            )?.status,
          { timeout: 45_000, intervals: [500, 1000, 2000] },
        )
        .toBe("sent");
      const adminRows = queryDBRow(
        `SELECT count(*) AS n FROM notification_tasks
         WHERE client_id='${client.id}' AND scenario='new_record_admin'`,
      );
      expect(adminRows?.n).toBe(0);

      // 5. VERIFY JOURNAL API — two deliveries on the client context:
      //    the client row is the skip with the raw reason, the master
      //    row is delivered with the card's name.
      const list = await request.get(
        `${BACKEND}/api/v1/notifications/deliveries?per_page=100`,
      );
      expect(list.ok()).toBeTruthy();
      const items = (await list.json()).items as Array<Record<string, any>>;
      const mine = items.filter((i) => i.client?.id === client.id);
      expect(mine).toHaveLength(2);
      const byType = Object.fromEntries(
        mine.map((i) => [i.recipient.type as string, i]),
      );
      expect(byType.client.state).toBe("skipped");
      expect(byType.client.skip_reason).toBe("notify_off");
      expect(byType.master.state).toBe("sent");
      expect(byType.master.recipient.name).toBe(`${masterLastName} Тест`);

      // 6. VERIFY SCREEN — the client row shows the skip state and the
      //    corrected reason label («Оповещения выключены», #817 §Журнал);
      //    the master row shows the delivery.
      await page.goto("/notifications/deliveries");
      const rows = page.getByTestId("notifications-delivery-row");
      const clientRow = rows.filter({ hasText: clientName });
      await expect(clientRow).toHaveCount(1);
      await expect(clientRow).toContainText("Пропущено");
      await expect(clientRow).toContainText("Оповещения выключены");
      const masterRow = rows.filter({ hasText: masterLastName });
      await expect(masterRow).toHaveCount(1);
      await expect(masterRow).toContainText("Отправлено");
    } finally {
      // 7. CLEANUP — safe AFTER the terminal states (the s1/s6 rule).
      if (record?.id) await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/staff/${master.id}`);
      await cleanup(request, `/api/v1/staff/${admin.id}`);
    }
  });
});
