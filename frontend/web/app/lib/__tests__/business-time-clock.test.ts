import { describe, it, expect } from "vitest";

import { businessTimeKey, businessTimeSecondKey } from "../business-time";

// GH #761: the studio wall clock of an instant. The module's zone is the
// default Europe/Moscow (no NEXT_PUBLIC_BUSINESS_TIMEZONE in the vitest run).
describe("businessTimeKey — studio wall clock (GH #761)", () => {
  it("date and minutes of the studio zone, on the day boundary", () => {
    // 23:30 Moscow = 20:30 UTC of the same day
    expect(businessTimeKey(new Date("2026-12-07T20:30:00Z"))).toBe("2026-12-07T23:30");
    // 00:30 Moscow on the 8th = 21:30 UTC of the 7th
    expect(businessTimeKey(new Date("2026-12-07T21:30:00Z"))).toBe("2026-12-08T00:30");
  });

  it("midnight is 00, never 24", () => {
    expect(businessTimeKey(new Date("2026-12-07T21:00:00Z"))).toBe("2026-12-08T00:00");
  });

  it("the default argument is the current instant", () => {
    expect(businessTimeKey()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it("keeps second precision in the studio zone without shifting wall time", () => {
    expect(businessTimeSecondKey(new Date("2026-12-07T20:30:45Z"))).toBe("2026-12-07T23:30:45");
  });
});
