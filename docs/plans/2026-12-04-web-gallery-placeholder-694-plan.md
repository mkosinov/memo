# План: плейсхолдер галереи на главной, пока нет публичных фото (#694)

## Goal

Главная страница гостевого сайта больше не теряет секцию галереи: есть публичные фото — лента; нет — на её месте заглушка той же высоты (136px) с текстом состояния: «Загружаем фото…», «Ошибка загрузки фотографий…», «Скоро здесь будут фотографии с наших мастер-классов». Вид заглушки — серая карточка последнего элемента карусели с тонким серым пунктиром; утверждён владельцем на гейте B 04.12. Спека: `docs/specs/2026-12-04-web-gallery-placeholder-694-design.md` (рев.7).

## Architecture

Показательная правка гостевого web; бэкенд, API и данные не трогаются.

1. Хук `useGallery` отдаёт ещё один сигнал — `isLoaded` («результат успешного запроса в силе», `data !== undefined`): он единственный переживает неудачное фоновое обновление.
2. Компонент `GuestGallery` при пустом списке рисует заглушку вместо `return null`; текст задаёт проп `emptyState`, умолчание `'empty'`. Правило «какой текст» — чистая функция `toGalleryEmptyState(loaded, loading)`.
3. Страница передаёт `toGalleryEmptyState(galleryLoaded, galleryLoading)`.
4. Сквозная проверка — e2e-спек с подменой ответа сервера (на реальном стеке всегда 7 публичных фото) и юнит-тесты трёх файлов.
5. Канон — новый пункт в `docs/domain-rules/photos.md`.

## Tech Stack

Next.js/React + Tailwind (`frontend/web`), TanStack Query 5.100.14, Vitest + Testing Library, Playwright 1.60.0 (web e2e, проект `e2e`); CI — `test.yml` (джобы `workspace-tests`, `web-e2e-tests`) и `web-checks`.

---

## Task 1: e2e-спек — RED на неизменённом коде

### Classification: small

### Required Docs

`docs/tests_workflow.md` — общие правила прогонов (док админ-центричен: web-стек в нём не описан, рецепт ниже). Механика подмены ответа — спека, раздел «Тесты», абзац «Подмена ответа»: CORS берёт на себя Playwright, ручные заголовки не добавлять.

### Шаги

1. Создать `frontend/web/e2e/gallery-placeholder.spec.ts` — файл целиком из Приложения А. Код проверен 04.12 на стенде: 5 из 5 зелёные, сценарий US-3 — 7 раз подряд, и не переписывается: тексты — литералы, утверждённые владельцем; `contentType` при `json` не задавать.
2. RED — код задач 2–4 ещё не сделан: `cd frontend/web && pnpm run test:e2e:stack -- e2e/gallery-placeholder.spec.ts`. Ожидание (проверено 04.12 на коде `main`): падают US-2, US-2b, US-3, US-4 — заглушки в разметке нет; US-1 зелёный (лента на реальном стеке — сторожевой тест). Каждый красный тест ждёт заглушку 10 секунд, весь прогон — около минуты.
3. Код приложения в этой задаче не трогать; красный спек не «чинить».

### DoD

- [ ] E2E tests for scenarios US-1, US-2, US-2b, US-3, US-4 written; RED: 4 из 5 падают на неизменённом коде, US-1 зелёный. GREEN — задача 4.

## Task 2: хук `useGallery` — поле `isLoaded`

### Classification: small

### Required Docs

Применимых канон-доков нет (сигнал загрузки данных; доменные правила и UI-канон не меняются). Контракт поля — спека, раздел «Контракт компонента и хука».

### Шаги

1. RED — `frontend/web/app/hooks/__tests__/useGallery.test.tsx`:
   - в 4 существующих тестах добавить утверждения о `isLoaded`: `false` до ответа и при ошибке, `true` после успешного ответа (в том числе пустого);
   - название теста `empty page → empty photos, no error (section hides)` заменить — секция больше не скрывается;
   - 5 новых случаев; для них обёртка строится вокруг клиента, созданного в тесте (нужны `queryClient.invalidateQueries()` и чтение состояния запроса):
     - (а) сервер вернул только записи с адресами вне фильтра → `photos` пуст, `isLoaded: true`, `error` пуст;
     - (б) после успешного пустого ответа фоновое обновление идёт (`queryClient.invalidateQueries()`, второй ответ — обещание без разрешения) → `isLoaded: true`, `photos` пуст;
     - (в) то же обновление падает → `isLoaded: true`, `error` задан, `photos` пуст (падает при контракте через `isSuccess` — закрепляет выбор сигнала);
     - (г) то же обновление успешно и принесло фото → `photos` содержит запись, `isLoaded: true`;
     - (д) первый ответ — ошибка при включённых повторах (свой клиент: `retry: 1`, `retryDelay: 5000`) → дождаться `fetchFailureCount === 1` у состояния запроса `['photos', 'public']`; тогда `isLoading: true`, `isLoaded: false`, `error` пуст;
   - прогон `cd frontend/web && pnpm exec vitest run app/hooks/__tests__/useGallery.test.tsx` — красный.
2. `frontend/web/app/hooks/useGallery.ts` — Приложение Б целиком: в `UseGalleryResult` поле `isLoaded: boolean`, в возврате `isLoaded: data !== undefined`. Остальное без изменений; `initialData`, `placeholderData`, `select` не вводить — при них поле теряет смысл (спека, там же).
3. GREEN — та же команда зелёная; `pnpm run type-check` без вывода.

### DoD

- [ ] Юнит-тесты хука зелёные: 4 обновлённых + 5 новых.
- [ ] `pnpm run type-check` в `frontend/web` без вывода.

Сценарии: US-5 и US-2b закреплены случаями а–г, пауза между повторами (US-3, US-4) — случаем д.

## Task 3: компонент `GuestGallery` — заглушка

### Classification: small

### Required Docs

`docs/design-system.md` — токены `--ink-mid` (#555555) и `--line` (#E0E0E1). Образец вида — серая карточка последнего элемента карусели (`frontend/web/app/ui/MKCarousel.tsx:172-226`); отличие — пунктирная рамка (решение владельца).

### Шаги

1. RED — `frontend/web/app/__tests__/GuestGallery.test.tsx`: тест «does not render the section at all when photos are empty…» (строки 40–44) заменяется группой:
   - пустой список без `emptyState` → секция `guest-gallery` в документе, внутри `guest-gallery-placeholder` с текстом «Скоро здесь будут фотографии с наших мастер-классов», картинок нет;
   - `emptyState="loading"` → «Загружаем фото…»; `emptyState="error"` → «Ошибка загрузки фотографий…»;
   - блок заглушки несёт классы `h-32` и `border-dashed`; текст заглушки — элемент с ролью `status`;
   - `toGalleryEmptyState`: `(true, true)` → `'empty'`; `(true, false)` → `'empty'`; `(false, true)` → `'loading'`; `(false, false)` → `'error'`;
   - при непустом списке заглушки нет при любом `emptyState` (проверить с `emptyState="error"`);
   - прогон `cd frontend/web && pnpm exec vitest run app/__tests__/GuestGallery.test.tsx` — красный.
2. `frontend/web/app/sections/GuestGallery.tsx` — Приложение В целиком: комментарий компонента переписан (правило «нет данных — секции нет» больше не действует), добавлены тип `GuestGalleryEmptyState`, словарь `EMPTY_STATE_TEXT`, функция `toGalleryEmptyState`, проп `emptyState` и разметка заглушки. Лента с фото — без изменений. Классы заглушки и `role="status"` на абзаце — как в приложении, не переиначивать.
3. GREEN — та же команда зелёная; `pnpm run type-check` и `pnpm run lint` — без новых предупреждений.

### DoD

- [ ] Юнит-тесты компонента зелёные; 7 тестов ленты не менялись.
- [ ] `pnpm run type-check` и `pnpm run lint` без новых предупреждений.

## Task 4: страница — передача состояния, GREEN

### Classification: small

### Required Docs

Применимых канон-доков нет (проводка данных страницы; см. спеку, раздел «Контракт компонента и хука»).

### Шаги

1. RED — `frontend/web/app/__tests__/page.test.tsx`:
   - мок по умолчанию (задаётся в `beforeEach`, строка 203) получает `isLoaded: true`;
   - блок `gallery visibility rule (GH #479: no data → no section)` (строки 273–294) переименовывается под новое правило; 3 старых теста переписываются, 3 добавляются — всего 6 случаев, каждый задаёт свой мок `useGallery`:
     - загрузка: `{ photos: [], isLoading: true, error: null, isLoaded: false }` → заглушка «Загружаем фото…»;
     - первый запрос упал: `{ photos: [], isLoading: false, error: new Error("backend down"), isLoaded: false }` → «Ошибка загрузки фотографий…»;
     - пусто и загружено: `{ photos: [], isLoading: false, error: null, isLoaded: true }` → «Скоро здесь будут фотографии…»;
     - пусто в кэше, фоновое обновление упало (`isLoaded: true`, `error` задан) → «Скоро здесь будут фотографии…», а не текст ошибки;
     - пусто в кэше, фоновое обновление идёт (`isLoaded: true`, `isLoading: true`) → «Скоро здесь будут фотографии…», а не «Загружаем фото…»;
     - лента с фото → заглушки нет;
     - во всех шести секция `guest-gallery` есть в документе;
   - мок нетипизированный (`vi.fn()`): TypeScript пропуск не заметит — недостающее поле ловят сами тесты;
   - прогон `cd frontend/web && pnpm exec vitest run app/__tests__/page.test.tsx` — красный.
2. `frontend/web/app/page.tsx` — три правки (Приложение Г).
3. GREEN — юнит: та же команда зелёная (весь файл); `pnpm run type-check` и `pnpm run lint` без новых предупреждений.
4. GREEN — e2e: `cd frontend/web && pnpm run test:e2e:stack -- e2e/gallery-placeholder.spec.ts` — 5 из 5 зелёные (US-4 — около 7 секунд: 2 повтора с паузами 1 и 2 секунды).

### DoD

- [ ] E2E test for scenarios US-1, US-2, US-2b, US-3, US-4 passes (RED-GREEN-REFACTOR).
- [ ] Юнит-тесты страницы зелёные; `pnpm run type-check` и `pnpm run lint` без новых предупреждений.

US-5 закреплён юнит-тестами: хук (случаи б–г задачи 2) и страница (случаи 4–5).

## Task 5: канон

### Classification: small

### Required Docs

`docs/domain-rules/photos.md` — сам документ, раздел `### Frontend`: новый пункт тем же форматом, что соседние, простыми словами и как есть.

### Шаги

1. `docs/domain-rules/photos.md`, раздел `### Frontend`: после пункта о галерее деталей занятия (#576) — новый пункт «**Галерея на главной странице (guest gallery):** …» дословно из спеки (раздел «Канон-документ»); отличие от ряда галереи деталей занятия — в тексте пункта.
2. Спека #479 — исторический документ, не правится.

### DoD

- [ ] Пункт канона в файле дословно (сверка по началу «Галерея на главной странице (guest gallery)»).

## Task 6: сквозные проверки и приёмка вида

### Classification: standard

### Required Docs

Заголовок `scripts/visual-compliance-check.sh` — таблица кодов выхода. Спека #694 — раздел «Visual Compliance Checks».

### Шаги

1. Юнит-набор web: `cd frontend/web && pnpm test && pnpm run type-check && pnpm run lint` — зелёные, без новых предупреждений.
2. Визуальный гейт — один раз, по спеке: `bash scripts/visual-compliance-check.sh http://localhost:3000 docs/specs/2026-12-04-web-gallery-placeholder-694-design.md /tmp/visual-compliance-694 mobile` (из корня репозитория; адрес — как у запущенного сайта, в примере dev-сервер на порту 3000). Сайт нужен с бэкендом и сидом, чтобы на главной были публичные фото: dev-стек контейнера либо стек `frontend/web/scripts/e2e-stack.sh` (переменные — в заголовке скрипта). Ожидание: exit 0, в отчёте 2 автоматические проверки пройдены (секция на `/` есть; текста заглушки при фото нет) и 2 строки на ручной приёмке.
3. Ручные строки чек-листа — снимки трёх состояний заглушки в мобильном виде 390×844, из прогона тех же сценариев US-2, US-3 и US-4 (та же подмена ответа). Состояние «без фото» на стенде с сидом не возникает, поэтому снимки делаются временным спеком `frontend/web/e2e/zz-gallery-694-shots.spec.ts` (в коммит не идёт): первой строкой `test.use({ viewport: { width: 390, height: 844 } })` — мобильный вид задаётся внутри спека и перекрывает настольный вид проекта `e2e`; дальше 3 теста — по одному на состояние (пустой конверт, придержанный и отпущенный запрос, ответ 500), в каждом дождаться заглушки и сохранить снимок всей страницы (`fullPage: true`: при открытии страницы сверху заглушка за нижним краем) и снимок блока. Прогон: `cd frontend/web && pnpm run test:e2e:stack -- e2e/zz-gallery-694-shots.spec.ts`. Сверить с утверждённым видом: серая карточка, тонкий серый пунктир, тень, текст по центру 14px; текст «Скоро здесь будут фотографии…» — в 2 строки, два других — в одну. Приём проверен 04.12 на стенде предпросмотра: мобильный вид из спека перекрыл настольный вид конфигурации, снимки пустого и ошибочного состояний получены; сам набор снимков там же сверен с утверждённым видом.
4. Полный web e2e — джоба CI `web-e2e-tests` на PR (свой стек и флейк-гейт #415); отдельного ручного полного прогона нет. Красная джоба → разбор по отчёту (артефакт `web-e2e-report`).

### Dispatch:

1. Юнит-набор web (полный `pnpm test`, типы, линт) — @tester — зелёные, без новых предупреждений.
2. Визуальный гейт по спеке #694 — @tester — exit 0, 2 автоматические проверки пройдены.
3. Снимки трёх состояний в мобильном виде — @tester — 3 снимка сверены с утверждённым видом и приложены к PR; временный спек не закоммичен.
4. Итог CI на PR — @tester — джобы `workspace-tests`, `web-e2e-tests`, `web-checks` зелёные.

### DoD

- [ ] Визуальный гейт по спеке #694 — exit 0: 2 автоматические проверки пройдены.
- [ ] Снимки трёх состояний в мобильном виде сверены с утверждённым видом и приложены к PR.
- [ ] E2E test for scenarios US-1, US-2, US-2b, US-3, US-4 passes: джоба CI `web-e2e-tests` на PR зелёная.
- [ ] Юнит-набор, типы и линт web зелёные; CI на PR зелёный.

---

## Приложение А — `frontend/web/e2e/gallery-placeholder.spec.ts` (целиком)

````ts
/**
 * gallery-placeholder.spec.ts — #694: the home-page guest gallery never
 * disappears. With photos — the strip; without — a band of the strip's exact
 * height whose text names the state.
 *
 *   US-1  — photos are published: the strip renders, no band.
 *   US-2  — no photo is published: the band, "Скоро здесь будут фотографии…".
 *   US-2b — the server returned records, but the url allowlist dropped every
 *           one: for the visitor the gallery is empty → the same band.
 *   US-3  — the answer is still on its way: the band says "Загружаем фото…".
 *   US-4  — the server answered with an error: the band names the failure.
 *
 * The seeded stack always has public photos, so US-2..US-4 substitute the
 * answer for GET /api/v1/public/photos. That request is cross-origin and
 * credentialed; Playwright answers the CORS preflight itself and adds the
 * CORS headers to a fulfilled response (it echoes the page Origin) — as long
 * as the handler sets no access-control-allow-origin of its own.
 */
import { test, expect, type Page } from 'playwright/test';

const PUBLIC_PHOTOS = /\/api\/v1\/public\/photos(\?|$)/;
const PLACEHOLDER_TEXT = 'Скоро здесь будут фотографии с наших мастер-классов';
const LOADING_TEXT = 'Загружаем фото…';
const ERROR_TEXT = 'Ошибка загрузки фотографий…';

/** Replace the public-photos answer with the given records. */
async function substitutePublicPhotos(page: Page, items: unknown[]) {
  await page.route(PUBLIC_PHOTOS, (route) =>
    route.fulfill({
      status: 200,
      json: { items, page: 1, per_page: 12, total: items.length },
    }),
  );
}

/** The placeholder band: visible inside the gallery section, with its exact
 * text and the tokens of the carousel's grey card; no tiles. */
async function expectPlaceholder(page: Page, text: string) {
  const gallery = page.locator('[data-testid="guest-gallery"]');
  const band = gallery.getByTestId('guest-gallery-placeholder');
  await expect(band).toBeVisible();
  await expect(band).toHaveText(text);
  await expect(band).toHaveCSS('height', '128px');
  await expect(band).toHaveCSS('background-color', 'rgb(244, 244, 246)');
  await expect(band).toHaveCSS('border-top-style', 'dashed');
  await expect(band.locator('p')).toHaveCSS('font-size', '14px');
  await expect(band.locator('p')).toHaveCSS('color', 'rgb(85, 85, 85)');
  await expect(gallery.locator('img')).toHaveCount(0);
}

test.describe('guest gallery placeholder (GH #694)', () => {
  test('US-1: published photos — the strip, no placeholder', async ({ page }) => {
    await page.goto('/');
    const gallery = page.locator('[data-testid="guest-gallery"]');
    await expect(gallery).toBeVisible();
    // Element count, not image load: some seed photo urls are dead (#547).
    // The band may show first, while the answer is on its way.
    await expect(gallery.locator('img').first()).toBeAttached();
    await expect(gallery.getByTestId('guest-gallery-placeholder')).toHaveCount(0);
  });

  test('US-2: no photo is published — the band says photos are coming', async ({ page }) => {
    await substitutePublicPhotos(page, []);
    await page.goto('/');
    await expectPlaceholder(page, PLACEHOLDER_TEXT);
  });

  test('US-2b: every record dropped by the url allowlist — the same band', async ({ page }) => {
    await substitutePublicPhotos(page, [{ id: 'x1', filename: 'javascript:alert(1)', tags: [] }]);
    await page.goto('/');
    await expectPlaceholder(page, PLACEHOLDER_TEXT);
  });

  test('US-3: the answer is on its way — the band says it is loading', async ({ page }) => {
    // Hold the answer so the loading band is OBSERVABLE: a fast local backend
    // resolves before an assertion could see it (cabinet-callcheck.spec.ts).
    // The server-rendered page carries the same band, so the first check can
    // pass before the app has even asked for photos: wait until the request
    // is in the handler's hands, and only then let it go.
    let requestHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      requestHeld = resolve;
    });
    let letGo!: () => void;
    const released = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    await page.route(PUBLIC_PHOTOS, async (route) => {
      requestHeld();
      await released;
      await route.continue();
    });

    // The test releases the photo response after checking the loading state.
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expectPlaceholder(page, LOADING_TEXT);
    await held;
    await expectPlaceholder(page, LOADING_TEXT);

    letGo();
    const gallery = page.locator('[data-testid="guest-gallery"]');
    await expect(gallery.locator('img').first()).toBeAttached();
    await expect(gallery.getByTestId('guest-gallery-placeholder')).toHaveCount(0);
  });

  test('US-4: the server answered with an error — the band names the failure', async ({ page }) => {
    // The site's query client retries a failed request twice (waits of 1 and
    // 2 seconds) before the query gives up: the band names the failure only
    // after that — inside the default 10-second expect timeout.
    await page.route(PUBLIC_PHOTOS, (route) =>
      route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' }),
    );

    await page.goto('/');
    await expectPlaceholder(page, ERROR_TEXT);
  });
});
````

## Приложение Б — `frontend/web/app/hooks/useGallery.ts` (целиком)

````ts
'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getPublicPhotos } from '@memo/api-client';
import { toGalleryPhotoView } from '@/app/lib/mappers/to-gallery-vm';
import type { GalleryPhotoView } from '@/app/lib/model/view/gallery';

export interface UseGalleryResult {
  photos: GalleryPhotoView[];
  isLoading: boolean;
  error: Error | null;
  /** True while the result of a successful request is in effect (GH #694):
   * stays true when a later background refresh fails — the cached answer is kept. */
  isLoaded: boolean;
}

/** Public photos via the dedicated public route (GH #493, ADR-015):
 * getPublicPhotos({ per_page: 12 }) → /api/v1/public/photos — not
 * getPhotos({ is_public: true }) — on the ['photos', 'public']
 * react-query cache; same stale/gc policy as useLocations/useSchedule. */
export function useGallery(): UseGalleryResult {
  const { data, isLoading, error } = useQuery({
    queryKey: ['photos', 'public'],
    queryFn: () => getPublicPhotos({ per_page: 12 }),
    staleTime: 300_000,
    gcTime: 600_000,
  });

  const photos = useMemo(
    () =>
      (data?.items ?? [])
        .map(toGalleryPhotoView)
        .filter((photo): photo is GalleryPhotoView => photo !== null),
    [data],
  );

  return { photos, isLoading, error, isLoaded: data !== undefined };
}
````

## Приложение В — `frontend/web/app/sections/GuestGallery.tsx` (целиком)

````tsx
export interface GuestPhoto {
  url: string;
  /** Tag titles joined with " · "; empty when the photo has no tags. */
  caption: string;
}

/** What the band says while there are no photos to show (GH #694). */
export type GuestGalleryEmptyState = 'empty' | 'loading' | 'error';

const EMPTY_STATE_TEXT: Record<GuestGalleryEmptyState, string> = {
  empty: 'Скоро здесь будут фотографии с наших мастер-классов',
  loading: 'Загружаем фото…',
  error: 'Ошибка загрузки фотографий…',
};

/** A successful answer in effect wins over any later loading or failed refresh. */
export function toGalleryEmptyState(loaded: boolean, loading: boolean): GuestGalleryEmptyState {
  if (loaded) return 'empty';
  return loading ? 'loading' : 'error';
}

export interface GuestGalleryProps {
  photos: GuestPhoto[];
  /** Message of the band when `photos` is empty; ignored otherwise. */
  emptyState?: GuestGalleryEmptyState;
  onPhotoClick?: (photo: GuestPhoto) => void;
}

/** The section is never hidden (GH #694, owner's decision 04.12): the home
 * page layout counts on the gallery's height. With photos — the strip; without
 * — a band of the strip's exact height. */
export function GuestGallery({ photos, emptyState = 'empty', onPhotoClick }: GuestGalleryProps) {
  if (photos.length === 0) {
    return (
      <section className="py-1 px-4" data-testid="guest-gallery">
        <div
          className="h-32 rounded-2xl bg-[#F4F4F6] border border-dashed border-line shadow-lg flex items-center justify-center px-4"
          data-testid="guest-gallery-placeholder"
        >
          <p role="status" className="text-ink-mid text-center text-sm">
            {EMPTY_STATE_TEXT[emptyState]}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="py-1 px-4" data-testid="guest-gallery">
      <div className="flex gap-3 overflow-x-auto no-scrollbar">
        {photos.map((photo, index) => (
          <div
            key={index}
            className="relative w-32 h-32 flex-shrink-0 rounded-lg overflow-hidden cursor-pointer"
            onClick={() => onPhotoClick?.(photo)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPhotoClick?.(photo);
              }
            }}
          >
            <img
              src={photo.url}
              alt={photo.caption ? `Guest photo — ${photo.caption}` : "Guest photo"}
              className="w-full h-full object-cover rounded-lg"
            />
            {photo.caption && (
              <span
                data-testid="guest-gallery-caption"
                className="absolute bottom-1 left-1 bg-black/50 text-white text-xs px-2 py-0.5 rounded-full"
              >
                {photo.caption}
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export default GuestGallery;
````

## Приложение Г — `frontend/web/app/page.tsx` (три правки)

```tsx
// строка 6
import { GuestGallery, toGalleryEmptyState } from "./sections/GuestGallery";

// строка 137 (имя isLoading на странице занято расписанием — поэтому galleryLoading)
const {
  photos: galleryPhotos,
  isLoading: galleryLoading,
  isLoaded: galleryLoaded,
} = useGallery();

// строки 369–372
{/* GuestGallery — final section of the page */}
<div className="pb-6">
  <GuestGallery
    photos={guestPhotos}
    emptyState={toGalleryEmptyState(galleryLoaded, galleryLoading)}
  />
</div>
```
