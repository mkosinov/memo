import type { LocationPublicResponse } from '@memo/api-client';
import type { LocationView } from '@/app/lib/model/view/location';

/** Public dictionary row → view (GH #479/#601): the anonymous contract
 * carries exactly 5 fields — id/title/short_title/address/location_hint
 * (#708 adds `short_title`, the `?locations=` link key) — the mock-era
 * `hours`/`photoUrl` fields are gone with the homemade DTO, the staff
 * fields never left the server. */
export function toLocationViewFromResponse(raw: LocationPublicResponse): LocationView {
  return {
    id: raw.id,
    title: raw.title,
    ...(raw.kind ? { kind: raw.kind } : {}),
    shortTitle: raw.short_title ?? undefined,
    address: raw.address ?? '',
    hint: raw.location_hint ?? undefined,
  };
}
