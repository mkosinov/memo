"use client";

import { useQuery } from "@tanstack/react-query";
import { getIndividualBookingOptions } from "@memo/api-client";
import type { IndividualBookingOptionsResponse } from "@memo/api-client";

/** The anonymous options of the site individual booking (GH #761 §2) — one
 * cached request behind the home card and the form. `staleTime: 0`: a FAILED
 * list is asked for again on the next mount (the form reopened → a new try),
 * a loaded one is served from the cache to both consumers. */
export function useIndividualBookingOptions(enabled = true) {
  const { data, isError, refetch, isLoading } = useQuery<
    IndividualBookingOptionsResponse,
    Error
  >({
    queryKey: ["individual-booking-options"],
    queryFn: () => getIndividualBookingOptions(),
    enabled,
    staleTime: 0,
  });
  return { data, isError, isLoading, refetch };
}
