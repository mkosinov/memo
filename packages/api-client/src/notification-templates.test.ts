import { beforeEach, expect, it, vi } from "vitest";
import {
  createNotificationTemplate, deleteNotificationTemplate,
  listNotificationTemplates, previewNotificationTemplate, updateNotificationTemplate,
} from "./endpoints";
import {
  NotificationTemplateInputSchema, NotificationTemplateListSchema, NotificationTemplatePreviewSchema, NotificationTemplateSchema,
  type NotificationTemplateEvent,
} from "./schemas";

vi.mock("./client", () => ({ api: vi.fn() }));
import { api } from "./client";

const id = "11111111-1111-4111-8111-111111111111";
const row = { id, event_type: "new_record", channel: null, title: "По умолчанию", body: "Привет", is_default: true, created_at: "2026-12-20T12:00:00Z", updated_at: "2026-12-20T12:00:00Z" };

beforeEach(() => vi.clearAllMocks());

it("parses strict template and preview responses", () => {
  expect(NotificationTemplateSchema.parse(row).channel).toBeNull();
  expect(NotificationTemplateListSchema.parse({ items: [row], total: 1, page: 1, per_page: 20 }).items).toHaveLength(1);
  expect(NotificationTemplatePreviewSchema.parse({ samples: [{ render_mode: "none", rendered_text: "Привет" }, { render_mode: "html", rendered_text: "Привет" }] }).samples).toHaveLength(2);
  expect(NotificationTemplateSchema.safeParse({ ...row, secret: "extra" }).success).toBe(false);
});

it("parses a template row per each event code and rejects an unknown code (#817)", () => {
  for (const event_type of ["new_record", "new_record_client", "new_record_master", "new_record_admin"] as const) {
    expect(NotificationTemplateSchema.parse({ ...row, event_type }).event_type).toBe(event_type);
    expect(NotificationTemplateInputSchema.parse({ event_type, channel: null, title: "Новый", body: "Текст" }).event_type).toBe(event_type);
  }
  expect(NotificationTemplateSchema.safeParse({ ...row, event_type: "new_record_owner" }).success).toBe(false);
  expect(NotificationTemplateInputSchema.safeParse({ event_type: "new_record_owner", channel: null, title: "Новый", body: "Текст" }).success).toBe(false);
});

it("calls the list, write, preview and delete endpoints", async () => {
  vi.mocked(api).mockResolvedValue(row);
  await listNotificationTemplates({ channel: "universal", page: 2 });
  expect(api).toHaveBeenCalledWith("/api/v1/notifications/templates?channel=universal&page=2", NotificationTemplateListSchema);
  await listNotificationTemplates({ event: "new_record_admin" });
  expect(api).toHaveBeenCalledWith("/api/v1/notifications/templates?event=new_record_admin", NotificationTemplateListSchema);
  await expect(listNotificationTemplates({ event: "new_record_owner" as NotificationTemplateEvent })).rejects.toThrow();
  await expect(listNotificationTemplates({ page: 0 })).rejects.toThrow();
  const input = { event_type: "new_record" as const, channel: null, title: "Новый", body: "Текст" };
  await createNotificationTemplate(input);
  expect(api).toHaveBeenCalledWith("/api/v1/notifications/templates", NotificationTemplateSchema, { method: "POST", body: JSON.stringify(input) });
  await updateNotificationTemplate(id, input);
  expect(api).toHaveBeenCalledWith(`/api/v1/notifications/templates/${id}`, NotificationTemplateSchema, { method: "PUT", body: JSON.stringify(input) });
  await previewNotificationTemplate({ event_type: "new_record", channel: null, body: "Текст" });
  expect(api).toHaveBeenCalledWith("/api/v1/notifications/templates/preview", NotificationTemplatePreviewSchema, { method: "POST", body: JSON.stringify({ event_type: "new_record", channel: null, body: "Текст" }) });
  await deleteNotificationTemplate(id);
  expect(api).toHaveBeenLastCalledWith(`/api/v1/notifications/templates/${id}`, expect.anything(), { method: "DELETE" });
});
