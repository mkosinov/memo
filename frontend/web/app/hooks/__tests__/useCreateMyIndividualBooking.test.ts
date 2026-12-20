import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Mock } from "vitest";

vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return { ApiError, createMyIndividualBooking: vi.fn() };
});

import { ApiError, createMyIndividualBooking } from "@memo/api-client";
import { useCreateMyIndividualBooking } from "../useCreateMyIndividualBooking";

const mockedCreate = createMyIndividualBooking as unknown as Mock;
const PAYLOAD = {
  service_id: "s1", location_id: "l1", start: "2030-01-15T12:00:00",
  additional_adults: 0, additional_kids: 0, comment: null,
};
const CREATED = {
  record_id: "r1", activity_id: "a1", service_id: "s1", location_id: "l1",
  start: "2030-01-15T12:00:00", duration_minutes: 120, price: 4500, comment: null,
};

async function refuse(err: unknown) {
  mockedCreate.mockRejectedValueOnce(err);
  const { result } = renderHook(() => useCreateMyIndividualBooking());
  await act(async () => {
    await result.current.submit(PAYLOAD);
  });
  return result.current;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useCreateMyIndividualBooking (GH #761)", () => {
  it.each([
    ["BOOKING_TIME_INVALID", 422, "TIME_INVALID", "Это время уже недоступно. Выберите другое время."],
    ["BOOKING_LOCATION_BUSY", 409, "LOCATION_BUSY", "Студия занята в это время. Выберите другое время или другую студию."],
    ["BOOKING_DUPLICATE", 409, "DUPLICATE", "Вы уже записаны на это время."],
    ["SERVICE_NOT_BOOKABLE", 422, "SERVICE_UNAVAILABLE", "Эта услуга больше недоступна для записи. Выберите другую."],
    ["LOCATION_NOT_BOOKABLE", 422, "LOCATION_UNAVAILABLE", "Эта студия временно не принимает запись. Выберите другую."],
    ["MASTER_UNAVAILABLE", 422, "MASTER_UNAVAILABLE", "Запись временно недоступна. Позвоните нам, пожалуйста."],
  ])("%s → its own text, no retry button", async (code, status, expectedCode, text) => {
    const state = await refuse(new ApiError(status, "server text", code));
    expect(state).toMatchObject({ status: "error", errorCode: expectedCode, error: text, canRetry: false });
  });

  it("429 → the rate-limit text, no retry button", async () => {
    const state = await refuse(new ApiError(429, "locked", "AUTH_LOCKED_OUT"));
    expect(state).toMatchObject({
      status: "error",
      errorCode: "RATE_LIMITED",
      error: "Слишком много попыток. Попробуйте позже.",
      canRetry: false,
    });
  });

  it("a network failure → the common text and the retry button", async () => {
    const state = await refuse(new TypeError("Failed to fetch"));
    expect(state).toMatchObject({
      status: "error",
      errorCode: "FAILED",
      error: "Не удалось создать запись. Попробуйте еще раз.",
      canRetry: true,
    });
  });

  it("an unmapped server code counts as a common failure", async () => {
    const state = await refuse(new ApiError(500, "boom", "INTERNAL_ERROR"));
    expect(state.errorCode).toBe("FAILED");
  });

  it("201 → the body, success, no error", async () => {
    mockedCreate.mockResolvedValueOnce(CREATED);
    const { result } = renderHook(() => useCreateMyIndividualBooking());
    let created: unknown;
    await act(async () => {
      created = await result.current.submit(PAYLOAD);
    });
    expect(created).toEqual(CREATED);
    expect(result.current).toMatchObject({ status: "success", error: null, errorCode: null });
  });

  it("reset returns to idle", async () => {
    mockedCreate.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useCreateMyIndividualBooking());
    await act(async () => {
      await result.current.submit(PAYLOAD);
    });
    act(() => result.current.reset());
    expect(result.current).toMatchObject({ status: "idle", error: null, errorCode: null });
  });
});
