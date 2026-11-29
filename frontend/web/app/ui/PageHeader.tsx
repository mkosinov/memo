"use client";

import { useState } from "react";
import { Header } from "./Header";
import { HamburgerMenu } from "./HamburgerMenu";

/**
 * Шапка публичной страницы: Header с гамбургером + полноэкранное меню.
 * Инкапсулирует состояние меню — страница просто рендерит <PageHeader />.
 */
export function PageHeader() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <Header onMenuToggle={() => setIsOpen((prev) => !prev)} />
      <HamburgerMenu isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  );
}
