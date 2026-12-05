const MONTHS_GENITIVE: Record<number, string> = {
  0: 'января',
  1: 'февраля',
  2: 'марта',
  3: 'апреля',
  4: 'мая',
  5: 'июня',
  6: 'июля',
  7: 'августа',
  8: 'сентября',
  9: 'октября',
  10: 'ноября',
  11: 'декабря',
};

export function formatPrice(min: number, max?: number): string {
  const formatted = (n: number) => n.toLocaleString('ru-RU').replace(/\u00A0/g, ' ');
  if (max !== undefined && max !== min) {
    return `${formatted(min)} – ${formatted(max)} ₽`;
  }
  return `${formatted(min)} ₽`;
}

export function formatDate(isoDate: string): string {
  // GH #727: a bare "YYYY-MM-DD" is a calendar date as written. `new Date()`
  // would parse it as a UTC instant and shift it a day back west of UTC;
  // the fields are read from the string instead. A string with a time part
  // is still parsed as a local date-time (no zone in it).
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const date = bare ? new Date(Number(bare[1]), Number(bare[2]) - 1, Number(bare[3])) : new Date(isoDate);
  const day = date.getDate();
  const month = MONTHS_GENITIVE[date.getMonth()];
  return `${day} ${month}`;
}

export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins} мин`;
  if (mins === 0) return `${hours} ч`;
  return `${hours} ч ${mins} мин`;
}
