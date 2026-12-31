"use client";

import type { ActivityView } from "@/app/lib/model/view/activity";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useServicePhotos } from "../hooks/useServicePhotos";
import { Overlay } from "./Overlay";
import { Button } from "./Button";
import { studioPageHrefByKey } from "../content/studios";
import { addDays, businessTimeKey, calendarDateKey, dateFromKey } from "../lib/business-time";
import type { TariffView } from "../lib/model/view/tariff";

export interface ActivityDetailProps {
  isOpen: boolean;
  onClose: () => void;
  activityId: string;
  activities: ActivityView[];
  onBook?: () => void;
  onSelectActivity?: (activity: ActivityView) => void;
}

function formatPrice(value: number): string {
  return value.toLocaleString("ru-RU");
}

type FormatRow = { title: string; kid?: TariffView; adult?: TariffView; shared?: TariffView };

function formatRows(tariffs: TariffView[]): FormatRow[] {
  const rows: FormatRow[] = [];
  for (const tariff of tariffs) {
    // The anonymous service dictionary omits tariff.audience; the catalog
    // contract for art points includes the age category in each tariff title.
    const audience = /детск(?:ий|ая|ое|ого|ому)/i.test(tariff.title) ? 'kid'
      : /взросл(?:ый|ая|ое|ого|ому)/i.test(tariff.title) ? 'adult' : 'all';
    const title = audience === 'all' ? tariff.title.trim()
      : tariff.title.replace(/детск(?:ий|ая|ое|ого|ому)|взросл(?:ый|ая|ое|ого|ому)/ig, '')
        .replace(/^[\s():—–-]+|[\s():—–-]+$/g, '').replace(/\s{2,}/g, ' ').trim() || tariff.title.trim();
    const key = audience === 'kid' ? 'kid' : audience === 'adult' ? 'adult' : 'shared';
    let row = rows.find((item) => item.title.toLocaleLowerCase('ru') === title.toLocaleLowerCase('ru') && !item[key]);
    if (!row) {
      row = { title };
      rows.push(row);
    }
    row[key] = tariff;
  }
  return rows;
}

/** Hint with underlined trigger text */
function HintText({
  details,
  align = "left",
  direction = "down",
  popupFooter,
  children,
}: {
  details?: string;
  align?: "left" | "right";
  /** "down" (default) drops the popup below the trigger; "up" pops it above —
      the price hint sits on the LAST content row, and a downward popup would
      hang over the panel footer's «Участвовать» button (#739: the taller 4:3
      photo pushed the bottom rows further down). */
  direction?: "up" | "down";
  /** Extra content inside the popup under the text — «О студии» link of the
   * location hint (owner decision 07.12.2026). */
  popupFooter?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  // Стандартное поведение всплывающей подсказки: клик/тап вне поля и Escape
  // закрывают его (решение владельца 07.12.2026). Слушатель ставится только
  // у открытой подсказки; клики внутри поля (включая «О студии») не закрывают.
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        rootRef.current &&
        e.target instanceof Node &&
        !rootRef.current.contains(e.target)
      ) {
        setIsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  if (!details) return <>{children}</>;

  return (
    <span
      ref={rootRef}
      className="inline-flex items-center gap-1 cursor-pointer group relative"
      role="button"
      tabIndex={0}
      aria-label={`Подробнее о ${children}`}
      onClick={() => setIsOpen(!isOpen)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setIsOpen(!isOpen); } }}
    >
      <span className="border-b border-dashed border-[#888888]/60 group-hover:border-[#004D56] transition-colors">
        {children}
      </span>
      <span className="w-4 h-4 rounded-full border border-[#888888] text-[10px] text-[#888888] flex items-center justify-center flex-shrink-0 group-hover:border-[#004D56] group-hover:text-[#004D56] transition-colors">
        i
      </span>
      {isOpen && (
        <span className={`absolute z-10 w-64 p-3 bg-white rounded-lg shadow-lg border border-gray-200 text-sm text-[#1a1a1a] ${direction === "up" ? "bottom-full mb-1" : "top-full mt-1"} ${align === "right" ? "right-0" : "left-0"}`}>
          {details}
          {popupFooter}
        </span>
      )}
    </span>
  );
}

export function ActivityDetail({
  isOpen,
  onClose,
  activityId,
  activities,
  onBook,
  onSelectActivity,
}: ActivityDetailProps) {
  const activity = activities.find((a) => a.id === activityId);
  // GH #576 (spec §6.4–6.5): one service-scoped photo query feeds the strip.
  // Hooks run before the not-found early return (rules of hooks); real usage
  // always mounts with a resolvable activityId (page.tsx gates the mount).
  const { photos } = useServicePhotos(activity?.serviceId ?? "");
  const [selectedSrc, setSelectedSrc] = useState<string | null>(null);
  if (!activity) return null;

  // GH #634: a sold-out activity (free === 0) must not reach the booking form —
  // the button renders natively disabled and a visible «Мест нет» label explains why.
  const isSoldOut = activity.free === 0;
  const isArtPoint = activity.locationKind === 'art_point';

  // Подсказка локации: поле «Подсказка» — основное содержимое (решение
  // владельца 07.12.2026: связка по названию поля), «Адрес» — запас, чтобы
  // (i) не пропадал у локации с пустой подсказкой. «О студии» — переход на
  // статичную страницу студии по ключу (та же связка, что в селекторе, #731).
  const locationHintDetails = isArtPoint ? undefined : activity.locationDetails ?? activity.location.address;
  const studioHref = isArtPoint ? undefined : studioPageHrefByKey(activity.location.shortTitle);

  // Strip composition (spec §6.5): cover first (when present), then service
  // photos in API order; the strip renders only when the photo set is
  // non-empty — an empty response leaves the photo block as it is today.
  const hasCover = Boolean(activity.imageUrl);
  const hasStrip = photos.length > 0;
  const defaultMainSrc = hasCover ? activity.imageUrl : photos[0]?.largeUrl ?? photos[0]?.url ?? activity.imageUrl;
  const mainSrc = selectedSrc ?? defaultMainSrc;

  const stripItems = [
    ...(hasCover ? [{ key: "cover", src: activity.imageUrl, mainSrc: activity.imageUrl, label: "Обложка занятия" }] : []),
    ...photos.map((photo, index) => ({
      key: photo.id,
      src: photo.url,
      mainSrc: photo.largeUrl ?? photo.url,
      label: photo.caption ? `Фото: ${photo.caption}` : `Фото ${index + 1}`,
    })),
  ];

  const now = businessTimeKey();
  const today = now.slice(0, 10);
  const tomorrow = calendarDateKey(addDays(dateFromKey(today), 1));
  const startKey = (item: ActivityView) => `${item.date}T${item.time.slice(0, 5)}`;
  const currentStart = startKey(activity);
  const otherSessions = activity.serviceId
    ? activities
        .filter((item) => item.id !== activity.id && item.serviceId === activity.serviceId)
        .filter((item) => startKey(item) >= now && startKey(item) !== currentStart)
        .sort((a, b) => startKey(a).localeCompare(startKey(b)))
        .slice(0, 6)
    : [];
  const sessionLabel = (item: ActivityView) => {
    const day = item.date === today ? "Сегодня" : item.date === tomorrow ? "Завтра" : item.dateFormatted;
    return `${day} в ${item.time.slice(0, 5)}`;
  };

  return (
    <Overlay isOpen={isOpen} onClose={onClose} size="dynamic" title={activity.title}
      footer={onBook && !isArtPoint && !activity.groupBookingUnavailable ? (
        isSoldOut ? (
          <div className="flex items-center gap-3">
            <Button variant="primary" size="lg" onClick={onBook} className="flex-1" disabled>
              Участвовать
            </Button>
            <span className="text-sm text-[#888888] whitespace-nowrap">Мест нет</span>
          </div>
        ) : (
          <Button variant="primary" size="lg" onClick={onBook} className="w-full">
            Участвовать
          </Button>
        )
      ) : undefined}
    >
      <div className="flex flex-col gap-4">

        {/* 1. Photo */}
        <div className="rounded-xl overflow-hidden flex-shrink-0 -mx-4 -mt-4">
          <img
            data-testid="activity-photo-main"
            src={mainSrc}
            alt=""
            className="w-full aspect-[4/3] object-cover"
          />
        </div>

        {/* 1b. Thumbnail strip (GH #576, spec §6.5): cover + service photos.
            Keyboard-scrollable group; thumbnails are native buttons swapping
            the main image via local state. */}
        {hasStrip && (
          <div
            data-testid="activity-photo-strip"
            className="-mx-4 px-4 flex gap-2 overflow-x-auto no-scrollbar"
            role="group"
            aria-label="Фотографии занятия"
            tabIndex={0}
          >
            {stripItems.map((item) => (
              <button
                key={item.key}
                type="button"
                data-testid="activity-photo-thumb"
                aria-label={item.label}
                aria-current={mainSrc === item.mainSrc ? "true" : undefined}
                onClick={() => setSelectedSrc(item.mainSrc)}
                className={`flex-shrink-0 rounded-lg overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#004D56] ${
                  mainSrc === item.mainSrc ? "ring-2 ring-[#004D56]" : "ring-1 ring-black/10"
                }`}
              >
                <img
                  src={item.src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  width={80}
                  height={56}
                  className="w-20 h-14 object-cover"
                />
              </button>
            ))}
          </div>
        )}

        {/* 2. Date + time */}
        <div className="flex items-center gap-2 text-sm text-[#1a1a1a]">
          <svg className="w-4 h-4 text-[#888888] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span>{activity.dateFormatted}</span>
          <svg className="w-4 h-4 text-[#888888] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span>{activity.time}</span>
        </div>

        {isArtPoint && (
          <div className="rounded-xl bg-[#004D56]/5 px-3 py-2 text-sm text-[#004D56]">Без предварительной записи</div>
        )}

        {/* 3. Location + Teacher */}
        <div className="flex items-start justify-between text-sm">
          <div>
            <div className="text-[#888888] text-xs">Локация</div>
            <div className="relative inline-block mt-0.5">
              <HintText
                details={locationHintDetails}
                popupFooter={
                  studioHref && (
                    <Link
                      href={studioHref}
                      aria-label={`О студии ${activity.location.title}`}
                      data-testid="location-hint-studio-link"
                      className="mt-2 inline-flex rounded-full border border-[#004D56]/30 px-3 py-1.5 text-sm text-[#004D56] hover:bg-[#004D56]/10 transition"
                    >
                      О студии
                    </Link>
                  )
                }
              >
                {activity.location.title}
              </HintText>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[#888888] text-xs">Мастер</div>
            <div className="flex items-center justify-end gap-2 mt-0.5">
              {activity.teacherAvatar && (
                <img src={activity.teacherAvatar} alt="" className="w-5 h-5 rounded-full object-cover" />
              )}
              <div className="relative inline-block">
                <HintText details={activity.teacherDetails} align="right">
                  {activity.teacherName}
                </HintText>
              </div>
            </div>
          </div>
        </div>

        {isArtPoint && (
          <div className="space-y-2 text-sm">
            {activity.location.address && <div><div className="text-xs text-[#888888]">Адрес</div><div>{activity.location.address}</div></div>}
            {activity.locationDetails && <div data-testid="art-point-location-hint"><div className="text-xs text-[#888888]">Как найти</div><div>{activity.locationDetails}</div></div>}
          </div>
        )}

        {isArtPoint && activity.serviceDescription && (
          <p className="whitespace-pre-wrap text-sm text-[#555555]">{activity.serviceDescription}</p>
        )}

        {/* 4. Material + Cost — the materials block renders ONLY when details exist (GH #223 §9:
            a service with zero linked materials renders no materials block at all) */}
        <div className="flex items-start justify-between text-sm">
          {activity.materialDetails && (
            <div data-testid="material-block">
              <div className="text-[#888888] text-xs">Материал</div>
              <div className="relative inline-block mt-0.5">
                <HintText details={activity.materialDetails}>{activity.material}</HintText>
              </div>
            </div>
          )}
          {!isArtPoint && !activity.groupBookingUnavailable && <div className="text-right ml-auto">
            <div className="text-[#888888] text-xs">Стоимость</div>
            <div className="relative inline-block mt-0.5">
              <HintText details={activity.priceDetails} align="right" direction="up">
                {activity.priceMin === activity.priceMax
                  ? `${formatPrice(activity.priceMin)} ₽`
                  : `${formatPrice(activity.priceMin)} – ${formatPrice(activity.priceMax)} ₽`}
              </HintText>
            </div>
          </div>}
        </div>

        {isArtPoint && (
          <div data-testid="art-point-tariffs" className="min-w-0 space-y-2">
            <div className="text-xs text-[#888888]">Форматы и стоимость</div>
            {activity.tariffs?.length ? (
              <div className="min-w-0 rounded-lg border border-[#E0E0E1] overflow-hidden text-xs">
                <div className="grid grid-cols-[minmax(0,1.4fr)_repeat(2,minmax(0,1fr))] gap-1 border-b border-[#E0E0E1] bg-[#F7F7F7] px-2 py-2 font-semibold">
                  <span>Размер холста</span><span>Детский тариф</span><span>Взрослый тариф</span>
                </div>
                {formatRows(activity.tariffs).map((row, index) => (
                  <div key={`${row.title}-${index}`} className="grid grid-cols-[minmax(0,1.4fr)_repeat(2,minmax(0,1fr))] gap-1 border-b border-[#E0E0E1] last:border-0 px-2 py-2 break-words">
                    <span>{row.title}</span>
                    {row.shared ? <span className="col-span-2">{formatPrice(row.shared.price)} ₽ <span className="text-[#666666]">(общий тариф)</span></span> : <>
                      <span>{row.kid ? `${formatPrice(row.kid.price)} ₽` : '—'}</span>
                      <span>{row.adult ? `${formatPrice(row.adult.price)} ₽` : '—'}</span>
                    </>}
                    {[row.kid, row.adult, row.shared].filter((tariff) => tariff?.description).map((tariff) => (
                      <span key={tariff!.id} className="col-span-3 whitespace-pre-wrap text-[#666666]">{tariff!.description}</span>
                    ))}
                  </div>
                ))}
              </div>
            ) : <p className="text-sm">Стоимость уточняйте на месте</p>}
          </div>
        )}

        {/* 5. Other activities pills */}
        {otherSessions.length > 0 && (
          <div>
            <div className="text-xs text-[#888888] mb-1.5">В другой раз</div>
            <div className="flex flex-wrap gap-1.5">
              {otherSessions.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onSelectActivity?.(a)}
                    className="px-3 py-1.5 rounded-full border border-[#004D56]/30 text-xs text-[#004D56] hover:bg-[#004D56] hover:text-white transition"
                  >
                    {sessionLabel(a)}
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* Spacer so content doesn't get hidden behind the fixed footer */}
        <div className="h-2" />
      </div>
    </Overlay>
  );
}

export default ActivityDetail;
