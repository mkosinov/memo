/**
 * UI types for the calendar line component.
 */
export interface CalendarDay {
  /** GH #727: null while the clock is unknown (markup built outside the
   * browser) — the chip has no label. */
  date: Date | null;
  dayName: string;
  dayNumber: number | null;
  isToday: boolean;
  isSelected: boolean;
}
