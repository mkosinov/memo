"use client";

/** Terminal/live phases the screen renders; `confirmed` unmounts it. */
export type AuthCallScreenPhase = "calling" | "expired" | "invalid";

export interface AuthCallScreenProps {
  /** The number the client calls — strictly `+7XXXXXXXXXX` (the tel: href). */
  phone: string;
  /** Visible display form, e.g. `+7 999 555-22-55`. */
  pretty: string;
  /** Whole seconds until the window closes (мм:сс display). */
  secondsLeft: number | null;
  phase: AuthCallScreenPhase;
  /** True while the refresh initiate is in flight — «Обновить» disables. */
  initiating: boolean;
  /** «Обновить» (both dead phases): re-initiate with the same number —
   * a fresh handle and window. */
  onRetry: () => void;
  /** Optional «←» in the header (rendered only when provided); back to
   * the caller's surface. */
  onBack?: () => void;
}

/** мм:сс — the visible remaining-window timer (#593 рев.6). */
export function formatWindow(seconds: number): string {
  const mm = Math.floor(seconds / 60);
  const ss = seconds % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** The primary-button face shared by the tel: link and the refresh button
 * (Button.tsx primary + lg classes; the component itself is button-only,
 * so links reuse its class set). */
const PRIMARY_BUTTON_CLASSES = [
  "rounded-lg font-medium transition w-full",
  "bg-[#004D56] text-white hover:bg-[#006670]",
  "px-6 py-3 text-lg",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#004D56]",
].join(" ");

/**
 * The «подтвердите звонком» screen (#593 §Фронт web, #651): in `calling` —
 * the number to dial as a primary-button-styled RFC 3966 `tel:` link (plus
 * and digits in the href, pretty text visible), the honest call facts and
 * the remaining-window timer; in the dead phases (`expired`, `invalid`) the
 * number is hidden and «Обновить» re-initiates with the same number.
 */
export function AuthCallScreen({
  phone,
  pretty,
  secondsLeft,
  phase,
  initiating,
  onRetry,
  onBack,
}: AuthCallScreenProps) {
  const dead = phase !== "calling";
  return (
    <div data-testid="auth-call-screen">
      {/* Top bar — the «←» arrow appears only when the caller provides
          onBack (booking form / cabinet phone form differ). */}
      <div className="flex items-center gap-3 mb-6">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="text-[#555555] hover:text-[#1a1a1a] text-xl transition"
            aria-label="Назад"
          >
            ←
          </button>
        )}
        <h2 className="text-xl font-semibold text-[#1a1a1a]">
          Подтвердите телефон звонком
        </h2>
      </div>

      {/* ONE persistent live slot for all phases: empty while calling,
          filled on a phase change (inserting it pre-filled would not
          announce — an a11y live region must exist first). */}
      <p
        data-testid="auth-call-status"
        role="status"
        className={dead ? "text-sm text-[#C8503C] mb-4" : undefined}
      >
        {phase === "expired"
          ? "Время вышло"
          : phase === "invalid"
            ? "Проверка недействительна — обновите, чтобы получить новый номер"
            : ""}
      </p>

      {dead ? (
        <button
          type="button"
          data-testid="auth-call-refresh"
          onClick={onRetry}
          disabled={initiating}
          className={[
            PRIMARY_BUTTON_CLASSES,
            "mb-3",
            initiating && "opacity-50 cursor-not-allowed",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          Обновить
        </button>
      ) : (
        /* The number to dial: tel: link, digits + plus in the href (#593 —
           without the plus some operators reject the call, especially from
           abroad); the visible text is the pretty form. */
        <a
          href={`tel:${phone}`}
          data-testid="auth-call-number"
          className={`${PRIMARY_BUTTON_CLASSES} mb-3 flex items-center justify-center gap-2`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="currentColor"
            className="h-5 w-5 flex-shrink-0"
          >
            <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z" />
          </svg>
          {pretty}
        </a>
      )}

      {/* Honest call facts (#593 рев.5): free incl. roaming/abroad, the
          voice message-beep, the call is dropped and never charged. */}
      <p className="text-xs text-[#888888] mb-6 text-center">
        Звонок бесплатен — в том числе в роуминге и с зарубежного номера.
        Прозвучит голосовое сообщение-гудок, звонок сбросится и не будет
        тарифицирован.
      </p>

      {phase === "calling" && (
        /* No aria-live here: the text ticks every second — a live region
           would spam screen readers. State transitions announce themselves
           via the persistent role="status" slot above. */
        <div className="text-center mb-6">
          <p className="text-xs text-[#888888] mb-1">Осталось времени</p>
          <p
            data-testid="auth-call-timer"
            className="text-2xl font-semibold text-[#1a1a1a] tabular-nums"
          >
            {formatWindow(secondsLeft ?? 0)}
          </p>
        </div>
      )}
    </div>
  );
}

export default AuthCallScreen;
