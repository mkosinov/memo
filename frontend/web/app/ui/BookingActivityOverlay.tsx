"use client";

import type { ActivityView } from "@/app/lib/model/view/activity";
import type { MyRecordCreate } from "@memo/api-client";
import { useState, useCallback, useEffect, useRef } from "react";
import { Overlay } from "./Overlay";
import { Button } from "./Button";
import { Counter, CounterStepper } from "./Counter";
import { ContactForm, phoneToCompact } from "./ContactForm";
import { AuthScreen } from "./AuthScreen";
import { buildMyRecordCreate, SEATS_KEY } from "@/app/lib/model/domain/booking";
import { saveClientName, useClientSession } from "@/app/hooks/useClientSession";
import { useOtpLogin } from "@/app/hooks/useOtpLogin";
import { useCreateMyRecord } from "@/app/hooks/useCreateMyRecord";

/** State of the tariffs data (#499): drives loading/error blocks in place of counters. */
export type TariffsStatus = "ready" | "loading" | "error";

export interface BookingActivityOverlayProps {
  isOpen: boolean;
  /** Form/auth step back and swipe — a step back onto the still-mounted
   * activity card (#697). */
  onClose: () => void;
  /** #697: the WHOLE flow exit — the success screen's exit clears the booking
   * AND the activity card beneath. Falls back to onClose when the caller
   * doesn't distinguish (standalone renders). */
  onExitFlow?: () => void;
  activityId: string;
  activities: ActivityView[];
  tariffsStatus?: TariffsStatus;
}

interface SeatCounter {
  id: string;
  label: string;
  /** Описание тарифа — строка под названием (решение владельца 07.12.2026). */
  description?: string;
  price: number;
  testId?: string;
}

const SEATS_LABEL = "Места";

function formatPrice(price: number): string {
  return `${price.toLocaleString("ru-RU")} ₽`;
}

/** Per-counter ceiling (#634): the SUM of all counters never exceeds the
 * activity's free slots — budget taken by the other counters lowers this
 * one's ceiling: max_i = max(0, free − (totalCount − count_i)). When free
 * is unknown (capacity missing) there is no coupling: undefined → the
 * Counter's default ceiling (99) stays. */
function counterMax(
  free: number | undefined,
  totalCount: number,
  ownCount: number,
): number | undefined {
  if (free === undefined) return undefined;
  return Math.max(0, free - (totalCount - ownCount));
}

/** Overlay content machine (#499 → #593): form → (auth step for anonymous)
 * → success. The auth step renders the shared AuthScreen (rev.9): the method
 * picker for the booking form — the SMS code or the confirmation call; there
 * is no one-time password in the call branch. */
type Step = "form" | "auth" | "success";

export function BookingActivityOverlay({
  isOpen,
  onClose,
  onExitFlow,
  activityId,
  activities,
  tariffsStatus = "ready",
}: BookingActivityOverlayProps) {
  const activity = activities.find((a) => a.id === activityId);
  const tariffs = activity?.tariffs ?? [];
  const hasTariffs = tariffs.length > 0;

  // One counter per tariff (US-1); tariff-free service gets a single seats counter (US-2).
  const counters: SeatCounter[] = hasTariffs
    ? tariffs.map((t) => ({
        id: t.id,
        label: t.title,
        description: t.description,
        price: t.price,
        testId: `tariff-counter-${t.id}`,
      }))
    : [{ id: SEATS_KEY, label: SEATS_LABEL, price: 0 }];

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [isFormValid, setIsFormValid] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Contact-form state is owned here: the OTP step replaces the form without
  // losing it, and the phone/name prefills follow the session (#759, #771).
  const [contactName, setContactName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [comment, setComment] = useState("");

  // Подстановка имени (#759 §4): единственное разрешение — «клиент ещё не
  // печатал в этом поле». Ставится любым вводом и держится, пока шторка
  // открыта: введённое вручную не перетирается подстановкой (в том числе
  // после входа по коду внутри формы); напечатал и стёр — поле пустое.
  const [nameTouched, setNameTouched] = useState(false);

  // #771: телефон у вошедшего РЕДАКТИРУЕМЫЙ (блокировка #499 отменена).
  // Пока поле не тронуто — значение равно телефону сессии; тронул —
  // значение живёт в formPhone, и submit сравнивает его с сессией.
  const [phoneTouched, setPhoneTouched] = useState(false);

  // #771: имя на момент «Записаться». При смене номера продолжение после
  // входа читает УЖЕ новую сессию, чья карточка пуста — заморозка здесь
  // несёт введённое (или подставленное) имя в PUT новой учётки, как и
  // для анонима. Ref — читается асинхронным продолжением, рендер не ждёт.
  const pendingNameRef = useRef("");

  const session = useClientSession(isOpen && !!activity);
  const otp = useOtpLogin();
  const submission = useCreateMyRecord();

  const [step, setStep] = useState<Step>("form");
  /** The snapshot submitted on «Записаться» — reused by the post-login auto retry. */
  const [pendingPayload, setPendingPayload] = useState<MyRecordCreate | null>(null);

  // Full reset on open AND on activity change (#634): a stale form (counters,
  // contacts, an in-flight submission) must never leak between activities.
  // Fires only on open / activityId change — otp.reset and submission.reset
  // are stable useCallback identities, so keystrokes on the SAME activity
  // never re-trigger it.
  useEffect(() => {
    if (isOpen) {
      setStep("form");
      setCounts({});
      setContactName("");
      setNameTouched(false);
      setFormPhone("");
      setPhoneTouched(false);
      pendingNameRef.current = "";
      setComment("");
      setIsFormValid(false);
      setSubmitted(false);
      setPendingPayload(null);
      otp.reset();
      submission.reset();
    }
  }, [isOpen, activityId, otp.reset, submission.reset]);

  /** Whole-flow exit: used by every step and the success screen — booking AND card. */
  const exitFlow = onExitFlow ?? onClose;

  const authenticated = session.client !== null;
  // #771: пока поле не тронуто — телефон сессии; тронул — введённое.
  const sessionPhone = session.client?.phone ?? null;
  const phoneValue = sessionPhone !== null && !phoneTouched ? sessionPhone : formPhone;
  // Зелёная галочка (#771): «введённый номер == подтверждённый телефон
  // сессии» — компактные E.164. Отредактировал → исчезает (появляется
  // крестик очистки), вернул тот же номер → возвращается.
  const phoneMatchesSession =
    sessionPhone !== null &&
    phoneToCompact(phoneValue) === phoneToCompact(sessionPhone);

  // Подстановка имени (#759 §4): для вошедшего клиента с сохранённым именем
  // (не «не назвал себя» → null) поле заполнено, пока клиент не начал печатать.
  const contactNameValue =
    session.client !== null && !nameTouched && session.client.name !== null
      ? session.client.name
      : contactName;

  const total = counters.reduce(
    (sum, counter) => sum + (counts[counter.id] ?? 0) * counter.price,
    0,
  );
  const totalCount = counters.reduce(
    (sum, counter) => sum + (counts[counter.id] ?? 0),
    0,
  );
  const tariffsReady = tariffsStatus === "ready";
  const canSubmit =
    totalCount > 0 &&
    isFormValid &&
    !!activity &&
    tariffsReady &&
    session.status !== "checking" &&
    submission.status !== "submitting";

  const handleValidityChange = useCallback((valid: boolean) => {
    setIsFormValid(valid);
  }, []);

  const handleCountChange = (counterId: string, value: number) => {
    setCounts((prev) => ({ ...prev, [counterId]: value }));
  };

  /** Send (or re-send) the record; 201 → success screen, refusal → booking-error block. */
  const sendRecord = async (payload: MyRecordCreate) => {
    const ok = await submission.submit(payload);
    if (ok) setStep("success");
  };

  /** Имя уходит отдельным запросом (#759) непосредственно перед записью —
   * запись ждёт ответа запроса имени, чтобы снимок события «новая запись»
   * нёс новое имя. Отказ имени запись не блокирует (помощник не пробрасывает).
   * #771: значение берётся из заморозки на момент «Записаться» — после
   * смены номера сессия уже НОВАЯ, и prefilled-имя со старой не соберётся. */
  const sendNameThenRecord = async (payload: MyRecordCreate) => {
    await saveClientName(pendingNameRef.current, session);
    await sendRecord(payload);
  };

  const handleSubmit = () => {
    setSubmitted(true);
    if (!canSubmit || !activity) return;
    const payload = buildMyRecordCreate({
      activityId: activity.id,
      // GH #649: the request carries compact E.164 of any dictionary country
      // — idempotent for an already-compact value, «8 999 …» → «+7999…».
      phone: phoneToCompact(phoneValue),
      comment,
      counts,
      // #698: the visitors-names UI is hidden until v1.2 — every seat goes
      // anonymous (buildMyRecordCreate fills name/age with null). Имя клиента
      // уходит отдельным запросом ПЕРЕД записью (#759, sendNameThenRecord) —
      // договор записи имени не несёт.
      visitors: {},
      tariffs,
    });
    setPendingPayload(payload);
    pendingNameRef.current = contactNameValue;
    // #771: совпал с сессией → запись напрямую; не совпал (или аноним) →
    // штатный auth-шаг по введённому номеру; после подтверждения — refresh
    // сессии (вход в НОВУЮ учётку, старое устройство разлогинено бэкендом)
    // и штатное продолжение через pendingPayload.
    if (authenticated && phoneMatchesSession) {
      void sendNameThenRecord(payload);
    } else {
      setStep("auth");
    }
  };

  /** Verified: the session now exists — re-submit the pending record automatically. */
  const handleVerifyCode = async (code: string) => {
    const client = await otp.verify(phoneValue, code);
    if (!client) return; // the step shows its own error
    setStep("form");
    await session.refresh(); // the (possibly new) account's name/phone take over
    if (pendingPayload) await sendNameThenRecord(pendingPayload);
  };

  /** The call check confirmed (rev.9, #593): the poll's response set the
   * session cookie — the same continuation as a verified code: back to the
   * form (session phone) and the pending record goes out through the
   * authorized path. */
  const handleCallConfirmed = () => {
    setStep("form");
    void (async () => {
      await session.refresh();
      if (pendingPayload) await sendNameThenRecord(pendingPayload);
    })();
  };

  /** #697: the auth step's back arrow — a real step back to the form. */
  const handleAuthBack = () => {
    setStep("form");
    otp.reset();
  };

  const handleRetry = () => {
    if (pendingPayload && submission.status !== "submitting") {
      void sendRecord(pendingPayload);
    }
  };

  if (!activity) return null;

  if (step === "success") {
    const time = `${activity.dateFormatted}, ${activity.time}`;
    return (
      // Terminal step (#697): no back arrow — every exit (the button, the
      // swipe, the menu) leaves the WHOLE flow: booking AND activity card.
      <Overlay
        isOpen={isOpen}
        onClose={exitFlow}
        size="full"
        panelTestId="booking-panel"
        title="Вы записаны!"
        hideClose
        swipeToClose
      >
        <div
          data-testid="booking-success"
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
            <p className="text-base">{activity.title}</p>
            <p className="text-sm">{time} · {activity.location.title}</p>
            <p className="text-sm">
              {hasTariffs
                ? tariffs
                    .filter((t) => (counts[t.id] ?? 0) > 0)
                    .map((t) => `${t.title}: ${counts[t.id]}`)
                    .join(" · ")
                : `${SEATS_LABEL}: ${totalCount}`}
            </p>
            {hasTariffs ? (
              <p className="text-lg font-semibold text-[#1a1a1a] mt-2">
                Итого: {formatPrice(total)}
              </p>
            ) : (
              <p className="text-lg font-semibold text-[#1a1a1a] mt-2">
                Стоимость уточняется
              </p>
            )}
          </div>

          <Button variant="primary" size="lg" onClick={exitFlow}>
            Закрыть
          </Button>
        </div>
      </Overlay>
    );
  }

  if (step === "auth") {
    return (
      // #697: the panel header carries the step (arrow = back to the form);
      // the AuthScreen renders embedded — without its own top bars.
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        panelTestId="booking-panel"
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
    // Form step (#697): the arrow is a REAL step back onto the activity card —
    // the page keeps selectedActivity mounted beneath this overlay.
    // Липкий низ (решение владельца 07.12.2026): «Итого» и кнопка живут
    // вне прокручиваемой области — экран без внутреннего скролла,
    // свайп вниз от ярлычка не конфликтует с прокруткой.
    <Overlay
      isOpen={isOpen}
      onClose={onClose}
      size="full"
      panelTestId="booking-panel"
      title="Оформление записи"
      onBack={onClose}
      hideClose
      swipeToClose
      footer={
        <div className="flex items-center gap-3">
          {/* Пока тарифы грузятся/ошибка — ценовой строки нет: «Итого: 0 ₽»
              читается как настоящая цена и вводит в заблуждение. */}
          {hasTariffs && tariffsReady && (
            <div className="text-lg font-semibold text-[#1a1a1a] whitespace-nowrap">
              Итого: {formatPrice(total)}
            </div>
          )}
          {!hasTariffs && (
            <div
              data-testid="booking-price-hint"
              className="text-sm text-[#555555] whitespace-nowrap"
            >
              Стоимость уточняется
            </div>
          )}
          <Button
            variant="primary"
            size="lg"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="flex-1"
          >
            {submission.status === "submitting" ? "Отправляем…" : "Записаться"}
          </Button>
        </div>
      }
    >
      {/* Activity summary */}
      <div className="flex items-center gap-4 mb-4">
        <img
          src={activity.imageUrl}
          alt={activity.title}
          className="w-16 h-16 rounded-lg object-cover"
        />
        <div>
          <h3 className="text-base font-medium text-[#1a1a1a]">{activity.title}</h3>
          <p className="text-sm text-[#555555]">{activity.dateFormatted}, {activity.time}</p>
          <p className="text-sm text-[#555555]">{activity.location.title}</p>
        </div>
      </div>

      {/* Counters / tariffs status */}
      {!tariffsReady ? (
        <div className="mb-4" data-testid={tariffsStatus === "loading" ? "booking-tariffs-loading" : "booking-tariffs-error"}>
          {tariffsStatus === "loading" ? (
            <p className="text-sm text-[#555555]">Загрузка тарифов…</p>
          ) : (
            <p className="text-sm text-[#C8503C]">
              Не удалось загрузить тарифы. Попробуйте позже.
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Выбор мест по тарифам (решения владельца 07.12.2026, стиль
              строки — 09.12.2026 #799): подзаголовок группы; строка тарифа =
              степпер-«таблетка» слева, название 14 px с описанием в центре,
              справа — сумма ПО ЭТОЙ строке (человек × цена) и мелко цена за
              человека («/ чел.»); выбранная строка (счётчик > 0) мягко
              подсвечена, подсветки соседних строк сливаются в единую область
              (обёртка без зазоров скругляет края группы). Для услуги без
              тарифов — прежний счётчик «Места». */}
          {hasTariffs && (
            <p className="text-sm font-medium text-[#1a1a1a] mb-3">Укажите количество мест:</p>
          )}
          <div className="rounded-xl overflow-hidden mb-4">
            {counters.map((counter) =>
              hasTariffs ? (
                <div
                  key={counter.id}
                  className={[
                    "flex items-center gap-3 px-2 py-2 transition-colors",
                    (counts[counter.id] ?? 0) > 0 ? "bg-[#004D56]/5" : "",
                  ].join(" ")}
                  data-testid={counter.testId}
                >
                  <CounterStepper
                    value={counts[counter.id] ?? 0}
                    onChange={(value) => handleCountChange(counter.id, value)}
                    max={counterMax(activity.free, totalCount, counts[counter.id] ?? 0)}
                    min={0}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-[#1a1a1a] leading-5">{counter.label}</div>
                    {counter.description && (
                      <div className="text-xs text-[#888888] leading-4 mt-0.5">{counter.description}</div>
                    )}
                  </div>
                  <div className="text-right flex-shrink-0">
                    <div className="text-base font-semibold text-[#1a1a1a] whitespace-nowrap tabular-nums">
                      {formatPrice((counts[counter.id] ?? 0) * counter.price)}
                    </div>
                    <div className="text-xs text-[#888888] whitespace-nowrap">
                      {formatPrice(counter.price)} / чел.
                    </div>
                  </div>
                </div>
              ) : (
                <Counter
                  key={counter.id}
                  label={counter.label}
                  testId={counter.testId}
                  value={counts[counter.id] ?? 0}
                  onChange={(value) => handleCountChange(counter.id, value)}
                  max={counterMax(activity.free, totalCount, counts[counter.id] ?? 0)}
                  min={0}
                />
              ),
            )}
          </div>
        </>
      )}

      {/* Contact form */}
      <div className="mb-4">
        <ContactForm
          onValidityChange={handleValidityChange}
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

      {/* Booking refusal (US-3): message + re-send */}
      {submission.status === "error" && submission.error && (
        <div
          data-testid="booking-error"
          className="mb-4 rounded-lg border border-[#C8503C]/40 bg-[#C8503C]/5 px-4 py-3"
        >
          <p className="text-sm text-[#C8503C] mb-3">{submission.error}</p>
          <Button variant="outline" size="sm" onClick={handleRetry}>
            Отправить еще раз
          </Button>
        </div>
      )}
    </Overlay>
  );
}

export default BookingActivityOverlay;
