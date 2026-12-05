import { useState, useMemo, useCallback } from "react";
import type { CalendarDay } from "@/app/lib/model/view/calendar";
import { useToday } from "@/app/hooks/useToday";
import { addDays, isSameCalendarDate } from "@/app/lib/business-time";

const RUSSIAN_DAY_NAMES = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"] as const;

export type CalendarTab = "today" | "tomorrow";

export interface UseCalendarDaysOptions {
  selectedDate?: Date;
  daysCount?: number;
}

export function useCalendarDays(options?: UseCalendarDaysOptions) {
  const daysCount = options?.daysCount ?? 14;
  // GH #727: the date is read by useToday only (the studio's calendar date);
  // outside the browser it is unknown (null) and the chips carry no labels.
  const today = useToday();
  // The day the visitor picked; null = today by default.
  const [pickedDate, setPickedDate] = useState<Date | null>(
    () => options?.selectedDate ?? null,
  );
  const selectedDate = pickedDate ?? today;

  const days = useMemo<CalendarDay[]>(() => {
    if (today === null) {
      return Array.from({ length: daysCount }, (_, i) => ({
        date: null,
        dayName: "",
        dayNumber: null,
        isToday: i === 0,
        isSelected: i === 0,
      }));
    }

    const result: CalendarDay[] = [];

    for (let i = 0; i < daysCount; i++) {
      const date = addDays(today, i);

      result.push({
        date,
        dayName: RUSSIAN_DAY_NAMES[date.getDay()],
        dayNumber: date.getDate(),
        isToday: i === 0,
        isSelected: selectedDate !== null && isSameCalendarDate(date, selectedDate),
      });
    }

    return result;
  }, [daysCount, selectedDate, today]);

  const selectDate = useCallback((date: Date) => {
    setPickedDate(date);
  }, []);

  return { days, selectedDate, selectDate };
}
