"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LOCATION_FILTER_LABEL_ALL } from "../lib/location-link";
import { studioPageHrefByKey } from "../content/studios";

const ALL_LOCATIONS_MAP_URL = "https://yandex.ru/maps/?um=constructor%3A2382ba872218326dca1dc2de72f6caccf3d1fbffd2ee4199279926c294b9d04f&source=constructorLink";

export interface LocationPickerListProps {
  /** GH #708: the selector item carries the link key — the layer from spec §5;
   * hint — подпись под названием, одна строка с обрезом (07.12.2026). */
  locations: { id: string; title: string; kind?: 'studio' | 'art_point'; shortTitle?: string; hint?: string }[];
  /** «Все локации» highlighted — no single studio is chosen (2+ keys in the
   * address or the dictionary is not loaded yet). */
  allSelected: boolean;
  /** Exactly one known studio — its id, otherwise null. */
  selectedLocation: string | null;
  /** Row pick handler; closing the host overlay stays with the caller. */
  onPick: (locationId: string | null) => void;
  selectedLocationIds?: string[];
  onPickGroup?: (locationIds: string[]) => void;
  /** Called when an «О студии» link is tapped — the host closes its overlay. */
  onNavigate?: () => void;
  /** GH #761: hide the «Все локации» row — the individual booking form needs
   * exactly one studio. Default false: the home page picker keeps the row. */
  hideAllRow?: boolean;
}

/** Общий список селектора локаций: строка «Все локации» + строки студий со
 * ссылками «О студии» (#731). Один источник разметки для обеих пилюль —
 * пилюли hero «Рядом с вами» и селектора у ленты дат: до 07.12.2026 список
 * дублировался в Hero.tsx и отставал (ссылки «О студии» были только в
 * LocationFilter). */
export function LocationPickerList({
  locations,
  allSelected,
  selectedLocation,
  onPick,
  selectedLocationIds = [],
  onPickGroup,
  onNavigate,
  hideAllRow = false,
}: LocationPickerListProps) {
  const groups = [
    { kind: 'studio' as const, label: 'Студии', items: locations.filter((loc) => (loc.kind ?? 'studio') === 'studio') },
    { kind: 'art_point' as const, label: 'Арт-поинты', items: locations.filter((loc) => loc.kind === 'art_point') },
  ].filter((group) => group.items.length > 0);
  const [activeKind, setActiveKind] = useState<'studio' | 'art_point'>(
    locations.find((loc) => loc.id === selectedLocation)?.kind === 'art_point' ? 'art_point' : 'studio',
  );
  useEffect(() => {
    if (selectedLocation) {
      setActiveKind(locations.find((loc) => loc.id === selectedLocation)?.kind === 'art_point' ? 'art_point' : 'studio');
    }
  }, [locations, selectedLocation]);
  const activeGroup = groups.find((group) => group.kind === activeKind) ?? groups[0];
  return (
    <div className="px-2">
      {/* All locations option */}
      {!hideAllRow && (
      <div data-testid="all-locations-row" className={[
        "flex items-center rounded-xl transition",
        allSelected ? "bg-[#004D56]/10 text-[#004D56] font-medium" : "text-[#555555] hover:bg-gray-50",
      ].join(" ")}>
      <button
        type="button"
        onClick={() => onPick(null)}
        className="flex-1 min-w-0 text-left px-3 py-3 flex items-center gap-3"
      >
        {/* Галочка — на месте домика у выбранной строки (решение владельца
            07.12.2026): у всех строк списка ведущая иконка слева — либо
            значок, либо галочка выбора. */}
        {allSelected ? (
          <svg
            className="w-5 h-5 flex-shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        ) : (
          <svg
            className="w-5 h-5 flex-shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
        )}
        <span>{LOCATION_FILTER_LABEL_ALL}</span>
      </button>
      <a
        href={ALL_LOCATIONS_MAP_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onNavigate}
        aria-label="Все локации на карте"
        className="flex-shrink-0 mr-1.5 rounded-full border border-[#004D56]/30 px-2.5 py-1.5 text-sm text-[#004D56] hover:bg-[#004D56]/10 transition"
      >
        На карте
      </a>
      </div>
      )}

      <div className="h-px bg-[#E0E0E1] my-1" />

      <div role="tablist" aria-label="Тип локации" className="flex border-b border-[#E0E0E1]">
        {groups.map((group) => {
          const groupSelected = !allSelected && group.items.every((loc) => selectedLocationIds.includes(loc.id));
          return (
          <div key={group.kind} className={[
            "flex min-w-0 flex-1 items-center justify-center gap-1 border-b-2 -mb-px transition-colors",
            activeGroup?.kind === group.kind
              ? "border-[#004D56] text-[#004D56] font-medium"
              : "border-transparent text-[#666666]",
          ].join(" ")}>
            {onPickGroup && !hideAllRow && (
              <button type="button" aria-label={`Выбрать все: ${group.label}`}
                aria-pressed={groupSelected}
                onClick={() => { setActiveKind(group.kind); onPickGroup(group.items.map((loc) => loc.id)); }}
                className="ml-1 rounded p-1.5"
                title={`Выбрать все: ${group.label}`}
              ><span aria-hidden="true" className="flex h-4 w-4 items-center justify-center rounded border border-current text-xs leading-none">{groupSelected ? '✓' : ''}</span></button>
            )}
            <button type="button" role="tab" aria-selected={activeGroup?.kind === group.kind}
              onClick={() => setActiveKind(group.kind)}
              className="min-w-0 min-h-11 px-1 py-2.5 text-sm whitespace-nowrap"
            >{group.label}</button>
          </div>
        );
        })}
      </div>
      {activeGroup && <section role="tabpanel" aria-label={activeGroup.label}>
      {activeGroup.items.map((loc) => {
        // #731: ссылка на страницу студии — только у той студии из базы,
        // для ключа которой есть статичная страница; сама строка выбора
        // остаётся отдельной кнопкой со своим именем.
        const pageHref = loc.kind === 'art_point' ? undefined : studioPageHrefByKey(loc.shortTitle);
        // Заливка выбора — на ВСЮ строку, вместе с кнопкой «О студии»
        // (решение владельца 07.12.2026). Галочка встаёт на место значка
        // локации: ширина текстовой зоны не зависит от выбора — название
        // не переносится на вторую строку (жалоба той же приёмки).
        const selected = selectedLocation === loc.id || selectedLocationIds.includes(loc.id);
        return (
          <div
            key={loc.id}
            className={[
              "flex items-center rounded-xl transition",
              selected ? "bg-[#004D56]/10 text-[#004D56] font-medium" : "text-[#555555] hover:bg-gray-50",
            ].join(" ")}
          >
            <button
              type="button"
              onClick={() => onPick(loc.id)}
              className="flex-1 min-w-0 text-left px-3 py-3 flex items-center gap-3"
            >
              {/* Значок локации; у выбранной строки — галочка вместо него */}
              {selected ? (
                <svg
                  className="w-5 h-5 flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg
                  className="w-5 h-5 flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
              )}
              {/* Название + подпись-подсказка: обе в одну строку, обрез с
                  многоточием у правого края (решение владельца 07.12.2026:
                  подсказка из поля «Подсказка»; 11px — чтобы «закрытая
                  территория отеля» влезала целиком; название без переноса —
                  доработка той же приёмки). Подпись aria-hidden: она
                  декоративный дублирующий текст, доступное имя кнопки —
                  точное название студии (на нём стоят точные поиски e2e). */}
              <span className="flex-1 min-w-0">
                <span className="block truncate">{loc.title}</span>
                {loc.hint && (
                  <span aria-hidden="true" className="block text-[11px] text-[#888888] truncate">{loc.hint}</span>
                )}
              </span>
            </button>
            {pageHref && (
              <Link
                href={pageHref}
                aria-label={`О студии ${loc.title}`}
                data-testid="location-page-link"
                onClick={onNavigate}
                className="flex-shrink-0 mr-1.5 rounded-full border border-[#004D56]/30 px-2.5 py-1.5 text-sm text-[#004D56] hover:bg-[#004D56]/10 transition"
              >
                О студии
              </Link>
            )}
          </div>
        );
      })}
      </section>}
    </div>
  );
}

export default LocationPickerList;
