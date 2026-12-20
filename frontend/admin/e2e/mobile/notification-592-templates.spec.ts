import { test, expect } from "../fixtures/test";

test("notification-592-mobile-templates", async ({ page }) => {
  await page.route("**/api/v1/notifications/templates**", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ items: [{
      id: "27715c0f-1d0f-4895-a555-1cb54f00bc7e", event_type: "new_record",
      channel: null, title: "По умолчанию", body: "Привет", is_default: true,
      created_at: "2026-12-20T12:00:00Z", updated_at: "2026-12-20T12:00:00Z",
    }], total: 1, page: 1, per_page: 20 }),
  }));
  await page.goto("/notifications/templates");
  await expect(page.getByTestId("notification-templates-table")).toBeVisible();
  await page.getByRole("button", { name: "Создать шаблон" }).click();
  await expect(page.getByTestId("notification-template-form")).toBeVisible();
  await expect(page.getByTestId("notification-template-channel-filter")).toBeVisible();
});
