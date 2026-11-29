"use client";

import type { FormEvent } from "react";
import { AuthScreen } from "./AuthScreen";
import type { CabinetAuth } from "../hooks/useCabinetAuth";
import { maskRuPhone } from "@/app/lib/model/domain/phones";

/** deprecated до #648 — rev.9 made the «Связаться с нами» panel a static
 * contact list that ignores the message; CabinetLogin keeps passing it
 * until #648 removes the prop. */
const CABINET_CONTACT_MESSAGE =
  "Здравствуйте! Не удаётся войти в личный кабинет — помогите, пожалуйста.";

export interface CabinetLoginProps {
  auth: CabinetAuth;
}

/** The anonymous branch of the cabinet (#523): the phone form → the SAME
 * auth screen as the booking form. Rendered by /cabinet and every cabinet
 * section for an anonymous visitor (#513: no data).
 *
 * Spec rev.9 (#651): ONE button — «Подтвердить звонком». The submit sets
 * `preferredMethod="call"` and advances: the auth screen opens straight in
 * the call view and initiates the check. No method picker, no registry
 * prefetch — the button is unconditional (owner decision B1: with the call
 * transport off the call frame shows the error + «Обновить»; the cabinet
 * never shows «Вход временно недоступен»). */
export function CabinetLogin({ auth }: CabinetLoginProps) {
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    auth.setPreferredMethod("call");
    auth.submitPhone();
  };

  if (auth.step === "auth") {
    return (
      <div className="mt-6">
        <AuthScreen
          phone={auth.phone}
          contactMessage={CABINET_CONTACT_MESSAGE}
          otp={auth.otp}
          onSmsVerify={auth.verifyCode}
          onCallConfirmed={auth.handleAuthConfirmed}
          onBack={auth.backToPhone}
          initialMethod={auth.preferredMethod}
          backButton={false}
        />
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-4">
      <div>
        <label htmlFor="phone" className="block text-sm font-medium text-ink-mid mb-1">
          Номер телефона
        </label>
        <input
          id="phone"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          data-testid="cabinet-phone-input"
          value={auth.phone}
          onChange={(e) => auth.setPhone(maskRuPhone(e.target.value))}
          placeholder="+7 999 123-45-67"
          aria-invalid={!!auth.phoneError}
          aria-describedby={auth.phoneError ? "cabinet-phone-error" : undefined}
          className="w-full px-4 py-3 rounded-lg border border-line bg-white text-ink placeholder-ink-light focus:outline-none focus:ring-2 focus:ring-brand"
        />
        {auth.phoneError && (
          <p
            id="cabinet-phone-error"
            data-testid="cabinet-phone-error"
            role="alert"
            className="mt-1 text-sm text-[#C8503C]"
          >
            {auth.phoneError}
          </p>
        )}
      </div>

      {/* Primary button face identical to <Button variant="primary" size="lg"
          className="w-full"> — the component takes no data-testid passthrough,
          so the class set is inlined (same as AuthScreen/AuthCallScreen). */}
      <button
        type="submit"
        data-testid="cabinet-phone-submit"
        className="rounded-lg font-medium transition bg-[#004D56] text-white hover:bg-[#006670] px-6 py-3 text-lg w-full"
      >
        Подтвердить звонком
      </button>
    </form>
  );
}

export default CabinetLogin;
