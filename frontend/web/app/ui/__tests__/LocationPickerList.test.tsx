import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LocationPickerList } from "../LocationPickerList";

const LOCATIONS = [
  { id: "studio", title: "Студия", kind: "studio" as const },
  { id: "point", title: "Арт-поинт", kind: "art_point" as const },
];

describe("LocationPickerList", () => {
  it("keeps the map button after the list, below the initial half-height viewport", () => {
    render(<LocationPickerList locations={LOCATIONS} allSelected={false} selectedLocation={null}
      selectedLocationIds={["studio"]} onPick={vi.fn()} onPickGroup={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Все локации" })).not.toBeInTheDocument();
    const map = screen.getByRole("link", { name: "Посмотреть все локации (На карте)" });
    expect(map).toHaveAttribute("href", "https://yandex.ru/maps/?um=constructor%3A2382ba872218326dca1dc2de72f6caccf3d1fbffd2ee4199279926c294b9d04f&source=constructorLink");
    expect(map).toHaveAttribute("target", "_blank");
    expect(map.previousElementSibling).toHaveClass("min-h-[50dvh]");
    expect(map.previousElementSibling).toContainElement(screen.getByRole("tabpanel", { name: "Студии" }));
  });

  it("toggles whole groups and explains art points on tap", () => {
    const onPickGroup = vi.fn();
    render(<LocationPickerList locations={LOCATIONS} allSelected={false} selectedLocation={null}
      selectedLocationIds={["studio"]} onPick={vi.fn()} onPickGroup={onPickGroup} />);

    const studios = screen.getByRole("tab", { name: "Студии" });
    const points = screen.getByRole("tab", { name: "Арт-поинты" });
    expect(screen.getByRole("button", { name: "Выбрать все: Студии" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Выбрать все: Арт-поинты" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Выбрать все: Студии" })
      .compareDocumentPosition(studios) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Выбрать все: Арт-поинты" })
      .compareDocumentPosition(points) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Что такое арт-поинты" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Импровизированная студия рисования в холле отеля");
    fireEvent.click(screen.getByRole("button", { name: "Выбрать все: Арт-поинты" }));
    expect(onPickGroup).toHaveBeenCalledWith(["studio", "point"]);
    fireEvent.click(points);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Арт-поинт" })).toBeInTheDocument();
  });

  it("hides the art-point tab when the directory has no art points", () => {
    render(<LocationPickerList locations={[LOCATIONS[0]]} allSelected={false} selectedLocation={null}
      onPick={vi.fn()} />);
    expect(screen.queryByRole("tab", { name: "Арт-поинты" })).not.toBeInTheDocument();
  });

  it("centers a title without a hint and keeps rows equal height", () => {
    render(<LocationPickerList locations={[
      { id: "with", title: "С подсказкой", hint: "Вход со двора" },
      { id: "without", title: "Без подсказки" },
    ]} allSelected={false} selectedLocation={null} onPick={vi.fn()} />);

    const withHint = screen.getByRole("button", { name: "С подсказкой" });
    const withoutHint = screen.getByRole("button", { name: "Без подсказки" });
    expect(withHint.parentElement).toHaveClass("h-16");
    expect(withoutHint.parentElement).toHaveClass("h-16");
    expect(withHint).toHaveClass("h-full", "items-center");
    expect(withoutHint).toHaveClass("h-full", "items-center");
    expect(withoutHint.querySelector(".justify-center")).toHaveClass("flex-col");
    expect(screen.getByText("Вход со двора")).toBeInTheDocument();
    expect(withoutHint.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("shows a disabled point button until a page URL is supplied", () => {
    const { rerender } = render(<LocationPickerList locations={LOCATIONS} allSelected={false}
      selectedLocation="point" onPick={vi.fn()} />);
    expect(screen.getByRole("button", { name: "О поинте Арт-поинт" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "О поинте Арт-поинт" })).not.toBeInTheDocument();

    rerender(<LocationPickerList locations={[LOCATIONS[0], { ...LOCATIONS[1], pageHref: "/locations/point" }]}
      allSelected={false} selectedLocation="point" onPick={vi.fn()} />);
    expect(screen.getByRole("link", { name: "О поинте Арт-поинт" })).toHaveAttribute("href", "/locations/point");
  });
});
