import { describe, it, expect, vi, afterEach } from "vitest";
import type { MockInstance } from "vitest";
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { CalendarLine } from "../ui/CalendarLine";
import { useCalendarDays } from "../hooks/useCalendarDays";

// GH #727 (spec «Тесты»): the day strip — the real days hook and the real
// component; the markup is built at one moment, hydration happens at another.
// The file imports nothing that #727 adds, so on main it is red for the bug
// itself: the markup carries the build-day labels and React reports the
// text mismatch.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

function Calendar() {
  const { days, selectedDate, selectDate } = useCalendarDays();
  return (
    <CalendarLine selectedDate={selectedDate} days={days} onSelectDay={selectDate} />
  );
}

/** Суббота 05.12.2026, 00:10 по Москве — момент, в который собрана разметка. */
const BUILD_TIME = new Date("2026-12-04T21:10:00Z");
/** Понедельник 07.12.2026, 15:00 по Москве — момент подключения скриптов: 2 дня
 *  спустя, так что даты различаются в любом поясе машины-исполнителя. */
const CONNECT_TIME = new Date("2026-12-07T12:00:00Z");
/** Понедельник 07.12.2026 — дата студии в момент подключения. */
const CONNECT_TODAY = new Date(2026, 11, 7);

const DAY_NAMES = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/** Подписи 14 плашек, начиная с `from` — тем же расчётом, что и строка. */
function dayLabels(from: Date, count = 14): string[] {
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(from);
    date.setDate(from.getDate() + i);
    return `${DAY_NAMES[date.getDay()]}${date.getDate()}`;
  });
}

/** Подписи плашек дней: все кнопки строки, кроме вкладок «Сегодня» и «Завтра». */
function chipLabels(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("button"))
    .slice(2)
    .map((button) => button.textContent ?? "");
}

/** Сообщения React и Next о рассогласовании при подключении скриптов. */
const HYDRATION_MESSAGE = /did not match|hydrat|server-rendered/i;

function hydrationMessages(consoleError: MockInstance): string[] {
  return consoleError.mock.calls
    .map((args) => args.map(String).join(" "))
    .filter((text) => HYDRATION_MESSAGE.test(text));
}

describe("строка календаря: разметка собрана на другой дате, чем в браузере (#727)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("разметка вне браузера — 14 плашек без подписей", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BUILD_TIME);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Calendar />);

    expect(chipLabels(container)).toEqual(Array.from({ length: 14 }, () => ""));
  });

  it("подключение скриптов не сообщает о рассогласовании, плашки показывают дату студии", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BUILD_TIME);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Calendar />);

    vi.setSystemTime(CONNECT_TIME);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      root = hydrateRoot(container, <Calendar />);
    });

    expect(hydrationMessages(consoleError)).toEqual([]);
    expect(chipLabels(container)).toEqual(dayLabels(CONNECT_TODAY));
  });
});
