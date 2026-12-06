"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import Link from "next/link";
import { ContactUsChannels } from "./ContactUsChannels";

export interface HamburgerMenuProps {
  isOpen: boolean;
  onClose: () => void;
  /** #697: fired in ADDITION to onClose when a menu item is chosen — the
   * flow overlays close themselves (abandon the flow) before the Link's
   * navigation. Item choice is an action; a backdrop/«×» tap is a plain
   * dismissal and must NOT leave the flow. */
  onItemSelect?: () => void;
}

// #683/#731: пункты возвращаются по одному по мере появления своих страниц
// (в прежнем порядке, перед «Личным кабинетом»); «Пленэр» и «Магазин» ждут
// своих страниц.
const menuItems = [
  { label: "Главная", href: "/" },
  { label: "Услуги", href: "/services" },
  { label: "Студии", href: "/locations" },
  { label: "Корпоративы", href: "/corporate" },
  { label: "О нас", href: "/about" },
  { label: "Личный кабинет", href: "/cabinet" },
];

export function HamburgerMenu({ isOpen, onClose, onItemSelect }: HamburgerMenuProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          data-testid="menu-overlay"
          className="fixed inset-0 z-50 bg-black/50"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="absolute top-0 bottom-0 right-[max(0px,calc(50%-240px))] w-3/4 max-w-xs bg-white shadow-xl"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end p-4">
              <button
                type="button"
                onClick={onClose}
                className="text-[#555555] hover:text-[#1a1a1a] text-2xl leading-none transition"
                aria-label="Close menu"
              >
                &times;
              </button>
            </div>
            <nav className="px-6 py-4">
              <ul className="space-y-4">
                {menuItems.map((item) => (
                  <li key={item.label}>
                    <Link
                      href={item.href}
                      className="block text-lg text-[#1a1a1a] hover:text-[#004D56] transition py-2"
                      onClick={() => {
                        onClose();
                        onItemSelect?.();
                      }}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            <div data-testid="menu-contact-channels" className="px-6 pb-6">
              <div className="border-t border-[#E0E0E1] pt-4">
                <ContactUsChannels />
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** #697: the «Меню» trigger for the overlay panel headers. The menu itself
 * renders through a portal to document.body — the panel is an animated
 * (transformed) container, and a transform ancestor turns the menu's fixed
 * positioning relative to that ancestor instead of the viewport. Item
 * selection abandons the overlay flow via onExit («Главная» on / changes no
 * route, so the explicit close in the handler is the point). */
export function OverlayMenuTrigger({ onExit }: { onExit: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Меню"
        aria-haspopup="true"
        aria-expanded={open}
        className="text-[#1a1a1a] hover:text-[#004D56] transition flex-shrink-0 p-1 -m-1"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          className="w-6 h-6"
        >
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      {createPortal(
        <HamburgerMenu
          isOpen={open}
          onClose={() => setOpen(false)}
          onItemSelect={onExit}
        />,
        document.body,
      )}
    </>
  );
}

export default HamburgerMenu;
