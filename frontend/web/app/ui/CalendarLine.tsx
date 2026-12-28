"use client";

import { useEffect } from "react";
import { motion, useMotionValue, useTransform, type MotionValue } from "framer-motion";
import useEmblaCarousel from "embla-carousel-react";
import type { CalendarDay } from "@/app/lib/model/view/calendar";
import { useToday } from "@/app/hooks/useToday";
import { addDays, isSameCalendarDate } from "@/app/lib/business-time";

export interface CalendarLineProps {
  /** GH #727: null while the clock is unknown (markup built outside the browser). */
  selectedDate: Date | null;
  days: CalendarDay[];
  onSelectDay: (date: Date) => void;
  disabled?: boolean;
  swipeProgress?: MotionValue<number>;
}

export function CalendarLine({
  selectedDate,
  days,
  onSelectDay,
  disabled = false,
  swipeProgress,
}: CalendarLineProps) {
  // GH #727: today comes from useToday only (the studio's calendar date).
  // Outside the browser it is unknown (null): the tabs keep their shape and
  // the chips carry no labels until the app scripts connect. A chip without a date is
  // disabled and hidden from assistive technology (a button without a name);
  // the tab clicks do nothing until the date is known.
  const today = useToday();
  const tomorrow = today === null ? null : addDays(today, 1);

  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "start",
    containScroll: "trimSnaps",
    dragFree: true,
    inViewThreshold: 0.9,
  });

  // No picked day means today is selected by default — even before its date
  // is known, so the underline is the same in the static markup and after.
  const todaySelected =
    selectedDate === null || (today !== null && isSameCalendarDate(selectedDate, today));
  const tomorrowSelected =
    selectedDate !== null &&
    tomorrow !== null &&
    isSameCalendarDate(selectedDate, tomorrow);

  const idleProgress = useMotionValue(0);
  // A numbered chip is 40px wide plus the strip's 0.75rem gap.
  const frameX = useTransform(swipeProgress ?? idleProgress, progress =>
    `calc(${progress * 100}% + ${progress * 0.75}rem)`,
  );
  const numberedIndex = days.findIndex(day => day.isSelected);
  const selectedIndex = todaySelected ? 0 : tomorrowSelected ? 1 :
    numberedIndex < 0 ? null : numberedIndex + 2;
  useEffect(() => {
    if (!emblaApi || selectedIndex === null) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const revealSelection = () => {
      if (!emblaApi.slidesInView().includes(selectedIndex)) {
        emblaApi.scrollTo(selectedIndex, reduceMotion);
      }
    };
    revealSelection();
    emblaApi.on("reInit", revealSelection);
    return () => { emblaApi.off("reInit", revealSelection); };
  }, [emblaApi, selectedIndex]);

  useEffect(() => {
    if (!emblaApi || !swipeProgress || numberedIndex < 0) return;
    let direction = 0;
    return swipeProgress.on("change", progress => {
      const current = numberedIndex + 2;
      const nextDirection = Math.sign(progress);
      if (nextDirection && nextDirection !== direction) {
        const adjacent = current + nextDirection;
        const visible = emblaApi.slidesInView();
        if (!visible.includes(current) || !visible.includes(adjacent)) {
          emblaApi.scrollTo(Math.min(current, adjacent));
        }
      }
      direction = nextDirection;
    });
  }, [emblaApi, numberedIndex, swipeProgress]);

  return (
      <div
        className="z-30 w-full bg-white border-b flex-shrink-0"
        style={{ borderColor: "var(--line)" }}
      >
      <div className="overflow-hidden pl-6 pr-4 py-1" ref={emblaRef}>
        <div className="flex gap-3 items-end">
          {/* Сегодня */}
          <button
            type="button"
            onClick={() => today !== null && onSelectDay(today)}
            disabled={disabled}
            className={[
              "pb-1 text-sm font-medium transition-colors border-b-2",
              todaySelected
                ? "border-[#C8503C] text-ink"
                : "border-transparent text-ink-light",
              disabled ? "opacity-40 cursor-not-allowed" : "",
            ].join(" ")}
          >
            Сегодня
          </button>

          {/* Завтра */}
          <button
            type="button"
            onClick={() => tomorrow !== null && onSelectDay(tomorrow)}
            disabled={disabled}
            className={[
              "pb-1 text-sm font-medium transition-colors border-b-2",
              tomorrowSelected
                ? "border-[#C8503C] text-ink"
                : "border-transparent text-ink-light",
              disabled ? "opacity-40 cursor-not-allowed" : "",
            ].join(" ")}
          >
            Завтра
          </button>

          {/* Numbered days — wall calendar style */}
          {days.map((day, index) => (
            <button
              key={day.date?.toDateString() ?? `day-${index}`}
              type="button"
              onClick={() => day.date !== null && onSelectDay(day.date)}
              disabled={disabled || day.date === null}
              aria-hidden={day.date === null}
              aria-pressed={day.isSelected}
              className={[
                "relative flex w-10 shrink-0 flex-col items-center justify-center rounded-lg border-2 border-transparent py-1",
                disabled ? "opacity-40 cursor-not-allowed" : "",
              ].join(" ")}
            >
              {day.isSelected && (
                <motion.span
                  aria-hidden="true"
                  data-testid="calendar-date-frame"
                  className="pointer-events-none absolute -inset-0.5 rounded-lg border-2 border-[#C8503C]"
                  style={{ x: frameX }}
                />
              )}
              <span
                className={[
                  "text-[9px] uppercase leading-none min-h-[9px] mb-0.5",
                  day.isSelected ? "text-[#C8503C]" : "text-ink-light",
                ].join(" ")}
              >
                {day.dayName}
              </span>
              <span
                className={[
                  "text-[16px] leading-none min-h-[16px] font-semibold",
                  day.isSelected ? "text-[#C8503C] font-bold" : "text-ink-mid",
                ].join(" ")}
              >
                {day.dayNumber}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default CalendarLine;
