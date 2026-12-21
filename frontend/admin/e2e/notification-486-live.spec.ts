import { resolveBackendUrl } from "./lib/backend-url";
import { test, expect } from "./fixtures/test";
import {
  createTestActivity,
  createTestClient,
  createTestRecord,
  cleanup,
  cleanupRecord,
} from "./fixtures/factories";
import { queryDBRow, queryDB } from "./fixtures/db-query";

const BACKEND = resolveBackendUrl();

function futureStart(): string {
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  return `${day}T12:00:00`;
}

test.describe("Notification #486 live resend through the enabled mock stack", () => {
  test.skip(
    process.env.NOTIFICATION_E2E_ENABLED !== "1",
    "requires the enabled notification stack and mock worker",
  );

  test("notification-486-resend-fresh-live", async ({ request, page }) => {
    const activity = await createTestActivity(request, {
      start: futureStart(),
    });
    const suffix = String(Date.now()).slice(-7);
    const oldPhone = `+7999${suffix}`;
    const newPhone = `+7998${suffix}`;
    const client = await createTestClient(request, {
      name: `Notification 486 ${suffix}`,
      phone: oldPhone,
    });
    let record: { id: string } | null = null;
    try {
      record = await createTestRecord(request, activity.id, client.id, {
        notify: true,
      });
      let source: Record<string, any> | null = null;
      // #817: one event fans out to PER-RECIPIENT task codes (the seed
      // master has a linked account, so a staff booking creates the
      // client task AND the master task). The resend flow below drives
      // the CLIENT delivery, so this poll keys the client code; the
      // frozen address (oldPhone) proves it is the client root.
      await expect
        .poll(
          () => {
            source = queryDBRow(
              `SELECT id, status, send_outcome, address FROM notification_tasks WHERE client_id='${client.id}' AND scenario='new_record_client' AND parent_task_id IS NULL`,
            );
            return source?.send_outcome;
          },
          { timeout: 45_000, intervals: [500, 1000, 2000] },
        )
        .toBe("sent");
      expect(source!.address).toBe(oldPhone);

      // The manual action must use live data even after the automatic task
      // has frozen its own address and payload.
      const recordId = record!.id;
      queryDB(
        `UPDATE clients SET phone='${newPhone}', notification_enabled=0 WHERE id='${client.id}'`,
      );
      queryDB(`UPDATE records SET notify=0 WHERE id='${recordId}'`);
      const before = queryDBRow(
        `SELECT count(*) AS n FROM notification_tasks WHERE event_id=(SELECT event_id FROM notification_tasks WHERE id='${source!.id}') AND scenario='manual_send'`,
      );

      await page.goto("/notifications/deliveries");
      const row = page
        .getByTestId("notifications-delivery-row")
        .filter({ hasText: client.name });
      await expect(row).toBeVisible();
      await row.click();
      await page.getByTestId("notifications-resend-button").click();
      await expect(page.getByRole("dialog")).toContainText(
        "Получатель может получить его повторно",
      );
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Отправить повторно" })
        .click();

      let repeated: Record<string, any> | null = null;
      await expect
        .poll(
          () => {
            repeated = queryDBRow(
              `SELECT id, status, send_outcome, address, payload FROM notification_tasks WHERE event_id=(SELECT event_id FROM notification_tasks WHERE id='${source!.id}') AND scenario='manual_send' ORDER BY created_at DESC LIMIT 1`,
            );
            return repeated?.address;
          },
          { timeout: 30_000 },
        )
        .toBe(newPhone);
      expect(repeated!.id).not.toBe(source!.id);
      const after = queryDBRow(
        `SELECT count(*) AS n FROM notification_tasks WHERE event_id=(SELECT event_id FROM notification_tasks WHERE id='${source!.id}') AND scenario='manual_send'`,
      );
      expect(after!.n).toBe(before!.n + 1);
      await expect
        .poll(
          () =>
            queryDBRow(
              `SELECT send_outcome FROM notification_tasks WHERE id='${repeated!.id}'`,
            )?.send_outcome,
          { timeout: 45_000, intervals: [500, 1000, 2000] },
        )
        .toBe("sent");
      expect(
        queryDBRow(
          `SELECT address FROM notification_tasks WHERE id='${source!.id}'`,
        )?.address,
      ).toBe(oldPhone);
      expect(
        queryDBRow(
          `SELECT address FROM notification_tasks WHERE id='${repeated!.id}'`,
        )?.address,
      ).toBe(newPhone);

      const detail = await request.get(
        `${BACKEND}/api/v1/notifications/deliveries/${repeated!.id}`,
      );
      expect(detail.status()).toBe(200);
      expect((await detail.json()).state).toBe("sent");
    } finally {
      if (record?.id) await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });
});
