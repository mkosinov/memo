import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { GuestGallery, toGalleryEmptyState } from "../sections/GuestGallery";

/** View-model photos as mapped from PhotoPublicResponse via getPublicPhotos
 * (/api/v1/public/photos, ADR-015 — GH #493): url = allowlisted filename,
 * caption = tag titles joined with " · ". */
const SAMPLE_PHOTOS = [
  { url: "/images/gallery/p1.jpg", caption: "масло · акварель" },
  { url: "/images/gallery/p2.jpg", caption: "акрил" },
  { url: "https://cdn.example.com/p3.jpg", caption: "" },
];

describe("GuestGallery", () => {
  it("renders the section with data-testid=guest-gallery", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
  });

  it("renders all photos", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(3);
  });

  it("renders tag-based captions as badges on photos", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    expect(screen.getByText("масло · акварель")).toBeInTheDocument();
    expect(screen.getByText("акрил")).toBeInTheDocument();
  });

  it("renders no caption badge for a photo without tags", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    // Only the two tagged photos carry a caption badge.
    const badges = screen.queryAllByTestId("guest-gallery-caption");
    expect(badges).toHaveLength(2);
    expect(badges.map((b) => b.textContent)).toEqual(["масло · акварель", "акрил"]);
  });

  it("renders a placeholder band when photos are empty (GH #694)", () => {
    render(<GuestGallery photos={[]} />);
    const section = screen.getByTestId("guest-gallery");
    const band = within(section).getByTestId("guest-gallery-placeholder");
    expect(band).toBeInTheDocument();
    expect(
      within(band).getByText("Скоро здесь будут фотографии с наших мастер-классов")
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("placeholder text names the emptyState (loading, error)", () => {
    const { rerender } = render(<GuestGallery photos={[]} emptyState="loading" />);
    expect(screen.getByText("Загружаем фото…")).toBeInTheDocument();
    rerender(<GuestGallery photos={[]} emptyState="error" />);
    expect(screen.getByText("Ошибка загрузки фотографий…")).toBeInTheDocument();
  });

  it("placeholder band has the strip height and dashed border; text has status role", () => {
    render(<GuestGallery photos={[]} />);
    const placeholder = screen.getByTestId("guest-gallery-placeholder");
    expect(placeholder).toHaveClass("h-32");
    expect(placeholder).toHaveClass("border-dashed");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("toGalleryEmptyState: loaded wins over any later loading or failed refresh", () => {
    expect(toGalleryEmptyState(true, true)).toBe("empty");
    expect(toGalleryEmptyState(true, false)).toBe("empty");
    expect(toGalleryEmptyState(false, true)).toBe("loading");
    expect(toGalleryEmptyState(false, false)).toBe("error");
  });

  it("renders no placeholder when photos are non-empty, whatever emptyState says", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} emptyState="error" />);
    expect(screen.queryByTestId("guest-gallery-placeholder")).not.toBeInTheDocument();
    expect(screen.getByTestId("guest-gallery")).toBeInTheDocument();
  });

  it("calls onPhotoClick when a photo is clicked", () => {
    const handleClick = vi.fn();
    render(<GuestGallery photos={SAMPLE_PHOTOS} onPhotoClick={handleClick} />);
    const images = screen.getAllByRole("img");
    fireEvent.click(images[0]);
    expect(handleClick).toHaveBeenCalledTimes(1);
    expect(handleClick).toHaveBeenCalledWith(SAMPLE_PHOTOS[0]);
  });

  it("does not crash when onPhotoClick is not provided", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    const images = screen.getAllByRole("img");
    expect(() => fireEvent.click(images[0])).not.toThrow();
  });

  it("photos have correct styling (object-cover, rounded)", () => {
    render(<GuestGallery photos={SAMPLE_PHOTOS} />);
    const images = screen.getAllByRole("img");
    images.forEach((img) => {
      expect(img).toHaveClass("object-cover");
      expect(img).toHaveClass("rounded-lg");
    });
  });
});
