import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import ServicesPage from "../services/page";
import LocationsPage from "../locations/page";
import StudioPage from "../locations/[slug]/page";
import AboutPage from "../about/page";
import CorporatePage from "../corporate/page";
import { HISTORY, TEAM } from "../content/about";
import { CORPORATE_PHOTOS, CORPORATE_TEXT } from "../content/corporate";
import { SERVICE_GROUPS } from "../content/services";
import { STUDIOS } from "../content/studios";

// ── Content pages (#731) — the texts and photo lists moved from the former
// site replace the «в разработке» placeholders.

/** Photos of the page content — the header logo is an <img> too. */
function contentImages(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("main img"))
    .map((img) => img.getAttribute("src"))
    .filter((src): src is string => src !== null && src.startsWith("/images/public/"));
}

const contentPages = [
  { name: "Услуги", Page: ServicesPage },
  { name: "Студии", Page: LocationsPage },
  { name: "О нас", Page: AboutPage },
  { name: "Корпоративы", Page: CorporatePage },
];

describe.each(contentPages)("Content page «$name» (#731)", ({ Page }) => {
  it("renders with the site header", () => {
    render(<Page />);
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });

  it("no longer shows the placeholder text", () => {
    render(<Page />);
    expect(screen.queryByText(/в разработке/i)).not.toBeInTheDocument();
  });
});

describe("Studios list (#731)", () => {
  it("renders one card per studio with a link to its page and to its schedule", () => {
    render(<LocationsPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Студии");
    const cards = screen.getAllByTestId("studio-card");
    expect(cards).toHaveLength(STUDIOS.length);
    cards.forEach((card, index) => {
      expect(within(card).getByRole("heading", { level: 2 })).toHaveTextContent(
        STUDIOS[index].shortName,
      );
      expect(within(card).getByRole("link", { name: "Подробнее о студии" })).toBeInTheDocument();
      expect(within(card).getByRole("link", { name: "Расписание и запись" })).toBeInTheDocument();
    });
  });
});

describe.each(STUDIOS.map((studio) => ["Studio page", studio] as const))(
  "%s /locations/$slug (#731)",
  (_label, studio) => {
    const renderPage = () => render(<StudioPage params={{ slug: studio.slug }} />);

    it("shows the heading, the description and the full address", () => {
      renderPage();
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(studio.title);
      expect(screen.getByText(studio.paragraphs[0])).toBeInTheDocument();
      studio.address.forEach((line) => {
        expect(screen.getByText(line)).toBeInTheDocument();
      });
    });

    it("links to the schedule with this studio selected", () => {
      renderPage();
      const link = screen.getByRole("link", { name: "Открыть расписание в этой студии" });
      expect(link).toHaveAttribute("href", `/?locations=${studio.slug}`);
    });

    it("shows the cover and every photo of the gallery", () => {
      const { container } = renderPage();
      expect(screen.getByRole("heading", { level: 2, name: studio.galleryTitle })).toBeInTheDocument();
      const sources = contentImages(container);
      expect(sources).toEqual(studio.photos);
    });

    it("offers the contact channels under the address", () => {
      renderPage();
      expect(screen.getByRole("group", { name: "Всегда на связи:" })).toBeInTheDocument();
    });
  },
);

describe("Services page (#731)", () => {
  it("lists every master class of every group with its price", () => {
    render(<ServicesPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Услуги");
    const items = SERVICE_GROUPS.flatMap((group) => group.items);
    const cards = screen.getAllByTestId("master-class-card");
    expect(cards).toHaveLength(items.length);
    SERVICE_GROUPS.forEach((group) => {
      expect(screen.getByRole("heading", { level: 2, name: group.title })).toBeInTheDocument();
    });
    items.forEach((item, index) => {
      const card = within(cards[index]);
      expect(card.getByRole("heading", { level: 3, name: item.title })).toBeInTheDocument();
      item.prices.forEach((price) => {
        // Several master classes share the «Стоимость:» caption — look inside the card.
        expect(card.getByText(price)).toBeInTheDocument();
      });
    });
  });

  it("links to the schedule", () => {
    render(<ServicesPage />);
    expect(screen.getByRole("link", { name: "Расписание и запись" })).toHaveAttribute(
      "href",
      "/#schedule",
    );
  });
});

describe("About page (#731)", () => {
  it("shows the history and the whole team", () => {
    render(<AboutPage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("О нас");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("История проекта");
    HISTORY.forEach((paragraph) => {
      expect(screen.getByText(paragraph)).toBeInTheDocument();
    });
    const cards = screen.getAllByTestId("team-member");
    expect(cards).toHaveLength(TEAM.length);
    TEAM.forEach((member, index) => {
      expect(within(cards[index]).getByText(member.name)).toBeInTheDocument();
      expect(within(cards[index]).getByText(member.role)).toBeInTheDocument();
    });
  });
});

describe("Corporate page (#731)", () => {
  it("describes the offer and takes a request through «Связаться с нами»", () => {
    const { container } = render(<CorporatePage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Корпоративные мероприятия",
    );
    expect(screen.getByText(CORPORATE_TEXT)).toBeInTheDocument();

    // No form of its own: the request goes through the shared contact channels.
    expect(container.querySelector("form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Отправить" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Связаться с нами" }));
    const channels = screen.getByTestId("contact-channels");
    expect(within(channels).getAllByRole("link")).toHaveLength(4);
  });

  it("links to the presentation and shows the photos", () => {
    const { container } = render(<CorporatePage />);
    expect(screen.getByRole("link", { name: /Скачать презентацию/ })).toBeInTheDocument();
    expect(contentImages(container)).toEqual(CORPORATE_PHOTOS);
  });
});
