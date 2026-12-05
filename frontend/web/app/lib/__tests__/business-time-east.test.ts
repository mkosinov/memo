import { describe, it, expect } from "vitest";

// GH #727: the studio-date checks on a machine east of UTC. There the local
// midnight of a calendar date is still the previous day in UTC, so
// toISOString() on it names the wrong date — that is how the old date key
// showed yesterday's lessons under «Сегодня» between 00:00 and 03:00 Moscow
// time on a Moscow machine, and all morning on a Novosibirsk one.
//
// TZ=Asia/Novosibirsk (UTC+7) — pool: 'forks' applies the env var in this
// forked process before any Date usage (the admin datetime-dst.test.ts
// pattern); the module reads the zone only inside its functions.
process.env.TZ = "Asia/Novosibirsk";

import { businessDateKey, calendarDateKey, dateFromKey, businessDate } from "../business-time";

describe("studio date on a machine east of UTC", () => {
  it("businessDateKey — the studio's date, not the machine's", () => {
    // 05.12 00:30 Novosibirsk — still the 4th in Moscow
    expect(businessDateKey(new Date("2026-12-04T17:30:00Z"))).toBe("2026-12-04");
    // 05.12 03:30 Novosibirsk = 05.12 00:30 Moscow — UTC is still on the 4th
    expect(businessDateKey(new Date("2026-12-04T21:30:00Z"))).toBe("2026-12-05");
  });

  it("the key of a calendar date is its date, not the UTC date of its midnight", () => {
    const studioToday = businessDate(new Date("2026-12-04T21:30:00Z"));

    // Local midnight of the 5th is 04.12 21:00 UTC — toISOString() says "2026-12-04".
    expect(studioToday.toISOString().slice(0, 10)).toBe("2026-12-04");
    expect(calendarDateKey(studioToday)).toBe("2026-12-05");
    expect(calendarDateKey(dateFromKey("2026-12-05"))).toBe("2026-12-05");
  });
});
