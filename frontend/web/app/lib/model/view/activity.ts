import type { TariffView } from './tariff';

export type ActivityTag = 'взрослым' | 'вместе' | 'детям';

export interface NextTimeOption {
  id: string;
  date: string;
  time: string;
}

export interface ActivityView {
  id: string;
  /** Service id — lets detail overlays query service-scoped data (e.g. photos, #576). */
  serviceId: string;
  title: string;
  category: ActivityTag;
  imageUrl: string;
  time: string;
  duration: string;
  location: { id: string; title: string; address?: string; shortTitle?: string };
  locationKind?: 'studio' | 'art_point';
  guestsCount: number;
  /** Raw activity capacity (#634); undefined → capacity unknown (card degrades to «Уже N гостя/гостей»). */
  capacity?: number;
  /** Free slots = max(0, capacity − occupied), computed in the mapper (#634); undefined when capacity is unknown. */
  free?: number;
  material: string;
  size: string;
  priceMin: number;
  priceMax: number;
  teacherName: string;
  teacherAvatar?: string;
  teacherDetails?: string;
  date: string;
  priceFormatted: string;
  dateFormatted: string;
  endDateFormatted?: string;
  endTime?: string;
  serviceDescription?: string;
  cutoffKey?: string;
  categoryColor: string;
  nextTimes?: NextTimeOption[];
  priceDetails?: string;
  /** Service tariffs for the booking overlay (#499); empty/undefined for tariff-free services. */
  tariffs?: TariffView[];
  groupBookingUnavailable?: boolean;
  materialDetails?: string;
  locationDetails?: string;
}

export interface ActivityCardView {
  id: string;
  imageUrl: string;
  category: ActivityTag;
  title: string;
  time: string;
  duration: string;
  guestsCount: number;
  priceMin: number;
  priceMax: number;
}

export interface ActivityFiltersView {
  /** Filter by exact date (YYYY-MM-DD) */
  date?: string;
  /** Start of date range (YYYY-MM-DD) */
  dateStart?: string;
  /** End of date range (YYYY-MM-DD) */
  dateEnd?: string;
  /** Filter by location ID */
  location?: string;
  /** Filter by activity tag (возрастная группа) */
  tag?: ActivityTag;
}
