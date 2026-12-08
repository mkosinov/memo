"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AuthMethodPicker } from "./AuthMethodPicker";
import { AuthCallScreen } from "./AuthCallScreen";
import { ContactUsButton } from "./ContactUsButton";
import { ContactUsChannels } from "./ContactUsChannels";
import { OtpStep } from "./OtpStep";
import { PRIMARY_BUTTON_CLASSES } from "./primary-button";
import { useAuthMethods } from "@/app/hooks/useAuthMethods";
import { useCallAuth } from "@/app/hooks/useCallAuth";
import type { CallAuth, CallAuthPhase } from "@/app/hooks/useCallAuth";
import type { OtpLogin } from "@/app/hooks/useOtpLogin";
import type { AuthCallScreenPhase } from "./AuthCallScreen";

/** Internal branch of the auth screen. */
type AuthView = "picker" | "sms" | "call";

/** Maps the call hook's phase onto the screen's render phases (rev.9).
 *
 * - the dead ends pass through;
 * - a retry-initiate in flight keeps the LAST dead view (`previousDead` —
 *   its «Обновить» button goes disabled and the message does not change)
 *   until the new check lands;
 * - everything else — `calling`, and `confirmed`/`idle` for their single
 *   frame before the parent continues its flow — renders the live screen.
 */
export function toScreenPhase(
  phase: CallAuthPhase,
  previousDead: "expired" | "invalid" = "expired",
): AuthCallScreenPhase {
  if (phase === "expired" || phase === "invalid") return phase;
  if (phase === "initiating") return previousDead;
  return "calling";
}

/** The call-frame header (rev.9): the «←» arrow only when the caller wants
 * it (booking form — yes; cabinet login passes backButton=false — its way
 * back is the bar's «← Вернуться к вводу телефона»), + the call title. */
function CallFrameHeader({
  backButton,
  onBack,
}: {
  backButton: boolean;
  onBack: () => void;
}) {
  return (
    <div className="flex items-center gap-3 mb-6">
      {backButton && (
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
  );
}

export interface AuthScreenProps {
  /** The phone being confirmed (existing field's value; normalized per method). */
  phone: string;
  /** The SMS-branch hook instance (useOtpLogin from the caller — shared wiring). */
  otp: OtpLogin;
  /** The SMS code step's verify — the caller continues its own flow. */
  onSmsVerify: (code: string) => void;
  /** The call branch confirmed — the session cookie is already set by the poll. */
  onCallConfirmed: () => void;
  /** Back to the caller's surface (booking form / cabinet phone form). */
  onBack: () => void;
  /** The «←» arrow on the call frame (rev.9): the booking form keeps it
   * (default true); the cabinet login passes false — the bar's «← Вернуться
   * к вводу телефона» takes over. */
  backButton?: boolean;
  /** A prechosen method applied at mount (rev.9 — the cabinet login passes
   * "call": one button, the picker never renders): "sms" opens the code
   * step, "call" initiates at once. null/undefined (default) → the method
   * picker, as in the booking form. */
  initialMethod?: "sms" | "call" | null;
  /** #697: inside the booking-flow overlay the PANEL header (back arrow +
   * step title + menu) replaces this screen's own top bars — every view
   * renders header-less content. The standalone cabinet login never passes
   * it and keeps its headers. */
  embedded?: boolean;
}

/**
 * The single client-auth screen (#593 §Фронт web, rev.9) shared by the
 * booking form (BookingActivityOverlay's `auth` step: the method picker,
 * `backButton` on) and the cabinet login (one call button: `initialMethod`
 * "call", `backButton` off — the next task wires it). The call branch has
 * three frames in `view === "call"`: the launching skeleton («Запускаем
 * звонок…») while no check exists yet, the error frame with «Обновить» on a
 * transport refusal (the picker does NOT return), and AuthCallScreen for a
 * live check. The bottom bar («Связаться с нами», plus «← Вернуться к вводу
 * телефона» without `backButton`) is present on every view: who cannot log
 * in still reaches the administrator.
 */
export function AuthScreen({
  phone,
  otp,
  onSmsVerify,
  onCallConfirmed,
  onBack,
  backButton = true,
  initialMethod = null,
  embedded = false,
}: AuthScreenProps) {
  const registry = useAuthMethods();
  const call: CallAuth = useCallAuth();
  // Destructured for the stable-callback deps below (the `call` object is a
  // fresh literal every render; `initiate` itself is ref-stable in the hook).
  const { initiate: initiateCallCheck, retry: retryCallCheck } = call;
  // rev.9: the prechosen call method skips the picker — the initial view IS
  // the call frame, so the picker never renders (not even one frame).
  const [view, setView] = useState<AuthView>(
    initialMethod === "call" ? "call" : initialMethod === "sms" ? "sms" : "picker",
  );

  // `confirmed` continues the caller's flow exactly once per check (handle):
  // the parent unmounts this screen as it switches its own step.
  const firedHandleRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      call.phase === "confirmed" &&
      call.call !== null &&
      firedHandleRef.current !== call.call.handle
    ) {
      firedHandleRef.current = call.call.handle;
      onCallConfirmed();
    }
  }, [call.phase, call.call, onCallConfirmed]);

  // The LAST dead phase, for toScreenPhase: while a retry «Обновить» is in
  // flight the screen keeps showing it (the message does not change, the
  // button is disabled) instead of snapping to a default dead view.
  const lastDeadRef = useRef<"expired" | "invalid">("expired");
  if (call.phase === "expired" || call.phase === "invalid") {
    lastDeadRef.current = call.phase;
  }

  // An initiate has run at least once → «Обновить» can use the hook's retry
  // (same number); before that (unreachable through the UI — the error frame
  // implies a prior attempt), a full select with the prop phone.
  const everInitiatedRef = useRef(false);

  const handleSelectCall = useCallback(async () => {
    // rev.9: the view moves to the call frame at once (the launching
    // skeleton covers the flight); a transport refusal lands on the frame's
    // error + «Обновить» — the picker does not return.
    everInitiatedRef.current = true;
    setView("call");
    await initiateCallCheck(phone);
  }, [initiateCallCheck, phone]);

  // The prechosen call method (rev.9, cabinet login): applied once at mount —
  // the initial view is already "call", the skeleton covers the flight.
  const autoInitiatedRef = useRef(false);
  useEffect(() => {
    if (initialMethod !== "call" || autoInitiatedRef.current) return;
    autoInitiatedRef.current = true;
    void handleSelectCall();
  }, [initialMethod, handleSelectCall]);

  const handleCallRefresh = useCallback(() => {
    if (!everInitiatedRef.current) {
      void handleSelectCall();
      return;
    }
    void retryCallCheck();
  }, [handleSelectCall, retryCallCheck]);

  // #777: a single available method needs no chooser (owner's rule) — once
  // the registry resolves with exactly one available method, the screen goes
  // straight to it: sms → code entry, call → initiate at once (the rev.9
  // prechosen path). Two or more → the picker as before; zero → the picker's
  // own dead end. Fires once per screen: after a manual back to the picker
  // the single row stays visible and can be re-picked (no dead-loop back).
  const autoSelectedRef = useRef(false);
  useEffect(() => {
    if (view !== "picker" || registry.isPending || autoSelectedRef.current) return;
    if (registry.availableMethods.length !== 1) return;
    autoSelectedRef.current = true;
    if (registry.availableMethods[0].id === "call") {
      void handleSelectCall();
    } else {
      setView("sms");
    }
  }, [view, registry.isPending, registry.availableMethods, handleSelectCall]);

  const backToPicker = () => {
    call.reset();
    setView("picker");
  };

  return (
    <div>
      {view === "call" && call.call !== null ? (
        <AuthCallScreen
          phone={call.call.phone}
          pretty={call.call.pretty}
          secondsLeft={call.secondsLeft}
          phase={toScreenPhase(call.phase, lastDeadRef.current)}
          initiating={call.phase === "initiating"}
          onRetry={() => void retryCallCheck()}
          onBack={embedded ? undefined : backButton ? onBack : undefined}
          hideHeader={embedded}
        />
      ) : view === "call" && call.error !== null ? (
        /* The transport-refusal frame (rev.9): the call screen's frame with
           the step-local error; «Обновить» re-initiates with the same number. */
        <div>
          {!embedded && <CallFrameHeader backButton={backButton} onBack={onBack} />}
          <p
            data-testid="otp-step-error"
            role="alert"
            className="text-sm text-[#C8503C] mb-4"
          >
            {call.error}
          </p>
          <button
            type="button"
            data-testid="auth-call-refresh"
            onClick={handleCallRefresh}
            className={PRIMARY_BUTTON_CLASSES}
          >
            Обновить
          </button>
        </div>
      ) : view === "call" ? (
        /* The launching skeleton (rev.9): same frame, no check yet — the
           initiate is in flight (or about to start). */
        <div data-testid="auth-call-launching">
          {!embedded && <CallFrameHeader backButton={backButton} onBack={onBack} />}
          <p className="text-sm text-[#555555]" role="status">
            Запускаем звонок…
          </p>
        </div>
      ) : view === "sms" ? (
        <OtpStep
          phone={phone}
          requesting={otp.stage === "requesting"}
          codeSent={otp.stage === "entering" || otp.stage === "verifying"}
          verifying={otp.stage === "verifying"}
          error={otp.error}
          devCode={otp.devCode}
          onRequestCode={() => void otp.requestCode(phone)}
          onVerify={onSmsVerify}
          onBack={backToPicker}
          hideHeader={embedded}
        />
      ) : (
        <div>
          {/* Top bar — the panel header replaces it in the booking flow
              overlay (#697, embedded) */}
          {!embedded && (
            <div className="flex items-center gap-3 mb-6">
              <button
                type="button"
                onClick={onBack}
                className="text-[#555555] hover:text-[#1a1a1a] text-xl transition"
                aria-label="Назад"
              >
                ←
              </button>
              <h2 className="text-xl font-semibold text-[#1a1a1a]">
                Подтвердите телефон
              </h2>
            </div>
          )}

          <p className="text-sm text-[#555555] mb-6">
            Выберите, как подтвердить телефон{" "}
            <span className="font-medium text-[#1a1a1a]">{phone}</span>
          </p>

          <AuthMethodPicker
            methods={registry.methods}
            loading={registry.isPending}
            onSelectCall={() => void handleSelectCall()}
            onSelectSms={() => setView("sms")}
          />
        </div>
      )}

      {/* The bottom bar (rev.9; #648) — on every view: back to the phone form
          (cabinet, backButton={false}) and the contacts. #778: on the call
          view the «Всегда на связи» block is visible outright (a call is
          already running — nothing to disclose); the other views keep the
          «Связаться с нами» disclosure (#593). The bar wraps: the block takes
          a full line under the row. */}
      <div className="mt-6 pt-6 border-t border-[#E0E0E1] flex flex-wrap items-center gap-x-4 gap-y-3">
        {!backButton && (
          <button
            type="button"
            data-testid="auth-back-to-phone"
            onClick={onBack}
            className="text-sm text-[#555555] hover:text-[#1a1a1a] transition"
          >
            ← Вернуться к вводу телефона
          </button>
        )}
        {view === "call" ? (
          <div
            data-testid="contact-channels"
            className="w-full basis-full rounded-lg border border-[#E0E0E1] bg-[#F5F5F4] p-4"
          >
            <ContactUsChannels />
          </div>
        ) : (
          <ContactUsButton className="ml-auto" />
        )}
      </div>
    </div>
  );
}

export default AuthScreen;
