/**
 * Studio contact channels for the «Связаться с нами» components (#648).
 *
 * The single source of the channels is a code constant: the list does not
 * depend on the server and stays visible when it is down. Moving the
 * contacts to the admin app is #692 — only this module changes then.
 */

export type ContactChannelType = "max" | "telegram" | "phone" | "email";

export interface ContactChannel {
  type: ContactChannelType;
  href: string;
}

export const CONTACT_CHANNELS: readonly ContactChannel[] = [
  {
    type: "max",
    href: "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
  },
  { type: "telegram", href: "https://t.me/colourmountains" },
  { type: "phone", href: "tel:+79996300900" },
  { type: "email", href: "mailto:info@colourmountains.ru" },
];

export const CONTACT_PHONE_PRETTY = "+7 999 630 09 00";
export const CONTACT_PHONE_TEL = "tel:+79996300900";
export const CONTACT_MAX_URL =
  "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4";
export const CONTACT_TELEGRAM_URL = "https://t.me/colourmountains";
