"use client";

import { useEffect, useRef, useState } from "react";
import { logout } from "@memo/api-client";
import { isValidPhoneNumber } from "libphonenumber-js";
import { useClientSession } from "./useClientSession";
import type { ClientSession } from "./useClientSession";
import { useOtpLogin } from "./useOtpLogin";
import type { OtpLogin } from "./useOtpLogin";
import { maskRuPhone } from "@/app/lib/model/domain/phones";
import {
  pushCabinetAuthMarker,
  isCabinetAuthMarker,
  extinguishCabinetAuthMarker,
} from "@/app/lib/cabinetAuthHistory";

/** The method ids the auth screen knows (registry `AuthMethod.id` minus the
 * `sms_otp` wire name — the UI calls it «sms»). */
export type PreferredAuthMethod = "sms" | "call";

/** Rewrites a trunk-«8» phone to the «+7 …» display form (#651): an 11-digit
 * number with a leading «8» → `maskRuPhone("+7" + the national part)`.
 * Anything else is returned unchanged — in particular a «+7…» input is NOT
 * re-masked here (the live mask is the input field's job). */
export function rewriteTrunk8(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) {
    return maskRuPhone(`+7${digits.slice(1)}`);
  }
  return phone;
}

/** The cabinet login/logout wiring (#523 shell, extracted for reuse by the
 * section screens #513): session detection + the phone → auth step flow +
 * logout. Pure wiring — the markup lives in CabinetLogin/CabinetSessionCard.
 * Spec rev.9 (#651): the cabinet signs in with one button — a call, so
 * `preferredMethod` is always "call". The phone field validates on submit:
 * a trunk-«8» number is rewritten to the «+7 …» form (`rewriteTrunk8`), an
 * empty or invalid number surfaces as `phoneError` — visible to the user —
 * instead of being silently ignored. */
export interface CabinetAuth {
  session: ClientSession;
  otp: OtpLogin;
  /** Login sub-step: the phone form or the auth screen. */
  step: "login" | "auth";
  phone: string;
  /** Each input clears `phoneError` — typing means the phone is being fixed. */
  setPhone: (phone: string) => void;
  /** The phone-field error from the last submit — the field shows it to the user. */
  phoneError: string | null;
  /** The auth-screen method — the cabinet signs in by call only (rev.9:
   *  the form sets "call" at submit; there is no picker and no sms path in
   *  the cabinet). */
  preferredMethod: PreferredAuthMethod | null;
  setPreferredMethod: (method: PreferredAuthMethod | null) => void;
  /** Phone-form submit: rewrites a trunk-«8» number, validates — advances
   *  to the auth screen or sets `phoneError`. */
  submitPhone: () => void;
  /** Back from the auth screen to the phone form (resets the auth state
   *  and the field error). */
  backToPhone: () => void;
  /** Auth confirmed (any method) — refresh the session; the screen flips. */
  handleAuthConfirmed: () => void;
  /** OTP verify — on success refreshes the session (screen flips). */
  verifyCode: (code: string) => Promise<void>;
  /** «Выйти»: drops the session cookie and returns to the login form. */
  handleLogout: () => Promise<void>;
}

export function useCabinetAuth(): CabinetAuth {
  const session = useClientSession(true);
  const otp = useOtpLogin();
  const [phone, setPhoneState] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [step, setStep] = useState<"login" | "auth">("login");
  const [preferredMethod, setPreferredMethod] =
    useState<PreferredAuthMethod | null>(null);

  /** The live step for the popstate handler (registered once at mount) —
   *  a closure would see only the mount-time value. */
  const stepRef = useRef(step);
  stepRef.current = step;
  /** R3: an auth confirmation is in flight — popstate must not reset anything. */
  const authDoneRef = useRef(false);
  /** R3: the refresh deferred until the marker-absorbing popstate arrives. */
  const pendingRefreshRef = useRef(false);
  /** R3 fallback: fires the refresh if popstate never came. */
  const refreshFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRefreshFallback = () => {
    if (refreshFallbackRef.current !== null) {
      clearTimeout(refreshFallbackRef.current);
      refreshFallbackRef.current = null;
    }
  };

  /** Every input clears the field error — typing means the phone is being fixed. */
  const setPhone = (value: string) => {
    setPhoneState(value);
    setPhoneError(null);
  };

  const submitPhone = () => {
    const normalized = rewriteTrunk8(phone);
    if (!normalized.trim()) {
      setPhoneError("Введите номер телефона");
      return;
    }
    if (!isValidPhoneNumber(normalized, "RU")) {
      setPhoneError("Некорректный номер — введите его в формате +7 999 123-45-67");
      return;
    }
    setPhone(normalized);
    setStep("auth");
    // R1: the marker entry the browser Back will consume to return here.
    pushCabinetAuthMarker();
  };

  const backToPhone = () => {
    otp.reset();
    setPhoneError(null);
    setStep("login");
    // R4: eat the marker entry itself. The reset above is synchronous, so the
    // popstate lands on step «login» and keeps hands off the state.
    if (isCabinetAuthMarker(window.history.state)) {
      window.history.back();
    }
  };

  /** The call branch confirmed (#593): the status poll already set the
   *  client-session cookie — refresh and let the redirect take over. */
  const handleAuthConfirmed = () => {
    authDoneRef.current = true;
    if (isCabinetAuthMarker(window.history.state)) {
      // R3: absorb the marker entry first, refresh from the popstate — the
      // page redirect (a router.replace) then can't outrun the traversal.
      pendingRefreshRef.current = true;
      window.history.back();
      refreshFallbackRef.current = setTimeout(() => {
        refreshFallbackRef.current = null;
        if (!pendingRefreshRef.current) return;
        pendingRefreshRef.current = false;
        void session.refresh();
      }, 1000);
    } else {
      void session.refresh();
    }
  };

  const verifyCode = async (code: string) => {
    const verified = await otp.verify(phone, code);
    if (verified) void session.refresh();
  };

  const handleLogout = async () => {
    await logout();
    authDoneRef.current = false;
    otp.reset();
    setPhoneState("");
    setPhoneError(null);
    setStep("login");
    void session.refresh();
  };

  // R5: a marker without a live auth step (F5 on the auth screen) is dead —
  // extinguish it; then own the history traversals (R2/R3) while mounted.
  useEffect(() => {
    extinguishCabinetAuthMarker();
    const onPopState = (event: PopStateEvent) => {
      // R3 first: the auth-confirmed traversal only delivers the refresh —
      // nothing may reset while the redirect is being armed.
      if (authDoneRef.current) {
        if (pendingRefreshRef.current) {
          pendingRefreshRef.current = false;
          clearRefreshFallback();
          void session.refresh();
        }
        return;
      }
      // R2: Back out of the auth screen → the phone form, otp state dropped.
      if (stepRef.current === "auth") {
        otp.reset();
        setPhoneError(null);
        setStep("login");
        return;
      }
      // R2 «Вперёд» onto a stale marker: extinguish it, stay on the form.
      if (isCabinetAuthMarker(event.state)) {
        extinguishCabinetAuthMarker();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      clearRefreshFallback();
    };
  }, [otp.reset, session.refresh]);

  return {
    session,
    otp,
    step,
    phone,
    setPhone,
    phoneError,
    preferredMethod,
    setPreferredMethod,
    submitPhone,
    backToPhone,
    handleAuthConfirmed,
    verifyCode,
    handleLogout,
  };
}
