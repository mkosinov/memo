# План: #651 — упрощённый вход в кабинет и экран звонка (web)

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** кабинет клиента входит по звонку одной кнопкой «Подтвердить звонком» (без пикера методов), экран звонка получает кнопку-номер и «Обновить» в обеих мёртвых фазах, «Связаться с нами» — статичный список контактов, история браузера («Назад»/«Вперёд»/F5) ведёт себя по правилам, `expires_at` читается как UTC, шапка с меню и симметричный отступ — на 10 страницах с шапкой в потоке.

**Architecture:** правки только в `frontend/web` (бэкенд, админка, api-client, `.github/workflows` не трогаются). Спека — тело issue #651 + три комментария (панель → решения владельца); канон входа по звонку — `docs/specs/2026-11-11-auth-callcheck-design.md`, его рев.9 пишется здесь же (Task 0). Приоритет при конфликте: решения владельца > сводка панели > тело issue. Реальные пути в коде: хуки — `frontend/web/app/hooks/`, библиотека — `frontend/web/app/lib/` (в теле issue — короткие «hooks/», «ui/»).

**Tech Stack:** Next.js (app router) + TypeScript + Tailwind; `libphonenumber-js` (уже зависимость: `AsYouType`, `isValidPhoneNumber`); тесты: vitest + RTL (юнит), Playwright (web e2e — в CI web-e2e НЕ запускается до #652; гоняем вручную через `frontend/web/scripts/test-e2e.sh`).

Команды (все — из каталога `frontend/web`): юнит точечно `pnpm exec vitest run <путь>`; типы `pnpm run type-check`; линт `pnpm run lint`; весь юнит `pnpm run test`; e2e со стеком `pnpm run test:e2e:stack <спеки>` (поднимает бекенд+web на арендованных портах, разрывает в конце; отчёты `playwright-report/`, `results.json`).

Межзадачные окна (ожидаемо и допустимо): верификация задачи — её собственные тесты + `type-check`; полный vitest может быть красным между Task 3 и Task 7 (`AuthScreen.test.tsx`, `BookingOverlay.test.tsx` зависят от пропсов `AuthScreen`/`AuthCallScreen`) и между Task 4 и Task 6 (`cabinet.test.tsx`, три секционных теста ждут «Войти»). Полный прогон — только в Task 10, там всё обязано быть зелёным.

---

## Карта покрытия (тело issue + панель + решения владельца → задача)

| Пункт | Где |
|---|---|
| Тело 1 — `CabinetLogin`: одна кнопка, маска `maskRuPhone`, без prefetch реестра | Task 1 (маска), Task 6a |
| Тело 2 — `useCabinetAuth`: `phoneError`, `rewriteTrunk8`, «Назад» + хвосты (а)(б) | Task 2a, Task 2b |
| Тело 3 — `AuthScreen`: старт view=call, каркас `auth-call-launching`, провал «Обновить», `backButton`, нижняя полоса | Task 4 |
| Тело 4 — `AuthCallScreen`: tel-кнопка, «Обновить» в `expired`/`invalid`, удаление кнопок и подсказки-дубля, `onBack` опционален | Task 3 |
| Тело 5 — `AuthContactChannels`: статичный список, `message` deprecated, константы в `lib/contacts.ts` | Task 1 (константы), Task 5 |
| Тело 6 — `pt-20` → `py-8` | Task 8a, Task 8b (+ B2: все страницы с шапкой в потоке, кроме главной) |
| Тело 7 — `PageHeader` на 10 страницах | Task 8a, Task 8b |
| Тело 8 — `useCallAuth`: `expires_at` как UTC | Task 1 |
| «Тесты» (4 строки) | Task 6a (`cabinet.test.tsx`), Task 5 (каналы), Task 3 (экран звонка), Task 9 (e2e) |
| «Верификация» — e2e НЕ в CI: ручной прогон, результат к PR | Task 10; заведение в CI → вне скоупа, #652 |
| A.1 — web-e2e вручную | Task 9, Task 10 |
| A.2 — спека #593 → рев.9 | Task 0 |
| A.3 — модель истории (Back/Forward/F5, гвард `memoCabinetAuthStep`, без автозвонка, поглощение записи) | Task 2b |
| A.4 — механика invalid: e2e только через повторный initiate | Task 9 (US-5b) |
| A.5 — полный список переписываемых сюит | Task 3, 4, 5, 6a, 6b, 7, 9. **PageHeader.test и постраничные утверждения — НЕ пишем** (решение владельца) |
| A.6 — тесты на новую логику | Task 1 (UTC), Task 2a (phoneError), Task 2b (popstate), Task 3 (инверсия), Task 4 (рамка провала), Task 6a (маска, кап 10 цифр) |
| A.7 — плейсхолдер и текст ошибки в формате маски | Task 2a, Task 6a |
| B1/B4 — кнопка без гейта реестра, отклонение в рев.9 | Task 0 (спека), Task 6a (код) |
| B2 — `py-8` на всех страницах с шапкой в потоке, кроме главной | Task 8a, Task 8b |
| B3 — якоря меню `/#…` | Task 8b |
| C a11y — `aria-invalid`/`aria-describedby`, `role="alert"`, focus-visible на tel-кнопке, постоянный слот role=status | Task 6a, Task 4, Task 3 |
| C безопасность — `rel="noopener noreferrer"` на Max/Telegram | Task 5 |
| C гигиена — докстринги, `contactMessage` optional, мёртвый `buildContactMessage`, константы у `lib/contacts.ts`, `.env.example` | Task 1, 4, 5, 7 (+ докстринги каждого тронутого файла — в DoD каждой задачи) |
| C NaN-таймер | Task 1 |
| C юнит по роли/тексту, testid — контракт для e2e, алиас `@/app/ui/PageHeader` | все тест-задачи; Task 8 |
| C осознанное: «+7 …» в поле после «Назад»; латиница «Menu» в шапке | раздел «Осознанные отклонения» |
| C бэкенд-дефект UTC (пояс в бекенде, админка, формат провода) | вне скоупа → отдельная карточка |
| #648 (общий «Связаться», источник контактов, текст заявки) | вне скоупа → #648 |
| #650 (алерт админу на отказ транспорта) | вне скоупа → #650 |
| #652 (web-e2e в CI) | вне скоупа → #652 |

## Осознанные отклонения (зафиксированы, не «баги»)

- Кабинет показывает «Подтвердить звонком» всегда — без гейта по реестру методов. Отказ транспорта (503) = рамка звонкового экрана с ошибкой + «Обновить»; прод-без-транспорта — принятый тупик, защита клиента — «Связаться с нами» (решение владельца B1/B4; алерт админу — #650).
- Контакты захардкожены в `lib/contacts.ts` до решения #648; текст заявки в «Связаться» больше не показывается (принять или вернуть — #648).
- После «Назад» поле показывает нормализованное «+7 …», хотя пользователь набирал «8 …».
- Ярлык кнопки меню в шапке — латиница («Menu» в aria-label) против русских ярлыков авторизации; не меняется.
- Web-e2e не в CI до #652: прогон вручную, результат прикладывается к PR.

## Архитектурные решения (приняты в рантайме)

1. **Маска** — чистая функция `maskRuPhone(raw)` рядом с `toCanonicalPhone` в `app/lib/model/domain/phones.ts`; на каждый вызов — новый `AsYouType("RU")`. Кап 10 цифр национального номера; ведущая «8» сохраняет форму «8 …» при наборе; ведущая «7» → авто-«+7»; «+» — как набрано (чужой код проходит, валидация отбросит); прочее начало — авто-«+7 ».
2. **История** — чистый модуль `app/lib/cabinetAuthHistory.ts` (маркер `history.state.memoCabinetAuthStep`), правила R1–R5 в Task 2b; хук только вызывает его функции. Автозапуск звонка — только сабмитом формы; восстановление из истории никогда не инициирует звонок.
3. **Фазы экрана** — `toScreenPhase(phase, previousDead = "expired")`: пока «Обновить» в полёте, экран держит прежнюю мёртвую фазу и дизейблит кнопку — сообщение не мигает.
4. **`AuthCallScreen`** — проп `onBack?` (стрелка только при нём); `onRestart`/`onOtherMethod` удалены; `onRetry` остаётся (семантика «повторный initiate»), testid кнопки — `auth-call-refresh`. Слот `role="status"` один и постоянный.
5. **Перенаправление после входа** — `router.replace('/cabinet/records')` в `app/cabinet/page.tsx` (не push): после поглощения записи истории Back из «Моих записей» не отскакивает в кабинет.
6. **Плейсхолдер и ошибка** — в формате маски: `+7 999 123-45-67`.

---

## Task 0: Спека #593 → рев.9

### Classification: small

Файл: `docs/specs/2026-11-11-auth-callcheck-design.md` (+ одна оговорка в `docs/domain-rules/auth.md`, строка 84: «выключенный метод в пикере не показывается» — кроме кабинета, рев.9 #651).

Требования рев.9 (панель A.2 + решения владельца B1/B4):

- Строка статуса: добавить «рев.9 — посадка #651: однокнопочная форма кабинета (без гейта реестра — осознанное отклонение), «Обновить» в обеих мёртвых фазах, статичный список контактов «Связаться с нами», модель истории».
- §Границы: «выбор метода … пикер + возврат «Другой способ»» → оговорка: кабинет — одна кнопка; копирование текста удалено.
- §Фронт web: переписать блок экрана входа (однокнопочный кабинет, каркас `auth-call-launching`, провал «Обновить», `backButton`, нижняя полоса), блок экрана звонка (tel-кнопка `auth-call-number`, «Обновить» `auth-call-refresh` в `expired`/`invalid`, без «Позвонить ещё раз»/«Начать заново», «Другой способ» — только в форме записи), блок «Связаться» (статичный список: телефон, Max, Telegram; константы в `lib/contacts.ts`; без копирования); новый абзац «История браузера (кабинет)» с правилами R1–R5 из Task 2b.
- §Конфигурация и §Требуемые правки документов: переменные контактов web удалены (до #648).
- US-2/US-3/US-4/US-5 и §Behavioral Delta — привести к рев.9.
- §Visual Compliance Checks: машинная строка — кнопка `data-testid="cabinet-phone-submit"` с текстом «Подтвердить звонком» рендерится на `/cabinet` при загрузке, пикера `auth-method-picker` на странице нет; остальные строки — manual/web-e2e (каркас, провал, экран звонка в кабинете и в записи, статичный список контактов).
- §Риски: «Позвонить ещё раз»/«Начать заново» → «Обновить»; добавить риск №9 «Прод без транспорта звонка = тупик кабинета» (принят, #650).
- Фразу «На `/cabinet` пикер рендерится при загрузке страницы» — удалить.

Проверка: `grep -n "пикер рендерится при загрузке" docs/specs/2026-11-11-auth-callcheck-design.md` → пусто; в VCC-строке есть `cabinet-phone-submit` и «Подтвердить звонком»; `grep -n "рев.9" docs/domain-rules/auth.md` → одна строка (огласка про кабинет); `node scripts/visual-compliance-parser.js docs/specs/2026-11-11-auth-callcheck-design.md /tmp/checks.json` → `applicable:true`, ровно одна машинная проверка с непустым `targets` (остальные строки — manual, без testid/кавычек).

---

## Task 1: Чистые помощники — маска, константы контактов, разбор `expires_at`

### Classification: small

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9
- `docs/domain-rules/auth.md` — метод «звонок», реестр
- `.opencode/skills/vitest-playwright-patterns/SKILL.md` — паттерны юнит-тестов web

Файлы:
- `frontend/web/app/lib/model/domain/phones.ts` — добавить `maskRuPhone` (рядом с `toCanonicalPhone`)
- `frontend/web/app/lib/__tests__/phones.test.ts` — НОВЫЙ
- `frontend/web/app/lib/contacts.ts` — добавить константы (старые env-функции пока оставить — их удаляет Task 5)
- `frontend/web/app/lib/__tests__/contacts.test.ts` — переписать под константы
- `frontend/web/app/hooks/useCallAuth.ts` — только парсер `expires_at`
- `frontend/web/app/hooks/__tests__/useCallAuth.test.tsx` — +4 кейса

**`maskRuPhone(raw: string): string`** — чистая; на каждый вызов новый `AsYouType("RU")`; буквы и пунктуация стираются до разбора; каретка не отслеживается:
- пусто → `""`;
- начинается с «+»: цифры после «+» начинаются с «7» → `input("+" + digits)`, кап 11 цифр после «+»; иначе — как набрано, кап 15 цифр (E.164); результат — формат AsYouType («+7 999 123-45-67»);
- ведущая «7» → авто-«+7»: `input("+" + digits)`, кап 11 цифр;
- ведущая «8» → форма «8 …» сохраняется при наборе: национальная часть `digits.slice(1)` (кап 10) форматируется как «+7 …», затем «+7 » заменяется на «8 » → «8 999 123-45-67»;
- прочее начало (например «9…») → авто-«+7 »: `input("+7" + digits)`, кап 10.

Тесты `phones.test.ts`: «+79991234567» → «+7 999 123-45-67»; «+375291234567» → начинается с «+375 » (не «+7»); «79991234567» → «+7 999 123-45-67»; «89991234567» → «8 999 123-45-67»; «89991234567899» → «8 999 123-45-67» (кап 10); «+79991234567899» → «+7 999 123-45-67» (кап 10); «+7 (999) 123-45-67» → «+7 999 123-45-67»; «999» → начинается с «+7 9»; `""` → `""`.

**Константы контактов** в `app/lib/contacts.ts` (захардкожены — до #648):

```ts
export const CONTACT_PHONE_PRETTY = "+7 999 630 09 00";
export const CONTACT_PHONE_TEL = "tel:+79996300900";
export const CONTACT_MAX_URL = "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4";
export const CONTACT_TELEGRAM_URL = "https://t.me/colourmountains";
```

`contacts.test.ts`: старые кейсы env-функций заменить на закрепление четырёх значений (буква в букву).

**Парсер `expires_at`** в `app/hooks/useCallAuth.ts`: экспортировать `parseExpiresAt(iso: string): number` — `Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + "Z")`; в `initiate` вместо `Date.parse(res.call.expires_at)` — `parseExpiresAt(...)`; при `NaN` окно считается истёкшим: `expiresAt` = 0 (отсчёт сразу даёт `expired`, `secondsLeft` → как у истёкшего окна). Докстринги файла («`invalid` dead end — «Начать заново»», «Позвонить ещё раз», «Начать заново») — переписать под «Обновить» в обеих мёртвых фазах.

Тесты `useCallAuth.test.tsx` (добавить): наивная строка `2026-11-29T12:00:00` → `Date.parse("2026-11-29T12:00:00Z")`; `2026-11-29T12:00:00+03:00` → `Date.parse("2026-11-29T12:00:00+03:00")` (без двойного сдвига); с `Z` — без изменений; мусор → `NaN`, и на хуке: ответ initiate с `expires_at: "garbage"` → сразу `phase === "expired"`. Наивный кейс должен быть дискриминирующим: файл первым оператором ставит `process.env.TZ = "Europe/Moscow"` и проверяет предусловие `new Date(0).getTimezoneOffset() === -180`; если воркер vitest игнорирует TZ — зафиксировать это в отчёте (кейс с «+03:00» остаётся дискриминирующим на любом раннере).

DoD: RED (тесты падают на main) → GREEN; `pnpm exec vitest run app/lib/__tests__/phones.test.ts app/lib/__tests__/contacts.test.ts app/hooks/__tests__/useCallAuth.test.tsx`; `pnpm run type-check`.

---

## Task 2: `useCabinetAuth` — ошибки телефона, `rewriteTrunk8`, модель истории

### Classification: standard

### Dispatch:
1. `phoneError` + `rewriteTrunk8` + тесты + фикстура `cabinet.tsx` — @frontend-coder — vitest `useCabinetAuth` + `pnpm run type-check`
2. Модель истории (модуль + хук + `router.replace`) + тесты — @frontend-coder — vitest `useCabinetAuth` + `cabinet.test.tsx`

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9, абзац «История браузера»
- `docs/domain-rules/auth.md` — метод «звонок», сессии без ротации
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы:
- `frontend/web/app/hooks/useCabinetAuth.ts`
- `frontend/web/app/lib/cabinetAuthHistory.ts` — НОВЫЙ
- `frontend/web/app/hooks/__tests__/useCabinetAuth.test.tsx` — НОВЫЙ (renderHook + `createQueryWrapper()` из `app/__tests__/fixtures/cabinet.tsx`, мок `@memo/api-client` по образцу `app/__tests__/cabinet.test.tsx`)
- `frontend/web/app/__tests__/fixtures/cabinet.tsx` — в `cabinetAuthValue` добавить `phoneError: null`
- `frontend/web/app/cabinet/page.tsx` — только проверка/правка редиректа и докстринг

**Субзадача 1 — телефон.** В `CabinetAuth` появляется `phoneError: string | null`; `setPhone` очищает ошибку при каждом вводе. Экспортировать чистую `rewriteTrunk8(phone: string): string`: номер из 11 цифр с ведущей «8» → `maskRuPhone("+7" + национальная часть)` («+7 999 123-45-67»); иначе — без изменений. `submitPhone`: `normalized = rewriteTrunk8(phone)`; пусто → `phoneError = "Введите номер телефона"`; `!isValidPhoneNumber(normalized, "RU")` → `"Некорректный номер — введите его в формате +7 999 123-45-67"`; иначе `setPhone(normalized)`, `phoneError = null`, `step = "auth"`. `handleLogout` — также `setPhoneError(null)`. `backToPhone` — сброс otp и ошибки, `step = "login"`. Докстринг хука (рев.8, «prechoice», «phone → auth step flow») — переписать под рев.9; докстринг `app/cabinet/page.tsx` («phone → code») — тоже.

Тесты: пустой сабмит → «Введите номер телефона»; невалидный («+7 999») → текст с форматом маски; валидный → `step === "auth"`, `phoneError === null`; ввод стирает ошибку; логаут стирает ошибку; «8 999 123-45-67» → `step === "auth"` и `phone === "+7 999 123-45-67"`; «89991234567» → то же; «+79991234567» → без изменений.

**Субзадача 2 — история.** Модуль `app/lib/cabinetAuthHistory.ts`:

```ts
export function pushCabinetAuthMarker(): void        // history.pushState({ memoCabinetAuthStep: true }, "")
export function isCabinetAuthMarker(state: unknown): boolean   // state?.memoCabinetAuthStep === true
export function extinguishCabinetAuthMarker(): void   // если history.state — маркер → history.replaceState(null, "")
```

Правила (R1–R5):
- **R1.** Успешный `submitPhone` → `pushCabinetAuthMarker()`.
- **R2.** `popstate`: если хук на шаге `auth` → полный сброс (otp, ошибка, `step = "login"`); если `isCabinetAuthMarker(event.state)` (пришли «Вперёд» на запись-маркер) → `extinguishCabinetAuthMarker()`, шаг остаётся `login`. Иначе — ничего. Восстановление из истории НИКОГДА не инициирует звонок и не возвращает шаг `auth`.
- **R3.** `handleAuthConfirmed`: `authDoneRef.current = true`; если `history.state` — маркер → `pendingRefreshRef.current = true; history.back()` — запись поглощается, а `session.refresh()` вызывается ИЗ обработчика `popstate` (когда `pendingRefreshRef` установлен; после вызова сбрасывается), страховка — таймер 1000 мс, запускающий refresh, если popstate так и не пришёл; если текущая запись не маркер → `session.refresh()` сразу. Пока `authDoneRef.current` — `popstate` ничего не сбрасывает (ветка refresh стоит первой). Порядок «сначала popstate, потом refresh» обязателен: редирект страницы (`router.replace`) срабатывает только после refresh, поэтому не может опередить обход истории и быть отменён им. `handleLogout` сбрасывает `authDoneRef`.
- **R4.** `backToPhone`: если `history.state` — маркер → `history.back()` (запись съедается сразу, следующий Back не «пропадает»).
- **R5.** Монтирование: `extinguishCabinetAuthMarker()` (маркер без живого шага `auth` — например после F5 — гасится), подписка на `popstate`, отписка при размонтировании.

Редирект после входа в `app/cabinet/page.tsx` — `router.replace("/cabinet/records")` (если сейчас push — заменить); докстринг страницы обновить.

Тесты (jsdom: реальные `history.back()/forward()` + `waitFor`; если окружение не шлёт popstate при обходе — диспатчить `new PopStateEvent("popstate", { state })` вручную с состоянием входа, в который пришли): R1 — после валидного сабмита `history.state.memoCabinetAuthStep === true`; R2 Back — `history.back()` → шаг `login`, otp сброшен, `phoneError === null`, мок initiate не вызывался; R2 Forward — `history.forward()` → шаг `login`, `history.state === null`; R5 F5 — `pushState` маркера и свежий renderHook → шаг `login`, мок initiate не вызывался, `history.state === null`; R3 — при подтверждении `history.back()` вызван, `session.refresh` вызван строго после popstate (после `history.back()` + await popstate), шаг не возвращается в `login`, повторный popstate refresh не дублирует; страховочный таймер — при отсутствии popstate refresh вызывается через 1000 мс; R4 — `backToPhone` вызывает `history.back()`; чужой popstate на шаге `login` — телефон не меняется.

DoD: RED → GREEN; `pnpm exec vitest run app/hooks/__tests__/useCabinetAuth.test.tsx app/__tests__/cabinet.test.tsx`; `pnpm run type-check`.

---

## Task 3: `AuthCallScreen` — tel-кнопка, «Обновить» в обеих мёртвых фазах

### Classification: standard

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9, US-5
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы: `frontend/web/app/ui/AuthCallScreen.tsx`, `frontend/web/app/ui/__tests__/AuthCallScreen.test.tsx` (переписать).

Пропсы: `{ phone; pretty; secondsLeft: number | null; phase; initiating; onRetry: () => void; onBack?: () => void }` — `onRestart` и `onOtherMethod` удалить, `onBack` опционален (стрелка «←», `aria-label="Назад"`, рендерится только при нём).

- `phase === "calling"`: номер — primary tel-кнопка `<a href="tel:+7XXXXXXXXXX" data-testid="auth-call-number">` в стиле основной кнопки, с inline-SVG иконкой трубки (`aria-hidden`), видимый текст `pretty`; `focus-visible` кольцо; подсказка о бесплатном звонке остаётся; подсказка-дубль заголовка удалена; таймер `auth-call-timer` — вне aria-live как сейчас.
- `expired` и `invalid`: на месте таймера — сообщение («Время вышло» / «Проверка недействительна — обновите, чтобы получить новый номер»), `text-sm`, цвет `#C8503C`, `role="status"`; вместо tel-кнопки — `<Button data-testid="auth-call-refresh" onClick={onRetry} disabled={initiating}>Обновить</Button>`; элемента `auth-call-number` в DOM нет.
- Слот `role="status"` (`data-testid="auth-call-status"`) — один и постоянный во всех фазах (в `calling` — пустой), наполняется текстом при смене фазы.
- Кнопки «Позвонить ещё раз» и «Начать заново» — удалены; докстринги пропсов переписаны.

Тесты (переписать; поиск — по роли/тексту, testid — контракт e2e): tel-кнопка — ссылка с `href="tel:+79991234567"`, testid `auth-call-number`, содержит `svg` и текст «+7 999 123-45-67»; обстоятельства звонка (без удалённого дубля); окно мм:сс; таймер вне aria-live; **инверсия старого утверждения**: в `expired` и в `invalid` номера нет (`queryByTestId("auth-call-number")` → null) и есть `getByRole("button", { name: "Обновить" })` с testid `auth-call-refresh`; «Время вышло» и текст invalid — через `getByRole("status")`; слот `auth-call-status` существует в `calling` (пустой); «Обновить» дизейблен при `initiating`; текстов «Позвонить ещё раз»/«Начать заново» нет; стрелка «Назад» без `onBack` отсутствует, с `onBack` есть и вызывает его.

DoD: RED → GREEN; `pnpm exec vitest run app/ui/__tests__/AuthCallScreen.test.tsx`; `pnpm run type-check`. Чтобы типы оставались зелёными, в этой же задаче минимально поправить место вызова в `frontend/web/app/ui/AuthScreen.tsx` (убрать удалённые пропсы, передать `onBack={onBack}` — проп `backButton` приходит в Task 4). `AuthScreen.test.tsx` переписывается в Task 4 и между Task 3 и Task 4 может быть красным — это ожидаемо.

---

## Task 4: `AuthScreen` — старт view=call, каркас, провал «Обновить», `backButton`

### Classification: standard

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы: `frontend/web/app/ui/AuthScreen.tsx`, `frontend/web/app/ui/__tests__/AuthScreen.test.tsx` (переписать).

Пропсы: `backButton?: boolean` (default `true`), `contactMessage?: string` (optional, deprecated — никуда не передаётся до #648), остальные как сейчас.

- Начальное `view`: `initialMethod === "call" ? "call" : initialMethod === "sms" ? "sms" : "picker"` — с `initialMethod="call"` пикер не рендерится ни кадра; авто-initiate один раз при монтировании — как сейчас.
- При `view === "call"`: `call.call === null && !call.error && call.phase === "initiating"` → каркас `data-testid="auth-call-launching"` с текстом «Запускаем звонок…» внутри рамки экрана звонка; `call.call === null && call.error` → рамка звонкового экрана с ошибкой в существующем канале (`data-testid="otp-step-error"`, `role="alert"`) + `<Button data-testid="auth-call-refresh" onClick={retry}>Обновить</Button>`, пикера в DOM нет; `call.call !== null` → `<AuthCallScreen … onRetry={call.retry} onBack={backButton ? onBack : undefined} />`.
- `toScreenPhase(phase, previousDead: "expired" | "invalid" = "expired")`: `expired`/`invalid` → себя; `initiating` → `previousDead`; остальное → `"calling"`. Экран помнит последнюю мёртвую фазу (ref) — пока «Обновить» в полёте, сообщение не меняется, кнопка дизейблена.
- `backButton`: стрелка «←» (`aria-label="Назад"`, → `onBack`) на экране звонка и в каркасе — только при `backButton`.
- Нижняя полоса (все view): справа `<button type="button" data-testid="auth-contact-toggle">Связаться с нами</button>` → раскрытие `<AuthContactChannels />` (без пропа `message`); при `!backButton` слева `<button type="button" data-testid="auth-back-to-phone">← Вернуться к вводу телефона</button>` → `onBack`. Надпись «Связаться» везде заменяется на «Связаться с нами».
- Докстринги «differ ONLY in context», «refusal keeps the picker», `toScreenPhase`, «rev.8 prechoice» — переписать под рев.9.

Тесты (переписать): пикер при `initialMethod` null; «Связаться с нами» раскрывает статичный список контактов; пустой реестр → «Вход временно недоступен» (форма записи); недоступный звонок скрыт в пикере; initiate → экран звонка; `onCallConfirmed` один раз; стрелка → `onBack`; **провал initiate 503** → `otp-step-error` виден, `auth-call-refresh` есть, `queryByTestId("auth-method-picker")` → null, номера нет; клик «Обновить» → второй initiate → экран звонка; **404 на опросе** → invalid → «Обновить», без «Начать заново»; ветка SMS → стрелка в пикер; **`initialMethod="call"`** — в первом синхронном рендере пикера нет, виден каркас `auth-call-launching` с «Запускаем звонок…» (до резолва промиса initiate), затем `auth-call-screen`; **`backButton={false}`** — стрелки «Назад» нет в каркасе и на экране, «← Вернуться к вводу телефона» есть и вызывает `onBack`; по умолчанию стрелка есть; `toScreenPhase` — терминальные → себя, `initiating` → `previousDead`, `calling`/`confirmed` → `"calling"`; «выход» → `onBack`.

DoD: RED → GREEN; `pnpm exec vitest run app/ui/__tests__/AuthScreen.test.tsx`; `pnpm run type-check`.

---

## Task 5: `AuthContactChannels` — статичный список контактов

### Classification: small

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9 (контакты)
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы: `frontend/web/app/ui/AuthContactChannels.tsx`, `frontend/web/app/ui/__tests__/AuthContactChannels.test.tsx` (переписать), `frontend/web/app/lib/contacts.ts` (удалить env-функции `telegramContact`/`whatsappContact`/`telegramLink`/`whatsappLink` и докстринг «Скопировать текст»), `frontend/web/.env.example` (удалить блок `NEXT_PUBLIC_CONTACT_*` с комментариями), `frontend/web/scripts/e2e-stack.sh` (удалить экспорт `NEXT_PUBLIC_CONTACT_*` и комментарии к нему, строки ~16 и ~228–234).

`AuthContactChannels({ message?: string })` — `message` deprecated (игнорируется; в докстринге — «до #648»). Рендер: `<div data-testid="auth-contact-channels">` с заголовком «Всегда на связи:» и тремя ссылками из констант `@/app/lib/contacts`: телефон `<a href={CONTACT_PHONE_TEL}>{CONTACT_PHONE_PRETTY}</a>`, `<a href={CONTACT_MAX_URL} target="_blank" rel="noopener noreferrer">Max</a>`, `<a href={CONTACT_TELEGRAM_URL} target="_blank" rel="noopener noreferrer">Telegram</a>`. Кнопки копирования (`auth-contact-copy`) и механики «сообщение + Скопировать текст» нет. Докстринг «copy button remains» — переписать. Перед удалением env-функций — `grep -rn "telegramLink\|whatsappLink\|telegramContact\|whatsappContact" frontend/web/app frontend/web/e2e` → потребителей нет (фикстура `E2E_CONTACT_*` в `e2e/fixtures/callcheck.ts` читает `process.env` напрямую — её удаляет Task 9, здесь не трогать).

Тесты (переписать): три ссылки с точными href; у Max и Telegram `target="_blank"` и `rel="noopener noreferrer"`; `auth-contact-copy` нет; проп `message` игнорируется (дерево одинаково при любом значении); заголовок «Всегда на связи:».

DoD: RED → GREEN; `pnpm exec vitest run app/ui/__tests__/AuthContactChannels.test.tsx app/lib/__tests__/contacts.test.ts`; `pnpm run type-check`.

---

## Task 6: `CabinetLogin` — одна кнопка; пикер без `selected`; кабинетные тесты

### Classification: standard

### Dispatch:
1. `CabinetLogin.tsx` + `cabinet.test.tsx` — @frontend-coder — vitest `cabinet` + `pnpm run type-check`
2. `AuthMethodPicker.tsx` (удалить мёртвый проп `selected`) + `AuthMethodPicker.test.tsx` + `cabinet-records/payments/photos.test.tsx` — @frontend-coder — vitest этих файлов

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9, US-2
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы:
- `frontend/web/app/ui/CabinetLogin.tsx`
- `frontend/web/app/__tests__/cabinet.test.tsx` (переписать вход)
- `frontend/web/app/ui/AuthMethodPicker.tsx`, `frontend/web/app/ui/__tests__/AuthMethodPicker.test.tsx`
- `frontend/web/app/__tests__/cabinet-records.test.tsx`, `cabinet-payments.test.tsx`, `cabinet-photos.test.tsx`
- `frontend/web/app/__tests__/fixtures/cabinet.tsx` (докстринг рев.8, ~строка 134)

**Субзадача 1.** `CabinetLogin`: убрать `useAuthMethods()` (prefetch реестра), инлайн-пикер и текст «Как подтвердить телефон…». Форма (`mt-6`): `<input type="tel" inputMode="tel" data-testid="cabinet-phone-input" value={auth.phone} onChange={e => auth.setPhone(maskRuPhone(e.target.value))} placeholder="+7 999 123-45-67" aria-invalid={!!auth.phoneError} aria-describedby={auth.phoneError ? "cabinet-phone-error" : undefined}>`; ошибка `<p id="cabinet-phone-error" data-testid="cabinet-phone-error" role="alert">` (`text-sm`, `#C8503C`); `<Button type="submit" data-testid="cabinet-phone-submit">Подтвердить звонком</Button>`; сабмит: `auth.setPreferredMethod("call"); auth.submitPhone();` (батчатся). На шаге `auth` — `<div className="mt-6"><AuthScreen initialMethod={auth.preferredMethod} backButton={false} … /></div>` (отступ от заголовка «Личный кабинет»). Реестр методов форма не читает — кнопка безусловна (решение B1). Докстринг рев.8 — переписать.

Тесты `cabinet.test.tsx` (анонимный блок переписать): нет кнопки «Войти» (`queryByRole("button", { name: "Войти" })` → null), нет `auth-method-picker`; кнопка `cabinet-phone-submit` с текстом «Подтвердить звонком»; маска: ввод «89991234567» → «8 999 123-45-67», «79991234567» → «+7 999 123-45-67», «+79991234567» → «+7 999 123-45-67», «89991234567899» → 10 цифр; ошибки: пустой сабмит → «Введите номер телефона» в `cabinet-phone-error` и `aria-invalid="true"`; невалидный → текст с форматом маски; ввод стирает ошибку; валидный сабмит с «8 …» → шаг auth, мок initiate вызван с «+79991234567» (на проводе), каркас `auth-call-launching` виден, пока промис initiate не резолвнулся, затем `auth-call-screen`; **popstate «Назад»**: `history.back()` → снова форма, `auth-call-screen` нет. Удалить кейсы пикера (picker on load, mirror registry, preselect ×3) и кейсы SMS-ветки кабинета (login flow US-5 через «Войти»/пикер): после рев.9 SMS-ветка из кабинета недостижима (нет пикера, `preferredMethod="sms"` выставить некому) — она покрыта `AuthScreen.test.tsx`; API хука (`verifyCode`) не меняется. Вход звонком US-2 — через сабмит (call → poll → redirect); «Связаться с нами» — панель со статичным списком.

**Субзадача 2.** Удалить проп `selected` из `AuthMethodPicker` (после субзадачи 1 потребителей нет) и его кейсы из теста; докстринги «prechoice/„Войти“» → рев.9. В `cabinet-records/payments/photos.test.tsx` анонимные кейсы «ждут «Войти»» → ждать `cabinet-phone-submit` («Подтвердить звонком»), без «Войти» и пикера; докстринги рев.8 обновить.

DoD: RED → GREEN; `pnpm exec vitest run app/__tests__/cabinet.test.tsx app/ui/__tests__/AuthMethodPicker.test.tsx app/__tests__/cabinet-records.test.tsx app/__tests__/cabinet-payments.test.tsx app/__tests__/cabinet-photos.test.tsx`; `pnpm run type-check`.

---

## Task 7: `BookingActivityOverlay` — без текста заявки, «Обновить» в отказах

### Classification: standard

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — §Фронт web рев.9, US-1, US-4, US-5
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы: `frontend/web/app/ui/BookingActivityOverlay.tsx`, `frontend/web/app/ui/__tests__/BookingOverlay.test.tsx`.

- Удалить мёртвый `buildContactMessage` и пропуск `contactMessage` в `<AuthScreen>`; в форме записи `AuthScreen` работает с `backButton` по умолчанию (стрелка → `handleAuthBack`, возврат в пикер — как сейчас).
- Докстринги «step was renamed otp → auth», «Call-check confirmed (#593)» — привести к рев.9 (без «Связаться» с текстом заявки).

Тесты: «auth step anonymous» (пикер) — без изменений; «вход звонком»: экран звонка (tel-кнопка, без удалённого дубля подсказки, таймер), «Связаться с нами» → статичный список из трёх ссылок (без текста заявки и без `auth-contact-copy`), пустой реестр → «Вход временно недоступен» (без изменений), initiate 503 → рамка провала («Обновить», без пикера); «refusal/retry»: retry → «Обновить» из рамки провала и из `expired`; 404 → invalid → «Обновить» (без «Начать заново»); остальные блоки (тарифы, посетители, форма, SMS-код, лимит суммы) — не трогать.

DoD: RED → GREEN; `pnpm exec vitest run app/ui/__tests__/BookingOverlay.test.tsx`; `pnpm run type-check`.

---

## Task 8: `PageHeader`, симметричный отступ, абсолютные якоря меню

### Classification: standard

### Dispatch:
1. `PageHeader.tsx` + 6 публичных страниц — @frontend-coder — `pnpm run type-check` + vitest `pages.test.tsx`, `HamburgerMenu.test.tsx`
2. 4 страницы кабинета + якоря `HamburgerMenu` + `HamburgerMenu.test.tsx` — @frontend-coder — `pnpm run type-check` + vitest кабинета и `HamburgerMenu`

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — без изменений, для контекста
- `.opencode/skills/vitest-playwright-patterns/SKILL.md`

Файлы: НОВЫЙ `frontend/web/app/ui/PageHeader.tsx`; `frontend/web/app/about/page.tsx`, `locations/page.tsx`, `services/page.tsx`, `shop/page.tsx`, `corporate/page.tsx`, `pleinair/page.tsx`; `frontend/web/app/cabinet/page.tsx`, `cabinet/records/page.tsx`, `cabinet/payments/page.tsx`, `cabinet/photos/page.tsx`; `frontend/web/app/ui/HamburgerMenu.tsx`, `frontend/web/app/ui/__tests__/HamburgerMenu.test.tsx`. Главную (`frontend/web/app/page.tsx`) — НЕ трогать.

**Субзадача 1.** `PageHeader` — `Header` + `useState(false)` меню + `<HamburgerMenu isOpen onClose>`; экспорт `PageHeader`. На 6 публичных страницах: `import { PageHeader } from "@/app/ui/PageHeader"` (алиас, не относительный путь) и `<PageHeader />` вместо голого `<Header />`; обёртка `px-4 py-8 pt-20` → `px-4 py-8`.

**Субзадача 2.** То же на 4 страницах кабинета (алиас `@/app/ui/PageHeader` на всех четырёх), `pt-20` убрать (`px-4 py-8 max-w-md mx-auto` / `max-w-2xl mx-auto`). В `HamburgerMenu` hrefs → `/#services`, `/#studios`, `/#plein-air`, `/#corporate`, `/#shop`, `/#about` («Личный кабинет» — `/cabinet` без изменений). Существующие ассерты href в `HamburgerMenu.test.tsx` обновить.

**Тесты PageHeader/меню на 10 страницах — НЕ пишем** (решение владельца: поведение проверено на стенде). Существующие сюиты должны остаться зелёными (`pages.test.tsx` проверяет `role="banner"` — `PageHeader` его сохраняет); если существующий ассерт ломается о `PageHeader` — минимальная правка ассерта, новые тесты не добавлять.

DoD: `pnpm run type-check`; `pnpm exec vitest run app/__tests__/pages.test.tsx app/ui/__tests__/HamburgerMenu.test.tsx app/__tests__/cabinet.test.tsx app/__tests__/cabinet-records.test.tsx app/__tests__/cabinet-payments.test.tsx app/__tests__/cabinet-photos.test.tsx`.

---

## Task 9: web e2e — развилка кабинет/запись, «Обновить», invalid через повторный initiate

### Classification: standard

### Required Docs
- `docs/specs/2026-11-11-auth-callcheck-design.md` — US-1, US-2, US-4, US-5 (рев.9)
- `.opencode/skills/vitest-playwright-patterns/SKILL.md` — Playwright, Full Cycle
- `frontend/web/e2e/fixtures/callcheck.ts` — текущие помощники

Файлы: `frontend/web/e2e/fixtures/callcheck.ts`, `frontend/web/e2e/booking-callcheck.spec.ts`, `frontend/web/e2e/cabinet-callcheck.spec.ts`, `frontend/web/e2e/cabinet-smoke.spec.ts`, `frontend/web/e2e/cabinet-records.spec.ts`.

- `fixtures/callcheck.ts`: `initiateViaUi(page)` → развилка `initiateViaUi(page, flow: "booking" | "cabinet", phone)` — booking: клик `auth-method-call` (пикер остаётся); cabinet: заполнить `cabinet-phone-input` и кликнуть `cabinet-phone-submit` (запуск по сабмиту); захват ответа initiate — как сейчас. Удалить `E2E_CONTACT_TELEGRAM`/`E2E_CONTACT_WHATSAPP`.
- `booking-callcheck.spec.ts`: US-1 — вместо старой подсказки ассерт tel-кнопки `auth-call-number` (href `tel:+7…`, видимый номер «+7 …»); US-4 — «Связаться с нами» раскрывает статичный список (три ссылки с точными href), без `auth-contact-copy` и без текста заявки.
- `cabinet-callcheck.spec.ts`: US-2 — на `/cabinet` нет пикера; телефон + `cabinet-phone-submit` → `auth-call-launching` → `auth-call-screen` → имитация звонка → «Мои записи». US-5 — истечение через `backdateAuthCallWindow` → «Время вышло» (`role="status"`) + «Обновить» (`auth-call-refresh`), номера нет → клик → новый экран звонка → имитация → подтверждено. **US-5b (A.4): invalid только через повторный initiate** — после первого initiate повторный `POST /api/v1/auth/call/initiate` с тем же телефоном и `Origin` web (по образцу `imitateDevCall`) → очередной опрос страницы получает 404 → «Проверка недействительна — обновите, чтобы получить новый номер» + «Обновить», номера нет → клик → новый экран звонка. Недействительность естественным истечением не проверять.
- `cabinet-smoke.spec.ts`: анонимный `/cabinet` — форма с `cabinet-phone-submit`, без `auth-method-picker`.
- `cabinet-records.spec.ts`: кейс «login form on /cabinet/records» — ждёт «Подтвердить звонком» вместо «Войти».

Прогон: `pnpm run test:e2e:stack e2e/booking-callcheck.spec.ts e2e/cabinet-callcheck.spec.ts e2e/cabinet-smoke.spec.ts e2e/cabinet-records.spec.ts` (стек поднимает бекенд с дев-транспортом звонка; `expires_at` на проводе — наивный UTC от реального бекенда). Итог — количества pass/fail в отчёте.

DoD: 4 спеки зелёные локально; `pnpm run type-check`.

---

## Task 10: Полная верификация web и гигиена

### Classification: standard

### Dispatch:
1. Юнит + типы + линт — @tester — `pnpm run lint`, `pnpm run type-check`, `pnpm run test` (весь vitest)
2. Полный web e2e вручную (CI не гоняет — #652) — @tester — `pnpm run test:e2e:stack` (все спеки), отчёт `results.json` + количества; результат прикладывается к PR

### Required Docs
- `.opencode/skills/dev-workflow/SKILL.md`

Гигиена (после п. 1): `grep -rn "Позвонить ещё раз\|Начать заново\|Скопировать текст\|differ ONLY in context\|refusal keeps the picker\|copy button remains\|prechoice\|phone → code\|step was renamed\|Call-check confirmed\|rev\.8\|рев\.8" frontend/web/app frontend/web/e2e frontend/web/.env.example frontend/web/scripts` → пусто. Остатки → точечная правка кодером (максимум 2 итерации), затем повторный grep.

DoD: lint/type-check/vitest — зелёные (указать количество); полный web e2e — зелёный (указать pass/fail); grep гигиены пуст.
