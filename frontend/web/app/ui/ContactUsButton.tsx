"use client";

import { useId, useState } from "react";
import { ContactUsChannels } from "./ContactUsChannels";

export interface ContactUsButtonProps {
  /** Layout of the trigger inside the caller's row (the auth screen passes `ml-auto`). */
  className?: string;
}

/** The «Связаться с нами» disclosure (#648): the trigger and, when open, the
 *  contact block. The two are siblings, so the caller's row must wrap
 *  (`flex-wrap`) — the block takes a full line under the row. Inline
 *  non-modal disclosure: focus stays on the button, only the button closes
 *  it. `aria-controls` is set while open — collapsed, the block is not in
 *  the DOM and a dangling reference would be an accessibility error. */
export function ContactUsButton({ className }: ContactUsButtonProps) {
  const [open, setOpen] = useState(false);
  const blockId = useId();
  return (
    <>
      <button
        type="button"
        data-testid="contact-toggle"
        aria-expanded={open}
        aria-controls={open ? blockId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className={`text-sm text-[#004D56] underline underline-offset-2 transition hover:opacity-80${
          className ? ` ${className}` : ""
        }`}
      >
        Связаться с нами
      </button>
      {open && (
        <div
          id={blockId}
          data-testid="contact-channels"
          className="w-full basis-full rounded-lg border border-[#E0E0E1] bg-[#F5F5F4] p-4"
        >
          <ContactUsChannels />
        </div>
      )}
    </>
  );
}

export default ContactUsButton;
