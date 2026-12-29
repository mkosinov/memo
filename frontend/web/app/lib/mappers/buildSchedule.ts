import { ScheduleDTO, buildSchedule, resolveById } from '@memo/domain';
import type { ScheduleIndex } from '@memo/domain';
import type { ActivityResponse, ServicePublicResponse, MasterPublicResponse, LocationPublicResponse } from '@memo/api-client';
import type { TariffView } from '@/app/lib/model/view/tariff';
import { businessDateKey } from '@/app/lib/business-time';

// ─── Re-export for backward compatibility ──────────────────────────────────
export type { ScheduleIndex } from '@memo/domain';

// ─── Web-specific extension ────────────────────────────────────────────────
export interface WebScheduleDTO extends ScheduleDTO {
  material: string;
  size: string;
  /** Service tariffs for the booking overlay (#499); empty for tariff-free services. */
  tariffs: TariffView[];
  groupBookingUnavailable?: boolean;
  /** Link key of the location (short_title) — resolves the «О студии» page
   * link in the activity detail hint (owner decision 07.12.2026). */
  locationShortTitle?: string;
  locationKind: 'studio' | 'art_point';
  overlapDateKeys: string[];
  endDate: string;
  endTime: string;
  cutoffKey?: string;
  serviceDescription: string;
}

// ─── Helper functions ──────────────────────────────────────────────────────

function extractTime(iso: string): string {
  return iso.slice(11, 16); // "2026-06-01T10:00:00" → "10:00"
}

function extractDate(iso: string): string {
  return iso.slice(0, 10); // "2026-06-01T10:00:00" → "2026-06-01"
}

function businessEnd(start: string, durationMinutes: number): { endDate: string; endTime: string; cutoffKey: string; dateKeys: string[] } {
  const startMs = Date.parse(`${start.slice(0, 19)}Z`);
  const endMs = startMs + durationMinutes * 60_000;
  const dateKeys: string[] = [];
  for (let day = Date.UTC(new Date(startMs).getUTCFullYear(), new Date(startMs).getUTCMonth(), new Date(startMs).getUTCDate()); day < endMs; day += 86_400_000) {
    const keyDate = new Date(day);
    if (startMs < day + 86_400_000 && endMs > day) {
      dateKeys.push(`${keyDate.getUTCFullYear()}-${String(keyDate.getUTCMonth() + 1).padStart(2, '0')}-${String(keyDate.getUTCDate()).padStart(2, '0')}`);
    }
  }
  const end = new Date(endMs);
  const endDate = `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}-${String(end.getUTCDate()).padStart(2, '0')}`;
  const cutoff = new Date(endMs - 120 * 60_000);
  const cutoffKey = `${cutoff.getUTCFullYear()}-${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}-${String(cutoff.getUTCDate()).padStart(2, '0')}T${String(cutoff.getUTCHours()).padStart(2, '0')}:${String(cutoff.getUTCMinutes()).padStart(2, '0')}:${String(cutoff.getUTCSeconds()).padStart(2, '0')}`;
  return { endDate, endTime: `${String(end.getUTCHours()).padStart(2, '0')}:${String(end.getUTCMinutes()).padStart(2, '0')}`, cutoffKey, dateKeys };
}

function computePriceHint(tariffs: { title: string; price: number }[]): string {
  return tariffs.map(t => `${t.title}: ${t.price}₽`).join(', ');
}

// #606: vitrine tags are plain strings — no {id, title} objects on this path.
function buildTagSet(serviceTags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const t of serviceTags) {
    if (!seen.has(t)) {
      seen.add(t);
      result.push(t);
    }
  }
  return result;
}

// ─── Main builder ──────────────────────────────────────────────────────────

/** #601/#606: the location, masters and services maps carry PUBLIC
 * dictionary rows — exactly the ADR-015 showcase fields; this builder
 * reads only title/address/location_hint, first/last name + avatar, and
 * title/image_url/tariffs/materials/tags. Detail fields (description,
 * ages, specialty) ride the transport but are not read (spec §3.4). */
export function buildWebSchedule(
  activities: ActivityResponse[],
  services: Map<string, ServicePublicResponse>,
  masters: Map<string, MasterPublicResponse>,
  locations: Map<string, LocationPublicResponse>,
  dateRange?: { dateFrom: string; dateTo: string },
) {
  // Phase 1: Build all WebScheduleDTOs
  const dtos: WebScheduleDTO[] = [];

  for (const act of activities) {
    const service = services.get(act.service_id);
    const master = masters.get(act.master_id);
    const location = locations.get(act.location_id);

    if (!service || !master || !location) continue;

    const tariffs = service.tariffs ?? [];
    // #676: group contexts (price range, DTO tariffs → booking counters) count
    // GROUP tariffs only — POSITIVE match, future types stay out by default.
    // priceHint below intentionally renders ALL tariffs (individual rows stay
    // advertised in the price list).
    const groupTariffs = tariffs.filter(t => t.tariff_type === "group");
    const end = businessEnd(act.start, act.duration);
    const prices = groupTariffs.map(t => t.price);
    const priceMin = prices.length > 0 ? Math.min(...prices) : 0;
    const priceMax = prices.length > 0 ? Math.max(...prices) : 0;

    // GH #223 §9: derive materials from service links (display rule: note ?? description).
    const materials = service.materials ?? [];
    const materialLines = materials.map(m => m.note ?? m.description);
    const materialDetails = materialLines.length > 0 ? materialLines.join('\n') : undefined;
    // Response is ordered by material title ASC (spec §3.3) — first title drives the chip.
    const material = materials[0]?.title ?? '';

    const dto: WebScheduleDTO = {
      // Domain fields
      id: act.id,
      masterId: act.master_id,
      serviceId: act.service_id,
      locationId: act.location_id,
      masterName: `${master.first_name} ${master.last_name}`,
      serviceTitle: service.title,
      date: extractDate(act.start),
      time: extractTime(act.start),
      durationMinutes: act.duration,
      occupied: act.occupied,
      capacity: act.capacity,
      locationName: location.title,
      locationAddress: location.address ?? undefined,
      locationHint: location.location_hint ?? undefined,
      locationShortTitle: location.short_title ?? undefined,
      locationKind: location.kind ?? 'studio',
      overlapDateKeys: location.kind === 'art_point'
        ? end.dateKeys.filter((date) => !dateRange || (date >= dateRange.dateFrom && date <= dateRange.dateTo))
        : [extractDate(act.start)],
      endDate: end.endDate,
      endTime: end.endTime,
      cutoffKey: location.kind === 'art_point' ? end.cutoffKey : undefined,
      serviceDescription: service.description,
      materialDetails,
      priceMin,
      priceMax,
      priceHint: computePriceHint(location.kind === 'art_point' ? groupTariffs : tariffs),
      groupBookingUnavailable: service.group_booking_unavailable,
      tariffs: groupTariffs.map(t => ({ id: t.id, title: t.title, price: t.price, description: t.description ?? undefined })),
      image_url: service.image_url || '',
      tags: buildTagSet(service.tags ?? []),
      masterAvatar: master.avatar_url ?? undefined,
      // Web-only fields
      material,
      size: '',
    };

    dtos.push(dto);
  }

  // Phase 2: Build generic schedule index
  const index = buildSchedule(dtos, {
    getDateKey: item => item.date,
    getDateKeys: item => item.overlapDateKeys,
    getServiceKey: item => item.serviceTitle,
  });

  // Phase 3: nextTimes post-processing
  // GH #727: the studio's calendar date, keyed from the calendar fields.
  const todayStr = businessDateKey();

  for (const dto of dtos) {
    const locIdx = index.byLocation[dto.locationId];
    if (!locIdx) continue;
    const svcIds = locIdx.byServiceId.get(dto.serviceTitle) ?? [];
    const nextIds = svcIds
      .map(sid => index.byId.get(sid)!)
      .filter(a => a.id !== dto.id && a.date >= todayStr && (a.date > dto.date || (a.date === dto.date && a.time > dto.time)))
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
      .slice(0, 6)
      .map(a => ({ id: a.id, date: a.date, time: a.time }));
    if (nextIds.length > 0) {
      (dto as unknown as Record<string, unknown>).nextTimes = nextIds;
    }
  }

  return index;
}

export { resolveById };
