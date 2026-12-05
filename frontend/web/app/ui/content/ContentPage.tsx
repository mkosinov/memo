/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома
   (#685: тот же способ, что фон главной); next/image в сайте не используется */
import type { ReactNode } from "react";
import Link from "next/link";
import { PageHeader } from "../PageHeader";
import { PRIMARY_BUTTON_CLASSES } from "../primary-button";

/**
 * Оболочка и общие элементы статичных страниц с содержанием (#731): шапка
 * сайта и колонка содержимого по центру. Тексты и адреса фото страницы
 * берут из модулей app/content.
 */

const DISPLAY_FONT = { fontFamily: "var(--font-playfair)" } as const;

/** Ссылка-кнопка внутри текста. */
export const CONTENT_LINK_CLASSES =
  "text-sm font-medium text-[#004D56] underline underline-offset-2 transition hover:opacity-80";

export function ContentPage({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader />
      <div className="mx-auto w-full max-w-3xl px-4 pb-12 pt-2">{children}</div>
    </main>
  );
}

export function PageTitle({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <h1
      className={`text-2xl font-bold leading-snug text-[#1a1a1a] ${className}`}
      style={DISPLAY_FONT}
    >
      {children}
    </h1>
  );
}

export function SectionTitle({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <h2
      className={`text-lg font-bold leading-snug text-[#1a1a1a] ${className}`}
      style={DISPLAY_FONT}
    >
      {children}
    </h2>
  );
}

/** Абзац основного текста. */
export function BodyText({ children }: { children: ReactNode }) {
  return <p className="mt-4 text-base leading-relaxed text-[#555555]">{children}</p>;
}

/** Основное действие страницы — как главная кнопка сайта. */
export function PrimaryLink({
  href,
  className = "",
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={`inline-block ${PRIMARY_BUTTON_CLASSES} ${className}`}>
      {children}
    </Link>
  );
}

/** Ссылка в новой вкладке — с объявлением об этом для скринридера (как в
 *  блоках «Связаться», #648). */
export function ExternalLink({
  href,
  className = "",
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`${CONTENT_LINK_CLASSES} ${className}`}
    >
      {children}
      <span className="sr-only">(откроется в новой вкладке)</span>
    </a>
  );
}

/** Сетка фотографий с одинаковыми плитками. */
export function PhotoGrid({
  photos,
  alt,
  className = "",
  tileClassName = "aspect-[4/3]",
  gridClassName = "grid-cols-2 sm:grid-cols-3",
}: {
  photos: readonly string[];
  /** Описание для скринридера: «<alt>, фото N». */
  alt: string;
  className?: string;
  tileClassName?: string;
  gridClassName?: string;
}) {
  return (
    <ul className={`grid gap-2 ${gridClassName} ${className}`}>
      {photos.map((src, index) => (
        <li key={src}>
          <img
            src={src}
            alt={`${alt}, фото ${index + 1}`}
            loading="lazy"
            decoding="async"
            className={`w-full rounded-xl object-cover ${tileClassName}`}
          />
        </li>
      ))}
    </ul>
  );
}
