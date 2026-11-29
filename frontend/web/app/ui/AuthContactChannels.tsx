"use client";

import {
  CONTACT_PHONE_PRETTY,
  CONTACT_PHONE_TEL,
  CONTACT_MAX_URL,
  CONTACT_TELEGRAM_URL,
} from "@/app/lib/contacts";

export interface AuthContactChannelsProps {
  /**
   * deprecated, до #648 — accepted for call-site compatibility, ignored.
   */
  message?: string;
}

/**
 * The «Связаться с нами» panel (#651): a static contact list — phone, Max,
 * Telegram — pinned by constants in `@/app/lib/contacts` until the
 * env-driven contacts card (#648) replaces them.
 */
export function AuthContactChannels(_: AuthContactChannelsProps) {
  return (
    <div
      data-testid="auth-contact-channels"
      className="rounded-lg border border-[#E0E0E1] bg-[#F5F5F4] p-4 space-y-3"
    >
      <p className="text-sm font-medium text-[#1a1a1a]">Всегда на связи:</p>

      <div className="flex flex-wrap items-center gap-3">
        <a
          href={CONTACT_PHONE_TEL}
          className="rounded-lg bg-[#004D56] px-4 py-1.5 text-sm font-medium text-white transition hover:bg-[#006670]"
        >
          {CONTACT_PHONE_PRETTY}
        </a>
        <a
          href={CONTACT_MAX_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-[#004D56] px-4 py-1.5 text-sm font-medium text-white transition hover:bg-[#006670]"
        >
          Max
        </a>
        <a
          href={CONTACT_TELEGRAM_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-[#229ED9] px-4 py-1.5 text-sm font-medium text-white transition hover:opacity-90"
        >
          Telegram
        </a>
      </div>
    </div>
  );
}

export default AuthContactChannels;
