import { describe, it, expect, vi, beforeEach } from "vitest";
import { updateMyClient, ApiError } from "@memo/api-client";
import type { Mock } from "vitest";
import { saveClientName } from "../useClientSession";
import type { ClientSession } from "../useClientSession";

vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    ApiError,
    updateMyClient: vi.fn(),
  };
});

// #759: the name save helper — trim, empty no-op, refusal never throws,
// the session state is untouched (no refresh — nothing inside an open
// overlay reads the name back; the next open re-reads from the server).

const mockedUpdateMyClient = updateMyClient as unknown as Mock;

function fakeSession(overrides: Partial<ClientSession> = {}): ClientSession {
  return {
    status: "authenticated",
    client: { phone: "+79990001122", name: null },
    refresh: vi.fn(async () => ({ phone: "+79990001122", name: "Анна" })),
    ...overrides,
  };
}

beforeEach(() => {
  mockedUpdateMyClient.mockReset();
  mockedUpdateMyClient.mockResolvedValue({ phone: "+79990001122", name: "Анна" });
});

describe("saveClientName (#759)", () => {
  it("trims the edges before the request", async () => {
    await saveClientName("  Максим  ", fakeSession());
    expect(mockedUpdateMyClient).toHaveBeenCalledWith({ name: "Максим" });
  });

  it("empty / whitespace-only — no request", async () => {
    await saveClientName("", fakeSession());
    await saveClientName("   \n\t ", fakeSession());
    expect(mockedUpdateMyClient).not.toHaveBeenCalled();
  });

  it("a refusal (422/429/network) resolves without throwing and warns once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockedUpdateMyClient.mockRejectedValue(new ApiError(429, "too many", "AUTH_LOCKED_OUT"));
    const session = fakeSession();

    await expect(saveClientName("Максим", session)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    // The warning carries the session status — pre/post-login context.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("имя не сохранено"), "authenticated", expect.anything());
    warn.mockRestore();
  });

  it("does not touch the session state (no refresh call)", async () => {
    const session = fakeSession();
    await saveClientName("Максим", session);
    expect(session.refresh).not.toHaveBeenCalled();
  });
});
