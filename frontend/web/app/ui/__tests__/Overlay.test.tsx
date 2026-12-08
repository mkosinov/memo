import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Overlay, canDragFromContent } from "../Overlay";

describe("Overlay", () => {
  it("does not render when isOpen is false", () => {
    const { container } = render(
      <Overlay isOpen={false} onClose={vi.fn()}>
        Content
      </Overlay>
    );
    expect(container.querySelector('[data-testid="overlay-backdrop"]')).not.toBeInTheDocument();
  });

  it("renders when isOpen is true", () => {
    render(
      <Overlay isOpen onClose={vi.fn()}>
        Overlay Content
      </Overlay>
    );
    expect(screen.getByText("Overlay Content")).toBeInTheDocument();
  });

  it("calls onClose when close button is clicked", () => {
    const handleClose = vi.fn();
    render(
      <Overlay isOpen onClose={handleClose}>
        Close Me
      </Overlay>
    );
    const closeBtn = screen.getByRole("button");
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("renders backdrop", () => {
    render(
      <Overlay isOpen onClose={vi.fn()}>
        Content
      </Overlay>
    );
    const backdrop = screen.getByTestId("overlay-backdrop");
    expect(backdrop).toBeInTheDocument();
  });

  it("applies half size height", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="half">
        Half
      </Overlay>
    );
    const panel = screen.getByTestId("overlay-panel");
    expect(panel).toHaveStyle({ height: "50dvh" });
  });

  it("applies full size height", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="full">
        Full
      </Overlay>
    );
    const panel = screen.getByTestId("overlay-panel");
    expect(panel).toHaveStyle({ height: "100dvh" });
  });

  it("applies three-quarters size height", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="three-quarters">
        Three Quarters
      </Overlay>
    );
    const panel = screen.getByTestId("overlay-panel");
    expect(panel).toHaveStyle({ height: "80dvh" });
  });

  // ── Dynamic size ──
  it("dynamic mode renders content", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="dynamic">
        Dynamic Content
      </Overlay>
    );
    expect(screen.getByText("Dynamic Content")).toBeInTheDocument();
  });

  it("dynamic mode renders footer", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="dynamic" footer={<button type="submit">Submit</button>}>
        Body
      </Overlay>
    );
    expect(screen.getByRole("button", { name: "Submit" })).toBeInTheDocument();
  });

  // ── Scroll lock (#772): since #739 html is the real page scroller, the
  //    lock must cover both document scrollers ──
  it("locks body and html while open and restores both on close", () => {
    const { unmount } = render(
      <Overlay isOpen onClose={vi.fn()}>
        Content
      </Overlay>
    );
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.documentElement.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("composes: one overlay closing keeps the lock, the last close restores it", () => {
    const first = render(
      <Overlay isOpen onClose={vi.fn()}>
        One
      </Overlay>
    );
    const second = render(
      <Overlay isOpen onClose={vi.fn()}>
        Two
      </Overlay>
    );
    first.unmount();
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.documentElement.style.overflow).toBe("hidden");
    second.unmount();
    expect(document.body.style.overflow).toBe("");
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("scrollable content area carries overscroll-contain (redundant lock layer)", () => {
    render(
      <Overlay isOpen onClose={vi.fn()} size="half">
        Content
      </Overlay>
    );
    const panel = screen.getByTestId("overlay-panel");
    const content = panel.querySelector(".overflow-y-auto");
    expect(content).not.toBeNull();
    expect(content).toHaveClass("overscroll-contain");
  });
});

// ── Drag-from-content guard (#776): the scrollable area starts the panel
//    drag only while its content fits and the gesture is not on a control ──
describe("canDragFromContent (#776)", () => {
  it("rejects when there is no measured element", () => {
    expect(canDragFromContent(null, null)).toBe(false);
  });

  it("rejects while the content overflows (native scroll owns the gesture)", () => {
    const el = {
      scrollHeight: 300,
      clientHeight: 200,
    } as unknown as HTMLElement;
    expect(canDragFromContent(null, el)).toBe(false);
  });

  it("allows a plain-area gesture when the content fits", () => {
    const el = {
      scrollHeight: 200,
      clientHeight: 200,
    } as unknown as HTMLElement;
    expect(canDragFromContent(null, el)).toBe(true);
    // a non-HTMLElement target (text node etc.) skips the control check
    expect(canDragFromContent({} as EventTarget, el)).toBe(true);
  });

  it("rejects gestures starting on interactive controls", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollHeight", { value: 200 });
    Object.defineProperty(el, "clientHeight", { value: 200 });
    const input = document.createElement("input");
    const plain = document.createElement("span");
    el.appendChild(input);
    el.appendChild(plain);
    document.body.appendChild(el);
    expect(canDragFromContent(input, el)).toBe(false);
    expect(canDragFromContent(plain, el)).toBe(true);
    el.remove();
  });
});
