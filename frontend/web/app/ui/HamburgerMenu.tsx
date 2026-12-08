"use client";

import { motion, AnimatePresence } from "framer-motion";
import Link from "next/link";
import { ContactUsChannels } from "./ContactUsChannels";

export interface HamburgerMenuProps {
  isOpen: boolean;
  onClose: () => void;
  /** Fired in ADDITION to onClose when a menu item is chosen while the menu
   * rides inside another flow — that flow closes itself (abandons) before the
   * Link's navigation. Item choice is an action; a backdrop/«×» tap is a plain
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
            className="absolute top-0 bottom-0 right-[max(0px,calc(50%-240px))] w-3/4 max-w-xs bg-white shadow-xl flex flex-col"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end p-4 flex-shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="text-[#555555] hover:text-[#1a1a1a] text-2xl leading-none transition"
                aria-label="Close menu"
              >
                &times;
              </button>
            </div>
            {/* flex-1: список пунктов растягивается, каналы и юридические
                ссылки прижаты к НИЖНЕМУ краю панели (решение владельца
                07.12.2026); на низких экранах список прокручивается. */}
            <nav className="px-6 py-4 flex-1 min-h-0 overflow-y-auto">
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
            <div data-testid="menu-contact-channels" className="px-6 pb-2">
              <div className="border-t border-[#E0E0E1] pt-4">
                <ContactUsChannels />
              </div>
            </div>
            {/* Юридические ссылки — самый низ меню, ПОСЛЕ блока каналов и ВНЕ
                его контейнера (e2e считает ссылки блока каналов — ровно 4).
                Решение владельца 07.12.2026; страницы-заглушки /offer и
                /privacy. */}
            <div className="px-6 pb-6 mt-2 flex gap-4">
              <Link
                href="/offer"
                className="text-xs text-[#888888] hover:text-[#004D56] transition"
                onClick={() => {
                  onClose();
                  onItemSelect?.();
                }}
              >
                Оферта
              </Link>
              <Link
                href="/privacy"
                className="text-xs text-[#888888] hover:text-[#004D56] transition"
                onClick={() => {
                  onClose();
                  onItemSelect?.();
                }}
              >
                Политика конфиденциальности
              </Link>
              {/* Версия сборки в той же строке после юридических ссылок
                  (решение владельца 08.12.2026): тег релиза / stage-тег или
                  dev-<SHA>, вшивается при сборке (next.config.mjs, схема в
                  его шапке). Не ссылка, чтобы e2e-подсчёты ссылок не менялись. */}
              <span data-testid="menu-app-version" className="text-xs text-[#888888]">
                {process.env.NEXT_PUBLIC_APP_VERSION || "dev"}
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default HamburgerMenu;
