/**
 * Individual booking from the site (GH #761): pure functions over the studio
 * wall clock — the start options of one day, the duration label and the home
 * card price line. Mirrors the server rules
 * (backend/src/domain/site_booking.py); the server stays the arbiter.
 */
import type { IndividualBookingOptionsResponse } from "@memo/api-client";

import { formatPrice } from "./mappers/format";

/** A studio-wall-clock moment or start, "YYYY-MM-DDTHH:MM" (the API's naive scale). */
export type StudioTime = string;

/** An activity the site already knows about (the loaded public schedule). */
export interface BusyInterval {
  start: StudioTime;
  /** Minutes. */
  duration: number;
}

export interface BuildIndividualSlotsArgs {
  /** "YYYY-MM-DD". */
  date: string;
  durationMinutes: number;
  schedule: IndividualBookingOptionsResponse["schedule"];
  /** «Now» of the studio clock — a parameter, so tests pin it. */
  now: StudioTime;
  busy: BusyInterval[];
}

/** Minutes since a common origin for a "YYYY-MM-DDTHH:MM" value — the fields
 * are read as written, no zone: the date and the clock of the studio. */
function minutesOf(value: StudioTime): number {
  const [date, clock] = value.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = clock.split(":").map(Number);
  return Date.UTC(year, month - 1, day, hour, minute) / 60_000;
}

function minutesOfDay(hhmm: string): number {
  const [hour, minute] = hhmm.split(":").map(Number);
  return hour * 60 + minute;
}

function clockOf(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor((minutes % 1440) / 60))}:${pad(minutes % 60)}`;
}

/** Start options "HH:MM" of one day (GH #761 §5): on the slot grid, the
 * whole event inside the working hours, not before "now + lead", and never
 * strictly overlapping a busy interval (touching ends are fine). */
export function buildIndividualSlots(args: BuildIndividualSlotsArgs): string[] {
  const { date, durationMinutes, schedule, now, busy } = args;
  if (schedule.slot_minutes <= 0 || durationMinutes <= 0) return [];
  const dayStart = minutesOf(`${date}T00:00`);
  const earliest = minutesOf(now) + schedule.lead_minutes;
  const busyRanges = busy.map((interval) => [
    minutesOf(interval.start),
    minutesOf(interval.start) + interval.duration,
  ]);
  const slots: string[] = [];
  for (
    let minute = minutesOfDay(schedule.work_start);
    minute + durationMinutes <= minutesOfDay(schedule.work_end);
    minute += schedule.slot_minutes
  ) {
    const start = dayStart + minute;
    const end = start + durationMinutes;
    if (start < earliest) continue;
    if (busyRanges.some(([busyStart, busyEnd]) => start < busyEnd && busyStart < end)) {
      continue;
    }
    slots.push(clockOf(minute));
  }
  return slots;
}

/** Russian plural by the last digits: 1 час, 2 часа, 5 часов, 21 час. */
function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «30 минут», «1 час», «2 часа», «5 часов», «21 час», «1 час 30 минут»,
 * «100 минут» (GH #761 §5) — full words, the form's own label. */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} минут`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hour = plural(hours, "час", "часа", "часов");
  if (rest === 0) return `${hours} ${hour}`;
  if (rest === 30) return `${hours} ${hour} 30 минут`;
  return `${minutes} минут`;
}

/** The home card price line (GH #761 §5): the lowest individual tariff price —
 * «8 200 ₽» when every eligible service costs the same, «от 3 000 ₽»
 * otherwise; no line without a loaded non-empty list. */
export function individualPriceLabel(
  options: IndividualBookingOptionsResponse | null | undefined,
): string | undefined {
  const prices = options?.services.map((service) => service.tariff.price) ?? [];
  if (prices.length === 0) return undefined;
  const min = Math.min(...prices);
  return min === Math.max(...prices) ? formatPrice(min) : `от ${formatPrice(min)}`;
}
