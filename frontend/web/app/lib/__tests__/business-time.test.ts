import { describe, it, expect, vi, afterEach } from "vitest";
import {
  addDays,
  businessDate,
  businessDateKey,
  calendarDateKey,
  dateFromKey,
  isSameCalendarDate,
} from "../business-time";

// GH #727: the site's calendar dates live in the studio zone. The machine's
// own zone is whatever the runner has (UTC on CI); the west/east siblings of
// this file pin America/New_York and Asia/Novosibirsk.

describe("businessDateKey — the studio calendar date of an instant", () => {
  it("flips at Moscow midnight, not at UTC midnight", () => {
    // 04.12 23:59:59 Moscow = 20:59:59 UTC
    expect(businessDateKey(new Date("2026-12-04T20:59:59Z"))).toBe("2026-12-04");
    // 05.12 00:00:00 Moscow — UTC is still on the 4th
    expect(businessDateKey(new Date("2026-12-04T21:00:00Z"))).toBe("2026-12-05");
  });

  it("crosses the year", () => {
    expect(businessDateKey(new Date("2026-12-31T20:59:59Z"))).toBe("2026-12-31");
    expect(businessDateKey(new Date("2026-12-31T21:00:00Z"))).toBe("2027-01-01");
  });

  describe("without an argument — the current instant", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads the clock", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-04T21:00:00Z"));

      expect(businessDateKey()).toBe("2026-12-05");
    });
  });
});

describe("calendar dates", () => {
  it("businessDate — midnight whose fields are the studio date", () => {
    const date = businessDate(new Date("2026-12-04T21:00:00Z"));

    expect(date.getHours()).toBe(0);
    expect(calendarDateKey(date)).toBe("2026-12-05");
  });

  it("calendarDateKey reads the fields — the date as written", () => {
    expect(calendarDateKey(new Date(2026, 11, 5, 0, 5))).toBe("2026-12-05");
    expect(calendarDateKey(new Date(2027, 0, 2))).toBe("2027-01-02");
  });

  it("dateFromKey and calendarDateKey are inverse", () => {
    expect(calendarDateKey(dateFromKey("2026-12-05"))).toBe("2026-12-05");
  });

  it("addDays walks the calendar: month and year ends, leap day, negative", () => {
    expect(calendarDateKey(addDays(dateFromKey("2026-12-31"), 1))).toBe("2027-01-01");
    expect(calendarDateKey(addDays(dateFromKey("2027-03-01"), -1))).toBe("2027-02-28");
    expect(calendarDateKey(addDays(dateFromKey("2028-02-28"), 1))).toBe("2028-02-29");
  });

  it("addDays leaves its argument untouched", () => {
    const origin = dateFromKey("2026-12-05");

    addDays(origin, 14);

    expect(calendarDateKey(origin)).toBe("2026-12-05");
  });

  it("isSameCalendarDate compares the date, not the time", () => {
    expect(isSameCalendarDate(new Date(2026, 11, 5, 0, 0), new Date(2026, 11, 5, 23, 59))).toBe(true);
    expect(isSameCalendarDate(new Date(2026, 11, 5, 23, 59), new Date(2026, 11, 6, 0, 0))).toBe(false);
  });
});

describe("the zone setting NEXT_PUBLIC_BUSINESS_TIMEZONE", () => {
  // The zone is resolved once at module load — every case loads a fresh copy.
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const load = () => import("../business-time");

  it("empty — the studio default Europe/Moscow", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUSINESS_TIMEZONE", "");
    vi.resetModules();
    const { BUSINESS_TIMEZONE, businessDateKey } = await load();

    expect(BUSINESS_TIMEZONE).toBe("Europe/Moscow");
    expect(businessDateKey(new Date("2026-12-04T21:00:00Z"))).toBe("2026-12-05");
  });

  it("a zone name moves \"today\" with it", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUSINESS_TIMEZONE", "Asia/Tokyo");
    vi.resetModules();
    const { BUSINESS_TIMEZONE, businessDateKey } = await load();

    expect(BUSINESS_TIMEZONE).toBe("Asia/Tokyo");
    // 04.12 15:30 UTC: already the 5th in Tokyo, still the 4th in Moscow
    expect(businessDateKey(new Date("2026-12-04T15:30:00Z"))).toBe("2026-12-05");
  });

  it("an unknown name falls back to Europe/Moscow and warns once", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUSINESS_TIMEZONE", "Europe/Moscoww");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { BUSINESS_TIMEZONE, businessDateKey } = await load();

    expect(BUSINESS_TIMEZONE).toBe("Europe/Moscow");
    expect(businessDateKey(new Date("2026-12-04T21:00:00Z"))).toBe("2026-12-05");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/NEXT_PUBLIC_BUSINESS_TIMEZONE.*Europe\/Moscoww/);
  });
});
