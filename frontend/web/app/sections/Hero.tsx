"use client";

import { useState } from "react";
import { Header } from "../ui/Header";
import { Overlay } from "../ui/Overlay";
import { LocationPickerList } from "../ui/LocationPickerList";

export interface HeroProps {
  onMenuToggle?: () => void;
  /** GH #708: the item carries the link key — the layer from spec §5;
   * hint — подпись под названием в overlay (07.12.2026). */
  locations?: { id: string; title: string; kind?: 'studio' | 'art_point'; shortTitle?: string; hint?: string }[];
  selectedLocation?: string | null;
  selectedLocationIds?: string[];
  allSelected?: boolean;
  onSelectLocation?: (locationId: string | null) => void;
  onSelectGroup?: (locationIds: string[]) => void;
}

const PILLS = [
  {
    key: "newbie",
    label: "Новичкам подходит",
    title: "Новичкам подходит",
    content:
      "Наши мастер-классы подходят для любого уровня подготовки. Профессиональный преподаватель шаг за шагом проведёт вас через весь процесс создания картины. Все материалы включены — просто приходите и творите!",
  },
  {
    key: "included",
    label: "Всё включено",
    title: "Всё включено",
    content:
      "В стоимость мастер-класса входит всё необходимое: холст или бумага, краски, кисти, фартук и другие материалы. Готовую работу вы забираете с собой. Творческая уютная атмосфера — в подарок 🎨",
  },
  {
    key: "nearby",
    label: "Рядом с вами",
    title: "Выберите локацию",
  },
] as const;

export function Hero({ onMenuToggle, locations, selectedLocation, selectedLocationIds, allSelected, onSelectLocation, onSelectGroup }: HeroProps) {
  const [activePill, setActivePill] = useState<string | null>(null);

  const currentLocationName = selectedLocation && locations
    ? locations.find((l) => l.id === selectedLocation)?.title
    : null;

  return (
    <section
      className="relative w-full overflow-hidden"
      style={{ height: "36svh", minHeight: "240px", maxHeight: "300px" }}
    >
      {/* Background image */}
      <img
        src="/images/public/wallpaper/main.jpeg"
        alt=""
        data-testid="hero-bg"
        fetchPriority="high"
        className="absolute inset-0 w-full h-full object-cover"
      />

      {/* Gradient overlay */}
      <div
        className="absolute inset-0"
        style={{
          background: "linear-gradient(to bottom, rgba(0,0,0,0.3), rgba(0,0,0,0.6))",
        }}
      />

      {/* Header (transparent on hero) */}
      <Header onMenuToggle={onMenuToggle} isScrolled={false} position="absolute" />

      {/* Centered content */}
      <div className="absolute inset-0 flex flex-col px-4 pb-4 pt-14">
        {/* Spacer to push content down below Header */}
        <div className="flex-1 flex flex-col items-center justify-center">
          {/* Title */}
          <h1
            className="text-xl text-white text-center leading-snug"
            style={{ fontFamily: "var(--font-playfair)", fontWeight: 400 }}
          >
            Рисуйте в горах
            <br />
            и увозите{" "}
            <em
              className="not-italic"
              style={{ fontFamily: "var(--font-great-vibes)", color: "#C49A2E", fontSize: "1.5em", fontWeight: 400 }}
            >
              эмоции
            </em>{" "}
            с собой ♡
          </h1>
        </div>

        {/* Pills row — кликабельные, открывают overlay. Длинное имя
            выбранной локации обрезается многоточием: пилюля не уходит за
            пределы экрана (решение владельца 07.12.2026). */}
        <div className="flex items-center justify-center gap-2">
          {PILLS.map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setActivePill(pill.key)}
              className="flex max-w-full min-w-0 rounded-full px-2.5 py-1 text-[11px] whitespace-nowrap transition hover:opacity-90 active:scale-95"
              style={{ backgroundColor: "rgba(255,255,255,0.85)", color: "#1a1a1a" }}
            >
              <span className="min-w-0 truncate">
                {pill.key === "nearby" && currentLocationName
                  ? `📍 ${currentLocationName}`
                  : pill.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Overlay: Новичкам подходит — заголовок в верхней строке панели
          (title), не в контенте (решение владельца 06.12.2026) */}
      <Overlay
        isOpen={activePill === "newbie"}
        onClose={() => setActivePill(null)}
        size="half"
        title="Новичкам подходит"
        swipeToClose
      >
        <div className="px-2">
          <p className="text-sm text-[#555555] leading-relaxed">
            Наши мастер-классы подходят для любого уровня подготовки. Профессиональный преподаватель
            шаг за шагом проведёт вас через весь процесс создания картины. Все материалы включены —
            просто приходите и творите!
          </p>
          <div className="mt-5 flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">🎨</span>
              <span className="text-sm text-[#555555]">Все материалы предоставляются</span>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">👩‍🏫</span>
              <span className="text-sm text-[#555555]">Опытный преподаватель рядом</span>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">🖼️</span>
              <span className="text-sm text-[#555555]">Готовую работу забираете домой</span>
            </div>
          </div>
        </div>
      </Overlay>

      {/* Overlay: Всё включено */}
      <Overlay
        isOpen={activePill === "included"}
        onClose={() => setActivePill(null)}
        size="half"
        title="Всё включено"
        swipeToClose
      >
        <div className="px-2">
          <p className="text-sm text-[#555555] leading-relaxed">
            В стоимость мастер-класса входит всё необходимое. Вам не нужно ничего приносить с собой —
            только хорошее настроение!
          </p>
          <div className="mt-5 flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">🖌️</span>
              <span className="text-sm text-[#555555]">Холст / бумага, краски, кисти</span>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">👕</span>
              <span className="text-sm text-[#555555]">Фартук, чтобы не испачкаться</span>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">🎨</span>
              <span className="text-sm text-[#555555]">Творческая уютная атмосфера</span>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-lg flex-shrink-0">🎁</span>
              <span className="text-sm text-[#555555]">Готовую работу забираете с собой</span>
            </div>
          </div>
        </div>
      </Overlay>

      {/* Overlay: Рядом с вами (выбор локации) — разметка списка общая
          с селектором у ленты дат (LocationPickerList): ссылки «О студии»
          теперь и здесь (#731, решение владельца 07.12.2026) */}
      <Overlay
        isOpen={activePill === "nearby"}
        onClose={() => setActivePill(null)}
        size="half"
        title="Выберите локацию"
        swipeToClose
      >
        <LocationPickerList
          locations={locations ?? []}
          allSelected={allSelected ?? (!selectedLocation && !selectedLocationIds?.length)}
          selectedLocation={selectedLocation ?? null}
          selectedLocationIds={selectedLocationIds}
          onPickGroup={onSelectGroup ? (ids) => { onSelectGroup(ids); setActivePill(null); } : undefined}
          onPick={(locationId) => {
            onSelectLocation?.(locationId);
            setActivePill(null);
          }}
          onNavigate={() => setActivePill(null)}
        />
      </Overlay>
    </section>
  );
}

export default Hero;
