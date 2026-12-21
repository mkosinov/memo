# #825 — план подключения учётной записи и вкладок сотрудника

## Goal

Реализовать утверждённые владельцем сценарии US-1–US-6 из `docs/specs/2026-12-20-staff-account-825-design.md`: добавить доступ существующему сотруднику и организовать create/edit карточку вкладками «Сотрудник», «Мастер», «Доступ».

Статус: план проверен OpenCode plan-reviewer; замечания разобраны и внесены. Ревизия 3 утверждена владельцем словами «Ок, пиши план». Разбор ревью — в `docs/status/2026-12-21-staff-account-825-review.md`. Приложение в DESIGN не изменялось. Владелец разрешил последующий IMPL в этой же Codex-сессии.

## Architecture

Два admin-only POST маршрута staff: preview и атомарное подтверждение привязки. Строгие схемы, отдельный usecase, строительные блоки владельцев staff/users/settings; никаких изменений таблиц или миграций. Условные записи и существующие unique-ограничения защищают связь; read-snapshot/lock/uniqueness ошибки имеют разные исходы из спецификации. Новые поля/endpoint wrappers проходят через `@memo/api-client`, хуки обновляют staff cache и текущую карточку. StaffModal хранит состояние всех вкладок, а отдельная account-панель не вызывает общее сохранение карточки.

## Tech Stack

Python 3.12+, FastAPI, Pydantic, SQLAlchemy async, SQLite/WAL, pytest; TypeScript, React/Next.js, TanStack Query, Zod, Vitest/Testing Library, Playwright. Переиспользовать PhoneField, RoleField, Modal, PasswordLinkDialog и токены текущего TabNav. Новых зависимостей нет.

## Переиспользование решений из спецификации

Спецификация задаёт reuse в разделах контракта, транзакции и UI (отдельного заголовка Reuse нет). Task 1 использует resolve_account_role и validate_phone; Task 2 — методы владельцев Staff/User, UserSettings.insert_defaults и transactional/audit/SSE; Task 3 — @memo/api-client и текущую mutation/cache схему; Tasks 4–5 — PhoneField, существующий RoleField, Modal.fullScreenOnMobile, useErrorReveal, PasswordLinkDialog и существующий password-link endpoint. TabNav служит стилевым примером, не импортируется из другой feature. Новые usecase/account-panel только составляют эти механизмы, не заменяют их параллельной логикой.

## Порядок и ownership

Task 1 → Task 2 → Task 3; Task 4 можно готовить независимо от backend после фиксации контрактов Task 1. Task 5 зависит от Tasks 3–4. Task 6 — после интеграции всех изменений. Общие файлы StaffModal/StaffTable/hooks редактирует один frontend-исполнитель последовательно. Обозначения @executor/@tester задают ответственность, не запускают отдельные Codex-задачи. При делегировании исполнитель знает, что работает не один, и не отменяет чужие изменения.

## Task 1: Контракты и read-only preview

- **Класс:** standard. **User Scenarios:** US-1, US-2, US-3, US-5.
- **Required Docs:** спецификация: «Инварианты и права», «API», «Ошибки», T9/T13; `docs/domain-rules/{staff,auth,service-layer}.md`; `backend/src/{schemas/staff.py,api/v1/staff.py,services/user.py,errors.py}`.
- **Файлы:** `backend/src/schemas/staff.py`, `backend/src/api/v1/staff.py`, новый `backend/src/usecases/staff_account.py`, `backend/src/services/user.py`, `backend/src/errors.py`, новый `backend/tests/test_api_staff_account_attach.py`.
- Добавить StaffAccountCandidate/StaffAccountPreview, строгую схему подтверждения с обязательными nullable expected-полями и ранней валидацией их сочетаний. Новые коды зарегистрировать в ErrorCode/ERROR_MESSAGES; старый PHONE_TAKEN не менять.
- Preview читает действующего сотрудника и точный телефон, возвращает только разрешённую проекцию и suggested_role через resolve_account_role. Имя Staff/Client брать из связанных карточек, без истории и лишних контактов. Никаких записей, UserSettings, журнала или SSE.
- Оба новых маршрута требуют require_admin и verify_fetch_metadata; Cache-Control: no-store на успехах и ошибках маршрутов, включая ошибки guards/валидации. Не расширять глобальное кеширование/авторизацию; проверить применённую в приложении обработку ошибок, прежде чем выбирать локальную обёртку маршрута.
- Контрактные проверки Task 1: телефон после trim длиной 0/1/20/21, сохранение внутренних пробелов и exact-match legacy; no-store на обоих маршрутах для 200/401/403/404/409/422/503 (409/503 после Task 2); штатный OPTIONS/CORS preflight разрешённого/чужого Origin без обхода POST guards. Существующий контракт StaffUpdate/StaffPatch не расширяется полями account/user_id — включить regression текущей схемы.
- Телефон остаётся только в JSON body, не в URL; проверить middleware/exception logging обоих маршрутов и отсутствие request body в логах на успехе и ошибках (caplog с уникальным тестовым номером). Аудит использует существующее маскирование, а не request-body dump.
- **Готово:** preview соответствует схеме; empty/client-only/staff-role/foreign/inactive дают ожидаемые ответы; anonymous/client/master не раскрывают данные; suggested_role вычисляется сервером; неправильные сочетания expected_* отвергаются до чтения/записи; действующий create-staff контракт не меняется.

### Dispatch:

1. `@executor backend`: схемы, коды и чтение кандидата; методы чтения в владельцах сущностей, композиция в staff_account usecase.
2. `@executor backend`: preview route, guards, no-store на всех ответах и документированные статусы ошибок.
3. `@tester`: T9/T13, отсутствие побочных эффектов preview и контрактные регрессии staff/account.

## Task 2: Атомарное создание и подключение User

- **Класс:** large. **User Scenarios:** US-1–US-5.
- **Required Docs:** спецификация: порядок проверок confirm, «Транзакция, гонки, аудит», T1–T11; `docs/domain-rules/{service-layer,user_settings,audit_log,domain-events,clients}.md`; `backend/src/usecases/{staff,client_login}.py`; `backend/src/services/{staff,user,user_settings,decorators}.py`; `backend/tests/test_client_login_personas.py`; `backend/tests/services/test_user_settings_race.py`.
- **Файлы:** новый `backend/src/usecases/staff_account.py`, методы владельцев `services/staff.py` и `services/user.py`, маршрут `api/v1/staff.py`, `events/audit.py`, новые `tests/usecases/test_staff_account.py` и `tests/usecases/test_staff_account_race.py`, API-тест Task 1.
- Реализовать порядок: строгая схема → актуальные состояния → no-op совпадающей связи → ожидаемый User/роль → чужой держатель → условные записи → настройки → аудит/StaffResponse. Не использовать безусловный create_staff_account как замену проверок; выделить нужные методы, сохранив поведение старого create_staff.
- No-op явно предшествует сравнению expected_user_id/expected_role с БД: при той же связи, телефоне и текущей role вернуть 200 без записей, даже если исходный expected_user_id=null (повтор создания) или expected_role=null (повтор client-only). До no-op валидируется только форма тела и допустимые сочетания полей. Изменившаяся текущая роль — STALE. Проверить оба повторных payload отдельно.
- Если используется helper с PhoneTakenError, переводить его в STAFF_ACCOUNT_CONFLICT только при установленном чужом держателе Staff; простое появление User по телефону — STAFF_ACCOUNT_STALE. В старом create_staff оставить PHONE_TAKEN.
- Новая User без пароля; client-only получает подтверждённую роль; существующая непустая роль сохраняется. UserSettings insert_defaults в той же транзакции. Не менять Client, пароли, активность и сессии.
- Условно устанавливать staff.user_id из NULL; изменения роли выполняются по ожидаемому значению. Все проверки состояния, назначение роли, ссылка и настройки входят в одну @transactional операцию. Idempotent no-op не пишет аудит/SSE и не чинит настройки задним числом.
- До сборки confirm сделать минимальную проверку на реальных SQLAlchemy/aiosqlite: файл SQLite/WAL, независимые соединения, read-snapshot одного соединения → commit другого → write первого, отдельно удержанный writer и исчерпание busy_timeout. Зафиксировать OperationalError.orig.sqlite_errorcode для SNAPSHOT/обычного BUSY и отдельное распознавание имён UNIQUE-ограничений/колонок. Если фактический стек не позволяет надёжно выполнить согласованную карту, остановить IMPL и вернуть конкретное расхождение владельцу; не подменять код общей строкой database is locked. В WAL-тестах использовать барьеры событий, не sleep-гонки.
- Обрабатывать только ожидаемые UNIQUE/BUSY ошибки: классифицировать DBAPI sqlite_errorcode/constraint, откатывать целую транзакцию и накопители до доменного ответа. STALE, CONFLICT и BUSY различать по карте спецификации. Не менять общий декоратор для всех сценариев без необходимости; локальное преобразование ошибки выполняется после выхода из transactional-обёртки и rollback. Посторонние DB-ошибки пробрасывать.
- T8 разбить на независимые fixtures архивного Staff и архивного User; для T11 инъецировать SQLAlchemy-обёртку с DBAPI orig.sqlite_errorcode: users.phone UNIQUE → STALE/409, staff.user_id UNIQUE → CONFLICT/409, BUSY_SNAPSHOT → STALE/409, BUSY → BUSY/503, посторонняя ошибка пробрасывается. В T10 проверять код по фактически проигранной операции; после 503 повторять всю операцию и проверять победившую связь без частичных записей. T1/T3/T6 можно параметризовать по исходной роли и expected-полям, сохранив отдельные проверки изменения роли после успеха.
- Старые audit rows не переписываются; проверить отображение старых name-only snapshots и новых snapshots с user_id при create/update.
- Проверить сериализованный audit diff user_id, человекочитаемую подпись связи в журнале и отсутствие полного телефона/password/token в audit/log output.
- Расширить staff audit signature полем user_id; сформировать явный staff diff привязки и users create/update только при реальном изменении. Не терять actor; телефон маскируется общим сериализатором. Согласовать подпись поля связи с UI журнала, не вводить новый action.
- **Готово:** T1–T11 проходят; гонки независимых соединений SQLite/WAL не создают дублей/сирот/частичных изменений; одинаковые повторные запросы безопасны; после выдачи роли client-cookie после назначения admin не открывает оба новых admin-маршрута и не получает staff-доступ; существующая непустая роль не повышается при attach, отдельный staff-login использует сохранённый корректный пароль; create-staff/архивирование/удаление сохраняют прежнее поведение.

### Dispatch:

1. `@executor backend`: условные операции владельцев staff/users и композиция confirm; соблюдать ownership таблиц.
2. `@executor backend`: обработка конкурентных отказов/rollback и отображение ошибок в маршруте; интеграция с Task 1.
3. `@executor backend`: аудит, SSE и безопасный readback; не публиковать события до commit.
4. `@tester`: T1–T11, реальные WAL-гонки, инъекции исключений, сохранность Client/пароля/настроек/сессий и регрессии create/update/archive/delete.

## Task 3: API client и синхронизация состояния

- **Класс:** standard. **User Scenarios:** US-1–US-5.
- **Required Docs:** спецификация: API и UI; `packages/api-client/src/{schemas,endpoints,index}.ts`; `frontend/admin/hooks/useStaffMutations.ts`; `frontend/admin/app/(main)/staff/components/StaffTable.tsx`; текущие тесты wrappers/хуков.
- **Файлы:** `packages/api-client/src/{schemas,endpoints}.ts`, соответствующие exports и тесты; `frontend/admin/hooks/useStaffMutations.ts`, `frontend/admin/app/lib/api/parseApiError.ts`, тесты хука/ошибок.
- В parseApiError.ts добавить отображение STAFF_ARCHIVED, STAFF_ACCOUNT_CONFLICT, STAFF_ACCOUNT_STALE, STAFF_ACCOUNT_BUSY; проверить коды/сообщения контрактными тестами backend и frontend, сохранив прежние PHONE_TAKEN/PHONE_INVALID/ACCOUNT_DEACTIVATED.
- Добавить типы/схемы и методы previewStaffAccount и attachStaffAccount, не подменять существующий StaffAccountView типом candidate. Проверить nullable role/ID, suggested_role, обязательные expected_* и отсутствие секретных полей на проводе.
- Mutation подтверждения принимает явный payload и возвращает StaffResponse. После успеха обновляет staff query family; preview не инвалидирует данные. Не выполнять issuePasswordLink внутри общего attach hook: решение выдачи принадлежит новой операции UI, существующий User не получает автоматическую ссылку.
- Ошибки 409/422/503 показываются без редиректа/закрытия формы; stale сбрасывает preview, busy сохраняет его. Подключение не перезаписывает несохранённые поля открытой карточки; StaffTable принимает свежий account/has_user и данные guards отдельно от черновика формы.
- **Готово:** клиентские контракты и hook tests подтверждают точное тело, cache update, отсутствие автоматической выдачи ссылки при reuse, корректные nullable/ошибочные состояния.

### Dispatch:

1. `@executor frontend`: API client, exports и endpoint/schema tests.
2. `@executor frontend`: mutation hooks, кэш и клиентское отображение ошибок.
3. `@tester`: targeted contract/hook tests; проверить, что старые patchUser/issuePasswordLink не изменились.

## Task 4: Разделить модалку сотрудника на вкладки

- **Класс:** large. **User Scenarios:** US-5, US-6.
- **Required Docs:** спецификация: «Вкладки карточки», T15–T18, Visual Compliance; `frontend/admin/app/(main)/staff/components/StaffModal.tsx`; `frontend/admin/app/components/shared/modal/Modal.tsx` и `frontend/admin/app/components/shared/modal/constants.ts`; `frontend/admin/app/components/modal/ActivityDetailsModal/TabNav.tsx` как стилевой пример; `frontend/admin/app/components/shared/errorReveal.ts` (useErrorReveal из #839); существующие StaffModal/StaffAccountBlock tests.
- **Файлы:** `StaffModal.tsx`, новый `StaffModalTabs.tsx` рядом с ним, `PasswordLinkDialog.tsx` для согласованного текста; `frontend/admin/__tests__/{StaffModal,StaffAccountBlock,StaffTable}.test.tsx`, новый `StaffModalTabs.test.tsx`.
- StaffAccountBlock — имя существующего теста frontend/admin/__tests__/StaffAccountBlock.test.tsx, а не компонента; новая панель в Task 5 называется StaffAccountPanel.
- Ввести staff/master/access tab IDs с подписями «Сотрудник»/«Мастер»/«Доступ». Основные поля и должности — staff; мастер-секция и существующая палитра — master; роль и account — access. Все вкладки видны в create/edit, default staff. В create вкладка access сохраняет существующий create_user-блок и отправку через POST /staff при общем сохранении; отдельные preview/confirm для привязки доступны только в edit при существующем staff_id. Нельзя обращаться к новым маршрутам до создания Staff. Заголовок аккаунта — «Учётная запись».
- Не смешивать три назначения RoleField: create_user.role — часть create submit; существующий edit role/roleDirty — прежний top-level StaffUpdate.role при сохранении карточки; accountDraft.role — только новый attach payload. Поля/state/labels/DOM id различимы; attach не читает role из несохранённого override. После attach роль связанной User отображается актуальной, следующий обычный save не возвращает устаревший override. При candidate.role!=null роль attach read-only; отдельное существующее изменение роли не входит в confirm.
- Общий state остаётся в StaffModal; скрытые панели исключены из accessibility/tab order. Реализовать ручную активацию: стрелки/Home/End перемещают фокус (roving tabindex), Enter/Space активируют сфокусированную вкладку, aria-selected отражает активную; Tab ведёт в активную панель (tabindex=0, если в ней нет фокусируемых элементов). Переключение без запросов и сброса данных при переключении.
- Использовать существующий mobile fullscreen opt-in Modal. Для каждой вкладки обеспечить hit-area минимум 44×44 px на 320–390 px; измерить bounding box в mobile E2E. Tab strip/header/footer не прокручиваются, активная панель прокручивается. Не менять Modal defaults или табы ActivityDetailsModal.
- Только в edit attach использует отдельный accountDraftDirty; в create все create_user поля входят исключительно в cardDirty и общую валидацию, без preview/attach. Разделить cardDirty/accountDraftDirty, сохранить единый close guard. Общая валидация строит ошибки всех панелей и переводит фокус к первому полю в определённом порядке. Отдельно маршрутизировать серверные phone/role/master ошибки. Общий save не теряет accountDraft: при непустом accountDraftDirty показать сообщение с переходом в «Доступ» и явной отменой черновика, до выбора не отправлять запрос карточки. Если cardDirty блокирует подключение, доступен путь отменить только accountDraft, затем сохранить карточку; остальные поля не сбрасываются. В create поля create_user — часть общей карточки, а не отдельный accountDraft.
- Сохранить существующий шаблон роли от изменения должностей и его отражение во вкладке «Доступ», включая приоритет ручного roleDirty. Компонентный тест меняет должности на вкладке «Сотрудник», открывает «Доступ» и проверяет роль; повторяет после ручного выбора роли.
- T16 дополнить одновременными ошибками в трёх вкладках: открывается первая в порядке Сотрудник → Мастер → Доступ, фокус после рендера на первом поле, индикатор ошибки доступен screen reader.
- Для ошибок переиспользовать уже подключённый useErrorReveal: сначала выбрать вкладку первого ошибочного поля, после её рендера вызвать существующий reveal и сфокусировать поле. Не дублировать scroll/shake и не менять поведение остальных модалок. Проверить ошибку на скрытой вкладке и повторную отправку с той же ошибкой.
- **Готово:** T15–T17, клавиатура и скрытые ошибки проходят; черновики переживают переключение; 320/390 px без горизонтальной прокрутки, footer достижим; палитра master из main и обычный цикл сохранения сохранены.

### Dispatch:

1. `@executor frontend`: StaffModalTabs/ARIA/layout и раскладка существующих полей по панелям.
2. `@executor frontend`: общий state, dirty-close, валидация всех вкладок и управление фокусом; этот же исполнитель владеет StaffModal в Task 5.
3. `@tester`: компонентные проверки T15–T17 и обновление существующих тестов явным переходом в нужную вкладку.

## Task 5: Собрать панель создания и подключения доступа

- **Класс:** large. **User Scenarios:** US-1–US-6.
- **Required Docs:** спецификация: UI/ошибки/правила ролей и T1–T18; `StaffModal.tsx`, `StaffTable.tsx`, `PasswordLinkDialog.tsx`; `frontend/admin/hooks/useStaffMutations.ts`; `packages/phone` и текущий RoleField.
- **Файлы:** новый `StaffAccountPanel.tsx` рядом со StaffModal, StaffModal/StaffTable/PasswordLinkDialog, при необходимости извлечённый общий RoleField в staff-компонент, компонентные tests новой панели и интеграционные StaffTable tests.
- Компонентные регрессии: архивный Staff с уже связанным активным User сохраняет прежнюю независимость флагов; архивный связанный User остаётся read-only. Закрытие черновика после подтверждения предупреждения не пишет данные; успешный attach очищает только accountDraft.
- Если кандидат одновременно архивный и связан с чужим Staff, показывать обе применимые причины запрета; подтверждение недоступно.
- Сохранить read-only состояние архивного User и существующие phone/link операции. Без User показать пустое состояние и два режима; preview по полному телефону, локальная причина запрета из candidate.is_active/staff_id, роль из suggested_role либо сохранённой candidate.role.
- Зафиксировать UI-подписи из спецификации в компонентных тестах: «Проверить телефон», «Пользователь не найден» с переключением к созданию, «Создать и подключить», «Повторить подключение» после BUSY.
- Отдельный accountDraft не вызывает cardDirty. Ввод телефона инвалидирует выбор; устаревшие ответы игнорируются по request identity. Во время confirm блокировать изменение связанных полей и повторную отправку. В явном подтверждении показать точный текст из спецификации: «Пользователь получит доступ сотрудника с выбранной ролью. Существующий пароль сохранится». Проверить этот текст компонентным тестом.
- Отправлять expected_user_id из candidate.id, expected_role из candidate.role, подтверждённую role отдельно. После attach обновить account и оставить access активной. Не вызывать общее onSubmit/onClose.
- Автоматическую выдачу ссылки делать только после пути создания нового User; reuse — только явная кнопка. При сетевой неопределённости сначала перечитать сохранённую связь, не выдавать повторную ссылку скрытно. Ошибка password-link оставляет связь и позволяет повторить только выдачу. Диалог и одноразовый токен не сохраняются в query cache/localStorage.
- При conflict перечитать account без перезаписи остальных полей; при stale очистить preview; при busy сохранить preview и дать повтор. Архивированному сотруднику без User показать необходимость штатного восстановления.
- Компонентные проверки дополнить состояниями «Проверка…»/«Подключение…», блокировкой смены роли и повторной отправки; отдельно проверить candidate с непустой ролью и отсутствие редактирования этой роли в attach.
- **Готово:** администратор проходит оба сценария без пересоздания Staff, existing User не получает автоматический reset, повтор/ошибка выдачи не создают дубликатов, UI корректно работает во всех вкладках и при мобильной раскладке.

### Dispatch:

1. `@executor frontend`: account panel и состояния preview/confirm, typed payload/roles, защита от устаревших ответов.
2. `@executor frontend`: StaffTable/hooks интеграция, частичное обновление открытого account и PasswordLinkDialog/retry.
3. `@tester`: T7/T12/T13/T15–T18, dirty gating, двойной клик, смена телефона, отсутствие скрытых reset/сохранений.

## Task 6: Проверить сценарии и подготовить IMPL PR

- **Класс:** large. **User Scenarios:** US-1–US-6.
- **Required Docs:** спецификация: Tests T1–T18 и Visual Compliance; `AGENTS.md`; `.agents/skills/impl-phase/SKILL.md`; существующие `frontend/admin/e2e/{account-management,password-setup-link,staff-s7-create-composite,staff-phone-field}.spec.ts`; README и текущие managed E2E scripts.
- **Файлы:** новые `frontend/admin/e2e/staff-account-attach.spec.ts` и `staff-modal-tabs-mobile.spec.ts`; затронутые staff/account E2E, backend tests Tasks 1–2; итоговый status-документ реализации.
- Реализовать именованные сценарии из спецификации: создание для существующего Staff, reuse client-only, conflict, link retry, existing-account regression, tabs mobile. Изолированные тестовые User/Staff/Client; реальные production-пользователи не меняются. API tests проверяют DB-инварианты, E2E — пользовательские шаги/результаты; не дублировать все SQL-проверки в браузере.
- Точечные команды: из backend `uv run --python 3.12 --locked pytest tests/test_api_staff_account_attach.py tests/usecases/test_staff_account.py tests/usecases/test_staff_account_race.py tests/usecases/test_staff_create.py tests/test_api_staff_account.py -q`; из корня `pnpm --filter @memo/api-client test`; `pnpm --filter @memo/admin exec vitest run __tests__/StaffModal.test.tsx __tests__/StaffModalTabs.test.tsx __tests__/StaffAccountBlock.test.tsx __tests__/StaffTable.test.tsx __tests__/useStaffMutations.test.ts`; новые panel tests включить в тот же targeted run. Проверки типов: `pnpm --filter @memo/admin type-check` и действующие backend lint/type команды проекта на изменённых модулях.
- E2E запускать через действующий managed runner и изолированные backend/frontend аренды проекта; не вызывать bare playwright без требуемого BACKEND_URL. Зафиксировать точную команду и артефакты фактического запуска в отчёте реализации.
- Проверить `git diff --check` и `node scripts/visual-compliance-parser.js docs/specs/2026-12-20-staff-account-825-design.md /tmp/825-vc.json`. Visual gate прогоняется на авторизованном стенде с storageState; состояния модалки/вкладок, недостижимые простым URL, отдельно пройти в E2E с screenshot-артефактами. Не выдавать parse-pass за визуальную приёмку.
- **Готово:** T1–T18 и именованные E2E имеют результаты; показаны desktop 1280×800/mobile 390×844 и проверена ширина 320; никаких изменений #824 или миграций. PR относится только к #825 и содержит ссылку на спецификацию/план, доказательства проверки и ограничений.

### Dispatch:

1. `@tester`: targeted backend/API/client/component regression, WAL races, auth/audit/rollback и ошибки; запускает проверки из Tasks 1–5 после интеграции.
2. `@tester`: именованные E2E и visual QA, все 10 visual checks; владеет полным suite и обоими e2e shards через CI события PR, фиксирует результаты.
3. `@executor`: исправляет найденные дефекты в пределах согласованного поведения, обновляет status, проверяет ветку перед commit, готовит PR с закрытием #825 только в его теле.
4. `@impl-host`: выставляет PR (G7), выполняет `gh pr checks <PR> --watch`; только exit 0 всех checks разрешает `gh pr merge <PR> --squash --delete-branch`. Красный CI — не merge, сообщить и остановиться по AGENTS.md. После merge проверить состояние PR/issue, перевести карточку In-main. Никакого --auto.

## Выход из DESIGN

DESIGN принят после проверки spec-panel и plan-reviewer; замечания и решения зафиксированы в status-документе. Следующий этап — IMPL по Tasks 1–6. Изменение согласованного поведения требует возврата к владельцу; план не расширяет #824 и не содержит изменений приложения.
