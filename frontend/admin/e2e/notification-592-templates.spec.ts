import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/test";
import { createTestClient, cleanup } from "./fixtures/factories";
import { waitForClientsReady } from "./fixtures/helpers";
import { resolveBackendUrl } from "./lib/backend-url";

const BACKEND = resolveBackendUrl();
const defaultId = "27715c0f-1d0f-4895-a555-1cb54f00bc7e";
const telegramId = "aaa22222-2222-4222-8222-222222222222";
const now = "2026-12-20T12:00:00Z";
const defaultTemplate = { id: defaultId, event_type: "new_record", channel: null, title: "По умолчанию", body: "Привет", is_default: true, created_at: now, updated_at: now };
const telegramTemplate = { ...defaultTemplate, id: telegramId, channel: "telegram", title: "Telegram", body: "Привет, {{ client.name }}", is_default: false };

async function mockTemplates(page: Page, includeTelegram = true) {
  const rows = includeTelegram ? [defaultTemplate, telegramTemplate] : [defaultTemplate];
  await page.route("**/api/v1/notifications/templates**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.method() === "GET" ? undefined : request.postDataJSON() as Record<string, string | null>;
    if (url.pathname.endsWith("/preview")) {
      const invalidBody = String(body?.body ?? "").includes("__class__");
      return route.fulfill({ status: invalidBody ? 422 : 200, contentType: "application/json", body: JSON.stringify(invalidBody
        ? { detail: { code: "NOTIFICATION_TEMPLATE_RENDER_ERROR", message: "Ошибка рендера" } }
        : { samples: body?.channel === null ? [{ render_mode: "none", rendered_text: "Привет, Анна" }, { render_mode: "html", rendered_text: "Привет, Анна" }] : [{ render_mode: "html", rendered_text: "Привет, Анна" }] }) });
    }
    if (request.method() === "POST") {
      if (rows.some(row => row.event_type === body?.event_type && row.channel === body?.channel)) {
        return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: { code: "NOTIFICATION_TEMPLATE_EXISTS", message: "Конфликт" } }) });
      }
      const row = { ...telegramTemplate, ...body, id: "bbb33333-3333-4333-8333-333333333333" };
      rows.push(row);
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(row) });
    }
    if (request.method() === "DELETE") {
      const index = rows.findIndex(row => url.pathname.endsWith(row.id));
      if (index >= 0) rows.splice(index, 1);
      return route.fulfill({ status: 204 });
    }
    if (request.method() === "PUT") {
      const index = rows.findIndex(row => url.pathname.endsWith(row.id));
      if (index >= 0) rows[index] = { ...rows[index], ...body };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rows[index]) });
    }
    const channel = url.searchParams.get("channel");
    const filtered = rows.filter(row => !channel || (channel === "universal" ? row.channel === null : row.channel === channel));
    const pageNumber = Number(url.searchParams.get("page") ?? 1);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: pageNumber === 1 ? filtered : [], total: channel ? filtered.length : 22, page: pageNumber, per_page: 20 }) });
  });
}

test("templates-list", async ({ page }) => {
  await mockTemplates(page);
  await page.goto("/notifications/templates");
  await expect(page.getByTestId("notification-templates-table")).toContainText("По умолчанию");
  await page.getByRole("button", { name: "Далее" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText("Шаблоны по выбранным фильтрам не найдены")).toBeVisible();
  await page.getByRole("button", { name: "Назад" }).click();
  await page.getByTestId("notification-template-channel-filter").selectOption("telegram");
  await expect(page).toHaveURL(/channel=telegram/);
  await expect(page.getByTestId("notification-templates-table")).not.toContainText("По умолчанию");
  await page.reload();
  await expect(page.getByTestId("notification-template-channel-filter")).toHaveValue("telegram");
});

test("template-preview-save", async ({ page }) => {
  await mockTemplates(page, false);
  await page.goto("/notifications/templates");
  await page.getByRole("button", { name: "Создать шаблон" }).click();
  await page.getByTestId("notification-template-form").getByRole("textbox", { name: "Название" }).fill("Тест");
  await page.getByTestId("notification-template-form").getByRole("textbox", { name: "Текст" }).fill("Привет, {{ client.name }}");
  await page.getByRole("button", { name: "Пробный рендер" }).click();
  await expect(page.getByTestId("notification-template-preview")).toContainText("Пробный рендер, сообщение не отправлено");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByTestId("notification-template-form")).toContainText("Редактировать шаблон");
});

test("template-conflict-protection", async ({ page }) => {
  await mockTemplates(page);
  await page.goto("/notifications/templates");
  await expect(page.getByTestId("notification-template-default").getByRole("button", { name: "Удалить" })).toHaveCount(0);
  await page.getByTestId("notification-template-default").getByRole("button", { name: "Изменить" }).click();
  await expect(page.getByTestId("notification-template-form").getByRole("combobox", { name: "Канал" })).toBeDisabled();
  await page.getByRole("button", { name: "Создать шаблон" }).click();
  await page.getByTestId("notification-template-form").getByRole("textbox", { name: "Название" }).fill("Повтор");
  await page.getByTestId("notification-template-form").getByRole("textbox", { name: "Текст" }).fill("Текст");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByTestId("notification-template-form").getByRole("alert")).toContainText("уже существует");
});

test("client-notification-consent", async ({ page, request }) => {
  const name = `Consent 592 ${Date.now()}`;
  const client = await createTestClient(request, { name });
  try {
    await waitForClientsReady(page, { waitForName: name });
    await page.locator("table tbody tr").filter({ hasText: name }).click();
    const toggle = page.getByTestId("client-notification-enabled");
    await expect(toggle).toBeChecked();
    const disabled = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/v1/clients/${client.id}`) &&
        response.request().method() === "PATCH" &&
        response.status() === 200,
    );
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await disabled;
    const response = await request.get(`${BACKEND}/api/v1/clients/${client.id}`);
    expect((await response.json()).notification_enabled).toBe(false);
    await page.getByTestId("client-card-backdrop").click({ position: { x: 5, y: 5 }, force: true });
    await page.locator("table tbody tr").filter({ hasText: name }).click();
    await expect(page.getByTestId("client-notification-enabled")).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
  } finally { await cleanup(request, `/api/v1/clients/${client.id}`); }
});
