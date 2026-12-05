/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома, как фон главной (#685) */
import type { Metadata } from "next";
import Link from "next/link";
import {
  BodyText,
  ContentPage,
  CONTENT_LINK_CLASSES,
  PageTitle,
  PrimaryLink,
  SectionTitle,
} from "@/app/ui/content/ContentPage";
import {
  SCHEDULE_HREF,
  SERVICE_GROUPS,
  type MasterClass,
} from "@/app/content/services";
import { CONTACT_CHANNELS } from "@/app/lib/contacts";

export const metadata: Metadata = {
  title: "Мастер-классы по живописи и керамике — Цветные Горы",
  description: "Цветные Горы: мастер-классы по живописи и керамике для взрослых и детей",
};

const PHONE_HREF = CONTACT_CHANNELS.find((channel) => channel.type === "phone")?.href;

/** Страница «Услуги» (#731): группы мастер-классов разделами, цены записаны
 *  прямо в коде. */
export default function ServicesPage() {
  return (
    <ContentPage>
      <PageTitle>Услуги</PageTitle>

      {/* Переход к разделу страницы */}
      <ul className="mt-4 flex flex-wrap gap-2">
        {SERVICE_GROUPS.map((group) => (
          <li key={group.id}>
            <a
              href={`#${group.id}`}
              className="inline-block rounded-full border border-[#E0E0E1] px-3 py-1.5 text-sm whitespace-nowrap text-[#555555] transition hover:border-[#004D56] hover:text-[#004D56]"
            >
              {group.title}
            </a>
          </li>
        ))}
      </ul>

      {SERVICE_GROUPS.map((group) => (
        <section key={group.id} id={group.id} className="mt-8 scroll-mt-20">
          <SectionTitle>{group.title}</SectionTitle>
          <ul className="mt-4 space-y-4">
            {group.items.map((item) => (
              <MasterClassCard key={item.title} item={item} />
            ))}
          </ul>
        </section>
      ))}

      <div className="mt-8">
        <PrimaryLink href={SCHEDULE_HREF}>Расписание и запись</PrimaryLink>
      </div>
    </ContentPage>
  );
}

function MasterClassCard({ item }: { item: MasterClass }) {
  return (
    <li
      className="overflow-hidden rounded-card bg-white shadow-site-card"
      data-testid="master-class-card"
    >
      <img
        src={item.image}
        alt={item.title}
        loading="lazy"
        decoding="async"
        className="aspect-[3/2] w-full object-cover"
      />
      <div className="p-4">
        <h3 className="text-lg font-bold text-[#1a1a1a]">{item.title}</h3>
        {item.paragraphs.map((paragraph) => (
          <BodyText key={paragraph}>{paragraph}</BodyText>
        ))}
        <ul className="mt-3 space-y-1 text-sm leading-relaxed text-[#555555]">
          {item.specs.map((spec) => (
            <li key={spec}>{spec}</li>
          ))}
        </ul>
        <div className="mt-3 space-y-1 text-sm" data-testid="master-class-prices">
          {item.prices.map((price) => (
            <p
              key={price}
              className={price.includes("руб.") ? "font-semibold text-[#1a1a1a]" : "text-[#555555]"}
            >
              {price}
            </p>
          ))}
        </div>
        {item.note && <p className="mt-2 text-sm text-[#888888]">{item.note}</p>}
        {item.action && (
          <div className="mt-3">
            {item.action.kind === "schedule" ? (
              <Link href={SCHEDULE_HREF} className={CONTENT_LINK_CLASSES}>
                {item.action.label}
              </Link>
            ) : (
              <a href={PHONE_HREF} className={CONTENT_LINK_CLASSES}>
                {item.action.label}
              </a>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
