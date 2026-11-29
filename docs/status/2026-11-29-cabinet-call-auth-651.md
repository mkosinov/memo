# GH #651 — Посадка упрощённого входа в кабинет и экран звонка (web)

- **Date**: 2026-11-29
- **Branch**: `651-cabinet-call-auth` (base `4121582a` = main на
  момент старта IMPL; HEAD `583bc66a`)
- **Status**: Completed — IMPL завершён (11/11 задач); PR pending —
  CI-watch/merge на finishing/@manager
- **Range**: base `4121582a` — 17 коммитов `d8d4154d..583bc66a`,
  50 файлов, +2477/−985 (3 docs, 9 `app/ui/**`, 10 страниц,
  5 hooks+lib, 14 юнит-тестов, 6 web-e2e, 3 env+scripts;
  `backend/**`, админка и api-client не тронуты)
- **Issue**: #651 — посадка упрощённого входа в кабинет и экран
  звонка. Кабинет-логин — одна кнопка «Подтвердить звонком» (без
  пикера методов и prefetch реестра, кнопка звонка без гейта по
  реестру), экран звонка рев.9 (tel-кнопка в primary-стиле,
  «Обновить» в обеих мёртвых фазах, постоянный `role="status"` слот,
  опциональная стрелка «Назад»), статичный список контактов «Связаться
  с нами» (без текста заявки), правила истории браузера, симметричный
  `py-8` на страницах с шапкой в потоке (кроме главной) через новый
  `PageHeader`, абсолютные якоря меню `/#…`
- **Спека**: `docs/specs/2026-11-11-auth-callcheck-design.md` — рев.9
  на ветке (`d813252f`, Task 0); источник — тело issue + 3 комментария
  (приоритет: решения владельца > сводка панели > тело); §Фронт web
  рев.9, US-1/US-2/US-4/US-5 (+ US-5b invalid), машинная строка VCC
  переписана под `cabinet-phone-submit`
- **План**: `docs/plans/2026-11-29-cabinet-call-auth-651-plan.md` —
  на ветке (`d8d4154d`); 11 задач + карта покрытия
- **Домен**: `docs/domain-rules/auth.md` — обновлён на ветке
  (Task 0, тот же `d813252f`)

## Что выполнено

Порядок исполнения по плану: 0 → 1 → 2a → 2b → 3 → 4 → 5 → 6a →
6b → 7 → 8a → 8b → 9 → 10.

1. **Спека рев.9 + домен (T0 docs `d813252f`)** — рев.9 спеки #593
   (посадка #651: одна кнопка без гейта по реестру — осознанное
   отклонение, «Обновить» в обеих мёртвых фазах, статичный список
   контактов, модель истории, `expires_at` как UTC, машинная строка
   VCC); синхронизированы дом-правила auth.
2. **Хелперы (T1 `5a669b24` + `4c1b39bc`)** — `maskRuPhone`
   (прогрессивная RU-маска), захардкоженные константы контактов,
   UTC-безопасный парсер `expires_at`; попутно удалён дублирующийся
   кейс `toCanonicalPhone`.
3. **`useCabinetAuth` (T2a `8c4d23d6`)** — валидация телефона с
   полем ошибки `phoneError`, нормализация `rewriteTrunk8`.
4. **Правила истории кабинета (T2b `7897ce7d`)** — новый
   `app/lib/cabinetAuthHistory.ts`: «Назад» с шага авторизации
   возвращает к форме телефона; восстановленные записи истории
   никогда не перезванивают.
5. **`AuthCallScreen` (T3 `44d3e520`)** — tel-кнопка в primary-стиле,
   «Обновить» в обеих мёртвых фазах, постоянный `role="status"` слот,
   опциональная стрелка «Назад».
6. **`AuthScreen` рев.9 (T4 `fe5a3db4`)** — call-first фрейм,
   ошибка + «Обновить», нижняя панель.
7. **`AuthContactChannels` (T5 `dc5c7c50`)** — статичный список
   контактов (телефон, Max, Telegram) без текста заявки.
8. **`CabinetLogin` — одна кнопка (T6a `2635954b`)** — маска, ошибка
   поля, сабмит без пикера методов и prefetch реестра;
   `cabinet.test.tsx` переписан под рев.9.
9. **Пикер и общий primary (T6b `dbbee43b` + `627ddb7a`)** — мёртвый
   проп `selected` пикера удалён (потребителей нет после рев.9);
   кабинетные тесты records/payments/photos ждут «Подтвердить
   звонком» вместо «Войти»; общий `PRIMARY_BUTTON_CLASSES` (с
   focus-visible ring) для `AuthScreen`/`AuthCallScreen`/`CabinetLogin`
   — копии классов устранены.
10. **`BookingActivityOverlay` (T7 `a8685e76`)** — «Связаться с нами»
    без текста заявки; initiate 503/expired/404 → «Обновить» без
    пикера; мёртвый `buildContactMessage` удалён.
11. **`PageHeader` (T8a `9530a958`)** — новый компонент шапки с
    состоянием гамбургер-меню; 6 публичных страниц переведены на
    `<PageHeader />` и симметричный `py-8` (без `pt-20`).
12. **Кабинетные страницы + якоря (T8b `9e04d8f9`)** — 4 страницы
    кабинета на `<PageHeader />`; якоря меню абсолютные
    `/#services…/#about` — работают с любой страницы.
13. **Web-e2e рев.9 (T9 `ace39379`)** — развилка кабинет/запись в
    `initiateViaUi`, US-5b invalid через повторный initiate, новые
    селекторы («Обновить», tel-кнопка); мёртвые `E2E_CONTACT_*` и
    env-контакты удалены (включая `.env.test`).
14. **Гигиена (T10 `583bc66a`)** — негативные строковые гарды юнит-
    тестов заменены исчерпывающими списками кнопок фаз (calling=[],
    мёртвые=[Обновить], 404-фрейм=[Назад, Обновить, Связаться с
    нами]), `toBeEmptyDOMElement` для пустого статус-слота, докстринг
    `globalSetup` уточнён (phone → SMS code → verify), мёртвый
    `CABINET_CONTACT_MESSAGE` из `CabinetLogin` удалён.

### Решения владельца (зафиксированы в спеке рев.9, не пересматриваются)

1. Кнопка звонка без гейта по реестру (осознанное отклонение —
   §Фронт web, риск №9).
2. `py-8` на всех страницах с шапкой в потоке, кроме главной.
3. Якоря меню абсолютные `/#…`.
4. Тест UTC-парсера + инверсионный тест написаны.
5. Тесты PageHeader/меню на 10 страницах сознательно НЕ написаны.
6. Web-e2e гоняются вручную и прикладываются к PR.

### Архитекторские решения IMPL (приняты в ране)

1. `maskRuPhone` — собственная прогрессивная RU-маска; `AsYouType`
   libphonenumber остаётся для иностранных кодов.
2. Правило истории R3 детерминировано: session refresh из popstate,
   фолбэк 1000 мс.
3. `Button` не пробрасывает `data-testid` → в
   `AuthScreen`/`AuthCallScreen`/`CabinetLogin` — сырой
   `<button>` с общим `PRIMARY_BUTTON_CLASSES`
   (`app/ui/primary-button.ts`, focus-visible ring включён).
4. Мёртвый сквозной проп `contactMessage` удалён из `CabinetLogin` и
   `BookingActivityOverlay`; deprecated-объявление пропа на
   `AuthScreen` остаётся до #648.
5. Негативные строковые гарды юнит-тестов заменены исчерпывающими
   по-фазными списками кнопок (гигиена T10).

## Верификация (финальные прогоны на HEAD `583bc66a`)

| Проверка | Результат |
| --- | --- |
| lint | **0 errors / 19 warnings** (все pre-existing на main; 3 принятых в тронутых файлах: `useCabinetAuth.ts:197` exhaustive-deps, `BookingActivityOverlay.tsx:133` exhaustive-deps, `:333` no-img-element) |
| type-check | clean |
| web vitest (весь) | 66 файлов / **642 теста** passed, 0 failed (68 с) |
| web e2e на свежем стеке (вручную, `pnpm run test:e2e:stack`) | 16 спеков / **37 тестов** passed, 0 failed, 0 flaky, 0 skipped (4 м 17 с, тег прогона 000513; артефакты `/tmp/opencode/web-e2e-full-results.json`, `web-e2e-full-summary.md`) |
| Гигиена (grep-список T10) | пусто |
| Visual compliance gate | **exit 0** — 1/1 машинная проверка (`/cabinet`: `cabinet-phone-submit` + `cabinet-phone-input` + «Подтвердить звонком»); 4 manual-строки — стенд-проверка владельца |
| Полный CI | гейт PR (manager-owned); web-e2e в CI не гоняются до #652 — прогон вручную, прикладывается к PR |

## Приёмка

- US-1/US-2/US-4/US-5 (+US-5b invalid) — web-e2e зелёные (ручной
  прогон 37/37).
- «Visual Compliance Checks» рев.9: машинная строка — exit 0;
  4 manual-строки остаются на стенд-проверку владельца (US-1 экран
  звонка в форме записи, US-2 экран звонка в кабинете, US-5 мёртвые
  фазы, US-4 список контактов).

## Behavioral Delta

Только `frontend/web`:

- кабинет: одна кнопка «Подтвердить звонком» вместо пикера методов;
  prefetch реестра убран; кнопка звонка без гейта по реестру;
- экран звонка рев.9: tel-кнопка в primary-стиле, «Обновить» в обеих
  мёртвых фазах, постоянный `role="status"` слот, опциональная
  стрелка «Назад»;
- «Связаться с нами»: статичный список контактов (телефон, Max,
  Telegram) без текста заявки;
- история браузера: «Назад» с шага авторизации возвращает к форме
  телефона; восстановленные записи не перезванивают;
- `expires_at` читается как UTC;
- шапка: симметричный `py-8` на всех страницах с шапкой в потоке,
  кроме главной (новый `PageHeader`); якоря меню абсолютные `/#…`.

Бэкенд, API-контракт и другие экраны не меняются.

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- #652 — включить web-e2e в CI.
- #648 — убрать deprecated-объявление пропа `contactMessage` на
  `AuthScreen`.
- `frontend/web/playwright.config.ts:39` — комментарий всё ещё
  «phone → code» (вне гигиены плана).
- 16 pre-existing eslint-ворнингов на main в нетронутых файлах.
- Якоря меню `/#services|studios|plein-air|corporate|shop|about` не
  имеют literal `id=`-целей по grep (pre-existing, владелец проверил
  на стенде по решению B3) — стоит проверить поведение скролла на
  стенде.

## PR-заметки

- `Closes #651` — только в описании PR (канон репо), в коммиты не
  пишется; issue закрывается PR IMPL-этапа.
- Спека (рев.9) и план (11 задач) идут в PR веткой (`d813252f`,
  `d8d4154d`); docser-коммит — только мета-доки (CHANGELOG.md, этот
  файл).
- Доска: карточка #651 остаётся в текущем статусе до создания PR
  (перевод в `PR (G7)` — на моменте `gh pr create`, не docser).

## Тронутые файлы — 50, группировка (`git diff --name-only main..HEAD`)

```
docs (3):
  docs/domain-rules/auth.md                                M
  docs/plans/2026-11-29-cabinet-call-auth-651-plan.md      A
  docs/specs/2026-11-11-auth-callcheck-design.md           M
web app UI (9):
  ui/AuthCallScreen.tsx, ui/AuthContactChannels.tsx,
  ui/AuthMethodPicker.tsx (мёртвый проп selected удалён),
  ui/AuthScreen.tsx, ui/BookingActivityOverlay.tsx,
  ui/CabinetLogin.tsx, ui/HamburgerMenu.tsx,
  ui/PageHeader.tsx (new), ui/primary-button.ts (new)
страницы (10):
  публичные: about, services, locations, pleinair, corporate, shop;
  кабинетные: cabinet, cabinet/records, cabinet/payments, cabinet/photos
hooks + lib (5):
  hooks/useCabinetAuth.ts, hooks/useCallAuth.ts,
  lib/cabinetAuthHistory.ts (new), lib/contacts.ts,
  lib/model/domain/phones.ts
юнит-тесты (14):
  app/__tests__: cabinet, cabinet-records, cabinet-payments,
    cabinet-photos, fixtures/cabinet.tsx;
  hooks/__tests__: useCabinetAuth (new), useCallAuth;
  lib/__tests__: contacts, phones (new);
  ui/__tests__: AuthCallScreen, AuthContactChannels, AuthScreen,
    BookingOverlay, HamburgerMenu
web-e2e (6):
  booking-callcheck.spec.ts, cabinet-callcheck.spec.ts,
  cabinet-records.spec.ts, cabinet-smoke.spec.ts,
  fixtures/callcheck.ts, globalSetup.ts
env + scripts (3):
  .env.example, .env.test (мёртвые E2E_CONTACT_* удалены),
  scripts/e2e-stack.sh
```

## References

- **GitHub Issue**: #651
- **Design Spec**: `docs/specs/2026-11-11-auth-callcheck-design.md`
  (рев.9 — ветка, `d813252f`)
- **Plan**: `docs/plans/2026-11-29-cabinet-call-auth-651-plan.md`
  (11 задач — ветка)
- **Смежные**: #593 (канон-спека callcheck — носитель рев.9), #648
  (deprecated `contactMessage`), #652 (web-e2e в CI), #513 (кабинет
  клиента), #499 §4.2 (шов OTP)
- **PR**: _(to be added after PR creation)_
