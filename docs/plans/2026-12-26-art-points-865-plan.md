# План: арт-поинты в общем расписании (#865)

## Goal

Реализовать [спецификацию #865](../specs/2026-12-26-art-points-865-design.md): тип локации и публичное название услуги, ночные смены арт-поинта в общем расписании, показ до `end−120 минут`, отказ только клиентским маршрутам бронирования, сохранение действующего staff-учёта анонимного визита и оплаты.

## Architecture

- `Location.kind` определяет правила Activity без второго типа события. Миграция задаёт старым локациям `studio`; новые поля услуги хранят учётное и опциональное публичное имя.
- Публичный backend выбирает события одним SQL-запросом: прежняя студийная ветка либо пересечение `[start,end)` с диапазоном дат и порог арт-поинта. COUNT, сортировка и пагинация считают Activity один раз. Публичные словари добавляют только необходимые поля.
- Клиентские маршруты отказывают арт-локации до записи данных; staff Record/Visit и Payment используют существующий flow, а накопительный capacity guard пропускается только для арт-событий в staff-учёте.
- `@memo/api-client` отражает серверные DTO. Общий индекс расписания хранит Activity один раз по id и размещает её под каждым затронутым днём. Web показывает тип, полный ночной интервал, действующие групповые тарифы и описание; единый таймер удаляет карточку при пороге.
- Admin редактирует тип и публичное имя в существующих формах. Операторские данные Марриотт и тарифы арт-поинта создаются после выпуска, миграция их не сеет.

Предусловие IMPL: перед стартом проверить актуальное тело [#768](https://github.com/mkosinov/memo/issues/768). На 26.12.2026 его заголовок и тело уже сужены до визуального оформления admin (проверено повторным `gh issue view 768` после редактирования). Тип локации, публичное расписание, клиентские отказы и обязательная форма типа принадлежат только #865; их не нужно реализовывать повторно в #768.

## Tech Stack

FastAPI, SQLAlchemy async, Alembic, SQLite/WAL, pytest; TypeScript, Zod, `@memo/api-client`, `@memo/domain`, Next.js/React, Vitest и Playwright. Новых зависимостей нет.

## Соответствие сценариев

| Сценарий | Задачи | E2E |
|---|---|---|
| US-1 общий выбор и фильтр | 1, 2, 4, 6, 7, 8 | `art-point-shared-schedule-and-filter` |
| US-2 видимость и полночь | 1, 2, 4, 6, 7, 8 | `art-point-visibility-boundary` |
| US-3 информация без записи | 1, 2, 4, 5, 6, 7, 8 | `art-point-details-no-booking` |
| US-4 прямой клиентский отказ | 3, 4, 7, 8 | `art-point-direct-booking-refused` |
| US-5 названия для аудиторий | 1, 2, 4, 5, 7, 8 | `art-point-title-audiences` |
| US-6 студия и скрытый Марриотт | 1, 2, 3, 5, 7, 8 | `art-point-studio-and-marriott-parity` |
| US-7 анонимный учёт и оплата | 3, 5, 8 | `art-point-admin-anonymous-accounting` |

## Task 1: Данные, миграция и staff CRUD

### Classification: large

### Dispatch:

1. `backend/src/models/location.py`, `backend/src/models/service.py`, `backend/src/schemas/location.py`, `backend/src/schemas/service.py`: `kind=studio|art_point` с default `studio`; `use_online_title=false`, `online_title=null`; итоговая валидация create/PUT/PATCH и trim названия — @backend-coder. Старые payload без новых полей работают, staff-ответы включают их.
2. Alembic-миграция в `backend/alembic/versions/`: backfill старых локаций `studio`, серверные default и новые поля услуги, downgrade только после явной проверки отсутствия `art_point` — @backend-coder. Тест миграции доказывает старые значения, новые create и отсутствие переписывания Activity/Record/Tariff. В инструкции выпуска/отката указать обязательную проверку данных: откат старого кода при сохранённых `art_point` выключит публичный сценарий, поэтому до отката перевести такие локации в `studio` и проверить расписание.
3. `backend/src/services/location.py`, `backend/src/services/service.py`, `backend/src/api/v1/locations.py`, `backend/src/api/v1/services.py`: атомарная смена типа; при `studio→art_point` проверить только Activity с `end=start+duration > business_now()` и `duration<=120`, вернуть 422 `ART_POINT_SCHEDULE_INVALID` без частичного изменения; обратная смена не применяет этот guard — @backend-coder. Добавить тесты create/PUT/PATCH, архива и видимости.
4. `backend/src/usecases/activities.py`, `backend/src/api/v1/activities.py`: создать/обновить арт-смену только с `duration>120`, включая ночную; не ограничивать верхнюю длительность и не менять студийные правила — @backend-coder. Покрыть 120/121 минут, ночь, смену типа и rollback.

### Required Docs

`docs/domain-rules/locations.md`, `docs/domain-rules/services.md`, `docs/domain-rules/activities.md`, спецификация «Данные, миграция и совместимость» и «Отказы и операционный выпуск».

### DoD

Новые и старые данные проходят миграцию и CRUD-проверки; недопустимая смена типа/длительность возвращает 422 без частичной записи; все существующие локации после upgrade имеют `studio`.

## Task 2: Публичные словари и SQL-расписание

### Classification: large

### Dispatch:

1. `backend/src/services/location.py`, `backend/src/services/service.py`, `backend/src/api/v1/public.py`: публичная локация отдаёт ровно шесть полей с `kind` в порядке `sort_order ASC,title ASC,id ASC`, услуга — эффективный `title`, описание и все активные тарифы без служебных полей; staff DTO и расписание мастера сохраняют учётное имя — @backend-coder. Тесты проверяют скрытые данные, порядок локаций, нулевой и individual тарифы; студийный текст-перечень тарифов сохраняет порядок/формат, исключая лишь неактивные строки.
2. `backend/src/services/activity.py`: SQL-ветки по `Location.kind` внутри одного запроса до COUNT/пагинации; студийный отбор не меняется, арт-событие фильтруется по пересечению полуоткрытых интервалов и `business_now()<end−120 минут`; при `?id=` действует тот же предикат — @backend-coder. Читать `business_now()` один раз на запрос и использовать одно значение во всех ветках и COUNT; не создавать дубль Activity на каждую дату.
3. Backend-тесты публичного маршрута: 15:00–20:00 до/на пороге, 26 декабря 22:00 — 27 декабря 04:00 за каждый день и диапазон, окончание ровно в 00:00, короткая ночная смена с порогом до полуночи, многодневное событие, диапазон с `date_to` без `date_from`, студия через полночь, смешанные страницы и `total` — @tester. Фиксировать бизнес-часы, не зависеть от часов CI.

### Required Docs

`docs/domain-rules/activities.md`, `docs/domain-rules/locations.md`, `docs/domain-rules/services.md`, спецификация «Публичные read-контракты» и «Tests».

### DoD

Публичные API-тесты подтверждают состав DTO, приватность, точную границу дат/времени, уникальные id и прежний студийный путь; `total` и пагинация считают события, а не дни.

## Task 3: Клиентские отказы и staff-учёт

### Classification: large

### Dispatch:

1. `backend/src/usecases/my_booking.py`, `backend/src/services/service.py`, `backend/src/api/v1/my_client.py`: существующий 404-пробник группового POST тем же JOIN читает `Location.kind` без второго запроса; после него арт-локация даёт `ART_POINT_ONLINE_BOOKING_DISABLED` до проверки времени, тарифа, вместимости и записи данных. Individual options исключает арт-локацию; прямой individual POST возвращает `LOCATION_NOT_BOOKABLE` до создания данных, с сообщением «На арт-поинте нет индивидуальной онлайн-записи» для публичного арт-поинта и прежним текстом для прочих отказов — @backend-coder. Студийные запросы остаются рабочими.
2. `backend/src/usecases/records.py`, `backend/src/services/visit.py` и общий capacity guard: staff Record create/PUT/PATCH и Visit.create для арт-события не проверяют накопленное число визитов против `Activity.capacity`, включая 0; студия сохраняет 409 — @backend-coder. Staff-права, `source=staff`, статус визита и платёжный маршрут не меняются.
3. Backend-тесты прямого отказа с одновременными неверным тарифом, временем и переполнением: нет Record/Visit/Payment/аудита/доменного события и не растёт счётчик успешных броней. Проверить 403 для клиента без `records:write` на staff Record/Visit и без финансового права на Payment; staff-учёт после конца смены с анонимным визитом, выбором тарифа, `visited` и отдельным платежом по действующей кассе; студийный 409 — @tester. Для staff capacity guard проверить все вызовы `check_activity_capacity` в `backend/src/domain/record_visits.py`, `backend/src/usecases/records.py` и `backend/src/services/visit.py`, не ослабляя клиентский маршрут.

### Required Docs

`docs/domain-rules/records.md`, `docs/domain-rules/activities.md`, спецификация «Публичные write-контракты и безопасность» и «Tests». Финансовый контракт #850 применяется без нового платёжного поля.

### DoD

Оба клиентских маршрута отказывают без побочных записей; staff-сценарий создаёт анонимный визит и оплату через существующие маршруты даже при накопленном количестве визитов больше вместимости; студийная регрессия зелёная.

## Task 4: Контракты `api-client` и индекс дат

### Classification: standard

### Dispatch:

1. `packages/api-client/src/schemas.ts` и соответствующие тесты: `Location.kind`, `Service.use_online_title/online_title` в staff write/read, публичный `kind`, публичное эффективное `title` без служебных полей; обновить fixtures паритета backend/Zod — @frontend-coder. DTO Activity остаётся минимальным.
2. `packages/domain/src/schedule-index.ts` и тесты: добавить опциональный `getDateKeys(item): string[]` с fallback на существующий `getDateKey(item)` для admin-вызовов. Web передаёт даты пересечения арт-Activity, ограниченные запрошенным диапазоном; студия передаёт только дату начала. На один item дедуплицировать ключи дат, разместить id в `byDate` и `byLocation.*.byDate` по каждой дате, но в `byId`, `byMasterId` и `byServiceId` добавить его один раз; `allSchedules` также возвращает один item. Порядок внутри дня `start,id` — @frontend-coder. Проверить конец ровно в полночь и многодневную смену.
3. `frontend/web/app/lib/mappers/buildSchedule.ts`: перенести `kind`, описание и действующие тарифы в web-модель. Для студийного `priceHint` сохранить существующий текст из **всех активных** тарифов (включая individual), исключив только неактивные; для структурированного списка/минимума и арт-карточки/деталей использовать только активные group-тарифы, порядок деталей `price/title/id` — @frontend-coder. Индексировать только видимые Activity ответа API. Unit-тесты проверяют смешанные тарифы, отсутствие цены и смену, начавшуюся вчера.

### Required Docs

`docs/domain-rules/activities.md`, `docs/domain-rules/services.md`, спецификация «Публичные read-контракты» и «Tests».

### DoD

Zod-паритет и unit-тесты индекса/маппера зелёные; одна ночная Activity видна в каждом затронутом дне и единожды в общем списке.

## Task 5: Admin-формы и существующий операторский сценарий

### Classification: standard

### Dispatch:

1. `frontend/admin/app/(main)/locations/components/LocationModal.tsx`, `LocationsTable.tsx`, формы/тесты: выбрать тип с default «Студия», показать тип в таблице, при переводе отобразить 422 короткой смены без потери ввода — @frontend-coder. Проверка немедленного изменения публичного расписания после успешной смены типа относится к операторскому чеклисту Task 7, а не к unit-тесту формы.
2. `frontend/admin/app/(main)/services/components/ServiceModal.tsx` и тесты: чекбокс публичного имени, зависимая обязательность и сохранение учётного имени/описания; при выключении публичное имя игнорируется без удаления сохранённого значения — @frontend-coder.
3. `frontend/admin/app/components/modal/ActivityDetailsModal/ActivityForm.tsx` и тесты: при арт-локации подсказки для длительности смены и вместимости стола, ошибка `ART_POINT_SCHEDULE_INVALID` у длительности; оставить NewRecordTab, RecordVisitsTable и Payment UI в действующем порядке — @frontend-coder. Начальный тариф анонимного визита выбирается существующим `resolveDefaultTariff` из `frontend/admin/lib/tariff-resolver.ts` (первый adult, иначе первый по API, пустой список — `null`/0), а не новым backend-helper; после создания оператор может сменить тариф и цену в RecordVisitsTable. Сквозная проверка — Task 7.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/locations.md`, `docs/domain-rules/services.md`, `docs/domain-rules/records.md`, спецификация «Web и admin».

### DoD

Admin-тесты форм зелёные; оператор может выбрать тип и публичное имя, а существующие компоненты анонимного визита и оплаты не заменены новым flow.

## Task 6: Web-фильтр, карточка и детали

### Classification: large

### Dispatch:

1. `frontend/web/app/ui/LocationPickerList.tsx`, `LocationFilter.tsx` и тесты: непустые группы «Студии»/«Арт-поинты» в порядке API, общий выбор и прежние `short_title` URL-ключи; неизвестные ключи ссылки по-прежнему игнорируются — @frontend-coder.
2. `frontend/web/app/ui/MKCard.tsx`, `ActivityDetail.tsx` и тесты: подпись «Арт-поинт», полные две даты ночной смены, «Без предварительной записи», минимум и список только действующих group-тарифов, адрес и «Как найти», описание без зашитого текста; скрыть оба счётчика мест и CTA только у арт-поинта — @frontend-coder. При пустом наборе действующих group-тарифов в деталях показать «Стоимость уточняйте на месте», сохранить «Без предварительной записи» и не выдумывать цену на карточке.
3. `frontend/web/app/HomeView.tsx`, обработчик открытия бронирования, `frontend/web/app/hooks/useSchedule.ts`, `frontend/web/app/lib/business-time.ts` и тесты: HomeView уже передаёт `date_from=<бизнес-сегодня>&date_to=<бизнес-сегодня+14 дней>` в hook (его общий fallback `+30` для других потребителей не менять); выбор дня фильтрует web-индекс из той же выдачи и не заменяет параметры запроса на одну дату. При `end−120 минут` локально удалить карточки единым секундным таймером, активным только пока есть видимые арт-смены; на каждом тике проверить порог каждой смены, удалить все достигшие порога и закрыть открытые детали. Добавить в `business-time.ts` отдельный секундный ключ `YYYY-MM-DDTHH:mm:ss` для сравнения с cutoff, сохранив существующий минутный `businessTimeKey()` для индивидуальной записи; сравнивать naive бизнес-время без UTC-сдвига. При фокусе выполнить refetch, дополнительно блокировать client-side открытие формы — @frontend-coder. Если вкладка ещё показывает студийную деталь после смены типа, серверный 422 не создаёт запись, а существующий блок ошибки показывает сообщение до refetch.
4. Unit/integration-тесты на зоны не UTC, порог ровно в секунду, смену типа при открытых деталях, пустые поля, длинные тарифы и сохранение студийного UI — @tester.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/activities.md`, `docs/domain-rules/locations.md`, `docs/domain-rules/services.md`, спецификация «Web и admin», «Visual Compliance Checks».

### DoD

Web-тесты покрывают ночной индекс, бизнес-порог, фильтр, тарифы и отсутствие бронирования; студийные карточка и запись продолжают работать.

## Task 7: Сквозные сценарии, выпуск и проверка

### Classification: large

### Dispatch:

1. Playwright web/admin E2E по семи именованным сценариям US-1…US-7 из спецификации, с одновременным присутствием студии и арт-поинта; бизнес-время US-2 контролируется, US-4 проверяет отсутствие данных, US-7 — `visitor_id=null`, тариф, `visited` и оплату — @tester.
2. Visual Compliance: прогнать парсер спеки, проверить все четыре пункта на статически достижимых элементах; на 360 px восемь длинных названий тарифов читаемы без горизонтальной прокрутки — @tester.
3. Полный PR CI: backend, frontend, workspace, web E2E, все admin E2E shards и production smoke; исправить только подтверждённые регрессии, затем `gh pr checks --watch` до exit 0 — @tester. При красном CI не сливать.
4. Подготовить операторский чеклист выпуска: сверить `BUSINESS_TIMEZONE`/`NEXT_PUBLIC_BUSINESS_TIMEZONE`; после выкладки создать каталог арт-поинта и скрытого Марриотт вручную через admin, проверить публичную видимость/невидимость и staff-учёт; после смены типа локации проверить публичное расписание сразу. В чеклисте отката — предварительно перевести все `art_point` в `studio` и проверить расписание, иначе старый код отключит публичный сценарий — @host.

### Required Docs

Спецификация целиком, `docs/domain-rules/activities.md`, `docs/domain-rules/locations.md`, `docs/domain-rules/services.md`, `docs/domain-rules/records.md`, `docs/design-system.md`, `AGENTS.md` (merge gate).

### DoD

Семь E2E проходят вместе с полным зелёным CI; визуальные проверки завершены, операторский чеклист выпуска/отката готов к применению после выкладки. Только после `gh pr checks --watch` exit 0 слить PR в `main`, затем перевести открытую карточку #865 в `In-main` через board CLI (этот статус автоматически закроет issue).
