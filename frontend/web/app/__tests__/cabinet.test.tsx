import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  within,
  waitFor,
  act,
} from "@testing-library/react";
import type { Mock } from "vitest";

// ── Mock the client-branch API (#499/#593): the cabinet detects the session
// on open and logs out via /auth/logout — keep these tests hermetic
// (anonymous by default). The call wire feeds the shared auth screen; the
// registry mock stays because AuthScreen still queries it (rev.9: the
// cabinet form itself never reads the registry — B1, unconditional button).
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
    createMyRecord: vi.fn(),
    logout: vi.fn(),
    getAuthMethods: vi.fn(),
    initiateCallAuth: vi.fn(),
    callAuthStatus: vi.fn(),
  };
});

// /cabinet redirects an authenticated client to /cabinet/records (#513
// Task 7) — the redirect rides the Next router.
const mocks = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ ...mocks }),
}));

import CabinetPage from "../cabinet/page";
import {
  getMyClient,
  requestOtpCode,
  verifyOtpCode,
  getAuthMethods,
  initiateCallAuth,
  callAuthStatus,
  ApiError,
} from "@memo/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const mockedGetMyClient = getMyClient as unknown as Mock;
const mockedRequestOtpCode = requestOtpCode as unknown as Mock;
const mockedVerifyOtpCode = verifyOtpCode as unknown as Mock;
const mockedGetAuthMethods = getAuthMethods as unknown as Mock;
const mockedInitiateCallAuth = initiateCallAuth as unknown as Mock;
const mockedCallAuthStatus = callAuthStatus as unknown as Mock;

const PHONE = "+79991234567";

// A file-local client (not the shared fixture) — cleared between tests so
// the auth screen's registry/status queries never see a previous case's
// cached response.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function QueryWrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  mockedGetMyClient.mockRejectedValue(new ApiError(401, "unauthorized"));
  // Dev-like registry (#593): both methods available. The form never reads
  // it (rev.9: one unconditional button) — only the auth screen queries.
  mockedGetAuthMethods.mockResolvedValue([
    { id: "sms_otp", available: true },
    { id: "call", available: true },
  ]);
  mockedInitiateCallAuth.mockResolvedValue({
    handle: "handle-1",
    call: {
      phone: "+79995552255",
      pretty: "+7 999 555-22-55",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    },
  });
  mockedCallAuthStatus.mockResolvedValue({ status: "waiting" });
});

function renderCabinet() {
  return render(
    <QueryWrapper>
      <CabinetPage />
    </QueryWrapper>,
  );
}

/** Types a raw value into the masked phone input. */
function typePhone(raw: string) {
  fireEvent.change(screen.getByTestId("cabinet-phone-input"), {
    target: { value: raw },
  });
}

// ── Anonymous: the one-button phone form (spec rev.9 #651; the unified
// field #649 — the package PhoneField with the «+7 ⌄» selector, the honest
// national placeholder and the field-owned error line). ──────────────────

describe("Cabinet page — anonymous: the one-button phone form (rev.9)", () => {
  it("renders the unified field: «+7 ⌄» selector, honest placeholder, «Подтвердить звонком» — no «Войти», no method picker", async () => {
    renderCabinet();
    const input = await screen.findByTestId("cabinet-phone-input");
    // The unified field canon (#649, machine-checked VC line): the honest
    // national placeholder next to the «+7 ⌄» selector (RU default).
    expect(input).toHaveAttribute("placeholder", "999 123-45-67");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");
    expect(screen.getByText("Номер телефона")).toBeInTheDocument();

    const submit = screen.getByTestId("cabinet-phone-submit");
    expect(submit).toHaveTextContent("Подтвердить звонком");

    // Rev.9: one button — the «Войти» submit and the method picker are gone.
    expect(screen.queryByRole("button", { name: "Войти" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
  });

  it("echoes «89991234567» as «8 (999) 123-45-67» (the field's AsYouType trunk echo)", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("89991234567");
    expect(screen.getByTestId("cabinet-phone-input")).toHaveValue(
      "8 (999) 123-45-67",
    );
  });

  it("a «+79991234567» input parses international and shows the national grouping", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("+79991234567");
    // The «+»-string re-binds the selector (RU) and shows the honest
    // national grouping — the «+7 » prefix now lives in the selector.
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");
    expect(screen.getByTestId("cabinet-phone-input")).toHaveValue("999 123-45-67");
  });

  it("an overlong number never validates: no cap echo, the submit is refused with the format error", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    // 13 digits — outside the package's strict completeness (the old RU mask
    // capped the display at 10 digits and silently «fixed» it; the unified
    // field keeps the digits and refuses).
    typePhone("8999123456789");
    expect(screen.getByTestId("cabinet-phone-input")).toHaveValue(
      "8999123456789",
    );
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    // The call never launches — strict completeness refuses the submit.
    expect(screen.queryByTestId("auth-call-launching")).not.toBeInTheDocument();
    expect(screen.getByTestId("cabinet-phone-error")).toHaveTextContent(
      "Некорректный номер — введите его в формате +7 999 123-45-67",
    );
  });

  it("an empty submit shows «Введите номер телефона» and marks the field aria-invalid", async () => {
    renderCabinet();
    const input = await screen.findByTestId("cabinet-phone-input");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    const error = screen.getByTestId("cabinet-phone-error");
    expect(error).toHaveTextContent("Введите номер телефона");
    expect(error).toHaveAttribute("id", "cabinet-phone-error");
    expect(error).toHaveAttribute("role", "alert");
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("an invalid phone shows the format hint on submit", async () => {
    renderCabinet();
    const input = await screen.findByTestId("cabinet-phone-input");
    typePhone("8 999");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    expect(screen.getByTestId("cabinet-phone-error")).toHaveTextContent(
      "Некорректный номер — введите его в формате +7 999 123-45-67",
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("the error lives until a valid input arrives: incomplete typing keeps it (the format hint replaces the empty one)", async () => {
    renderCabinet();
    const input = await screen.findByTestId("cabinet-phone-input");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit")); // empty → «Введите номер телефона»
    expect(screen.getByTestId("cabinet-phone-error")).toHaveTextContent(
      "Введите номер телефона",
    );

    // The «submitted» flag is never reset: typing an INCOMPLETE number keeps
    // the error line alive (the filled-invalid text takes over).
    typePhone("8");
    expect(screen.getByTestId("cabinet-phone-error")).toHaveTextContent(
      "Некорректный номер — введите его в формате +7 999 123-45-67",
    );
    expect(input).toHaveAttribute("aria-invalid", "true");

    // A complete number is the only thing that clears it.
    typePhone("89991234567");
    expect(screen.getByTestId("cabinet-phone-error")).toHaveTextContent("");
    expect(input).toHaveAttribute("aria-invalid", "false");
  });

  it("does not render the logged-in phone block", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    expect(screen.queryByTestId("cabinet-phone")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /выйти/i })).not.toBeInTheDocument();
  });

  it("does not redirect an anonymous visitor", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});

// ── Login by call (US-2, rev.9): submit → the call wire → the call screen.
// jsdom traverses history asynchronously (the auth step pushes a marker
// entry the browser Back consumes), so each case starts on a fresh
// null-state entry and traversals are awaited via act + waitFor. ──

describe("Cabinet page — вход звонком (US-2, rev.9)", () => {
  beforeEach(() => {
    window.history.pushState(null, "", "/cabinet-us2");
  });

  it("a valid submit with «8 …» launches the call: the skeleton holds until initiate resolves, then the call screen; the wire is «+79991234567» via initiateCallAuth only", async () => {
    let resolveInitiate!: (value: unknown) => void;
    mockedInitiateCallAuth.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitiate = resolve;
        }),
    );

    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("8 999 123-45-67");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    // The launching skeleton («Запускаем звонок…») covers the whole flight.
    expect(await screen.findByTestId("auth-call-launching")).toBeInTheDocument();

    // The wire: the CALL endpoint, canonical number, nothing else — a stale
    // sms method would have gone through requestOtpCode instead.
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(1);
    expect(mockedInitiateCallAuth).toHaveBeenCalledWith(PHONE);
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();

    resolveInitiate({
      handle: "handle-1",
      call: {
        phone: "+79995552255",
        pretty: "+7 999 555-22-55",
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      },
    });
    await screen.findByTestId("auth-call-screen");
  });

  it("submit → call screen → poll confirmed → redirect to /cabinet/records", async () => {
    mockedCallAuthStatus.mockResolvedValue({ status: "confirmed" });
    mockedGetMyClient
      .mockRejectedValueOnce(new ApiError(401, "unauthorized")) // initial check
      .mockResolvedValue({ phone: PHONE, name: "Мария" }); // post-confirm refresh

    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("89991234567");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    const callScreen = await screen.findByTestId("auth-call-screen");
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(1);
    expect(mockedInitiateCallAuth).toHaveBeenCalledWith(PHONE);
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
    expect(
      within(callScreen).getByTestId("auth-call-number"),
    ).toHaveAttribute("href", "tel:+79995552255");

    // confirmed sets the session cookie → refresh → the cabinet redirect.
    await screen.findByTestId("cabinet-checking");
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/cabinet/records"),
    );
    expect(mockedVerifyOtpCode).not.toHaveBeenCalled();
  });

  it("US-4: «Беларусь» in the selector — the wire carries the canonical «+375…»", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");

    // The country is chosen in the selector (the click-open popover list),
    // then the BY national digits go into the remainder.
    fireEvent.click(screen.getByTestId("phone-country-select"));
    fireEvent.click(screen.getByTestId("phone-country-select-option-BY"));
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+375");
    typePhone("291234567");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));

    expect(await screen.findByTestId("auth-call-screen")).toBeInTheDocument();
    // The wire: canonical E.164 of the chosen dictionary country —
    // `phoneCompact` lifted from the field, the call-auth canonicalization
    // keeps it (BY is in the package dictionary).
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(1);
    expect(mockedInitiateCallAuth).toHaveBeenCalledWith("+375291234567");
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
  });

  it("«Назад» from the call screen (popstate) returns to the phone form and never re-calls", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("8 999 123-45-67");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));
    await screen.findByTestId("auth-call-screen");
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.history.back();
    });
    await waitFor(() =>
      expect(screen.getByTestId("cabinet-phone-input")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("auth-call-screen")).not.toBeInTheDocument();
    // A restored-from-history entry never re-triggers the call.
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(1);
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
  });

  it("«Связаться с нами» opens the static contacts panel (rev.9: no message, no copying)", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("8 999 123-45-67");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));
    await screen.findByTestId("auth-call-screen");

    fireEvent.click(await screen.findByTestId("auth-contact-toggle"));
    const panel = await screen.findByTestId("auth-contact-channels");
    expect(
      within(panel).getByRole("link", { name: "+7 999 630 09 00" }),
    ).toHaveAttribute("href", "tel:+79996300900");
    expect(within(panel).getByRole("link", { name: "Max" })).toHaveAttribute(
      "href",
      "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
    );
    expect(within(panel).getByRole("link", { name: "Max" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    expect(
      within(panel).getByRole("link", { name: "Telegram" }),
    ).toHaveAttribute("href", "https://t.me/colourmountains");
    expect(
      within(panel).getByRole("link", { name: "Telegram" }),
    ).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByText(/скопировать/i)).not.toBeInTheDocument();
  });
});

// ── Logged in: /cabinet is a redirect to the records section ────

describe("Cabinet page — logged in (redirect)", () => {
  it("redirects an authenticated client to /cabinet/records without rendering the section shell", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: PHONE, name: "Мария" });
    renderCabinet();

    await screen.findByTestId("cabinet-checking");
    expect(mocks.replace).toHaveBeenCalledWith("/cabinet/records");
    // The section shell (phone block, nav) lives on /cabinet/records —
    // /cabinet itself stays a pure redirect frame.
    expect(screen.queryByTestId("cabinet-phone")).not.toBeInTheDocument();
  });
});
