import { describe, it, expect } from "vitest";

// GH #727: the studio-date checks on a machine WEST of UTC. West of UTC a bare
// "YYYY-MM-DD" read as a UTC instant lands on the previous day — the mistake
// both the date label and the old "today" made.
//
// TZ=America/New_York (UTC−5/−4) — pool: 'forks' applies the env var in this
// forked process before any Date usage (the admin datetime-dst.test.ts
// pattern); the module reads the zone only inside its functions.
process.env.TZ = "America/New_York";

import { businessDateKey, calendarDateKey, dateFromKey } from "../business-time";
import { formatDate } from "../mappers/format";

describe("studio date on a machine west of UTC", () => {
  it("businessDateKey — the studio's date, not the machine's and not UTC's", () => {
    // 04.12 16:00 New York, still the 4th by the machine's clock
    expect(businessDateKey(new Date("2026-12-04T20:59:59Z"))).toBe("2026-12-04");
    // 04.12 16:00 New York — already the 5th in Moscow
    expect(businessDateKey(new Date("2026-12-04T21:00:00Z"))).toBe("2026-12-05");
  });

  it("calendarDateKey — the date of the fields", () => {
    const midnight = dateFromKey("2026-12-06");

    expect(calendarDateKey(midnight)).toBe("2026-12-06");
    expect(calendarDateKey(new Date(2026, 11, 6, 23, 30))).toBe("2026-12-06");
  });
});

describe("formatDate on a machine west of UTC", () => {
  it("a bare date is rendered as written", () => {
    // new Date("2026-12-06") is 05.12 19:00 here — the label used to say "5 декабря"
    expect(formatDate("2026-12-06")).toBe("6 декабря");
    expect(formatDate("2027-01-01")).toBe("1 января");
  });

  it("a date with a time part is read as the local date-time", () => {
    expect(formatDate("2026-12-06T00:30:00")).toBe("6 декабря");
  });
});
