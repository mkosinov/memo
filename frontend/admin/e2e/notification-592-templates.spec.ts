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

// GH #854 User Scenario 1 — the TARGET confirmation body from the design
// spec (docs/specs/2026-12-24-template-vars-854-design.md, §Контекст и
// цель): full Jinja with <b> markup and every new variable (seats,
// activity.date_line, the service.tariffs loop, location.payment, the
// fmt_time filter). This test runs against the REAL backend (no route
// mocks): a mocked preview cannot exercise the validator whitelist or the
// dynamic preview snapshot, so «validator must accept it» and the rendered
// substrings would be circular.
const TARGET_BODY = `{{ client.name }}, благодарим Вас за запись в Арт-студию Цветные Горы!
Проверьте, пожалуйста, детали записи:

<b>Дата:</b> {{ activity.date_line }}
<b>Время:</b> {{ activity.start | fmt_time }}
<b>Мастер-класс:</b> {{ service.title }}
<b>Число гостей:</b> {{ seats }}
<b>Стоимость:</b> {% for t in service.tariffs %}{{ t.title }} = {{ t.price }} руб/чел
{% endfor %}
<b>Адрес:</b> {{ location.address }}
{% if location.payment %}<b>Оплата:</b> {{ location.payment }}
{% endif %}

Если у Вас возникнут какие-либо вопросы или потребуется отменить запись, напишите или позвоните нам

Арт-студия Цветные Горы
📞 +7 (999) 630 09 00
🌐 http://цветныегоры.рф
💬 https://telegram.me/colourmountains`;

test("template-preview-save", async ({ page, request }) => {
  let templateId: string | undefined;
  try {
    await page.goto("/notifications/templates");
    await page.getByRole("button", { name: "Создать шаблон" }).click();
    const form = page.getByTestId("notification-template-form");
    await form.getByRole("textbox", { name: "Название" }).fill("Подтверждение записи");
    const bodyInput = form.getByRole("textbox", { name: "Текст" });
    await expect(bodyInput).toHaveAttribute("maxlength", "16384");
    await bodyInput.fill(TARGET_BODY);
    const previewBlock = page.getByTestId("notification-template-preview");

    // telegram channel — the mode live tasks use: the backend renders ONE
    // html sample for it. Key-substring assertions only (exact whitespace
    // is owner-accepted at review, design decision 9).
    await page.getByRole("button", { name: "Пробный рендер" }).click();
    await expect(previewBlock).toContainText("Пробный рендер, сообщение не отправлено");
    await expect(form.getByRole("alert")).toHaveCount(0);
    await expect(previewBlock).toContainText("ЗАВТРА,");
    await expect(previewBlock).toContainText(/Время:<\/b> 15:00/);
    await expect(previewBlock).toContainText(/Число гостей:<\/b> 1/);
    await expect(previewBlock).toContainText("дети от 6 до 12 лет");
    await expect(previewBlock).toContainText("1900 руб/чел");
    await expect(previewBlock).toContainText("Оплата производится в студии наличными или картой.");
    await expect(previewBlock).toBeInViewport();

    // universal channel (channel=null) — the backend renders BOTH modes;
    // the same body must pass without errors in either mode.
    await form.getByRole("combobox", { name: "Канал" }).selectOption("universal");
    await page.getByRole("button", { name: "Пробный рендер" }).click();
    await expect(previewBlock).toContainText("Простой текст");
    await expect(previewBlock).toContainText("HTML");
    await expect(previewBlock).toContainText("ЗАВТРА,");
    await expect(previewBlock).toContainText(/Число гостей:<\/b> 1/);
    await expect(previewBlock).toContainText("Оплата производится в студии наличными или картой.");
    await expect(form.getByRole("alert")).toHaveCount(0);

    // US-2 — mobile shell: after the last successful render the preview
    // block must sit in the visible viewport without manual scrolling,
    // while the mobile header (a sibling ABOVE the center-scroll wrapper
    // in the main layout) stays pinned at the top of the page.
    await form.getByRole("combobox", { name: "Канал" }).selectOption("telegram");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Пробный рендер" }).click();
    await expect(previewBlock).toBeInViewport();
    const previewBox = await previewBlock.boundingBox();
    expect(previewBox).not.toBeNull();
    expect(previewBox!.y).toBeGreaterThanOrEqual(0);
    expect(previewBox!.y).toBeLessThan(844);
    const mobileHeader = page.getByTestId("mobile-header");
    await expect(mobileHeader).toBeVisible();
    expect((await mobileHeader.boundingBox())!.y).toBe(0);

    // Save via the real backend — POST 201 proves the validator accepts
    // the full target body (the create endpoint re-runs _check_template).
    const created = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.status() === 201 && !r.url().includes("/preview"),
    );
    await page.getByRole("button", { name: "Сохранить" }).click();
    templateId = ((await (await created).json()) as { id: string }).id;
    await expect(form).toContainText("Редактировать шаблон");

    // The saved body survives a full reload + reopen (real round-trip;
    // the editor maxLength is 16384, so the body is never clipped).
    await page.reload();
    const row = page.locator("table tbody tr").filter({ hasText: "Подтверждение записи" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Изменить" }).click();
    await expect(bodyInput).toHaveValue(TARGET_BODY);
  } finally {
    if (templateId) await cleanup(request, `/api/v1/notifications/templates/${templateId}`);
  }
});

// GH #854 User Scenario 3 — the static variables hint sits under the
// template body editor; the list mirrors the backend validator
// (backend/src/notification/assembly.py) as its source of truth.
test("template-vars-hint", async ({ page }) => {
  await page.goto("/notifications/templates");
  await page.getByRole("button", { name: "Создать шаблон" }).click();
  const hint = page.getByTestId("notification-template-vars");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("client.name");
  await expect(hint).toContainText("fmt_time");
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
