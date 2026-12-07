"use client";

import { useState, useCallback, useEffect } from "react";
import { Overlay } from "./Overlay";
import { Button } from "./Button";
import { ContactForm, phoneToCompact } from "./ContactForm";
import { createPrivateBookingView } from "@/app/lib/model/view/booking";
import type { PrivateBookingView } from "@/app/lib/model/view/booking";

const MATERIAL_OPTIONS = [
  "Не определились",
  "Акрил",
  "Масло",
  "Акварель",
  "Керамика",
] as const;

/** Маски полей даты/времени: российский формат на любой локали устройства
 * (решение владельца 07.12.2026). Текст ввода сжимается до цифр, точки
 * и двоеточие расставляются сами. */
function maskDateInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join(".");
}

function maskTimeInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 4);
  return [digits.slice(0, 2), digits.slice(2, 4)].filter(Boolean).join(":");
}

const isDateComplete = (v: string) => /^\d{2}\.\d{2}\.\d{4}$/.test(v);
const isTimeComplete = (v: string) => /^\d{2}:\d{2}$/.test(v);

export interface BookingPrivateOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  preferredDate?: string;
  preferredLocation?: string;
  /** Prefill for the editable «Материал» input — first linked material title (GH #223 §9). */
  defaultMaterial?: string;
}

export function BookingPrivateOverlay({ isOpen, onClose, preferredDate, preferredLocation, defaultMaterial }: BookingPrivateOverlayProps) {
  const [booking, setBooking] = useState<PrivateBookingView>(() =>
    createPrivateBookingView(preferredDate, preferredLocation, defaultMaterial),
  );
  const [isFormValid, setIsFormValid] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Reset model when overlay opens with new pre-fill
  useEffect(() => {
    if (isOpen) {
      setBooking(createPrivateBookingView(preferredDate, preferredLocation, defaultMaterial));
      setIsSuccess(false);
      setSubmitted(false);
    }
  }, [isOpen, preferredDate, preferredLocation, defaultMaterial]);

  const individualFieldsValid = isDateComplete(booking.date) && isTimeComplete(booking.time);
  const canSubmit = isFormValid && individualFieldsValid;

  // The prefill (first linked material title) must appear among the options even
  // when it is not part of the standard list; the field stays editable as before.
  const materialOptions =
    booking.material && !(MATERIAL_OPTIONS as readonly string[]).includes(booking.material)
      ? [booking.material, ...MATERIAL_OPTIONS]
      : MATERIAL_OPTIONS;

  const handleValidityChange = useCallback((valid: boolean) => {
    setIsFormValid(valid);
  }, []);

  const updateModel = useCallback((patch: Partial<PrivateBookingView>) => {
    setBooking((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSubmit = () => {
    setSubmitted(true);
    if (canSubmit) {
      // GH #649: the phone is stored compact E.164 before the request is
      // assembled — idempotent for an already-compact value, «8 999 …» → «+7999…».
      setBooking((prev) => ({ ...prev, phone: phoneToCompact(prev.phone) }));
      setIsSuccess(true);
    }
  };

  const handleBack = () => {
    onClose();
  };

  if (isSuccess) {
    return (
      // Terminal screen (#697): no back arrow — the button, the swipe and the
      // menu all close the overlay (the private form is its own flow).
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Вы записаны!"
        hideClose
        swipeToClose
      >
        <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4">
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
            <p className="text-base">Индивидуальный мастер-класс</p>

            <p className="text-sm">{booking.date} {booking.time}</p>
            <p className="text-sm">Материал: {booking.material}</p>
            <p className="text-lg font-semibold text-[#1a1a1a] mt-2">
              Итого: {booking.price.toLocaleString("ru-RU")} ₽
            </p>
          </div>

          <Button variant="primary" size="lg" onClick={onClose}>
            Готово
          </Button>
        </div>
      </Overlay>
    );
  }

  return (
    // #697: the private form is the FIRST and only step — the panel arrow
    // closes the overlay (= back onto the page).
    <Overlay
      isOpen={isOpen}
      onClose={onClose}
      size="full"
      title="Индивидуальный мастер-класс"
      onBack={handleBack}
      hideClose
      swipeToClose
    >
      {/* Activity summary */}
      <div className="flex items-center gap-4 mb-6">
        <div className="w-16 h-16 rounded-lg bg-[#004D56]/10 flex items-center justify-center flex-shrink-0">
          <svg className="w-8 h-8 text-[#004D56]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42" />
          </svg>
        </div>
        <div>
          <h3 className="text-base font-medium text-[#1a1a1a]">Индивидуальный мастер-класс</h3>
          <p className="text-sm text-[#555555]">В удобное для вас время</p>
          <p className="text-sm text-[#555555]">Любая студия</p>
        </div>
      </div>

      {/* Date, time, material. Дата и время — текстовые поля с маской
          ДД.ММ.ГГГГ / ЧЧ:ММ (решение владельца 07.12.2026): нативные
          input[type=date|time] рисуют формат по локали устройства
          (американский MM/DD/YYYY и AM/PM), маска даёт российский формат
          на любом устройстве. */}
      <div className="space-y-4 mb-6">
        <div className="flex gap-3">
          <div className="flex-1">
            <label className="block text-sm font-medium text-[#555555] mb-1">Дата</label>
            <input
              type="text"
              inputMode="numeric"
              placeholder="ДД.ММ.ГГГГ"
              maxLength={10}
              value={booking.date}
              onChange={(e) => updateModel({ date: maskDateInput(e.target.value) })}
              className={[
                "w-full rounded-lg border px-3 py-2 text-sm transition",
                "border-[#E0E0E1] text-[#1a1a1a]",
                "focus:border-[#004D56] focus:outline-none",
                submitted && !isDateComplete(booking.date) ? "border-[#C8503C]" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            />
            {submitted && !isDateComplete(booking.date) && (
              <p className="text-xs text-[#C8503C] mt-1">Обязательное поле</p>
            )}
          </div>
          <div className="flex-1">
            <label className="block text-sm font-medium text-[#555555] mb-1">Время</label>
            <input
              type="text"
              inputMode="numeric"
              placeholder="ЧЧ:ММ"
              maxLength={5}
              value={booking.time}
              onChange={(e) => updateModel({ time: maskTimeInput(e.target.value) })}
              className={[
                "w-full rounded-lg border px-3 py-2 text-sm transition",
                "border-[#E0E0E1] text-[#1a1a1a]",
                "focus:border-[#004D56] focus:outline-none",
                submitted && !isTimeComplete(booking.time) ? "border-[#C8503C]" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            />
            {submitted && !isTimeComplete(booking.time) && (
              <p className="text-xs text-[#C8503C] mt-1">Обязательное поле</p>
            )}
          </div>
        </div>
        <div>
          <label className="block text-sm font-medium text-[#555555] mb-1">
            Материал
          </label>
          <select
            value={booking.material}
            onChange={(e) => updateModel({ material: e.target.value })}
            className="w-full rounded-lg border border-[#E0E0E1] px-3 py-2 text-sm text-[#1a1a1a] transition focus:border-[#004D56] focus:outline-none"
          >
            {materialOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Total + footnote */}
      <div className="mb-6">
        <div className="text-lg font-semibold text-[#1a1a1a]">
          Итого: {booking.price.toLocaleString("ru-RU")} ₽
        </div>
        <p className="text-xs text-[#888888] mt-1">
          Стоимость указана на 1 участника. Дополнительные гости — по стандартным тарифам (зависит от материала)
        </p>
      </div>

      {/* Contact form — controlled via model */}
      <div className="mb-6">
        <ContactForm
          onValidityChange={handleValidityChange}
          submitted={submitted}
          name={booking.name}
          onNameChange={(n) => updateModel({ name: n })}
          phone={booking.phone}
          onPhoneChange={(p) => updateModel({ phone: p })}
          confirmation={booking.confirmationMethod}
          onConfirmationChange={(m) => updateModel({ confirmationMethod: m as PrivateBookingView["confirmationMethod"] })}
        />
      </div>

      {/* Submit button */}
      <Button
        variant="primary"
        size="lg"
        onClick={handleSubmit}
        disabled={!canSubmit}
        className="w-full"
      >
        Записаться
      </Button>
    </Overlay>
  );
}

export default BookingPrivateOverlay;
