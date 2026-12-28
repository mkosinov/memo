import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { MKCarousel } from "../MKCarousel";
import type { MKCardProps } from "../MKCard";

vi.mock("framer-motion", async () => {
  const { createElement } = await import("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: {
      div: ({
        children, onDragEnd, onDragStart, drag, initial, animate, exit,
        transition, dragConstraints, dragElastic, dragMomentum, dragSnapToOrigin,
        ...props
      }: React.ComponentProps<"div"> & {
        onDragStart?: () => void;
        onDragEnd?: (event: unknown, info: { offset: { x: number }; velocity: { x: number } }) => void;
      } & Record<string, unknown>) => createElement("div", {
        ...props,
        onMouseUp: () => onDragEnd?.(null, { offset: { x: -120 }, velocity: { x: 0 } }),
      }, children),
    },
  };
});

const mockCards: MKCardProps[] = [
  {
    id: "1",
    imageUrl: "/test-1.jpg",
    category: "взрослым",
    title: "Card 1",
    time: "14:00",
    duration: "2 часа",
    guestsCount: 3,
    capacity: 10,
    free: 7,
    priceMin: 3500,
    priceMax: 5500,
  },
  {
    id: "2",
    imageUrl: "/test-2.jpg",
    category: "вместе",
    title: "Card 2",
    time: "16:00",
    duration: "1.5 часа",
    guestsCount: 5,
    capacity: 5,
    free: 0,
    priceMin: 2500,
    priceMax: 4000,
  },
  {
    id: "3",
    imageUrl: "/test-3.jpg",
    category: "детям",
    title: "Card 3",
    time: "10:00",
    duration: "1 час",
    guestsCount: 2,
    priceMin: 1500,
    priceMax: 2500,
  },
];

describe("MKCarousel", () => {
  it("advances the calendar when the completion card is swiped left", () => {
    const onNextDay = vi.fn();
    render(<MKCarousel cards={[]} onSelectCard={vi.fn()} onNextDay={onNextDay} />);
    fireEvent.mouseUp(screen.getByText(/Все мастер-классы на/));
    expect(onNextDay).toHaveBeenCalledTimes(1);
  });

  it("keeps the active card when a refresh returns new objects for the same sessions", async () => {
    vi.useFakeTimers();
    try {
      const onSelectCard = vi.fn();
      const { rerender } = render(<MKCarousel cards={mockCards} onSelectCard={onSelectCard} />);
      fireEvent.mouseUp(screen.getByText("Card 1"));
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(screen.queryByText("Card 1")).not.toBeInTheDocument();

      const refreshed = mockCards.map((card) => ({ ...card, title: `${card.title} refreshed` }));
      rerender(<MKCarousel cards={refreshed} onSelectCard={onSelectCard} />);
      expect(screen.queryByText("Card 1 refreshed")).not.toBeInTheDocument();
      fireEvent.click(screen.getByText("Card 2 refreshed"));
      expect(onSelectCard).toHaveBeenCalledWith(refreshed[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders cards from the data array", () => {
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={vi.fn()}
      />
    );

    expect(screen.getByText("Card 1")).toBeInTheDocument();
  });

  it("renders multiple visible cards in the stack", () => {
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={vi.fn()}
      />
    );

    expect(screen.getByText("Card 1")).toBeInTheDocument();
    expect(screen.getByText("Card 2")).toBeInTheDocument();
    expect(screen.getByText("Card 3")).toBeInTheDocument();
  });

  it("calls onSelectCard when top card is tapped", () => {
    const handleSelect = vi.fn();
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={handleSelect}
      />
    );

    // Click on the top card title
    fireEvent.click(screen.getByText("Card 1"));
    expect(handleSelect).toHaveBeenCalledWith(mockCards[0]);
  });

  it("renders MKCard components directly (no renderCard prop)", () => {
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={vi.fn()}
      />
    );

    // MKCard renders the category pill
    expect(screen.getByText("взрослым")).toBeInTheDocument();
    expect(screen.getByText("вместе")).toBeInTheDocument();
    expect(screen.getByText("детям")).toBeInTheDocument();
  });

  it("does not render navigation buttons", () => {
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={vi.fn()}
      />
    );

    expect(screen.queryByLabelText(/предыдущая/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/следующая/i)).not.toBeInTheDocument();
  });

  it("renders images for each card", () => {
    render(
      <MKCarousel
        cards={mockCards}
        onSelectCard={vi.fn()}
      />
    );

    const images = screen.getAllByRole("img");
    expect(images.length).toBeGreaterThanOrEqual(1);
  });

  describe("card status line — free slots (GH #634)", () => {
    it("passes free/capacity through to the card status line", () => {
      render(
        <MKCarousel
          cards={mockCards}
          onSelectCard={vi.fn()}
        />
      );

      // Card 1: capacity 10, occupied 3 → free 7
      expect(screen.getByText("Свободно 7 из 10")).toBeInTheDocument();
      // Card 2: capacity 5, occupied 5 → free 0
      expect(screen.getByText("Мест нет")).toBeInTheDocument();
      // Card 2 must not degrade to the social-proof line
      expect(screen.queryByText("Уже 5 гостей")).not.toBeInTheDocument();
    });

    it("degrades to the 'Уже N гостя' line when a card has no capacity", () => {
      render(
        <MKCarousel
          cards={[mockCards[2]]}
          onSelectCard={vi.fn()}
        />
      );

      expect(screen.getByText("Уже 2 гостя")).toBeInTheDocument();
      expect(screen.queryByText(/Свободно/)).not.toBeInTheDocument();
      expect(screen.queryByText("Мест нет")).not.toBeInTheDocument();
    });
  });

  describe("last card (custom booking card)", () => {
    const lastCard = {
      id: "last",
      variant: "custom" as const,
      title: "Индивидуальный мастер-класс",
      description: "В удобное для вас время. Материал — на ваш выбор.",
      price: 8200,
    };

    it("renders the last card in the stack (as background card)", () => {
      render(
        <MKCarousel
          cards={mockCards}
          lastCard={lastCard}
          onSelectCard={vi.fn()}
          onTapLastCard={vi.fn()}
        />
      );

      // Last card should be in the DOM as a background card
      expect(screen.getByText("Индивидуальный мастер-класс")).toBeInTheDocument();
    });

    it("calls onTapLastCard when last card button is clicked", () => {
      const handleTapLast = vi.fn();
      render(
        <MKCarousel
          cards={mockCards}
          lastCard={lastCard}
          onSelectCard={vi.fn()}
          onTapLastCard={handleTapLast}
        />
      );

      // The last card's button should be clickable even in background
      fireEvent.click(screen.getByRole("button", { name: /записаться/i }));
      expect(handleTapLast).toHaveBeenCalledTimes(1);
    });

    it("renders last card without an image", () => {
      render(
        <MKCarousel
          cards={mockCards}
          lastCard={lastCard}
          onSelectCard={vi.fn()}
          onTapLastCard={vi.fn()}
        />
      );

      // The last card should not have an img element
      const lastCardContainer = screen.getByText("Индивидуальный мастер-класс").closest('[data-card-id="last"]');
      expect(lastCardContainer?.querySelector("img")).not.toBeInTheDocument();
    });

    it("renders last card with dashed border", () => {
      render(
        <MKCarousel
          cards={mockCards}
          lastCard={lastCard}
          onSelectCard={vi.fn()}
          onTapLastCard={vi.fn()}
        />
      );

      const lastCardContainer = screen.getByText("Индивидуальный мастер-класс").closest('[data-card-id="last"]');
      expect(lastCardContainer).toHaveClass("border-dashed");
    });
  });
});
