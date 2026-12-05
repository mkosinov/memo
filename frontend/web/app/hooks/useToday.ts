import { useSyncExternalStore } from "react";
import { businessDateKey, dateFromKey } from "@/app/lib/business-time";

// GH #727 (spec sections 1–2): "today" is read in ONE place and only inside
// the browser. It is the studio's calendar date (business-time.ts), so the
// calendar strip shows the same days to every visitor. Outside the browser
// (static HTML build, server render) the clock is unknown — null — and the
// markup never depends on the moment it was built. On hydration React renders
// with that same null, then re-renders with the browser value without a
// hydration error (the useSyncExternalStore contract for client-only values).

// No subscription: an open page is not refreshed at midnight; the next
// re-render of the page (e.g. the schedule refetch) reads the new day.
const subscribe = () => () => {};

let cached: { key: string; value: Date } | null = null;

/** Today by the studio clock, as a calendar date; the same reference for the whole studio day. */
function getToday(): Date {
  const key = businessDateKey();
  if (!cached || cached.key !== key) {
    cached = { key, value: dateFromKey(key) };
  }
  return cached.value;
}

const noToday = () => null;

export function useToday(): Date | null {
  return useSyncExternalStore(subscribe, getToday, noToday);
}
