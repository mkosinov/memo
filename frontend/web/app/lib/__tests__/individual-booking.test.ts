import { describe, it, expect } from "vitest";

import type { IndividualBookingOptionsResponse } from "@memo/api-client";

import {
  buildIndividualSlots,
  formatDuration,
  individualPriceLabel,
} from "../individual-booking";

const SCHEDULE = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
/** A day far from any real «now». */
const DAY = "2030-01-15";
/** Two days before it — every slot of DAY is ahead of «now + lead». */
const NOW = "2030-01-13T12:00";

function slots(overrides: Partial<Parameters<typeof buildIndividualSlots>[0]> = {}) {
  return buildIndividualSlots({
    date: DAY,
    durationMinutes: 60,
    schedule: SCHEDULE,
    now: NOW,
    busy: [],
    ...overrides,
  });
}

describe("buildIndividualSlots (GH #761)", () => {
  it("the whole working day, on the grid", () => {
    const options = slots();
    expect(options).toHaveLength(20);
    expect(options[0]).toBe("10:30");
    expect(options[19]).toBe("20:00");
    expect(options.slice(0, 3)).toEqual(["10:30", "11:00", "11:30"]);
  });

  it("a longer event loses the late starts", () => {
    expect(slots({ durationMinutes: 180 }).at(-1)).toBe("18:00");
    expect(slots({ durationMinutes: 90 }).at(-1)).toBe("19:30");
  });

  it("an event that does not fit the day gives nothing", () => {
    expect(slots({ durationMinutes: 660 })).toEqual([]);
  });

  it("starts closer than the lead are cut", () => {
    expect(slots({ now: `${DAY}T11:00` })[0]).toBe("13:00");
  });

  it("the lead boundary itself counts", () => {
    // 16:00 + 2 h = 18:00 — the last start of a 3-hour event.
    expect(slots({ durationMinutes: 180, now: `${DAY}T16:00` })).toEqual(["18:00"]);
    expect(slots({ durationMinutes: 180, now: `${DAY}T16:30` })).toEqual([]);
  });

  it("a lead crossing midnight empties the current day and spares the next", () => {
    const lateEvening = `${DAY}T23:30`;
    expect(slots({ now: lateEvening })).toEqual([]);
    expect(slots({ date: "2030-01-16", now: lateEvening })).toHaveLength(20);
  });

  it("a past day gives nothing", () => {
    expect(slots({ date: "2030-01-12" })).toEqual([]);
  });

  it("busy intervals cut the overlapping starts, touching ends stay", () => {
    const options = slots({
      durationMinutes: 60,
      busy: [{ start: `${DAY}T11:00`, duration: 120 }],
    });
    // The busy range is [11:00, 13:00): starts 10:30–12:30 strictly overlap
    // it (a 60-minute event), 13:00 touches its end and stays — the spec §5
    // «строгое пересечение» rule.
    expect(options.slice(0, 5)).toEqual(["13:00", "13:30", "14:00", "14:30", "15:00"]);
  });

  it("a busy interval of another day or studio does not count", () => {
    const otherDay = slots({
      busy: [{ start: "2030-01-14T11:00", duration: 600 }],
    });
    expect(otherDay).toHaveLength(20);
  });

  it("a whole day of group activities leaves nothing", () => {
    expect(
      slots({ busy: [{ start: `${DAY}T10:30`, duration: 630 }] }),
    ).toEqual([]);
  });
});

describe("formatDuration (GH #761)", () => {
  it.each([
    [30, "30 минут"],
    [45, "45 минут"],
    [60, "1 час"],
    [120, "2 часа"],
    [180, "3 часа"],
    [300, "5 часов"],
    [1260, "21 час"],
    [90, "1 час 30 минут"],
    [150, "2 часа 30 минут"],
    [100, "100 минут"],
    [75, "75 минут"],
  ])("%i минут → «%s»", (minutes, label) => {
    expect(formatDuration(minutes)).toBe(label);
  });
});

describe("individualPriceLabel (GH #761)", () => {
  const service = (price: number) => ({
    service_id: `s-${price}`,
    title: "Услуга",
    duration_minutes: 120,
    tariff: { id: `t-${price}`, price },
    adult_tariff: null,
    kid_tariff: null,
  });
  const schedule = SCHEDULE;
  const locations: IndividualBookingOptionsResponse["locations"] = [];

  it("equal prices — one price without «от»", () => {
    const options = { services: [service(8200), service(8200)], locations, schedule };
    expect(individualPriceLabel(options)).toBe("8 200 ₽");
  });

  it("different prices — the lowest one with «от»", () => {
    const options = { services: [service(5500), service(3000)], locations, schedule };
    expect(individualPriceLabel(options)).toBe("от 3 000 ₽");
  });

  it("no list, an empty list, a failed list — no line", () => {
    expect(individualPriceLabel(undefined)).toBeUndefined();
    expect(individualPriceLabel(null)).toBeUndefined();
    expect(individualPriceLabel({ services: [], locations, schedule })).toBeUndefined();
  });
});
