# Auth — Domain Rules

## Description
Staff authentication for the API and the admin app. Users (staff roles `admin` / `master`) log in by **phone + password**; the server keeps sessions in SQL and identifies the caller by an opaque `HttpOnly` cookie. Each session stores its app audience (`staff` or `client`); permissions inside the staff app are derived from the staff role by a code-defined matrix — no DB tables for roles.

Клиентская аутентификация (персона `client`, вход с подтверждением телефона) спроектирована в #499/#593 и уточнена в #611 — см. раздел «Клиентская аутентификация».

## Roles & Permissions
Two staff roles exist (`UserRole`, `backend/src/models/enums.py`): `admin`, `master`. Client is a session audience/persona, not a value of `User.role` and not an entry in `ROLE_PERMISSIONS`; access to client endpoints requires a valid client-audience session and a linked Client card.

| Entity | admin | master |
|---|---|---|
| records, visits, visitors | full | full (скоуп своих — #263) |
| masters, locations, services, tags, activities | full | read-only |
| photos | full | read (#247) + write **своих фото активностей** (#263) |
| clients | full | read (#247) + **create** (#263: POST для флоу записи; мутации существующих — 403) |
| payments | full | read (#247) + write **оплат своих записей** (#263) |
| materials | full | no access |
| user-settings | own only | own only |

- Permissions are `<entity>:read` / `<entity>:write`; `admin` holds the single literal `*`. The matcher is `"*" in perms or perm in perms` — no other wildcards.
- The table above is a **summary**; the canonical token list is `ROLE_PERMISSIONS` in `backend/src/auth/permissions.py`.
- Adding a role or permission = editing that one file.

## Public Access (no session)
The API is default-deny; only this allowlist works anonymously (constant `PUBLIC_ROUTES`, `backend/src/auth/public.py`):
- Audience URL namespaces (`/public/*`, `/my`, `/my/{role}`) are codified in **ADR-015** (`docs/decisions/015-api-url-audience-namespaces.md`): bare `/api/v1/{entity}` paths are the staff CRM; `/api/v1/public/{entity}` is the anonymous showcase namespace. The prefix alone exposes nothing — every anonymous route is still a conscious `PUBLIC_ROUTES` entry, not a side effect of the prefix.
- `GET` dictionaries: из этого перечня ушли все словари: bare фото-GET (`/api/v1/photos`, `/api/v1/photos/{id}`) закрыты #493 (staff-only, `photos:read`, anon → 401), анонимная фото-витрина — отдельный маршрут `GET /api/v1/public/photos` (ADR-015); bare занятия-GET (`/api/v1/activities`, `/api/v1/activities/{id}`) закрыты #600 (staff-only, `activities:read`, anon → 401), анонимная витрина расписания — отдельный маршрут `GET /api/v1/public/activities` (точечный публичный маршрут отложен до потребителя); bare локации-GET (`/api/v1/locations`, `/api/v1/locations/{id}`) закрыты #601 (staff-only, `locations:read`, anon → 401), анонимный словарь локаций — отдельный маршрут `GET /api/v1/public/locations` (ровно 5 полей: `id, title, short_title, address, location_hint` — `short_title` добавлен для ссылок на расписание студий, GH #708; только неархивированные и `is_public = true`; точечный публичный маршрут отложен до потребителя); bare словари мастеров/услуг/тегов (`/api/v1/masters`, `/api/v1/services`, `/api/v1/services/{id}`, `/api/v1/tags`, `/api/v1/tags/{id}`) закрыты #606 (staff-only, `masters:read`/`services:read`/`tags:read`, аноним/клиент → 401), витринные справочники — отдельные маршруты `GET /api/v1/public/masters` (5 полей, только действующие) и `GET /api/v1/public/services` (10 полей, только активные и `is_public = true`; флаг видимости услуги — зеркало #601, `services.md`)
- `GET /api/v1/public/shop/offers` и `POST /api/v1/public/shop/orders` доступны без сессии (#921). Оформление заказа проверяет `Origin`.
- `GET /api/v1/health`
- `/api/v1/auth/*` — точные строки allowlist: login / logout / password-setup (+validate) / otp / call / methods. `GET /api/v1/auth/me` удалён (#584, спека §4.5): «кто я» — `GET /api/v1/my` под комбинированным гардом (401 без валидной куки).
- `POST /api/v1/auth/otp/request` + `POST /api/v1/auth/otp/verify` — клиентский OTP-вход (#499, спека; добавляются в `PUBLIC_ROUTES` явно — allowlist точный, не маска)

`POST /api/v1/records` left this list (#479): the full creation contract is staff-only (`records:write`); a guest booking contract is a separate effort (#499).

A contract test enforces: every `/api/v1` route has an auth dependency or is allowlisted. `GET /api/v1/events` (SSE, #239) requires a session (transport, not entity — no permission token).

## CSRF Posture
Two independent lines: (1) JSON-only API + CORS with credentials restricted to listed origins (a foreign page cannot send a JSON mutation past the preflight); (2) `Sec-Fetch-Site: cross-site` is rejected on **authenticated mutating endpoints** (missing header passes). Anonymous routes are exempt — CSRF targets sessions.

## Password Rules
- 8–64 characters after trimming edge whitespace; no control characters.
- **No** composition requirements (digits/cases/symbols not enforced) — length over composition (NIST 800-63B; the floor of 8 is a recorded MVP deviation from NIST's 15-for-single-factor).
- Hashing: Argon2id via pwdlib with pinned parameters (`time_cost=3, memory_cost=65536, parallelism=4`, above the OWASP floor); salt is random per password and embedded in the hash string (no separate salt storage).
- The same human-readable hint is shown at every password-creation site (sqladmin form, CLI); the login page shows none.
- No default/committed passwords in production paths; dev seed uses obviously-fake demo passwords (`ENV != production` guard; staging must not run a dev ENV).

### Change password (#262)
- `POST /api/v1/auth/change-password` `{current_password, new_password}` — session required; `current_password` verified first (wrong → 401 `AUTH_INVALID_CREDENTIALS`, timing parity as in login); the new password follows the rules above (422 `PASSWORD_POLICY`).
- On success (204): the **current staff session stays**, **all other sessions of the user are deleted across both audiences** (other staff and client sessions must re-login).
- Does not feed the login lockout ladder (an authenticated user changing their own password; the ladder guards anonymous login brute-force).

### Одноразовая ссылка установки пароля (#348)
- Пароль учётки задаёт только владелец — по одноразовой ссылке. Выдаёт ссылку админ (`POST /api/v1/users/{id}/password-link` → `{token, expires_at}`, ссылку админ передаёт сотруднику сам — каналы доставки, issue #398); поглощает ссылку публичный эндпоинт `POST /api/v1/auth/password-setup` (полномочие — сам токен), выбор экрана на странице — по проверке `POST /api/v1/auth/password-setup/validate`.
- Ссылка **одноразовая**, живёт **24 часа** (параметр сценария выдачи); работает **только последняя выданная** — выдача удаляет все прежние токены пользователя, а «один живой токен на учётку» гарантирует частичный уникальный индекс. В БД хранится **SHA-256 дайджест** токена, сырой токен — только в ссылке, передаваемой **фрагментом** URL (`#token=`).
- Установка перепроверяет активность учётки; при успехе: новый хэш, **сброс всей лестницы блокировок** (включая жёсткую — раньше снималась только sqladmin'ом), **отзыв всех сессий обеих аудиторий** пользователя. Все отказные пути отвечают одинаково («Ссылка недействительна или истекла», тайминговая чёткость как при входе) и считаются в счётчик неудач по IP.
- Аудит: **выдача** (автор — админ) и **смена телефона** журналируются; публичная **установка** — нет («нет автора → нет записи», #344): событие восстанавливается по связке выдача → использование токена.
- Учётка может существовать **без пароля** (`password_hash` NULL): вход невозможен с обычным «неверные учётные данные» (тайминговая чёткость), пока владелец не задаст пароль по ссылке.
- Правка телефона учётки (админ, `PATCH /api/v1/users/{id}`) сессии не отзывает (cookie-сессии не завязаны на телефон); уникальность — по точной строке, без нормализации.

## Per-master data scoping (#263)

Поверх матрицы роль `master` получает **серверный скоуп «только своё»** (спека `docs/specs/2026-09-10-master-role-design.md`). Якорь — `master_key`: masters-строка Staff-карточки (`staff.user_id` → `masters.staff_id`, post-#611; `masters.staff_id` — также id карточки Staff). Правила:

- **Всё через записи**: активность — своя по `activity.master_id`; запись/визит/посетитель/оплата — через свою активность записи; фото — привязано к своей активности; клиент — есть запись клиента к своей активности. **Исключение**: поиск по номеру телефона (`?phone=`, `/get?phone=`) — по всем активным клиентам, ответ маскирован.
- **Пустой скоуп ≠ нет скоупа**: мастер без masters-строки видит заведомо пустое множество — никогда «всё студии».
- Скоуп не зависит от `masters.is_active` — история видна и при снятом распределении.
- **Чужое → 404** кодом сущности (не раскрывает существование); мутации клиентов мастером → 403 `AUTH_FORBIDDEN`.
- **Временное исключение (#809)**: узкий мастерский контракт чтения `/my/master/*` на чужую **существующую** запись отвечает 403 `AUTH_FORBIDDEN` (несуществующий id — 404 как обычно). Владелец выбрал REST-семантику «нет права = 403» и планирует в будущем мигрировать канон на неё; до той миграции старые адреса остаются на 404. Допуск на данные-роуты этого контракта — только роль `master` (админ с мастер-секцией получает отказ). Спека: `docs/specs/2026-12-18-master-view-809-design.md`.
- **Маска контактов** в каждом клиент-содержащем ответе для роли master: `phone` → последние 4 цифры (`+7 909 123-45-67` → `+• ••• •••-45-67`; код страны не виден — и для не-РФ тоже), `email` → `null`; имя и канал видны. Полный номер — только ключ поиска, не данные ответа.
- Фронт-скрытие меню/кнопок — косметика; защита — сервер (D9 спеки).

## Клиентская аутентификация (#499/#593; shared-account model #611)

- `User.role` хранит только staff-роли `admin`/`master` или `NULL` для client-only учётки. Клиентская персона определяется связью `Client.user_id` и валидной сессией audience `client`; слово `client` остаётся в ответе `/my.roles`, но не в `UserRole`.
- Связи обеих персон находятся на карточках: `Staff.user_id` и `Client.user_id` — nullable unique FK. Одна User может быть связана с одной карточкой каждого типа; `users.phone` остаётся уникальным. Клиентский вход повторно использует User по точному телефону, в том числе staff-User, и не создаёт второй учётки. Если карточка клиента ещё не привязана, выбирается первая активная несвязанная карточка с точным телефоном в стабильном порядке, иначе создаётся новая; существующая связь другой User не перезаписывается.
- Client-only User создаётся с `role=NULL`, без пароля, с подтверждённым телефоном. Любая существующая активная User, включая client-only `role=NULL`, может запросить и подтвердить клиентский OTP или звонок; silent-skip остаётся только для неактивной User. Клиентская аутентификация не меняет существующую staff-роль или пароль. Парольный вход разрешён активной User со staff-ролью и паролем; client-only User не получает staff-доступ.
- Конкурентные `verify` идемпотентны: одна User и одна связь User↔Client, конфликт уникального телефона или user_id разрешается перечитыванием победившей записи в транзакции. При успехе `phone_is_confirmed = true`; строка `UserSettings` создаётся в той же транзакции (правило #319).
- Подтверждение телефона: таблица `otp_codes` — один код на телефон (ротация отправкой), код 6 цифр, TTL 5 минут, `code_hash` = HMAC-SHA-256 с серверным перцем (вне БД, сравнение за постоянное время); успешная проверка **атомарно поглощает код** (одноразовость). Лимиты — одно окно 15 минут (in-memory, паттерн счётчиков неудач входа): 5 отправок/телефон, 20/IP, 5 разных номеров/IP, 5 неудачных вводов/телефон (ротация кода бюджет попыток не сбрасывает); отказы `verify` — в IP-счётчик.
- Эндпоинты: `POST /api/v1/auth/otp/request` — **всегда 202** на валидный номер; для активной staff-User код теперь отправляется в том же клиентском потоке. `POST /api/v1/auth/otp/verify` → client-сессия. Вход звонком также принимает staff-номер: способ входа выбирается внутри клиентского потока. Существующая анти-энумерация сохраняется. Обе точки — Origin-сверка против CORS-списка при наличии заголовка (несовпадение → 403).
- Транспорт кода **fail-closed**: без настроенного транспорта — 503 `NOTIFICATION_TRANSPORT_UNAVAILABLE` в любом окружении; dev-транспорт и `dev_code` в ответе — только при точном `ENV == "development"`, сырой код в логи не пишется. Реальный транспорт — система оповещений #476.
- Staff- и client-сессии хранятся в SQL `sessions` с `user_id` и обязательной `audience` (`staff`/`client`), сроками и случайным токеном. Выдающий поток задаёт audience явно. Cookie `memo_staff_session` и `memo_client_session` передают только токен; гарды сверяют ожидаемую audience с SQL-строкой. Перекрёстное предъявление даёт 401 и не продлевает сессию. Redis не является хранилищем сессий. `GET /api/v1/my/client` → `{phone, name}`; `PUT /api/v1/my/client` → клиент называет себя, тело `{name}` (#759). Выход — общий `POST /api/v1/auth/logout`: удаляет только строки токенов, пришедших в запросе (предъявлены обе куки → умирают обе сессии), и очищает **обе** куки; idempotent — совсем без куки тоже 204.
- Бронирование: `POST /api/v1/my/client/records` (#584: прежний плоский `/my/records` переехал под ветку клиента) — строгая схема `MyRecordCreate` (`extra="forbid"`; из провода нет `client_id`/`visitor_id`/`price`/`custom_price`/`notify`), владелец только из сессии, цена визита сервером из `tariff_id` (обязателен, если у услуги есть тарифы — нулевая цена платной услуги недостижима; без тарифов — 0), 1–20 визитов, наследует проверки создания (404 активность, 409 вместимость), анти-спам 20 записей/40 визитов за 15 минут на учётку. Спека: `docs/specs/2026-10-20-web-client-auth-booking-design.md`.
- Имя клиента: `PUT /api/v1/my/client` (#759) — строгая схема `MyClientNameUpdate` (`extra="forbid"`; только `name`, 1–200 знаков после обрезки пробелов), владелец только из сессии, всегда перезаписывает имя карточки; не более 10 успешных запросов за 15 минут на учётку, сверх — 429. Проверки те же, что у бронирования: `verify_fetch_metadata` + `verify_origin`. В ответе `POST /api/v1/auth/otp/verify` поле `name` проходит через `self_reported_name` (заглушка «Гость» → `null`). Договор записи `MyRecordCreate` имени не несёт. Спека: `docs/specs/2026-12-07-client-name-self-rename-759-design.md`, правила имени — `clients.md`.
- Индивидуальная запись: `POST /api/v1/my/client/individual-bookings` (#761) — строгая схема `MyIndividualBookingCreate` (`extra="forbid"`: `service_id`, `location_id`, `start` — наивное время по часам студии, значение с поясом → 422, `comment`); из провода нет `master_id`, `capacity`, `is_private`, `duration`, `price`, `name`, `phone`, `notify`, `source`. Владелец только из сессии; одной транзакцией создаёт приватное занятие и запись (правила времени и занятости — `activities.md`, признак записи — `records.md`). Отказы: 422 `SERVICE_NOT_BOOKABLE`, `LOCATION_NOT_BOOKABLE`, `BOOKING_TIME_INVALID`, `MASTER_UNAVAILABLE`; 409 `BOOKING_DUPLICATE` (повтор проверяется раньше занятости), `BOOKING_LOCATION_BUSY`. Не более 10 успешных запросов за 15 минут на учётку (`individual_booking_gate`, ключ `mybook:individual:<user_id>`, счётчик отдельный от записи и имени), сверх — 429 `AUTH_LOCKED_OUT`. Список услуг и правил времени для формы — анонимный `GET /api/v1/public/individual-booking-options` (маршрут в разрешительном списке `src/auth/public.py`). Спека: `docs/specs/2026-12-07-web-private-booking-761-design.md`.

## Методы авторизации клиента (#593 — спека, Gate B OK 2026-11-11; внедрение — IMPL)

- Клиент подтверждает телефон выбранным методом; доступные методы отдаёт `GET /api/v1/auth/methods` — честная доступность = резолвер транспорта вернул объект (не «переменная непуста»): выключенный метод в пикере не показывается (кроме кабинета: с рев.9 #651 вход в кабинет — одна кнопка «Подтвердить звонком» без гейта по реестру, отказ транспорта показывается рамкой звонкового экрана с ошибкой и «Обновить» — осознанное отклонение, решение владельца 2026-11-29). Метод `sms_otp` — транспорт #586; ветка ОТП вне словаря #649 — остаётся `+7` до v1.1; метод `call` — вход по звонку sms.ru callcheck (клиент сам звонит на выданный номер, звонок сбрасывается и бесплатен).
- Метод `call`: `POST /api/v1/auth/call/initiate` (#649: телефон — СТРОГИЙ канонический E.164 любой из 9 стран словаря — переканонизация библиотекой обязана совпасть со входом посимвольно («+7 999 123-45-67», «+7(999)…», формы без «+» → 422 `PHONE_INVALID`; инвариант одного ключа: одна строка номера = одна строка `auth_calls` = один счётчик гейта = одна учётка при find-or-create; RU/KZ «+7» разрешается разбором, не кодом; стафф-номера — молчаливый 202 без проверки, как у `otp/request`) → `callcheck/add` (транспорт sms.ru отправляет номер без «+», любая страна); «номер клиенту — **строго `+7…`**» — это СЕРВИСНЫЙ номер провайдера (`call_phone`, свойство провайдера: без плюса часть операторов не пропускает, особенно из-за рубежа), расширен именно КЛИЕНТСКИЙ номер в initiate; `pretty_phone` — только к сервисному номеру; IP клиента валидируется и передаётся провайдеру (роуминг-подмена 8-800). Строка `auth_calls` — одна на телефон, новая заменяет старую (как `otp_codes`); журнал `auth_call_attempts` пишется только на успех провайдера и терминальные исходы. `POST /api/v1/auth/call/status` — опрос по одноразовому хэндлу (в БД хэш): 100/400 → waiting, 401 → confirmed (погашение хэндла + финализация — одна транзакция; параллельные опросы дают ровно одну сессию), 402 → expired, прочее → waiting без смены состояния; статус провайдера проверяется раньше локальной экспирации; окно 5 минут — константа клиента. `POST /api/v1/auth/call/dev-done` — дев-имитация звонка: маршрут существует только при дев-транспорте в development (двойной гейт, как `dev_code`).
- Гейты initiate: 5/телефон, 20/IP, 5 разных номеров/IP за 15 минут + глобальный потолок (100/15 мин на процесс, fail-closed 503); регистрация лимитов — только на успех провайдера; отказ провайдера (202 «номер указан неверно» на конкретный номер, прошедший валидацию) → 422 `PHONE_INVALID` и списывается в per-IP гейт как неудачная попытка — платный round-trip должен иметь бюджет (#649); частотные гейты не зависят от страны номера. Транспорт fail-closed: без `CALLCHECK_TRANSPORT` метод выключен (в реестре недоступен, initiate 503); валидатор: `smsru` + пустой ключ или `dev` при `ENV=production` → ошибка старта.
- Сессии клиента **не ротируются** при входе (решение владельца 2026-11-11): параллельные сессии уважаются, гашение — только явным выходом («Выйти из устройства» / «Выйти со всех устройств»); контраст с `auth/login` сотрудников, где логин ротирует. Исключение #771 (решение владельца 2026-12-08): вход, подтвердивший ДРУГОЙ номер (OTP-verify или call-confirm — оба сходятся в финалайзере), гасит предъявленную этим устройством клиентскую сессию в той же транзакции, где создаётся новая (куки нет/мусор/истекла/та же учётка → поведение прежнее; сессии старой учётки на других устройствах живут). Смена номера расходует обычные гейты входа (5 разных номеров/IP за 15 минут); слияния учёток и переноса истории нет — старая учётка остаётся со своей историей.
- Форма записи на сайте: телефон у вошедшего **редактируемый** (#771 — блокировка из #499 отменена решением владельца 2026-12-08). Пока поле не тронуто — телефон сессии; введённый номер совпал с подтверждённым телефоном сессии (сравнение компактных E.164) → запись напрямую; не совпал → штатный сценарий входа по введённому номеру, после успеха — запись и имя уже в новой учётке (зелёная галочка в поле = «введённый номер == телефон сессии»).
- Звонок и SMS — restricted-аутентификаторы (NIST SP 800-63B-4): принятие риска зафиксировано; путь усиления — методы-мессенджеры (Telegram/Max, слот в реестре).
- Отказы initiate класса «сервис лежит» (503: нет транспорта, ошибка провайдера, глобальный потолок) и упоры в рейт-лимиты (429) уходят в мониторинг ошибок Hawk (клиент — sentry-sdk на DSN проекта) с маскированным телефоном и HMAC-хэшем IP; сырые PII в события не попадают; отказ дублируется warning-строкой в серверный журнал (дизайн 2026-11-29, милстоун v1).

## «Кто я» и ветки /my (#584 — ADR-015)

- `GET /api/v1/my` — универсальный «кто я» для **любой** сессии. Комбинированный гард резолвит **обе** куки, каждую **чисто** (резолв без побочной записи актёра в журнал — резолв и журналирование разделены); пустой список ролей (ни одной валидной куки) → 401. Ответ `MyWhoamiResponse` `{id, phone, email, roles}`: данные первичной учётки + список ролей. Роль попадает в список только при совпадении SQL audience: `admin` — staff-сессия + роль `admin`; `master` — staff-сессия + роль `master` **или** наличие мастер-секции; `client` — client-сессия + связанная Client-карточка. Список ролей = допуск веток. Актёр журнала — **одна запись**: первичная учётка (сотрудника, если его cookie валидна, иначе клиентская) со **всеми** резолвнутыми ролями списком, staff-first (см. `audit_log.md`).
- Ветка клиента `/api/v1/my/client/*` — гард `require_client_session`; ветки сотрудника `/api/v1/my/master` и `/api/v1/my/admin` — **статические префиксы**, одни и те же обработчики (допуск — матрица в `staff.md`); настройки — под всеми тремя ветками, корневого `/my/settings` нет (`user_settings.md`). Прежний `GET /api/v1/auth/me` удалён (404): права сотрудника — в стафф-ветках (`profile.md`). Ответ логина — `{user, permissions}` без снапшота карточки (#845); клиент админки после логина читает профиль той же цепочкой whoami → профиль, что и при загрузке страницы, и записывает состояние целиком (ветка выводится из ролей whoami: `master` приоритетнее `admin`).
- **Инвариант входа (#845, решение владельца 2026-12-21):** войти и пользоваться сессией может только сотрудник с активной учёткой (`User.is_active`): логин архивной учётки получает тот же отказ, что неизвестный телефон, а сессия архивной учётки не резолвится со следующего запроса; архив учётки (чекбокс `archive_user` при увольнении) дополнительно удаляет её сессии. Архив карточки `Staff` вход не блокирует.

## Sessions
- Server-side row `sessions(token, user_id, audience, created_at, last_extended_at, idle_deadline, absolute_deadline)`; `audience` is required and constrained to `staff` or `client`. Sessions are stored in SQL, not Redis. Cookie `memo_staff_session` (переименована с `memo_session`, #584 ADR-015) and `memo_client_session` carry only the random token: `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`. The matching guard validates the stored audience before extending the session.
- Lifetime: **sliding** — idle window 7 days (any authenticated request extends it; written at most once per hour) + **absolute cap 30 days** from creation, then a fresh login. Cookie Max-Age = the cap; the row governs validity.
- Staff login rotates only the presented staff-audience session before creating a new staff session; coexisting client sessions are preserved. Client login does not rotate sessions: existing client sessions on other devices and any staff session remain valid (#593).
- Logout deletes the row → instant revocation. Admin force-logout = delete `sessions` rows via sqladmin or archive the user.
- Multiple sessions per user allowed; archived (soft-deleted) users cannot log in and are not resolved.
- Unknown phone and wrong password give the same error and the same timing profile (dummy-hash verify when the user is missing — no user enumeration).
- Login throttle — escalation ladder per phone (user decision): **3 failures → 15-min lock; after expiry 3 more → 1-hour lock; 3 more → hard lock until an administrator resets it** (sqladmin: clear `failed_login_attempts` / `lock_level` / `locked_until` on the user). Ladder state lives on the `users` row (survives restarts). Locked accounts get 429 even with the correct password; a successful login resets the ladder (the hard lock only the admin). Secondary: per-IP 20 failures / 15 min (in-memory, anti-spray across accounts).

## User lifecycle
- First admin: CLI `python -m src.cli create-user` (no default passwords in the public repo). Production bootstrap: deploy → migrate → CLI → login. CLI-сценарий и sqladmin сохраняют прямое задание пароля — служебные поверхности разработчика, не пользовательский флоу (#348).
- Дальнейшие сотрудники: учётка создаётся или повторно используется из блока «Учётка» карточки сотрудника **без начального пароля** — телефон (+ staff-роль по шаблону должностей #263 или вручную); если User с этим точным уникальным телефоном уже есть как client-only, она связывается с Staff-карточкой. Затем админ выдаёт одноразовую ссылку установки пароля и передаёт её сотруднику (#348). sqladmin остаётся служебной поверхностью разработчика (там же сброс блокировки вручную).
- Роль при создании учётки из карточки сотрудника и при смене должностей **авто-подставляется должностью** (шаблоны #263, D10): должность «мастер» → `role=master`, «админ» → `role=admin`; несколько должностей — старшая (admin > master); прочие должности роль не трогают; ручная правка остаётся. Подстановка — UX-удобство: доступ по-прежнему один `users.role` + матрица выше.
- Dev seed: demo admin + demo master, dev-only.
- Creating a user always creates its `UserSettings` row (guaranteed child record, GH #319): the `create_user` scenario and the staff-card «Учётка» flow do it in the same transaction; the seed creates both rows directly.
- `SECRET_KEY` (env): signs the sqladmin session cookie; production fails fast when unset, dev defaults to a fixed dev constant.

## Error Codes
`AUTH_UNAUTHORIZED` (401), `AUTH_INVALID_CREDENTIALS` (401), `AUTH_LOCKED_OUT` (429), `AUTH_FORBIDDEN` (403, incl. non-owned user-settings rows), `PASSWORD_POLICY` (422), `PHONE_TAKEN` (422), `PHONE_INVALID` (422), `ACCOUNT_DEACTIVATED` (422), `PASSWORD_LINK_INVALID` (422) — последние четыре из #348. Запись с сайта (#761): `SERVICE_NOT_BOOKABLE` (422), `LOCATION_NOT_BOOKABLE` (422), `BOOKING_TIME_INVALID` (422), `MASTER_UNAVAILABLE` (422), `BOOKING_DUPLICATE` (409), `BOOKING_LOCATION_BUSY` (409).

## API Endpoints
| Method | Path | Access | Description |
|--------|------|--------|-------------|
| POST | /api/v1/auth/login | public | phone + password → user + permissions + Set-Cookie |
| POST | /api/v1/auth/logout | public | deletes session, clears cookie |
| POST | /api/v1/auth/password-setup/validate | public | проверка токена ссылки установки пароля (#348) |
| POST | /api/v1/auth/password-setup | public | установка пароля по одноразовой ссылке (#348) |
| PATCH | /api/v1/users/{id} | admin | правка телефона учётки (#348) |
| POST | /api/v1/users/{id}/password-link | admin | выдать одноразовую ссылку установки пароля (#348) |
| POST | /api/v1/auth/otp/request | public | клиентский OTP: всегда 202 на валидный номер (#499, спека) |
| POST | /api/v1/auth/otp/verify | public | код → клиентская сессия `memo_client_session` (#499, спека) |
| GET | /api/v1/auth/methods | public | доступные методы входа клиента (#593, спека) |
| POST | /api/v1/auth/call/initiate | public | вход звонком: создать проверку callcheck (#593, спека) |
| POST | /api/v1/auth/call/status | public | опрос проверки по одноразовому хэндлу; при 401 — клиентская сессия (#593, спека) |
| POST | /api/v1/auth/call/dev-done | public | дев-имитация звонка для разработки/e2e: verify_origin; маршрут существует только при дев-транспорте в development (двойной гейт, как `dev_code`), иначе 404 (#593, спека) |
| GET | /api/v1/public/photos | public | анонимная фото-витрина: forced `is_public=true`, минимальная схема `PhotoPublicResponse` (ADR-015, #493) |
| GET | /api/v1/public/individual-booking-options | public | услуги, пригодные для индивидуальной записи с сайта, и правила времени (часы, шаг, запас) (#761, спека) |
| GET | /api/v1/my | любая валидная кука (комбинированный гард) | `{id, phone, email, roles}` — «кто я», список ролей = допуск веток (#584) |
| GET / PUT | /api/v1/my/client | клиентская сессия | `{phone, name}` — кто вошёл (#499, спека); `PUT` с телом `{name}` — клиент называет себя, всегда перезаписывает имя карточки (#759, спека) |
| GET | /api/v1/my/client/records | клиентская сессия | свои записи с визитами, пагинация (#513) |
| POST | /api/v1/my/client/records | клиентская сессия | бронирование, строгая схема `MyRecordCreate`, цена из тарифа сервером (#499, спека) |
| POST | /api/v1/my/client/individual-bookings | клиентская сессия | индивидуальная запись: приватное занятие + запись одной транзакцией, строгая схема `MyIndividualBookingCreate` (#761, спека) |
| GET | /api/v1/my/client/photos | клиентская сессия | свои фото, пагинация (#513) |
| GET | /api/v1/my/client/payments | клиентская сессия | свои платежи, пагинация (#513) |
| GET / PUT | /api/v1/my/{master,admin} | кука сотрудника своей ветки | профиль + права — `MyStaffProfileResponse` (#584; ветки и допуск — `staff.md`, форма — `profile.md`) |
| POST | /api/v1/my/{master,admin}/avatar | кука сотрудника своей ветки | загрузка аватара, бывш. `/my/portrait` (#584; контракт без изменений) |
| GET / POST / PUT / PATCH | /api/v1/my/{master,admin,client}/settings | сессия своей ветки | настройки — см. `user_settings.md` (#584) |
| DELETE | /api/v1/my/{master,admin,client}/settings/{settings_id} | сессия своей ветки | сброс настроек к дефолтам — см. `user_settings.md` (#584) |

## Relationships
- Staff → optional 1:1 User (`staff.user_id`, unique nullable FK; бывшая связь #266 инвертирована в #611).
- Client → optional 1:1 User (`clients.user_id`, unique nullable FK; бывшая связь #499 инвертирована в #611). Одна User может иметь обе связи.
- Session → belongs to User and stores its app audience (hard-deleted rows).
- UserSettings → addressed by the **session** user only: the `user_id` query parameter is removed (own-only since #247, breaking change).

## Доступ существующего сотрудника (#825, утверждённый DESIGN)

Администратор может добавить учётку ранее созданному сотруднику через preview и подтверждение в карточке. Новые POST `/staff/{id}/account/preview` и `/staff/{id}/account` требуют `require_admin` и fetch-metadata guard. Подключение не меняет пароль, клиентскую связь, существующую непустую staff-роль или активность User. Для client-only явно подтверждается новая staff-роль. Архивированный User отклоняется без активации; ограничение относится к новому сценарию и не меняет старый POST создания сотрудника. Существующему пользователю ссылка автоматически не выдаётся; используется явное прежнее действие установки/сброса.
