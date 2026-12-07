import { useState, useEffect, useCallback, useRef } from "react";
import { parseStoredPhone } from "@memo/phone";
import {
  PhoneField,
  phoneCompact,
  phoneIsComplete,
  type PhoneFieldValue,
} from "@memo/phone/components";

export interface ContactFormProps {
  onValidityChange?: (isValid: boolean) => void;
  submitted?: boolean;
  /** Controlled value for name (overrides internal state) */
  name?: string;
  onNameChange?: (name: string) => void;
  /** Controlled value for phone (overrides internal state) */
  phone?: string;
  onPhoneChange?: (phone: string) => void;
  /** Controlled value for confirmation method (overrides internal state) */
  confirmation?: string;
  onConfirmationChange?: (method: string) => void;
  /** Controlled value for comment (overrides internal state) */
  comment?: string;
  onCommentChange?: (comment: string) => void;
  /** Locks the phone input (#499): a logged-in client books with the session phone. */
  phoneReadOnly?: boolean;
  /** The session phone is confirmed (#759): a green check replaces the
   *  clear × — the readonly session phone cannot be edited here anyway,
   *  and the check says WHY (verified at login). Only meaningful together
   *  with `phoneReadOnly`. */
  phoneConfirmed?: boolean;
}

const CONFIRMATION_OPTIONS = [
  { value: "telegram", label: "Telegram" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "max", label: "Max" },
] as const;

/**
 * Outgoing normalization of the booking overlays' submit (GH #649): a stored
 * string → compact E.164 via the package's parse + compact — idempotent
 * (an already-compact value passes unchanged; «8 999 …»/«8999…» → «+7999…»,
 * «+375 …» → «+375…»; empty/garbage → ''). Both booking overlays run the
 * phone through it right before assembling the payload, so requests created
 * after the release always carry canonical E.164 of any dictionary country.
 */
export function phoneToCompact(value: string): string {
  return phoneCompact({ ...parseStoredPhone(value), pristine: false });
}

export function ContactForm({ onValidityChange, submitted, name: controlledName, onNameChange, phone: controlledPhone, onPhoneChange, confirmation: controlledConfirmation, onConfirmationChange, comment: controlledComment, onCommentChange, phoneReadOnly = false, phoneConfirmed = false }: ContactFormProps) {
  const [internalName, setInternalName] = useState("");
  const [internalPhone, setInternalPhone] = useState("");
  const [internalComment, setInternalComment] = useState("");
  const [internalConfirmation, setInternalConfirmation] = useState("telegram");

  const name = controlledName ?? internalName;
  const phone = controlledPhone ?? internalPhone;
  const confirmation = controlledConfirmation ?? internalConfirmation;
  const comment = controlledComment ?? internalComment;
  const setName = onNameChange ?? setInternalName;
  const setPhone = onPhoneChange ?? setInternalPhone;
  const setConfirmation = onConfirmationChange ?? setInternalConfirmation;
  const setComment = onCommentChange ?? setInternalComment;

  // GH #649: the string contract stays (the overlays keep their string
  // storage); the unified PhoneField speaks { country, national, pristine }.
  // The adapter owns the conversion in both directions: incoming —
  // parseStoredPhone (an external change re-parses: overlay reset, session
  // prefill), outgoing — phoneCompact per keystroke. An owned mirror of the
  // last lifted string distinguishes our own echo from an external change,
  // so a partially typed number never round-trips through the parser (the
  // typed trunk «8» keeps its carrier rendering «8 (999) 123-45-67»).
  const [fieldValue, setFieldValue] = useState<PhoneFieldValue>(() => ({
    ...parseStoredPhone(phone),
    pristine: true,
  }));
  const lastLifted = useRef<string>(phone);

  useEffect(() => {
    if (phone === lastLifted.current) return;
    lastLifted.current = phone;
    setFieldValue({ ...parseStoredPhone(phone), pristine: true });
  }, [phone]);

  const handleFieldChange = useCallback(
    (next: PhoneFieldValue) => {
      // Outgoing adapter: the CANONICAL compact (trunk «8» reduced by the
      // parse — «89991234567» → «+79991234567») leaves the form on EVERY
      // change, so the OTP/call-check initiate and the record payload see
      // one canonical value; partial input lifts the partial compact.
      // Idempotent — an already-canonical value passes through unchanged.
      const compact = phoneToCompact(phoneCompact(next));
      lastLifted.current = compact;
      setFieldValue(next);
      setPhone(compact);
    },
    [setPhone],
  );

  // The field's strict completeness — the source of the submit gate (as
  // before, via onValidityChange); seeded for the mount value, kept in sync
  // by the field's own validity lift.
  const [phoneComplete, setPhoneComplete] = useState(() =>
    phoneIsComplete(fieldValue),
  );

  const isValid =
    name.trim().length >= 2 && phoneComplete && confirmation !== "";

  const notifyValidity = useCallback(
    (valid: boolean) => {
      onValidityChange?.(valid);
    },
    [onValidityChange],
  );

  useEffect(() => {
    notifyValidity(isValid);
  }, [isValid, notifyValidity]);

  return (
    <div className="space-y-4">
      {/* Name */}
      <div>
        <label
          htmlFor="contact-name"
          className="block text-sm font-medium text-[#555555] mb-1"
        >
          Имя
        </label>
        <input
          id="contact-name"
          type="text"
          placeholder="Имя"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={[
            "w-full rounded-lg border px-3 py-2 text-sm transition",
            "border-[#E0E0E1] text-[#1a1a1a] placeholder-[#cccccc]",
            "focus:border-[#004D56] focus:outline-none",
            (
              (name.length > 0 || submitted) && name.trim().length < 2
            ) ? "border-[#C8503C]" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        />
        {((name.length > 0 || submitted) && name.trim().length < 2) && (
          <p className="text-xs text-[#C8503C] mt-1">
            {name.trim().length === 0 ? "Обязательное поле" : "Минимум 2 символа"}
          </p>
        )}
      </div>

      {/* Phone — the unified package field (GH #649): «+7 ⌄» selector, the
          honest national placeholder, the field-owned unified error line
          (Директива 1 — the old «Обязательное поле»/«Неверный формат номера»
          texts are gone), strict completeness for the gate, and the readonly
          session phone of a logged-in client shown formatted (the value stays
          canonical). */}
      <div>
        <label
          htmlFor="contact-phone"
          className="block text-sm font-medium text-[#555555] mb-1"
        >
          Телефон
        </label>
        <PhoneField
          id="contact-phone"
          value={fieldValue}
          onChange={handleFieldChange}
          readOnly={phoneReadOnly}
          submitted={submitted}
          inputTestId="contact-phone-input"
          onValidityChange={setPhoneComplete}
          slot={
            phoneConfirmed ? (
              /* Подтверждённый телефон (#759): зелёная галочка вместо крестика
                 очистки — контур галочки выбранной строки селектора локаций,
                 16 px, токен `success` (#059669 — цвет значка «Посетил» в
                 админке). Обёртка role="img" объявляет факт словами; сама
                 фигура скрыта от программы чтения экрана. */
              <span
                role="img"
                aria-label="Номер подтверждён"
                data-testid="phone-confirmed"
                className="flex items-center px-2 text-[#059669]"
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
            ) : undefined
          }
        />
      </div>

      {/* Comment */}
      <div>
        <label
          htmlFor="contact-comment"
          className="block text-sm font-medium text-[#555555] mb-1"
        >
          Комментарий{" "}
          <span className="text-[#cccccc] font-normal">(необязательно)</span>
        </label>
        <textarea
          id="contact-comment"
          placeholder="Комментарий"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-[#E0E0E1] px-3 py-2 text-sm text-[#1a1a1a] placeholder-[#cccccc] transition focus:border-[#004D56] focus:outline-none resize-none"
        />
      </div>

      {/* #679: the «Отправить детали записи в…» block is withdrawn from the
          render (the channel select had no downstream effect). CONFIRMATION_OPTIONS,
          the confirmation state and the `confirmation !== ""` validity term
          STAY — deliberately inert (default "telegram" keeps the form valid);
          the block returns in v1.2 and reuses this state machine. */}
    </div>
  );
}

export default ContactForm;
