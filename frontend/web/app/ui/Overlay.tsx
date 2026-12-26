import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { motion, AnimatePresence, useDragControls } from "framer-motion";

export interface OverlayProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  size?: "half" | "three-quarters" | "full" | "dynamic";
  title?: string;
  /** Rendered outside the scrollable content area (sticky bottom). Works with
   * every panel size — форма записи держит в нём «Итого» с кнопкой «Записаться»
   * (решение владельца 07.12.2026: экран без внутреннего скролла). */
  footer?: ReactNode;
  /** #697: the «Назад» circle arrow in the header (left). Absent → no arrow. */
  onBack?: () => void;
  /** #697: suppress the «×» close button — flow curtains exit via back/menu/swipe instead. */
  hideClose?: boolean;
  /** #697: right header slot (the flow menu trigger button rides here). */
  rightSlot?: ReactNode;
  /** #697: the grabber strip above the header + drag-to-close (framer-motion
   * drag controls). Drag initiates ONLY from the grabber and the header strip —
   * the content body stays natively scrollable. Flow curtains opt in; the small
   * filter sheets keep their plain header. */
  swipeToClose?: boolean;
  /** Location pickers can grow from half-height when the grabber is pulled up. */
  expandOnSwipe?: boolean;
  /** #697: the panel's data-testid. The booking flow passes "booking-panel" —
   * the activity-detail panel stays open beneath it, and e2e locators must
   * resolve each panel unambiguously. */
  panelTestId?: string;
}

/** #697: body scroll locks must compose — the booking overlay now opens ON TOP
 * of the still-mounted activity-detail overlay, and a plain save/restore per
 * instance would resurrect "hidden" when both close in the same commit. The
 * counter restores overflow exactly when the LAST overlay releases it. */
let openOverlayCount = 0;

/** #776: the scrollable content area may START the panel drag only when it
 *  has nothing to scroll natively (its content fits — measured at gesture
 *  time, always fresh) and the gesture did not land on an interactive
 *  control (typing, text selection, steppers and links keep their own
 *  gestures). When the content overflows, the area stays a native scroller
 *  and the grabber/header remain the drag surfaces (#697 behavior). */
export function canDragFromContent(
  target: EventTarget | null,
  el: HTMLElement | null,
): boolean {
  if (!el) return false;
  if (el.scrollHeight > el.clientHeight + 1) return false;
  if (
    target instanceof HTMLElement &&
    target.closest("input, textarea, select, button, a, label")
  ) {
    return false;
  }
  return true;
}

export function Overlay({
  isOpen,
  onClose,
  children,
  size = "half",
  title,
  footer,
  onBack,
  hideClose,
  rightSlot,
  swipeToClose,
  expandOnSwipe,
  panelTestId,
}: OverlayProps) {
  const heightMap = {
    half: "50dvh" as const,
    "three-quarters": "80dvh" as const,
    full: "100dvh" as const,
    // dynamic uses flex layout instead of fixed height
    dynamic: undefined,
  };

  const isDynamic = size === "dynamic";

  // Prevent background scroll when overlay is open (composable, see above).
  // #772: the lock must cover BOTH document scrollers — since #739 the html
  // element carries overflow-x: clip, which computes its visible overflow-y
  // into auto and makes html the real page scroller; a body-only lock left
  // the page scrolling under an open overlay. The counter restores both
  // properties exactly when the LAST overlay releases them.
  useEffect(() => {
    if (isOpen) {
      openOverlayCount += 1;
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";
      return () => {
        openOverlayCount -= 1;
        if (openOverlayCount <= 0) {
          openOverlayCount = 0;
          document.body.style.overflow = "";
          document.documentElement.style.overflow = "";
        }
      };
    }
  }, [isOpen]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          data-testid="overlay-backdrop"
          className="fixed inset-0 z-40 bg-black/50"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          {isDynamic ? (
            <DynamicPanel onClose={onClose} title={title} footer={footer}>
              {children}
            </DynamicPanel>
          ) : (
            <FixedSizePanel
              size={size}
              heightMap={heightMap as Record<"half" | "three-quarters" | "full", string>}
              onClose={onClose}
              title={title}
              footer={footer}
              onBack={onBack}
              hideClose={hideClose}
              rightSlot={rightSlot}
              swipeToClose={swipeToClose}
              expandOnSwipe={expandOnSwipe}
              panelTestId={panelTestId}
            >
              {children}
            </FixedSizePanel>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Fixed-size panel: one-line header (back arrow · title · right slot/×),
//    content height derives from the ACTUAL header (flex column), optional
//    grabber + swipe-down reusing the DynamicPanel drag mechanics ──
function FixedSizePanel({
  size,
  heightMap,
  onClose,
  title,
  footer,
  onBack,
  hideClose,
  rightSlot,
  swipeToClose,
  expandOnSwipe,
  panelTestId,
  children,
}: {
  size: "half" | "three-quarters" | "full";
  heightMap: Record<"half" | "three-quarters" | "full", string>;
  onClose: () => void;
  title?: string;
  footer?: ReactNode;
  onBack?: () => void;
  hideClose?: boolean;
  rightSlot?: ReactNode;
  swipeToClose?: boolean;
  expandOnSwipe?: boolean;
  panelTestId?: string;
  children: ReactNode;
}) {
  const height = heightMap[size];
  const dragControls = useDragControls();
  const [closing, setClosing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  /** #776: the content area joins the grabber/header as a drag surface —
   *  only under the canDragFromContent rules above. */
  const startContentDrag = (e: ReactPointerEvent) => {
    if (!swipeToClose || closing) return;
    if (!canDragFromContent(e.target, contentRef.current)) return;
    dragControls.start(e);
  };

  const handleDragEnd = (
    _e: unknown,
    info: { offset: { y: number }; velocity: { y: number } },
  ) => {
    if (closing) return;
    if (expandOnSwipe && !expanded && (info.offset.y < -80 || info.velocity.y < -500)) {
      setExpanded(true);
      return;
    }
    if (info.offset.y > 100 || info.velocity.y > 500) {
      if (expanded) {
        setExpanded(false);
        return;
      }
      setClosing(true);
      // After the slide-down animation completes, remove the panel
      setTimeout(() => {
        onClose();
        // Reset after unmount is a no-op, but keeps state consistent
        setClosing(false);
      }, 300);
    }
  };

  /** Drag starts only from the grabber strip and the header band. */
  const startDrag = (e: ReactPointerEvent) => {
    if (!closing) dragControls.start(e);
  };

  return (
    <motion.div
      data-testid={panelTestId ?? "overlay-panel"}
      data-expanded={expanded}
      className="absolute bottom-0 left-0 right-0 mx-auto max-w-[480px] bg-white rounded-t-2xl shadow-lg flex flex-col overflow-hidden"
      style={{ height }}
      initial={{ y: "100%" }}
      animate={closing ? { y: "100%" } : { y: 0, height: expanded ? "90dvh" : height }}
      exit={{ y: "100%" }}
      transition={
        closing
          ? { type: "tween", duration: 0.25, ease: "easeIn" }
          : { type: "spring", damping: 25, stiffness: 200 }
      }
      onClick={(e) => e.stopPropagation()}
      drag={swipeToClose && !closing ? "y" : false}
      dragListener={false}
      dragControls={dragControls}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: expandOnSwipe && !expanded ? 0.4 : 0, bottom: 0.4 }}
      onDragEnd={swipeToClose ? handleDragEnd : undefined}
    >
      {/* Grabber strip (swipe-to-close panels only) */}
      {swipeToClose && (
        <div
          data-testid="overlay-grabber"
          className="flex justify-center pt-2 pb-1 cursor-grab active:cursor-grabbing touch-none flex-shrink-0"
          onPointerDown={startDrag}
        >
          <div className="w-10 h-1 rounded-full bg-[#D4D4D4]" />
        </div>
      )}

      {/* Header — draggable band on swipe-to-close panels */}
      <div
        className={`flex items-center justify-between px-6 pb-5 pt-2 gap-3 flex-shrink-0 ${
          swipeToClose ? "cursor-grab active:cursor-grabbing touch-none" : ""
        }`}
        onPointerDown={swipeToClose ? startDrag : undefined}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-full border border-[#E0E0E1] text-[#1a1a1a] hover:bg-[#F5F5F5] transition flex items-center justify-center flex-shrink-0"
            aria-label="Назад"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-5 h-5"
            >
              <path d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}
        <span className="text-lg font-playfair font-bold text-[#1a1a1a] truncate flex-1 text-left tracking-wide min-w-0">
          {title || ""}
        </span>
        {rightSlot}
        {!hideClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-[#555555] hover:text-[#1a1a1a] text-2xl leading-none transition flex-shrink-0"
            aria-label="Close overlay"
          >
            &times;
          </button>
        )}
      </div>

      {/* Scrollable content — flex child, so its height follows the real
          header (grabber included) instead of the old hard-coded −4.5rem.
          overscroll-contain (#772): the redundant lock layer — a gesture on
          the panel never chains into the page scroller, even if the html
          lock above ever regresses. #776: while the content fits, a drag
          from anywhere in the area moves the panel (like the dynamic
          panels); when it overflows, the area stays a native scroller. */}
      <div
        ref={contentRef}
        data-testid="overlay-content"
        className="flex-1 min-h-0 px-4 pb-4 overflow-y-auto overscroll-contain"
        onPointerDown={swipeToClose ? startContentDrag : undefined}
      >
        {children}
      </div>

      {/* Sticky footer (кнопка и «Итого» формы записи) — вне прокручиваемой
          области, виден всегда */}
      {footer && (
        <div className="flex-shrink-0 px-4 pb-4 pt-3 border-t border-[#E8E8E8]">
          {footer}
        </div>
      )}
    </motion.div>
  );
}

// ── Dynamic-size panel: height adapts to content, swipe‑down via framer-motion ──
function DynamicPanel({
  onClose,
  title,
  footer,
  children,
}: {
  onClose: () => void;
  title?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [closing, setClosing] = useState(false);

  const handleDragEnd = (
    _e: unknown,
    info: { offset: { y: number }; velocity: { y: number } },
  ) => {
    if (closing) return;
    if (info.offset.y > 100 || info.velocity.y > 500) {
      setClosing(true);
      // After the slide-down animation completes, remove the panel
      setTimeout(() => {
        onClose();
        // Reset after unmount is a no-op, but keeps state consistent
        setClosing(false);
      }, 300);
    }
  };

  return (
    <motion.div
      data-testid="overlay-panel"
      className="absolute bottom-0 left-0 right-0 mx-auto max-w-[480px] flex flex-col bg-white rounded-t-2xl shadow-lg overflow-hidden"
      style={{ maxHeight: "100dvh" }}
      initial={{ y: "100%" }}
      animate={closing ? { y: "100%" } : { y: 0 }}
      exit={{ y: "100%" }}
      transition={
        closing
          ? { type: "tween", duration: 0.25, ease: "easeIn" }
          : { type: "spring", damping: 25, stiffness: 200 }
      }
      onClick={(e) => e.stopPropagation()}
      drag={closing ? false : "y"}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0, bottom: 0.4 }}
      onDragEnd={handleDragEnd}
    >
      {/* Drag handle */}
      <div className="flex justify-center pt-2 pb-1 cursor-grab active:cursor-grabbing">
        <div className="w-10 h-1 rounded-full bg-[#D4D4D4]" />
      </div>

      {/* Header */}
      <div className="flex items-center justify-between px-6 pb-5 pt-2">
        <span className="text-lg font-playfair font-bold text-[#1a1a1a] truncate mr-4 flex-1 text-left tracking-wide">
          {title || ""}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[#555555] hover:text-[#1a1a1a] text-2xl leading-none transition flex-shrink-0"
          aria-label="Close overlay"
        >
          &times;
        </button>
      </div>

      {/* Dynamic details can exceed the viewport; keep the footer visible. */}
      <div data-testid="overlay-scroll-content" className="flex-1 min-h-0 px-4 pb-4 overflow-y-auto overscroll-contain">
        {children}
      </div>

      {/* Sticky footer (e.g. book button) */}
      {footer && (
        <div className="flex-shrink-0 px-4 pb-4 pt-3 border-t border-[#E8E8E8]">
          {footer}
        </div>
      )}
    </motion.div>
  );
}

export default Overlay;
