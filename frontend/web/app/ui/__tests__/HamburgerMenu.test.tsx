import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { HamburgerMenu } from "../HamburgerMenu";

describe("HamburgerMenu", () => {
  const menuItems = [
    "Услуги",
    "Студии",
    "Пленэр",
    "Корпоративы",
    "Магазин",
    "О нас",
    "Личный кабинет",
  ];

  it("does not render when isOpen is false", () => {
    const { container } = render(
      <HamburgerMenu isOpen={false} onClose={vi.fn()} />
    );
    expect(container.querySelector('[data-testid="menu-overlay"]')).not.toBeInTheDocument();
  });

  it("renders menu items when open", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    for (const item of menuItems) {
      expect(screen.getByText(item)).toBeInTheDocument();
    }
  });

  it("calls onClose when close button is clicked", () => {
    const handleClose = vi.fn();
    render(<HamburgerMenu isOpen onClose={handleClose} />);
    const closeBtn = screen.getByRole("button", { name: /close/i });
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("renders all items as links", () => {
    // B3 (spec rev.9 #651): anchors point at main-page sections absolutely,
    // so they resolve from any page, not only from /.
    const expectedHrefs: Record<string, string> = {
      "Услуги": "/#services",
      "Студии": "/#studios",
      "Пленэр": "/#plein-air",
      "Корпоративы": "/#corporate",
      "Магазин": "/#shop",
      "О нас": "/#about",
      "Личный кабинет": "/cabinet",
    };
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    for (const item of menuItems) {
      const link = screen.getByText(item).closest("a");
      expect(link).toBeInTheDocument();
      expect(link).toHaveAttribute("href", expectedHrefs[item]);
    }
  });

  it("links «Личный кабинет» to /cabinet (US-5)", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const link = screen.getByText("Личный кабинет").closest("a");
    expect(link).toHaveAttribute("href", "/cabinet");
  });

  it("renders backdrop", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByTestId("menu-overlay")).toBeInTheDocument();
  });
});
