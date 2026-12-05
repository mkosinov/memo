import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Reviews } from "../sections/Reviews";

describe("Reviews", () => {
  it("renders rating text with default values", () => {
    render(<Reviews />);
    // Link text: "5.0★ Отзывы на Яндекс Картах →"
    const link = screen.getByRole("link", { name: /5\.0★/ });
    expect(link).toBeInTheDocument();
  });

  it("renders custom rating and review count", () => {
    render(<Reviews rating={4.8} reviewCount={142} />);
    const link = screen.getByRole("link", { name: /4\.8★/ });
    expect(link).toBeInTheDocument();
  });

  it("renders link to Yandex Maps with target='_blank'", () => {
    render(<Reviews />);
    const link = screen.getByRole("link", { name: /Отзывы на Яндекс/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders the Yandex Maps link on the page", () => {
    render(<Reviews />);
    expect(screen.getByRole("link", { name: /Отзывы на Яндекс/ })).toBeInTheDocument();
  });

  it("renders arrow icon in link text", () => {
    render(<Reviews />);
    const link = screen.getByRole("link");
    expect(link).toHaveTextContent("→");
  });
});
