# План #680 — Свежие свободные места: событие брони обновляет сетку admin, возврат во вкладку web перечитывает сразу

Спека: `docs/specs/2026-12-03-fresh-slots-admin-push-web-poll-680-design.md` (в main, f56f14e0, ревизия 3). Поведенческая дельта — в спеке (§4), сценарии — §5, тесты — §6, риски — §7. Закрывается PR реализации.

Правки по отчётам план-ревьюера (03.12, три проходки) внесены: уточнён путь собственного добавления визита (перечитывание занятий приходит эхом события, хук не меняется); список юнит-тестов спеки §6 сверен с планом (`ServerEventsProvider.test.tsx` — без изменений); во втором e2e ожидаемое число мест равно числу созданных записей (спека §6 поправлена так же); полный юнит-набор admin с путём починки выявленных закреплений — в задаче 1 у тестировщика; закрепление опций в задаче 2 — частичное соответствие; задача 3 не заявляет закрытие риска 2 спеки. Правка после гейта C (03.12, слово юзера): приёмка web исполняется тестировщиком в конвейере, а не владельцем на каждом PR — спека §6 поправлена в том же коммите.

## Goal

Число занятых мест на карточке занятия в admin меняется сразу по событию сервера после любой записи о записи или визите — чужой брони с телефона, записи в другом окне, собственного действия сотрудника. В web расписание перечитывается в первую секунду после возврата во вкладку. Бэкенд, контракт событий и конфигурация nginx не меняются.

## Architecture

```mermaid
flowchart TD
    B["Бронь: телефон, другое окно или действие сотрудника"] --> S["Бэкенд фиксирует транзакцию и публикует событие: records + visits"]
    S --> P["Admin: push-канал доставляет кадр сразу"]
    P --> M["Карта связей admin: records и visits добавляют семейство activities"]
    M --> G["Сетка admin перечитывает неделю — новое число мест на карточке"]
    B --> W["Web: опрос раз в 60 с; свёрнутая вкладка — на паузе"]
    W --> V["Вкладка снова видима → запрос расписания перечитывается сразу"]
```

Правки — в двух существующих механизмах: карта связей admin (обслуживает и push-канал, и собственные действия сотрудника) и одна опция запроса web. Новых слоёв и новых эндпоинтов нет.

## Tech Stack

TypeScript, TanStack Query 5.100.14 (`@tanstack/react-query`), Next.js (admin, web); тесты: vitest + RTL (юнит), Playwright (admin e2e на стеке шарды, фикстуры `frontend/admin/e2e/fixtures/server-push.ts`; web e2e — регрессионный полный прогон и разовая приёмка тестировщика).

## Task 1: Admin — e2e «число мест на карточке» и каскад в карте связей

### Classification: standard

Файлы задачи (ровно 6): новый `frontend/admin/e2e/server-push-occupied.spec.ts`; `frontend/admin/lib/invalidate.ts`; `frontend/admin/__tests__/invalidate.test.ts`; `frontend/admin/__tests__/useRecordMutations.test.ts`; `frontend/admin/__tests__/useDeleteRecord.test.ts`; `docs/ARCHITECTURE.md`.

**A. e2e-спека `server-push-occupied.spec.ts` (новый файл).** Фикстура и импорты — как в `server-push-invalidation.spec.ts` (`serverPushPages` из `fixtures/server-push.ts`, `createTestActivity` / `createTestClient` / `createTestRecord` / `cleanupRecord` / `cleanup` из `fixtures/factories.ts`, `waitForScheduleReady` из `fixtures/helpers.ts`, `expectUpdateToast`, `expectNoOwnEchoToast`, `openFrameLogger`, `PUSH_WINDOW`, `uid`). В шапке — комментарий «GH #680, спека §6» и рецепт запуска на стеке шарды из шапки родственной спеки.

*Тест «внешняя запись» (US-1, US-2):*

1. Подготовка голым API: `createTestActivity(request, { capacity: 20, duration: 120 })` и `createTestClient(request)`. Обе величины — явные: длительность от 90 минут даёт карточку полного уровня, где видны и число мест, и кнопка быстрого добавления.
2. A открывает расписание эталонной недели и ждёт готовности — по образцу сценария С4 родственной спеки. Базовая линия: локатор `[data-testid="activity-<id>"]` видим и содержит текст `0/20` (образец утверждения — `occupied-calc.spec.ts`).
3. До записи вооружить на странице A ожидание ответа: URL содержит `/api/v1/activities`, метод GET, таймаут `PUSH_WINDOW`.
4. Действие: `createTestRecord(request, activity.id, client.id)` — запрос без заголовка вкладки, источник `null`.
5. Утверждения в окне push: ответ перечитывания недели имеет статус 200; карточка содержит `1/20` (`timeout: PUSH_WINDOW`); `expectUpdateToast(pageA)`.
6. Действие: `cleanupRecord(request, record.id)`. Утверждение в окне push: карточка содержит `0/20`.
7. Уборка в `finally`: запись (если не удалена в шаге 6), клиент, занятие.

*Тест «своя запись» (US-3):*

1. Та же подготовка (вместимость 20, длительность 120), тот же выход на сетку и базовая линия `0/20`.
2. `openFrameLogger(browser)` — журнал кадров для проверки подавления тоста.
3. `expectNoOwnEchoToast(pageA, log, doOwnWrite)` — собственная запись через быстрое добавление на карточке тестового занятия: кнопка `btn-quick-add` внутри `[data-testid="activity-<id>"]` (действующий `openAddTab` берёт первую попавшуюся карточку и не подходит). До клика вооружить на странице A ожидание ответа, URL которого содержит `/api/v1/records` и `activity_id=` (таймаут 10 с, ошибки проглатываются), — дословно приём частной функции `waitForModalRecords` из `fixtures/helpers.ts`; она не экспортирована, в спеке пишется строкой кода — сознательно без экспорта: экспорт расширял бы поверхность правки общих фикстур (седьмой файл). Если обычный клик по кнопке не срабатывает — `dispatchEvent('click')`. Заполнение и создание — по образцу `createRecordViaUI`: `input-phone`, `input-client-name`, ответ POST `/api/v1/records` со статусом 201. Каждый созданный объект (`id`, `client_id`) попадает в список теста — хелпер может повторить запись при помехе от параллельных тестов.
4. После хелпера — утверждение в окне push: карточка содержит `<число созданных записей>/20`.
5. Уборка в `finally`: все созданные записи, их клиенты, занятие; `log.close()`.

**Красный до исправления:** оба теста падают на утверждении роста числа мест — карточка остаётся `0/20` дольше окна push.

**B. Каскад в карте (`frontend/admin/lib/invalidate.ts`).** Значения: `records: [qk.records, qk.visitorsList, ['activities']]`, `visits: [qk.records, ['activities']]`. В комментарии `FAMILY RULES` — по одной строке-обоснованию у записей `records` и `visits`: «+ `['activities']` (GH #680: занятые места на карточке занятия считаются из записей)». Полного повторения правила в коде нет — оно живёт в `docs/ARCHITECTURE.md` (пункт D).

**C. Юнит-закрепления.**

- `invalidate.test.ts`: в таблице точных наборов — `records: [qk.records, qk.visitorsList, ['activities']]`, `visits: [qk.records, ['activities']]`; тест «invalidates each family prefix» для пары `['records', 'visits']` ожидает 3 вызова, включая `{ queryKey: ['activities'] }`; тест асинхронного варианта «resolves only after every family refetch has landed» ожидает 3 вызова.
- `useRecordMutations.test.ts`, тест `addPayment` — «invalidates record queries on success (no 5-key blanket; payments synced via helper)», строка с `expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['activities'] })`: утверждение переворачивается в `toHaveBeenCalledWith` — платёжный путь идёт через карту и получает лишнее перечитывание недели (риск 1 спеки, принято). Комментарий «No blanket 5-key» дополняется: перечитывание занятий — каскад карты, а не «молотковая» чистка.
- `useRecordMutations.test.ts`, тест `addVisit`: отрицательное утверждение про `['activities']` **остаётся**. Этот путь в хуке перечитывает только `['visitors', clientId]` и карту не вызывает — юнит-тест работает без канала событий. В приложении запрос недели после своего добавления визита всё равно появляется, как говорит риск 1 спеки: создание визита публикует сущность `visits`, эхо события приходит в ту же вкладку, и карта перечитывает занятия. Хук не меняется — спека §6 не добавляет перечитываний в хуки, каскад живёт только в карте.
- `useDeleteRecord.test.ts`, утверждение после фиксации отложенного удаления: `not.toHaveBeenCalledWith({ queryKey: ['activities'] })` переворачивается в `toHaveBeenCalledWith`; комментарий о наборе перечитываний дополняется `['activities']`.
- `ServerEventsProvider.test.tsx` не меняется: он закрепляет списки сущностей, передаваемые в `invalidateEntities`, а не семейства (спека §6: прогоняется, ожидается без изменений).

**D. Документация (`docs/ARCHITECTURE.md`).** В раздел «Server push invalidation channel», пункт **Payload**, после предложения про общую карту семейств — одно предложение на английском (язык раздела): record and visit writes also invalidate the `['activities']` family, because the grid card's `occupied` is server-derived from records (GH #680).

### Dispatch:

1. e2e-спека — @frontend-coder — `pnpm exec tsc --noEmit` в `frontend/admin` чистый; `pnpm exec playwright test e2e/server-push-occupied.spec.ts --list` с переменными стека шарды из шапки родственной спеки печатает 2 теста.
2. Красный прогон — @tester — на стеке шарды, до правки карты: оба теста падают на утверждении роста числа мест (карточка остаётся `0/20`); вывод прогона — в отчёт задачи.
3. Каскад, юнит-закрепления, документация — @frontend-coder — точечный прогон затронутых тестов зелёный: `pnpm exec vitest run __tests__/invalidate.test.ts __tests__/useRecordMutations.test.ts __tests__/useDeleteRecord.test.ts __tests__/ServerEventsProvider.test.tsx` в `frontend/admin`; `git diff --stat` показывает ровно 6 файлов задачи (больше — только если строка 4 вернула дополнительные тесты).
4. Зелёный прогон — @tester — на стеке шарды: `pnpm exec playwright test e2e/server-push-occupied.spec.ts` — 2 из 2 зелёные; сценарий С1 `server-push-invalidation.spec.ts` остаётся зелёным; полный юнит-набор admin (`pnpm test` в `frontend/admin`) зелёный. Если полный набор выявил ещё тесты, закрепляющие точный набор перечитываний, тестировщик возвращает их список в строку 3 (правка ожиданий под новый набор, без новых утверждений) и повторяет полный прогон здесь.

### Required Docs

- Спека §2–§3 (диагноз и решения), §6 (admin — юнит-тесты и e2e), §7 (риски 1–2).
- `docs/ARCHITECTURE.md`, раздел «Server push invalidation channel» — куда и на каком языке пишется правило.
- `frontend/admin/lib/invalidate.ts`, заголовок `FAMILY RULES` — связывающее правило «каскад семейства → эта таблица».
- Образцы: `frontend/admin/e2e/server-push-invalidation.spec.ts` (сценарии С1, С3, С4), `frontend/admin/e2e/fixtures/server-push.ts` (`expectNoOwnEchoToast`, `createRecordViaUI`), `frontend/admin/e2e/fixtures/helpers.ts` (`openAddTab` и его частный `waitForModalRecords`), `frontend/admin/e2e/occupied-calc.spec.ts` (текст счётчика).
- Доменные правила и дизайн-система не меняются.

### DoD

- E2E test for scenario US-1 passes (RED-GREEN-REFACTOR): «внешняя запись», `0/20` → `1/20`.
- E2E test for scenario US-2 passes (RED-GREEN-REFACTOR): «внешняя запись», удаление записи → `0/20`.
- E2E test for scenario US-3 passes (RED-GREEN-REFACTOR): «своя запись», рост без тоста «Данные обновлены».
- E2E test for scenario US-4 passes (регрессия): сценарий С1 родственной спеки.
- Полный юнит-набор admin зелёный; правило записано в `docs/ARCHITECTURE.md`.

## Task 2: Web — перечитывание при возврате видимости вкладки

### Classification: small

Файлы задачи (ровно 2): `frontend/web/app/hooks/useSchedule.ts`, `frontend/web/app/hooks/__tests__/useSchedule.test.tsx`.

**Красный.** Сначала тест, потом правка хука:

1. В тестовой обёртке `createWrapperWithClient` добавить в `defaultOptions.queries` строку `refetchOnWindowFocus: false` с комментарием «повторяет боевую глобальную настройку `providers.tsx` (GH #680)». Без этого тест зелёный и без исправления: по умолчанию библиотеки опция включена, подавление живёт только в глобальной настройке.
2. Тест «перечитывает расписание при возврате видимости вкладки (GH #680)»: фейковые таймеры по образцу `useCallAuth.test.tsx` — `vi.useFakeTimers({ shouldAdvanceTime: true })` в `beforeEach`, `vi.useRealTimers()` в `afterEach`; импорт `focusManager` из `@tanstack/react-query`; в `afterEach` также `focusManager.setFocused(undefined)` (менеджер фокуса — глобальный синглтон библиотеки, без сброса состояние утечёт в другие тесты). `mockedGetPublicActivities` отвечает по очереди: первое занятие с `occupied: 2`, затем то же занятие с `occupied: 3` (остальные поля — из существующей фикстуры `mockActivities`). До рендера — `focusManager.setFocused(false)` (старт из скрытого состояния). Рендер хука через `renderHook` с обёрткой; дождаться `guestsCount === 2`; затем `focusManager.setFocused(true)` — `waitFor` до `guestsCount === 3`, без ручного продвижения таймеров. Проверяется результат в экранной модели, а не число вызовов мока.
3. Прогон без правки хука — тест красный: `guestsCount` остаётся 2.

**Зелёное.** В запросе публичного расписания хука (`useSchedule.ts`, тот же объект, где стоят `staleTime: 0` и `refetchInterval: 60_000`) — одна строка `refetchOnWindowFocus: true` с комментарием: перечитать, как только вкладка снова видима (боевая глобальная настройка это выключает); опора — `staleTime: 0` этого же запроса. Прогон — тест зелёный.

**Закрепление.** Тест «интервал и свежесть запроса расписания закреплены (GH #680)»: `queryClient.getQueryCache().find({ queryKey: ['activities', 'public'] })` (поиск по префиксу) → `options` частично соответствует `{ refetchInterval: 60_000, staleTime: 0, refetchOnWindowFocus: true }` — утверждение `toMatchObject`, не строгое равенство: объект опций содержит и слитые значения по умолчанию.

Границы: `frontend/web/app/providers.tsx` не менять; опцию «тикает и в фоне» (`refetchIntervalInBackground`) не включать — решение гейта B спеки.

Проверка исполнителя: `pnpm exec tsc --noEmit` в `frontend/web` чистый; `pnpm exec vitest run app/hooks/__tests__/useSchedule.test.tsx` зелёный.

### Required Docs

- Спека §3.3 (границы настройки), §6 (web — юнит-тесты), §7 (риски 3–5).
- `frontend/web/app/providers.tsx` — боевая глобальная настройка, которую обёртка повторяет (файл не менять).
- Образец фейковых таймеров с опрашивающим запросом — `frontend/web/app/hooks/__tests__/useCallAuth.test.tsx`.

### DoD

- Юнит-тест «возврат видимости перечитывает сразу» — RED-GREEN-REFACTOR (сценарий US-5 на уровне хука).
- Юнит-тест «интервал и свежесть закреплены» зелёный (сценарий US-6 на уровне хука).
- `git diff` по `frontend/web/app/providers.tsx` пуст; `git diff --stat` показывает ровно 2 файла задачи.
- vitest файла `useSchedule.test.tsx` зелёный; типы чистые.
- E2E для web не пишется — решение спеки §6; подтверждение в браузере — приёмка тестировщика в Task 3.

## Task 3: Сквозная проверка и приёмка

### Classification: standard

Код приложения не меняется. Задача показывает, что расширенный каскад не ломает действующие сценарии — полный прогон admin, включая сценарии окна отмены удаления (`activity-deferred-delete.spec.ts`, `pending-delete-unload-guard.spec.ts`), — и закрывает риск 4 спеки (лишний запрос расписания в тестах web, где страница снова становится видимой) полным прогоном web e2e. Риск 2 спеки (окно отмены удаления занятия, 5 с) остаётся осознанным ограничением: здесь он не лечится и не закрывается.

Приёмка в браузере — три пункта раздела «Приёмка в браузере» спеки §6; исполняет @tester (спека после правки по слову юзера: ручные тесты на владельце — не на каждом PR). У агента нет рук, поэтому действия пунктов выполняются разовым сценарием Playwright на дев-стеке контейнера по образцу `free-slots-capacity.spec.ts`; файл в `frontend/web/e2e/` не коммитится и удаляется после прогона. Это не e2e-тест набора — причины названы в спеке §6 (ожидание 60 с и нестабильная видимость вкладки в CI); для разового прогона с отчётом этих ограничений нет. Видимость вкладки переключает настоящий браузер: вторая страница переводит первую в скрытое состояние (`bringToFront`); подменять видимость другими способами, включая CDP, нельзя. Пункт, который headless-прогон не подтвердил, называется в отчёте поимённо.

- «web, возврат»: занятие на завтра с явной вместимостью и заранее занятыми местами; страница A на расписании показывает строку свободных мест; вторая страница переводит A в скрытое состояние (`bringToFront`); запись создаётся через API; возврат A — перечитывание расписания и новая строка свободных мест не позднее 1 с.
- «web, видимая вкладка»: страница A видима всё время; запись создаётся через API; строка свободных мест обновляется не позднее 60 с (засечь по часам).
- «admin»: открытая сетка + запись со стороны — закрывается прогоном новой спеки `server-push-occupied.spec.ts`.

### Dispatch:

1. Полный e2e admin — @tester — `scripts/test-all.sh` из корня репозитория (обе e2e-шарды, `--shard=1/2` и `--shard=2/2`, у каждой свой изолированный стек) зелёный по правилу флейк-гейта (#415); в отчёт — число тестов, повторы, время.
2. Полный e2e web — @tester — `pnpm test:e2e` в `frontend/web` (стек по `playwright.config.ts`, при предподнятом стеке — `E2E_STACK=1`) зелёный; упавшие тесты, если будут, разбираются по первопричине — без поднятия таймаутов.
3. Юнит-наборы — @tester — `pnpm test` в `frontend/admin` и в `frontend/web` зелёные; `pnpm exec tsc --noEmit` в обоих приложениях чистый; `pnpm lint` в обоих приложениях без новых предупреждений.
4. Приёмка в браузере по трём пунктам — @tester — результат по каждому пункту (что сделано, что наблюдалось, время) — комментарием в PR; пункт, который headless-прогон не подтвердил, назван поимённо; разовый файл приёмки удалён (`git status` в `frontend/web/e2e/` не показывает новых файлов).

### Required Docs

- Спека §6 (раздел «Приёмка в браузере»), §7 (риски 1–5).
- Образец web-приёмки — `frontend/web/e2e/free-slots-capacity.spec.ts`, `frontend/web/e2e/fixtures/api-booking.ts`.

### DoD

- E2E test for scenario US-4 passes: полный набор admin e2e зелёный.
- Приёмка по трём пунктам спеки исполнена тестировщиком; сценарии US-5 и US-6 подтверждены в браузере, результат — комментарием в PR.
- Юнит-наборы и типы зелёные в обоих приложениях; полный web e2e зелёный.
