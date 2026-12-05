import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { renderHook } from "@testing-library/react";
import { useToday } from "../useToday";
import { calendarDateKey } from "../../lib/business-time";

// GH #727 (spec sections 1–2): "today" is known in the browser only and is the
// studio's calendar date (Europe/Moscow by default), whatever the machine's
// zone. Instants are given in UTC so the cases mean the same on any runner.

/** 04.12 13:00 Moscow. */
const FRIDAY = new Date("2026-12-04T10:00:00Z");
/** 04.12 23:59 Moscow. */
const FRIDAY_LATE = new Date("2026-12-04T20:59:59Z");
/** 05.12 01:30 Moscow — UTC is still on the 4th. */
const SATURDAY = new Date("2026-12-04T22:30:00Z");

/** The value the hook returns when the markup is built outside the browser. */
function renderOutsideBrowser(): Date | null | undefined {
  let today: Date | null | undefined;
  function Probe() {
    today = useToday();
    return null;
  }
  renderToString(createElement(Probe));
  return today;
}

describe("useToday", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("outside the browser (static HTML build) — null", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FRIDAY);

    expect(renderOutsideBrowser()).toBeNull();
  });

  it("in the browser — the studio's calendar date", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SATURDAY);

    const { result } = renderHook(() => useToday());

    expect(result.current).not.toBeNull();
    expect(result.current && calendarDateKey(result.current)).toBe("2026-12-05");
  });

  it("keeps the same reference for the whole studio day (the useSyncExternalStore contract)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FRIDAY);
    const { result, rerender } = renderHook(() => useToday());
    const first = result.current;

    vi.setSystemTime(FRIDAY_LATE);
    rerender();

    expect(result.current).toBe(first);
  });

  it("after Moscow midnight the new day comes with the next re-render", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FRIDAY);
    const { result, rerender } = renderHook(() => useToday());
    const friday = result.current;

    vi.setSystemTime(SATURDAY);
    // No re-render — the previous value stays (the hook has no subscription).
    expect(result.current).toBe(friday);

    rerender();

    expect(result.current).not.toBe(friday);
    expect(result.current && calendarDateKey(result.current)).toBe("2026-12-05");
  });
});
