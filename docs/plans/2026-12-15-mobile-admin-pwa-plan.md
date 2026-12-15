# План: Мобильная админка #808 — расписание «Неделя/День», записи, PWA

**Goal:** админка memo становится используемой на телефоне: мобильная оболочка, два вида расписания («Неделя» — обзор одной локации, «День» — колонки занятых локаций), карточки записей вместо таблицы, полноэкранные формы, установка на домашний экран (PWA). Десктоп — пиксельно без изменений.

**Architecture:** всё в существующем приложении `frontend/admin` (Next.js 14.2.35 App Router, React 18, Tailwind 3.4, @tanstack/react-query). Точка перелома `md` (768px): контент ветвится общим хуком `matchMedia` (обе разметки в DOM не живут), SSR-дефолт ветвления — десктопное представление; оболочка — CSS-классами. Новые примитивы: мобильный хедер (общая оболочка `(main)`), `Drawer`. Новые виды расписания переиспользуют `ActivityCard` без изменений состава. PWA: маршрут `app/manifest.ts` + явная ссылка `metadata.manifest` с префиксом basePath (обход бага Next 14), иконки файловой конвенцией. Backend не меняется.

**Tech stack:** Next.js 14.2.35, Tailwind 3.4, Vitest+RTL, Playwright (проекты `e2e` 1280×720 + новый `mobile` 390×844), GitHub Actions.

**Спека:** `docs/specs/2026-12-15-mobile-admin-pwa-design.md` (rev. 3, cd7cad22). Поведенческие изменения — в её `## Behavioral Delta`; задачи ниже реализуют её User Scenarios.

**Порядок и гейт:** задачи 1–7 в одной ветке; **задача 8 — стенд-приёмка владельцем живьём (условие: без OK владельца задача 9 и PR не начинаются)**; задача 9 (визуальные эталоны) — строго после приёмки; задача 10 — финализация и PR. До PR ветка без CI — перед стендом обязателен локальный набор (tsc, eslint, vitest, локальный прогон проекта `mobile`).

---

## Task 1: Мобильная оболочка — viewport, хедер, Drawer, отступы, безопасные зоны

### Classification: standard

Файлы: `app/layout.tsx` (export `viewport`: device-width, initialScale 1, viewportFit cover, themeColor #004D56), `app/(main)/layout.tsx` (ниже md: отступ контента от сайдбара = 0, рендер `MobileHeader`; выше md — как сейчас), `app/components/layout/MobileHeader.tsx` (новый: гамбургер `data-testid="mobile-menu-btn"`, заголовок раздела, кнопка «+» — слот для задачи 5), `app/components/shared/drawer/Drawer.tsx` (новый: оверлей + backdrop, `role="dialog" aria-modal="true"`, фокус-ловушка, возврат фокуса, блокировка прокрутки фона, закрытие фон/Escape/выбор пункта, `data-testid="mobile-drawer"`), `app/components/layout/Menubar.tsx` (экспорт списков навигации/справочников — единый источник пунктов для Drawer), отступы `env(safe-area-inset-*)` для мобильного хедера и полноэкранных поверхностей (drawer — здесь; полноэкранные модалки — в задачах 6–7).

DoD: юнит-тесты Drawer (открытие/закрытие/aria/фокус) и MobileHeader зелёные; страницы входа и настройки пароля не ломаются на 390px; сайдбар и десктопные эталоны 1280×720 не изменены; `data-testid="login-submit"` добавлен на странице входа (для VC-проверки спеки).

### Required Docs

- `docs/design-system.md` — обновить в PR по факту (+ поле `updated:`); `docs/domain-rules/_overview.md` — канон имён тестидов.

### Dispatch:

1. `Drawer` (примитив + юниты) — @frontend-coder — vitest Drawer зелёный
2. `MobileHeader` + правки `(main)/layout.tsx` (отступ, рендер ниже md) + экспорт списков Menubar — @frontend-coder — vitest хедера, десктопный рендер без изменений
3. viewport/safe-areas + `login-submit` на странице входа — @frontend-coder — сборка зелёная, юнит входа

## Task 2: PWA — манифест, ссылка, иконки, метаданные iOS

### Classification: standard

Файлы: `app/manifest.ts` (новый: name/short_name/display standalone/цвета #004D56/start_url+scope от `NEXT_PUBLIC_BASE_PATH ?? ''`), `app/layout.tsx` (`metadata.manifest = \`${NEXT_PUBLIC_BASE_PATH ?? ''}/manifest.webmanifest\`` — обход бага Next 14 vercel/next.js#56687; `appleWebApp` метаданные), `app/icon.png` + `app/apple-icon.png` + maskable-вариант (новые ассеты), `scripts/generate-icons.mjs` (одноразовый генератор: фирменный цвет + монограмма, скриншоты через Playwright, который уже в devDeps; PNG коммитятся), юнит `app/manifest.ts` (env `NEXT_PUBLIC_BASE_PATH=/admin` → префикс во всех полях), строка в `scripts/prod-smoke.sh` (файл в корне репо; прочие пути этого плана — от `frontend/admin/`, если не сказано иное): `GET /admin/manifest.webmanifest` → 200 и `<link rel="manifest">` с префиксом. Генератор иконок через Playwright — осознанное решение архитектора: Playwright уже в devDeps, новых зависимостей не заводится; PNG коммитятся.

DoD: юнит интерполяции зелёный; в dev-сборке `<link rel="manifest">` присутствует и маршрут отвечает 200; машинная часть сценария 5 (поля манифеста, apple-touch-icon, appleWebApp, HTTP 200 на иконки) готова к e2e задачи 3.

### Required Docs

- `docs/design-system.md` (раздел PWA/бренд, + поле `updated:`); `docs/tests_workflow.md` (prod-smoke строка) — обновить в PR.

### Dispatch:

1. `app/manifest.ts` + metadata.manifest + appleWebApp + юнит интерполяции — @frontend-coder — vitest зелёный
2. Генерация иконок (скрипт + ассеты) + строка prod-smoke — @frontend-coder — скрипт воспроизводим, файлы в git

## Task 3: Мобильный e2e-проект — конфигурация, фильтры, CI-проводка

### Classification: standard

Файлы: `playwright.config.ts` (проект `mobile`: Chromium 390×844, `testMatch: e2e/mobile/**/*.spec.ts`, тот же `storageState` от globalSetup; в проект `e2e` — `testIgnore` на `e2e/mobile/**`), каталог `frontend/admin/e2e/mobile/` (каркас + общие хелперы мобильных сценариев), `.github/workflows/test.yml` (мобильный шаг в джобе e2e-tests: `--project=mobile` после шардированного десктопа), `package.json` (скрипт `test:e2e:mobile`). Сразу создаётся первая рабочая спека `e2e/mobile/manifest.spec.ts` — машинная часть сценария 5: поля манифеста, apple-touch-icon, appleWebApp, HTTP 200 на PNG-иконки (dev-стек, без префикса).

DoD: локальный `pnpm test:e2e:mobile` стартует и `manifest.spec.ts` зелёный; `pnpm test:e2e` (десктоп) не подхватывает `e2e/mobile/**`; конфигурация соответствует контракту области спеки (двусторонний фильтр).

### Required Docs

- `docs/tests_workflow.md` — дополнить двухпроектной архитектурой (в PR).

## Task 4: Вид «Неделя» — чипы локаций, 2 колонки-дня с листанием

### Classification: large

Файлы: `hooks/useIsMobile.ts` (новый, matchMedia md — единая точка ветвления контента), `contexts/schedule/ScheduleViewContext.tsx` + `hooks/useScheduleView.ts` (вкладка Неделя/День и выбранная локация недели в URL), `app/(main)/schedule/components/mobile/MobileWeekView.tsx` (новый: чипы локаций, 2 колонки-дня, горизонтальный листание по дню, переиспользование `ActivityCard`, скрытие строки локации на карточках недели — проп без изменения самого компонента), `app/(main)/schedule/page.tsx` (ветвление ниже md на мобильные виды), `app/components/layout/Topbar.tsx` (ниже md: скрыть десктопный переключатель вида, стрелки дат, штамп-панель; оставить календарь-поповер), `e2e/mobile/schedule-week.spec.ts` (сценарий 1: чип локации, листание, тап по карточке — модалка, ассерты: нет десктопного селектора, нет строки локации на карточках недели), юнит-тесты URL-состояния; `contexts/schedule/GridSettingsContext.tsx` вид потребляет без изменений — в «Неделе» компактный дефолт высоты строк при сохранении пользовательской настройки.

DoD: E2E test for scenario 1 (часть «Неделя») passes (RED-GREEN-REFACTOR).

### Required Docs

- `docs/schedule-ui.md` (мобильные паттерны — после приёмки); `docs/design-system.md` (+ поле `updated:`); `docs/domain-rules/activities.md` (термины).

### Dispatch:

1. `useIsMobile` + URL-состояние (вкладка/локация) + юниты — @frontend-coder — vitest URL-состояния зелёный
2. `MobileWeekView` (чипы, 2 колонки, переиспользование `ActivityCard`, скрытие строки локации) — @frontend-coder — юнит вида, карточка 1:1
3. Ветвление `schedule/page.tsx` + скрытия в `Topbar` + e2e сценарий 1 (часть «Неделя») — @tester — E2E сценарий 1 зелёный

## Task 5: Вид «День» — колонки занятых локаций, входы создания

### Classification: large

Файлы: `app/(main)/schedule/components/mobile/MobileDayView.tsx` (новый: колонки только локаций с занятиями, шапки с именами, листание при 2+, одна локация на весь экран, переиспользование `ActivityCard` и механики слотов), `app/(main)/schedule/page.tsx` (ветка «День»), `MobileHeader` (кнопка «+» → форма создания без подстановки), тап по пустому слоту → форма с подстановкой локации колонки (существующая механика `openCreateModal` переиспользуется), `e2e/mobile/schedule-day.spec.ts` (сценарий 1 часть «День»: тап по шапке дня из недели, колонки с именами; входы сценариев 2–3: тап по слоту открывает полноэкранную форму, «+» открывает форму без подстановки).

DoD: E2E test for scenario 1 (часть «День») и входы сценариев 2–3 passes (RED-GREEN-REFACTOR).

### Required Docs

- `docs/schedule-ui.md`; `docs/domain-rules/records.md`, `activities.md`, `visits.md` (правила форм записи).

### Dispatch:

1. `MobileDayView` (колонки занятых локаций, слоты, подстановка локации) — @frontend-coder — юнит вида
2. Кнопка «+» в `MobileHeader` + интеграция входов создания — @frontend-coder — юнит хедера
3. e2e: часть «День» сценария 1 + входы сценариев 2–3 — @tester — E2E зелёные

## Task 6: Записи — карточки вместо таблицы, полноэкранные детали, фильтры

### Classification: standard

Файлы: `app/(main)/records/components/RecordsTable.tsx` (ниже md: карточки вместо таблицы — общий хук `useIsMobile`; пустой список «Нет записей»), `app/(main)/records/components/RecordCard.tsx` (новый: клиент, услуга/активность, дата-время, мастер, `StatusBadge`, цена — те же данные), детали записи ниже md — полноэкранный `Modal` (`heightClass` полной высоты, отступы `env(safe-area-inset-*)`) вместо боковой панели 360px; `ClientQuickCard` поверх деталей как на десктопе; `RecordsFilters` (сворачивание в секцию ниже md, свернутость — сессионная, не персистится); `DeleteDialog` — как есть, корректность на 390px проверяется в e2e сценария 4; `e2e/mobile/records.spec.ts` (сценарий 4), юнит-тесты карточек и пустого списка.

DoD: E2E test for scenario 4 passes (RED-GREEN-REFACTOR); десктопная таблица и боковая панель без изменений (эталоны 1280×720 зелёные).

### Required Docs

- `docs/design-system.md` (+ поле `updated:`); `docs/domain-rules/records.md` (статус из VisitStatus — только отображение).

### Dispatch:

1. `RecordCard` + ветвление `RecordsTable` + полноэкранные детали + фильтры — @frontend-coder — vitest карточек/деталей зелёные
2. e2e сценарий 4 + проверка десктопного регресса — @tester — E2E сценарий 4 зелёный, эталоны 1280×720 не тронуты

## Task 7: Модалка записи — полноэкранный режим и завершение сценариев 2–3

### Classification: standard

Файлы: `app/components/shared/modal/Modal.tsx` (мобильная ступень: полная высота, снят max-w, отступы `env(safe-area-inset-*)` — переиспользование существующего `heightClass`), `app/components/modal/ActivityDetailsModal/ActivityDetailsModal.tsx` (ниже md полноэкранная, вкладки и поля в одну колонку, цели касания ≥44px; логика форм не меняется), `e2e/mobile/record-create-transfer.spec.ts` (завершение сценариев 2–3: создание через форму «слот → поля → сохранить», перенос/отмена до «действие применилось»; внутренности диалогов — за десктопными e2e), юнит-тесты раскладки модалки.

DoD: E2E tests for scenarios 2, 3 passes (RED-GREEN-REFACTOR); правила `docs/domain-rules/records.md` не нарушены (юниты форм зелёные).

### Required Docs

- `docs/design-system.md` (+ поле `updated:`); `docs/domain-rules/records.md`, `activities.md`, `visits.md`.

## Task 8: Стенд-приёмка владельцем (гейт, не сценарий)

### Classification: small

Сборка ветки печётся в образ и раздаётся на стенде playground вручную (вне штатной команды, которая сбрасывает стенд на origin/main); стенд доступен с телефона владельца по `imac.local:8101`. Снимки экранов «Неделя», «День», записей, модалки прикладываются к задаче/чату.

DoD: **OK владельца на приёмку зафиксирован** (чат/комментарий задачи). Без OK задача 9 и PR не начинаются — это условие спеки.

### Required Docs

- `docs/design-system.md`, `docs/schedule-ui.md` — обновляются в PR после правок приёмки.

## Task 9: Мобильные визуальные эталоны + 4 точки визуального механизма

### Classification: standard

Файлы: `playwright.config.ts` (`VISUAL_SPECS` regex + мобильная визуальная спека), `e2e/mobile/visual-regression-mobile.spec.ts` (новая: «Неделя», «День», карточки записей, полноэкранная модалка на 390×844), `.github/workflows/update-snapshots.yml` (админ-ветка: проект `mobile` + явный путь мобильного каталога снимков в write-back — глобы там убраны намеренно, новый каталог без явной строки не закоммитится), `.github/workflows/visual-check.yml` + скрипт `test:e2e:visual` (расширение на мобильную спеку), каталог базлайнов (создаётся только прогоном воркфлоу).

DoD: десктопные эталоны 1280×720 зелёные (не переснимались); мобильные базлайны перезаписываются только воркфлоу `update-snapshots.yml` (scope=admin); `RUN_VISUAL`-гейт накрывает мобильную спеку (проверка: локальный запуск без `RUN_VISUAL` не гоняет пиксельное сравнение).

### Required Docs

- `docs/tests_workflow.md` (мобильные эталоны и 4 точки).

### Dispatch:

1. `VISUAL_SPECS` regex + `e2e/mobile/visual-regression-mobile.spec.ts` (снимки «Неделя», «День», карточек записей, полноэкранной модалки) — @tester — локальный dry-run: спека существует, без `RUN_VISUAL` пиксельное сравнение не гоняется
2. Проводка: `update-snapshots.yml` (проект `mobile` + явный путь мобильного каталога снимков), `visual-check.yml`, скрипт `test:e2e:visual` — @tester — прогон воркфлоу пишет мобильные базлайны

## Task 10: Финализация — полный локальный набор и PR

### Classification: standard

Полный локальный прогон перед PR: tsc, eslint, vitest (весь админ), e2e десктоп (локально), e2e mobile (все сценарии 1–4 + manifest-тест), юнит manifest. Ручная приёмка установки на домашний экран — разовая, на проде после первого релиза с этой веткой, фиксируется владельцем в задаче (в объём ветки не входит). PR-описание: `Closes #808`, снимки приёмки, ссылка на спеку/план. Дальше — штатный контейнерный финиш: карточка → `PR (G7)`, `gh pr checks --watch`, мерж только на зелёном CI (правило мерж-гейта репо).

### Dispatch:

1. Полный локальный набор (tsc, eslint, vitest, e2e desktop, e2e mobile, юнит manifest) — @tester — все прогоны зелёные
2. PR-описание (`Closes #808`, снимки приёмки, ссылки на спеку и план) — @docser — PR готов к открытию

DoD: все локальные проверки зелёные; PR открыт с `Closes #808`.
