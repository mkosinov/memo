"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { animate, motion, AnimatePresence, type MotionValue } from "framer-motion";
import { MKCard, type MKCardProps } from "./MKCard";

type MKCardData = MKCardProps & { id: string };

export interface MKCarouselProps {
  cards: MKCardData[];
  lastCard?: MKCardData;
  onSelectCard: (card: MKCardData) => void;
  onTapLastCard?: () => void;
  onSwipe?: (card: MKCardData, direction: "left" | "right") => void;
  onShowAgain?: () => void;
  onNextDay?: () => void;
  onPreviousDay?: () => void;
  dateSwipeProgress?: MotionValue<number>;
  dateLabel?: string;
}

/** Stack config: scale, X offset, z-index per stack position */
const STACK_COUNT = 7;

const STACK = Array.from({ length: STACK_COUNT }, (_, i) => ({
  scale: +(1.0 - i * 0.1).toFixed(1),
  x: i * 30,
  top: `${1 + i * 5}%`,
  zIndex: 30 - i * 5,
}));

/** Width per stack position, applied as a plain CSS class (#739). The width
    used to ride the framer-motion `animate` prop and never settled reliably
    (dev rendering kept restarting the 0.15s tween, so the card's box kept
    breathing between its shrink-to-fit width and the target) — e2e drags
    measured a stale bounding box and missed the card. A static class makes
    the layout deterministic; width only changes on a position change, where
    a snap instead of a 150ms tween is acceptable. */
const STACK_WIDTH_CLASS = (i: number) =>
  i === 0 ? "w-[80%]" : i === 1 ? "w-[88%]" : "w-[94%]";

// ── Shared swipe constants used both in drag and exit ──
const SWIPE_THRESHOLD = 80;
const SWIPE_VELOCITY = 500;
const FLY_DISTANCE = 500;
const FLY_DURATION_MS = 250;
const STACK_SPRING = { type: "spring", stiffness: 180, damping: 20, mass: 2.4 } as const;
const FLY_TRANSITION = { duration: FLY_DURATION_MS / 1000, ease: "easeIn" } as const;

export function MKCarousel({
  cards,
  lastCard,
  onSelectCard,
  onTapLastCard,
  onSwipe,
  onShowAgain,
  onNextDay,
  onPreviousDay,
  dateSwipeProgress,
  dateLabel,
}: MKCarouselProps) {
  const [index, setIndex] = useState(0);
  const [flyingDir, setFlyingDir] = useState<"left" | "right" | null>(null);
  const flyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dateAnimation = useRef<ReturnType<typeof animate> | null>(null);
  const wasDragged = useRef(false);
  const lastSwipeDir = useRef<"left" | "right" | null>(null);

  // Data refreshes can rebuild the array without changing the stack.
  const cardsRef = useRef(cards);
  useEffect(() => {
    const previous = cardsRef.current;
    cardsRef.current = cards;
    if (cards.length === previous.length && cards.every((card, i) => card.id === previous[i].id)) {
      return;
    }
    if (flyTimer.current) clearTimeout(flyTimer.current);
    dateAnimation.current?.stop();
    dateSwipeProgress?.jump(0);
    lastSwipeDir.current = null;
    setFlyingDir(null);
    setIndex(0);
  }, [cards, dateSwipeProgress]);

  // Clean up fly timer on unmount
  useEffect(() => {
    return () => {
      if (flyTimer.current) clearTimeout(flyTimer.current);
      dateAnimation.current?.stop();
      dateSwipeProgress?.jump(0);
    };
  }, [dateSwipeProgress]);

  // ── Build visible stack (up to 3 cards) ──
  const visibleCards: MKCardData[] = [];
  const regularSlots = lastCard ? 2 : 3;
  for (let i = 0; i < regularSlots && index + i < cards.length; i++) {
    visibleCards.push(cards[index + i]);
  }
  // Show lastCard at the bottom of the stack if there's room
  if (lastCard && visibleCards.length < 3 && index <= cards.length) {
    visibleCards.push(lastCard);
  }
  // ALWAYS append the empty background card at the very bottom of the stack!
  visibleCards.push({
    id: "empty-background-card",
    title: "Все активности на этот день просмотрены",
    category: undefined,
  });

  const topCard = visibleCards[0];

  // ── Actually remove the top card after fly animation ──
  const commitSwipe = useCallback(
    (direction: "left" | "right") => {
      if (!topCard) return;
      onSwipe?.(topCard, direction);
      if (direction === "left") {
        setIndex((i) => i + 1);
      } else {
        setIndex((i) => Math.max(0, i - 1));
      }
      queueMicrotask(() => { lastSwipeDir.current = null; });
    },
    [topCard, onSwipe],
  );

  const onNextDate = topCard?.id === "empty-background-card" ? onNextDay : undefined;
  const onPreviousDate = index === 0 ? onPreviousDay : undefined;
  const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const handleDateDrag = (_: unknown, info: { offset: { x: number } }) => {
    if (!dateSwipeProgress || reduceMotion()) return;
    dateAnimation.current?.stop();
    const progress = -info.offset.x / (SWIPE_THRESHOLD * 2);
    dateSwipeProgress.set(Math.max(onPreviousDate ? -1 : 0, Math.min(onNextDate ? 1 : 0, progress)));
  };

  const handleDragEnd = (event: unknown, info: { offset: { x: number }; velocity: { x: number } }) => {
    const cancelled = event instanceof Event && event.type === "pointercancel";
    const released = !cancelled && (
      Math.abs(info.offset.x) >= SWIPE_THRESHOLD || Math.abs(info.velocity.x) >= SWIPE_VELOCITY
    );
    const dir = info.offset.x > 0 ? "right" : "left";
    const changeDate = released ? (dir === "left" ? onNextDate : onPreviousDate) : undefined;
    if (dateSwipeProgress && (changeDate || dateSwipeProgress.get() !== 0) && !reduceMotion()) {
      dateAnimation.current?.stop();
      if (changeDate) setFlyingDir(dir);
      dateAnimation.current = animate(dateSwipeProgress, changeDate ? (dir === "left" ? 1 : -1) : 0, {
        ...(changeDate ? FLY_TRANSITION : {
          ...STACK_SPRING,
          velocity: Math.max(-4, Math.min(4, -info.velocity.x / (SWIPE_THRESHOLD * 2))),
        }),
        onComplete: changeDate,
      });
      if (changeDate) return;
    }
    if (changeDate) {
      changeDate();
      return;
    }

    if (!released || (dir === "right" && index === 0)) return;
    if (topCard?.id === "empty-background-card") {
      if (dir === "right") commitSwipe("right");
      return;
    }

    lastSwipeDir.current = dir;

    if (dir === "right") {
      // Go back immediately — card returns to stack without flying off-screen
      commitSwipe("right");
      return;
    }

    // Forward: fly card left, then commit
    setFlyingDir("left");
    flyTimer.current = setTimeout(() => {
      commitSwipe("left");
      setFlyingDir(null);
    }, FLY_DURATION_MS);
  };

  // ── Tap handler ──
  const handleTap = useCallback(() => {
    if (!topCard) return;
    if (topCard.id === lastCard?.id) {
      onTapLastCard?.();
    } else {
      onSelectCard(topCard);
    }
  }, [topCard, lastCard, onSelectCard, onTapLastCard]);

  // ── Reset stack ──
  const handleReset = useCallback(() => {
    setIndex(0);
    onShowAgain?.();
  }, [onShowAgain]);

  // ── Render ──
  return (
    <div className="relative w-full h-full overflow-hidden">
      <div className="relative w-full h-full px-4 py-3">
        <AnimatePresence>
          {visibleCards.length > 0 && visibleCards.map((card, i) => {
              const isTop = i === 0;
              const isEmptyCard = card.id === "empty-background-card";
              const isLastCard = card.id === lastCard?.id;
              const cfg = STACK[i] ?? STACK[STACK.length - 1];
              const canInteract = isTop && !flyingDir; // Allow interaction for both regular cards and empty background card!
              const isFlying = isTop && !!flyingDir;

              if (isEmptyCard) {
                return (
                  <motion.div
                    key="empty"
                    data-testid="carousel-completion-card"
                    data-active={canInteract}
                    className={`absolute left-[3%] h-[98%] ${STACK_WIDTH_CLASS(i)} bg-[#F4F4F6] rounded-2xl ring-1 ring-black/10 shadow-lg flex flex-col items-center justify-center gap-4 px-4 overflow-y-auto no-scrollbar`}
                    initial={{
                      x: cfg.x,
                      scale: cfg.scale,
                      opacity: 0,
                    }}
                    animate={{
                      x: isFlying ? (flyingDir === "right" ? FLY_DISTANCE : -FLY_DISTANCE) : cfg.x,
                      scale: cfg.scale,
                      top: cfg.top,
                      opacity: isFlying ? 0 : 1,
                    }}
                    exit={{ opacity: 0, transition: { duration: 0.1 } }}
                    transition={
                      isFlying
                        ? FLY_TRANSITION
                        : {
                            x: STACK_SPRING,
                            scale: { type: "spring", stiffness: 180, damping: 20, mass: 2.4 },
                            top: { duration: 0.15, ease: "easeOut" },
                          }
                    }
                    style={{
                      zIndex: isFlying ? 40 : cfg.zIndex,
                      transformOrigin: "center top",
                      touchAction: "pan-y",
                    }}
                    drag={canInteract ? "x" : false}
                    dragSnapToOrigin
                    onDragStart={canInteract ? () => { wasDragged.current = true; } : undefined}
                    onDrag={canInteract && (onNextDate || onPreviousDate) ? handleDateDrag : undefined}
                    onDragEnd={canInteract ? handleDragEnd : undefined}
                    onPointerDown={canInteract ? () => { wasDragged.current = false; } : undefined}
                    onClickCapture={event => {
                      if (event.detail > 0 && wasDragged.current) event.stopPropagation();
                    }}
                  >
                    <p className="text-text-secondary text-center text-lg max-w-xs select-none">
                      Все мастер-классы на {dateLabel || "этот день"} просмотрены
                    </p>
                    <div className="flex flex-col gap-3 w-64">
                      <button
                        type="button"
                        onClick={handleReset}
                        className="px-5 py-3 rounded-lg bg-brand/20 text-text-primary font-medium text-sm hover:bg-brand/30 transition-colors"
                      >
                        Показать ещё раз
                      </button>
                      {onNextDay && (
                        <button
                          type="button"
                          onClick={onNextDay}
                          className="px-5 py-3 rounded-lg bg-brand text-white font-medium text-sm hover:bg-brand/80 transition-colors"
                        >
                          Следующий день →
                        </button>
                      )}
                    </div>
                  </motion.div>
                );
              }

              return (
                <motion.div
                  key={card.id}
                  data-testid={`carousel-card-${card.id}`}
                  data-active={canInteract}
                  className={`absolute left-[3%] h-[98%] ${STACK_WIDTH_CLASS(i)} ${!isTop ? "ring-1 ring-black/10 shadow-lg" : ""}`}
                  exit={{ opacity: 0, transition: { duration: 0.1 } }}
                  initial={
                    i === 0 && lastSwipeDir.current === "right"
                      ? { x: -FLY_DISTANCE, scale: 0.9, opacity: 0.8 }
                      : { x: cfg.x, scale: cfg.scale, opacity: 1 }
                  }
                  animate={
                    isFlying
                      ? {
                          x: flyingDir === "right" ? FLY_DISTANCE : -FLY_DISTANCE,
                          scale: cfg.scale,
                          opacity: 0,
                        }
                      : { x: cfg.x, scale: cfg.scale, top: cfg.top }
                  }
                  style={{
                    zIndex: isFlying ? 40 : cfg.zIndex,
                    touchAction: isFlying ? "none" : "pan-y",
                    transformOrigin: "center top",
                  }}
                  transition={
                    isFlying
                      ? { duration: FLY_DURATION_MS / 1000, ease: "easeIn" }
                      : {
                          x: STACK_SPRING,
                          scale: { type: "spring", stiffness: 180, damping: 20, mass: 2.4 },
                          top: { duration: 0.15, ease: "easeOut" },
                        }
                  }
                  drag={canInteract ? "x" : false}
                  dragSnapToOrigin
                  onDragStart={canInteract ? () => { wasDragged.current = true; } : undefined}
                  onDrag={canInteract && onPreviousDate ? handleDateDrag : undefined}
                  onDragEnd={canInteract ? handleDragEnd : undefined}
                  onPointerDown={canInteract ? () => { wasDragged.current = false; } : undefined}
                  onClick={canInteract ? () => {
                    if (!wasDragged.current) handleTap();
                  } : undefined}
                >
                  <MKCard
                    {...card}
                    className="h-full"
                    onSignUp={isLastCard ? onTapLastCard : card.onSignUp}
                  />
                </motion.div>
              );
            })
          }
        </AnimatePresence>
      </div>
    </div>
  );
}

export default MKCarousel;
