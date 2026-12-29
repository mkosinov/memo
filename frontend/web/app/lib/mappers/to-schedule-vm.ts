import type { WebScheduleDTO } from '@/app/lib/mappers/buildSchedule';
import type { ScheduleView, ScheduleCardView } from '@/app/lib/model/view/schedule';
import { formatPrice, formatDate, formatDuration } from '@/app/lib/mappers/format';

const TAG_COLORS: Record<string, string> = {
  'новинка': '#C49A2E',
  'хит': '#D4789A',
  'для детей': '#5B8C7A',
  'популярное': '#7A6E9C',
  'индивидуальное': '#8A7840',
  'сезонное': '#6B7E9C',
};

function getTagColors(tags: string[]): string[] {
  return tags.map(t => TAG_COLORS[t] || '#888888');
}

/** GH #634: free slots = max(0, capacity − occupied); undefined when the
 * capacity (or occupied) is unknown / not a finite number — the UI degrades
 * instead of rendering a wrong count. Never returns NaN. */
function computeFree(capacity: number | undefined, occupied: number | undefined): number | undefined {
  if (typeof capacity !== 'number' || !Number.isFinite(capacity)) return undefined;
  if (typeof occupied !== 'number' || !Number.isFinite(occupied)) return undefined;
  return Math.max(0, capacity - occupied);
}

export function toScheduleView(raw: WebScheduleDTO): ScheduleView {
  return {
    id: raw.id,
    serviceId: raw.serviceId,
    title: raw.serviceTitle,
    tags: raw.tags ?? [],
    imageUrl: raw.image_url ?? '',
    time: raw.locationKind === 'art_point' ? `${raw.time} – ${raw.endTime}` : raw.time,
    duration: formatDuration(raw.durationMinutes),
    durationMinutes: raw.durationMinutes,
    location: {
      id: raw.locationId,
      title: raw.locationName,
      address: raw.locationAddress,
      shortTitle: raw.locationShortTitle,
    },
    locationKind: raw.locationKind,
    guestsCount: raw.occupied,
    capacity: raw.capacity,
    free: computeFree(raw.capacity, raw.occupied),
    material: raw.material || '',
    size: raw.size || '',
    priceMin: raw.priceMin,
    priceMax: raw.priceMax,
    masterName: raw.masterName,
    masterAvatar: raw.masterAvatar,
    date: raw.date,
    priceFormatted: formatPrice(raw.priceMin, raw.priceMax),
    dateFormatted: raw.locationKind === 'art_point' && raw.endDate !== raw.date
      ? `${formatDate(raw.date)} — ${formatDate(raw.endDate)}`
      : formatDate(raw.date),
    endDateFormatted: formatDate(raw.endDate),
    endTime: raw.endTime,
    serviceDescription: raw.serviceDescription,
    hasPrice: raw.tariffs.length > 0,
    cutoffKey: raw.cutoffKey,
    tagColors: getTagColors(raw.tags ?? []),
    nextTimes: (raw as unknown as Record<string, unknown>).nextTimes as { id: string; date: string; time: string }[] | undefined,
    priceHint: raw.priceHint,
    tariffs: raw.tariffs,
    groupBookingUnavailable: raw.groupBookingUnavailable,
    materialDetails: raw.materialDetails,
    locationHint: raw.locationHint,
  };
}

export function toCardProps(vm: ScheduleView): ScheduleCardView {
  return {
    id: vm.id,
    imageUrl: vm.imageUrl,
    tags: vm.tags,
    title: vm.title,
    time: vm.time,
    duration: vm.duration,
    guestsCount: vm.guestsCount,
    priceMin: vm.priceMin,
    priceMax: vm.priceMax,
  };
}
