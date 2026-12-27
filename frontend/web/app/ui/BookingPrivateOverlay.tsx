"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  MyIndividualBookingCreate,
  MyIndividualBookingResponse,
} from "@memo/api-client";
import { useClientSession, saveClientName } from "@/app/hooks/useClientSession";
import { useOtpLogin } from "@/app/hooks/useOtpLogin";
import { useToday } from "@/app/hooks/useToday";
import { useIndividualBookingOptions } from "@/app/hooks/useIndividualBookingOptions";
import { useCreateMyIndividualBooking } from "@/app/hooks/useCreateMyIndividualBooking";
import { businessDateKey, businessTimeKey } from "@/app/lib/business-time";
import { buildIndividualSlots, formatDuration } from "@/app/lib/individual-booking";
import { formatDate, formatPrice } from "@/app/lib/mappers/format";
import type { ScheduleView } from "@/app/lib/model/view/schedule";
import { AuthScreen } from "./AuthScreen";
import { Button } from "./Button";
import { ContactForm, phoneToCompact } from "./ContactForm";
import { TariffCounter } from "./Counter";
import { LocationPickerList, type LocationPickerListProps } from "./LocationPickerList";
import { Overlay } from "./Overlay";

const UNAVAILABLE_MESSAGE =
  "Индивидуальная запись временно недоступна. Позвоните нам, пожалуйста.";
const NO_SLOTS_MESSAGE = "На эту дату свободного времени нет. Выберите другую дату.";
const FIELD_REQUIRED = "Обязательное поле";
const INPUT_CLASS =
  "w-full rounded-lg border border-[#E0E0E1] px-3 py-2 text-sm text-[#1a1a1a] transition focus:border-[#004D56] focus:outline-none disabled:opacity-50";
const LABEL_CLASS = "block text-sm font-medium text-[#555555] mb-1";
const ERROR_CLASS = "text-xs text-[#C8503C] mt-1";

type Step = "form" | "auth" | "success";

export interface BookingPrivateOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  /** The date picked on the home calendar — the form's initial date. */
  preferredDate?: string;
  /** The studio picked on the home page; undefined = «Все студии». */
  preferredLocation?: string;
  /** GH #761: the studios of the home page dictionary — the same picker. */
  locations: LocationPickerListProps["locations"];
  /** GH #761: the loaded public schedule — the group activities the form
   * treats as busy time (private ones stay invisible to the site; the
   * server is the arbiter). */
  schedules: ScheduleView[];
}

export function BookingPrivateOverlay({
  isOpen,
  onClose,
  preferredDate,
  preferredLocation,
  locations,
  schedules,
}: BookingPrivateOverlayProps) {
  const studios = useMemo(
    () => locations.filter((location) => location.kind !== "art_point"),
    [locations],
  );
  const preferredStudio = studios.some((studio) => studio.id === preferredLocation)
    ? preferredLocation
    : undefined;
  const today = useToday();
  const todayKey = today ? businessDateKey(today) : "";
  const {
    data: options,
    isError: optionsFailed,
    refetch: refetchOptions,
  } = useIndividualBookingOptions(isOpen);
  const session = useClientSession(isOpen);
  const otp = useOtpLogin();
  const submission = useCreateMyIndividualBooking();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<Step>("form");
  const [serviceId, setServiceId] = useState("");
  const [locationId, setLocationId] = useState("");
  // #831: the collapsed studio trigger — the list lives in the sheet overlay.
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  // #832: the additional guests — adults and kids counters.
  const [extraGuestsOpen, setExtraGuestsOpen] = useState(false);
  const [extraAdults, setExtraAdults] = useState(0);
  const [extraKids, setExtraKids] = useState(0);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [contactName, setContactName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [comment, setComment] = useState("");
  const [isFormValid, setIsFormValid] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // #759 name-autofill guard: a name typed by the client wins over the
  // session one once the session appears.
  const [nameTouched, setNameTouched] = useState(false);
  // #771: the phone is EDITABLE for a logged-in client (the #499 lock is
  // revoked) — untouched keeps the session phone, touched lives in formPhone
  // and submit compares it with the session.
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<MyIndividualBookingCreate | null>(null);
  // #771: the name as of «Записаться» — the post-login continuation reads
  // the NEW session whose card is empty; the frozen value carries the
  // entered/prefilled name into the new account's PUT (a ref: read by the
  // async continuation, no re-render needed).
  const pendingNameRef = useRef("");
  const [booked, setBooked] = useState<MyIndividualBookingResponse | null>(null);
  // «Now» of the studio clock — the slot list is recounted every minute.
  const [nowKey, setNowKey] = useState(() => businessTimeKey());
  // Synchronous re-entry guard: a second call before the answer is ignored,
  // whatever the (state-driven) button says — a double tap on a phone.
  const inFlight = useRef(false);

  // Full reset on every open — the form always starts empty.
  useEffect(() => {
    if (!isOpen) return;
    setStep("form");
    setServiceId("");
    setLocationId(preferredStudio ?? "");
    setLocationPickerOpen(false);
    setExtraGuestsOpen(false);
    setExtraAdults(0);
    setExtraKids(0);
    setDate(preferredDate && todayKey && preferredDate >= todayKey ? preferredDate : "");
    setTime("");
    setContactName("");
    setFormPhone("");
    setComment("");
    setIsFormValid(false);
    setSubmitted(false);
    setNameTouched(false);
    setFormPhone("");
    setPhoneTouched(false);
    pendingNameRef.current = "";
    setPendingPayload(null);
    setBooked(null);
    setNowKey(businessTimeKey());
    otp.reset();
    submission.reset();
    // Same dependency list as the group form's reset effect (BookingActivityOverlay).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, preferredDate, preferredStudio]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setNowKey(businessTimeKey()), 60_000);
    return () => clearInterval(timer);
  }, [isOpen]);

  // The refusal's reason drives the form: a gone time is recounted, a gone
  // service re-reads the options, a closed studio re-reads the dictionary.
  const errorCode = submission.errorCode;
  useEffect(() => {
    if (errorCode === "TIME_INVALID") setNowKey(businessTimeKey());
    if (errorCode === "SERVICE_UNAVAILABLE") void refetchOptions();
    if (errorCode === "LOCATION_UNAVAILABLE") {
      void queryClient.invalidateQueries({ queryKey: ["locations"] });
    }
  }, [errorCode, refetchOptions, queryClient]);

  const schedule = options?.schedule;
  const service = options?.services.find((item) => item.service_id === serviceId);
  // #832: the guests block — the first guest always rides the individual
  // tariff, each extra one rides a group tariff; the ceiling is the chosen
  // studio's capacity (it arrives with the options, never the public
  // locations dictionary — ADR-015).
  const adultTariff = service?.adult_tariff ?? null;
  const kidTariff = service?.kid_tariff ?? null;
  const locationCapacity =
    options?.locations.find((item) => item.id === locationId)?.capacity ?? null;
  const adultsMax =
    adultTariff !== null && locationCapacity !== null
      ? Math.max(0, locationCapacity - 1 - extraKids)
      : 0;
  const kidsMax =
    kidTariff !== null && locationCapacity !== null
      ? Math.max(0, locationCapacity - 1 - extraAdults)
      : 0;
  // A smaller studio (or another program) clamps the chosen guest counts.
  useEffect(() => {
    setExtraAdults((value) => Math.min(value, adultsMax));
    setExtraKids((value) => Math.min(value, kidsMax));
  }, [adultsMax, kidsMax]);
  // A local const of the session client: TS narrows it through the
  // `authenticated` alias only for a plain const reference (the plan's
  // property chain `session.client` does not narrow — GH #761).
  const client = session.client;
  const authenticated = client !== null;
  // #771: untouched keeps the session phone; touched — the entered value.
  const sessionPhone = client?.phone ?? null;
  const phoneValue = sessionPhone !== null && !phoneTouched ? sessionPhone : formPhone;
  // The green check (#771): the entered phone IS the session's confirmed
  // phone (compact E.164 comparison); an edit drops it, retyping restores.
  const phoneMatchesSession =
    sessionPhone !== null &&
    phoneToCompact(phoneValue) === phoneToCompact(sessionPhone);
  const contactNameValue =
    authenticated && !nameTouched && client.name !== null
      ? client.name
      : contactName;

  // Busy time = the group activities of the chosen studio on the chosen
  // date, out of the schedule the home page has already loaded.
  const busy = useMemo(
    () =>
      schedules
        .filter((item) => item.location.id === locationId && item.date === date)
        .map((item) => ({ start: `${item.date}T${item.time}`, duration: item.durationMinutes })),
    [schedules, locationId, date],
  );
  const slots = useMemo(
    () =>
      service && schedule && todayKey
        ? buildIndividualSlots({
            date,
            durationMinutes: service.duration_minutes,
            schedule,
            now: nowKey,
            busy,
          })
        : [],
    [service, schedule, todayKey, date, nowKey, busy],
  );

  const optionsUnavailable =
    optionsFailed || (options !== undefined && options.services.length === 0);
  const timeValid = time !== "" && slots.includes(time);
  // No start at all for the chosen service and day — the button is off
  // (spec §5); the same for a loading list, an unchecked session and a
  // request in flight. A missing service/studio/date/time does NOT switch
  // the button off: the click then shows «Обязательное поле» under the field
  // (spec §5 — «как у остальных обязательных полей»).
  const noSlots = service !== undefined && date !== "" && slots.length === 0;
  const canSubmit =
    isFormValid &&
    options !== undefined &&
    !noSlots &&
    session.status !== "checking" &&
    submission.status !== "submitting";

  /** Send (or re-send) the booking; 201 → the success screen. */
  const sendBooking = async (payload: MyIndividualBookingCreate) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const created = await submission.submit(payload);
      if (created) {
        setBooked(created);
        setStep("success");
      }
    } finally {
      inFlight.current = false;
    }
  };

  /** The name goes first (#759); its failure never blocks the booking.
   *  #771: the value is the submit-time freeze — after a number change the
   *  session is already the NEW account. */
  const sendNameThenBooking = async (payload: MyIndividualBookingCreate) => {
    await saveClientName(pendingNameRef.current, session);
    await sendBooking(payload);
  };

  const handleSubmit = () => {
    setSubmitted(true); // the «Обязательное поле» hints follow the attempt
    if (!canSubmit || !service || !locationId || !date || !timeValid) return;
    const payload: MyIndividualBookingCreate = {
      service_id: service.service_id,
      location_id: locationId,
      // The server's form of the start: a naive studio wall-clock string.
      start: `${date}T${time}:00`,
      additional_adults: extraAdults,
      additional_kids: extraKids,
      comment: comment.trim() || null,
    };
    setPendingPayload(payload);
    pendingNameRef.current = contactNameValue;
    // #771: the session phone (untouched) → book directly; an entered
    // different number (or anonymous) → the ordinary auth step on THAT
    // number; the confirmation re-enters the NEW account (the backend
    // revokes this device's old session) and the pending booking goes out.
    if (authenticated && phoneMatchesSession) {
      void sendNameThenBooking(payload);
    } else {
      setStep("auth");
    }
  };

  /** Verified: the session exists now — the pending booking goes out. */
  const handleVerifyCode = async (code: string) => {
    const client = await otp.verify(phoneValue, code);
    if (!client) return; // the step shows its own error
    setStep("form");
    await session.refresh();
    if (pendingPayload) await sendNameThenBooking(pendingPayload);
  };

  /** The call check confirmed: the poll's response set the session cookie. */
  const handleCallConfirmed = () => {
    setStep("form");
    void (async () => {
      await session.refresh();
      if (pendingPayload) await sendNameThenBooking(pendingPayload);
    })();
  };

  const handleAuthBack = () => {
    setStep("form");
    otp.reset();
  };

  /** A retry re-sends the record only — the name is not sent twice. */
  const handleRetry = () => {
    if (pendingPayload && submission.status !== "submitting") {
      void sendBooking(pendingPayload);
    }
  };

  const studioTitle =
    studios.find((location) => location.id === locationId)?.title ?? "";

  if (step === "success" && booked && service) {
    const bookedStudio =
      studios.find((location) => location.id === booked.location_id)?.title ?? "";
    return (
      // Terminal screen (#697): no back arrow — the button, the swipe and
      // the menu all close the overlay.
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Вы записаны!"
        hideClose
        swipeToClose
      >
        <div
          data-testid="individual-success"
          className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4"
        >
          {/* Palette icon */}
          <div className="w-20 h-20 rounded-full bg-[#004D56] flex items-center justify-center mb-6">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-10 h-10 text-white"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"
              />
            </svg>
          </div>

          <div className="space-y-1 text-[#555555] mb-8">
            <p className="text-base">{service.title}</p>
            <p className="text-sm">
              {formatDate(booked.start.slice(0, 10))}, {booked.start.slice(11, 16)} ·{" "}
              {formatDuration(booked.duration_minutes)}
            </p>
            <p className="text-sm">{bookedStudio}</p>
            <p className="text-lg font-semibold text-[#1a1a1a] mt-2">
              Итого: {formatPrice(booked.price)}
            </p>
          </div>

          <Button variant="primary" size="lg" onClick={onClose}>
            Закрыть
          </Button>
        </div>
      </Overlay>
    );
  }

  if (step === "auth") {
    return (
      // The panel header carries the step (arrow = back to the form); the
      // AuthScreen renders embedded — without its own top bars (#697).
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Подтвердите телефон"
        onBack={handleAuthBack}
        hideClose
        swipeToClose
      >
        <AuthScreen
          phone={phoneValue}
          otp={otp}
          onSmsVerify={handleVerifyCode}
          onCallConfirmed={handleCallConfirmed}
          onBack={handleAuthBack}
          embedded
        />
      </Overlay>
    );
  }

  return (
    <>
      {/* The private form is the first step — the panel arrow closes the
          overlay (= back onto the page). */}
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Индивидуальный мастер-класс"
        onBack={onClose}
        hideClose
        swipeToClose
      >
      {optionsUnavailable ? (
        <p
          data-testid="individual-unavailable"
          className="text-sm text-[#555555] text-center py-10"
        >
          {UNAVAILABLE_MESSAGE}
        </p>
      ) : (
        <>
          {/* The chosen service and studio as the form fills in */}
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-lg bg-[#004D56]/10 flex items-center justify-center flex-shrink-0">
              <svg
                className="w-8 h-8 text-[#004D56]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"
                />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-medium text-[#1a1a1a]">
                Индивидуальный мастер-класс
              </h3>
              <p className="text-sm text-[#555555]">В удобное для вас время</p>
              {studioTitle && <p className="text-sm text-[#555555]">{studioTitle}</p>}
            </div>
          </div>

          <div className="space-y-4 mb-6">
            <div>
              <label htmlFor="individual-service" className={LABEL_CLASS}>
                Мастер-класс
              </label>
              <select
                id="individual-service"
                data-testid="individual-service"
                value={serviceId}
                disabled={!options}
                onChange={(e) => {
                  setServiceId(e.target.value);
                  setTime(""); // another duration — another start list
                }}
                className={INPUT_CLASS}
              >
                <option value="">{options ? "Выберите мастер-класс" : "…"}</option>
                {options?.services.map((item) => (
                  <option key={item.service_id} value={item.service_id}>
                    {/* #831: without the price — the «Итого» line is the only
                        price on the form */}
                    {`${item.title} — ${formatDuration(item.duration_minutes)}`}
                  </option>
                ))}
              </select>
              {submitted && !serviceId && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <span className={LABEL_CLASS}>Студия</span>
              {/* #831: collapsed trigger — the full list (with descriptions and
                  the «О студии» links) lives in the half-screen sheet below,
                  the home filter's pattern. */}
              <button
                type="button"
                data-testid="individual-location-trigger"
                aria-haspopup="true"
                aria-expanded={locationPickerOpen}
                onClick={() => setLocationPickerOpen(true)}
                className={`${INPUT_CLASS} flex items-center justify-between gap-2 text-left ${
                  submitted && !locationId ? "border-[#C8503C]" : ""
                }`}
              >
                <span className={locationId ? "" : "text-[#888888]"}>
                  {studioTitle || "Выберите студию"}
                </span>
                <svg
                  className="w-3 h-3 flex-shrink-0 opacity-60"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {submitted && !locationId && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <label htmlFor="individual-date" className={LABEL_CLASS}>
                Дата
              </label>
              <input
                id="individual-date"
                type="date"
                data-testid="individual-date"
                min={todayKey || undefined}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setTime("");
                }}
                className={`${INPUT_CLASS} ${submitted && !date ? "border-[#C8503C]" : ""}`}
              />
              {submitted && !date && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <label htmlFor="individual-time" className={LABEL_CLASS}>
                Время
              </label>
              <select
                id="individual-time"
                data-testid="individual-time"
                value={time}
                disabled={!service || slots.length === 0}
                onChange={(e) => setTime(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">{options ? "Выберите время" : "…"}</option>
                {slots.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
              {submitted && !timeValid && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
              {service && date && slots.length === 0 && (
                <p data-testid="individual-no-slots" className="text-xs text-[#888888] mt-1">
                  {NO_SLOTS_MESSAGE}
                </p>
              )}
            </div>

            <div>
              <p className="mb-1 font-semibold text-[#1a1a1a]">Гостей: {1 + extraAdults + extraKids}</p>
              <button
                type="button"
                aria-expanded={extraGuestsOpen}
                aria-controls="individual-extra-guests"
                onClick={() => setExtraGuestsOpen((open) => !open)}
                className="flex w-full items-center justify-between gap-2 py-2 text-left text-sm font-medium text-[#555555]"
              >
                Указать дополнительных гостей
                <svg
                  aria-hidden="true"
                  className={`h-3 w-3 shrink-0 transition-transform ${extraGuestsOpen ? "rotate-180" : ""}`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              <div id="individual-extra-guests" hidden={!extraGuestsOpen}>
                <div className="overflow-hidden rounded-xl">
                  <TariffCounter
                    label="Дети от 6 до 12 лет"
                    price={kidTariff?.price ?? null}
                    value={extraKids}
                    onChange={setExtraKids}
                    max={kidsMax}
                    testId="individual-extra-kids"
                  />
                  <TariffCounter
                    label="Взрослые и дети от 12 лет"
                    price={adultTariff?.price ?? null}
                    value={extraAdults}
                    onChange={setExtraAdults}
                    max={adultsMax}
                    testId="individual-extra-adults"
                  />
                </div>
                {(!service || locationCapacity === null) && (
                  <p className="mt-1 text-xs text-[#888888]">
                    Выберите мастер-класс и студию — от вместимости студии зависит число гостей
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* The price of the chosen service — the individual tariff billed
              for one guest (#831); the extras add the group tariffs (#832) */}
          {service && (
            <div className="mb-6 text-lg font-semibold text-[#1a1a1a]" data-testid="individual-total">
              Итого:{" "}
              {formatPrice(
                service.tariff.price +
                  extraAdults * (adultTariff?.price ?? 0) +
                  extraKids * (kidTariff?.price ?? 0),
              )}
              {extraAdults === 0 && extraKids === 0 && " · за одного гостя"}
            </div>
          )}

          {/* Contact form — the group booking's set of props (#759) */}
          <div className="mb-6">
            <ContactForm
              onValidityChange={setIsFormValid}
              submitted={submitted}
              name={contactNameValue}
              onNameChange={(value) => {
                setNameTouched(true);
                setContactName(value);
              }}
              phone={phoneValue}
              onPhoneChange={(value) => {
                setPhoneTouched(true);
                setFormPhone(value);
              }}
              phoneConfirmed={phoneMatchesSession}
              comment={comment}
              onCommentChange={setComment}
            />
          </div>

          {/* Booking refusal: the line + a retry for a network failure */}
          {submission.error && (
            <div
              data-testid="individual-error"
              className="mb-4 rounded-lg border border-[#C8503C]/40 bg-[#C8503C]/5 px-4 py-3"
            >
              <p className="text-sm text-[#C8503C] mb-3">{submission.error}</p>
              {submission.canRetry && (
                <Button variant="outline" size="sm" onClick={handleRetry}>
                  Отправить еще раз
                </Button>
              )}
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="w-full"
            testId="individual-submit"
          >
            Записаться
          </Button>
        </>
      )}
      </Overlay>

      {/* #831: the studio list — the home filter's half-screen sheet; a pick
          closes it. A SIBLING of the form panel, not a child: the panel is a
          transformed ancestor, and a `fixed` descendant would position
          against the panel instead of the viewport. */}
      <Overlay
        isOpen={locationPickerOpen}
        onClose={() => setLocationPickerOpen(false)}
        size="half"
        title="Выберите локацию"
        swipeToClose
        expandOnSwipe
        panelTestId="individual-location-panel"
      >
        <div data-testid="individual-location-list">
          <LocationPickerList
            locations={studios}
            allSelected={false}
            selectedLocation={locationId || null}
            onPick={(id) => {
              if (id) setLocationId(id);
              setLocationPickerOpen(false);
            }}
            onNavigate={() => setLocationPickerOpen(false)}
          />
        </div>
      </Overlay>
    </>
  );
}

export default BookingPrivateOverlay;
