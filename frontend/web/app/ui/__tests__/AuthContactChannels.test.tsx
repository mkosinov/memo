import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  CONTACT_PHONE_PRETTY,
  CONTACT_PHONE_TEL,
  CONTACT_MAX_URL,
  CONTACT_TELEGRAM_URL,
} from "@/app/lib/contacts";
import { AuthContactChannels } from "../AuthContactChannels";

function renderPanel() {
  return render(<AuthContactChannels />);
}

describe("AuthContactChannels — статичный список контактов (#651)", () => {
  it("renders the heading «Всегда на связи:»", () => {
    renderPanel();

    const panel = screen.getByTestId("auth-contact-channels");
    expect(panel).toHaveTextContent("Всегда на связи:");
  });

  it("renders three links with the exact contacts constants", () => {
    renderPanel();

    const links = screen
      .getByTestId("auth-contact-channels")
      .querySelectorAll("a");
    expect(links).toHaveLength(3);

    const phone = screen.getByRole("link", { name: CONTACT_PHONE_PRETTY });
    expect(phone).toHaveAttribute("href", CONTACT_PHONE_TEL);

    const max = screen.getByRole("link", { name: "Max" });
    expect(max).toHaveAttribute("href", CONTACT_MAX_URL);

    const telegram = screen.getByRole("link", { name: "Telegram" });
    expect(telegram).toHaveAttribute("href", CONTACT_TELEGRAM_URL);
  });

  it("opens Max and Telegram in a new tab, safely", () => {
    renderPanel();

    for (const name of ["Max", "Telegram"]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("has no copy button — the request text is not copied anymore", () => {
    renderPanel();

    expect(
      screen.queryByTestId("auth-contact-copy"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("ignores the deprecated message prop — the tree is identical", () => {
    const plain = render(<AuthContactChannels />).container.innerHTML;
    const withMessage = render(
      <AuthContactChannels message="текст заявки" />,
    ).container.innerHTML;

    expect(withMessage).toBe(plain);
  });
});
