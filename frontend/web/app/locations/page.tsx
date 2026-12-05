/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома, как фон главной (#685) */
import type { Metadata } from "next";
import Link from "next/link";
import {
  ContentPage,
  CONTENT_LINK_CLASSES,
  PageTitle,
} from "@/app/ui/content/ContentPage";
import {
  STUDIOS,
  studioPageHref,
  studioScheduleHref,
} from "@/app/content/studios";

export const metadata: Metadata = {
  title: "Студии — Цветные Горы",
  description: "Арт-студии Цветные Горы в Красной Поляне: адреса, фото и расписание мастер-классов",
};

/** Список студий (#731): тексты — блок «Арт-студии» прежней главной. */
export default function LocationsPage() {
  return (
    <ContentPage>
      <PageTitle>Студии</PageTitle>
      <ul className="mt-4 space-y-4">
        {STUDIOS.map((studio) => (
          <li
            key={studio.slug}
            className="overflow-hidden rounded-card bg-white shadow-site-card"
            data-testid="studio-card"
          >
            <Link href={studioPageHref(studio.slug)} aria-label={studio.shortName}>
              <img
                src={studio.photos[0]}
                alt=""
                className="aspect-[3/2] w-full object-cover"
              />
            </Link>
            <div className="p-4">
              <p className="text-xs uppercase tracking-wide text-[#888888]">
                {studio.resort}
              </p>
              <h2
                className="mt-1 text-lg font-bold text-[#1a1a1a]"
                style={{ fontFamily: "var(--font-playfair)" }}
              >
                {studio.shortName}
              </h2>
              <p className="mt-1 text-sm text-[#555555]">{studio.cardAddress}</p>
              <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
                <Link href={studioPageHref(studio.slug)} className={CONTENT_LINK_CLASSES}>
                  Подробнее о студии
                </Link>
                <Link href={studioScheduleHref(studio.slug)} className={CONTENT_LINK_CLASSES}>
                  Расписание и запись
                </Link>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </ContentPage>
  );
}
