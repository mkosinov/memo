import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ContactUsButton } from "../ContactUsButton";

describe("ContactUsButton — the «Связаться с нами» disclosure (#648)", () => {
  it("starts collapsed: trigger text, aria-expanded=false, no block, no aria-controls", () => {
    render(<ContactUsButton />);
    const trigger = screen.getByTestId("contact-toggle");
    expect(trigger).toHaveTextContent("Связаться с нами");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-controls");
    expect(screen.queryByTestId("contact-channels")).not.toBeInTheDocument();
  });

  it("a click reveals the block wired to the trigger; focus stays on the trigger", () => {
    render(<ContactUsButton />);
    const trigger = screen.getByTestId("contact-toggle");
    trigger.focus();
    fireEvent.click(trigger);
    const block = screen.getByTestId("contact-channels");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", block.id);
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("group", { name: "Всегда на связи:" })).toBeInTheDocument();
  });

  it("a second click collapses the block", () => {
    render(<ContactUsButton />);
    fireEvent.click(screen.getByTestId("contact-toggle"));
    fireEvent.click(screen.getByTestId("contact-toggle"));
    expect(screen.queryByTestId("contact-channels")).not.toBeInTheDocument();
    expect(screen.getByTestId("contact-toggle")).toHaveAttribute("aria-expanded", "false");
  });

  it("applies the layout className to the trigger", () => {
    render(<ContactUsButton className="ml-auto" />);
    expect(screen.getByTestId("contact-toggle")).toHaveClass("ml-auto");
  });
});
