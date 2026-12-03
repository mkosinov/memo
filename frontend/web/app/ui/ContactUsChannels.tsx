"use client";

import { useId } from "react";
import { CONTACT_CHANNELS, type ContactChannelType } from "@/app/lib/contacts";
import { ContactChannelIcon } from "./contact-icons";

const CAPTIONS: Record<ContactChannelType, string> = {
  phone: "Телефон",
  max: "Max",
  telegram: "Telegram",
  email: "Почта",
};

/** Channels whose link leaves for another app or site — opened in a new tab. */
const NEW_TAB: Partial<Record<ContactChannelType, true>> = {
  max: true,
  telegram: true,
};

/** The «Всегда на связи:» block (#648): a row of channel icons with captions.
 *  The accessible name of every link is its visible caption (WCAG 2.5.3);
 *  a new-tab link adds a screen-reader-only warning. */
export function ContactUsChannels() {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} className="space-y-3">
      <p id={headingId} className="text-sm font-medium text-[#1a1a1a]">
        Всегда на связи:
      </p>
      <ul className="flex flex-wrap items-start gap-3">
        {CONTACT_CHANNELS.map((channel) => (
          <li key={channel.type}>
            <a
              href={channel.href}
              {...(NEW_TAB[channel.type] ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className="flex flex-col items-center gap-1 text-xs text-[#555555] transition hover:text-[#004D56]"
            >
              <ContactChannelIcon type={channel.type} />
              <span>
                {CAPTIONS[channel.type]}
                {NEW_TAB[channel.type] && (
                  <span className="sr-only"> (откроется в новой вкладке)</span>
                )}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default ContactUsChannels;
