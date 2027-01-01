import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// ── Mock the client-branch API (#499): the booking overlay detects the
// session on open — keep these tests hermetic (anonymous by default).
vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    ApiError,
    getMyClient: vi.fn().mockRejectedValue(new ApiError(401, "unauthorized")),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
    createMyRecord: vi.fn(),
    logout: vi.fn(),
  };
});

// ── /cabinet redirects an authenticated client to /cabinet/records
// (#513 Task 7) — the smoke render needs a router.
vi.mock("next/navigation", () => ({
  usePathname: () => "/shop",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
}));

// ── Page imports ────────────────────────────────────────────
// #731: «Студии», «Услуги», «О нас» и «Корпоративы» получили содержание —
// их тесты живут в studio-pages.test.tsx и content-pages.test.tsx.
import PleinairPage from "../pleinair/page";
import ShopPage from "../shop/page";
import CabinetPage from "../cabinet/page";

// ── Helpers ─────────────────────────────────────────────────

function renderPage(Page: React.ComponentType) {
  return render(<Page />);
}

// ── Simple placeholder pages ─────────────────────────────────

describe("Simple placeholder pages", () => {
  const pages = [
    { Component: PleinairPage, title: "Пленэр" },
  ];

  for (const { Component, title } of pages) {
    describe(title, () => {
      it("renders without errors", () => {
        renderPage(Component);
        expect(screen.getByRole("main")).toBeInTheDocument();
      });

      it("renders Header", () => {
        renderPage(Component);
        expect(screen.getByRole("banner")).toBeInTheDocument();
      });

      it(`renders title "${title}"`, () => {
        renderPage(Component);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title);
      });

      it("renders description text", () => {
        renderPage(Component);
        expect(screen.getByRole("main")).toHaveTextContent(/в разработке/i);
      });
    });
  }
});

describe("Shop page", () => {
  it("renders the shop with a link to the certificate catalog", () => {
    renderPage(ShopPage);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(main).toContainElement(screen.getByRole("heading", { name: "Магазин", level: 1 }));
    expect(screen.getByRole("link", { name: "Сертификаты" }))
      .toHaveAttribute("href", "/shop?category=certificates");
  });
});

// ── Cabinet page (behavior covered in depth by cabinet.test.tsx) ──

describe("Cabinet page", () => {
  it("renders without errors", () => {
    renderPage(CabinetPage);
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("renders Header", () => {
    renderPage(CabinetPage);
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });

  it('renders title "Личный кабинет"', () => {
    renderPage(CabinetPage);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Личный кабинет");
  });
});
