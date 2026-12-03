# План #648 — «Связаться»: общий компонент web — кнопка с иконками 4 каналов на экране входа, в меню, подложка кнопки меню

Спека: `docs/specs/2026-12-03-web-contact-button-648-design.md` (ревизия 5 — коммитится вместе с планом). Поведенческая дельта — в спеке, сценарии — в её разделе «User Scenarios». Закрывается PR реализации.

Правки по отчёту план-ревьюера (03.12, второй прогон — первый оборвался по вине модели) внесены: матрица `href` в unit-тесте компонента закреплена литералами (было сравнение с самим модулем данных); механика раскрываемого блока перенесена в спеку (ревизия 5); вид утверждён владельцем вживую на стенде 2026-12-03 (строка об этом — в DoD последней задачи). Отклонено одно замечание — «спеки экрана входа нет в репозитории»: скрипт панели сознательно удаляет чужие спеки из служебного клона, файл есть в main.

Правки после живого просмотра владельца на стенде и сверки с `main` на 12b4329a (03.12): WhatsApp исключён — иконка, данные, тесты; порядок каналов Max → Telegram → телефон → почта; строки с видным номером телефона нет. За время дизайна в `main` слились #652 (полный web e2e идёт джобой CI `web-e2e-tests` — ручной полный прогон из плана убран) и #700 (шапка потока записи, #697: то же меню открывается кнопкой «Меню» из шапки панелей записи — блок контактов появляется и там, проверка добавлена в US-4). По слову владельца на стенде добавлена Task 5: кнопка меню не видна на фоне фотографии главной — подложка в цвет фона.

Повторный прогон план-ревьюера по этому плану (03.12, 341 с, сверка с `main` 12b4329a): вердикт — план верен спеке и реализуем. Принято: тест меню закреплял матрицу `href` третий раз (по спеке — ровно два места: тест компонента и e2e меню) — в тесте меню оставлены количество и подписи; лишнее утверждение про `rel` у телефона и почты (спека требует только отсутствие `target`) — убрано. Отклонено: «задаче 3 ближе уровень large» — по канону large это смена архитектуры, новая подсистема или ломающее изменение; здесь замена компонента в существующем экране, разбивка на 4 шага есть, код готов для копирования со стенда. Пробный прогон кода плана на стенде (03.12): 109 из 109 юнит-тестов и 8 из 8 браузерных проверок меню и подложки зелёные; он же поймал 3 ошибки, пропущенные первым прогоном ревьюера (поиск по роли у голого элемента, несуществующий в репозитории модуль Playwright, отступ теста внутри `test.describe`).

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

## Goal

Посетитель клиентского сайта в любой трудной ситуации может связаться со студией: на экране входа (кабинет и форма записи) кнопка «Связаться с нами» раскрывает строку из 4 иконок каналов (Max, Telegram, телефон, почта) с подписями; тот же блок стоит в меню гамбургера — на всех страницах и в шапке панелей записи; кнопка меню видна на любом фоне.

## Architecture

```mermaid
flowchart TD
    D["lib/contacts.ts — список CONTACT_CHANNELS: 4 канала"] --> C["ContactUsChannels — блок «Всегда на связи:»: строка иконок с подписями"]
    I["contact-icons — знаки каналов: 3 контура в коде и файл знака Max"] --> C
    C --> B["ContactUsButton — кнопка «Связаться с нами», раскрывает блок под собой"]
    B --> A["AuthScreen — нижняя полоса экрана входа: кабинет и форма записи"]
    C --> M["HamburgerMenu — блок под пунктами меню: все страницы и шапка панелей записи"]
    H["Header — кнопка меню на светлой подложке"] --> M
    A -.-> S["Спека экрана входа №593 — ревизия 10"]
```

Новых слоёв, эндпоинтов и зависимостей нет: данные — один список в коде, два компонента без пропсов-заглушек, два места применения, одна правка вида существующей кнопки меню.

## Tech Stack

TypeScript, React 18 (`useId`), Next.js 14 (web, статический экспорт), Tailwind (`sr-only`). Тесты: vitest + Testing Library (юнит), Playwright (web e2e: точечные повторы — `frontend/web/scripts/test-e2e.sh`; полный набор — джоба CI `web-e2e-tests` на каждом PR, #652).

## Карта покрытия (спека → задачи)

| Место спеки | Задача |
|---|---|
| Данные — список 4 каналов; иконки; `ContactUsChannels` | Task 1 |
| `ContactUsButton` | Task 2 |
| Экран входа на новом компоненте, удаление `AuthContactChannels`, сценарии US-1 и US-3 | Task 3 |
| Блок в меню (в т. ч. меню из шапки панелей записи), сценарии US-2 и US-4 | Task 4 |
| Кнопка меню в шапке сайта — подложка | Task 5 |
| Спека №593 → ревизия 10, сквозная проверка | Task 6 |

## Решения плана (приняты при написании, поведение спеки не меняют)

1. **Кнопка и блок — соседи в одной полосе** (зафиксировано в спеке, разделы «Кнопка» и «Экран входа»). `ContactUsButton` рендерит кнопку и блок фрагментом, поэтому нижняя полоса `AuthScreen` становится `flex-wrap`, а блок занимает целую строку (`basis-full`). Отступ блока от полосы — межстрочный промежуток полосы 12 px (`gap-y-3`).
2. **Оформление блока на экране входа** — как у действующего блока контактов (спека: «оформлен как действующий блок»): `rounded-lg border border-[#E0E0E1] bg-[#F5F5F4] p-4`; сам `ContactUsChannels` оформления контейнера не несёт — в меню он стоит под разделителем.
3. **Конверт lucide — контурный** среди заливных знаков; вид утверждён владельцем на стенде 03.12, тесты его не закрепляют.
4. **Матрица `href` в e2e закреплена один раз** — в `contact-channels.spec.ts`; зеркальные константы из `booking-callcheck.spec.ts` удаляются, US-4 проверяет количество, имена и атрибуты открытия.
5. **Код GREEN — тот, что владелец смотрел на стенде (03.12).** Значения, порядок, вид блока и подложка кнопки меню утверждены владельцем на стенде 03.12; блоки кода в задачах 1, 2, 4 (блок меню) и 5 — дословно файлы предпросмотра со стенда.
6. **Меню из шапки панели записи** (#697, слияние #700): то же меню рисуется тем же компонентом через портал в `document.body` — блок контактов оказывается и там без дополнительных правок; проверка — 2 строки в существующем US-4 (`booking-callcheck.spec.ts`), отдельной e2e-спеки нет.

---

## Task 1: Данные, иконки и `ContactUsChannels` — блок «Всегда на связи:»

### Classification: standard

Файлы задачи (ровно 6): `frontend/web/app/lib/contacts.ts` (изменить), `frontend/web/app/lib/__tests__/contacts.test.ts` (переписать), `frontend/web/app/ui/contact-icons.tsx` (создать), `frontend/web/public/images/contact-max.svg` (создать — скачать), `frontend/web/app/ui/ContactUsChannels.tsx` (создать), `frontend/web/app/ui/__tests__/ContactUsChannels.test.tsx` (создать).

Последовательность без красных промежутков: эта задача добавляет новый список **рядом** с 4 действующими константами (их потребитель — старый `AuthContactChannels`); старые константы удаляются в Task 3 вместе со старым компонентом. После каждой задачи дерево зелёное.

**Шаг 1. RED — тест данных.** `frontend/web/app/lib/__tests__/contacts.test.ts` целиком:

```ts

import { describe, it, expect } from "vitest";
import { CONTACT_CHANNELS } from "../contacts";

describe("studio contact channels (#648 «Связаться с нами»)", () => {
  it("lists the four channels in their display order, one per type", () => {
    const types = CONTACT_CHANNELS.map((channel) => channel.type);
    expect(types).toEqual(["max", "telegram", "phone", "email"]);
    expect(new Set(types).size).toBe(types.length);
  });

  it("gives every channel a link of its own kind", () => {
    for (const channel of CONTACT_CHANNELS) {
      const scheme =
        channel.type === "phone" ? "tel:" : channel.type === "email" ? "mailto:" : "https://";
      expect(channel.href.startsWith(scheme)).toBe(true);
    }
  });
});
```

**Шаг 2. RED — тест компонента.** `frontend/web/app/ui/__tests__/ContactUsChannels.test.tsx`:

```tsx

import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ContactUsChannels } from "../ContactUsChannels";

const CAPTIONS = ["Max", "Telegram", "Телефон", "Почта"] as const;
const NEW_TAB = ["Max", "Telegram"];

describe("ContactUsChannels — the «Всегда на связи:» block (#648)", () => {
  it("is a group named after its heading", () => {
    render(<ContactUsChannels />);
    expect(screen.getByRole("group", { name: "Всегда на связи:" })).toBeInTheDocument();
  });

  it("renders four links in the list order with the exact channel hrefs", () => {
    render(<ContactUsChannels />);
    const group = screen.getByRole("group", { name: "Всегда на связи:" });
    // Literal values — an independent pin, not a comparison with the data module.
    expect(within(group).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
      "https://t.me/colourmountains",
      "tel:+79996300900",
      "mailto:info@colourmountains.ru",
    ]);
  });

  it("opens phone and email in the same tab", () => {
    render(<ContactUsChannels />);
    for (const caption of ["Телефон", "Почта"]) {
      const link = screen.getByRole("link", { name: caption });
      expect(link).not.toHaveAttribute("target");
    }
  });

  it("opens the two messengers in a new tab, safely", () => {
    render(<ContactUsChannels />);
    for (const caption of NEW_TAB) {
      const link = screen.getByRole("link", { name: new RegExp(`^${caption}`) });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("names every link by its visible caption; the new-tab warning is screen-reader-only", () => {
    render(<ContactUsChannels />);
    for (const caption of CAPTIONS) {
      const link = screen.getByRole("link", { name: new RegExp(`^${caption}`) });
      // The visible caption is real text, not the hidden helper…
      expect(within(link).getByText(caption)).not.toHaveClass("sr-only");
    }
    // …and the warning exists exactly on the two new-tab links.
    const warnings = screen.getAllByText(/откроется в новой вкладке/);
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) expect(warning).toHaveClass("sr-only");
  });

  it("icons: the Max mark is an image file, the other three are hidden inline SVG", () => {
    const { container } = render(<ContactUsChannels />);
    const mark = container.querySelector('img[src="/images/contact-max.svg"]');
    expect(mark).toHaveAttribute("alt", "");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(3);
  });
});
```

- [ ] Прогон RED (в `frontend/web`): `pnpm exec vitest run app/lib/__tests__/contacts.test.ts app/ui/__tests__/ContactUsChannels.test.tsx` — оба файла падают: списка `CONTACT_CHANNELS` ещё нет, модуль `../ContactUsChannels` не найден.

**Шаг 3. GREEN — данные.** `frontend/web/app/lib/contacts.ts`: докстринг файла заменить на приведённый ниже, после него добавить типы и список; 4 действующие константы (`CONTACT_PHONE_PRETTY`, `CONTACT_PHONE_TEL`, `CONTACT_MAX_URL`, `CONTACT_TELEGRAM_URL`) остаются ниже без изменений до Task 3:

```ts
/**
 * Studio contact channels for the «Связаться с нами» components (#648).
 *
 * The single source of the channels is a code constant: the list does not
 * depend on the server and stays visible when it is down. Moving the
 * contacts to the admin app is #692 — only this module changes then.
 */

export type ContactChannelType = "max" | "telegram" | "phone" | "email";

export interface ContactChannel {
  type: ContactChannelType;
  href: string;
}

export const CONTACT_CHANNELS: readonly ContactChannel[] = [
  {
    type: "max",
    href: "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
  },
  { type: "telegram", href: "https://t.me/colourmountains" },
  { type: "phone", href: "tel:+79996300900" },
  { type: "email", href: "mailto:info@colourmountains.ru" },
];
```

**Шаг 4. Файл знака Max.** Из корня репозитория:

```bash
curl -fsSL -A "Mozilla/5.0" https://max.ru/favicon.svg -o frontend/web/public/images/contact-max.svg
head -c 4 frontend/web/public/images/contact-max.svg; echo; wc -c < frontend/web/public/images/contact-max.svg
```

Ожидаемый вывод: `<svg` и `72862`. Файл кладётся как есть, без обработки. Если скачивание не удалось или контроль не совпал (сайт обновил знак) — остановиться и доложить менеджеру; подменять файл растром или перерисовкой нельзя.

**Шаг 5. Знаки каналов.** `frontend/web/app/ui/contact-icons.tsx`:

```tsx
import type { ContactChannelType } from "@/app/lib/contacts";

const TILE = "flex h-11 w-11 items-center justify-center rounded-full text-white";
const GLYPH = "h-6 w-6";

/** The handset of the call-number button (AuthCallScreen) — the same filled outline. */
function PhoneGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={GLYPH}>
      <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z" />
    </svg>
  );
}

/** lucide `mail` v0.468.0 (ISC) — the envelope, stroked. */
function MailGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={GLYPH}
    >
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

/** Simple Icons `telegram` (CC0) — the glyph is copied here at authoring time; no CDN at runtime. */
function TelegramGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={GLYPH}>
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

/** A channel mark (#648): a round brand-colored tile with a white glyph. The
 *  official Max mark is a vendored vector file — it is the tile by itself. */
export function ContactChannelIcon({ type }: { type: ContactChannelType }) {
  switch (type) {
    case "phone":
      return (
        <span className={`${TILE} bg-[#004D56]`}>
          <PhoneGlyph />
        </span>
      );
    case "max":
      return (
        // eslint-disable-next-line @next/next/no-img-element -- a vendored vector mark (#648): next/image adds nothing to an SVG file
        <img
          src="/images/contact-max.svg"
          alt=""
          aria-hidden="true"
          width={44}
          height={44}
          className="h-11 w-11"
        />
      );
    case "telegram":
      return (
        <span className={`${TILE} bg-[#229ED9]`}>
          <TelegramGlyph />
        </span>
      );
    case "email":
      return (
        <span className={`${TILE} bg-[#004D56]`}>
          <MailGlyph />
        </span>
      );
  }
}
```

**Шаг 6. Компонент.** `frontend/web/app/ui/ContactUsChannels.tsx`:

```tsx
"use client";

import { useId } from "react";
import { CONTACT_CHANNELS, type ContactChannelType } from "@/app/lib/contacts";
import { ContactChannelIcon } from "./contact-icons";

const CAPTIONS: Record<ContactChannelType, string> = {
  phone: "Телефон",
  max: "Max",
  telegram: "Telegram",
  email: "Почта",
};

/** Channels whose link leaves for another app or site — opened in a new tab. */
const NEW_TAB: Partial<Record<ContactChannelType, true>> = {
  max: true,
  telegram: true,
};

/** The «Всегда на связи:» block (#648): a row of channel icons with captions.
 *  The accessible name of every link is its visible caption (WCAG 2.5.3);
 *  a new-tab link adds a screen-reader-only warning. */
export function ContactUsChannels() {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} className="space-y-3">
      <p id={headingId} className="text-sm font-medium text-[#1a1a1a]">
        Всегда на связи:
      </p>
      <ul className="flex flex-wrap items-start gap-3">
        {CONTACT_CHANNELS.map((channel) => (
          <li key={channel.type}>
            <a
              href={channel.href}
              {...(NEW_TAB[channel.type] ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className="flex flex-col items-center gap-1 text-xs text-[#555555] transition hover:text-[#004D56]"
            >
              <ContactChannelIcon type={channel.type} />
              <span>
                {CAPTIONS[channel.type]}
                {NEW_TAB[channel.type] && (
                  <span className="sr-only"> (откроется в новой вкладке)</span>
                )}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default ContactUsChannels;
```

- [ ] Прогон GREEN (в `frontend/web`): `pnpm exec vitest run app/lib/__tests__/contacts.test.ts app/ui/__tests__/ContactUsChannels.test.tsx` — 2 файла, 8 тестов зелёные.
- [ ] `pnpm run type-check` — без вывода; `pnpm run lint` — без новых предупреждений.
- [ ] Коммит.

### Dispatch:

1. Тесты RED, данные, знак Max, знаки, компонент — @frontend-coder — шаги 1–6; прогон GREEN: 8 тестов зелёные; `pnpm run type-check` и `pnpm run lint` в `frontend/web` чистые; контроль файла знака (`<svg`, 72 862 байта) пройден.
2. Независимая проверка — @tester — та же команда vitest: 8 из 8 зелёные; `ls -la frontend/web/public/images/contact-max.svg` показывает файл.

### Required Docs

- `docs/specs/2026-12-03-web-contact-button-648-design.md` — разделы «Данные», «Строка иконок», «Иконки» (таблица каналов, правило доступного имени, источники знаков).
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`.

### DoD

- Юнит-тесты данных и `ContactUsChannels` — RED-GREEN-REFACTOR: 8 тестов зелёные.
- Файл `frontend/web/public/images/contact-max.svg` — официальный знак, скачан без изменений.
- Типы и линт чистые.

---

## Task 2: `ContactUsButton` — кнопка «Связаться с нами»

### Classification: small

### Required Docs

- Спека #648 — раздел «Кнопка» (фокус остаётся на кнопке, `aria-controls` только в раскрытом состоянии, закрытие — только кнопкой).
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`.

Файлы (2): `frontend/web/app/ui/ContactUsButton.tsx` (создать), `frontend/web/app/ui/__tests__/ContactUsButton.test.tsx` (создать).

**Шаг 1. RED.** `frontend/web/app/ui/__tests__/ContactUsButton.test.tsx`:

```tsx
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ContactUsButton } from "../ContactUsButton";

describe("ContactUsButton — the «Связаться с нами» disclosure (#648)", () => {
  it("starts collapsed: trigger text, aria-expanded=false, no block, no aria-controls", () => {
    render(<ContactUsButton />);
    const trigger = screen.getByTestId("contact-toggle");
    expect(trigger).toHaveTextContent("Связаться с нами");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-controls");
    expect(screen.queryByTestId("contact-channels")).not.toBeInTheDocument();
  });

  it("a click reveals the block wired to the trigger; focus stays on the trigger", () => {
    render(<ContactUsButton />);
    const trigger = screen.getByTestId("contact-toggle");
    trigger.focus();
    fireEvent.click(trigger);
    const block = screen.getByTestId("contact-channels");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", block.id);
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("group", { name: "Всегда на связи:" })).toBeInTheDocument();
  });

  it("a second click collapses the block", () => {
    render(<ContactUsButton />);
    fireEvent.click(screen.getByTestId("contact-toggle"));
    fireEvent.click(screen.getByTestId("contact-toggle"));
    expect(screen.queryByTestId("contact-channels")).not.toBeInTheDocument();
    expect(screen.getByTestId("contact-toggle")).toHaveAttribute("aria-expanded", "false");
  });

  it("applies the layout className to the trigger", () => {
    render(<ContactUsButton className="ml-auto" />);
    expect(screen.getByTestId("contact-toggle")).toHaveClass("ml-auto");
  });
});
```

- [ ] `pnpm exec vitest run app/ui/__tests__/ContactUsButton.test.tsx` — падает: модуль не найден.

**Шаг 2. GREEN.** `frontend/web/app/ui/ContactUsButton.tsx`:

```tsx
"use client";

import { useId, useState } from "react";
import { ContactUsChannels } from "./ContactUsChannels";

export interface ContactUsButtonProps {
  /** Layout of the trigger inside the caller's row (the auth screen passes `ml-auto`). */
  className?: string;
}

/** The «Связаться с нами» disclosure (#648): the trigger and, when open, the
 *  contact block. The two are siblings, so the caller's row must wrap
 *  (`flex-wrap`) — the block takes a full line under the row. Inline
 *  non-modal disclosure: focus stays on the button, only the button closes
 *  it. `aria-controls` is set while open — collapsed, the block is not in
 *  the DOM and a dangling reference would be an accessibility error. */
export function ContactUsButton({ className }: ContactUsButtonProps) {
  const [open, setOpen] = useState(false);
  const blockId = useId();
  return (
    <>
      <button
        type="button"
        data-testid="contact-toggle"
        aria-expanded={open}
        aria-controls={open ? blockId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className={`text-sm text-[#004D56] underline underline-offset-2 transition hover:opacity-80${
          className ? ` ${className}` : ""
        }`}
      >
        Связаться с нами
      </button>
      {open && (
        <div
          id={blockId}
          data-testid="contact-channels"
          className="w-full basis-full rounded-lg border border-[#E0E0E1] bg-[#F5F5F4] p-4"
        >
          <ContactUsChannels />
        </div>
      )}
    </>
  );
}

export default ContactUsButton;
```

- [ ] `pnpm exec vitest run app/ui/__tests__/ContactUsButton.test.tsx` — 4 теста зелёные; `pnpm run type-check` — без вывода; `pnpm run lint` — без новых предупреждений.
- [ ] Коммит.

### DoD

- Юнит-тесты `ContactUsButton` — RED-GREEN-REFACTOR: 4 теста зелёные; типы и линт чистые.

---

## Task 3: Экран входа на `ContactUsButton`, удаление старого блока, тесты под новый контракт

### Classification: standard

Файлы задачи (ровно 9): `frontend/web/e2e/booking-callcheck.spec.ts` (изменить), `frontend/web/e2e/cabinet-callcheck.spec.ts` (изменить), `frontend/web/app/ui/AuthScreen.tsx` (изменить), `frontend/web/app/ui/AuthContactChannels.tsx` (удалить), `frontend/web/app/ui/__tests__/AuthContactChannels.test.tsx` (удалить), `frontend/web/app/lib/contacts.ts` (изменить — удалить 4 старые константы), `frontend/web/app/ui/__tests__/AuthScreen.test.tsx` (изменить), `frontend/web/app/ui/__tests__/BookingOverlay.test.tsx` (изменить), `frontend/web/app/__tests__/cabinet.test.tsx` (изменить).

**A. E2E — сначала красные.**

`booking-callcheck.spec.ts`: блок зеркальных констант (`CONTACT_PHONE_PRETTY` … `CONTACT_TELEGRAM_URL` вместе с комментарием о зеркалировании) удалить; в шапке файла описание US-4 заменить на «US-4 «Связаться» (#648): the toggle opens the contact block — four channel icons named by their captions, NO prefilled booking-request text and NO copy button»; сам тест US-4 заменить целиком (тест стоит внутри `test.describe` «#593 booking callcheck (dev transport)», последним; блок ниже дан уже с отступом этого блока):

```ts

  test('US-4: «Связаться с нами» — the contact block: four channel icons, no request text, no copy', async ({
    page,
  }) => {
    const phone = uniqueTestPhone();
    const activity = await createTomorrowActivity();
    try {
      await page.goto('/');
      await page.getByRole('button', { name: 'Завтра' }).click();
      const card = page.locator(`[data-card-id="${activity.id}"]`);
      await expect(card).toBeVisible();
      const activityTitle = (await card.locator('h3').innerText()).trim();

      await openAuthStep(page, activity.id, phone, 'Тест Связь');

      // The entry point (#648): the «Связаться с нами» toggle.
      const toggle = page.locator('[data-testid="contact-toggle"]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();

      const block = page.locator('[data-testid="contact-channels"]');
      await expect(block).toBeVisible();
      await expect(block.getByRole('group', { name: 'Всегда на связи:' })).toBeVisible();

      // Four channel icons named by their visible captions (the full href
      // matrix is pinned by contact-channels.spec.ts); the messengers open
      // safely in a new tab.
      await expect(block.locator('a')).toHaveCount(4);
      for (const caption of ['Max', 'Telegram', 'Телефон', 'Почта']) {
        await expect(block.getByRole('link', { name: new RegExp(`^${caption}`) })).toBeVisible();
      }
      for (const caption of ['Max', 'Telegram']) {
        await expect(block.getByRole('link', { name: new RegExp(`^${caption}`) })).toHaveAttribute(
          'rel',
          'noopener noreferrer',
        );
      }

      // No copy button and NO prefilled booking-request text — neither the
      // greeting nor the request details leak into the block.
      await expect(block.locator('[data-testid="auth-contact-copy"]')).toHaveCount(0);
      await expect(block).not.toContainText('Хочу записаться');
      await expect(block).not.toContainText(activityTitle);
      await expect(block).not.toContainText(phone);
    } finally {
      cleanupCallcheckData(phone);
      await deleteTestActivity(activity.id);
    }
  });
```

`cabinet-callcheck.spec.ts`, тест US-2: сразу после первого утверждения про таймер (`await expect(page.locator('[data-testid="auth-call-timer"]')).toBeVisible();`) и до имитации звонка вставить:

```ts

      // #648: the bottom bar's «Связаться с нами» — collapsed on arrival,
      // four channel icons when opened, each found by its visible caption.
      const toggle = page.locator('[data-testid="contact-toggle"]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      const contactBlock = page.locator('[data-testid="contact-channels"]');
      await expect(contactBlock).toBeVisible();
      await expect(contactBlock.locator('a')).toHaveCount(4);
      for (const caption of ['Max', 'Telegram', 'Телефон', 'Почта']) {
        await expect(
          contactBlock.getByRole('link', { name: new RegExp(`^${caption}`) }),
        ).toBeVisible();
      }
```

**B. Экран входа.** `frontend/web/app/ui/AuthScreen.tsx`:

- импорт `AuthContactChannels` заменить на `import { ContactUsButton } from "./ContactUsButton";`;
- удалить устаревший докстринг и проп `contactMessage?: string;` из `AuthScreenProps`;
- удалить строку состояния `const [contactOpen, setContactOpen] = useState(false);`;
- нижнюю полосу (от комментария «The bottom bar (rev.9)…» до конца раскрытого блока) заменить на:

```tsx
      {/* The bottom bar (rev.9; #648) — on every view: back to the phone form
          (cabinet, backButton={false}) and the always-available «Связаться
          с нами» disclosure (#593). The bar wraps: the revealed contact block
          is a sibling of the trigger and takes a full line under the row. */}
      <div className="mt-6 pt-6 border-t border-[#E0E0E1] flex flex-wrap items-center gap-x-4 gap-y-3">
        {!backButton && (
          <button
            type="button"
            data-testid="auth-back-to-phone"
            onClick={onBack}
            className="text-sm text-[#555555] hover:text-[#1a1a1a] transition"
          >
            ← Вернуться к вводу телефона
          </button>
        )}
        <ContactUsButton className="ml-auto" />
      </div>
```

Удалить `frontend/web/app/ui/AuthContactChannels.tsx` и `frontend/web/app/ui/__tests__/AuthContactChannels.test.tsx`. В `frontend/web/app/lib/contacts.ts` удалить 4 старые константы (`CONTACT_PHONE_PRETTY`, `CONTACT_PHONE_TEL`, `CONTACT_MAX_URL`, `CONTACT_TELEGRAM_URL`) — после удаления старого компонента потребителей у них нет (контроль: `grep -rn "CONTACT_PHONE\|CONTACT_MAX_URL\|CONTACT_TELEGRAM_URL" frontend/web --include=*.ts --include=*.tsx` без `node_modules` — пусто).

**C. Юнит-наборы.**

`AuthScreen.test.tsx`:

- комментарий над `Harness` (две строки) заменить одной строкой `/** Wires the real useOtpLogin into the screen (the parents' pattern). */` — вторая строка упоминает удаляемый проп и закрывает комментарий, удалять её отдельно нельзя;
- тест «renders the picker from the registry; the contact entry is «Связаться с нами»»: `screen.getByTestId("auth-contact-toggle")` → `screen.getByTestId("contact-toggle")`;
- тест ««Связаться с нами» reveals the contact panel (no prefilled message)» переименовать в ««Связаться с нами» reveals the contact block — four channel icons»; внутри заменить `fireEvent.click(await screen.findByTestId("auth-contact-toggle"));` на `fireEvent.click(await screen.findByTestId("contact-toggle"));`, а строку `expect(await screen.findByTestId("auth-contact-channels")).toBeInTheDocument();` на три строки: `const panel = await screen.findByTestId("contact-channels");`, `expect(panel).toBeInTheDocument();`, `expect(panel.querySelectorAll("a")).toHaveLength(4);`;
- тест «empty registry → … + «Связаться с нами», no method buttons»: `screen.getByTestId("auth-contact-toggle")` → `screen.getByTestId("contact-toggle")`;
- тест «default backButton: the arrow is present, the bar's «← Вернуться к вводу телефона» is not»: `screen.getByTestId("auth-contact-toggle")` → `screen.getByTestId("contact-toggle")`.
- Исчерпывающий список кнопок мёртвого кадра (`["Назад", "Обновить", "Связаться с нами"]`) не меняется — текст кнопки тот же.

`BookingOverlay.test.tsx`: удалить импорт четырёх констант из `"../../lib/contacts"`; тест ««Связаться с нами» reveals the static contact list — three links, no request text, no copy button» заменить на (матрица `href` закреплена в тесте компонента и в e2e меню — здесь только количество и подписи):

```tsx

  it("«Связаться с нами» reveals the contact block — four channel icons, no request text, no copy button", async () => {
    renderOverlay();

    fillContactForm("Иван", "+79991234567");
    increaseTariffSeats("tariff-counter-tariff-adult", 2);
    await clickSubmit();

    fireEvent.click(await screen.findByTestId("contact-toggle"));
    const block = await screen.findByTestId("contact-channels");
    // Four channel icons (#648), each named by its visible caption.
    const links = within(block).getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const caption of ["Max", "Telegram", "Телефон", "Почта"]) {
      expect(
        within(block).getByRole("link", { name: new RegExp(`^${caption}`) }),
      ).toBeInTheDocument();
    }
    // The request details are NOT prefilled into the block (rev.9, #648).
    expect(within(block).queryByText("Тестовое мероприятие")).not.toBeInTheDocument();
    expect(within(block).queryByText("20 мая")).not.toBeInTheDocument();
    expect(within(block).queryByText("+79991234567")).not.toBeInTheDocument();
    expect(within(block).queryByText("Иван")).not.toBeInTheDocument();
    // No copy button — no buttons at all inside the block.
    expect(within(block).queryByRole("button")).not.toBeInTheDocument();
  });
```

`cabinet.test.tsx`: тест ««Связаться с нами» opens the static contacts panel (rev.9: no message, no copying)» заменить на:

```tsx

  it("«Связаться с нами» opens the contact block — four channel icons (no message, no copying)", async () => {
    renderCabinet();
    await screen.findByTestId("cabinet-phone-input");
    typePhone("8 999 123-45-67");
    fireEvent.click(screen.getByTestId("cabinet-phone-submit"));
    await screen.findByTestId("auth-call-screen");

    fireEvent.click(await screen.findByTestId("contact-toggle"));
    const block = await screen.findByTestId("contact-channels");
    // Four channel icons (#648), each named by its visible caption.
    const links = within(block).getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const caption of ["Max", "Telegram", "Телефон", "Почта"]) {
      expect(
        within(block).getByRole("link", { name: new RegExp(`^${caption}`) }),
      ).toBeInTheDocument();
    }
    expect(screen.queryByText(/скопировать/i)).not.toBeInTheDocument();
  });
```

### Dispatch:

1. E2E-спеки — @frontend-coder — пункт A; `pnpm exec tsc --noEmit` в `frontend/web` чистый.
2. Красный прогон — @tester — до правки экрана: `bash scripts/test-e2e.sh e2e/booking-callcheck.spec.ts e2e/cabinet-callcheck.spec.ts` в `frontend/web` — US-4 и US-2 падают на отсутствии `contact-toggle`; вывод прогона — в отчёт задачи.
3. Экран, удаления, юнит-наборы — @frontend-coder — пункты B и C; `pnpm exec vitest run app/ui/__tests__/AuthScreen.test.tsx app/ui/__tests__/BookingOverlay.test.tsx app/__tests__/cabinet.test.tsx` зелёный; `pnpm run type-check`, `pnpm run lint` чистые.
4. Зелёный прогон — @tester — та же команда e2e: US-4 и US-2 зелёные.

### Required Docs

- Спека #648 — разделы «Экран входа» (в т. ч. перенос строк полосы `flex-wrap`), «Тесты».
- `frontend/web/e2e/booking-callcheck.spec.ts`, `frontend/web/e2e/cabinet-callcheck.spec.ts` — действующие US-4 и US-2 (шаги подвода к экрану входа не меняются).
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`.

### DoD

- E2E test for scenario US-1 passes (RED-GREEN-REFACTOR): US-4 формы записи и US-2 кабинета — `contact-toggle` раскрывает блок с 4 иконками.
- E2E test for scenario US-3 passes: у мессенджеров `rel="noopener noreferrer"` (US-4), телефон и почта — в той же вкладке (юнит-тест `ContactUsChannels`).
- Юнит-наборы `AuthScreen`, `BookingOverlay`, `cabinet` зелёные под новый контракт; старый компонент и его тест удалены; типы и линт чистые.

---

## Task 4: Блок контактов в меню и e2e меню

### Classification: standard

Файлы задачи (ровно 4): `frontend/web/e2e/contact-channels.spec.ts` (создать), `frontend/web/app/ui/HamburgerMenu.tsx` (изменить), `frontend/web/app/ui/__tests__/HamburgerMenu.test.tsx` (изменить), `frontend/web/e2e/booking-callcheck.spec.ts` (дополнить — шаг «меню из шапки панели записи»).

**A. E2E — сначала красная.** `frontend/web/e2e/contact-channels.spec.ts`:

```ts

/**
 * contact-channels.spec.ts — #648 «Связаться»: the contact block in the
 * hamburger menu (US-2, US-4).
 *
 * A public static page (`/about`) — anonymous, no backend data. The
 * header's «Menu» button opens the overlay; the block sits under the two
 * menu items.
 */

import { test, expect, type Page } from 'playwright/test';

/** Anonymous flow: opt out of the project-level storageState (globalSetup). */
test.use({ storageState: { cookies: [], origins: [] } });

/** Mirrors app/lib/contacts.ts — the exact values, pinned independently
 *  (the e2e tree has no `@/` alias). */
const CHANNELS: ReadonlyArray<readonly [caption: string, href: string]> = [
  ['Max', 'https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4'],
  ['Telegram', 'https://t.me/colourmountains'],
  ['Телефон', 'tel:+79996300900'],
  ['Почта', 'mailto:info@colourmountains.ru'],
];
const NEW_TAB = ['Max', 'Telegram'];

async function openContacts(page: Page) {
  await page.goto('/about');
  // exact: the close button is «Close menu» — a substring match hits it too.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const overlay = page.getByTestId('menu-overlay');
  await expect(overlay).toBeVisible();
  const block = overlay.getByTestId('menu-contact-channels');
  await expect(block).toBeVisible();
  return { overlay, block };
}

test('US-2: the open menu shows «Всегда на связи:» with the four channel links', async ({
  page,
}) => {
  const { block } = await openContacts(page);
  await expect(block.getByRole('group', { name: 'Всегда на связи:' })).toBeVisible();
  await expect(block.locator('a')).toHaveCount(4);
  for (const [caption, href] of CHANNELS) {
    const link = block.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toHaveAttribute('href', href);
    // The whole link is the touch target — at least 44×44 px.
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  for (const caption of NEW_TAB) {
    const link = block.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  for (const caption of ['Телефон', 'Почта']) {
    await expect(
      block.getByRole('link', { name: new RegExp(`^${caption}`) }),
    ).not.toHaveAttribute('target', /.*/);
  }
});

test('US-4: Tab walks from the last menu item into the four icons, focus visible', async ({
  page,
}) => {
  const { overlay } = await openContacts(page);
  await overlay.getByRole('link', { name: 'Личный кабинет' }).focus();
  for (const [caption] of CHANNELS) {
    await page.keyboard.press('Tab');
    const link = overlay.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
  }
});

test('the Max mark is served as a vector file and renders', async ({ page }) => {
  const { block } = await openContacts(page);
  const mark = block.locator('img[src="/images/contact-max.svg"]');
  await expect(mark).toBeVisible();
  expect(await mark.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
  const response = await page.request.get('/images/contact-max.svg');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('image/svg+xml');
});
```

**B. Меню.** `frontend/web/app/ui/HamburgerMenu.tsx`: добавить `import { ContactUsChannels } from "./ContactUsChannels";` и сразу после `</nav>` (до закрывающего тега панели) вставить:

```tsx
            <div data-testid="menu-contact-channels" className="px-6 pb-6">
              <div className="border-t border-[#E0E0E1] pt-4">
                <ContactUsChannels />
              </div>
            </div>
```

Меню по клику на иконку не закрывается (спека): у ссылок нет обработчика `onClose`.

**C. Юнит-тест.** `frontend/web/app/ui/__tests__/HamburgerMenu.test.tsx`: в импорте Testing Library добавить `within`; в конец `describe` — один тест (закрытое меню уже проверено действующим тестом «does not render when isOpen is false»):

```tsx

  it("shows the «Всегда на связи:» contact block with four channel links when open (#648)", () => {
    render(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const block = within(screen.getByTestId("menu-contact-channels"));
    const group = block.getByRole("group", { name: "Всегда на связи:" });
    // Count and captions only: the href matrix is pinned in exactly two
    // places (the component unit test and the menu e2e) — the spec's rule.
    expect(within(group).getAllByRole("link")).toHaveLength(4);
    for (const caption of ["Max", "Telegram", "Телефон", "Почта"]) {
      expect(
        within(group).getByRole("link", { name: new RegExp(`^${caption}`) }),
      ).toBeInTheDocument();
    }
  });
```

**Г. Меню из шапки панели записи (#697).** `frontend/web/e2e/booking-callcheck.spec.ts`, тест US-4: последним шагом — перед `} finally {` (отступ — как у тела теста внутри `test.describe`) — добавить:

```ts
      // #697: the same menu opens from the panel header of the booking flow —
      // the contact block is reachable there too.
      await page.getByRole('button', { name: 'Меню' }).click();
      await expect(page.getByTestId('menu-contact-channels')).toBeVisible();
```

### Dispatch:

1. E2E-спека — @frontend-coder — пункт A; `pnpm exec tsc --noEmit` в `frontend/web` чистый.
2. Красный прогон — @tester — до правки меню: `bash scripts/test-e2e.sh e2e/contact-channels.spec.ts` в `frontend/web` — все 3 теста падают на отсутствии `menu-contact-channels`.
3. Блок в меню, шаг «меню из шапки панели записи» и юнит-тест — @frontend-coder — пункты Б, Г и В; `pnpm exec vitest run app/ui/__tests__/HamburgerMenu.test.tsx` — 8 тестов зелёные; `pnpm run type-check`, `pnpm run lint` чистые.
4. Зелёный прогон — @tester — `bash scripts/test-e2e.sh e2e/contact-channels.spec.ts e2e/booking-callcheck.spec.ts` в `frontend/web` — 3 из 3 и US-4 (включая шаг с меню из шапки панели) зелёные.

### Required Docs

- Спека #648 — разделы «Меню» (порядок фокуса, меню не закрывается, меню из шапки панелей записи), «Тесты».
- `frontend/web/app/ui/HamburgerMenu.tsx` — действующий компонент: `OverlayMenuTrigger` (#697) рисует то же меню через портал.
- `frontend/web/e2e/booking-callcheck.spec.ts` — образец анонимного выхода из storageState.
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`.

### DoD

- E2E test for scenario US-2 passes (RED-GREEN-REFACTOR): блок в открытом меню на `/about` — 4 ссылки с полной матрицей `href`, атрибуты открытия, зона нажатия ≥ 44×44 px; то же меню из шапки панели записи — шаг в US-4 `booking-callcheck.spec.ts`.
- E2E test for scenario US-4 passes: Tab от пункта «Личный кабинет» по очереди фокусирует 4 иконки, обводка сфокусированной ссылки видима.
- Знак Max: `/images/contact-max.svg` — 200, `image/svg+xml`, картинка загружена.
- Юнит-тесты `HamburgerMenu` — 8 зелёных; типы и линт чистые.

---

## Task 5: Подложка кнопки меню в шапке сайта

### Classification: standard

Файлы задачи (ровно 3): `frontend/web/app/ui/Header.tsx` (изменить), `frontend/web/app/ui/__tests__/Header.test.tsx` (дополнить), `frontend/web/e2e/contact-channels.spec.ts` (дополнить — четвёртый тест).

Зачем: на главной странице шапка лежит поверх фотографии; у кнопки меню прозрачный фон и тёмные полоски 40×40 px — их не видно (владелец, стенд 2026-12-03). Решение — светлый круглый кружок в цвет фона сайта, 44×44 px; этот вид утверждён владельцем на стенде 03.12.

**A. E2E — сначала красная.** В `frontend/web/e2e/contact-channels.spec.ts` добавить тест:

```ts
test('the menu trigger over the hero photo sits on a light plate: ≥ 44×44, stripes contrast ≥ 3:1', async ({
  page,
}) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(trigger).toBeVisible();
  // The whole button is the touch target — at least 44×44 px.
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);

  const colors = await trigger.evaluate((el) => {
    // Relative luminance of an sRGB color (WCAG 2.x); transparent → null.
    const luminance = (css: string) => {
      const [r = 0, g = 0, b = 0, a = 1] = css.match(/[\d.]+/g)!.map(Number);
      if (a === 0) return null;
      const channel = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const style = getComputedStyle(el);
    return { plate: luminance(style.backgroundColor), stripes: luminance(style.color) };
  });
  // An opaque plate — and the stripes stand out from it (WCAG 1.4.11).
  expect(colors.plate).not.toBeNull();
  const [light, dark] = [colors.plate!, colors.stripes!].sort((x, y) => y - x);
  expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(3);
});
```

**Б. Кнопка.** `frontend/web/app/ui/Header.tsx`: кнопку меню заменить на:

```tsx
      {/* A light plate in the page background color: over the hero photo the
          dark stripes are invisible without it (#648 review on the stand). */}
      <button
        type="button"
        onClick={onMenuToggle}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full border border-[#E0E0E1] bg-[#EDEDEE] transition hover:bg-white"
        aria-label="Menu"
      >
```

Внутренний `svg` с полосками не меняется.

**В. Юнит-тест.** `frontend/web/app/ui/__tests__/Header.test.tsx`: после теста «renders hamburger button» добавить:

```tsx
  it("menu button sits on a light plate — visible over the hero photo (#648)", () => {
    render(<Header />);
    const hamburger = screen.getByRole("button", { name: /menu/i });
    expect(hamburger).toHaveClass(
      "h-11",
      "w-11",
      "rounded-full",
      "bg-[#EDEDEE]",
      "border-[#E0E0E1]",
    );
  });
```

### Dispatch:

1. E2E-тест — @frontend-coder — пункт A; `pnpm exec tsc --noEmit` в `frontend/web` чистый.
2. Красный прогон — @tester — до правки кнопки: `bash scripts/test-e2e.sh e2e/contact-channels.spec.ts` в `frontend/web` — новый тест падает (фон прозрачный, кнопка 40×40); вывод прогона — в отчёт задачи.
3. Кнопка и юнит-тест — @frontend-coder — пункты Б и В; `pnpm exec vitest run app/ui/__tests__/Header.test.tsx` — 9 тестов зелёные; `pnpm run type-check`, `pnpm run lint` чистые.
4. Зелёный прогон — @tester — та же команда e2e: 4 из 4 зелёные.

### Required Docs

- Спека #648 — разделы «Кнопка меню в шапке сайта», «Тесты», «Visual Compliance Checks».
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`.

### DoD

- E2E test for scenario US-2 passes (RED-GREEN-REFACTOR): на `/` у кнопки меню непрозрачная светлая подложка, контраст полосок к подложке ≥ 3:1, зона нажатия ≥ 44×44 px.
- Юнит-тесты `Header` — 9 зелёных; типы и линт чистые.

---

## Task 6: Спека №593 → ревизия 10 и сквозная проверка

### Classification: standard

Код приложения не меняется.

**A. Документация.** `docs/specs/2026-11-11-auth-callcheck-design.md` — ревизия 10 по списку раздела «Документы» спеки #648 (строка статуса, §Контекст, §Границы, §Фронт web, §Конфигурация, US-4, §Behavioral Delta, §Тесты, §Visual Compliance Checks, §Требуемые правки документов): устаревшие тестовые id `auth-contact-toggle` / `auth-contact-channels` и фразы «до #648» уходят, вместо них — общий компонент и 4 канала. Формулировки — на усмотрение исполнителя, смысл — по списку спеки #648.

Контроль (из корня репозитория): `grep -n "auth-contact\|до #648\|до решения #648" docs/specs/2026-11-11-auth-callcheck-design.md` — пустой вывод.

**Б. Сквозные проверки.**

- Визуальный гейт — один раз по фазе, по спеке #648: `bash scripts/visual-compliance-check.sh http://localhost:3000 docs/specs/2026-12-03-web-contact-button-648-design.md /tmp/visual-compliance-648 mobile` (из корня репозитория; адрес — dev-сервер web, `pnpm run dev` в `frontend/web`, `/about` — статическая страница, бэкенд не нужен; занятый порт — тестировщик берёт свободный через `-p`). Ожидание: exit 0, в отчёте 1 автоматическая проверка пройдена (кнопка меню на `/about`) и 4 строки на ручной приёмке.
- Юнит-набор web: `pnpm test`, `pnpm run type-check`, `pnpm run lint` в `frontend/web` — зелёные, без новых предупреждений.
- Полный web e2e — джоба CI `web-e2e-tests` на PR (#652, слияние 2026-12-03): полный набор идёт в CI со своим стеком и флейк-гейтом (#415), отдельного ручного полного прогона нет. Красная джоба → разбор по отчёту (артефакт `web-e2e-report`) и точечный повтор `frontend/web/scripts/test-e2e.sh`; итог CI (число тестов, повторы, время) — комментарием в PR.

### Dispatch:

1. Спека №593 — @docser — пункт A; контрольный `grep` пуст.
2. Юнит-набор и визуальный гейт — @tester — `pnpm test`, `pnpm run type-check`, `pnpm run lint` в `frontend/web` зелёные; визуальный гейт exit 0.
3. Итог web e2e в CI — @tester — после публикации PR: джоба `web-e2e-tests` зелёная; итог (тесты, повторы, время) — комментарием в PR.

### Required Docs

- `docs/specs/2026-12-03-web-contact-button-648-design.md` — разделы «Документы», «Visual Compliance Checks».
- `docs/specs/2026-11-11-auth-callcheck-design.md` — вся (правятся 10 мест).
- Заголовок `scripts/visual-compliance-check.sh` — таблица кодов выхода.

### DoD

- Визуальный гейт по спеке #648 — exit 0: 1 автоматическая проверка пройдена.
- E2E test for scenarios US-1, US-2, US-3, US-4 passes: джоба CI `web-e2e-tests` на PR зелёная (полный набор), итог — в PR.
- Юнит-набор, типы и линт web зелёные; CI на PR зелёный.
- Спека №593 — ревизия 10: контрольный `grep` пуст.
- Вид иконок, плиток, блока в меню и подложки кнопки владелец утвердил вживую на стенде до написания тестов (03.12) — строка об этом в описании PR; правки вида тестов не трогают.
