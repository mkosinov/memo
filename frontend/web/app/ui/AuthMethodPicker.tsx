"use client";

import type { AuthMethod } from "@memo/api-client";
import { OTP_UNAVAILABLE_MESSAGE } from "@/app/hooks/useOtpLogin";

export interface AuthMethodPickerProps {
  /** The raw `GET /auth/methods` registry — the picker shows only `available`. */
  methods: AuthMethod[];
  loading: boolean;
  onSelectCall: () => void;
  onSelectSms: () => void;
}

/** The method buttons' shared face (rev.9: a plain choice — no preselection
 *  highlight; the cabinet login no longer renders the picker at all). */
const CALL_BUTTON_CLASSES =
  "w-full rounded-lg px-6 py-3 text-lg font-medium transition bg-[#004D56] text-white hover:bg-[#006670]";

const SMS_BUTTON_CLASSES =
  "w-full rounded-lg px-6 py-3 text-lg font-medium transition border border-[#004D56] text-[#004D56] hover:bg-[#004D56] hover:text-white";

/**
 * The client-auth method picker (#593 §Фронт web): honest availability from
 * the backend registry — a method whose transport is off is not offered.
 * Empty registry (or a failed fetch — the caller passes `[]`) → the
 * «Вход временно недоступен» dead end with the «Связаться» panel beside it.
 *
 * Sole placement (rev.9, #651): the booking form's auth step. The cabinet
 * login opens the call view directly — no picker, no registry prefetch.
 */
export function AuthMethodPicker({
  methods,
  loading,
  onSelectCall,
  onSelectSms,
}: AuthMethodPickerProps) {
  if (loading) {
    return (
      <p className="text-sm text-[#555555]" data-testid="auth-methods-loading">
        Загрузка…
      </p>
    );
  }

  const available = methods.filter((m) => m.available);
  if (available.length === 0) {
    return (
      <p
        className="text-sm text-[#555555]"
        data-testid="auth-methods-unavailable"
      >
        {OTP_UNAVAILABLE_MESSAGE}
      </p>
    );
  }

  return (
    <div className="space-y-3" data-testid="auth-method-picker">
      {available.some((m) => m.id === "call") && (
        <button
          type="button"
          onClick={onSelectCall}
          data-testid="auth-method-call"
          className={CALL_BUTTON_CLASSES}
        >
          Подтвердить звонком
        </button>
      )}
      {available.some((m) => m.id === "sms_otp") && (
        <button
          type="button"
          onClick={onSelectSms}
          data-testid="auth-method-sms"
          className={SMS_BUTTON_CLASSES}
        >
          Код по SMS
        </button>
      )}
    </div>
  );
}

export default AuthMethodPicker;
