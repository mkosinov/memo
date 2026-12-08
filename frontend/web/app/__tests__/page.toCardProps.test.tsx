import { describe, it, expect } from "vitest";
import { toCardProps } from "../lib/mappers/to-card-props";
import type { ScheduleView } from "../lib/model/view/schedule";

// GH #691: toCardProps gains a second parameter — includeLocation.
// The location pill is shown only while the location filter is «Все локации»;
// once a specific studio is selected the pill disappears from the cards.

function makeScheduleVm(overrides: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: "act-1",
    serviceId: "service-1",
    title: "Акварельный пейзаж",
    tags: ["взрослым"],
    imageUrl: "/test-activity.jpg",
    time: "14:00",
    duration: "2 часа",
    durationMinutes: 120,
    location: { id: "loc-1", title: "Студия на Арбате" },
    guestsCount: 5,
    capacity: 12,
    free: 7,
    material: "Акварель",
    size: "30x40",
    priceMin: 2500,
    priceMax: 3500,
    masterName: "Анна Иванова",
    date: "2026-05-20",
    priceFormatted: "2 500 – 3 500 ₽",
    dateFormatted: "20 мая, среда",
    tagColors: ["#C49A2E"],
    ...overrides,
  };
}

describe("page toCardProps", () => {
  it("includeLocation: true → locationTitle is the activity's location title", () => {
    const card = toCardProps(makeScheduleVm(), true);

    expect(card.locationTitle).toBe("Студия на Арбате");
  });

  it("includeLocation: false → locationTitle is not set", () => {
    const card = toCardProps(makeScheduleVm(), false);

    expect("locationTitle" in card).toBe(false);
  });
});
