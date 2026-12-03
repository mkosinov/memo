import type { MKCardProps } from "@/app/ui/MKCard";
import type { ScheduleView } from "@/app/lib/model/view/schedule";

// ─── Carousel card mapper (#691) ───────────────────────────────────────────
// NOTE: not the same as `toScheduleVm.ts`'s `toCardProps` — that lib mapper
// is not used by the carousel; merging the two is out of scope (spec rev.3).

/** Map ScheduleView → MKCardProps for the carousel */
export function toCardProps(
  vm: ScheduleView,
  includeLocation: boolean,
): MKCardProps & { id: string } {
  return {
    id: vm.id,
    imageUrl: vm.imageUrl,
    category: vm.tags[0] as MKCardProps["category"],
    title: vm.title,
    time: vm.time,
    duration: vm.duration,
    guestsCount: vm.guestsCount,
    free: vm.free,
    capacity: vm.capacity,
    priceMin: vm.priceMin,
    priceMax: vm.priceMax,
    // GH #691: the location pill is shown only while the location filter is
    // «Все локации» — with a specific studio selected the pill is omitted.
    ...(includeLocation ? { locationTitle: vm.location.title } : {}),
  };
}
