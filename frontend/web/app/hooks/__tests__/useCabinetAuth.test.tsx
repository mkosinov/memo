import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { Mock } from "vitest";

// ── Mock the client-branch API (#593): session detection, the OTP branch
// and logout — keep the hook test hermetic (anonymous by default).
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
    getMyClient: vi.fn(),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
    logout: vi.fn(),
  };
});

import { getMyClient, logout, ApiError } from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";
import { rewriteTrunk8, useCabinetAuth } from "../useCabinetAuth";

const mockedGetMyClient = getMyClient as unknown as Mock;
const mockedLogout = logout as unknown as Mock;

let result: { current: ReturnType<typeof useCabinetAuth> };

function renderCabinetAuth() {
  const rendered = renderHook(() => useCabinetAuth(), {
    wrapper: createQueryWrapper(),
  });
  result = rendered.result;
  return rendered;
}

/** Settles the mount session check (401 → anonymous). */
async function settleAnonymous() {
  await waitFor(() => expect(result.current.session.status).toBe("anonymous"));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetMyClient.mockRejectedValue(new ApiError(401, "unauthorized"));
  mockedLogout.mockResolvedValue(undefined);
});

describe("useCabinetAuth — submitPhone validation (#651 rev.9)", () => {
  it("an empty submit keeps the phone form and surfaces «Введите номер телефона»", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.phoneError).toBe("Введите номер телефона");
    expect(result.current.step).toBe("login");
  });

  it("an invalid phone surfaces the format error instead of a silent ignore", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+7 999");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.phoneError).toBe(
      "Некорректный номер — введите его в формате +7 999 123-45-67",
    );
    expect(result.current.step).toBe("login");
  });

  it("a valid phone advances to the auth screen with no error", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+7 999 123-45-67");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
    expect(result.current.phoneError).toBeNull();
  });

  it("every input (setPhone) erases the field error", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.submitPhone(); // empty → error
    });
    expect(result.current.phoneError).toBe("Введите номер телефона");
    act(() => {
      result.current.setPhone("8 999");
    });
    expect(result.current.phoneError).toBeNull();
  });

  it("logout erases the field error and returns to the phone form", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.submitPhone(); // empty → error
    });
    expect(result.current.phoneError).not.toBeNull();
    await act(async () => {
      await result.current.handleLogout();
    });
    expect(result.current.phoneError).toBeNull();
    expect(result.current.step).toBe("login");
    expect(result.current.phone).toBe("");
  });

  it("backToPhone returns to the phone form with the error cleared", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+7 999 123-45-67");
    });
    act(() => {
      result.current.submitPhone(); // → auth
    });
    expect(result.current.step).toBe("auth");
    act(() => {
      result.current.backToPhone();
    });
    expect(result.current.step).toBe("login");
    expect(result.current.phoneError).toBeNull();
  });
});

describe("useCabinetAuth — trunk-«8» rewrite on submit (#651)", () => {
  it("«8 999 123-45-67» is rewritten and advances to the auth screen", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("8 999 123-45-67");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
    expect(result.current.phone).toBe("+7 999 123-45-67");
    expect(result.current.phoneError).toBeNull();
  });

  it("«89991234567» is rewritten the same way", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("89991234567");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
    expect(result.current.phone).toBe("+7 999 123-45-67");
    expect(result.current.phoneError).toBeNull();
  });

  it("a «+7…» input advances without re-masking (masking is the field's job)", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+79991234567");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
    expect(result.current.phoneError).toBeNull();
  });
});

describe("rewriteTrunk8 (#651)", () => {
  it("rewrites a trunk-«8» digit run to the «+7 …» display form", () => {
    expect(rewriteTrunk8("89991234567")).toBe("+7 999 123-45-67");
  });

  it("rewrites a spaced trunk-«8» input", () => {
    expect(rewriteTrunk8("8 999 123-45-67")).toBe("+7 999 123-45-67");
  });

  it("keeps a «+7…» input as is", () => {
    expect(rewriteTrunk8("+79991234567")).toBe("+79991234567");
  });

  it("keeps a short number as is", () => {
    expect(rewriteTrunk8("8999")).toBe("8999");
  });
});
