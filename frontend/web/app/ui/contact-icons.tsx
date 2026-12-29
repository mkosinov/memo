import type { ContactChannelType } from "@/app/lib/contacts";

const TILE = "flex h-11 w-11 items-center justify-center rounded-full text-white";
const GLYPH = "h-6 w-6";

/** The handset of the call-number button (AuthCallScreen) — the same filled outline. */
function PhoneGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={GLYPH}>
      <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z" />
    </svg>
  );
}

/** lucide `mail` v0.468.0 (ISC) — the envelope, stroked. */
function MailGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={GLYPH}
    >
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

/** Simple Icons `telegram` (CC0) — the glyph is copied here at authoring time; no CDN at runtime. */
function TelegramGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={GLYPH}>
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

/** A channel mark (#648): a round brand-colored tile with a white glyph. The
 *  official Max mark is a vendored vector file — it is the tile by itself. */
export function ContactChannelIcon({ type }: { type: ContactChannelType }) {
  switch (type) {
    case "phone":
      return (
        <span className={`${TILE} bg-[#004D56]`}>
          <PhoneGlyph />
        </span>
      );
    case "max":
      return (
        // eslint-disable-next-line @next/next/no-img-element -- a vendored vector mark (#648): next/image adds nothing to an SVG file
        <img
          src="/images/contact-max.svg"
          alt=""
          aria-hidden="true"
          width={44}
          height={44}
          className="h-11 w-11"
        />
      );
    case "telegram":
      return (
        <span className={`${TILE} bg-[#229ED9]`}>
          <TelegramGlyph />
        </span>
      );
    case "email":
      return (
        <span className={`${TILE} bg-[#004D56]`}>
          <MailGlyph />
        </span>
      );
    default: {
      const unhandled: never = type;
      throw new Error(`Unsupported contact channel: ${unhandled}`);
    }
  }
}
