import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ContactUsChannels } from "../ContactUsChannels";

const CAPTIONS = ["Max", "Telegram", "Телефон", "Почта"] as const;
const NEW_TAB = ["Max", "Telegram"];

describe("ContactUsChannels — the «Всегда на связи:» block (#648)", () => {
  it("is a group named after its heading", () => {
    render(<ContactUsChannels />);
    expect(screen.getByRole("group", { name: "Всегда на связи:" })).toBeInTheDocument();
  });

  it("renders four links in the list order with the exact channel hrefs", () => {
    render(<ContactUsChannels />);
    const group = screen.getByRole("group", { name: "Всегда на связи:" });
    // Literal values — an independent pin, not a comparison with the data module.
    expect(within(group).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
      "https://t.me/colourmountains",
      "tel:+79996300900",
      "mailto:info@colourmountains.ru",
    ]);
  });

  it("opens phone and email in the same tab", () => {
    render(<ContactUsChannels />);
    for (const caption of ["Телефон", "Почта"]) {
      const link = screen.getByRole("link", { name: caption });
      expect(link).not.toHaveAttribute("target");
    }
  });

  it("opens the two messengers in a new tab, safely", () => {
    render(<ContactUsChannels />);
    for (const caption of NEW_TAB) {
      const link = screen.getByRole("link", { name: new RegExp(`^${caption}`) });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("names every link by its visible caption; the new-tab warning is screen-reader-only", () => {
    render(<ContactUsChannels />);
    for (const caption of CAPTIONS) {
      const link = screen.getByRole("link", { name: new RegExp(`^${caption}`) });
      // The visible caption is real text, not the hidden helper…
      expect(within(link).getByText(caption)).not.toHaveClass("sr-only");
    }
    // …and the warning exists exactly on the two new-tab links.
    const warnings = screen.getAllByText(/откроется в новой вкладке/);
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) expect(warning).toHaveClass("sr-only");
  });

  it("icons: the Max mark is an image file, the other three are hidden inline SVG", () => {
    const { container } = render(<ContactUsChannels />);
    const mark = container.querySelector('img[src="/images/contact-max.svg"]');
    expect(mark).toHaveAttribute("alt", "");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(3);
  });
});
