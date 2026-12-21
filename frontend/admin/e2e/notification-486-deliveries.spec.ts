import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/test";
import { masterAuthStatePath } from "./fixtures/auth-state";
import { resolveBackendUrl } from "./lib/backend-url";

const BACKEND = resolveBackendUrl();
const ids = {
  sent: "11111111-1111-4111-8111-111111111111",
  not_sent: "22222222-2222-4222-8222-222222222222",
  unknown: "33333333-3333-4333-8333-333333333333",
  in_flight: "44444444-4444-4444-8444-444444444444",
  skipped: "55555555-5555-4555-8555-555555555555",
  fresh: "66666666-6666-4666-8666-666666666666",
};
type State = keyof typeof ids;
const created = "2026-12-19T10:00:00Z";
const item = (state: State) => ({
  id: ids[state],
  created_at: created,
  event: { type: "new_record", occurred_at: created },
  client: {
    id: "77777777-7777-4777-8777-777777777777",
    name: `Клиент ${state}`,
    phone: "+79991234567",
  },
  // #817 — the strict api-client schema requires the recipient projection
  // on every row; these #486-era rows are all client recipients (the name
  // mirrors the row's own client name).
  recipient: { type: "client" as const, name: `Клиент ${state}` },
  address: "+79991234567",
  channels: state === "skipped" ? [] : ["mock"],
  state: state === "fresh" ? "in_flight" : state,
  skip_reason: state === "skipped" ? "no_recipient" : null,
  last_error: state === "not_sent" ? "Provider rejected" : null,
  recipient_status: state === "sent" ? "read" : null,
  recipient_status_supported: state === "sent",
  status_observed_at: state === "sent" ? created : null,
  status_source: state === "sent" ? "mock" : null,
  is_legacy: state === "unknown",
});
const detail = (state: State) => ({
  ...item(state),
  text: state === "skipped" ? null : `Текст ${state}`,
  chain: [
    {
      id: ids[state],
      channel: state === "skipped" ? null : "mock",
      status: state === "in_flight" ? "sending" : "sent",
      created_at: created,
      last_error: item(state).last_error,
      attempts:
        state === "skipped"
          ? []
          : [
              {
                channel: "mock",
                stage: "send",
                outcome: state === "not_sent" ? "failed" : "sent",
                error: item(state).last_error,
                text: `Текст ${state}`,
                occurred_at: created,
              },
            ],
    },
  ],
  messages:
    state === "sent"
      ? [
          {
            channel: "mock",
            source: "mock",
            sent_at: created,
            recipient_status: "read",
            recipient_status_supported: true,
            supported_receipts: ["read"],
            status_observed_at: created,
            status_source: "mock",
          },
        ]
      : [],
});

async function mockJournal(
  page: Page,
  options: {
    onSend?: () => void;
    detailOverride?: (state: State) => ReturnType<typeof detail>;
  } = {},
) {
  await page.route("**/api/v1/notifications/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/send")) {
      options.onSend?.();
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ id: ids.fresh }),
      });
    }
    const match = url.pathname.match(/\/deliveries\/([^/]+)$/);
    if (match) {
      const state = (Object.keys(ids) as State[]).find(
        (key) => ids[key] === match[1],
      );
      return route.fulfill({
        status: state ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(
          state
            ? (options.detailOverride?.(state) ?? detail(state))
            : {
                detail: {
                  code: "NOTIFICATION_DELIVERY_NOT_FOUND",
                  message: "Not found",
                },
              },
        ),
      });
    }
    const state = url.searchParams.get("state");
    const filtered = (
      Object.keys(ids).filter((key) => key !== "fresh") as State[]
    ).filter((key) => !state || key === state);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: filtered.map(item),
        total: filtered.length,
        page: Number(url.searchParams.get("page") ?? 1),
        per_page: Number(url.searchParams.get("per_page") ?? 20),
      }),
    });
  });
}

test.describe("Notification #486 administrator journal", () => {
  test("notification-486-list-url-filters", async ({ page }) => {
    await mockJournal(page);
    await page.goto("/notifications/deliveries");
    await expect(
      page.getByTestId("notifications-deliveries-table"),
    ).toContainText("Сведения о получателе");
    await expect(page.getByTestId("notifications-delivery-row")).toHaveCount(5);
    await page
      .getByTestId("notifications-filter-state")
      .selectOption("unknown");
    await expect(page).toHaveURL(/state=unknown/);
    await expect(page.getByTestId("notifications-delivery-row")).toHaveCount(1);
    await page.reload();
    await expect(page.getByTestId("notifications-filter-state")).toHaveValue(
      "unknown",
    );
    await page
      .getByTestId("notifications-filter-event")
      .selectOption("new_record");
    await expect(page).toHaveURL(/event=new_record/);
    await page.getByTestId("notifications-filter-date-from").fill("2026-12-01");
    await expect(page).toHaveURL(/date_from=2026-12-01/);
  });

  test("notification-486-details-receipts", async ({ page }) => {
    await mockJournal(page);
    await page.goto("/notifications/deliveries");
    await page
      .getByTestId("notifications-delivery-row")
      .filter({ hasText: "Клиент sent" })
      .click();
    const panel = page.getByTestId("notifications-detail-panel");
    await expect(panel).toContainText("Задачи и попытки");
    await expect(panel).toContainText("Обнаружено");
    await expect(panel).toContainText("Источник статуса: mock");
    await page
      .getByTestId("notifications-delivery-row")
      .filter({ hasText: "Клиент unknown" })
      .click();
    await expect(panel).toContainText(
      "Квитанции для старой отправки недоступны",
    );
    await expect(panel).not.toContainText("Текст sent");
  });

  test("notification-486-resend-fresh", async ({ page }) => {
    let posts = 0;
    await mockJournal(page, {
      onSend: () => {
        posts += 1;
      },
    });
    await page.goto("/notifications/deliveries");
    await page
      .getByTestId("notifications-delivery-row")
      .filter({ hasText: "Клиент not_sent" })
      .click();
    await page.getByTestId("notifications-resend-button").click();
    await expect(page.getByRole("dialog")).toContainText(
      "Текст и адрес могут измениться",
    );
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Отправить повторно" })
      .click();
    await expect(page.getByTestId("notifications-detail-panel")).toContainText(
      "Клиент fresh",
    );
    expect(posts).toBe(1);
  });

  test("notification-486-resend-sent", async ({ page }) => {
    let posts = 0;
    await mockJournal(page, {
      onSend: () => {
        posts += 1;
      },
    });
    await page.goto("/notifications/deliveries");
    await page
      .getByTestId("notifications-delivery-row")
      .filter({ hasText: "Клиент sent" })
      .click();
    await page.getByTestId("notifications-resend-button").click();
    await expect(page.getByRole("dialog")).toContainText(
      "Получатель может получить его повторно",
    );
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Отмена" })
      .click();
    expect(posts).toBe(0);
  });

  test("notification-486-resend-unknown", async ({ page }) => {
    let posts = 0;
    await mockJournal(page, {
      onSend: () => {
        posts += 1;
      },
    });
    await page.goto("/notifications/deliveries");
    await page
      .getByTestId("notifications-delivery-row")
      .filter({ hasText: "Клиент unknown" })
      .click();
    await page.getByTestId("notifications-resend-button").click();
    await expect(page.getByRole("dialog")).toContainText("Возможен дубль");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Отмена" })
      .click();
    expect(posts).toBe(0);
  });

  test("notification-486-errors-and-access", async ({
    page,
    browser,
    request,
  }) => {
    await mockJournal(page);
    await page.goto("/notifications/deliveries");
    for (const state of ["in_flight", "skipped"] as const) {
      await page
        .getByTestId("notifications-delivery-row")
        .filter({ hasText: `Клиент ${state}` })
        .click();
      await expect(page.getByTestId("notifications-resend-button")).toHaveCount(
        0,
      );
    }
    const master = await browser.newContext({
      storageState: masterAuthStatePath(),
    });
    try {
      const masterPage = await master.newPage();
      await masterPage.goto("/records");
      await expect(masterPage.getByTestId("nav-notifications")).toHaveCount(0);
      await masterPage.goto("/notifications/deliveries");
      await expect(masterPage.getByText("Нет доступа к разделу")).toBeVisible();
      const forbidden = await master.request.get(
        `${BACKEND}/api/v1/notifications/deliveries`,
      );
      expect(forbidden.status()).toBe(403);
    } finally {
      await master.close();
    }
    const response = await request.get(
      `${BACKEND}/api/v1/notifications/deliveries`,
    );
    expect(response.status()).toBe(200);
  });
});
