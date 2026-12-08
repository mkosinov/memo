'use client';

import React from 'react';

/**
 * «Записался онлайн» — an attribute marker of a record created through the
 * site (GH #761), NOT a status. Rendered in the activity modal's tab strip
 * right after the client name, only for records with `source === "site"`.
 *
 * Accessibility (docs/design-system.md, «Online-booking Icon»): the wrapper
 * is the accessible image carrying the single name; the SVG figure is
 * hidden from the accessibility tree and holds the `title` tooltip — no
 * double announcement. Color inherits the row (currentColor), no new token.
 */
export function OnlineBookingIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Записался онлайн"
      data-testid="icon-online-booking"
      className={`inline-flex shrink-0 align-text-bottom ${className}`}
    >
      <svg
        className="w-full h-full"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <title>Записался онлайн</title>
        <circle cx="12" cy="12" r="10" />
        <path d="M2 12h20" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </svg>
    </span>
  );
}
