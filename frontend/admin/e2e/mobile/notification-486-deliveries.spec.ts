import { test, expect } from "../fixtures/test";

const id = "11111111-1111-4111-8111-111111111111";
const created = "2026-12-19T10:00:00Z";
const item = {
  id,
  created_at: created,
  event: { type: "new_record", occurred_at: created },
  client: null,
  // #817 — the strict api-client schema requires the recipient projection
  // on every row; a row without its client card carries an empty name
  // (the journal renders the type label only).
  recipient: { type: "client" as const, name: "" },
  address: "+79991234567",
  channels: ["mock"],
  state: "sent",
  skip_reason: null,
  last_error: null,
  recipient_status: null,
  recipient_status_supported: false,
  status_observed_at: null,
  status_source: null,
  is_legacy: false,
};

test("notification-486-mobile-panel-and-menu", async ({ page }) => {
  await page.route("**/api/v1/notifications/**", (route) => {
    const detail = route.request().url().endsWith(id);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        detail
          ? {
              ...item,
              text: "Текст уведомления",
              chain: [
                {
                  id,
                  channel: "mock",
                  status: "sent",
                  created_at: created,
                  last_error: null,
                  attempts: [],
                },
              ],
              messages: [],
            }
          : { items: [item], total: 1, page: 1, per_page: 20 },
      ),
    });
  });
  await page.goto("/notifications/deliveries");
  await page.getByTestId("mobile-menu-btn").click();
  const notificationsLink = page.locator('[data-testid="nav-notifications"]:visible');
  await expect(notificationsLink).toBeVisible();
  await notificationsLink.click();
  await page.getByTestId("notifications-delivery-row").click();
  const panel = page.getByTestId("notifications-detail-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Задачи и попытки");
  const box = await panel.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(380);
  expect(box?.height).toBeGreaterThanOrEqual(800);
});
