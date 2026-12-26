"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { studioPageHrefByKey } from "../content/studios";

const ALL_LOCATIONS_MAP_URL = "https://yandex.ru/maps/?um=constructor%3A2382ba872218326dca1dc2de72f6caccf3d1fbffd2ee4199279926c294b9d04f&source=constructorLink";

export interface LocationPickerListProps {
  /** GH #708: the selector item carries the link key — the layer from spec §5;
   * hint — подпись под названием, одна строка с обрезом (07.12.2026). */
  locations: { id: string; title: string; kind?: 'studio' | 'art_point'; shortTitle?: string; hint?: string; pageHref?: string }[];
  /** Both groups are selected. */
  allSelected: boolean;
  /** Exactly one known studio — its id, otherwise null. */
  selectedLocation: string | null;
  /** Row pick handler; closing the host overlay stays with the caller. */
  onPick: (locationId: string | null) => void;
  selectedLocationIds?: string[];
  onPickGroup?: (locationIds: string[]) => void;
  /** Called when a page or map link is tapped — the host closes its overlay. */
  onNavigate?: () => void;
}

/** Общий список селектора локаций с вкладками и ссылками на страницы.
 * Один источник разметки для обеих пилюль —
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
}: LocationPickerListProps) {
  const groups = [
    { kind: 'studio' as const, label: 'Студии', items: locations.filter((loc) => (loc.kind ?? 'studio') === 'studio') },
    { kind: 'art_point' as const, label: 'Арт-поинты', items: locations.filter((loc) => loc.kind === 'art_point') },
  ].filter((group) => group.items.length > 0);
  const artPointsOnly = selectedLocationIds.length > 0 && selectedLocationIds.every((id) =>
    locations.some((loc) => loc.id === id && loc.kind === 'art_point'));
  const [activeKind, setActiveKind] = useState<'studio' | 'art_point'>(
    artPointsOnly || locations.find((loc) => loc.id === selectedLocation)?.kind === 'art_point' ? 'art_point' : 'studio',
  );
  const [artPointInfoOpen, setArtPointInfoOpen] = useState(false);
  useEffect(() => {
    if (selectedLocation) {
      setActiveKind(locations.find((loc) => loc.id === selectedLocation)?.kind === 'art_point' ? 'art_point' : 'studio');
    }
  }, [locations, selectedLocation]);
  const activeGroup = groups.find((group) => group.kind === activeKind) ?? groups[0];
  const selectedIds = new Set(allSelected ? locations.map((loc) => loc.id) : selectedLocationIds.length ? selectedLocationIds : selectedLocation ? [selectedLocation] : []);
  return (
    <div className="px-2">
      <div className="min-h-[50dvh]">
      <div role="tablist" aria-label="Тип локации" className="flex border-b border-[#E0E0E1]">
        {groups.map((group) => {
          const groupSelected = group.items.every((loc) => selectedIds.has(loc.id));
          return (
          <div key={group.kind} className={[
            "relative flex min-w-0 flex-1 items-center justify-center gap-1 border-b-2 -mb-px transition-colors",
            activeGroup?.kind === group.kind
              ? "border-[#004D56] text-[#004D56] font-medium"
              : "border-transparent text-[#666666]",
          ].join(" ")}>
            {onPickGroup && (
              <button type="button" aria-label={`Выбрать все: ${group.label}`}
                aria-pressed={groupSelected}
                onClick={() => {
                  setActiveKind(group.kind);
                  const next = new Set(selectedIds);
                  for (const loc of group.items) {
                    if (groupSelected) next.delete(loc.id);
                    else next.add(loc.id);
                  }
                  onPickGroup(Array.from(next));
                }}
                className="ml-1 rounded p-1.5"
                title={`Выбрать все: ${group.label}`}
              ><span aria-hidden="true" className="flex h-4 w-4 items-center justify-center rounded border border-current text-xs leading-none">{groupSelected ? '✓' : ''}</span></button>
            )}
            <button type="button" role="tab" aria-selected={activeGroup?.kind === group.kind}
              onClick={() => { setActiveKind(group.kind); setArtPointInfoOpen(false); }}
              className="min-w-0 min-h-11 px-1 py-2.5 text-sm whitespace-nowrap"
            >{group.label}</button>
            {group.kind === 'art_point' && (
              <>
                <button type="button" aria-label="Что такое арт-поинты" aria-expanded={artPointInfoOpen}
                  aria-describedby={artPointInfoOpen ? "art-point-info" : undefined}
                  onClick={() => setArtPointInfoOpen((open) => !open)}
                  className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px] font-semibold leading-none"
                >i</button>
                {artPointInfoOpen && (
                  <div id="art-point-info" role="tooltip" className="absolute right-0 top-full z-10 mt-2 w-56 rounded-lg bg-[#004D56] px-3 py-2 text-xs font-normal text-white shadow-lg">
                    Импровизированная студия рисования в холле отеля
                  </div>
                )}
              </>
            )}
          </div>
        );
        })}
      </div>
      {activeGroup && <section role="tabpanel" aria-label={activeGroup.label}>
      {activeGroup.items.map((loc) => {
        // #731: страница студии есть только для известных статичных ключей;
        // ссылка поинта появится, когда будет готово содержимое его страницы.
        const pageHref = loc.kind === 'art_point' ? loc.pageHref : studioPageHrefByKey(loc.shortTitle);
        // Заливка выбора — на ВСЮ строку, вместе с кнопкой «О студии»
        // (решение владельца 07.12.2026). Галочка встаёт на место значка
        // локации: ширина текстовой зоны не зависит от выбора — название
        // не переносится на вторую строку (жалоба той же приёмки).
        const selected = selectedLocation === loc.id || selectedLocationIds.includes(loc.id);
        return (
          <div
            key={loc.id}
            className={[
              "flex h-16 items-center rounded-xl transition",
              selected ? "bg-[#004D56]/10 text-[#004D56] font-medium" : "text-[#555555] hover:bg-gray-50",
            ].join(" ")}
          >
            <button
              type="button"
              onClick={() => onPick(loc.id)}
              className="flex-1 h-full min-w-0 text-left px-3 py-3 flex items-center gap-3"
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
              <span className="flex flex-1 min-w-0 flex-col justify-center">
                <span className="block truncate">{loc.title}</span>
                {loc.hint && <span aria-hidden="true" className="block text-[11px] text-[#888888] truncate">{loc.hint}</span>}
              </span>
            </button>
            {pageHref && (
              <Link
                href={pageHref}
                aria-label={`${loc.kind === 'art_point' ? 'О поинте' : 'О студии'} ${loc.title}`}
                data-testid="location-page-link"
                onClick={onNavigate}
                className="flex-shrink-0 mr-1.5 rounded-full border border-[#004D56]/30 px-2.5 py-1.5 text-sm text-[#004D56] hover:bg-[#004D56]/10 transition"
              >
                {loc.kind === 'art_point' ? 'О поинте' : 'О студии'}
              </Link>
            )}
            {loc.kind === 'art_point' && !pageHref && (
              <button type="button" disabled aria-label={`О поинте ${loc.title}`}
                title="Страница поинта пока недоступна"
                className="flex-shrink-0 mr-1.5 rounded-full border border-[#004D56]/30 px-2.5 py-1.5 text-sm text-[#004D56] opacity-40 cursor-not-allowed"
              >
                О поинте
              </button>
            )}
          </div>
        );
      })}
      </section>}
      </div>
      <a href={ALL_LOCATIONS_MAP_URL} target="_blank" rel="noopener noreferrer"
        onClick={onNavigate}
        className="mx-2 mb-2 mt-4 block rounded-full border border-[#004D56]/30 px-4 py-2.5 text-center text-sm text-[#004D56] hover:bg-[#004D56]/10 transition"
      >
        Посмотреть все локации (На карте)
      </a>
    </div>
  );
}

export default LocationPickerList;
