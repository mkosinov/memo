import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { HamburgerMenu } from "../HamburgerMenu";

describe("HamburgerMenu", () => {
  // #683/#731: section items return one by one as their pages appear
  // («Пленэр» and «Магазин» are still placeholders).
  const menuItems = ["Главная", "Услуги", "Студии", "Корпоративы", "О нас", "Личный кабинет"];
  const hiddenItems = ["Пленэр", "Магазин"];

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
      "Услуги": "/services",
      "Студии": "/locations",
      "Корпоративы": "/corporate",
      "О нас": "/about",
      "Личный кабинет": "/cabinet",
    };
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    for (const item of menuItems) {
      const link = screen.getByText(item).closest("a");
      expect(link).toBeInTheDocument();
      expect(link).toHaveAttribute("href", expectedHrefs[item]);
    }
  });

  it("hides section items until their pages exist (#683/#731)", () => {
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

  it("shows «Оферта» and «Политика конфиденциальности» at the bottom (07.12.2026)", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByText("Оферта")).toBeInTheDocument();
    expect(screen.getByText("Политика конфиденциальности")).toBeInTheDocument();
  });

  it("renders backdrop", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByTestId("menu-overlay")).toBeInTheDocument();
  });

  it("shows the «Всегда на связи:» contact block with four channel links when open (#648)", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const block = within(screen.getByTestId("menu-contact-channels"));
    const group = block.getByRole("group", { name: "Всегда на связи:" });
    // Count and captions only: the href matrix is pinned in exactly two
    // places (the component unit test and the menu e2e) — the spec's rule.
    expect(within(group).getAllByRole("link")).toHaveLength(4);
    for (const caption of ["Max", "Telegram", "Телефон", "Почта"]) {
      expect(
        within(group).getByRole("link", { name: new RegExp(`^${caption}`) }),
      ).toBeInTheDocument();
    }
  });
});
