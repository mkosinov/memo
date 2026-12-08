import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ContactForm, phoneToCompact } from "../ContactForm";

// GH #649 subtask 1: ContactForm renders the unified @memo/phone `PhoneField`
// while keeping the EXTERNAL string contract (`phone`/`onPhoneChange` stay
// strings — the overlays keep their storage). Adapter: `parseStoredPhone` on
// the way in, `phoneCompact` on the way out; the field owns the unified error
// texts (spec Директива 1) and the completeness the submit gate keys off.
// The old phone texts («Обязательное поле»/«Неверный формат номера») are
// gone; the NAME's «Обязательное поле» stays.

const RU_INVALID_TEXT =
  "Некорректный номер — введите его в формате +7 999 123-45-67";
const EMPTY_PHONE_TEXT = "Введите номер телефона";

function getPhoneInput() {
  return screen.getByLabelText("Телефон");
}

/** The field's persistent alert node — text toggles, node always present. */
function getAlert() {
  return screen.getByRole("alert");
}

describe("ContactForm — рендер", () => {
  it("renders the composite phone field with the label «Телефон», name and comment", () => {
    render(<ContactForm />);
    expect(screen.getByTestId("phone-field")).toBeInTheDocument();
    expect(getPhoneInput()).toBeInTheDocument();
    expect(screen.getByLabelText("Имя")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/комментарий/i)).toBeInTheDocument();
  });

  // #679: the «Отправить детали записи в…» block is withdrawn from the
  // render (the channel select had no downstream effect). The confirmation
  // state machine stays deliberately inert — the block returns in v1.2.
  it("renders no «Отправить детали записи в…» block", () => {
    render(<ContactForm />);
    expect(screen.queryByLabelText(/отправить детали/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  it("accepts an optional comment", () => {
    render(<ContactForm />);
    const comment = screen.getByPlaceholderText(/комментарий/i);
    fireEvent.change(comment, { target: { value: "Хочу на утро" } });
    expect(comment).toHaveValue("Хочу на утро");
  });
});

describe("ContactForm — адаптер строки ↔ PhoneFieldValue (строковый контракт)", () => {
  it("parses the incoming canonical string into the field: «+79991234567» displays «999 123-45-67»", () => {
    render(<ContactForm phone="+79991234567" onPhoneChange={vi.fn()} />);
    expect(getPhoneInput()).toHaveValue("999 123-45-67");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");
  });

  it("lifts phoneCompact on edits: typing «9991234567» → onPhoneChange «+79991234567»", () => {
    const onPhoneChange = vi.fn();
    render(<ContactForm phone="" onPhoneChange={onPhoneChange} />);
    fireEvent.change(getPhoneInput(), { target: { value: "9991234567" } });
    expect(onPhoneChange).toHaveBeenLastCalledWith("+79991234567");
  });

  it("keeps the trunk-«8» carrier rendering: typing «89991234567» lifts the CANONICAL «+79991234567», display «8 (999) 123-45-67»", () => {
    const onPhoneChange = vi.fn();
    const view = render(<ContactForm phone="" onPhoneChange={onPhoneChange} />);
    fireEvent.change(getPhoneInput(), { target: { value: "89991234567" } });
    // One canonical value leaves the form for EVERY consumer (OTP /
    // call-check initiate included): the trunk «8» is reduced by the parse,
    // not carried to the wire — US-1 «8»-dial must succeed with «+79991234567».
    expect(onPhoneChange).toHaveBeenLastCalledWith("+79991234567");
    // Controlled round-trip: the lifted string comes back as the prop…
    view.rerender(
      <ContactForm phone="+79991234567" onPhoneChange={onPhoneChange} />,
    );
    // …and the display keeps the carrier's real rendering (the field's
    // internal state is not rebuilt from the string it just emitted).
    expect(getPhoneInput()).toHaveValue("8 (999) 123-45-67");
  });

  it("round-trips an already-canonical string unchanged (idempotent lift)", () => {
    const onPhoneChange = vi.fn();
    render(<ContactForm phone="" onPhoneChange={onPhoneChange} />);
    fireEvent.change(getPhoneInput(), { target: { value: "+79991234567" } });
    expect(onPhoneChange).toHaveBeenLastCalledWith("+79991234567");
    fireEvent.change(getPhoneInput(), { target: { value: "+375291234567" } });
    expect(onPhoneChange).toHaveBeenLastCalledWith("+375291234567");
  });

  it("parses a typed international «+375…» number: binds BY, lifts the same compact", () => {
    const onPhoneChange = vi.fn();
    render(<ContactForm phone="" onPhoneChange={onPhoneChange} />);
    fireEvent.change(getPhoneInput(), { target: { value: "+375291234567" } });
    expect(onPhoneChange).toHaveBeenLastCalledWith("+375291234567");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+375");
  });

  it("follows an EXTERNAL string change (overlay reset) — the field clears", () => {
    const onPhoneChange = vi.fn();
    const view = render(
      <ContactForm phone="+79991234567" onPhoneChange={onPhoneChange} />,
    );
    expect(getPhoneInput()).toHaveValue("999 123-45-67");
    view.rerender(<ContactForm phone="" onPhoneChange={onPhoneChange} />);
    expect(getPhoneInput()).toHaveValue("");
    expect(getAlert()).toHaveTextContent("");
  });
});

describe("phoneToCompact — нормализация сабмита (идемпотентна)", () => {
  it.each([
    ["+79991234567", "+79991234567"], // already compact — unchanged
    ["+375291234567", "+375291234567"], // already compact BY — unchanged
    ["8 999 123-45-67", "+79991234567"], // national trunk writing
    ["89991234567", "+79991234567"], // typed trunk digits
    ["9991234567", "+79991234567"], // bare national digits — RU default
    ["+789991234567", "+79991234567"], // compact-with-trunk (the field's lift)
    ["", ""], // empty stays empty
    ["спам", ""], // garbage → no digits → ''
  ])("normalizes %j → %j", (input, expected) => {
    expect(phoneToCompact(input)).toBe(expected);
  });
});

describe("ContactForm — гейт кнопки (onValidityChange от поля)", () => {
  it("reports false on an empty mount", () => {
    const onValidityChange = vi.fn();
    render(<ContactForm onValidityChange={onValidityChange} />);
    expect(onValidityChange).toHaveBeenCalledWith(false);
  });

  // #679: no confirmation select anymore — the inert `confirmation !== ""`
  // term is always true (default "telegram"), so name + complete phone is
  // the whole gate (the form is valid by default, no regression to submit).
  it("reports true once name + complete phone are in", () => {
    const onValidityChange = vi.fn();
    render(<ContactForm onValidityChange={onValidityChange} />);
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Анна" } });
    fireEvent.change(getPhoneInput(), { target: { value: "+79001234567" } });
    expect(onValidityChange).toHaveBeenCalledWith(true);
  });

  it("stays false while the phone is incomplete even with a valid name", () => {
    const onValidityChange = vi.fn();
    render(<ContactForm onValidityChange={onValidityChange} />);
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Анна" } });
    fireEvent.change(getPhoneInput(), { target: { value: "123" } });
    expect(onValidityChange).not.toHaveBeenCalledWith(true);
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
  });

  it("stays false when the name is too short", () => {
    const onValidityChange = vi.fn();
    render(<ContactForm onValidityChange={onValidityChange} />);
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "А" } });
    fireEvent.change(getPhoneInput(), { target: { value: "+79001234567" } });
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
  });
});

describe("ContactForm — единые тексты ошибок телефона (Директива 1)", () => {
  it("shows nothing on a pristine empty field", () => {
    render(<ContactForm />);
    expect(getAlert()).toHaveTextContent("");
    expect(screen.queryByText(EMPTY_PHONE_TEXT)).not.toBeInTheDocument();
  });

  it("shows «Введите номер телефона» for an empty field after a submit attempt", () => {
    render(<ContactForm submitted />);
    expect(getAlert()).toHaveTextContent(EMPTY_PHONE_TEXT);
  });

  it("shows the format formula for a filled invalid number — without waiting for submit", () => {
    render(<ContactForm />);
    fireEvent.change(getPhoneInput(), { target: { value: "999" } });
    expect(getAlert()).toHaveTextContent(RU_INVALID_TEXT);
  });

  it("clears the error once the number becomes valid", () => {
    render(<ContactForm />);
    fireEvent.change(getPhoneInput(), { target: { value: "999" } });
    expect(getAlert()).toHaveTextContent(RU_INVALID_TEXT);
    fireEvent.change(getPhoneInput(), { target: { value: "9991234567" } });
    expect(getAlert()).toHaveTextContent("");
  });

  it("drops the old phone texts: no «Неверный формат номера», no phone «Обязательное поле» — the NAME's stays", () => {
    render(<ContactForm submitted />);
    expect(screen.queryByText("Неверный формат номера")).not.toBeInTheDocument();
    // Exactly one «Обязательное поле» remains in the form — the name's.
    expect(screen.getAllByText("Обязательное поле")).toHaveLength(1);
    // …and the phone error is the unified empty text.
    expect(getAlert()).toHaveTextContent(EMPTY_PHONE_TEXT);
  });
});

describe("ContactForm — редактируемый телефон (#771)", () => {
  it("the session phone renders formatted and EDITABLE — the lock is revoked", () => {
    const onPhoneChange = vi.fn();
    render(
      <ContactForm phone="+79990001122" onPhoneChange={onPhoneChange} />,
    );
    const input = getPhoneInput();
    expect(input).toHaveValue("999 000-11-22");
    expect(screen.getByTestId("phone-country-select")).toHaveTextContent("+7");
    expect(input).not.toHaveAttribute("readonly");
    expect(getAlert()).toHaveTextContent("");
    // Editing fires the ordinary change flow (the × is active too).
    expect(screen.getByTestId("phone-clear")).toBeEnabled();
    fireEvent.change(input, { target: { value: "9990001133" } });
    expect(onPhoneChange).toHaveBeenCalledWith("+79990001133");
  });
});

describe("ContactForm — галочка подтверждённого телефона (#771)", () => {
  it("phoneConfirmed: the green check replaces the clear ×, announced as «Номер подтверждён»", () => {
    render(<ContactForm phone="+79990001122" phoneConfirmed />);
    const check = screen.getByTestId("phone-confirmed");
    expect(check).toBeInTheDocument();
    expect(check).toHaveAttribute("role", "img");
    expect(check).toHaveAttribute("aria-label", "Номер подтверждён");
    expect(screen.queryByTestId("phone-clear")).not.toBeInTheDocument();
  });

  it("without phoneConfirmed the clear × stays (the field is editable)", () => {
    render(<ContactForm phone="+79990001122" />);
    expect(screen.getByTestId("phone-clear")).toBeInTheDocument();
    expect(screen.queryByTestId("phone-confirmed")).not.toBeInTheDocument();
  });
});
