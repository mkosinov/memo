'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

/**
 * #808: mobile navigation drawer — a left slide-in panel over a darkened
 * backdrop (the mobile counterpart of the desktop Menubar). Purely a
 * below-md surface: it renders only while `open`, so desktop (≥md) is
 * untouched by construction.
 *
 * The overlay is portaled to `document.body` with the modal-tier z-index
 * (`--z-modal`, the same tier the shared dialog overlays use): a z-tier only
 * wins from the ROOT stacking context, and the drawer's natural home inside
 * the sticky mobile header (its own `--z-topbar` context) would let page-level
 * sticky bars paint ACROSS the panel. Portal only after mount (SSR-safe);
 * nothing renders while closed.
 *
 * Behavior: `role="dialog"` + `aria-modal`, focus trapped inside the panel,
 * focus returned to the trigger on close, background scroll locked, closes
 * on backdrop click / Escape / selection of an interactive item in the panel.
 * Paddings respect iOS safe areas (`env(safe-area-inset-*)`, works together
 * with `viewportFit: 'cover'` from the mobile PWA design).
 */

/** Elements the focus trap cycles through. */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface DrawerProps {
  /** Whether the drawer is rendered. When false nothing is mounted. */
  open: boolean;
  /** Close handler — fired by backdrop click, Escape and item selection. */
  onClose: () => void;
  /** Panel content: the nav/directory lists shared with the sidebar. */
  children: ReactNode;
  /** Accessible name of the dialog. */
  ariaLabel?: string;
  /** Test ID of the panel. Default 'mobile-drawer' (backdrop: `<testId>-backdrop`). */
  testId?: string;
}

export function Drawer({
  open,
  onClose,
  children,
  ariaLabel,
  testId = 'mobile-drawer',
}: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  // SSR-safe portal gate: createPortal needs `document`, which does not exist
  // during SSR — the overlay mounts only after the first client commit.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Fresh handler for the document-level listeners without resubscribing.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Open lifecycle: lock background scroll, remember the trigger, move focus
  // into the panel; on close/unmount — restore scroll and the trigger focus.
  // Gated on `mounted` so it runs once the portal (and the panel ref) exist.
  useEffect(() => {
    if (!open || !mounted) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    prevFocusRef.current = (document.activeElement as HTMLElement) ?? null;

    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    (focusables?.[0] ?? panelRef.current)?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
      prevFocusRef.current?.focus();
      prevFocusRef.current = null;
    };
  }, [open, mounted]);

  // Escape closes — document-level so it works wherever focus sits.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open || !mounted) return null;

  // Item selection closes the drawer: any click on an interactive element
  // inside the panel (the nav lists render <a>/<button> items).
  const handlePanelClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('a, button')) onCloseRef.current();
  };

  // Focus trap: Tab / Shift+Tab cycle inside the panel only.
  const handleTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === panelRef.current) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || active === panelRef.current) {
      e.preventDefault();
      first.focus();
    }
  };

  // Portaled to body (see header comment): the modal tier wins only from the
  // root stacking context.
  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)]">
      <div
        data-testid={`${testId}-backdrop`}
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-black/50"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-testid={testId}
        tabIndex={-1}
        onClick={handlePanelClick}
        onKeyDown={handleTab}
        className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-sidebar shadow-xl outline-none"
        style={{
          backgroundColor: 'var(--sidebar-bg)',
          paddingTop: 'env(safe-area-inset-top, 0px)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
