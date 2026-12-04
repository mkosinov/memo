"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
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
import { useSchedule } from "./hooks/useSchedule";
import { useLocations } from "./hooks/useLocations";
import { useGallery } from "./hooks/useGallery";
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
    categoryColor: s.tagColors[0] || "#888888",
    nextTimes: s.nextTimes,
    priceDetails: s.priceHint,
    tariffs: s.tariffs,
    materialDetails: s.materialDetails,
    locationDetails: s.locationHint,
  };
}

/** Map LocationView → LocationFilter location */
function toLocationOption(vm: LocationView): { id: string; title: string } {
  return { id: vm.id, title: vm.title };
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

export default function Home() {
  // ── Calendar state (managed by hook) ──
  const { days, selectedDate, selectDate } = useCalendarDays();

  // ── Filter state ──
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null);

  // ── UI state ──
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedActivity, setSelectedActivity] = useState<ScheduleView | null>(null);
  const [bookingActivity, setBookingActivity] = useState<ScheduleView | null>(null);
  const [bookingFromLastCard, setBookingFromLastCard] = useState(false);
  /** Material of the last-viewed service — prefill source for the private booking form (GH #223 §9). */
  const [lastViewedMaterial, setLastViewedMaterial] = useState<string | undefined>(undefined);

  // ── Build 14-day window for background fetch ──
  const today = new Date();
  const dateStart = today.toISOString().split("T")[0];
  const dateEnd = new Date(today);
  dateEnd.setDate(dateEnd.getDate() + 14);
  const dateEndStr = dateEnd.toISOString().split("T")[0];

  // ── Data hooks ──
  const { schedules, getByDate, isLoading, error } = useSchedule({
    dateStart,
    dateEnd: dateEndStr,
    location: selectedLocation ?? undefined,
    tag: selectedTag ?? undefined,
  });

  // Tariffs data state for the booking overlay (#499): services feed the tariffs,
  // so the schedule query states stand in for the tariffs states.
  const tariffsStatus = isLoading ? "loading" : error ? "error" : ("ready" as const);

  // Client-side filtering by date and tag
  const selectedDateStr = selectedDate
    ? selectedDate.toISOString().split("T")[0]
    : null;
  const filteredActivities = useMemo(() => {
    let result = schedules;
    if (selectedDateStr) {
      result = getByDate(selectedDateStr, selectedLocation ?? "all");
    }
    if (selectedTag) {
      result = result.filter((s) => s.tags.includes(selectedTag));
    }
    return result;
  }, [selectedDateStr, selectedLocation, selectedTag, schedules, getByDate]);

  const { locations } = useLocations();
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
  const cards = useMemo(
    // GH #691: explicit arrow — a bare callback would receive the array index
    // as includeLocation (0 → false, 1 → true), so pills would appear on odd cards.
    () => filteredActivities.map((vm) => toCardProps(vm, selectedLocation === null)),
    [filteredActivities, selectedLocation],
  );
  const locationOptions = useMemo(
    () => locations.map(toLocationOption),
    [locations],
  );
  const guestPhotos = useMemo(
    () => galleryPhotos.map(toGuestPhoto),
    [galleryPhotos],
  );

  // Backward compat: adapted schedules for old UI components
  const adaptedActivities = useMemo(
    () => filteredActivities.map(toActivityView),
    [filteredActivities],
  );

  const carouselDateLabel = useMemo(() => {
    if (!selectedDate) return "этот день";
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const isSameDate = (d1: Date, d2: Date) =>
      d1.getDate() === d2.getDate() &&
      d1.getMonth() === d2.getMonth() &&
      d1.getFullYear() === d2.getFullYear();

    if (isSameDate(selectedDate, today)) return "сегодня";
    if (isSameDate(selectedDate, tomorrow)) return "завтра";

    return selectedDate.toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
    });
  }, [selectedDate]);

  // ── Last card (custom booking card) ──
  const lastCard = useMemo(
    () =>
      ({
        id: "custom-booking",
        variant: "custom" as const,
        title: "Индивидуальный мастер-класс",
        description: "В удобное для вас время. Материал — на ваш выбор.",
        price: 8200,
      }) as MKCardProps & { id: string },
    [],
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

  const handleSelectLocation = useCallback((locationId: string | null) => {
    setSelectedLocation(locationId);
  }, []);

  const handleSelectCard = useCallback(
    (card: MKCardProps & { id: string }) => {
      const activity = schedules.find((a) => a.id === card.id);
      if (activity) {
        setSelectedActivity(activity);
        // Remember the first material title for the private-booking prefill
        setLastViewedMaterial(activity.material || undefined);
      }
    },
    [schedules],
  );

  const handleBook = useCallback(() => {
    if (selectedActivity) {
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

  /** #697: the WHOLE flow exit — the success screen's «Готово»/swipe and the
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

  const handleNextDay = useCallback(() => {
    const next = new Date(selectedDate);
    next.setDate(next.getDate() + 1);
    selectDate(next);
  }, [selectedDate, selectDate]);

  return (
    <main className="bg-surface min-h-screen">
      {/* 1. Hero */}

      {/* Hero — scrolls away */}
      <Hero
        onMenuToggle={handleMenuToggle}
        locations={locationOptions}
        selectedLocation={selectedLocation}
        onSelectLocation={handleSelectLocation}
      />

      {/* 2–6. Workspace — sticks to viewport when scrolled into view */}
      <div className="sticky top-0 h-[100dvh] flex flex-col bg-surface">
        {/* CalendarLine */}
        <CalendarLine
          selectedDate={selectedDate}
          days={days}
          onSelectDay={handleSelectDay}
          disabled={isLoading}
        />

        {/* Фильтры: Локация и Кому в одну аккуратную строку */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[#E0E0E1]/30 overflow-x-auto no-scrollbar">
          <LocationFilter
            locations={locationOptions}
            selectedLocation={selectedLocation}
            onSelectLocation={handleSelectLocation}
          />
          <ActivityTagFilter
            selectedCategory={selectedTag}
            onSelectCategory={handleSelectTag}
          />
        </div>

        {/* MKCarousel — fills remaining space */}
        <div className="flex-1 min-h-0">
          <MKCarousel
            cards={cards}
            lastCard={lastCard}
            onSelectCard={handleSelectCard}
            onTapLastCard={handleTapLastCard}
            onShowAgain={handleShowAgain}
            onNextDay={handleNextDay}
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
          activities={adaptedActivities}
          onBook={handleBook}
          onSelectActivity={
            handleSelectActivity as unknown as (a: ActivityView) => void
          }
        />
      )}

      {/* 10. BookingOverlay (regular) */}
      {bookingActivity && (
        <BookingActivityOverlay
          isOpen={!!bookingActivity}
          onClose={handleCloseBooking}
          onExitFlow={handleExitBookingFlow}
          activityId={bookingActivity.id}
          activities={adaptedActivities}
          tariffsStatus={tariffsStatus}
        />
      )}

      {/* 11. BookingPrivateOverlay (individual MK) */}
      {bookingFromLastCard && (
        <BookingPrivateOverlay
          isOpen={bookingFromLastCard}
          onClose={() => setBookingFromLastCard(false)}
          preferredDate={
            selectedDate
              ? selectedDate.toISOString().split("T")[0]
              : undefined
          }
          preferredLocation={selectedLocation ?? undefined}
          defaultMaterial={lastViewedMaterial}
        />
      )}
    </main>
  );
}
