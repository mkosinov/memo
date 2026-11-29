import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AuthCallScreen } from "../AuthCallScreen";

type CallPhase = "calling" | "expired" | "invalid";

function renderScreen(
  props: Partial<React.ComponentProps<typeof AuthCallScreen>> = {},
) {
  return render(
    <AuthCallScreen
      phone={props.phone ?? "+79991234567"}
      pretty={props.pretty ?? "+7 999 123-45-67"}
      secondsLeft={props.secondsLeft ?? 240}
      phase={props.phase ?? ("calling" as CallPhase)}
      initiating={props.initiating ?? false}
      onRetry={props.onRetry ?? vi.fn()}
      onBack={props.onBack}
    />,
  );
}

describe("AuthCallScreen — экран звонка (#651)", () => {
  it("renders the number as the primary tel: link: digits+plus in href, phone svg, pretty visible text", () => {
    renderScreen();

    const link = screen.getByRole("link", { name: "+7 999 123-45-67" });
    expect(link).toHaveAttribute("href", "tel:+79991234567");
    expect(link).toHaveAttribute("data-testid", "auth-call-number");
    expect(link).toHaveTextContent("+7 999 123-45-67");
    const svg = link.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });

  it("styles the tel: link as the primary button with a focus-visible ring", () => {
    renderScreen();

    const link = screen.getByTestId("auth-call-number");
    expect(link.className).toContain("bg-[#004D56]");
    expect(link.className).toContain("focus-visible:ring-2");
    expect(link.className).toContain("focus-visible:outline-none");
  });

  it("shows the honest call facts, without the removed heading-duplicate hint", () => {
    renderScreen();

    const screenEl = screen.getByTestId("auth-call-screen");
    expect(screenEl).toHaveTextContent(/бесплатен/i);
    expect(screenEl).toHaveTextContent(/роуминг/i);
    expect(screenEl).toHaveTextContent(/тарифицир/i);
    expect(screen.queryByText(/Позвоните на этот номер/i)).not.toBeInTheDocument();
  });

  it("shows the remaining window as мм:сс", () => {
    renderScreen({ secondsLeft: 240 });

    expect(screen.getByTestId("auth-call-timer")).toHaveTextContent("04:00");
  });

  it("pads the timer below one minute", () => {
    renderScreen({ secondsLeft: 5 });

    expect(screen.getByTestId("auth-call-timer")).toHaveTextContent("00:05");
  });

  it("keeps the per-second countdown OUT of aria-live (no role/aria-live on the timer)", () => {
    renderScreen({ secondsLeft: 240 });

    const timer = screen.getByTestId("auth-call-timer");
    expect(timer).not.toHaveAttribute("aria-live");
    expect(timer).not.toHaveAttribute("role");
    expect(timer.parentElement).not.toHaveAttribute("aria-live");
    expect(timer.parentElement).not.toHaveAttribute("role");
    expect(timer).not.toHaveAttribute("data-testid", "auth-call-status");
  });

  it("expired: the number is gone, «Обновить» takes its place and retries", () => {
    const onRetry = vi.fn();
    renderScreen({ phase: "expired", onRetry });

    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    const refresh = screen.getByRole("button", { name: "Обновить" });
    expect(refresh).toHaveAttribute("data-testid", "auth-call-refresh");
    fireEvent.click(refresh);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("invalid: the number is gone, «Обновить» takes its place and retries", () => {
    const onRetry = vi.fn();
    renderScreen({ phase: "invalid", onRetry });

    expect(screen.queryByTestId("auth-call-number")).not.toBeInTheDocument();
    const refresh = screen.getByRole("button", { name: "Обновить" });
    expect(refresh).toHaveAttribute("data-testid", "auth-call-refresh");
    fireEvent.click(refresh);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("expired: «Время вышло» reads through the persistent status slot", () => {
    renderScreen({ phase: "expired" });

    expect(screen.getByRole("status")).toHaveTextContent("Время вышло");
    expect(screen.getByTestId("auth-call-status")).toHaveTextContent("Время вышло");
  });

  it("invalid: the refresh message reads through the persistent status slot", () => {
    renderScreen({ phase: "invalid" });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Проверка недействительна — обновите, чтобы получить новый номер",
    );
  });

  it("keeps ONE persistent status slot in calling — empty", () => {
    renderScreen();

    expect(screen.getByTestId("auth-call-status")).toBeInTheDocument();
    expect(screen.getByTestId("auth-call-status")).toBeEmptyDOMElement();
  });

  it("disables «Обновить» while the refresh initiate is in flight (both dead phases)", () => {
    const expired = renderScreen({ phase: "expired", initiating: true });
    expect(screen.getByRole("button", { name: "Обновить" })).toBeDisabled();
    expired.unmount();

    renderScreen({ phase: "invalid", initiating: true });
    expect(screen.getByRole("button", { name: "Обновить" })).toBeDisabled();
  });

  it("never offers the removed picker routes in any phase", () => {
    // rev.9: the exhaustive button set per phase — any reintroduced picker
    // route breaks the exact list. The tel number is an <a> link, not a
    // button, so it never appears here.
    const expectedButtons: Record<CallPhase, string[]> = {
      calling: [],
      expired: ["Обновить"],
      invalid: ["Обновить"],
    };
    const buttonNames = () =>
      screen
        .queryAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
    for (const phase of ["calling", "expired", "invalid"] as CallPhase[]) {
      const view = renderScreen({ phase });
      expect(buttonNames()).toEqual(expectedButtons[phase]);
      view.unmount();
    }

    // With the back arrow enabled, «Назад» joins the set (top bar first).
    const withBack = renderScreen({ phase: "expired", onBack: vi.fn() });
    expect(buttonNames()).toEqual(["Назад", "Обновить"]);
    withBack.unmount();
  });

  it("renders no back arrow without onBack", () => {
    renderScreen();

    expect(
      screen.queryByRole("button", { name: "Назад" }),
    ).not.toBeInTheDocument();
  });

  it("renders the back arrow with onBack and calls it on click", () => {
    const onBack = vi.fn();
    renderScreen({ onBack });

    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
