import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LocationPickerList } from "../LocationPickerList";
import { LOCATION_FILTER_LABEL_ALL } from "../../lib/location-link";

const LOCATIONS = [
  { id: "l1", title: "Студия на Арбате" },
  { id: "l2", title: "Студия на Патриарших" },
];

describe("LocationPickerList — the «all» row (GH #761)", () => {
  it('groups studios and art points in API order', () => {
    render(
      <LocationPickerList
        locations={[
          { id: 'studio', title: 'Студия', kind: 'studio' },
          { id: 'art', title: 'Арт-зона', kind: 'art_point' },
        ]}
        allSelected
        selectedLocation={null}
        onPick={vi.fn()}
      />,
    );
    const studios = screen.getByText('Студии');
    const artPoints = screen.getByText('Арт-поинты');
    expect(studios.compareDocumentPosition(artPoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: /Студия/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Арт-зона/ })).toBeInTheDocument();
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
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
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
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
  });
});
