import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LocationPickerList } from "../LocationPickerList";
import { LOCATION_FILTER_LABEL_ALL } from "../../lib/location-link";

const LOCATIONS = [
  { id: "l1", title: "Студия на Арбате" },
  { id: "l2", title: "Студия на Патриарших" },
];

describe("LocationPickerList — the «all» row (GH #761)", () => {
  it('switches between studio and art-point tabs and selects a whole group', () => {
    const onPickGroup = vi.fn();
    render(
      <LocationPickerList
        locations={[
          { id: 'studio', title: 'Студия', kind: 'studio' },
          { id: 'art', title: 'Арт-зона', kind: 'art_point' },
        ]}
        allSelected
        selectedLocation={null}
        onPick={vi.fn()}
        onPickGroup={onPickGroup}
      />,
    );
    const studios = screen.getByRole('tab', { name: 'Студии' });
    const artPoints = screen.getByRole('tab', { name: 'Арт-поинты' });
    expect(studios.compareDocumentPosition(artPoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Выбрать все: Студии' })
      .compareDocumentPosition(studios) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Выбрать все: Арт-поинты' })
      .compareDocumentPosition(artPoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: /Студия/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Арт-зона' })).not.toBeInTheDocument();
    fireEvent.click(artPoints);
    expect(screen.getByRole('button', { name: 'Арт-зона' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все: Арт-поинты' }));
    expect(onPickGroup).toHaveBeenCalledWith(['art']);
  });

  it("default: the row is there and picks «no single studio»", () => {
    const onPick = vi.fn();
    render(
      <LocationPickerList
        locations={LOCATIONS}
        allSelected
        selectedLocation={null}
        onPick={onPick}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: LOCATION_FILTER_LABEL_ALL }));
    expect(onPick).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('tab', { name: 'Арт-поинты' })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Все локации на карте' })).toHaveAttribute(
      'href',
      'https://yandex.ru/maps/?um=constructor%3A2382ba872218326dca1dc2de72f6caccf3d1fbffd2ee4199279926c294b9d04f&source=constructorLink',
    );
    expect(screen.getByRole('link', { name: 'Все локации на карте' })).toHaveAttribute('target', '_blank');
    const allRow = screen.getByTestId('all-locations-row');
    expect(allRow).toHaveClass('bg-[#004D56]/10');
    expect(allRow).toContainElement(screen.getByRole('link', { name: 'Все локации на карте' }));
  });

  it("hideAllRow: the row is gone, both studios remain", () => {
    render(
      <LocationPickerList
        locations={LOCATIONS}
        allSelected={false}
        selectedLocation="l1"
        onPick={vi.fn()}
        hideAllRow
      />,
    );
    expect(
      screen.queryByRole("button", { name: LOCATION_FILTER_LABEL_ALL }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Все локации на карте' })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
  });

  it("keeps rows the same height with and without a hint", () => {
    render(
      <LocationPickerList
        locations={[
          { id: "with", title: "С подсказкой", hint: "Вход со двора" },
          { id: "without", title: "Без подсказки" },
        ]}
        allSelected
        selectedLocation={null}
        onPick={vi.fn()}
      />,
    );
    const withHint = screen.getByRole("button", { name: "С подсказкой" }).parentElement!;
    const withoutHint = screen.getByRole("button", { name: "Без подсказки" }).parentElement!;
    expect(withHint).toHaveClass("h-16");
    expect(withoutHint).toHaveClass("h-16");
    expect(screen.getByTestId("all-locations-row")).toHaveClass("h-16");
    expect(withHint.querySelector('[aria-hidden="true"].h-4')).toHaveTextContent("Вход со двора");
    expect(withoutHint.querySelector('[aria-hidden="true"].h-4')).toBeEmptyDOMElement();
  });
});
