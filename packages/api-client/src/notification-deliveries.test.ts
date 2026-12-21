import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  getNotificationDelivery,
  listNotificationDeliveries,
  resendNotification,
} from "./endpoints";
import {
  NotificationDeliveryDetailSchema,
  NotificationDeliveryListSchema,
  NotificationResendResponseSchema,
} from "./schemas";

vi.mock("./client", () => ({ api: vi.fn() }));
import { api } from "./client";

const id = "11111111-1111-4111-8111-111111111111";
const base = {
  id,
  created_at: "2026-12-19T10:00:00Z",
  event: { type: "new_record", occurred_at: "2026-12-19T09:00:00Z" },
  client: null,
  recipient: { type: "client", name: "" },
  address: "+79991234567",
  channels: ["telegram"],
  state: "unknown",
  skip_reason: null,
  last_error: null,
  recipient_status: null,
  recipient_status_supported: false,
  status_observed_at: null,
  status_source: null,
  is_legacy: true,
};

beforeEach(() => vi.clearAllMocks());

describe("notification delivery contract", () => {
  it("accepts legacy unknown rows and details with attempts and receipts", () => {
    expect(
      NotificationDeliveryListSchema.parse({
        items: [base],
        total: 1,
        page: 1,
        per_page: 20,
      }).items[0].state,
    ).toBe("unknown");
    expect(
      NotificationDeliveryListSchema.parse({
        items: [{ ...base, recipient: { type: "master", name: "Иванов Иван" } }],
        total: 1,
        page: 1,
        per_page: 20,
      }).items[0].recipient,
    ).toEqual({ type: "master", name: "Иванов Иван" });
    expect(
      NotificationDeliveryListSchema.safeParse({
        items: [{ ...base, recipient: { type: "owner", name: "X" } }],
        total: 1,
        page: 1,
        per_page: 20,
      }).success,
    ).toBe(false);
    // #817 old-row regression: a legacy-shaped row parses ONLY with the
    // recipient field — the backend always sends it, so its absence is a
    // contract violation, not an optional legacy marker.
    const withoutRecipient: Record<string, unknown> = { ...base };
    delete withoutRecipient.recipient;
    expect(
      NotificationDeliveryListSchema.safeParse({
        items: [withoutRecipient],
        total: 1,
        page: 1,
        per_page: 20,
      }).success,
    ).toBe(false);
    expect(
      NotificationDeliveryDetailSchema.parse({
        ...base,
        text: null,
        chain: [
          {
            id,
            channel: null,
            status: "failed",
            created_at: base.created_at,
            last_error: "Timeout",
            attempts: [
              {
                channel: "telegram",
                stage: "send",
                outcome: null,
                error: "Timeout",
                text: null,
                occurred_at: base.created_at,
              },
            ],
          },
        ],
        messages: [
          {
            channel: "telegram",
            source: "Telegram",
            sent_at: base.created_at,
            recipient_status: null,
            recipient_status_supported: false,
            supported_receipts: [],
            status_observed_at: null,
            status_source: null,
          },
        ],
      }).chain[0].last_error,
    ).toBe("Timeout");
    expect(
      NotificationDeliveryListSchema.safeParse({
        items: [{ ...base, provider_reference: "secret" }],
        total: 1,
        page: 1,
        per_page: 20,
      }).success,
    ).toBe(false);
    expect(NotificationResendResponseSchema.parse({ id })).toEqual({ id });
  });

  it("validates filters and sends only the UUID for a resend", async () => {
    vi.mocked(api).mockResolvedValue({
      items: [],
      total: 0,
      page: 2,
      per_page: 20,
    });
    await listNotificationDeliveries({
      state: "sent",
      date_from: "2026-12-01",
      date_to: "2026-12-19",
      page: 2,
      per_page: 20,
    });
    expect(api).toHaveBeenCalledWith(
      "/api/v1/notifications/deliveries?state=sent&date_from=2026-12-01&date_to=2026-12-19&page=2&per_page=20",
      NotificationDeliveryListSchema,
    );
    await expect(
      listNotificationDeliveries({ date_from: "2026-02-31" }),
    ).rejects.toBeInstanceOf(z.ZodError);
    await expect(
      listNotificationDeliveries({
        date_from: "2026-12-20",
        date_to: "2026-12-19",
      }),
    ).rejects.toThrow();
    await expect(
      listNotificationDeliveries({ page: 0 }),
    ).rejects.toBeInstanceOf(z.ZodError);
    vi.mocked(api).mockResolvedValue({ id });
    await getNotificationDelivery(id);
    expect(api).toHaveBeenCalledWith(
      `/api/v1/notifications/deliveries/${id}`,
      NotificationDeliveryDetailSchema,
    );
    await resendNotification(id);
    expect(api).toHaveBeenCalledWith(
      "/api/v1/notifications/send",
      NotificationResendResponseSchema,
      { method: "POST", body: JSON.stringify({ delivery_id: id }) },
    );
  });
});
