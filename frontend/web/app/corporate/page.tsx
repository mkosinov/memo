/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома, как фон главной (#685) */
import type { Metadata } from "next";
import {
  BodyText,
  ContentPage,
  ExternalLink,
  PageTitle,
  PhotoGrid,
  SectionTitle,
} from "@/app/ui/content/ContentPage";
import { ContactUsButton } from "@/app/ui/ContactUsButton";
import {
  CORPORATE_PHOTOS,
  CORPORATE_PRESENTATION,
  CORPORATE_REQUEST_TITLE,
  CORPORATE_TEXT,
  CORPORATE_TITLE,
} from "@/app/content/corporate";

export const metadata: Metadata = {
  title: "Корпоративные мероприятия — Цветные Горы",
  description: "Корпоративные мастер-классы и тимбилдинг Цветные Горы для групп от 10 человек",
};

/** Страница «Корпоративы» (#731): заявка — через «Связаться с нами», формы нет. */
export default function CorporatePage() {
  return (
    <ContentPage>
      <PageTitle>{CORPORATE_TITLE}</PageTitle>
      <BodyText>{CORPORATE_TEXT}</BodyText>

      <PhotoGrid
        className="mt-6"
        photos={CORPORATE_PHOTOS}
        alt={CORPORATE_TITLE}
        gridClassName="grid-cols-2"
        tileClassName="aspect-[3/2]"
      />

      <section
        className="mt-8 rounded-card border border-[#E0E0E1] bg-white p-4"
        aria-label={CORPORATE_REQUEST_TITLE}
      >
        <SectionTitle>{CORPORATE_REQUEST_TITLE}</SectionTitle>
        {/* Ряд переносится: раскрытый блок «Связаться» занимает целую строку под кнопкой. */}
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
          <ContactUsButton />
          <ExternalLink href={CORPORATE_PRESENTATION.href}>
            {CORPORATE_PRESENTATION.label}
          </ExternalLink>
        </div>
      </section>
    </ContentPage>
  );
}
