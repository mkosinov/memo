"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { AuthScreen } from "./AuthScreen";
import { PRIMARY_BUTTON_CLASSES } from "./primary-button";
import type { CabinetAuth } from "../hooks/useCabinetAuth";
import { parseStoredPhone } from "@memo/phone";
import {
  PhoneField,
  phoneCompact,
  phoneIsComplete,
  type PhoneFieldValue,
} from "@memo/phone/components";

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
 * never shows «Вход временно недоступен»).
 *
 * #649: the form renders the unified package `PhoneField` («+7 ⌄» + the
 * honest national placeholder + the field-owned error line). The hook keeps
 * a plain string — the adapters live at the boundaries: the incoming value
 * parses through `parseStoredPhone` (pristine until edited), every edit/submit
 * lifts `phoneCompact`. The submit refusal is driven by the field's
 * `onValidityChange`: an invalid attempt marks `submitted` (the field keeps
 * its error alive until a valid input arrives) and stays on the form. */
export function CabinetLogin({ auth }: CabinetLoginProps) {
  const [value, setValue] = useState<PhoneFieldValue>(() => ({
    ...parseStoredPhone(auth.phone),
    pristine: true,
  }));
  // `submitted` — set at the first submit attempt, never reset (the field's
  // error then lives until a valid input arrives).
  const [submitted, setSubmitted] = useState(false);
  // The field's strict completeness — the source of the submit refusal
  // (kept in sync by `onValidityChange`, seeded for the mount value).
  const [complete, setComplete] = useState(() => phoneIsComplete(value));

  const handleChange = (next: PhoneFieldValue) => {
    setValue(next);
    setComplete(phoneIsComplete(next));
    // Outgoing adapter: the hook's string is the compact «+<код><цифры>».
    auth.setPhone(phoneCompact(next));
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!complete) return; // refusal — the field shows the error line
    // A pristine preset never fired handleChange — lift the compact form
    // explicitly before advancing (idempotent after edits).
    auth.setPhone(phoneCompact(value));
    auth.setPreferredMethod("call");
    auth.submitPhone();
  };

  if (auth.step === "auth") {
    return (
      <div className="mt-6">
        <AuthScreen
          phone={auth.phone}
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
        <PhoneField
          id="phone"
          name="phone"
          autoComplete="tel"
          value={value}
          onChange={handleChange}
          onValidityChange={setComplete}
          submitted={submitted}
          inputTestId="cabinet-phone-input"
          errorTestId="cabinet-phone-error"
        />
      </div>

      {/* Primary button face — the shared auth constant (Button.tsx
          primary + lg + w-full + focus ring); the component takes no
          data-testid passthrough, hence the raw button. */}
      <button
        type="submit"
        data-testid="cabinet-phone-submit"
        className={PRIMARY_BUTTON_CLASSES}
      >
        Подтвердить звонком
      </button>
    </form>
  );
}

export default CabinetLogin;
