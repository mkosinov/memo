import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import type { Mock } from "vitest";
import type { ActivityView } from "../../lib/model/view/activity";
import { BookingActivityOverlay } from "../BookingActivityOverlay";

// ── Mock the client-branch API (#499/#593): session detection, OTP,
// method registry, callcheck, booking ───────────────────────────────────────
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
    updateMyClient: vi.fn(),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
    createMyRecord: vi.fn(),
    getAuthMethods: vi.fn(),
    initiateCallAuth: vi.fn(),
    callAuthStatus: vi.fn(),
  };
});

import {
  getMyClient,
  updateMyClient,
  requestOtpCode,
  verifyOtpCode,
  createMyRecord,
  getAuthMethods,
  initiateCallAuth,
  callAuthStatus,
  ApiError,
} from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";

const mockedGetMyClient = getMyClient as unknown as Mock;
const mockedUpdateMyClient = updateMyClient as unknown as Mock;
const mockedRequestOtpCode = requestOtpCode as unknown as Mock;
const mockedVerifyOtpCode = verifyOtpCode as unknown as Mock;
const mockedCreateMyRecord = createMyRecord as unknown as Mock;
const mockedGetAuthMethods = getAuthMethods as unknown as Mock;
const mockedInitiateCallAuth = initiateCallAuth as unknown as Mock;
const mockedCallAuthStatus = callAuthStatus as unknown as Mock;

const createdResponse = {
  id: "rec-1",
  activity_id: "act-1",
  start: "2026-05-20T14:00:00",
  comment: null,
  visits: [{ name: null, age: null, tariff_id: "tariff-adult", price: 1500 }],
};

const mockActivity: ActivityView = {
  id: "act-1",
  serviceId: "service-1",
  title: "Тестовое мероприятие",
  imageUrl: "/test-image.jpg",
  category: "вместе",
  time: "14:00 – 16:00",
  duration: "2 ч",
  guestsCount: 8,
  material: "Акрил",
  size: "30×40 см",
  priceMin: 1000,
  priceMax: 1500,
  teacherName: "Анна",
  date: "2026-05-20",
  dateFormatted: "20 мая",
  priceFormatted: "1 000 – 1 500 ₽",
  categoryColor: "#5B8C7A",
  location: { id: "loc-1", title: "Парк Горького", address: "ул. Тестовая, 1" },
  tariffs: [
    { id: "tariff-adult", title: "Взрослый", description: "Разовое посещение группы", price: 1500 },
    { id: "tariff-kid", title: "Детский (5–11 лет)", price: 1050 },
  ],
};

const mockActivityNoTariffs: ActivityView = {
  ...mockActivity,
  id: "act-2",
  tariffs: [],
};

function renderOverlay(props: Partial<React.ComponentProps<typeof BookingActivityOverlay>> = {}) {
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      <BookingActivityOverlay
        isOpen={props.isOpen ?? true}
        onClose={props.onClose ?? vi.fn()}
        activityId={props.activityId ?? "act-1"}
        activities={props.activities ?? [mockActivity, mockActivityNoTariffs]}
        tariffsStatus={props.tariffsStatus}
      />
    </Wrapper>,
  );
}

/** Click the "+" button inside a tariff counter identified by its data-testid. */
function increaseTariffSeats(testId: string, times = 1) {
  const counter = screen.getByTestId(testId);
  const plus = within(counter).getByRole("button", { name: /increase/i });
  for (let i = 0; i < times; i += 1) fireEvent.click(plus);
}

beforeEach(() => {
  mockedGetMyClient.mockReset();
  mockedUpdateMyClient.mockReset();
  mockedRequestOtpCode.mockReset();
  mockedVerifyOtpCode.mockReset();
  mockedCreateMyRecord.mockReset();
  mockedGetAuthMethods.mockReset();
  mockedInitiateCallAuth.mockReset();
  mockedCallAuthStatus.mockReset();
  // Default: no client session — the auth step path.
  mockedGetMyClient.mockRejectedValue(new ApiError(401, "unauthorized"));
  // Default: the name save succeeds (#759) — it echoes the PUT's answer.
  mockedUpdateMyClient.mockResolvedValue({ phone: "+79991234567", name: "Иван" });
  mockedRequestOtpCode.mockResolvedValue({});
  mockedVerifyOtpCode.mockResolvedValue({ phone: "+79991234567", name: null });
  mockedCreateMyRecord.mockResolvedValue(createdResponse);
  // Default registry: dev-like, both methods available (#593).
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

/** Fill a valid contact form; pass phone=null to skip the session-owned field. */
function fillContactForm(name = "Иван", phone: string | null = "+79991234567") {
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: name } });
  if (phone !== null) {
    fireEvent.change(screen.getByLabelText("Телефон"), { target: { value: phone } });
  }
}

/** Wait for the session check to settle, then click «Записаться». */
async function clickSubmit() {
  const submitBtn = await screen.findByRole("button", { name: /Записаться/i });
  await waitFor(() => expect(submitBtn).not.toBeDisabled());
  fireEvent.click(submitBtn);
  return submitBtn;
}

/** The auth step (#593) opens on the method picker — pick the SMS branch. */
async function chooseSmsMethod() {
  fireEvent.click(
    await screen.findByRole("button", { name: /Код по SMS/i }),
  );
  return screen.findByRole("button", { name: /Отправить код/i });
}

describe("BookingActivityOverlay — real tariffs (US-1)", () => {
  it("renders one counter per tariff with tariff-counter-{id} testid and price next to it", () => {
    renderOverlay();

    const adult = screen.getByTestId("tariff-counter-tariff-adult");
    expect(adult).toHaveTextContent("Взрослый");
    expect(adult).toHaveTextContent("1 500 ₽");

    const kid = screen.getByTestId("tariff-counter-tariff-kid");
    expect(kid).toHaveTextContent("Детский (5–11 лет)");
    expect(kid).toHaveTextContent("1 050 ₽");
  });

  it("tariff row: pill stepper on the left, title in the middle, line sum on the right (07.12/09.12)", () => {
    renderOverlay();

    const adult = screen.getByTestId("tariff-counter-tariff-adult");
    // Степпер «− значение +» — первый блок строки.
    const stepper = adult.firstElementChild as HTMLElement;
    expect(within(stepper).getByRole("button", { name: /decrease/i })).toBeInTheDocument();
    expect(within(stepper).getByRole("button", { name: /increase/i })).toBeInTheDocument();
    // Название и описание — в центре; крайний правый блок — сумма по этой
    // строке (0 мест → «0 ₽») и мелко цена за человека (toLocaleString даёт
    // неразрывные пробелы — сравнение через \s).
    expect(adult).toHaveTextContent("Разовое посещение группы");
    const right = adult.lastElementChild as HTMLElement;
    expect(right.textContent).toMatch(/0\s₽/);
    expect(right.textContent).toMatch(/1\s500\s₽\s\/\sчел\./);
    // У тарифа без описания строки описания нет.
    const kid = screen.getByTestId("tariff-counter-tariff-kid");
    expect(kid).toHaveTextContent("1 050 ₽ / чел.");
  });

  it("line sum follows the counter: 2 adults → 3 000 ₽ on the row (07.12.2026)", () => {
    renderOverlay();
    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    const adult = screen.getByTestId("tariff-counter-tariff-adult");
    const right = adult.lastElementChild as HTMLElement;
    expect(right.textContent).toMatch(/3\s000\s₽/);
  });

  it("shows the «Укажите количество мест:» heading above the tariff counters", () => {
    renderOverlay();
    expect(screen.getByText("Укажите количество мест:")).toBeInTheDocument();
  });

  it("shows no seats heading for the tariff-free single counter", () => {
    renderOverlay({ activityId: "act-2" });
    expect(screen.queryByText("Укажите количество мест:")).not.toBeInTheDocument();
    expect(screen.getByText("Места")).toBeInTheDocument();
  });

  it("computes the total from real tariff prices", () => {
    renderOverlay();

    expect(screen.getByText(/Итого:/)).toHaveTextContent("Итого: 0 ₽");

    // 2 adults (1500) + 1 kid (1050) = 4050
    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    expect(screen.getByText(/Итого:/)).toHaveTextContent("Итого: 4 050 ₽");
  });

  it("renders no «Отправить детали записи в…» block (#679)", () => {
    renderOverlay();

    // #679: the channel select is withdrawn from the render (it had no
    // downstream effect); the state machine stays inert for v1.2.
    expect(screen.queryByLabelText("Отправить детали записи в:")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — tariff-free service (US-2)", () => {
  it("renders a single seats counter and the price hint instead of tariff counters", () => {
    renderOverlay({ activityId: "act-2" });

    expect(screen.getByText("Места")).toBeInTheDocument();
    expect(screen.getByTestId("booking-price-hint")).toHaveTextContent(
      "Стоимость уточняется",
    );
    // No per-tariff counters and no misleading zero total
    expect(screen.queryByTestId(/^tariff-counter-/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Итого:/)).not.toBeInTheDocument();
  });

  it("allows selecting seats on the single counter", () => {
    renderOverlay({ activityId: "act-2" });

    // Single counter → a unique increase button
    const plus = screen.getByRole("button", { name: /increase/i });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(screen.getByText("2")).toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — visitors names table (#698: hidden until v1.2)", () => {
  it("renders NO names toggle and NO visitors table", () => {
    renderOverlay();

    expect(screen.queryByRole("button", { name: /Указать имена посетителей/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("visitors-names-table")).not.toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — tariffs loading/error states", () => {
  it("shows a loading state instead of counters while tariffs load", () => {
    renderOverlay({ tariffsStatus: "loading" });

    expect(screen.getByTestId("booking-tariffs-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("tariff-counter-tariff-adult")).not.toBeInTheDocument();
    expect(screen.queryByText(/Итого:/)).not.toBeInTheDocument();
  });

  it("shows an error state instead of counters when tariffs fail to load", () => {
    renderOverlay({ tariffsStatus: "error" });

    expect(screen.getByTestId("booking-tariffs-error")).toBeInTheDocument();
    expect(screen.queryByTestId("tariff-counter-tariff-adult")).not.toBeInTheDocument();
    expect(screen.queryByText(/Итого:/)).not.toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — form flow", () => {
  it("renders form state when open", () => {
    renderOverlay();

    expect(screen.getByText("Оформление записи")).toBeInTheDocument();
    expect(screen.getByText("Тестовое мероприятие")).toBeInTheDocument();
    // Time is rendered as part of "{dateFormatted}, {time}" line
    expect(screen.getByText(/14:00.*16:00/)).toBeInTheDocument();
    expect(screen.getByText("Парк Горького")).toBeInTheDocument();
  });

  it("disables submit when no participants selected", () => {
    renderOverlay();

    const submitBtn = screen.getByRole("button", { name: /Записаться/i });
    expect(submitBtn).toBeDisabled();
  });

  it("disables submit when form is invalid", () => {
    renderOverlay();

    increaseTariffSeats("tariff-counter-tariff-adult", 1);

    // Form is invalid (name, phone not filled)
    const submitBtn = screen.getByRole("button", { name: /Записаться/i });
    expect(submitBtn).toBeDisabled();
  });

  it("shows the booking-success screen after a 201 (authenticated client)", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: "Анна" });
    renderOverlay();

    // GH #649 Behavioral Delta: the session phone shows FORMATTED in the
    // composite field — the grouped remainder on «+7», never the raw wire.
    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-adult", 1);

    await clickSubmit();

    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
    expect(screen.getByText("Вы записаны!")).toBeInTheDocument();
    expect(screen.getByText("Закрыть")).toBeInTheDocument();
  });

  it("calls onClose when back button clicked", () => {
    const handleClose = vi.fn();
    renderOverlay({ onClose: handleClose });

    const backBtn = screen.getByRole("button", { name: /назад/i });
    fireEvent.click(backBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });
});

describe("BookingActivityOverlay — auth step for anonymous submit (US-1, #593)", () => {
  it("shows the method picker instead of creating a record", async () => {
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    expect(screen.getByText("Подтвердите телефон")).toBeInTheDocument();
    expect(await screen.findByTestId("auth-method-picker")).toBeInTheDocument();
    expect(screen.getByText("+79991234567")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Подтвердить звонком/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Код по SMS/i })).toBeInTheDocument();
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
  });

  it("full anonymous flow: code → verify → automatic re-submission with the exact payload → success", async () => {
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    fireEvent.change(screen.getByLabelText(/Комментарий/i), {
      target: { value: "Нужен стул для ребёнка" },
    });
    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    // #698: the names UI is hidden — every seat stays anonymous.

    await clickSubmit();
    await chooseSmsMethod();

    // Step 1: request the code for the form phone.
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    await waitFor(() =>
      expect(mockedRequestOtpCode).toHaveBeenCalledWith("+79991234567"),
    );

    // Step 2: enter the code and confirm.
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    await waitFor(() =>
      expect(mockedVerifyOtpCode).toHaveBeenCalledWith("+79991234567", "123456"),
    );

    // Step 3: automatic re-submission — no extra click. #698: the names UI
    // is hidden, so every seat goes anonymous (name/age null).
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith({
      activity_id: "act-1",
      phone: "+79991234567",
      comment: "Нужен стул для ребёнка",
      visits: [
        { name: null, age: null, tariff_id: "tariff-adult" },
        { name: null, age: null, tariff_id: "tariff-adult" },
        { name: null, age: null, tariff_id: "tariff-kid" },
      ],
    });

    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("shows the dev-transport code in the step when the API echoes it", async () => {
    mockedRequestOtpCode.mockResolvedValue({ dev_code: "654321" });
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();

    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    expect(await screen.findByText(/654321/)).toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — OTP step errors (US-4)", () => {
  async function openStep() {
    renderOverlay();
    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    await screen.findByTestId("otp-code-input");
  }

  it("keeps a wrong/expired code error inside the step and creates no record", async () => {
    mockedVerifyOtpCode.mockRejectedValue(
      new ApiError(401, "Неверный код", "AUTH_INVALID_OTP"),
    );
    await openStep();

    fireEvent.change(screen.getByTestId("otp-code-input"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    const errorBlock = await screen.findByTestId("otp-step-error");
    expect(errorBlock).toHaveTextContent("Неверный код");
    // The step stays: the input is still there for a corrected code.
    expect(screen.getByTestId("otp-code-input")).toBeInTheDocument();
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
  });

  it("recovers from a wrong code and still auto-submits", async () => {
    mockedVerifyOtpCode
      .mockRejectedValueOnce(new ApiError(401, "Неверный код", "AUTH_INVALID_OTP"))
      .mockResolvedValue({ phone: "+79991234567", name: null });
    await openStep();

    const input = screen.getByTestId("otp-code-input");
    fireEvent.change(input, { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    await screen.findByTestId("otp-step-error");

    fireEvent.change(screen.getByTestId("otp-code-input"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("shows «Вход временно недоступен» when the transport is down (503)", async () => {
    mockedRequestOtpCode.mockRejectedValue(
      new ApiError(503, "notification transport unavailable", "NOTIFICATION_TRANSPORT_UNAVAILABLE"),
    );
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));

    const errorBlock = await screen.findByTestId("otp-step-error");
    expect(errorBlock).toHaveTextContent("Вход временно недоступен");
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
  });
});

describe("BookingActivityOverlay — authenticated client", () => {
  it("prefills the session phone formatted and EDITABLE, with the green check (#771)", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: "Анна" });
    renderOverlay();

    // #771: the #499 lock is revoked — the field shows the session number
    // formatted («+7 ⌄» + «999 000-11-22»), editable, and the untouched
    // value matches the session → the check, not the clear ×.
    const phoneInput = await screen.findByLabelText("Телефон");
    expect(phoneInput).toHaveValue("999 000-11-22");
    expect(phoneInput).not.toHaveAttribute("readonly");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");
    expect(screen.getByTestId("phone-confirmed")).toBeInTheDocument();
    expect(screen.queryByTestId("phone-clear")).not.toBeInTheDocument();
  });

  it("an edit drops the check and returns the clear ×; the session number typed back restores it", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    renderOverlay();

    const phoneInput = await screen.findByDisplayValue("999 000-11-22");
    fireEvent.change(phoneInput, { target: { value: "9990001133" } });
    expect(screen.queryByTestId("phone-confirmed")).not.toBeInTheDocument();
    expect(screen.getByTestId("phone-clear")).toBeInTheDocument();
    fireEvent.change(phoneInput, { target: { value: "9990001122" } });
    expect(screen.getByTestId("phone-confirmed")).toBeInTheDocument();
    expect(screen.queryByTestId("phone-clear")).not.toBeInTheDocument();
  });

  it("an entered DIFFERENT number opens the auth step instead of booking (the #771 handover)", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    await clickSubmit();

    // The auth step on the ENTERED number — no direct record.
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
    expect(await screen.findByTestId("auth-method-picker")).toBeInTheDocument();

    // The verified code re-enters the (new) account; the pending record
    // goes out automatically, and the name PUT carries the frozen value.
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    mockedGetMyClient.mockResolvedValue({ phone: "+79991234567", name: null });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+79991234567" }),
    );
    expect(mockedUpdateMyClient).toHaveBeenCalledWith({ name: "Иван" });
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("submits directly without the OTP step while the phone matches the session", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    await clickSubmit();

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith({
      activity_id: "act-1",
      // The session phone rides the wire, not whatever was typed before prefill.
      phone: "+79990001122",
      comment: null,
      visits: [{ name: null, age: null, tariff_id: "tariff-kid" }],
    });
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — имя клиента отдельным запросом (#759)", () => {
  /** Shared call-order log: mocked name/record handlers append here. */
  function trackCallOrder() {
    const order: string[] = [];
    mockedUpdateMyClient.mockImplementation(async () => {
      order.push("name");
      return { phone: "+79990001122", name: "Иван" };
    });
    mockedCreateMyRecord.mockImplementation(async () => {
      order.push("record");
      return createdResponse;
    });
    return order;
  }

  it("authenticated client: PUT name goes BEFORE the record request, with the field's value", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    const order = trackCallOrder();
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    await clickSubmit();

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedUpdateMyClient).toHaveBeenCalledTimes(1);
    expect(mockedUpdateMyClient).toHaveBeenCalledWith({ name: "Иван" });
    expect(order).toEqual(["name", "record"]);
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("code verified inside the form: PUT name goes BEFORE the record request", async () => {
    const order = trackCallOrder();
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedUpdateMyClient).toHaveBeenCalledWith({ name: "Иван" });
    expect(order).toEqual(["name", "record"]);
  });

  it("rejected name save does not block the record", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    mockedUpdateMyClient.mockRejectedValue(new ApiError(429, "too many", "AUTH_LOCKED_OUT"));
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    await clickSubmit();

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("prefills the saved name for a logged-in client", async () => {
    mockedGetMyClient.mockResolvedValue({
      phone: "+79990001122",
      name: "Анна Иванова",
    });
    renderOverlay();

    expect(await screen.findByLabelText("Имя")).toHaveValue("Анна Иванова");
  });

  it("leaves the name field empty for a client who never named themselves", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    expect(screen.getByLabelText("Имя")).toHaveValue("");
  });

  it("a typed name survives the in-form login (not overwritten by the prefill)", async () => {
    // The account carries a DIFFERENT saved name — the typed value must win.
    mockedVerifyOtpCode.mockResolvedValue({ phone: "+79991234567", name: null });
    mockedGetMyClient
      .mockRejectedValueOnce(new ApiError(401, "unauthorized")) // mount check
      .mockResolvedValue({ phone: "+79991234567", name: "Сессионное имя" }); // post-login refresh
    renderOverlay();

    fillContactForm("Максим", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    // The typed «Максим» went to the wire — NOT the refreshed session's
    // saved name (the prefill lost to the touched flag).
    expect(mockedUpdateMyClient).toHaveBeenCalledWith({ name: "Максим" });
    expect(mockedUpdateMyClient).not.toHaveBeenCalledWith({
      name: "Сессионное имя",
    });
  });

  it("typed then erased: the field stays empty (the prefill does not return)", async () => {
    mockedGetMyClient.mockResolvedValue({
      phone: "+79990001122",
      name: "Анна Иванова",
    });
    renderOverlay();

    const nameInput = await screen.findByLabelText("Имя");
    expect(nameInput).toHaveValue("Анна Иванова");
    // Any input arms the touched flag; erasing leaves the field empty —
    // the saved name never comes back mid-session.
    fireEvent.change(nameInput, { target: { value: "Х" } });
    fireEvent.change(nameInput, { target: { value: "" } });
    expect(screen.getByLabelText("Имя")).toHaveValue("");
  });

  it("retry after a booking refusal sends ONLY the record — the name is not re-sent", async () => {
    mockedGetMyClient.mockResolvedValue({ phone: "+79990001122", name: null });
    mockedCreateMyRecord
      .mockRejectedValueOnce(new ApiError(409, "no seats", "ACTIVITY_FULL"))
      .mockResolvedValue(createdResponse);
    renderOverlay();

    await screen.findByDisplayValue("999 000-11-22");
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-kid", 1);
    await clickSubmit();

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    fireEvent.click(
      await screen.findByRole("button", { name: /Отправить еще раз/i }),
    );

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(2));
    expect(mockedUpdateMyClient).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });
});

describe("BookingActivityOverlay — единое поле телефона, канонический провод (#649)", () => {
  // US-1/US-2: the anonymous booking's phone — the unified field's typed
  // «8»-dial keeps the carrier's rendering (architect decision: the spec's
  // «8 999 123-45-67» was illustrative; the real AsYouType rendering is
  // «8 (999) 123-45-67»), while EVERY wire consumer — the OTP/call-check
  // initiate and the record payload — receives the canonical compact.
  it("typed «89991234567» echoes «8 (999) 123-45-67» on «+7»; initiate and record carry «+79991234567»", async () => {
    renderOverlay();

    // The typed national path: raw digits enter the remainder input…
    fireEvent.change(screen.getByLabelText("Телефон"), {
      target: { value: "89991234567" },
    });
    // …the trunk «8» stays visible in the carrier's rendering on «+7»…
    expect(screen.getByLabelText("Телефон")).toHaveValue("8 (999) 123-45-67");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");

    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    // …the auth step echoes the CANONICAL wire value, not the typed trunk.
    expect(screen.getByText("+79991234567")).toBeInTheDocument();

    // The OTP INITIATE receives the canonical string (request level).
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    await waitFor(() =>
      expect(mockedRequestOtpCode).toHaveBeenCalledWith("+79991234567"),
    );

    // Verified → the automatic re-submission carries the same canonical value.
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+79991234567" }),
    );
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("pasted «+375291234567» re-binds «+375»; initiate and record carry «+375291234567»", async () => {
    renderOverlay();

    // The paste path: a «+»-string parses as an international number and
    // re-binds the selector (US-1 «вставка/ввод +375…»). The remainder shows
    // the national digits — BY carries no AsYouType national template for
    // the 29-prefix digits (the pretty «29 123 45 67» is the dictionary
    // placeholder, not a grouping rule), so the honest echo is the raw
    // remainder on the re-bound «+375».
    fireEvent.paste(screen.getByLabelText("Телефон"), {
      clipboardData: { getData: () => "+375291234567" },
    });
    expect(screen.getByLabelText("Телефон")).toHaveValue("291234567");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+375");

    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await chooseSmsMethod();

    // The OTP INITIATE receives the canonical BY string (request level).
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    await waitFor(() =>
      expect(mockedRequestOtpCode).toHaveBeenCalledWith("+375291234567"),
    );

    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+375291234567" }),
    );
  });

  it("gates the submit while the phone is incomplete: the Directive-1 error line, no wire calls", async () => {
    renderOverlay();

    fillContactForm("Иван", null);
    // A filled-but-incomplete number: the field's own error line appears
    // without waiting for a submit attempt (Директива 1 — the filled case).
    fireEvent.change(screen.getByLabelText("Телефон"), {
      target: { value: "99912345" },
    });
    increaseTariffSeats("tariff-counter-tariff-adult", 1);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Некорректный номер — введите его в формате +7 999 123-45-67",
    );
    // The gate: the button stays disabled — the flow never reaches the wire.
    // (The submitted-driven empty-phone error is unreachable through this
    // overlay's UI — the gate disables the click itself; that moment is
    // pinned at ContactForm level.)
    expect(screen.getByRole("button", { name: /Записаться/i })).toBeDisabled();
  });
});

describe("BookingActivityOverlay — вход звонком (#593)", () => {
  it("full anonymous flow: звонок → poll confirmed → авто-отправка записи → success", async () => {
    mockedCallAuthStatus.mockResolvedValue({ status: "confirmed" });
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    const callScreen = await screen.findByTestId("auth-call-screen");
    expect(mockedInitiateCallAuth).toHaveBeenCalledWith("+79991234567");
    expect(
      within(callScreen).getByTestId("auth-call-number"),
    ).toHaveAttribute("href", "tel:+79995552255");

    // confirmed → the session exists → the pending record auto-submits.
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith({
      activity_id: "act-1",
      phone: "+79991234567",
      comment: null,
      visits: [{ name: null, age: null, tariff_id: "tariff-adult" }],
    });
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
    // The SMS branch was never touched.
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
  });

  it("shows the call screen: tel-button, honest facts without the removed duplicate hint, timer", async () => {
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );

    const callScreen = await screen.findByTestId("auth-call-screen");
    // The number is the primary tel: link (RFC 3966: plus and digits in href).
    const number = within(callScreen).getByTestId("auth-call-number");
    expect(number).toHaveAttribute("href", "tel:+79995552255");
    expect(number).toHaveTextContent("+7 999 555-22-55");
    // Honest call facts; the removed heading-duplicate hint is gone.
    expect(callScreen).toHaveTextContent(/бесплатен/i);
    expect(callScreen).toHaveTextContent(/роуминг/i);
    expect(
      within(callScreen).queryByText(/Позвоните на этот номер/i),
    ).not.toBeInTheDocument();
    // The visible window timer (мм:сс).
    expect(within(callScreen).getByTestId("auth-call-timer")).toHaveTextContent(
      /^0[45]:/,
    );
    // The «←» arrow (backButton default) — handleAuthBack returns to the
    // booking form; a fresh submit opens the picker again (as now).
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(await screen.findByText("Оформление записи")).toBeInTheDocument();
    expect(screen.queryByTestId("auth-call-screen")).not.toBeInTheDocument();
  });

  it("«Связаться с нами» reveals the contact block — four channel icons, no request text, no copy button", async () => {
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    await clickSubmit();

    fireEvent.click(await screen.findByTestId("contact-toggle"));
    const block = await screen.findByTestId("contact-channels");
    // Four channel icons (#648), each named by its visible caption.
    const links = within(block).getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const caption of ["Max", "Telegram", "Телефон", "Почта"]) {
      expect(
        within(block).getByRole("link", { name: new RegExp(`^${caption}`) }),
      ).toBeInTheDocument();
    }
    // The request details are NOT prefilled into the block (rev.9, #648).
    expect(within(block).queryByText("Тестовое мероприятие")).not.toBeInTheDocument();
    expect(within(block).queryByText("20 мая")).not.toBeInTheDocument();
    expect(within(block).queryByText("+79991234567")).not.toBeInTheDocument();
    expect(within(block).queryByText("Иван")).not.toBeInTheDocument();
    // No copy button — no buttons at all inside the block.
    expect(within(block).queryByRole("button")).not.toBeInTheDocument();
  });

  it("empty registry → «Вход временно недоступен» + «Связаться», no record", async () => {
    mockedGetAuthMethods.mockResolvedValue([
      { id: "sms_otp", available: false },
      { id: "call", available: false },
    ]);
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    expect(await screen.findByText("Вход временно недоступен")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Связаться/i })).toBeInTheDocument();
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
    expect(mockedRequestOtpCode).not.toHaveBeenCalled();
    expect(mockedInitiateCallAuth).not.toHaveBeenCalled();
  });

  it("initiate 503 → the failure frame with «Обновить»; the picker does not return", async () => {
    mockedInitiateCallAuth.mockRejectedValueOnce(
      new ApiError(
        503,
        "notification transport unavailable",
        "NOTIFICATION_TRANSPORT_UNAVAILABLE",
      ),
    );
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );

    const errorBlock = await screen.findByTestId("otp-step-error");
    expect(errorBlock).toHaveAttribute("role", "alert");
    expect(errorBlock).toHaveTextContent("Вход временно недоступен");
    // The failure frame has neither the picker nor the call number (rev.9).
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-call-refresh")).toHaveTextContent(
      "Обновить",
    );
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();

    // «Обновить» — a fresh initiate of the same number; success → the call screen.
    fireEvent.click(screen.getByTestId("auth-call-refresh"));
    await screen.findByTestId("auth-call-screen");
    expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(2);
    expect(mockedInitiateCallAuth).toHaveBeenLastCalledWith("+79991234567");
    expect(screen.queryByTestId("otp-step-error")).not.toBeInTheDocument();
  });

  it("expired → «Обновить» starts a new check (new handle); confirmed → the record auto-submits", async () => {
    // Distinct handles: the retry's poll is a fresh query key (rev.9 —
    // новый initiate, новый хэндл и окно).
    mockedInitiateCallAuth
      .mockResolvedValueOnce({
        handle: "handle-1",
        call: {
          phone: "+79995552255",
          pretty: "+7 999 555-22-55",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
      })
      .mockResolvedValueOnce({
        handle: "handle-2",
        call: {
          phone: "+79995552255",
          pretty: "+7 999 555-22-55",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
      });
    mockedCallAuthStatus
      .mockResolvedValueOnce({ status: "expired" })
      .mockResolvedValue({ status: "confirmed" });
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );

    // The window is over: «Время вышло» through the persistent status slot,
    // the number is gone, «Обновить» takes its place.
    await screen.findByText("Время вышло");
    expect(screen.getByRole("status")).toHaveTextContent("Время вышло");
    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-call-refresh")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("auth-call-refresh"));
    await waitFor(() =>
      expect(mockedInitiateCallAuth).toHaveBeenCalledTimes(2),
    );

    // The new check confirms → the pending record auto-submits, no extra click.
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1));
    expect(mockedCreateMyRecord).toHaveBeenCalledWith({
      activity_id: "act-1",
      phone: "+79991234567",
      comment: null,
      visits: [{ name: null, age: null, tariff_id: "tariff-adult" }],
    });
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("404 poll → invalid: «Обновить» is the only button on the dead screen", async () => {
    mockedCallAuthStatus.mockRejectedValue(new ApiError(404, "Not Found"));
    renderOverlay();

    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    fireEvent.click(
      await screen.findByRole("button", { name: /Подтвердить звонком/i }),
    );
    await screen.findByTestId("auth-call-screen");

    // The status slot mounts empty before the 404 poll lands; wait for the
    // message, not the element (findByRole resolves on the empty slot).
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Проверка недействительна — обновите, чтобы получить новый номер",
      ),
    );
    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    expect(screen.getByTestId("auth-call-refresh")).toHaveTextContent(
      "Обновить",
    );
    // The dead screen offers exactly «Обновить» (#697: the step-local top
    // bar is gone in the embedded render — the panel header owns the arrow).
    const deadScreen = screen.getByTestId("auth-call-screen");
    const buttonNames = within(deadScreen)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(buttonNames).toEqual(["Обновить"]);
    expect(mockedCreateMyRecord).not.toHaveBeenCalled();
  });
});

describe("BookingActivityOverlay — booking refusal and retry (US-3)", () => {
  async function submitExpectingRefusal() {
    renderOverlay();
    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    // Anonymous: walk through the auth step first (SMS branch).
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    return await screen.findByTestId("booking-error");
  }

  it("renders the server message with a retry button; a retry resubmits and can succeed", async () => {
    mockedCreateMyRecord
      .mockRejectedValueOnce(new ApiError(409, "Недостаточно мест", "ACTIVITY_AT_CAPACITY"))
      .mockResolvedValue(createdResponse);

    const errorBlock = await submitExpectingRefusal();
    expect(errorBlock).toHaveTextContent("Недостаточно мест");
    expect(mockedCreateMyRecord).toHaveBeenCalledTimes(1);

    fireEvent.click(within(errorBlock).getByRole("button", { name: /Отправить еще раз/i }));

    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("localizes a 404 ACTIVITY_NOT_FOUND refusal — «Занятие не найдено», no English server text (#538)", async () => {
    mockedCreateMyRecord.mockRejectedValue(
      new ApiError(404, "Activity not found", "ACTIVITY_NOT_FOUND"),
    );

    const errorBlock = await submitExpectingRefusal();
    expect(errorBlock).toHaveTextContent("Занятие не найдено");
    expect(errorBlock).not.toHaveTextContent("Activity not found");
  });

  it("shows the Russian server text as-is for a 409 ACTIVITY_AT_CAPACITY refusal — pass-through, no numbers (#538)", async () => {
    mockedCreateMyRecord.mockRejectedValue(
      new ApiError(409, "Недостаточно мест", "ACTIVITY_AT_CAPACITY"),
    );

    const errorBlock = await submitExpectingRefusal();
    expect(errorBlock).toHaveTextContent("Недостаточно мест");
  });

  it("clears the stale booking-error on overlay reopen — no leaked block, no dead retry", async () => {
    // The verify in this flow establishes the session: the first session check
    // is anonymous, every later one (post-verify refresh, reopen) is authenticated.
    mockedGetMyClient.mockReset();
    mockedGetMyClient.mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    mockedGetMyClient.mockResolvedValue({ phone: "+79991234567", name: null });
    mockedCreateMyRecord.mockRejectedValue(
      new ApiError(409, "Недостаточно мест", "ACTIVITY_AT_CAPACITY"),
    );

    // One stable wrapper component (one QueryClient) so the overlay KEEPS its
    // state across the close/reopen rerenders — the point of this test.
    const Wrapper = createQueryWrapper();
    const OverlayAt = ({ open }: { open: boolean }) => (
      <Wrapper>
        <BookingActivityOverlay
          isOpen={open}
          onClose={vi.fn()}
          activityId="act-1"
          activities={[mockActivity, mockActivityNoTariffs]}
        />
      </Wrapper>
    );
    const { rerender } = render(<OverlayAt open />);
    fillContactForm();
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();

    // Anonymous: walk through the auth step (SMS branch) to the refusal.
    await chooseSmsMethod();
    fireEvent.click(screen.getByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));
    expect(await screen.findByTestId("booking-error")).toBeInTheDocument();
    // Snapshot AFTER the walkthrough's own code request.
    const otpCallsAfterWalkthrough = mockedRequestOtpCode.mock.calls.length;

    // Close and reopen the overlay (it stays mounted in the page tree).
    rerender(<OverlayAt open={false} />);
    rerender(<OverlayAt open />);

    // No stale error block after reopen…
    expect(screen.queryByTestId("booking-error")).not.toBeInTheDocument();

    // …and a fresh submit reaches the API again — directly, session reused.
    // (#634: reopen fully resets the form — refill the name and the seats;
    // the phone comes back readonly from the established session.)
    mockedCreateMyRecord.mockResolvedValue(createdResponse);
    fillContactForm("Иван", null);
    increaseTariffSeats("tariff-counter-tariff-adult", 1);
    await clickSubmit();
    await waitFor(() => expect(mockedCreateMyRecord).toHaveBeenCalledTimes(2));
    expect(mockedRequestOtpCode.mock.calls.length).toBe(otpCallsAfterWalkthrough);
    expect(await screen.findByTestId("booking-success")).toBeInTheDocument();
  });

  it("falls back to a connection hint on network failure", async () => {
    mockedCreateMyRecord.mockRejectedValue(new TypeError("fetch failed"));

    const errorBlock = await submitExpectingRefusal();
    expect(errorBlock).toHaveTextContent(
      "Не удалось отправить запись. Проверьте соединение и попробуйте еще раз",
    );
  });
});

describe("BookingActivityOverlay — free-slots sum invariant (#634)", () => {
  // Two tariffs on a 3-seat activity: the SUM of the counters is the
  // limit, not each counter — one counter's budget shrinks the other's.
  const activityFree3: ActivityView = {
    ...mockActivity,
    id: "act-free-3",
    capacity: 3,
    free: 3,
  };
  const activityFree2NoTariffs: ActivityView = {
    ...mockActivityNoTariffs,
    id: "act-free-2-no-tariffs",
    capacity: 2,
    free: 2,
  };

  it("caps the sum: the budget one counter takes lowers the other's ceiling", () => {
    renderOverlay({
      activityId: "act-free-3",
      activities: [activityFree3, mockActivityNoTariffs],
    });

    const adultPlus = within(screen.getByTestId("tariff-counter-tariff-adult")).getByRole(
      "button",
      { name: /increase/i },
    );
    const kidPlus = within(screen.getByTestId("tariff-counter-tariff-kid")).getByRole(
      "button",
      { name: /increase/i },
    );

    // free = 3: the adult counter may still climb alone — its own ceiling
    // is max(0, 3 − (2 − 2)) = 3 at two seats (the limit is on the SUM)…
    fireEvent.click(adultPlus);
    fireEvent.click(adultPlus);
    expect(adultPlus).not.toBeDisabled();
    // …but the kid counter's ceiling already dropped to the one remaining seat.
    expect(kidPlus).not.toBeDisabled();
    fireEvent.click(kidPlus);
    // Sum = 3 = free: both «+» buttons are extinguished.
    expect(kidPlus).toBeDisabled();
    expect(adultPlus).toBeDisabled();
  });

  it("caps the single «Места» counter by the same invariant", () => {
    renderOverlay({
      activityId: "act-free-2-no-tariffs",
      activities: [mockActivity, activityFree2NoTariffs],
    });

    const plus = screen.getByRole("button", { name: /increase/i });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(plus).toBeDisabled();
  });

  it("leaves the default ceiling (no coupling between counters) when free is undefined", () => {
    // mockActivity carries no free/capacity — the ceiling stays the
    // Counter default; this guards the invariant against coupling
    // counters when the capacity is unknown.
    renderOverlay();

    const adultPlus = within(screen.getByTestId("tariff-counter-tariff-adult")).getByRole(
      "button",
      { name: /increase/i },
    );
    const kidPlus = within(screen.getByTestId("tariff-counter-tariff-kid")).getByRole(
      "button",
      { name: /increase/i },
    );

    fireEvent.click(adultPlus);
    fireEvent.click(adultPlus);
    fireEvent.click(adultPlus);
    expect(
      within(screen.getByTestId("tariff-counter-tariff-adult")).getByText("3"),
    ).toBeInTheDocument();
    expect(adultPlus).not.toBeDisabled();
    expect(kidPlus).not.toBeDisabled();
  });

  it("fully resets counters and contacts when the overlay is reopened", () => {
    // One stable wrapper (one QueryClient) so the overlay KEEPS its state
    // across close/reopen rerenders — the point of this test.
    const Wrapper = createQueryWrapper();
    const OverlayAt = ({ open }: { open: boolean }) => (
      <Wrapper>
        <BookingActivityOverlay
          isOpen={open}
          onClose={vi.fn()}
          activityId="act-1"
          activities={[mockActivity, mockActivityNoTariffs]}
        />
      </Wrapper>
    );
    const { rerender } = render(<OverlayAt open />);

    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    fillContactForm("Иван", "+79991234567");
    fireEvent.change(screen.getByLabelText(/Комментарий/i), {
      target: { value: "Нужен стул" },
    });

    rerender(<OverlayAt open={false} />);
    rerender(<OverlayAt open />);

    // Counters back to 0…
    const adultCounter = screen.getByTestId("tariff-counter-tariff-adult");
    expect(within(adultCounter).getByText("0")).toBeInTheDocument();
    // …the names UI stays hidden (#698)…
    expect(screen.queryByTestId("visitors-names-table")).not.toBeInTheDocument();
    // …and the contact fields are empty.
    expect(screen.getByLabelText("Имя")).toHaveValue("");
    expect(screen.getByLabelText("Телефон")).toHaveValue("");
    expect(screen.getByLabelText(/Комментарий/i)).toHaveValue("");
  });

  it("fully resets state when activityId changes while the overlay stays open", () => {
    // Two activities of the same service: same tariff ids → the same
    // counter testids survive the switch, so the reset is observable.
    const activityAlt: ActivityView = { ...mockActivity, id: "act-1-alt" };
    const Wrapper = createQueryWrapper();
    const OverlayAt = ({ activityId }: { activityId: string }) => (
      <Wrapper>
        <BookingActivityOverlay
          isOpen
          onClose={vi.fn()}
          activityId={activityId}
          activities={[mockActivity, activityAlt]}
        />
      </Wrapper>
    );
    const { rerender } = render(<OverlayAt activityId="act-1" />);

    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    fillContactForm("Иван", "+79991234567");

    rerender(<OverlayAt activityId="act-1-alt" />);

    // Counters back to 0…
    const adultCounter = screen.getByTestId("tariff-counter-tariff-adult");
    expect(within(adultCounter).getByText("0")).toBeInTheDocument();
    // …contacts wiped…
    expect(screen.getByLabelText("Имя")).toHaveValue("");
    expect(screen.getByLabelText("Телефон")).toHaveValue("");
    // …and the form is unsubmitable until refilled.
    expect(screen.getByRole("button", { name: /Записаться/i })).toBeDisabled();
  });
});
