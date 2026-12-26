import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LocationFilter } from "../LocationFilter";

describe("LocationFilter", () => {
  const locations = [
    { id: "1", title: "Альпика", shortTitle: "alpika" },
    { id: "2", title: "Гранд Отель Поляна", shortTitle: "grand" },
    { id: "3", title: "Поляна 1389", shortTitle: "1389" },
  ];

  it("renders a button trigger with location icon and 'Все локации' text", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByRole("button", { name: /Все локации/i });
    expect(trigger).toBeInTheDocument();
  });

  it("shows 'Все локации' as the default label when no location is selected", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByText("Все локации")).toBeInTheDocument();
  });

  it("shows the parent-provided label in trigger when a location is selected", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Гранд Отель Поляна"
        active={true}
        selectedLocation="2"
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByText("Гранд Отель Поляна")).toBeInTheDocument();
    expect(screen.queryByText("Все локации")).not.toBeInTheDocument();
  });

  it("opens overlay with location options when trigger is clicked", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByRole("button", { name: /Все локации/i });
    fireEvent.click(trigger);
    expect(screen.getByText("Выберите локацию")).toBeInTheDocument();
    // "Все локации" appears twice (trigger + overlay option), use getAllByText
    expect(screen.getAllByText("Все локации").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Альпика")).toBeInTheDocument();
    expect(screen.getByText("Гранд Отель Поляна")).toBeInTheDocument();
    expect(screen.getByText("Поляна 1389")).toBeInTheDocument();
  });

  it("calls onSelectLocation with location id when a location is selected", () => {
    const onSelect = vi.fn();
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={onSelect}
      />
    );
    const trigger = screen.getByRole("button", { name: /Все локации/i });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText("Гранд Отель Поляна"));
    expect(onSelect).toHaveBeenCalledWith("2");
  });

  it("calls onSelectLocation with null when 'Все локации' is selected in overlay", () => {
    const onSelect = vi.fn();
    render(
      <LocationFilter
        locations={locations}
        label="Альпика"
        active={true}
        selectedLocation="1"
        onSelectLocation={onSelect}
      />
    );
    // Trigger shows the parent-provided label
    const trigger = screen.getByRole("button", { name: /Альпика/i });
    fireEvent.click(trigger);
    // Click "Все локации" in the overlay
    fireEvent.click(screen.getByText("Все локации"));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  // ── GH #708: pill caption comes from the `label` prop ────────────────────

  it("shows label on the trigger for zero selected studios", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
      "Все локации"
    );
  });

  it("shows label on the trigger for a single selected studio", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Гранд Отель Поляна"
        active={true}
        selectedLocation="2"
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
      "Гранд Отель Поляна"
    );
  });

  it("shows label on the trigger for two selected studios", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Гранд Отель Поляна, Альпика"
        active={true}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
      "Гранд Отель Поляна, Альпика"
    );
  });

  it("shows label on the trigger while the dictionary is not loaded", () => {
    render(
      <LocationFilter
        locations={[]}
        label="Локация"
        active={true}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByTestId("location-filter-trigger")).toHaveTextContent(
      "Локация"
    );
  });

  it("exposes the pill trigger via data-testid", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    expect(screen.getByTestId("location-filter-trigger")).toBeInTheDocument();
  });

  // ── GH #729: accessibility attributes on the trigger ─────────────────────

  it("exposes aria-haspopup=true and aria-expanded=false on the closed trigger", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByTestId("location-filter-trigger");
    expect(trigger).toHaveAttribute("aria-haspopup", "true");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("flips aria-expanded to true while the overlay is open", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByTestId("location-filter-trigger");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  // ── GH #708: `active` drives the pill fill and the «Все локации» row ─────

  it("fills the pill with the brand colour when active", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Гранд Отель Поляна, Альпика"
        active={true}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByTestId("location-filter-trigger");
    expect(trigger).toHaveClass("bg-[#004D56]");
    expect(trigger).toHaveClass("text-white");
  });

  it("keeps the outlined pill style when not active", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    const trigger = screen.getByTestId("location-filter-trigger");
    expect(trigger).not.toHaveClass("bg-[#004D56]");
    expect(trigger).not.toHaveClass("text-white");
    expect(trigger).toHaveClass("border");
  });

  it("does not highlight the 'Все локации' row when active", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Гранд Отель Поляна"
        active={true}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    const allRow = screen.getByText("Все локации").closest("button")!;
    expect(allRow).not.toHaveClass("bg-[#004D56]/10");
    // No checkmark: the row renders a single svg (the house icon).
    expect(allRow.querySelectorAll("svg").length).toBe(1);
  });

  it("highlights the 'Все локации' row when not active", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    // The label text also sits on the trigger — take the overlay row.
    const allRow = screen
      .getAllByText("Все локации")
      .map((el) => el.closest("button")!)
      .find((b) => b.getAttribute("data-testid") !== "location-filter-trigger")!;
    expect(allRow.parentElement).toHaveClass("bg-[#004D56]/10");
    expect(allRow.parentElement).toContainElement(screen.getByRole("link", { name: "Все локации на карте" }));
    // Галочка стоит на месте домика (решение владельца 07.12.2026) —
    // ведущая иконка одна, завершающей галочки больше нет.
    expect(allRow.querySelectorAll("svg").length).toBe(1);
    expect(allRow.querySelector("svg polyline[points='20 6 9 17 4 12']")).not.toBeNull();
  });

  it("highlights the selected studio row by selectedLocation", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Альпика"
        active={true}
        selectedLocation="1"
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    // The label text also sits on the trigger — take the overlay row.
    const row = screen
      .getAllByText("Альпика")
      .map((el) => el.closest("button")!)
      .find((b) => b.getAttribute("data-testid") !== "location-filter-trigger")!;
    // Заливка выбора — на всю строку (обёртку), вместе с кнопкой «О студии»
    // (решение владельца 07.12.2026).
    expect(row.closest("div")).toHaveClass("bg-[#004D56]/10");
    // Галочка стоит на месте булавки (ширина текста не зависит от выбора).
    expect(row.querySelectorAll("svg").length).toBe(1);
    expect(row.querySelector("svg polyline[points='20 6 9 17 4 12']")).not.toBeNull();
  });

  // ── GH #731: links to the static studio pages ──────────────────────────────

  it("shows a «О студии» link beside every studio that has a page (#731)", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    expect(screen.getByRole("link", { name: "О студии Альпика" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "О студии Гранд Отель Поляна" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "О студии Поляна 1389" })).toBeInTheDocument();
  });

  it("shows no «О студии» link for a studio without a page or without a key (#731)", () => {
    render(
      <LocationFilter
        locations={[
          { id: "4", title: "Роза Хутор", shortTitle: "rosa" },
          { id: "5", title: "Студия без ключа" },
        ]}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    expect(screen.getByRole("button", { name: "Роза Хутор" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Студия без ключа" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /О студии/ })).not.toBeInTheDocument();
  });

  it("keeps the studio row button named by its title alone (#731)", () => {
    render(
      <LocationFilter
        locations={locations}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    // Exact accessible name — the link beside the row is a separate control.
    expect(screen.getByRole("button", { name: "Гранд Отель Поляна" })).toBeInTheDocument();
  });

  // ── Подпись-подсказка под названием студии (решение владельца 07.12.2026) ──

  it("shows the hint subtitle under the studio title, one truncated line", () => {
    render(
      <LocationFilter
        locations={[
          { id: "1", title: "Альпика", shortTitle: "alpika", hint: "Нижняя станция канатной дороги, 2 этаж, рядом с инфоцентром" },
          { id: "2", title: "Студия без подсказки" },
        ]}
        label="Все локации"
        active={false}
        selectedLocation={null}
        onSelectLocation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("location-filter-trigger"));
    // Подпись aria-hidden — доступное имя кнопки строки остаётся точным
    // названием студии (на нём стоят точные поиски web e2e).
    expect(screen.getByRole("button", { name: "Альпика" })).toBeInTheDocument();
    const subtitle = screen.getByText("Нижняя станция канатной дороги, 2 этаж, рядом с инфоцентром");
    // одна строка с обрезом многоточием у правого края кнопки; 11px — чтобы
    // «закрытая территория отеля» влезала целиком (доработка 07.12.2026)
    expect(subtitle).toHaveClass("truncate");
    expect(subtitle.className).toContain("text-[11px]");
    // студия без подсказки — подписи нет (текст встречается один раз — название)
    expect(screen.getAllByText("Студия без подсказки").length).toBe(1);
  });
});
