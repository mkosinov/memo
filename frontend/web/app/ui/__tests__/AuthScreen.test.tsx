import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { Mock } from "vitest";

// ── Mock the client-branch API (#593/#651): registry, callcheck, OTP ────────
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
    getAuthMethods: vi.fn(),
    initiateCallAuth: vi.fn(),
    callAuthStatus: vi.fn(),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
  };
});

import {
  getAuthMethods,
  initiateCallAuth,
  callAuthStatus,
  requestOtpCode,
  ApiError,
} from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";
import { useOtpLogin } from "../../hooks/useOtpLogin";
import { AuthScreen, toScreenPhase } from "../AuthScreen";

const mockedGetAuthMethods = getAuthMethods as unknown as Mock;
const mockedInitiate = initiateCallAuth as unknown as Mock;
const mockedStatus = callAuthStatus as unknown as Mock;
const mockedRequestOtpCode = requestOtpCode as unknown as Mock;

const PHONE = "+79991234567";

function initiateResponse(handle = "handle-1") {
  return {
    handle,
    call: {
      phone: "+79995552255",
      pretty: "+7 999 555-22-55",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    },
  };
}

/** A pending initiate: the screen stays in the launching skeleton until the
 * test resolves it manually. */
let resolvePendingInitiate: ((value: unknown) => void) | null = null;

function pendingInitiate(): Promise<unknown> {
  return new Promise((resolve) => {
    resolvePendingInitiate = resolve;
  });
}

/** Wires the real useOtpLogin into the screen (the parents' pattern). */
function Harness(props: Partial<React.ComponentProps<typeof AuthScreen>>) {
  const otp = useOtpLogin();
  return (
    <AuthScreen
      phone={props.phone ?? PHONE}
      otp={otp}
      onSmsVerify={props.onSmsVerify ?? vi.fn()}
      onCallConfirmed={props.onCallConfirmed ?? vi.fn()}
      onBack={props.onBack ?? vi.fn()}
      backButton={props.backButton}
      initialMethod={props.initialMethod}
    />
  );
}

function renderScreen(props: Partial<React.ComponentProps<typeof AuthScreen>> = {}) {
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      <Harness {...props} />
    </Wrapper>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resolvePendingInitiate = null;
  // Dev-like registry: both methods on.
  mockedGetAuthMethods.mockResolvedValue([
    { id: "sms_otp", available: true },
    { id: "call", available: true },
  ]);
  mockedInitiate.mockResolvedValue(initiateResponse());
  mockedStatus.mockResolvedValue({ status: "waiting" });
  mockedRequestOtpCode.mockResolvedValue({});
});

describe("AuthScreen — форма записи (initialMethod null): пикер + нижняя полоса", () => {
  it("renders the picker from the registry; the contact entry is «Связаться с нами»", async () => {
    renderScreen();

    await screen.findByTestId("auth-method-picker");
    expect(
      screen.getByRole("button", { name: /Подтвердить звонком/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Код по SMS/i })).toBeInTheDocument();
    const toggle = screen.getByTestId("contact-toggle");
    expect(toggle).toHaveTextContent("Связаться с нами");
  });

  it("«Связаться с нами» reveals the contact block — four channel icons", async () => {
    renderScreen();

    fireEvent.click(await screen.findByTestId("contact-toggle"));
    const panel = await screen.findByTestId("contact-channels");
    expect(panel).toBeInTheDocument();
    expect(within(panel).getAllByRole("link")).toHaveLength(4);
  });

  it("empty registry → «Вход временно недоступен» + «Связаться с нами», no method buttons", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: false },
      { id: "call", available: false },
    ]);
    renderScreen();

    await screen.findByText("Вход временно недоступен");
    expect(
      screen.queryByRole("button", { name: /Подтвердить звонком/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Код по SMS/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("contact-toggle")).toHaveTextContent(
      "Связаться с нами",
    );
  });

  it("hides the call button when the registry marks it unavailable", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: true },
      { id: "call", available: false },
    ]);
    renderScreen();

    // #777: a single available method skips the chooser entirely — the
    // unreachable call button cannot render because the picker never lands
    await screen.findByText("Отправить код");
    expect(
      screen.queryByRole("button", { name: /Подтвердить звонком/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Отправить код/i })).toBeInTheDocument();
  });

  it("«Подтвердить звонком» initiates with the canonical phone and shows the call screen", async () => {
    renderScreen({ phone: "+7 (999) 123-45-67" });

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("auth-call-screen");

    expect(mockedInitiate).toHaveBeenCalledWith("+79991234567");
    const number = screen.getByTestId("auth-call-number");
    expect(number).toHaveAttribute("href", "tel:+79995552255");
    expect(number).toHaveTextContent("+7 999 555-22-55");
  });

  it("fires onCallConfirmed exactly once when the poll confirms", async () => {
    const onCallConfirmed = vi.fn();
    mockedStatus.mockResolvedValue({ status: "confirmed" });
    renderScreen({ onCallConfirmed });

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await waitFor(() => expect(onCallConfirmed).toHaveBeenCalledTimes(1));
  });

  it("the call screen's back arrow (default backButton) calls onBack", async () => {
    const onBack = vi.fn();
    renderScreen({ onBack });

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("auth-call-screen");

    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe("AuthScreen — провал initiate (рев.9: рамка с ошибкой + «Обновить», без пикера)", () => {
  it("503 → the call frame with the step-local error and «Обновить»; the picker is gone", async () => {
    mockedInitiate.mockRejectedValue(
      new ApiError(
        503,
        "notification transport unavailable",
        "NOTIFICATION_TRANSPORT_UNAVAILABLE",
      ),
    );
    renderScreen();

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );

    const errorBlock = await screen.findByTestId("otp-step-error");
    expect(errorBlock).toHaveAttribute("role", "alert");
    expect(errorBlock).toHaveTextContent("Вход временно недоступен");
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-call-refresh")).toHaveTextContent("Обновить");
  });

  it("«Обновить» re-initiates with the same number; success → the call screen", async () => {
    mockedInitiate
      .mockRejectedValueOnce(
        new ApiError(503, "notification transport unavailable"),
      )
      .mockResolvedValueOnce(initiateResponse());
    renderScreen();

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("otp-step-error");

    fireEvent.click(screen.getByTestId("auth-call-refresh"));
    await screen.findByTestId("auth-call-screen");
    expect(mockedInitiate).toHaveBeenCalledTimes(2);
    expect(mockedInitiate).toHaveBeenLastCalledWith(PHONE);
    expect(screen.queryByTestId("otp-step-error")).not.toBeInTheDocument();
  });
});

describe("AuthScreen — 404 на опросе → invalid → «Обновить»", () => {
  it("404 poll → the dead screen's exact button set («Обновить», no picker routes)", async () => {
    mockedStatus.mockRejectedValue(new ApiError(404, "Not Found"));
    renderScreen();

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("auth-call-screen");

    const refresh = await screen.findByRole("button", { name: "Обновить" });
    expect(refresh).toHaveAttribute("data-testid", "auth-call-refresh");
    await screen.findByText(/Проверка недействительна/);
    // rev.9: the exhaustive button set of the dead frame — the header arrow
    // and «Обновить»; #778 removed the bottom-bar contact toggle from the
    // call view (the channels block is visible links, not buttons). Any
    // reintroduced picker route or toggle breaks the exact list.
    expect(
      screen
        .queryAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim()),
    ).toEqual(["Назад", "Обновить"]);
    expect(screen.getByTestId("contact-channels")).toBeInTheDocument();
  });

  it("while «Обновить» is in flight from a dead phase — the message stays, the button is disabled", async () => {
    mockedStatus.mockRejectedValue(new ApiError(404, "Not Found"));
    mockedInitiate
      .mockResolvedValueOnce(initiateResponse())
      .mockImplementationOnce(pendingInitiate);
    renderScreen();

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("auth-call-screen");
    await screen.findByText(/Проверка недействительна/);

    fireEvent.click(screen.getByTestId("auth-call-refresh"));

    // The retry initiate is still pending: the screen remembers the last
    // dead phase (invalid) — same message, disabled button.
    expect(screen.getByText(/Проверка недействительна/)).toBeInTheDocument();
    expect(screen.getByTestId("auth-call-refresh")).toBeDisabled();
  });
});

describe("AuthScreen — initialMethod=\"call\" (кабинет, рев.9: одна кнопка)", () => {
  it("no picker frame at all: the launching skeleton renders while the initiate is pending, then the call screen", async () => {
    mockedInitiate.mockImplementation(pendingInitiate);
    renderScreen({ initialMethod: "call" });

    // First synchronous render: no picker even for a frame.
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-call-launching")).toHaveTextContent(
      "Запускаем звонок…",
    );
    expect(mockedInitiate).toHaveBeenCalledTimes(1);

    resolvePendingInitiate?.(initiateResponse());
    await screen.findByTestId("auth-call-screen");
    expect(
      screen.queryByTestId("auth-call-launching"),
    ).not.toBeInTheDocument();
  });

  it("backButton={false}: no «Назад» arrow in the skeleton nor on the call screen; the bar's «← Вернуться к вводу телефона» calls onBack", async () => {
    mockedInitiate.mockImplementation(pendingInitiate);
    const onBack = vi.fn();
    renderScreen({ initialMethod: "call", backButton: false, onBack });

    // Skeleton frame.
    expect(screen.getByTestId("auth-call-launching")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Назад" }),
    ).not.toBeInTheDocument();
    const backToPhone = screen.getByTestId("auth-back-to-phone");
    expect(backToPhone).toHaveTextContent("← Вернуться к вводу телефона");

    resolvePendingInitiate?.(initiateResponse());
    await screen.findByTestId("auth-call-screen");

    // Call screen frame.
    expect(
      screen.queryByRole("button", { name: "Назад" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-back-to-phone")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("auth-back-to-phone"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("default backButton: the arrow is present, the bar's «← Вернуться к вводу телефона» is not", async () => {
    mockedInitiate.mockImplementation(pendingInitiate);
    renderScreen({ initialMethod: "call" });

    expect(screen.getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(screen.queryByTestId("auth-back-to-phone")).not.toBeInTheDocument();
    // #778: the call view carries the channels block outright, no disclosure
    expect(screen.getByTestId("contact-channels")).toBeInTheDocument();
    expect(screen.queryByTestId("contact-toggle")).not.toBeInTheDocument();
  });
});

describe("single available method skips the chooser (#777)", () => {
  it("sms only → straight to the code entry, the picker never lands", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: true },
      { id: "call", available: false },
    ]);
    renderScreen();

    await screen.findByText("Отправить код");
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
  });

  it("call only → the call initiates at once, no chooser", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: false },
      { id: "call", available: true },
    ]);
    renderScreen();

    // the resolved initiate lands on the live call frame (the launching
    // skeleton is a transient in between)
    await screen.findByTestId("auth-call-screen");
    expect(mockedInitiate).toHaveBeenCalledWith(PHONE);
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
  });

  it("two available methods keep the chooser", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: true },
      { id: "call", available: true },
    ]);
    renderScreen();

    await screen.findByTestId("auth-method-picker");
    expect(screen.getByText("Выберите, как подтвердить телефон")).toBeInTheDocument();
  });
});

describe("call view shows the channels block outright (#778)", () => {
  it("«Всегда на связи» is visible, the disclosure trigger is gone", async () => {
    mockedInitiate.mockImplementation(pendingInitiate);
    renderScreen({ initialMethod: "call" });

    await screen.findByTestId("auth-call-launching");
    expect(screen.getByText("Всегда на связи:")).toBeInTheDocument();
    expect(screen.getByTestId("contact-channels")).toBeInTheDocument();
    expect(screen.queryByTestId("contact-toggle")).not.toBeInTheDocument();
  });
});

describe("toScreenPhase — hook phase → screen phase (рев.9)", () => {
  it("passes the terminal dead ends through", () => {
    expect(toScreenPhase("expired")).toBe("expired");
    expect(toScreenPhase("invalid")).toBe("invalid");
  });

  it("maps a retry-initiate in flight onto the LAST dead view", () => {
    // Default: expired.
    expect(toScreenPhase("initiating")).toBe("expired");
    // The screen remembered the invalid dead end.
    expect(toScreenPhase("initiating", "invalid")).toBe("invalid");
    expect(toScreenPhase("initiating", "expired")).toBe("expired");
  });

  it("renders the live screen for calling AND confirmed (the last frame before the parent continues)", () => {
    expect(toScreenPhase("calling")).toBe("calling");
    expect(toScreenPhase("confirmed")).toBe("calling");
    expect(toScreenPhase("idle")).toBe("calling");
  });
});

describe("AuthScreen — ветка SMS (#593: остаётся рабочей)", () => {
  it("«Код по SMS» opens the code step; request → input → verify rises to onSmsVerify", async () => {
    const onSmsVerify = vi.fn();
    renderScreen({ onSmsVerify });

    fireEvent.click(await screen.findByRole("button", { name: /Код по SMS/i }));
    expect(
      await screen.findByRole("button", { name: /Отправить код/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    await waitFor(() => expect(mockedRequestOtpCode).toHaveBeenCalledWith(PHONE));

    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    await waitFor(() => expect(onSmsVerify).toHaveBeenCalledWith("123456"));
  });

  it("the SMS branch's back arrow returns to the picker (Другой способ)", async () => {
    renderScreen();

    fireEvent.click(await screen.findByRole("button", { name: /Код по SMS/i }));
    await screen.findByRole("button", { name: /Отправить код/i });

    fireEvent.click(screen.getByRole("button", { name: /назад/i }));
    await screen.findByTestId("auth-method-picker");
  });
});

describe("AuthScreen — выход", () => {
  it("the picker's back arrow calls onBack (to the booking form / phone form)", async () => {
    const onBack = vi.fn();
    renderScreen({ onBack });

    fireEvent.click(await screen.findByRole("button", { name: /назад/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
