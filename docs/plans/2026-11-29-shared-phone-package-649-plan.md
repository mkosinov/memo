# План: телефонный пакет @memo/phone — единое поле, 9 стран, call-check (#649)

Дата: 2026-11-29 · Задача: mkosinov/memo#649 · Спека: `docs/specs/2026-11-29-shared-phone-package-649-design.md` (рев.7)

## Goal

Один дом телефонной логики: workspace-пакет `@memo/phone` (ядро + единый визуальный компонент поля с селектором и словарём 9 стран), подключённый к web и admin; call-check авторизации на бэкенде принимает все 9 стран в строго канонической форме E.164.

## Architecture

- `packages/phone` — два входа: ядро (страны, формат, канонизация, национальные цифры частичного ввода; без `'use client'`) и компоненты (`PhoneField`, `PhoneCountrySelect`; директива сохраняется banner-ом/плагином, тест на выживание в `dist`).
- Потребители: admin (~15 импортных точек + тайпед-поиск + гард записи), web (кабинет + `ContactForm`); строки состояния хуков не меняются — адаптеры `parseStoredPhone`/`phoneCompact` на границах.
- Бэкенд: `validate_canonical_phone` обобщается на словарь ISO (константа-зеркало, тест на 9 кодов), строго каноническая форма, `phonenumbers` — заслон до платного вызова провайдера; отказ провайдера 202 → 422 + per-IP учёт.
- Поведенческая дельта — в спеке (§Behavioral Delta); задачи ниже реализуют сценарии US-1…US-6 спеки.
- «Required Docs» — документы, которые исполнитель ЧИТАЕТ и соблюдает в задаче (канон: правила домена для сущностей, дизайн-система для UI), а не список к правке; правка документации в этой карточке — только Task 8.

## Tech Stack

TypeScript/React 18/Tailwind (токены обеих конфигов), tsup cjs+esm+dts (осознанно, конвенция репо), vitest (jsdom + Testing Library в пакете), libphonenumber-js `/min` ^1.13.4; бэкенд Python/FastAPI + `phonenumbers` (собственные .pyi), pytest.

---

## Task 1: Инфраструктура пакета и ядро

### Classification: large

Создать `packages/phone` по образцу `packages/api-client`: `package.json` (`private`, `main`/`module`/`types` на `dist`, `sideEffects: false`, `peerDependencies: react ^18`, dep `libphonenumber-js@^1.13.4`); devDependencies тестов — поимённо: `react-dom`, `@testing-library/react`, `@testing-library/dom`, `jsdom`, `@types/react` (для dts). `tsup.config.ts` с ДВУМЯ входами (`src/index.ts` — ядро, `src/components.ts` — компоненты, jsx, react externalized), vitest-конфиг с jsdom + Testing Library. Перенести в пакет: `countries.ts`, `format.ts` (дословно, импорты на `/min`), `phoneIsComplete` из админского `PhoneField.tsx` (имя экспорта сохраняется, семантика — строгая `isValidPhoneNumber`; потребители StaffModal/логин/ClientInfoTab зовут хелпер — критерий меняется в одной точке), web `toCanonicalPhone` (расширение: страна из разбора, словарь как allowlist, null вне словаря; кейсы KZ/RU-неоднозначности), НОВЫЙ экспорт `nationalDigitsOf(country, text)` — национальные цифры частичного ввода (обёртка `AsYouType`, из `PhoneInput` вместе с его augmentation-типизацией). Подключить: `"@memo/phone": "workspace:*"` + `paths` в tsconfig + алиасы в vitest-конфигах + путь пакета в content-списках tailwind — в ОБОИХ приложениях (web/admin). Тесты ядра (`countries.test`, `format.test`, web `phones.test` на канонизацию) переезжают в `packages/phone/__tests__` и зелёные; явный кейс KZ для `parseStoredPhone`/`compact` (не только для `toCanonicalPhone`).

### Required Docs

- `docs/domain-rules/clients.md` (заморозка семантики parseStoredPhone/formatPhoneDisplay, pristine-правило)
- `docs/design-system.md` (токены/палитра поля)

### Dispatch:

1. Каркас пакета + сборка + подключения в web/admin — @frontend-coder — верификация: `pnpm -r --filter @memo/phone build` зелёный, импорт `@memo/phone` из web/admin резолвится.
2. Ядро: countries/format/toCanonicalPhone/nationalDigitsOf + переезд тестов ядра — @frontend-coder — верификация: пакетный vitest зелёный (включая кейсы KZ-неоднозначности и вне-словарь → null).
3. Пакетная сюита прогоном — @tester — верификация: `vitest` пакета полностью зелёный.

---

## Task 2: Единый компонент поля в пакете

### Classification: large

Перенести `PhoneField.tsx` + `CountrySelect.tsx` в `packages/phone/src/components` (точка входа с `'use client'`; banner/плагин на компонентный вход; в ядерном входе директивы нет) и дополнить синтезом по спеке: ввод/вставка «+» разбирается как международный номер (известная страна → перепривязка, неизвестная → «без страны»); строка ошибки компонента с формулой «Некорректный номер — введите его в формате +{код} {шаблон страны}» (шаблон из словаря) и «Введите номер телефона» для пустого; триггер показа — заполнено или `submitted`; ошибка живёт до валидного ввода; `errorTestId`, постоянный узел `role="alert"`, `aria-invalid`/`aria-describedby`; валидность наружу — опциональный `onValidityChange`; строгая валидация `isValidPhoneNumber`; pristine-механика без изменений; канон-стиль стенда (фокус «кольцом», #C8503C); `inputTestId` сохранён. Тест-сюита поля (431 строка админки) переезжает в пакет с новыми кейсами: ввод с «+», формула текста ошибки по стране (RU/BY/KZ), различающая фикстура «possible, но не valid» (строится программно из метаданных) с точным утверждением текста, errorTestId/узел alert, pristine обходят строгую валидацию. Сборка: тест «директива есть в dist компонентного входа, отсутствует в ядерном».

### Required Docs

- `docs/design-system.md` (вид поля — канон стенда 29.11)
- `docs/domain-rules/clients.md` (pristine)

### Dispatch:

1. Компоненты + селектор с синтезом (ввод «+», строка ошибки, a11y, onValidityChange) — @frontend-coder — верификация: новые юнит-кейсы компонента зелёные.
2. Перенос и расширение тест-сюиты поля (431 строка + новые кейсы + фикстура) — @tester — верификация: полная пакетная сюита зелёная.
3. Сборка двух входов + banner директивы + dist-тест директивы — @frontend-coder — верификация: сборка зелёная, тест директивы зелёный.

**DoD:** поведенческие кейсы US-4 (эхо «8», ввод «+») покрыты на уровне юнитов — e2e-сценарий 4 проходит после Task 4+6.

---

## Task 3: Админка на пакет — без смены поведения, кроме двух осознанных

### Classification: large

Перевести ВСЕ точки импорта `format`/`countries` (~15, перечень фиксировать grep-ом до начала) на `@memo/phone`; удалить `frontend/admin/app/components/shared/phone/` (PhoneField/CountrySelect импортируются из пакета) без переходников. `PhoneInput` (тайпед-поиск) — на пакетный `nationalDigitsOf` (augmentation-типизация уходит из приложения); `NewRecordTab` — гард сабмита на пакетные хелперы (`parseStoredPhone` → валидность, хардкод «RU» уходит); `ClientInfoTab` — текст «возможно, он введён не полностью» → строгая формулировка («Некорректный номер…»-вид по образцу поля). Зависимость admin на libphonenumber-js удаляется из `package.json`. Прямые зависимости web на libphonenumber-js удаляются (покрытие пакетом). Критерий: вся админская сюита зелёная БЕЗ правок утверждений, кроме переезжающих в пакет (Task 2) и формулировки ClientInfoTab.

### Required Docs

- `docs/domain-rules/clients.md`
- `docs/design-system.md`

### Dispatch:

1. Волна импортных точек (grep-перечень,Groups по подсистемам: карточки/колонки, формы, мутации, логин) — @frontend-coder — верификация: typecheck админки зелёный.
2. Тайпед-поиск (nationalDigitsOf) + гард NewRecordTab + текст ClientInfoTab — @frontend-coder — верификация: `PhoneInput.test`, `NewRecordTab`-кейсы зелёные.
3. Удаление старых путей админки + зависимость admin на libphonenumber-js — @frontend-coder — верификация: `pnpm install` + typecheck админки зелёный (зависимость web снимается в Task 4, вместе с удалением её последнего потребителя `phones.ts`).
4. Полная админская сюита + admin e2e-шарды — @tester — верификация: полный suite админки зелёный (правки утверждений только в оговорённых местах), admin e2e зелёные.

**DoD:** E2E-сценарий 5 (админ: сотрудник/вход/поиск «8» и «+7»/карточки) проходит (admin e2e-шарды CI, RED-GREEN-REFACTOR).

---

## Task 4: Web — вход кабинета на единое поле

### Classification: standard

`CabinetLogin` переходит на поле пакета: `inputTestId="cabinet-phone-input"`, `errorTestId="cabinet-phone-error"`, `submitted` ставится при попытке сабмита; состояние `useCabinetAuth` остаётся строкой — адаптеры `parseStoredPhone` (входящее значение сессии) / `phoneCompact` (отправка); `onValidityChange` — источник отказа сабмита. Удалить `frontend/web/app/lib/model/domain/phones.ts` (маска `maskRuPhone` умирает; `toCanonicalPhone` живёт в пакете) и `rewriteTrunk8` из `useCabinetAuth` (тексты ошибок хука — тоже: показ теперь в поле); одновременно — снять прямую зависимость web на libphonenumber-js из `package.json` (последний потребитель `phones.ts` удалён). `useCallAuth` — импорт `toCanonicalPhone` из пакета (блокировка «не-RU → null» заменена словарём). Обновить `useCabinetAuth.test` (phoneCompact, тексты ушли в поле).

### Required Docs

- `docs/domain-rules/auth.md`
- `docs/design-system.md`

### Dispatch:

1. Кабинет + хуки + адаптеры + удаление phones.ts — @frontend-coder — верификация: `useCabinetAuth.test`, `CabinetLogin`-кейсы зелёные.
2. Юнит-прогон web (затронутые сюиты) — @tester — верификация: vitest web по затронутым сюитам зелёный.

**DoD:** E2E-сценарий 4 (вход кабинета с выбором Беларусь, полный путь на дев-транспорте) проходит (RED-GREEN-REFACTOR; ручной прогон web-e2e к PR — установленный порядок до #652).

---

## Task 5: Web — формы записи на единое поле

### Classification: standard

`ContactForm` встраивает поле пакета, НАРУЖНЫЙ строковый контракт сохраняется (пропы `phone`/`onPhoneChange` строковые — оверлеи не меняют хранение); внутренний адаптер строки↔`PhoneFieldValue`; `submitted`/`phoneReadOnly` прокидываются; readonly показывает телефон сессии форматированным (значение — канон); `onValidityChange` питается от поля; старые тексты «Обязательное поле» (телефон)/«Неверный формат номера» удаляются (у имени — остаются). Сабмит приватного и группового оверлеев нормализует `phoneCompact`-ом перед сборкой payload (идемпотентно). Обновить `ContactForm.test` (адаптер, гейт кнопки, новые тексты, момент показа) и `BookingOverlay.test` (значения в эхо-форме).

### Required Docs

- `docs/domain-rules/records.md`
- `docs/design-system.md`

### Dispatch:

1. ContactForm + адаптер + оверлейные сабмиты — @frontend-coder — верификация: `ContactForm.test` зелёный.
2. BookingOverlay-кейсы + e2e-фикстуры booking — @frontend-coder — верификация: `BookingOverlay.test` зелёный.
3. Затронутые web-сюиты — @tester — верификация: vitest web затронутых сюит зелёный.

**DoD:** E2E-сценарии 1–3 (приватная запись «8»-набор → «+375»-вставка; групповая; заблокированное поле вошедшего) проходят (RED-GREEN-REFACTOR; ручной прогон web-e2e к PR).

---

## Task 6: Бэкенд — initiate принимает 9 стран в строгой канонической форме

### Classification: large

`backend/src/domain/phones.py`: `validate_canonical_phone` обобщается — канонический E.164 страны из константы-словаря ISO (зеркало `countries.ts`, комментарий-связка), строго каноническая форма (переканонизация `phonenumbers` == вход посимвольно, иначе 422 `PHONE_INVALID`), внутри-страновая валидность `phonenumbers.is_valid_number`; `pretty_phone` остаётся ТОЛЬКО для сервисного номера провайдера (инвариант «+7…» — комментарий); `AuthCallInitiateRequest`/`AuthCallInfo` в `backend/src/schemas/auth.py` — docstrings/описания под 9 стран (call_phone остаётся описание сервисного «+7»); роутер — вызовы без изменений по именам. Зависимость `phonenumbers` в `backend/pyproject.toml` + `uv sync`. Транспорт sms.ru: номер без «+» (uniform для всех стран); ответ 202 провайдера → 422 `PHONE_INVALID` И учёт в per-IP счётчике гейта (как неудачная попытка). Тесты: initiate принимает каждую из 9 стран (каноническая форма), отвергает неканонические варианты форматирования того же номера 422, вне-словарь/мусор 422; KZ/RU «+7» оба принимаются; гейты: не-РФ номер упирается в 5/15 мин; тест зеркала словаря (9 ISO в константе); транспортный маппинг 202.

### Required Docs

- `docs/domain-rules/auth.md`
- `docs/domain-rules/service-layer.md`

### Dispatch:

1. Валидатор + константа словаря + pretty-инвариант — @backend-coder — верификация: юнит-тесты валидатора зелёные.
2. Схемы + роутер + `uv sync` (phonenumbers) — @backend-coder — верификация: typecheck/mypy зелёные.
3. Транспорт (202 → 422 + per-IP учёт) — @backend-coder — верификация: транспортные тесты зелёные.
4. Тест-сюита initiate (9 стран, неканонические формы, гейты не-РФ, зеркало) — @tester — верификация: полный бэкенд-сюит авторизации зелёный.

**DoD:** сценарий 6 (initiate: +375… успех; +124…/мусор → 422) проходит (backend-сюита CI, RED-GREEN-REFACTOR).

---

## Task 7: Верификация посадки

### Classification: small

Ручной прогон полного web-e2e (`frontend/web/scripts/test-e2e.sh`) — все спеки, результат приложить к PR (установленный порядок до посадки #652); визуальный гейт `scripts/visual-compliance-check.sh` по спеке (машинная строка /cabinet); e2e-сценарии US-1…US-4 прогнать по таблице спеки (US-5 — admin e2e в CI PR-события, US-6 — backend-сюита). Живая проба матчинга не-РФ — ВНЕ карточки (после мержа, звонящего организует юзер).

### Required Docs

- `docs/tests_workflow.md`

### Dispatch:

1. Полный ручной web-e2e + визуальный гейт + сводка к PR — @tester — верификация: 0 failed / 0 flaky, визуальный гейт exit 0.

---

## Task 8: Правила домена

### Classification: small

`docs/domain-rules/clients.md`: единый дом `@memo/phone` (ядро + поле; тайпед-поиск только в форме записи, на страницах входа его нет), компактный E.164 любой страны словаря для новых записей web, маска контактов — как сегодня (последние 4 цифры, код страны не виден), pristine-правило сохранено, полнота — строгая. `docs/domain-rules/auth.md`: initiate — канонический E.164 9 стран В СТРОГОЙ ФОРМЕ, отказ провайдера → 422 и в per-IP гейте, «номер клиенту строго +7» — про сервисный номер провайдера, ОТП-ветка +7 до v1.1.

### Required Docs

- `docs/domain-rules/clients.md`
- `docs/domain-rules/auth.md`

### Dispatch:

1. Оба файла одним заходом — @docser — верификация: сверка формулировок со спекой (§Документация).
