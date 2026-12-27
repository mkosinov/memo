import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Mock } from "vitest";
import { BookingPrivateOverlay } from "../BookingPrivateOverlay";
import { LOCATION_FILTER_LABEL_ALL } from "../../lib/location-link";
import type { ScheduleView } from "../../lib/model/view/schedule";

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
    getIndividualBookingOptions: vi.fn(),
    createMyIndividualBooking: vi.fn(),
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
  getIndividualBookingOptions,
  createMyIndividualBooking,
  getAuthMethods,
  ApiError,
} from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";

const mocked = {
  getMyClient: getMyClient as unknown as Mock,
  updateMyClient: updateMyClient as unknown as Mock,
  requestOtpCode: requestOtpCode as unknown as Mock,
  verifyOtpCode: verifyOtpCode as unknown as Mock,
  options: getIndividualBookingOptions as unknown as Mock,
  create: createMyIndividualBooking as unknown as Mock,
  getAuthMethods: getAuthMethods as unknown as Mock,
};

const SCHEDULE = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
const OPTIONS = {
  services: [
    {
      service_id: "s1",
      title: "Керамика",
      duration_minutes: 120,
      tariff: { id: "t1", price: 4500 },
      adult_tariff: { id: "t2", price: 3500 },
      kid_tariff: { id: "t3", price: 2500 },
    },
  ],
  // GH #832: the guest ceilings ride the options (never the public
  // locations dictionary — ADR-015).
  locations: [
    { id: "loc1", capacity: 6 },
    { id: "loc2", capacity: 4 },
  ],
  schedule: SCHEDULE,
};
const BOOKED = {
  record_id: "r1",
  activity_id: "a1",
  service_id: "s1",
  location_id: "loc1",
  start: "2030-01-15T12:00:00",
  duration_minutes: 120,
  price: 4500,
  comment: "Привет",
};
const LOCATIONS = [
  { id: "loc1", title: "Студия на Арбате" },
  { id: "loc2", title: "Студия на Патриарших" },
];
/** A day far from any real «now»: the slot list is never lead-cut. */
const DAY = "2030-01-15";
const PAYLOAD = {
  service_id: "s1",
  location_id: "loc1",
  start: `${DAY}T12:00:00`,
  additional_adults: 0,
  additional_kids: 0,
  comment: null,
};

type Props = ComponentProps<typeof BookingPrivateOverlay>;

function groupActivity(overrides: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: "act-1",
    serviceId: "svc-9",
    title: "Групповое занятие",
    tags: [],
    imageUrl: "",
    time: "12:00",
    duration: "2 ч",
    durationMinutes: 120,
    location: { id: "loc1", title: LOCATIONS[0].title },
    guestsCount: 3,
    material: "",
    size: "",
    priceMin: 0,
    priceMax: 0,
    masterName: "",
    date: DAY,
    priceFormatted: "",
    dateFormatted: "",
    tagColors: [],
    ...overrides,
  };
}

function renderOverlay(props: Partial<Props> = {}) {
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      <BookingPrivateOverlay isOpen onClose={vi.fn()} locations={LOCATIONS} schedules={[]} {...props} />
    </Wrapper>,
  );
}

/** Wait for the options list, then pick service, studio, date and time. */
async function fillBooking(time = "12:00") {
  await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
  fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
  fireEvent.click(screen.getByTestId("individual-location-trigger"));
  fireEvent.click(
    within(screen.getByTestId("individual-location-list")).getByRole("button", {
      name: LOCATIONS[0].title,
    }),
  );
  fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });
  fireEvent.change(screen.getByTestId("individual-time"), { target: { value: time } });
}

async function submit() {
  await waitFor(() => expect(screen.getByTestId("individual-submit")).not.toBeDisabled());
  fireEvent.click(screen.getByTestId("individual-submit"));
}

function timeOptions(): string[] {
  return within(screen.getByTestId("individual-time"))
    .getAllByRole("option")
    .map((option) => (option as HTMLOptionElement).value);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: an authenticated session, the options loaded, the booking passes.
  mocked.getMyClient.mockResolvedValue({ phone: "+79991234567", name: "Иван" });
  mocked.updateMyClient.mockResolvedValue({ phone: "+79991234567", name: "Иван" });
  // Same default as the neighbour BookingOverlay.test.tsx: the code request
  // succeeds (dev echo omitted — the step's own tests cover it).
  mocked.requestOtpCode.mockResolvedValue({});
  mocked.options.mockResolvedValue(OPTIONS);
  mocked.create.mockResolvedValue(BOOKED);
  mocked.getAuthMethods.mockResolvedValue([
    { id: "sms_otp", available: true },
    { id: "call", available: true },
  ]);
  mocked.verifyOtpCode.mockResolvedValue({ phone: "+79991234567", name: null });
});

describe("BookingPrivateOverlay — the wire (GH #761)", () => {
  it("the body is exactly {service_id, location_id, start, comment}", async () => {
    renderOverlay();
    await fillBooking();
    fireEvent.change(screen.getByPlaceholderText("Комментарий"), {
      target: { value: "  Привет  " },
    });
    await submit();

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    expect(mocked.create.mock.calls[0][0]).toEqual({ ...PAYLOAD, comment: "Привет" });
  });

  it("the name goes before the record", async () => {
    renderOverlay();
    await fillBooking();
    const order: string[] = [];
    mocked.updateMyClient.mockImplementationOnce(async () => {
      order.push("name");
      return { phone: "+79991234567", name: "Иван" };
    });
    mocked.create.mockImplementationOnce(async () => {
      order.push("record");
      return BOOKED;
    });
    await submit();

    await screen.findByTestId("individual-success");
    expect(order).toEqual(["name", "record"]);
  });

  it("a failed name save does not block the booking", async () => {
    renderOverlay();
    await fillBooking();
    mocked.updateMyClient.mockRejectedValueOnce(new Error("put failed"));
    await submit();

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });

  it("the success screen: service, date and time, duration, studio, total", async () => {
    renderOverlay();
    await fillBooking();
    await submit();

    const success = await screen.findByTestId("individual-success");
    expect(screen.getByText("Вы записаны!")).toBeInTheDocument();
    expect(success).toHaveTextContent("Керамика");
    expect(success).toHaveTextContent("15 января, 12:00 · 2 часа");
    expect(success).toHaveTextContent(LOCATIONS[0].title);
    expect(success).toHaveTextContent("Итого: 4 500 ₽");
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  });
});

describe("BookingPrivateOverlay — the session (GH #761)", () => {
  it("an authenticated client: no login step, name and phone prefilled, the check", async () => {
    renderOverlay();
    await fillBooking();
    await submit();

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
  });

  it("the prefilled contact block: session name, editable phone, «confirmed» check (#771)", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByLabelText("Имя")).toHaveValue("Иван"));
    const phone = screen.getByLabelText("Телефон");
    expect(phone).not.toHaveAttribute("readonly");
    expect(screen.getByTestId("phone-confirmed")).toHaveAttribute(
      "aria-label",
      "Номер подтверждён",
    );
  });

  it("an entered DIFFERENT number goes through the login step; the pending booking goes out after the code (#771)", async () => {
    renderOverlay();
    await fillBooking();
    // The logged-in client retypes another number — the check drops.
    fireEvent.change(screen.getByLabelText("Телефон"), {
      target: { value: "+79995557701" },
    });
    expect(screen.queryByTestId("phone-confirmed")).not.toBeInTheDocument();
    await submit();

    // The login step on the ENTERED number (not a direct booking).
    expect(mocked.create).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: /Код по SMS/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    // The confirmation re-entered the NEW account — the pending booking goes out.
    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });

  it("an anonymous visitor: the login step opens, and the booking goes after the code", async () => {
    mocked.getMyClient.mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    renderOverlay();
    await fillBooking();
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Максим" } });
    fireEvent.change(screen.getByLabelText("Телефон"), { target: { value: "+79995557701" } });
    await submit();

    // The login step, embedded in the form.
    fireEvent.click(await screen.findByRole("button", { name: /Код по SMS/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });
});

describe("BookingPrivateOverlay — the start list (GH #761)", () => {
  it("a group activity of the studio removes its time; touching starts stay", async () => {
    renderOverlay({ schedules: [groupActivity()] }); // 12:00–14:00
    await fillBooking("10:30");

    const options = timeOptions();
    // The first option is the always-present empty placeholder («Выберите время»).
    expect(options.slice(1, 3)).toEqual(["14:00", "14:30"]);
    expect(options).not.toContain("12:00");
    expect(options).not.toContain("13:30");
  });

  it("a group activity of another studio does not count", async () => {
    renderOverlay({
      schedules: [groupActivity({ location: { id: "loc2", title: LOCATIONS[1].title } })],
    });
    await fillBooking();

    expect(timeOptions()).toContain("12:00");
  });

  it("no option at all — the line under the field and a disabled button", async () => {
    renderOverlay({ schedules: [groupActivity({ time: "10:30", durationMinutes: 630 })] });
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
    fireEvent.click(screen.getByTestId("individual-location-trigger"));
    fireEvent.click(
      within(screen.getByTestId("individual-location-list")).getByRole("button", {
        name: LOCATIONS[0].title,
      }),
    );
    fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });

    expect(screen.getByTestId("individual-no-slots")).toHaveTextContent(
      "На эту дату свободного времени нет. Выберите другую дату.",
    );
    expect(screen.getByTestId("individual-time")).toBeDisabled();
    expect(screen.getByTestId("individual-submit")).toBeDisabled();
  });
});

describe("BookingPrivateOverlay — the fields (GH #761)", () => {
  it("the order: Услуга, Студия, Дата, Время, then the contact fields and the button", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());

    const sequence = [
      screen.getByTestId("individual-service"),
      screen.getByTestId("individual-location-trigger"),
      screen.getByTestId("individual-date"),
      screen.getByTestId("individual-time"),
      screen.getByLabelText("Имя"),
      screen.getByLabelText("Телефон"),
      screen.getByPlaceholderText("Комментарий"),
      screen.getByTestId("individual-submit"),
    ];
    for (let i = 1; i < sequence.length; i += 1) {
      // DOCUMENT_POSITION_FOLLOWING: the next element comes after the previous one.
      expect(
        sequence[i - 1].compareDocumentPosition(sequence[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("the studio field has no «Все локации» row and is required", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
    fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });
    fireEvent.change(screen.getByTestId("individual-time"), { target: { value: "12:00" } });
    // #831: the collapsed trigger opens the sheet; the «Все локации» row is
    // still absent from the list.
    fireEvent.click(screen.getByTestId("individual-location-trigger"));
    expect(
      within(screen.getByTestId("individual-location-list")).queryByRole("button", {
        name: LOCATION_FILTER_LABEL_ALL,
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("individual-submit"));
    expect(screen.getAllByText("Обязательное поле")).toHaveLength(1);
  });

  it("excludes art points from the picker and ignores an art point preselection", () => {
    renderOverlay({
      preferredLocation: "art-1",
      locations: [...LOCATIONS, { id: "art-1", title: "Арт-поинт", kind: "art_point" }],
    });

    expect(screen.getByTestId("individual-location-trigger")).toHaveTextContent("Выберите студию");
    fireEvent.click(screen.getByTestId("individual-location-trigger"));
    const list = within(screen.getByTestId("individual-location-list"));
    expect(list.getByRole("button", { name: LOCATIONS[0].title })).toBeVisible();
    expect(list.queryByText("Арт-поинт")).not.toBeInTheDocument();
    expect(list.queryByText("Арт-поинты")).not.toBeInTheDocument();
  });

  it("the studio picked on the home page is preselected — its title is the form's third line", async () => {
    renderOverlay({ preferredLocation: "loc2" });

    // Twice: the collapsed trigger and the summary line under the form title.
    expect(await screen.findAllByText(LOCATIONS[1].title)).toHaveLength(2);
  });

  it("a date from the home calendar earlier than today is not prefilled", async () => {
    renderOverlay({ preferredDate: "2001-01-01" });

    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    expect(screen.getByTestId("individual-date")).toHaveValue("");
  });
});

describe("BookingPrivateOverlay — refusals and states (GH #761)", () => {
  it("a double tap sends one request", async () => {
    renderOverlay();
    await fillBooking();
    let release!: (value: typeof BOOKED) => void;
    mocked.create.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await submit();
    fireEvent.click(screen.getByTestId("individual-submit"));
    fireEvent.click(screen.getByTestId("individual-submit"));

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    release(BOOKED);
    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["BOOKING_TIME_INVALID", 422, "Это время уже недоступно. Выберите другое время."],
    ["BOOKING_LOCATION_BUSY", 409, "Студия занята в это время. Выберите другое время или другую студию."],
    ["BOOKING_DUPLICATE", 409, "Вы уже записаны на это время."],
    ["MASTER_UNAVAILABLE", 422, "Запись временно недоступна. Позвоните нам, пожалуйста."],
    ["AUTH_LOCKED_OUT", 429, "Слишком много попыток. Попробуйте позже."],
  ])("%s → its line, no retry button, the form keeps its values", async (code, status, text) => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new ApiError(status, "server text", code));
    await submit();

    expect(await screen.findByTestId("individual-error")).toHaveTextContent(text);
    expect(
      screen.queryByRole("button", { name: "Отправить еще раз" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("individual-service")).toHaveValue("s1");
    expect(screen.getByTestId("individual-date")).toHaveValue(DAY);
  });

  it("a gone service re-reads the options", async () => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new ApiError(422, "gone", "SERVICE_NOT_BOOKABLE"));
    const before = mocked.options.mock.calls.length;
    await submit();

    await waitFor(() => expect(mocked.options.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findByTestId("individual-error")).toHaveTextContent(
      "Эта услуга больше недоступна для записи. Выберите другую.",
    );
  });

  it("a network failure — the common line; the retry sends the record only", async () => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await submit();
    await screen.findByTestId("individual-error");

    fireEvent.click(screen.getByRole("button", { name: "Отправить еще раз" }));

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(2);
    expect(mocked.updateMyClient).toHaveBeenCalledTimes(1);
  });

  it("while the list loads — empty and disabled selects, the button is off", async () => {
    mocked.options.mockReturnValueOnce(new Promise(() => {}));
    renderOverlay();

    const service = screen.getByTestId("individual-service");
    expect(service).toBeDisabled();
    expect(within(service).getAllByRole("option")).toHaveLength(1);
    expect(screen.getByTestId("individual-time")).toBeDisabled();
    expect(screen.getByTestId("individual-submit")).toBeDisabled();
  });

  it("a failed list — the «temporarily unavailable» line instead of the fields", async () => {
    mocked.options.mockRejectedValueOnce(new ApiError(500, "down", "INTERNAL_ERROR"));
    renderOverlay();

    expect(await screen.findByTestId("individual-unavailable")).toHaveTextContent(
      "Индивидуальная запись временно недоступна. Позвоните нам, пожалуйста.",
    );
    expect(screen.queryByTestId("individual-service")).not.toBeInTheDocument();
  });

  it("an empty list — the same line", async () => {
    mocked.options.mockResolvedValueOnce({
      services: [],
      locations: [],
      schedule: SCHEDULE,
    });
    renderOverlay();

    expect(await screen.findByTestId("individual-unavailable")).toBeInTheDocument();
  });

  it("reopening starts with empty fields", async () => {
    const { rerender } = renderOverlay();
    await fillBooking();
    await submit();
    await screen.findByTestId("individual-success");

    const Wrapper = createQueryWrapper();
    const closed = (
      <Wrapper>
        <BookingPrivateOverlay
          isOpen={false}
          onClose={vi.fn()}
          locations={LOCATIONS}
          schedules={[]}
        />
      </Wrapper>
    );
    rerender(closed);
    rerender(
      <Wrapper>
        <BookingPrivateOverlay
          isOpen
          onClose={vi.fn()}
          locations={LOCATIONS}
          schedules={[]}
        />
      </Wrapper>
    );

    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    expect(screen.getByTestId("individual-service")).toHaveValue("");
    expect(screen.getByTestId("individual-date")).toHaveValue("");
    expect(screen.getByTestId("individual-time")).toHaveValue("");
    expect(screen.queryByTestId("individual-success")).not.toBeInTheDocument();
  });
});

describe("BookingPrivateOverlay — additional guests (GH #832)", () => {
  it("+1 adult: the total recomputes, the «за одного гостя» line drops, the payload carries the count", async () => {
    renderOverlay();
    await fillBooking();
    expect(screen.getByTestId("individual-total")).toHaveTextContent(
      "Итого: 4 500 ₽ · за одного гостя",
    );

    const toggle = screen.getByRole("button", { name: "Указать дополнительных гостей" });
    expect(screen.getByText("Гостей: 1")).toBeVisible();
    expect(screen.getByTestId("individual-extra-adults")).not.toBeVisible();
    fireEvent.click(toggle);
    fireEvent.click(
      within(screen.getByTestId("individual-extra-adults")).getByRole("button", {
        name: "Increase",
      }),
    );

    expect(screen.getByTestId("individual-total")).toHaveTextContent("Итого: 8 000 ₽");
    expect(screen.getByTestId("individual-total")).not.toHaveTextContent("за одного гостя");

    fireEvent.click(toggle);
    expect(screen.getByText("Гостей: 2")).toBeVisible();
    expect(screen.getByTestId("individual-total")).toHaveTextContent("Итого: 8 000 ₽");
    expect(screen.getByTestId("individual-extra-adults")).not.toBeVisible();
    fireEvent.click(toggle);
    expect(within(screen.getByTestId("individual-extra-adults")).getByText("1")).toBeVisible();

    await submit();
    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    expect(mocked.create.mock.calls[0][0]).toEqual({ ...PAYLOAD, additional_adults: 1 });
  });

  it("the studio capacity caps the extras: 6 seats → at most 5", async () => {
    renderOverlay({ preferredLocation: "loc1" });
    await fillBooking();

    fireEvent.click(screen.getByRole("button", { name: "Указать дополнительных гостей" }));
    const increase = within(screen.getByTestId("individual-extra-adults")).getByRole("button", {
      name: "Increase",
    });
    for (let i = 0; i < 8; i += 1) fireEvent.click(increase);

    expect(within(screen.getByTestId("individual-extra-adults")).getByText("5")).toBeInTheDocument();
    expect(increase).toBeDisabled();
  });

  it("no studio chosen — the counters are parked at zero with the hint", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByTestId("individual-extra-adults")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Указать дополнительных гостей" }));

    expect(
      within(screen.getByTestId("individual-extra-adults")).getByRole("button", {
        name: "Increase",
      }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        "Выберите мастер-класс и студию — от вместимости студии зависит число гостей",
      ),
    ).toBeInTheDocument();
  });

  it("a missing group tariff parks its counter and marks «Недоступно»", async () => {
    mocked.options.mockResolvedValue({
      services: [
        {
          service_id: "s1",
          title: "Керамика",
          duration_minutes: 120,
          tariff: { id: "t1", price: 4500 },
          adult_tariff: { id: "t2", price: 3500 },
          kid_tariff: null,
        },
      ],
      locations: [{ id: "loc1", capacity: 6 }],
      schedule: SCHEDULE,
    });
    renderOverlay({ preferredLocation: "loc1" });
    await waitFor(() => expect(screen.getByTestId("individual-extra-kids")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Указать дополнительных гостей" }));

    expect(
      within(screen.getByTestId("individual-extra-kids")).getByRole("button", {
        name: "Increase",
      }),
    ).toBeDisabled();
    expect(within(screen.getByTestId("individual-extra-kids")).getByText("Недоступно")).toBeInTheDocument();
  });
});
