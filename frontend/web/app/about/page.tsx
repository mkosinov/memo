/* eslint-disable @next/next/no-img-element -- статичные фото с медиа-тома, как фон главной (#685) */
import type { Metadata } from "next";
import { BodyText, ContentPage, ExternalLink, PageTitle, SectionTitle } from "@/app/ui/content/ContentPage";
import {
  FOUNDERS_QUOTE,
  FOUNDERS_QUOTE_AUTHOR,
  HISTORY,
  HISTORY_TITLE,
  TEAM,
  type TeamMember,
} from "@/app/content/about";

export const metadata: Metadata = {
  title: "О нас — Цветные Горы",
  description: "История проекта Цветные Горы и наша команда",
};

/** Страница «О нас» (#731): история проекта, цитата основателей и команда. */
export default function AboutPage() {
  return (
    <ContentPage>
      <PageTitle>О нас</PageTitle>
      <SectionTitle className="mt-6">{HISTORY_TITLE}</SectionTitle>
      {HISTORY.map((paragraph) => (
        <BodyText key={paragraph}>{paragraph}</BodyText>
      ))}

      <blockquote className="mt-6 border-l-2 border-[#C49A2E] pl-4">
        <p className="text-base italic leading-relaxed text-[#1a1a1a]">{FOUNDERS_QUOTE}</p>
        <footer className="mt-2 text-sm text-[#555555]">{FOUNDERS_QUOTE_AUTHOR}</footer>
      </blockquote>

      <ul className="mt-8 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-5">
        {TEAM.map((member) => (
          <TeamCard key={member.name} member={member} />
        ))}
      </ul>
    </ContentPage>
  );
}

function TeamCard({ member }: { member: TeamMember }) {
  return (
    <li className="text-center" data-testid="team-member">
      <img
        src={member.photo}
        alt={member.name}
        loading="lazy"
        decoding="async"
        className="mx-auto aspect-square w-24 rounded-full object-cover"
      />
      <p className="mt-2 text-sm leading-snug font-medium text-[#1a1a1a]">{member.name}</p>
      <p className="mt-0.5 text-sm leading-snug text-[#555555]">{member.role}</p>
      {member.profile && (
        <ExternalLink href={member.profile.href} className="mt-1 inline-block text-sm">
          {member.profile.label}
        </ExternalLink>
      )}
    </li>
  );
}
