"use client";

import { useState } from "react";
import { Overlay } from "./Overlay";
import { LocationPickerList } from "./LocationPickerList";

export interface LocationFilterProps {
  /** GH #708: the selector item carries the link key — the layer from spec §5;
   * hint — подпись под названием в overlay (07.12.2026). */
  locations: { id: string; title: string; kind?: 'studio' | 'art_point'; shortTitle?: string; hint?: string }[];
  /** Pill caption — computed by the parent via locationFilterLabel (#708). */
  label: string;
  /** The address carries keys — the pill is filled with the brand colour;
   * the «Все локации» row stays unhighlighted (no single selected id while
   * two+ keys or the dictionary is not loaded yet). */
  active: boolean;
  allSelected?: boolean;
  /** Exactly one known studio — its id, otherwise null. */
  selectedLocation: string | null;
  selectedLocationIds?: string[];
  onSelectLocation: (locationId: string | null) => void;
  onSelectGroup?: (locationIds: string[]) => void;
}

export function LocationFilter({
  locations,
  label,
  active,
  allSelected,
  selectedLocation,
  selectedLocationIds,
  onSelectLocation,
  onSelectGroup,
}: LocationFilterProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      {/* Pill trigger */}
      <button
        type="button"
        data-testid="location-filter-trigger"
        aria-haspopup="true"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(true)}
        className={[
          "rounded-full px-3 py-1.5 text-sm whitespace-nowrap transition flex items-center gap-1.5 max-w-full min-w-0",
          active
            ? "bg-[#004D56] text-white"
            : "border border-[#E0E0E1] text-[#555555] hover:border-[#004D56] hover:text-[#004D56]",
        ].join(" ")}
      >
        {/* Pin icon */}
        <svg
          className="w-3.5 h-3.5 flex-shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
          <circle cx="12" cy="10" r="3" />
        </svg>
        {/* Длинная подпись (имя выбранной студии, 2+ студий) — обрез с
            многоточием: пилюля не уходит за пределы строки (07.12.2026). */}
        <span className="min-w-0 truncate">{label}</span>
        <svg
          className="w-3 h-3 flex-shrink-0 opacity-60"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {/* Overlay with location list — разметка общая с пилюлей hero
          (LocationPickerList, решение владельца 07.12.2026); swipeToClose —
          как у overlay пилюль hero. */}
      <Overlay isOpen={isOpen} onClose={() => setIsOpen(false)} size="half" title="Выберите локацию" swipeToClose>
        <LocationPickerList
          locations={locations}
          allSelected={allSelected ?? !active}
          selectedLocation={selectedLocation}
          selectedLocationIds={selectedLocationIds}
          onPickGroup={onSelectGroup ? (ids) => { onSelectGroup(ids); setIsOpen(false); } : undefined}
          onPick={(locationId) => {
            onSelectLocation(locationId);
            setIsOpen(false);
          }}
          onNavigate={() => setIsOpen(false)}
        />
      </Overlay>
    </>
  );
}

export default LocationFilter;
