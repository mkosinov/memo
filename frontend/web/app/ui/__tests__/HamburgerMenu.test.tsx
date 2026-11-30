import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { HamburgerMenu } from "../HamburgerMenu";

describe("HamburgerMenu", () => {
  // #683: menu reduced to «Главная» + «Личный кабинет»; section anchors
  // return one by one as their pages appear.
  const menuItems = ["Главная", "Личный кабинет"];
  const hiddenItems = ["Услуги", "Студии", "Пленэр", "Корпоративы", "Магазин", "О нас"];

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
    const expectedHrefs: Record<string, string> = {
      "Главная": "/",
      "Личный кабинет": "/cabinet",
    };
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    for (const item of menuItems) {
      const link = screen.getByText(item).closest("a");
      expect(link).toBeInTheDocument();
      expect(link).toHaveAttribute("href", expectedHrefs[item]);
    }
  });

  it("hides section anchors until their pages exist (#683)", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    for (const item of hiddenItems) {
      expect(screen.queryByText(item)).not.toBeInTheDocument();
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
