"use client";

import { useCallback, useState } from "react";
import { createMyIndividualBooking, ApiError } from "@memo/api-client";
import type {
  MyIndividualBookingCreate,
  MyIndividualBookingResponse,
} from "@memo/api-client";

export type IndividualBookingStatus = "idle" | "submitting" | "success" | "error";

/** Why the server refused — the form reacts to the reason (GH #761 §5). */
export type IndividualBookingErrorCode =
  | "TIME_INVALID"
  | "LOCATION_BUSY"
  | "DUPLICATE"
  | "SERVICE_UNAVAILABLE"
  | "LOCATION_UNAVAILABLE"
  | "MASTER_UNAVAILABLE"
  | "RATE_LIMITED"
  | "FAILED";

const MESSAGES: Record<IndividualBookingErrorCode, string> = {
  TIME_INVALID: "Это время уже недоступно. Выберите другое время.",
  LOCATION_BUSY: "Студия занята в это время. Выберите другое время или другую студию.",
  DUPLICATE: "Вы уже записаны на это время.",
  SERVICE_UNAVAILABLE: "Эта услуга больше недоступна для записи. Выберите другую.",
  LOCATION_UNAVAILABLE: "Эта студия временно не принимает запись. Выберите другую.",
  MASTER_UNAVAILABLE: "Запись временно недоступна. Позвоните нам, пожалуйста.",
  RATE_LIMITED: "Слишком много попыток. Попробуйте позже.",
  FAILED: "Не удалось создать запись. Попробуйте еще раз.",
};

function classify(err: unknown): IndividualBookingErrorCode {
  if (err instanceof ApiError) {
    if (err.status === 429) return "RATE_LIMITED";
    switch (err.code) {
      case "BOOKING_TIME_INVALID":
        return "TIME_INVALID";
      case "BOOKING_LOCATION_BUSY":
        return "LOCATION_BUSY";
      case "BOOKING_DUPLICATE":
        return "DUPLICATE";
      case "SERVICE_NOT_BOOKABLE":
        return "SERVICE_UNAVAILABLE";
      case "LOCATION_NOT_BOOKABLE":
        return "LOCATION_UNAVAILABLE";
      case "MASTER_UNAVAILABLE":
        return "MASTER_UNAVAILABLE";
    }
  }
  return "FAILED";
}

export interface IndividualBookingSubmission {
  status: IndividualBookingStatus;
  /** The refusal line for the individual-error block. */
  error: string | null;
  errorCode: IndividualBookingErrorCode | null;
  /** The 201 body once the booking succeeded. */
  response: MyIndividualBookingResponse | null;
  /** «Отправить еще раз» makes sense for a network failure only: every
   * coded refusal needs a changed field first. */
  canRetry: boolean;
  /** Resolves to the 201 body, or null on a refusal. */
  submit: (payload: MyIndividualBookingCreate) => Promise<MyIndividualBookingResponse | null>;
  /** Back to idle (the overlay reopens for a fresh attempt). */
  reset: () => void;
}

/** `POST /api/v1/my/client/individual-bookings` submission state (GH #761). */
export function useCreateMyIndividualBooking(): IndividualBookingSubmission {
  const [status, setStatus] = useState<IndividualBookingStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<IndividualBookingErrorCode | null>(null);
  const [response, setResponse] = useState<MyIndividualBookingResponse | null>(null);

  const submit = useCallback(
    async (payload: MyIndividualBookingCreate) => {
      setStatus("submitting");
      setError(null);
      setErrorCode(null);
      try {
        const created = await createMyIndividualBooking(payload);
        setResponse(created);
        setStatus("success");
        return created;
      } catch (err) {
        const code = classify(err);
        setError(MESSAGES[code]);
        setErrorCode(code);
        setStatus("error");
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setStatus("idle");
    setError(null);
    setErrorCode(null);
    setResponse(null);
  }, []);

  return { status, error, errorCode, response, canRetry: errorCode === "FAILED", submit, reset };
}
