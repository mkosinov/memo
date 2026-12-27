import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MKCard } from "../MKCard";

const defaultProps = {
  id: "1",
  imageUrl: "/test-image.jpg",
  category: "взрослым" as const,
  title: "Акварельный пейзаж",
  time: "14:00",
  duration: "2 часа",
  guestsCount: 3,
  priceMin: 3500,
  priceMax: 5500,
};

describe("MKCard", () => {
  it("renders the card title", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByText("Акварельный пейзаж")).toBeInTheDocument();
  });

  it("renders the time without a separate duration", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByText(/14:00/)).toBeInTheDocument();
    expect(screen.queryByText(/2 часа/)).not.toBeInTheDocument();
  });

  it("renders the degraded 'Уже N гостя' line when free is undefined (no capacity)", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByText("Уже 3 гостя")).toBeInTheDocument();
  });

  it("renders 'гостей' pluralisation on the degraded line when guestsCount > 4", () => {
    render(<MKCard {...defaultProps} guestsCount={5} />);
    expect(screen.getByText("Уже 5 гостей")).toBeInTheDocument();
  });

  describe("free/capacity status line", () => {
    it("renders 'Свободно {free} из {capacity}' when free > 0, not the 'Уже' line", () => {
      render(<MKCard {...defaultProps} free={7} capacity={10} guestsCount={3} />);
      expect(screen.getByText("Свободно 7 из 10")).toBeInTheDocument();
      expect(screen.queryByText(/Уже/)).not.toBeInTheDocument();
    });

    it("renders exactly 'Мест нет' when free === 0, not 'Уже' nor 'Свободно'", () => {
      render(<MKCard {...defaultProps} free={0} capacity={10} guestsCount={3} />);
      expect(screen.getByText("Мест нет")).toBeInTheDocument();
      expect(screen.queryByText(/Уже/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Свободно/)).not.toBeInTheDocument();
    });

    it("falls back to the 'Уже N гостя' line when free is undefined (degradation)", () => {
      render(<MKCard {...defaultProps} free={undefined} capacity={undefined} guestsCount={3} />);
      expect(screen.getByText("Уже 3 гостя")).toBeInTheDocument();
      expect(screen.queryByText(/Свободно/)).not.toBeInTheDocument();
      expect(screen.queryByText("Мест нет")).not.toBeInTheDocument();
    });
  });

  it("renders the price range", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByText("3500 – 5500 ₽")).toBeInTheDocument();
  });

  it("renders a single price when the group tariffs cost the same", () => {
    render(<MKCard {...defaultProps} priceMin={5000} priceMax={5000} />);
    expect(screen.getByTestId("price-range")).toHaveTextContent("5000 ₽");
  });

  // #676: the price block is the visual-compliance anchor for the group-only
  // range (E2E targets the testid, not the localized text).
  it("marks the price range block with data-testid=price-range", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByTestId("price-range")).toHaveTextContent("3500 – 5500 ₽");
  });

  it("renders the details button with 'Подробнее' text", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.getByRole("button", { name: /подробнее/i })).toBeInTheDocument();
  });

  it("calls onSignUp when details button is clicked", () => {
    const handleSignUp = vi.fn();
    render(<MKCard {...defaultProps} onSignUp={handleSignUp} />);
    fireEvent.click(screen.getByRole("button", { name: /подробнее/i }));
    expect(handleSignUp).toHaveBeenCalledTimes(1);
  });

  it("calls onTap when card is tapped", () => {
    const handleTap = vi.fn();
    render(<MKCard {...defaultProps} onTap={handleTap} />);
    fireEvent.click(screen.getByText("Акварельный пейзаж"));
    expect(handleTap).toHaveBeenCalledTimes(1);
  });

  it("applies custom className", () => {
    render(<MKCard {...defaultProps} className="custom-class" />);
    const card = screen.getByText("Акварельный пейзаж").closest("div");
    // Find the outermost card container
    const cardContainer = card?.closest('[class*="rounded-2xl"]');
    expect(cardContainer).toHaveClass("custom-class");
  });

  describe("category pill colors", () => {
    it("shows gold background for 'взрослым' category", () => {
      render(<MKCard {...defaultProps} category="взрослым" />);
      const pill = screen.getByText("взрослым");
      expect(pill).toHaveClass("bg-[#C49A2E]");
    });

    it("shows green background for 'вместе' category", () => {
      render(<MKCard {...defaultProps} category="вместе" />);
      const pill = screen.getByText("вместе");
      expect(pill).toHaveClass("bg-[#5B8C7A]");
    });

    it("shows pink background for 'детям' category", () => {
      render(<MKCard {...defaultProps} category="детям" />);
      const pill = screen.getByText("детям");
      expect(pill).toHaveClass("bg-[#D4789A]");
    });
  });

  it("renders with white background and rounded corners", () => {
    render(<MKCard {...defaultProps} />);
    const card = screen.getByText("Акварельный пейзаж").closest("div");
    const cardContainer = card?.closest('[class*="bg-white"]');
    expect(cardContainer).toHaveClass("bg-white");
    expect(cardContainer).toHaveClass("rounded-2xl");
  });

  it("renders the image", () => {
    render(<MKCard {...defaultProps} />);
    const img = screen.getByRole("img");
    expect(img).toBeInTheDocument();
  });

  it("uses 4/3 aspect ratio so the photo shows uncropped (#739)", () => {
    render(<MKCard {...defaultProps} />);
    const img = screen.getByRole("img");
    const imageContainer = img.closest('[class*="aspect-"]');
    expect(imageContainer).toHaveClass("aspect-[4/3]");
  });

  it("does not render location", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.queryByRole("img", { name: /pin/i })).not.toBeInTheDocument();
  });

  it("does not render material info", () => {
    render(<MKCard {...defaultProps} />);
    expect(screen.queryByText(/Акрил/)).not.toBeInTheDocument();
  });

  describe("variant='custom' (last card)", () => {
    const customProps = {
      id: "custom",
      variant: "custom" as const,
      title: "Индивидуальный мастер-класс",
      description: "В удобное для вас время. Материал — на ваш выбор.",
      price: 8200,
      onSignUp: vi.fn(),
    };

    it("renders without image when variant is custom", () => {
      render(<MKCard {...customProps} />);
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });

    it("renders outlined/dashed border style", () => {
      render(<MKCard {...customProps} />);
      const card = screen.getByText("Индивидуальный мастер-класс").closest('[data-card-id]');
      expect(card).toHaveClass("border-2");
      expect(card).toHaveClass("border-dashed");
    });

    it("renders the description text", () => {
      render(<MKCard {...customProps} />);
      expect(screen.getByText("В удобное для вас время. Материал — на ваш выбор.")).toBeInTheDocument();
    });

    it("renders the single price", () => {
      render(<MKCard {...customProps} />);
      expect(screen.getByText("8 200 ₽")).toBeInTheDocument();
    });

    it("renders a 'Записаться' button instead of 'Подробнее'", () => {
      render(<MKCard {...customProps} />);
      expect(screen.getByRole("button", { name: /записаться/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /подробнее/i })).not.toBeInTheDocument();
    });

    it("calls onSignUp when 'Записаться' button is clicked", () => {
      const handleSignUp = vi.fn();
      render(<MKCard {...customProps} onSignUp={handleSignUp} />);
      fireEvent.click(screen.getByRole("button", { name: /записаться/i }));
      expect(handleSignUp).toHaveBeenCalledTimes(1);
    });

    it("does not render category pill, time, duration, or guests", () => {
      render(<MKCard {...customProps} />);
      expect(screen.queryByText("взрослым")).not.toBeInTheDocument();
      expect(screen.queryByText("вместе")).not.toBeInTheDocument();
      expect(screen.queryByText("детям")).not.toBeInTheDocument();
      expect(screen.queryByText(/Уже \d+/)).not.toBeInTheDocument();
    });

    it("does not render the location pill in the custom variant even with locationTitle", () => {
      render(<MKCard {...customProps} locationTitle="Студия на Пушкина" />);
      expect(screen.queryByTestId("card-location")).not.toBeInTheDocument();
    });
  });

  describe("location pill (#691)", () => {
    it("renders the location pill with title text and an aria-hidden pin icon when locationTitle is set", () => {
      render(<MKCard {...defaultProps} locationTitle="Студия на Пушкина" />);
      const pill = screen.getByTestId("card-location");
      expect(pill).toBeInTheDocument();
      expect(screen.getByText("Студия на Пушкина")).toBeInTheDocument();
      const icon = pill.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon).toHaveAttribute("aria-hidden", "true");
    });

    it("places the location pill inside the photo container, after the category pill in the tree", () => {
      render(<MKCard {...defaultProps} locationTitle="Студия на Пушкина" />);
      const pill = screen.getByTestId("card-location");
      const photoContainer = pill.closest('[class*="relative"]');
      expect(photoContainer).not.toBeNull();
      expect(photoContainer?.querySelector("img")).not.toBeNull();
      const categoryPill = screen.getByTestId("activity-category");
      expect(
        categoryPill.compareDocumentPosition(pill) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
  });

  describe("pill positions (#713 — different corners)", () => {
    it("places the category pill in the top-right corner: top-3 right-3, no left-3", () => {
      render(<MKCard {...defaultProps} />);
      const pill = screen.getByTestId("activity-category");
      expect(pill).toHaveClass("top-3");
      expect(pill).toHaveClass("right-3");
      expect(pill).not.toHaveClass("left-3");
    });

    it.each(["вдвоём", "есть только 1 час", "для компаний", "Новая категория"])(
      "renders a background and border for category %s",
      (category) => {
        render(<MKCard {...defaultProps} category={category} />);
        const pill = screen.getByTestId("activity-category");
        expect(pill).toHaveTextContent(category);
        expect(pill).toHaveClass("bg-white", "border", "border-[#E0E0E1]");
      },
    );

    it("places the location pill in the top-left corner (top-3 left-3) even when a category is present — no 'under the category' binding", () => {
      render(<MKCard {...defaultProps} locationTitle="Студия на Пушкина" />);
      const pill = screen.getByTestId("card-location");
      expect(pill).toHaveClass("top-3");
      expect(pill).toHaveClass("left-3");
      expect(pill).not.toHaveClass("top-[36px]");
    });

    it("keeps the location pill at top-3 when there is no category", () => {
      render(
        <MKCard
          {...defaultProps}
          category={undefined}
          locationTitle="Студия на Пушкина"
        />,
      );
      const pill = screen.getByTestId("card-location");
      expect(pill).toHaveClass("top-3");
      expect(pill).not.toHaveClass("top-[36px]");
    });
  });
});
