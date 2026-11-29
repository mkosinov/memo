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

import { getMyClient, logout, requestOtpCode, ApiError } from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";
import { rewriteTrunk8, useCabinetAuth } from "../useCabinetAuth";

const mockedGetMyClient = getMyClient as unknown as Mock;
const mockedLogout = logout as unknown as Mock;
const mockedRequestOtpCode = requestOtpCode as unknown as Mock;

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

// ── #651: browser-history rules. The auth step leaves a marker entry so the
// browser Back returns to the phone form instead of bouncing off «Мои
// записи», and a restored-from-history entry never re-triggers the call.
// jsdom traverses history asynchronously (state updates + popstate fire on a
// macrotask), so traversals are awaited via waitFor/popstate collectors. ──

/** Assertion-side mirror of `isCabinetAuthMarker` — keeps these tests honest
 * about the raw history shape instead of importing the module under test. */
function historyHasMarker(): boolean {
  const state = window.history.state as { memoCabinetAuthStep?: unknown } | null;
  return state?.memoCabinetAuthStep === true;
}

/** Records the destination state of every popstate — lets a test await
 * jsdom's async history traversals deterministically. */
function collectPopstates() {
  const states: unknown[] = [];
  const onPop = (event: PopStateEvent) => states.push(event.state);
  window.addEventListener("popstate", onPop);
  return {
    states,
    stop: () => window.removeEventListener("popstate", onPop),
  };
}

describe("useCabinetAuth — browser-history rules (#651)", () => {
  beforeEach(() => {
    // Each case starts on a fresh null-state entry, so the one-step traversals
    // inside the case stay within its own entries.
    window.history.pushState(null, "", "/cabinet-auth-history");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Renders the hook and drives it to the auth step (a fresh marker entry). */
  async function renderAtAuthStep() {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+7 999 123-45-67");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
  }

  it("R1: a valid submit pushes a marker entry onto history", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    const lengthBefore = window.history.length;
    act(() => {
      result.current.setPhone("+7 999 123-45-67");
    });
    act(() => {
      result.current.submitPhone();
    });
    expect(result.current.step).toBe("auth");
    expect(historyHasMarker()).toBe(true);
    expect(window.history.length).toBe(lengthBefore + 1);
  });

  it("R2 Back: history.back() at the auth step returns to the phone form without a call", async () => {
    const pops = collectPopstates();
    try {
      await renderAtAuthStep();
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => expect(result.current.step).toBe("login"));
      expect(result.current.phoneError).toBeNull();
      expect(result.current.otp.stage).toBe("idle");
      expect(result.current.otp.error).toBeNull();
      expect(mockedRequestOtpCode).not.toHaveBeenCalled();
    } finally {
      pops.stop();
    }
  });

  it("R2 Forward: coming «Вперёд» onto the marker entry keeps login and extinguishes the marker", async () => {
    const pops = collectPopstates();
    try {
      await renderAtAuthStep();
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => expect(result.current.step).toBe("login"));
      await act(async () => {
        window.history.forward();
      });
      await waitFor(() => expect(pops.states.length).toBe(2));
      expect(result.current.step).toBe("login");
      expect(window.history.state).toBeNull();
    } finally {
      pops.stop();
    }
  });

  it("R5 F5: a leftover marker is extinguished on mount without a call", async () => {
    window.history.pushState({ memoCabinetAuthStep: true }, "");
    renderCabinetAuth();
    await settleAnonymous();
    expect(result.current.step).toBe("login");
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
    expect(window.history.state).toBeNull();
  });

  it("R3: auth confirmed on the marker entry — the entry is absorbed, refresh lands strictly after popstate, no duplicates", async () => {
    const pops = collectPopstates();
    try {
      await renderAtAuthStep();
      const callsBefore = mockedGetMyClient.mock.calls.length;
      act(() => {
        result.current.handleAuthConfirmed();
      });
      // Deferred: no refresh before the history traversal completes.
      expect(mockedGetMyClient.mock.calls.length).toBe(callsBefore);
      await waitFor(() => expect(pops.states.length).toBeGreaterThanOrEqual(1));
      // The marker entry was consumed: we sit on the pre-marker entry.
      expect(historyHasMarker()).toBe(false);
      await waitFor(() =>
        expect(mockedGetMyClient.mock.calls.length).toBeGreaterThan(callsBefore),
      );
      expect(result.current.step).toBe("auth");
      const callsAfterRefresh = mockedGetMyClient.mock.calls.length;
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      });
      expect(mockedGetMyClient.mock.calls.length).toBe(callsAfterRefresh);
    } finally {
      pops.stop();
    }
  });

  it("R3 fallback: refresh fires after ~1000ms when popstate never arrives", async () => {
    await renderAtAuthStep();
    // jsdom 29 dispatches popstate through its internal EventTarget path, so
    // suppressing it via window.dispatchEvent is impossible; instead stub the
    // traversal itself — back() that never completes never fires popstate.
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const callsBefore = mockedGetMyClient.mock.calls.length;
    act(() => {
      result.current.handleAuthConfirmed();
    });
    expect(mockedGetMyClient.mock.calls.length).toBe(callsBefore);
    vi.advanceTimersByTime(999);
    expect(mockedGetMyClient.mock.calls.length).toBe(callsBefore);
    vi.advanceTimersByTime(1);
    expect(mockedGetMyClient.mock.calls.length).toBe(callsBefore + 1);
  });

  it("R3 without a marker: auth confirmed refreshes immediately", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    const callsBefore = mockedGetMyClient.mock.calls.length;
    act(() => {
      result.current.handleAuthConfirmed();
    });
    await waitFor(() =>
      expect(mockedGetMyClient.mock.calls.length).toBe(callsBefore + 1),
    );
  });

  it("R4: backToPhone at the marker entry consumes it via history.back()", async () => {
    const pops = collectPopstates();
    try {
      await renderAtAuthStep();
      act(() => {
        result.current.backToPhone();
      });
      expect(result.current.step).toBe("login");
      await waitFor(() => expect(pops.states.length).toBeGreaterThanOrEqual(1));
      expect(historyHasMarker()).toBe(false);
    } finally {
      pops.stop();
    }
  });

  it("a foreign popstate at the login step changes nothing", async () => {
    renderCabinetAuth();
    await settleAnonymous();
    act(() => {
      result.current.setPhone("+7 999 123-45-67");
    });
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(result.current.step).toBe("login");
    expect(result.current.phone).toBe("+7 999 123-45-67");
    expect(result.current.phoneError).toBeNull();
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
  });
});
