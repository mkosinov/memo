/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома, как фон главной (#685) */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  ContentPage,
  ExternalLink,
  PageTitle,
  PhotoGrid,
  PrimaryLink,
  SectionTitle,
} from "@/app/ui/content/ContentPage";
import { ContactUsChannels } from "@/app/ui/ContactUsChannels";
import {
  STUDIOS,
  studioBySlug,
  studioScheduleHref,
  type Studio,
} from "@/app/content/studios";

/** Страница одной студии (#731): /locations/<slug>, содержимое — статичное,
 *  перенесено с прежнего сайта на Tilda. */
const SCHEDULE_LABEL = "Открыть расписание в этой студии";
const ADDRESS_TITLE = "Ждём вас:";

export function generateStaticParams() {
  return STUDIOS.map((studio) => ({ slug: studio.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const studio = studioBySlug(params.slug);
  return { title: `${studio?.title ?? "Студия"} — Цветные Горы` };
}

export default function StudioPage({ params }: { params: { slug: string } }) {
  const studio = studioBySlug(params.slug);
  if (!studio) notFound();
  return (
    <ContentPage>
      <img
        src={studio.photos[0]}
        alt={studio.title}
        className="aspect-[3/2] w-full rounded-card object-cover"
      />
      <PageTitle className="mt-4">{studio.title}</PageTitle>
      <p className="mt-2 text-sm text-[#555555]">{studio.tags}</p>
      {studio.note && (
        <p className="mt-1 text-sm font-bold text-[#1a1a1a]">{studio.note}</p>
      )}

      {studio.paragraphs.map((paragraph) => (
        <p key={paragraph} className="mt-4 text-base leading-relaxed text-[#555555]">
          {paragraph}
        </p>
      ))}

      <PrimaryLink href={studioScheduleHref(studio.slug)} className="mt-6">
        {SCHEDULE_LABEL}
      </PrimaryLink>

      <SectionTitle className="mt-10">{ADDRESS_TITLE}</SectionTitle>
      <address className="mt-2 text-base leading-relaxed not-italic text-[#555555]">
        <StudioAddress studio={studio} />
      </address>
      <div className="mt-4">
        <ContactUsChannels />
      </div>

      <SectionTitle className="mt-10">{studio.galleryTitle}</SectionTitle>
      {/* Обложка уже показана в начале страницы — в сетке остальные фотографии. */}
      <PhotoGrid className="mt-4" photos={studio.photos.slice(1)} alt={studio.title} />
    </ContentPage>
  );
}

/** Адрес строками; последняя строка открывает карту в новой вкладке — как на
 *  прежнем сайте. */
function StudioAddress({ studio }: { studio: Studio }) {
  const lines = studio.address;
  return (
    <>
      {lines.slice(0, -1).map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
      <ExternalLink href={studio.mapUrl} className="inline underline-offset-2">
        {lines[lines.length - 1]}
      </ExternalLink>
    </>
  );
}
