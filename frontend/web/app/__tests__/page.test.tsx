import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HomeView } from "../HomeView";
import { HomeUrlState } from "../HomeUrlState";

// ── Mock the client-branch API (#499): the booking overlay detects the
// session on open — keep these tests hermetic (anonymous by default).
vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    ApiError,
    getMyClient: vi.fn().mockRejectedValue(new ApiError(401, "unauthorized")),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
    createMyRecord: vi.fn(),
  };
});

// ── GH #708: mock the shared url-state hook — the factory remembers the
// config HomeUrlState declares and serves the keys each test installs. ──
const urlStateMocks = vi.hoisted(() => ({
  update: vi.fn(),
  navigate: vi.fn(),
  keys: [] as string[],
  config: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@memo/url-state", () => ({
  useTableUrlState: (config: Record<string, unknown>) => {
    urlStateMocks.config = config;
    return {
      state: { locations: urlStateMocks.keys },
      update: urlStateMocks.update,
      navigate: urlStateMocks.navigate,
    };
  },
}));

// ── Mock hooks ──────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  selectDate: vi.fn(),
  setTab: vi.fn(),
  getByDate: vi.fn(),
  useGallery: vi.fn(),
  useSchedule: vi.fn(),
  useLocations: vi.fn(),
  useIndividualBookingOptions: vi.fn(),
}));

const mockSchedules = [
  {
    id: "act-1",
    serviceId: "service-1",
    title: "Акварельный пейзаж",
    tags: ["взрослым"],
    imageUrl: "/test-activity.jpg",
    time: "14:00",
    duration: "2 часа",
    location: { id: "loc-1", title: "Студия на Арбате", address: "ул. Арбат, 1" },
    guestsCount: 5,
    capacity: 12,
    free: 7,
    material: "Акварель",
    size: "30x40",
    priceMin: 2500,
    priceMax: 3500,
    masterName: "Анна Иванова",
    masterAvatar: "/teacher.jpg",
    date: "2026-05-20",
    priceFormatted: "2 500 – 3 500 ₽",
    dateFormatted: "20 мая, среда",
    tagColors: ["#C49A2E"],
    nextTimes: [{ id: "act-1b", date: "22 мая", time: "14:00" }],
    priceHint: "Включает материалы",
    tariffs: [{ id: "tariff-a", title: "Взрослый", price: 3500 }],
    materialDetails: "Акварель и бумага",
    locationHint: "5 минут от метро",
  },
  {
    id: "act-2",
    serviceId: "service-2",
    title: "Семейное рисование",
    tags: ["вместе"],
    imageUrl: "/test-activity-2.jpg",
    time: "16:00",
    duration: "1.5 часа",
    location: { id: "loc-2", title: "Парк Горького", address: "ул. Крымский Вал, 9" },
    guestsCount: 3,
    capacity: 3,
    free: 0,
    material: "Акрил",
    size: "20x30",
    priceMin: 1500,
    priceMax: 2500,
    masterName: "Мария Петрова",
    date: "2026-05-21",
    priceFormatted: "1 500 – 2 500 ₽",
    dateFormatted: "21 мая, четверг",
    tagColors: ["#5B8C7A"],
    nextTimes: [{ id: "act-2b", date: "24 мая", time: "16:00" }],
    priceHint: "Цена за участника",
    materialDetails: "Акриловые краски",
    locationHint: "Вход через главный вход",
  },
  {
    id: "act-3",
    serviceId: "service-3",
    title: "Гончарное дело",
    tags: ["вместе"],
    imageUrl: "/test-activity-3.jpg",
    time: "12:00",
    duration: "2 часа",
    location: { id: "loc-1", title: "Студия на Арбате" },
    guestsCount: 2,
    capacity: 2,
    free: 0,
    material: "Глина",
    size: "Горшок",
    priceMin: 3000,
    priceMax: 4000,
    masterName: "Ольга Смирнова",
    date: "2026-05-20",
    priceFormatted: "3 000 – 4 000 ₽",
    dateFormatted: "20 мая, среда",
    tagColors: ["#5B8C7A"],
    nextTimes: [{ id: "act-3b", date: "23 мая", time: "12:00" }],
    priceHint: "Все материалы включены",
    materialDetails: "Глина, краски, глазурь",
    locationHint: "Цокольный этаж",
  },
];

const mockLocations = [
  { id: "loc-1", title: "Студия на Арбате", shortTitle: "arbat", address: "ул. Арбат, 1" },
  { id: "loc-2", title: "Парк Горького", shortTitle: "gorky", address: "ул. Крымский Вал, 9" },
];

/** GH #708 link dictionary — mirrors the e2e mock (keys grand/alpika/1389)
 * plus a legacy row without a short title (must stay out of the selector). */
const linkLocations = [
  { id: "loc-708-grand", title: "Гранд Отель Поляна", shortTitle: "grand", address: "ул. Тестовая, 1" },
  { id: "loc-708-alpika", title: "Альпика", shortTitle: "alpika", address: "ул. Тестовая, 1" },
  { id: "loc-708-1389", title: "Поляна 1389", shortTitle: "1389", address: "ул. Тестовая, 1" },
  { id: "loc-708-nokey", title: "Без ключа", address: "ул. Тестовая, 1" },
];

/** Schedules for the link dictionary, spread from the full mockSchedules[0]
 * shape; unique titles discriminate the cards. */
const linkSchedules = [
  {
    ...mockSchedules[0],
    id: "act-grand",
    title: "Занятие grand",
    location: { id: "loc-708-grand", title: "Гранд Отель Поляна", address: "ул. Тестовая, 1" },
  },
  {
    ...mockSchedules[0],
    id: "act-alpika",
    title: "Занятие alpika",
    location: { id: "loc-708-alpika", title: "Альпика", address: "ул. Тестовая, 1" },
  },
  {
    ...mockSchedules[0],
    id: "act-1389",
    title: "Занятие 1389",
    location: { id: "loc-708-1389", title: "Поляна 1389", address: "ул. Тестовая, 1" },
  },
];

/** View-model photos as mapped from PhotoPublicResponse via getPublicPhotos
 * (/api/v1/public/photos, ADR-015 — GH #493):
 * caption = tag titles joined with " · ". */
const mockGalleryPhotos = [
  { url: "/images/gallery-1.jpg", caption: "масло · акварель" },
  { url: "/images/gallery-2.jpg", caption: "акрил" },
];

const mockToday = new Date(2026, 4, 20);
const mockCalendarDays = Array.from({ length: 4 }, (_, i) => {
  const date = new Date(mockToday);
  date.setDate(mockToday.getDate() + 1 + i);
  return {
    date,
    dayName: ["Чт", "Пт", "Сб", "Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Пт", "Сб", "Вс", "Пн", "Вт"][i],
    dayNumber: mockToday.getDate() + 1 + i,
    isToday: false,
    isSelected: i === 0,
  };
});

vi.mock("../hooks/useCalendarDays", () => ({
  useCalendarDays: () => ({
    days: mockCalendarDays,
    selectedDate: mockToday,
    selectDate: mocks.selectDate,
    tab: "tomorrow" as const,
    setTab: mocks.setTab,
  }),
}));

vi.mock("../hooks/useSchedule", () => ({
  useSchedule: (...args: unknown[]) => mocks.useSchedule(...args),
}));

vi.mock("../hooks/useLocations", () => ({
  useLocations: () => mocks.useLocations(),
}));

vi.mock("../hooks/useIndividualBookingOptions", () => ({
  useIndividualBookingOptions: mocks.useIndividualBookingOptions,
}));

vi.mock("../hooks/useGallery", () => ({
  useGallery: () => mocks.useGallery(),
}));

// GH #576: ActivityDetail queries service photos — keep page tests hermetic
// (the real hook needs a QueryClient and fires getPublicPhotos).
vi.mock("../hooks/useServicePhotos", () => ({
  useServicePhotos: () => ({ photos: [], isLoading: false, error: null }),
}));

// ── Helpers ─────────────────────────────────────────────────

function renderHome() {
  return render(<HomeView locationKeys={[]} onSelectLocations={vi.fn()} />);
}

/**
 * Tap the visible activity card in MKCarousel.
 */
function tapCardTrigger() {
  fireEvent.click(screen.getByText("Акварельный пейзаж"));
}

// ── Tests ───────────────────────────────────────────────────

describe("Home (HomeView)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    urlStateMocks.keys = [];
    urlStateMocks.config = undefined;
    mocks.getByDate.mockReturnValue(mockSchedules);
    mocks.useSchedule.mockReturnValue({
      schedules: mockSchedules,
      getByDate: mocks.getByDate,
      isLoading: false,
      error: null,
    });
    mocks.useLocations.mockReturnValue({
      locations: mockLocations,
      isLoading: false,
      error: null,
    });
    mocks.useGallery.mockReturnValue({
      photos: mockGalleryPhotos,
      isLoading: false,
      error: null,
      isLoaded: true,
    });
    mocks.useIndividualBookingOptions.mockReturnValue({
      data: undefined,
      isError: false,
      isLoading: false,
      refetch: vi.fn(),
    });
  });

  describe("section rendering", () => {
    it("shows studios by default and switches to all locations or art points", () => {
      const artActivity = {
        ...mockSchedules[0],
        id: "act-art",
        title: "Занятие в арт-поинте",
        locationKind: "art_point" as const,
        location: { id: "art-1", title: "Арт-поинт 1", address: "Адрес 1" },
      };
      const activities = [mockSchedules[0], artActivity];
      mocks.getByDate.mockReturnValue(activities);
      mocks.useSchedule.mockReturnValue({
        schedules: activities,
        getByDate: mocks.getByDate,
        isLoading: false,
        error: null,
      });
      mocks.useLocations.mockReturnValue({
        locations: [...mockLocations, { id: "art-1", title: "Арт-поинт 1", shortTitle: "art-1", kind: "art_point" }],
        isLoading: false,
        error: null,
      });

      const { rerender } = render(<HomeView locationKeys={[]} onSelectLocations={vi.fn()} />);
      expect(screen.getByText("Акварельный пейзаж")).toBeInTheDocument();
      expect(screen.queryByText("Занятие в арт-поинте")).not.toBeInTheDocument();
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent("Все студии");

      rerender(<HomeView locationKeys={["__all__"]} onSelectLocations={vi.fn()} />);
      expect(screen.getByText("Занятие в арт-поинте")).toBeInTheDocument();
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent("Все локации");

      rerender(<HomeView locationKeys={["__art_points__"]} onSelectLocations={vi.fn()} />);
      expect(screen.queryByText("Акварельный пейзаж")).not.toBeInTheDocument();
      expect(screen.getByText("Занятие в арт-поинте")).toBeInTheDocument();
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent("Все арт-поинты");
    });

    it("renders Hero section with title", () => {
      renderHome();
      expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    });

    it("renders CalendarLine with day names", () => {
      renderHome();
      expect(screen.getAllByText("Чт").length).toBeGreaterThanOrEqual(1);
    });

    it("renders ActivityTagFilter with default option", () => {
      renderHome();
      expect(screen.getByRole("button", { name: /без фильтра/i })).toBeInTheDocument();
    });

    it("renders LocationFilter trigger button", () => {
      renderHome();
      expect(screen.getByRole("button", { name: /все студии/i })).toBeInTheDocument();
    });

    it("renders MKCarousel with activity cards", () => {
      renderHome();
      expect(screen.getByText("Акварельный пейзаж")).toBeInTheDocument();
    });

    it("renders Reviews section", () => {
      renderHome();
      expect(screen.getByText(/Отзывы/)).toBeInTheDocument();
    });

    it("renders GuestGallery section", () => {
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      const guestImages = screen.getAllByAltText(/Guest photo/);
      expect(guestImages.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("card status line — free slots (GH #634)", () => {
    it("renders 'Свободно F из M' / 'Мест нет' on carousel cards when capacity is known", () => {
      renderHome();
      // act-1 (top card): capacity 12, occupied 5 → free 7
      expect(screen.getByText("Свободно 7 из 12")).toBeInTheDocument();
      // act-2 (second visible card): capacity 3, occupied 3 → free 0
      expect(screen.getByText("Мест нет")).toBeInTheDocument();
      // capacity-bearing cards must not degrade to the social-proof line
      expect(screen.queryByText("Уже 5 гостей")).not.toBeInTheDocument();
      expect(screen.queryByText("Уже 3 гостя")).not.toBeInTheDocument();
    });

    it("degrades to the 'Уже N гостя' line when capacity is unknown", () => {
      // act-2 copy without capacity → the old social-proof line, no free-slots line
      mocks.getByDate.mockReturnValue([
        { ...mockSchedules[1], capacity: undefined, free: undefined },
      ]);
      renderHome();
      expect(screen.getByText("Уже 3 гостя")).toBeInTheDocument();
      expect(screen.queryByText(/Свободно/)).not.toBeInTheDocument();
      expect(screen.queryByText("Мест нет")).not.toBeInTheDocument();
    });
  });

  describe("gallery placeholder states (GH #694: the section is never hidden — the band mirrors the data state)", () => {
    it("shows the loading band while the first request is in flight", () => {
      mocks.useGallery.mockReturnValue({
        photos: [],
        isLoading: true,
        error: null,
        isLoaded: false,
      });
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.getByText("Загружаем фото…")).toBeInTheDocument();
    });

    it("shows the error band when the first request failed", () => {
      mocks.useGallery.mockReturnValue({
        photos: [],
        isLoading: false,
        error: new Error("backend down"),
        isLoaded: false,
      });
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.getByText("Ошибка загрузки фотографий…")).toBeInTheDocument();
    });

    it("shows the empty band when loaded with no public photos", () => {
      mocks.useGallery.mockReturnValue({
        photos: [],
        isLoading: false,
        error: null,
        isLoaded: true,
      });
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.getByText(/Скоро здесь будут фотографии/)).toBeInTheDocument();
    });

    it("keeps the empty band when a background refresh failed after a successful load", () => {
      mocks.useGallery.mockReturnValue({
        photos: [],
        isLoading: false,
        error: new Error("backend down"),
        isLoaded: true,
      });
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.getByText(/Скоро здесь будут фотографии/)).toBeInTheDocument();
      // The successful answer is still in force — the error must not surface.
      expect(screen.queryByText("Ошибка загрузки фотографий…")).not.toBeInTheDocument();
    });

    it("keeps the empty band while a background refresh is in flight after a successful load", () => {
      mocks.useGallery.mockReturnValue({
        photos: [],
        isLoading: true,
        error: null,
        isLoaded: true,
      });
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.getByText(/Скоро здесь будут фотографии/)).toBeInTheDocument();
      // No loading flash over an effective result.
      expect(screen.queryByText("Загружаем фото…")).not.toBeInTheDocument();
    });

    it("renders the photo strip without a placeholder band when photos exist", () => {
      renderHome();
      expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
      expect(screen.queryByTestId("guest-gallery-placeholder")).not.toBeInTheDocument();
      expect(screen.getAllByAltText(/Guest photo/).length).toBeGreaterThanOrEqual(1);
    });

    it("renders tag-based captions on gallery photos", () => {
      renderHome();
      expect(screen.getByText("масло · акварель")).toBeInTheDocument();
    });
  });

  describe("calendar date selection", () => {
    it("calls selectDate when a calendar day is clicked", () => {
      renderHome();
      const dayButton = screen.getByRole("button", { name: /21/ });
      fireEvent.click(dayButton);
      expect(mocks.selectDate).toHaveBeenCalled();
    });
  });

  describe("category filter selection", () => {
    it("has 'Без фильтра' selected by default", () => {
      renderHome();
      const trigger = screen.getByRole("button", { name: /без фильтра/i });
      expect(trigger).not.toHaveClass("bg-[#004D56]");
    });

    it("calls onSelectCategory when a category is clicked inside overlay", () => {
      renderHome();
      const trigger = screen.getByRole("button", { name: /без фильтра/i });
      fireEvent.click(trigger);

      const options = screen.getAllByText("взрослым");
      const optionButton = options.find(el => el.closest("button") && !el.closest('[class*="bg-white rounded-2xl"]'));
      expect(optionButton).toBeDefined();
      fireEvent.click(optionButton!);

      const triggers = screen.getAllByRole("button", { name: /взрослым/i });
      expect(triggers.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("location filter selection", () => {
    it("has LocationFilter trigger button", () => {
      renderHome();
      const trigger = screen.getByRole("button", { name: /все студии/i });
      expect(trigger).toBeInTheDocument();
    });
  });

  describe("activity card tap opens ActivityDetail", () => {
    it("shows ActivityDetail when a card title is tapped", () => {
      renderHome();
      tapCardTrigger();
      expect(screen.getByText("Анна Иванова")).toBeInTheDocument();
    });

    it("renders the materials block when materialDetails is present", () => {
      renderHome();
      tapCardTrigger();
      expect(screen.getByTestId("material-block")).toBeInTheDocument();
      expect(screen.getByText("Материал", { exact: true })).toBeInTheDocument();
    });

    it("renders NO materials block for a service without materials (block-omission guard)", () => {
      const schedules = [{ ...mockSchedules[0], material: "", materialDetails: undefined }];
      mocks.getByDate.mockReturnValue(schedules);
      mocks.useSchedule.mockReturnValue({
        schedules, getByDate: mocks.getByDate, isLoading: false, error: null,
      });
      renderHome();
      tapCardTrigger();
      expect(screen.queryByTestId("material-block")).not.toBeInTheDocument();
      expect(screen.queryByText("Материал", { exact: true })).not.toBeInTheDocument();
    });

    it("offers a session tomorrow even when the carousel only shows today (#675)", () => {
      vi.setSystemTime(new Date("2026-05-20T12:00:00Z"));
      try {
        const current = { ...mockSchedules[0], date: "2026-05-20", time: "17:30" };
        const tomorrow = { ...current, id: "tomorrow", date: "2026-05-21", time: "20:30" };
        mocks.getByDate.mockReturnValue([current]);
        mocks.useSchedule.mockReturnValue({
          schedules: [current, tomorrow], getByDate: mocks.getByDate, isLoading: false, error: null,
        });
        renderHome();
        tapCardTrigger();
        expect(screen.getByRole("button", { name: "Завтра в 20:30" })).toBeVisible();
        expect(screen.queryByRole("button", { name: "Сегодня в 17:30" })).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("closes ActivityDetail when close button is clicked", () => {
      renderHome();
      tapCardTrigger();
      expect(screen.getByText("Анна Иванова")).toBeInTheDocument();
      const closeBtn = screen.getByRole("button", { name: /close overlay/i });
      fireEvent.click(closeBtn);
      expect(screen.queryByText("Анна Иванова")).not.toBeInTheDocument();
    });
  });

  describe("book button transitions to BookingOverlay", () => {
    it("shows BookingOverlay when book button is clicked from ActivityDetail", () => {
      renderHome();
      tapCardTrigger();
      expect(screen.getByText("Анна Иванова")).toBeInTheDocument();
      const bookButton = screen.getByRole("button", { name: /участвовать/i });
      fireEvent.click(bookButton);
      expect(screen.getByText("Оформление записи")).toBeInTheDocument();
      // #697: the detail card STAYS mounted beneath the booking overlay —
      // the form's back arrow is a real step back onto it.
      expect(screen.getByText("Анна Иванова")).toBeInTheDocument();
    });

    it("passes service tariffs through to the booking overlay counters (#499)", () => {
      renderHome();
      tapCardTrigger();
      fireEvent.click(screen.getByRole("button", { name: /участвовать/i }));
      const counter = screen.getByTestId("tariff-counter-tariff-a");
      expect(counter).toHaveTextContent("Взрослый");
      expect(counter).toHaveTextContent("3 500 ₽");
    });

    it("returns to the activity card when the booking back button is clicked (#697)", () => {
      renderHome();
      tapCardTrigger();
      fireEvent.click(screen.getByRole("button", { name: /участвовать/i }));
      expect(screen.getByText("Оформление записи")).toBeInTheDocument();
      const backBtn = screen.getByRole("button", { name: /назад/i });
      fireEvent.click(backBtn);
      // The booking overlay is gone, the card is back as the live surface.
      expect(screen.queryByText("Оформление записи")).not.toBeInTheDocument();
      expect(screen.getByText("Анна Иванова")).toBeInTheDocument();
    });
  });

  describe("menu toggle opens HamburgerMenu", () => {
    it("shows HamburgerMenu when menu button is clicked", () => {
      renderHome();
      const menuButton = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(menuButton);
      expect(screen.getByTestId("menu-overlay")).toBeInTheDocument();
    });

    it("closes HamburgerMenu when close button is clicked", async () => {
      renderHome();
      const menuButton = screen.getByRole("button", { name: /menu/i });
      fireEvent.click(menuButton);
      expect(screen.getByTestId("menu-overlay")).toBeInTheDocument();
      const closeBtn = screen.getByRole("button", { name: /close/i });
      fireEvent.click(closeBtn);
      await waitFor(() => {
        expect(screen.queryByTestId("menu-overlay")).not.toBeInTheDocument();
      });
    });
  });

  // ── GH #708: url-state wiring ──────────────────────────────

  describe("HomeUrlState — url-state wiring (GH #708)", () => {
    it("reads exactly one param (locations, arrayOf ≤10) through useTableUrlState", () => {
      render(<HomeUrlState />);
      expect(urlStateMocks.config).toBeDefined();
      expect(Object.keys(urlStateMocks.config!)).toEqual(["locations"]);
      expect(urlStateMocks.config!.locations).toMatchObject({
        kind: "arrayOf",
        maxItems: 10,
        defaultValue: [],
      });
      const preset = urlStateMocks.config!.locations as { validate?: unknown };
      expect(typeof preset.validate).toBe("function");
    });

    it("selecting «Гранд Отель Поляна» writes { locations: ['grand'] } through update", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      render(<HomeUrlState />);
      fireEvent.click(screen.getByTestId("location-filter-trigger"));
      fireEvent.click(
        screen.getByRole("button", { name: "Гранд Отель Поляна" })
      );
      expect(urlStateMocks.update).toHaveBeenCalledWith({ locations: ["grand"] });
    });

    it("checking both location groups writes the all-locations key", () => {
      mocks.useLocations.mockReturnValue({
        locations: [
          ...linkLocations,
          { id: 'art-1', title: 'Арт-поинт 1', shortTitle: 'art-1', kind: 'art_point', address: 'Адрес 1' },
        ],
        isLoading: false,
        error: null,
      });
      const { rerender } = render(<HomeUrlState />);
      fireEvent.click(screen.getByTestId("location-filter-trigger"));
      fireEvent.click(screen.getByRole("button", { name: "Выбрать все: Арт-поинты" }));
      expect(urlStateMocks.update).toHaveBeenCalledWith({ locations: ['__all__'] });
      urlStateMocks.keys = ['__all__'];
      rerender(<HomeUrlState />);
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent("Все локации");
      fireEvent.click(screen.getByTestId("location-filter-trigger"));
      expect(screen.getByRole("button", { name: "Выбрать все: Студии" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Выбрать все: Арт-поинты" })).toHaveAttribute("aria-pressed", "true");
    });

    it("unchecking studios from both selected groups leaves only art points", () => {
      mocks.useLocations.mockReturnValue({
        locations: [
          ...linkLocations,
          { id: 'art-1', title: 'Арт-поинт 1', shortTitle: 'art-1', kind: 'art_point', address: 'Адрес 1' },
          { id: 'art-2', title: 'Арт-поинт 2', shortTitle: 'art-2', kind: 'art_point', address: 'Адрес 2' },
        ],
        isLoading: false,
        error: null,
      });
      urlStateMocks.keys = ['__all__'];
      render(<HomeUrlState />);
      fireEvent.click(screen.getByTestId('location-filter-trigger'));
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать все: Студии' }));
      expect(urlStateMocks.update).toHaveBeenCalledWith({ locations: ['__art_points__'] });
    });
  });

  // ── GH #708: no flicker on a keyed address (spec §2) ───────

  describe("no flicker on a keyed address (GH #708, spec §2)", () => {
    it("with keys and a loading dictionary — no card titles; once loaded — only that studio's card", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: true,
        error: null,
      });
      const { rerender } = render(
        <HomeView locationKeys={["grand"]} onSelectLocations={vi.fn()} />
      );
      // Dictionary still loading — no cards, even though activities arrived.
      expect(screen.queryByText("Акварельный пейзаж")).not.toBeInTheDocument();
      expect(screen.queryByText("Занятие grand")).not.toBeInTheDocument();

      // Dictionary arrives: only the grand studio's card shows.
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      mocks.getByDate.mockReturnValue([linkSchedules[0]]);
      rerender(<HomeView locationKeys={["grand"]} onSelectLocations={vi.fn()} />);
      expect(screen.getByText("Занятие grand")).toBeInTheDocument();
      expect(screen.queryByText("Занятие alpika")).not.toBeInTheDocument();
      // The pill carries the single studio's full title.
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
        "Гранд Отель Поляна"
      );
    });
  });

  // ── GH #708: fallback mode (Suspense fallback, spec §2/§4) ──

  describe("fallback mode (GH #708)", () => {
    it("shows no cards even with activities arrived and disables useSchedule", () => {
      render(<HomeView locationKeys={[]} onSelectLocations={vi.fn()} fallback />);
      expect(screen.queryByText("Акварельный пейзаж")).not.toBeInTheDocument();
      expect(screen.queryByText("Семейное рисование")).not.toBeInTheDocument();
      expect(mocks.useSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          dateStart: expect.any(String),
          dateEnd: expect.any(String),
        }),
        { enabled: false }
      );
    });

    it("the real page (no fallback) enables useSchedule", () => {
      renderHome();
      expect(mocks.useSchedule).toHaveBeenCalledWith(expect.anything(), {
        enabled: true,
      });
    });
  });

  // ── GH #708, spec §3: scroll to the schedule block ─────────

  describe("scroll to schedule on a keyed address (GH #708, spec §3)", () => {
    // jsdom does not implement scrollIntoView — stub it to record calls,
    // same approach as lib/__tests__/location-link-scroll.test.ts.
    const scrollIntoViewMock = vi.fn();

    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: scrollIntoViewMock,
      });
    });

    afterEach(() => {
      window.history.replaceState({}, "", "/");
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    });

    it("HomeView renders the schedule block as id=\"schedule\" with data-testid=\"schedule-section\"", () => {
      renderHome();
      const schedule = screen.getByTestId("schedule-section");
      expect(schedule.id).toBe("schedule");
    });

    it("HomeUrlState with a non-empty locations key scrolls the schedule block into view once", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      urlStateMocks.keys = ["grand"];
      window.history.pushState({}, "", "/?locations=grand");

      render(<HomeUrlState />);

      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
      expect(scrollIntoViewMock.mock.instances[0]).toBe(
        document.getElementById("schedule")
      );
    });

    it("HomeUrlState without keys never scrolls", () => {
      window.history.pushState({}, "", "/");

      render(<HomeUrlState />);

      expect(scrollIntoViewMock).not.toHaveBeenCalled();
    });
  });

  // ── GH #708: multi-key and unknown-key addresses ───────────

  describe("multi-key and unknown-key addresses (GH #708)", () => {
    it("two known keys — both studios' cards, pill «Гранд Отель Поляна, Альпика», the third studio out", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      // 1389 first: if the selectedIds filter failed, it would take the top
      // slot and alpika would drop below the two-card visible window.
      mocks.getByDate.mockReturnValue([
        linkSchedules[2],
        linkSchedules[0],
        linkSchedules[1],
      ]);
      render(
        <HomeView
          locationKeys={["alpika", "grand"]}
          onSelectLocations={vi.fn()}
        />
      );
      expect(screen.getByText("Занятие grand")).toBeInTheDocument();
      expect(screen.getByText("Занятие alpika")).toBeInTheDocument();
      expect(screen.queryByText("Занятие 1389")).not.toBeInTheDocument();
      // Pill joins the titles in DICTIONARY order (grand, alpika, 1389).
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
        "Гранд Отель Поляна, Альпика"
      );
    });

    it("unknown key — full catalogue, pill «Все локации»", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      mocks.getByDate.mockReturnValue([
        linkSchedules[2],
        linkSchedules[0],
        linkSchedules[1],
      ]);
      render(
        <HomeView locationKeys={["old-name"]} onSelectLocations={vi.fn()} />
      );
      // The unknown key hides nothing: 1389 keeps the top slot.
      expect(screen.getByText("Занятие 1389")).toBeInTheDocument();
      expect(screen.getByText("Занятие grand")).toBeInTheDocument();
      expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
        "Все локации"
      );
    });

    it("a studio without shortTitle is absent from the selector list", () => {
      mocks.useLocations.mockReturnValue({
        locations: linkLocations,
        isLoading: false,
        error: null,
      });
      render(<HomeView locationKeys={[]} onSelectLocations={vi.fn()} />);
      fireEvent.click(screen.getByTestId("location-filter-trigger"));
      expect(
        screen.getByRole("button", { name: "Поляна 1389" })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Без ключа" })
      ).not.toBeInTheDocument();
    });
  });

  // ── GH #761: the individual card price ─────────────────────

  describe("the individual card price (GH #761)", () => {
    const schedule = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
    const service = (price: number) => ({
      service_id: `s-${price}`,
      title: "Услуга",
      duration_minutes: 120,
      tariff: { id: `t-${price}`, price },
    });
    const withOptions = (services: ReturnType<typeof service>[]) =>
      mocks.useIndividualBookingOptions.mockReturnValue({
        data: { services, schedule },
        isError: false,
        isLoading: false,
        refetch: vi.fn(),
      });

    it("no price line until the options arrive, or when they fail", () => {
      renderHome();
      expect(screen.getByText("Индивидуальный мастер-класс")).toBeInTheDocument();
      expect(screen.queryByTestId("custom-price")).not.toBeInTheDocument();
    });

    it("equal individual tariffs — one price without «от»", () => {
      withOptions([service(8200), service(8200)]);
      renderHome();
      expect(screen.getByTestId("custom-price")).toHaveTextContent("8 200 ₽");
    });

    it("different individual tariffs — «от» and the lowest", () => {
      withOptions([service(5500), service(3000)]);
      renderHome();
      expect(screen.getByTestId("custom-price")).toHaveTextContent("от 3 000 ₽");
    });
  });
});
