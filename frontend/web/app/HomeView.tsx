"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useMotionValue } from "framer-motion";
import { Hero } from "./sections/Hero";
import { Reviews } from "./sections/Reviews";
import { GuestGallery, toGalleryEmptyState } from "./sections/GuestGallery";
import { CalendarLine } from "./ui/CalendarLine";
import { ActivityTagFilter } from "./ui/ActivityTagFilter";
import { LocationFilter } from "./ui/LocationFilter";
import { MKCarousel } from "./ui/MKCarousel";
import { ActivityDetail } from "./ui/ActivityDetail";
import { BookingActivityOverlay } from "./ui/BookingActivityOverlay";
import { BookingPrivateOverlay } from "./ui/BookingPrivateOverlay";
import { HamburgerMenu } from "./ui/HamburgerMenu";
import { toCardProps } from "./lib/mappers/to-card-props";
import { useCalendarDays } from "./hooks/useCalendarDays";
import { useToday } from "./hooks/useToday";
import { addDays, businessDate, calendarDateKey, isSameCalendarDate } from "./lib/business-time";
import { useSchedule } from "./hooks/useSchedule";
import { useLocations } from "./hooks/useLocations";
import { useGallery } from "./hooks/useGallery";
import { useIndividualBookingOptions } from "./hooks/useIndividualBookingOptions";
import { individualPriceLabel } from "./lib/individual-booking";
import {
  LOCATION_FILTER_LABEL_ALL,
  LOCATION_FILTER_LABEL_ART_POINTS,
  LOCATION_FILTER_LABEL_STUDIOS,
  LOCATION_KEY_ALL,
  LOCATION_KEY_ART_POINTS,
  locationFilterLabel,
  resolveLocationsByKeys,
} from "./lib/location-link";
import type { MKCardProps } from "./ui/MKCard";
import type { ScheduleView } from "./lib/model/view/schedule";
import type { LocationView } from "./lib/model/view/location";
import type { GalleryPhotoView } from "./lib/model/view/gallery";
import type { GuestPhoto } from "./sections/GuestGallery";
import { getLocationCookie, setLocationCookie } from "./lib/cookies";
import { getCurrentPosition } from "./lib/geolocation";

// ── Backward compat: components still use ActivityView ─────
import type { ActivityView, ActivityTag } from "./lib/model/view/activity";

/** Backward compat adapter: ScheduleView → ActivityView for old UI components */
function toActivityView(s: ScheduleView): ActivityView {
  return {
    id: s.id,
    serviceId: s.serviceId,
    title: s.title,
    category: (s.tags[0] || "") as ActivityTag,
    imageUrl: s.imageUrl,
    time: s.time,
    duration: s.duration,
    location: s.location,
    locationKind: s.locationKind,
    guestsCount: s.guestsCount,
    capacity: s.capacity,
    free: s.free,
    material: s.material,
    size: s.size,
    priceMin: s.priceMin,
    priceMax: s.priceMax,
    teacherName: s.masterName,
    teacherAvatar: s.masterAvatar,
    date: s.date,
    priceFormatted: s.priceFormatted,
    dateFormatted: s.dateFormatted,
    endDateFormatted: s.endDateFormatted,
    endTime: s.endTime,
    serviceDescription: s.serviceDescription,
    cutoffKey: s.cutoffKey,
    categoryColor: s.tagColors[0] || "#888888",
    nextTimes: s.nextTimes,
    priceDetails: s.priceHint,
    tariffs: s.tariffs,
    groupBookingUnavailable: s.groupBookingUnavailable,
    materialDetails: s.materialDetails,
    locationDetails: s.locationHint,
  };
}

/** Map LocationView → LocationFilter location (#708: the item carries the
 * link key — the layer from spec §5; hint — подпись под названием,
 * решение владельца 07.12.2026). */
function toLocationOption(vm: LocationView): {
  id: string;
  title: string;
  kind?: 'studio' | 'art_point';
  shortTitle?: string;
  hint?: string;
} {
  return { id: vm.id, title: vm.title, kind: vm.kind, shortTitle: vm.shortTitle, hint: vm.hint };
}

/** Map GalleryPhotoView → GuestGallery photo */
function toGuestPhoto(vm: GalleryPhotoView): GuestPhoto {
  return { url: vm.url, caption: vm.caption };
}

/**
 * Find the nearest location ID given user coordinates.
 * TODO: Implement haversine distance calculation when locations
 * include latitude/longitude in their DTO.
 */
function findNearestLocationId(
  _latitude: number,
  _longitude: number,
  _locations: Array<{ id: string }>,
): string | null {
  return null;
}

export interface HomeViewProps {
  /** GH #708: the ?locations= keys read from the page address. */
  locationKeys: string[];
  /** The single address writer — replaces the whole key list. */
  onSelectLocations: (keys: string[]) => void;
  /** Suspense-fallback mode: no cards, no schedule requests (spec §2/§4). */
  fallback?: boolean;
}

export function HomeView({
  locationKeys,
  onSelectLocations,
  fallback = false,
}: HomeViewProps) {
  // ── Calendar state (managed by hook) ──
  const { days, selectedDate, selectDate } = useCalendarDays();
  // GH #727: the same "today" the calendar strip uses — the studio's date.
  const today = useToday();

  // ── Filter state ──
  const [selectedTag, setSelectedTag] = useState<string | null>(null);

  // ── UI state ──
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedActivity, setSelectedActivity] = useState<ScheduleView | null>(null);
  const [bookingActivity, setBookingActivity] = useState<ScheduleView | null>(null);
  const [bookingFromLastCard, setBookingFromLastCard] = useState(false);

  // ── Build 14-day window for background fetch ──
  // GH #727: dates are the studio's calendar dates (business-time.ts), keyed
  // from the calendar fields; toISOString() would give the UTC date.
  const studioToday = businessDate();
  const dateStart = calendarDateKey(studioToday);
  const dateEndStr = calendarDateKey(addDays(studioToday, 14));

  // ── Location selection lives in the address (#708) ──
  const {
    locations,
    isLoading: locationsLoading,
    error: locationsError,
  } = useLocations();
  // Справочник загружен и пришёл; во время загрузки и после ошибки — нет.
  const dictionaryLoaded = !locationsLoading && !locationsError;
  const hasKeys = locationKeys.length > 0;
  const allLocationsSelected = locationKeys.length === 1 && locationKeys[0] === LOCATION_KEY_ALL;
  const artPointsSelected = locationKeys.length === 1 && locationKeys[0] === LOCATION_KEY_ART_POINTS;
  const studiosSelected = !hasKeys;
  const selectedLocations = useMemo(
    () => resolveLocationsByKeys(locationKeys, locations),
    [locationKeys, locations],
  );
  // Для одиночного селектора и окна «Рядом с вами»: одна знакомая студия.
  const selectedLocation = selectedLocations.length === 1 ? selectedLocations[0].id : null;
  // Студия без ключа не выбирается и не показывается в селекторе.
  const locationOptions = useMemo(
    () => locations.filter((location) => location.shortTitle?.trim()).map(toLocationOption),
    [locations],
  );
  const selectedLocationIds = studiosSelected
    ? locationOptions.filter((location) => location.kind !== 'art_point').map((location) => location.id)
    : artPointsSelected
      ? locationOptions.filter((location) => location.kind === 'art_point').map((location) => location.id)
      : selectedLocations.map((location) => location.id);
  const allGroupsSelected = allLocationsSelected || (
    locationOptions.some((location) => location.kind !== 'art_point')
    && locationOptions.some((location) => location.kind === 'art_point')
    && locationOptions.every((location) => selectedLocationIds.includes(location.id))
  );
  const filterLabel = studiosSelected ? LOCATION_FILTER_LABEL_STUDIOS
    : allGroupsSelected ? LOCATION_FILTER_LABEL_ALL
    : artPointsSelected ? LOCATION_FILTER_LABEL_ART_POINTS
    : locationFilterLabel({ hasKeys, selectedLocations, dictionaryLoaded });
  // #761: для формы индивидуального МК — все публичные студии без фильтра
  // по ключу ссылки: запись от ключа не зависит.
  const bookingLocationOptions = useMemo(
    () => locations.map(toLocationOption),
    [locations],
  );

  // ── Data hooks ──
  const { schedules, getByDate, isLoading, error } = useSchedule(
    {
      dateStart,
      dateEnd: dateEndStr,
      location: selectedLocation ?? undefined,
      tag: selectedTag ?? undefined,
    },
    { enabled: !fallback },
  );

  useEffect(() => {
    if (selectedActivity && !schedules.some((activity) => activity.id === selectedActivity.id)) {
      setSelectedActivity(null);
      setBookingActivity(null);
    }
  }, [schedules, selectedActivity]);

  // Tariffs data state for the booking overlay (#499): services feed the tariffs,
  // so the schedule query states stand in for the tariffs states.
  const tariffsStatus = isLoading ? "loading" : error ? "error" : ("ready" as const);

  // GH #761: the individual options for the home card's price line — the same
  // cached request the private booking form uses; off in the fallback mode.
  const { data: individualOptions } = useIndividualBookingOptions(!fallback);

  // Client-side filtering by date and tag
  const selectedDateStr = selectedDate ? calendarDateKey(selectedDate) : null;
  const filteredActivities = useMemo(() => {
    let result = schedules;
    if (selectedDateStr) {
      result =
        selectedLocations.length === 1
          ? getByDate(selectedDateStr, selectedLocations[0].id)
          : getByDate(selectedDateStr, "all");
      if (selectedLocations.length >= 2) {
        const selectedIds = new Set(selectedLocations.map((l) => l.id));
        result = result.filter((s) => selectedIds.has(s.location.id));
      }
    }
    if (studiosSelected) result = result.filter((s) => s.locationKind !== 'art_point');
    if (artPointsSelected) result = result.filter((s) => s.locationKind === 'art_point');
    if (selectedTag) {
      result = result.filter((s) => s.tags.includes(selectedTag));
    }
    return result;
  }, [selectedDateStr, selectedLocations, selectedTag, schedules, getByDate, studiosSelected, artPointsSelected]);

  const {
    photos: galleryPhotos,
    isLoading: galleryLoading,
    isLoaded: galleryLoaded,
  } = useGallery();

  // ── Geolocation: detect user location on mount ──
  useEffect(() => {
    const existing = getLocationCookie();
    if (existing) return;

    getCurrentPosition().then((pos) => {
      if (pos) {
        const nearestId = findNearestLocationId(
          pos.latitude,
          pos.longitude,
          locations,
        );
        if (nearestId) {
          setLocationCookie(nearestId);
        }
      }
    });
  }, [locations]);

  // ── Derived data ──
  // Без мигания (спека #708, раздел 2): в запасном режиме (fallback) карточек
  // нет — запасное содержимое не покажет общий каталог, даже если занятия
  // придут до смены содержимого; на реальной странице, пока в адресе есть
  // ключи и справочник не загружен, карточки тоже не показываются — cards
  // пуст, даже если занятия пришли.
  const showCards = !fallback && (!hasKeys || dictionaryLoaded);
  const cards = useMemo(
    () =>
      showCards
        ? filteredActivities.map((vm) => toCardProps(vm, selectedLocations.length !== 1))
        : [],
    [showCards, filteredActivities, selectedLocations],
  );
  const guestPhotos = useMemo(
    () => galleryPhotos.map(toGuestPhoto),
    [galleryPhotos],
  );

  const overlayActivities = useMemo(() => schedules.map(toActivityView), [schedules]);

  const carouselDateLabel = useMemo(() => {
    // GH #727: the default selection is today, even before its date is known.
    if (!selectedDate || today === null) return "сегодня";

    if (isSameCalendarDate(selectedDate, today)) return "сегодня";
    if (isSameCalendarDate(selectedDate, addDays(today, 1))) return "завтра";

    return selectedDate.toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
    });
  }, [selectedDate, today]);

  // ── Last card (custom booking card) ──
  const lastCard = useMemo(
    () =>
      ({
        id: "custom-booking",
        variant: "custom" as const,
        title: "Индивидуальный мастер-класс",
        description: "В удобное для вас время. Материал — на ваш выбор.",
        // GH #761: the lowest individual tariff price; undefined until the
        // public options arrive (or on their failure) — then no price line.
        priceLabel: individualPriceLabel(individualOptions),
      }) as MKCardProps & { id: string },
    [individualOptions],
  );

  // ── Handlers ──
  const handleSelectDay = useCallback(
    (date: Date) => {
      selectDate(date);
    },
    [selectDate],
  );

  const handleSelectTag = useCallback((tag: string | null) => {
    setSelectedTag(tag);
  }, []);

  // Единственный писатель адреса — через свойство (спека #708, раздел 1).
  const handleSelectLocation = useCallback(
    (locationId: string | null) => {
      if (locationId === null) {
        onSelectLocations([LOCATION_KEY_ALL]);
        return;
      }
      const key = locations.find((location) => location.id === locationId)?.shortTitle?.trim();
      onSelectLocations(key ? [key] : []);
    },
    [locations, onSelectLocations],
  );
  const handleSelectGroup = useCallback(
    (ids: string[]) => {
      const selected = new Set(ids);
      const allStudios = locations.filter((location) => location.kind !== 'art_point' && location.shortTitle?.trim());
      const allArtPoints = locations.filter((location) => location.kind === 'art_point' && location.shortTitle?.trim());
      if (allStudios.length && allArtPoints.length && selected.size === allStudios.length + allArtPoints.length
        && [...allStudios, ...allArtPoints].every((location) => selected.has(location.id))) {
        onSelectLocations([LOCATION_KEY_ALL]);
        return;
      }
      if (allStudios.length && selected.size === allStudios.length && allStudios.every((location) => selected.has(location.id))) {
        onSelectLocations([]);
        return;
      }
      if (allArtPoints.length && selected.size === allArtPoints.length && allArtPoints.every((location) => selected.has(location.id))) {
        onSelectLocations([LOCATION_KEY_ART_POINTS]);
        return;
      }
      onSelectLocations(locations.filter((location) => selected.has(location.id)).map((location) => location.shortTitle?.trim()).filter((key): key is string => Boolean(key)));
    },
    [locations, onSelectLocations],
  );

  const handleSelectCard = useCallback(
    (card: MKCardProps & { id: string }) => {
      const activity = schedules.find((a) => a.id === card.id);
      if (activity) {
        setSelectedActivity(activity);
      }
    },
    [schedules],
  );

  const handleBook = useCallback(() => {
    if (selectedActivity) {
      if (selectedActivity.locationKind === 'art_point') return;
      // GH #634: second defence layer — a sold-out activity (free === 0) must
      // not open the booking form even if the (disabled) button somehow fires.
      if (selectedActivity.free === 0) return;
      // #697: the card STAYS mounted beneath the booking overlay — the form's
      // back arrow is a real step back onto it. The success screen's exit and
      // the flow menu clear BOTH states (handleExitBookingFlow).
      setBookingActivity(selectedActivity);
    }
  }, [selectedActivity]);

  const handleCloseActivityDetail = useCallback(() => {
    setSelectedActivity(null);
  }, []);

  // ── Switching between activities in ActivityDetail ──
  const switchTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const handleSelectActivity = useCallback(
    (activity: ScheduleView | null) => {
      clearTimeout(switchTimerRef.current);
      if (activity === null) {
        setSelectedActivity(null);
        return;
      }
      if (selectedActivity !== null && selectedActivity.id !== activity.id) {
        // Close overlay, then reopen with new activity after exit animation
        setSelectedActivity(null);
        switchTimerRef.current = setTimeout(() => {
          setSelectedActivity(activity);
        }, 300);
      } else {
        setSelectedActivity(activity);
      }
    },
    [selectedActivity],
  );

  const handleCloseBooking = useCallback(() => {
    // #697: the form/auth step's back arrow and swipe — a step back onto the
    // still-mounted activity card (selectedActivity survives).
    setBookingActivity(null);
  }, []);

  /** #697: the WHOLE flow exit — the success screen's «Закрыть»/swipe and the
   * flow menu clear the booking AND the card beneath, otherwise a post-booking
   * close would reopen the card. */
  const handleExitBookingFlow = useCallback(() => {
    setBookingActivity(null);
    setSelectedActivity(null);
  }, []);

  const handleMenuToggle = useCallback(() => {
    setMenuOpen((prev) => !prev);
  }, []);

  const handleCloseMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const handleTapLastCard = useCallback(() => {
    setBookingFromLastCard(true);
    setBookingActivity(null);
  }, []);

  const handleShowAgain = useCallback(() => {
    // Reset carousel to show cards again — handled by MKCarousel.resetToStack()
  }, []);

  const adjacentDate = (offset: number) => {
    if (!selectedDate) return null;
    const target = addDays(selectedDate, offset);
    return days.find(day => day.date && isSameCalendarDate(day.date, target))?.date ?? null;
  };
  const nextDate = adjacentDate(1);
  const previousDate = adjacentDate(-1);
  const dateSwipeProgress = useMotionValue(0);
  const advancingFrom = useRef<string | null>(null);
  const changeCarouselDate = (date: Date) => {
    if (advancingFrom.current === selectedDateStr) return;
    advancingFrom.current = selectedDateStr;
    selectDate(date);
  };
  useEffect(() => {
    advancingFrom.current = null;
  }, [selectedDateStr]);

  return (
    <main className="bg-surface min-h-screen">
      {/* 1. Hero */}

      {/* Hero — scrolls away */}
      <Hero
        onMenuToggle={handleMenuToggle}
        locations={locationOptions}
        selectedLocation={selectedLocation}
        selectedLocationIds={selectedLocationIds}
        allSelected={allGroupsSelected}
        onSelectLocation={handleSelectLocation}
        onSelectGroup={handleSelectGroup}
      />

      {/* 2–6. Workspace — sticks to viewport when scrolled into view.
           Высота — h-working-area: константные 100lvh, под спрятанную
           адресную строку (решение владельца 06.12.2026, итерация 7,
           детали в globals.css). Класс snap-start — точка «магнита»
           прокрутки: жест, законченный рядом с началом области, мягко
           дотягивается до «лента дат у края экрана» (html: scroll-snap-
           type proximity в globals.css).
           id="schedule" — якорь для скрипта прокрутки по ссылке (GH #708,
           раздел 3), data-testid — подпись для тестов. */}
      <div
        id="schedule"
        data-testid="schedule-section"
        className="sticky top-0 h-working-area snap-start flex flex-col bg-surface"
      >
        {/* CalendarLine */}
        <CalendarLine
          selectedDate={selectedDate}
          swipeProgress={dateSwipeProgress}
          days={days}
          onSelectDay={handleSelectDay}
          disabled={isLoading}
        />

        {/* Фильтры: Локация и Кому в одну аккуратную строку */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[#E0E0E1]/30 overflow-x-auto no-scrollbar">
          <LocationFilter
            locations={locationOptions}
            label={filterLabel}
            active={hasKeys}
            selectedLocation={selectedLocation}
            selectedLocationIds={selectedLocationIds}
            allSelected={allGroupsSelected}
            onSelectLocation={handleSelectLocation}
            onSelectGroup={handleSelectGroup}
          />
          <ActivityTagFilter
            selectedCategory={selectedTag}
            onSelectCategory={handleSelectTag}
          />
        </div>

        {/* MKCarousel — fills remaining space */}
        <div className="flex-1 min-h-0">
          <MKCarousel
            key={JSON.stringify([selectedDateStr, locationKeys, selectedTag])}
            cards={cards}
            lastCard={lastCard}
            onSelectCard={handleSelectCard}
            onTapLastCard={handleTapLastCard}
            onShowAgain={handleShowAgain}
            onNextDay={nextDate ? () => changeCarouselDate(nextDate) : undefined}
            onPreviousDay={previousDate ? () => changeCarouselDate(previousDate) : undefined}
            dateSwipeProgress={dateSwipeProgress}
            dateLabel={carouselDateLabel}
          />
        </div>

        {/* Reviews */}
        <div>
          <Reviews />
        </div>

        {/* GuestGallery — final section of the page */}
        <div className="pb-6">
          <GuestGallery
            photos={guestPhotos}
            emptyState={toGalleryEmptyState(galleryLoaded, galleryLoading)}
          />
        </div>
      </div>

      {/* 8. HamburgerMenu */}
      <HamburgerMenu isOpen={menuOpen} onClose={handleCloseMenu} />

      {/* 9. ActivityDetail */}
      {selectedActivity && (
        <ActivityDetail
          isOpen={!!selectedActivity}
          onClose={handleCloseActivityDetail}
          activityId={selectedActivity.id}
          activities={overlayActivities}
          onBook={handleBook}
          onSelectActivity={(option) => {
            const session = schedules.find(({ id }) => id === option.id);
            if (session) handleSelectActivity(session);
          }}
        />
      )}

      {/* 10. BookingOverlay (regular) */}
      {bookingActivity && (
        <BookingActivityOverlay
          isOpen={!!bookingActivity}
          onClose={handleCloseBooking}
          onExitFlow={handleExitBookingFlow}
          activityId={bookingActivity.id}
          activities={overlayActivities}
          tariffsStatus={tariffsStatus}
        />
      )}

      {/* 11. BookingPrivateOverlay (individual MK) */}
      {bookingFromLastCard && (
        <BookingPrivateOverlay
          isOpen={bookingFromLastCard}
          onClose={() => setBookingFromLastCard(false)}
          preferredDate={
            selectedDate ? calendarDateKey(selectedDate) : undefined
          }
          preferredLocation={selectedLocation ?? undefined}
          locations={bookingLocationOptions}
          schedules={schedules}
        />
      )}
    </main>
  );
}
