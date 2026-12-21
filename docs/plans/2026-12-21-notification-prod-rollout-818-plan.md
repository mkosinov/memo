# План: контролируемый запуск Telegram-оповещений в production и stage (#818)

## Goal

Подсистема оповещений поднимается в prod и stage как постоянная часть стека (Redis-контейнер + relay/dispatcher/worker, без TLS — сегментация сетей), отправку включает и глушит стоп-кран в админке (флаг паузы в БД; на паузе worker не забирает задачи, очередь копится, кнопка «Очистить очередь» сбрасывает накопленное с честными исходами), canary проверяет доставку штатным конвейером, откат тегом глушит отправку последовательностью «пауза → старый тег → очистка осиротевших». Все решения и риски: спека `docs/specs/2026-12-21-notification-prod-rollout-818-design.md` (рев.4).

## Architecture

Слои (снизу вверх): `src/util` — сердцебиение/часовой/healthcheck (нейтральный дом, граница `domain_events` не импортирует `notification`); `src/core/config.py` — два новых флага валидатора (`NOTIFICATION_REDIS_INTERNAL`, `NOTIFICATION_MOCK_ALLOWED`) и `NOTIFICATION_WATCHDOG_ITERATION_SECONDS`; `src/notification` — стоп-кран (настройка+API+worker-гейт+очистка очереди) и canary; admin frontend — тумблер и кнопка в секции уведомлений; `deploy/` — сервисы compose, сети, рендер redis.conf/redis.env, preflight, коды выхода; `.github/workflows/` — сборка payload рендера и статичные env-флаги; `scripts/prod-smoke.sh` — механические проверки обоих стеков; `docs/ops/notifications-runbook.md` — операционные процедуры.

## Tech Stack

Backend: FastAPI + SQLAlchemy + alembic + Redis Streams (штатные), pytest. Admin: Next.js + api-client, vitest. Infra: docker compose v2, GitHub Actions, bash (deploy.sh/deploy-stage.sh/prod-smoke.sh — bash и python3 на сервере, curl в образах нет).

## Соответствие сценариев спеки и проверок

Браузерных E2E у инфраструктуры нет (спека §4): сценарии 1–6 проверяются механически — pytest (сценарии 2, 3, 4, 5) и расширенный prod-smoke (сценарии 1, 2, 6). Каждая задача ниже несёт свой DoD со ссылкой на сценарий; Task 8 (@tester) гоняет полный объём.

## Task 1: Health-ядро в `src/util` и встраивание в три процесса

### Classification: standard

### Dispatch:
1. Модуль `src/util/heartbeat.py`: фоновая asyncio-задача-тикер (интервал 10 с, ключ `notification:heartbeat:<имя>`, unix-время, TTL 30 с), watchdog-обёртка итераций (граница `NOTIFICATION_WATCHDOG_ITERATION_SECONDS`, дефолт 900; превышение → процесс завершает сам себя) — @backend-coder — pytest: тикер пишет/обновляет ключ, TTL в контракте, watchdog выходит за границей и не выходит в её пределах.
2. Скрипт `python -m src.util.healthcheck <имя>`: ключ жив → 0, истёк/нет → не 0 — @backend-coder — pytest на оба исхода.
3. Встраивание в `src.domain_events.relay`, `src.notification.dispatcher`, `src.notification.worker` (тикер + watchdog в mains; существующие сигнальные циклы не ломать) + настройка `NOTIFICATION_WATCHDOG_ITERATION_SECONDS` в `src/core/config.py` — @backend-coder — pytest: тикер проверяется автономно и встраивание — с флагами ВКЛ в testing-ENV; выключенные флаги сохраняют прежний контракт тихого выхода 0 (спека §3.2), не ломать.

### Required Docs
docs/domain-rules/domain-events.md (граница импортов), docs/domain-rules/notification.md, спека §3.3.

### DoD
Проверки сценария 1 §4 спеки, относящиеся к сердцебиению, проходят; полный backend pytest зелёный (финальный прогон — Task 8).

## Task 2: Флаги валидатора и mock-гейт в конфиге

### Classification: small

### Required Docs
docs/domain-rules/notification.md (внутренний Redis, mock-гейт), спека §3.4.

### DoD
Матрица 2×2×2 валидатора (флаг × схема × креды, production и testing ENV) и mock-гейт («production без флага + mock-приоритет → fail-fast на настройках») зелёные; repr настроек без URL; проверки сценария 2 §4 по валидатору проходят; pytest двойной защиты сценария 6 (mock-приоритет при заданных `TELEGRAM_*` реальных отправок не производит) зелёный — тест живёт в наборе реестра каналов.

Работы: `NOTIFICATION_REDIS_INTERNAL` и `NOTIFICATION_MOCK_ALLOWED` в `_require_redis_url_in_production` и гейте регистрации mock (`src/notification/channels/mock.py`/`registry.py`); юнит-тесты настроек (`tests/test_settings_redis_url.py` + тесты реестра каналов). Файлы: `src/core/config.py`, `src/notification/channels/mock.py`, `src/notification/channels/registry.py`, `tests/test_settings_redis_url.py`, тест реестра — 5 файлов, без полного прогона.

## Task 3: Стоп-кран — настройки, API, worker-гейт, очистка очереди

### Classification: large

### Dispatch:
1. Модель+миграция `notification_settings` (одна строка, `sending_paused` bool, сеется `true`), репозиторий/сервис по вертикали — @backend-coder — pytest: миграция сеет дефолт, чтение/запись.
2. API: `GET/PATCH /api/v1/notifications/settings` (админ-роль; ответ несёт состояние и счётчик очереди XLEN) и `POST /api/v1/notifications/queue/clear` (админ-роль; 409 «сначала поставьте паузу» вне паузы; ответ `{cleared: N}`) — @backend-coder — pytest: роли, 409, счётчик.
3. Очистка: снимок ID потока `notification:tasks` (XRANGE) → закрытие корней исходом `not_sent` с причиной «очищено оператором» (штатный механизм закрытия корня, first-sent-wins; задачи с исходом не трогать) → XDEL — @backend-coder — pytest: закрытие, идемпотентность, задача в момент очистки не теряется.
4. Worker-гейт: проверка `sending_paused` перед каждым заявлением батча (на паузе — не забирать, сердцебиение продолжается) — @backend-coder — pytest: пауза копит очередь, снятие забирает хвост (mock-канал, в spirit сценария 4).

### Required Docs
docs/domain-rules/notification.md («Прод-запуск и стоп-кран»), спека §3.5, §3.9; принцип вертикали «таблица → endpoint/service/repo».

### DoD
Проверки сценариев 2 и 4 §4 спеки (бэкенд-часть) проходят; полный backend pytest зелёный (финальный прогон — Task 8).

## Task 4: Админка — тумблер и кнопка «Очистить очередь»

### Classification: small

### Required Docs
docs/domain-rules/notification.md, design-system (формы/кнопки), спека §3.5.

### DoD
Компонентные тесты зелёные; проверки сценариев 2 и 4 §4 (UI-часть) проходят; 409 вне паузы показывается подсказкой, кнопка неактивна без паузы (подтверждение с числом — обязательный шаг).

Работы: секция уведомлений админки — тумблер паузы (состояние из GET settings, PATCH из ответа), кнопка «Очистить очередь (N)» с подтверждением и неактивным состоянием вне паузы, обработка 409; типы api-client по pydantic-ответам. Файлы: страница секции, api-client, компонентные тесты — 3–4 файла.

## Task 5: Canary

### Classification: small

### Required Docs
docs/domain-rules/notification.md (канал Telegram, задачи), спека §3.8.

### DoD
Проверки сценария 3 §4 проходят: успех (строка в журнале, в том числе на паузе), остановленный worker (очередь не пополнилась + подсказка + маскировка телефона).

Работы: `src/notification/canary.py` + `__main__`: создание строки `NotificationTask` тем же кодом, что у dispatcher (журнал привязан к строке), постановка в очередь с canary-шаблоном для `TELEGRAM_ADMIN_PHONE`, pre-check сердцебиения worker'а, игнорирование стоп-крана, валидация/маскировка телефона, отказ при выключенной env-флагами подсистеме (понятное сообщение, не «в никуда»), ожидание исхода с вердиктом; pytest на mock-канале (успех, пауза, остановленный worker, отказ при выключенной подсистеме). Файлы: 2 новых + тесты.

## Task 6: Deploy-инфраструктура — compose, сети, рендер, preflight, коды выхода

### Classification: large

### Dispatch:
1. `deploy/docker-compose.prod.yml` + `deploy/docker-compose.stage.yml`: сервисы `redis` (redis:7.4-alpine, дайджест-пин фиксируется здесь; конфиг-файл маунтом :ro; named volume AOF; healthcheck двусторонний AUTH по выводу через `REDISCLI_AUTH`), `relay`/`dispatcher`/`worker` (образ backend, свои `command:`, healthcheck `python -m src.util.healthcheck` — interval 30s/timeout 10s/retries 3/start_period 30s, depends_on redis service_healthy, stop_grace_period), сети `notify-net` (prod) и `stage-notify-net` (stage) с контрактом §3.1 (edge/admin вне notify-net; redis/trio вне default и memo-stage-net; без опубликованных портов) — @backend-coder — `docker compose config` обоих файлов валиден, контракт сетей проверяется Task 7.
2. `deploy/deploy.sh` + `deploy/deploy-stage.sh`: preflight (существование `/opt/memo/env/redis.conf`, пулл образа redis в registry-цикле), безусловный подъём полного стека, ожидание здоровья backend + подсистемы (redis и trio), коды выхода: prod — 6 «подсистема не ожила», stage — 7 (каноны 4=registry/6=statics не трогать), обновление канонов в шапках — @backend-coder — локальный прогон сценария 1 смоука (стек с паузой) и принудительный таймаут подсистемы → код 6; код 7 — принудительный таймаут на stage-рендере локально, финальное подтверждение — реальный деплой stage при релизе (G7).
3. `.github/workflows/deploy.yml` + `deploy-stage.yml`: шаг сборки payload — `REDIS_URL` из `REDIS_PASSWORD` при `NOTIFICATION_REDIS_INTERNAL=true`, тела `redis.conf`/`redis.env` (prod: 0600+chown 999, stage — те же права), статичные флаги env (`NOTIFICATION_ENABLED=true`, `DOMAIN_EVENTS_ENABLED=true`, `NOTIFICATION_REDIS_INTERNAL=true`; stage + `NOTIFICATION_MOCK_ALLOWED=true`, `NOTIFICATION_CHANNEL_PRIORITY=mock`); render-env.sh не меняется (глухой конвейер) — @backend-coder — разбор workflow actionlint'ом/просмотром, рендер на смоук-стенде Task 7.

### Required Docs
docs/domain-rules/notification.md, спека §3.1, §3.2, §3.6, §3.7.

### DoD
Проверки сценариев 1 и 6 §4 (инфраструктурная часть) проходят; заголовки compose-файлов обновлены (trio отсутствует намеренно → подсистема в стеке; указатель на runbook).

## Task 7: prod-smoke — механические проверки обоих стеков

### Classification: standard

### Dispatch:
1. Валидация отрендеренных compose-конфигов prod и stage: edge/admin вне notify-net, redis/trio вне default и вне memo-stage-net, redis без published ports, существование и права redis.conf — @tester — смоук краснеет при подложенном нарушении контракта.
2. Сценарии 1 и 2 на смоук-стенде: стек поднимается целиком, деплой дождался backend и подсистемы, кран в паузе (журнал молчит); снятие паузы через API с mock-флагом → relay→dispatcher→worker→журнал end-to-end — @tester — сценарии 1 и 2 §4 зелёные.
3. Сценарий 4 на смоук-стенде: пауза → накопление → очистка (исходы «очищено оператором», 409 без паузы) → снятие → едут только новые — @tester — сценарий 4 §4 зелёный.

### Required Docs
спека §3.1, §4; docs/domain-rules/notification.md.

### DoD
Сценарии 1, 2, 4 §4 проходят целиком (бэкенд-часть из Task 3 включена).

## Task 8: Полная верификация и runbook

### Classification: standard

### Dispatch:
1. `docs/ops/notifications-runbook.md` — 10 разделов по §3.10 спеки (первый деплой, включение, canary, пауза/очистка, откат-последовательность с очисткой осиротевших, проверка очереди через `REDISCLI_AUTH` **+ различение свежих mock-строк stage-журнала от скопированных прод-историй** (§3.7/§7 — живёт в разделе 6), сигналы оператора, ротация сессии с отзывом, ротация пароля Redis, аварийный рычаг `docker compose stop worker`); указатели на runbook в release-документе и заголовках compose — @docser — сверка с §3.10 пофайлово.
2. Полный объём: backend pytest целиком (включая матрицу валидатора, кран, canary), vitest админки, prod-smoke расширенный — @tester — все наборы зелёные; наблюдаемая связка «спека §4 → проверки» закрыта.

### Required Docs
спека §3.10, §4; docs/domain-rules/notification.md.

### DoD
Полный backend pytest + vitest admin + расширенный prod-smoke зелёные; runbook покрывает §3.10 пофайлово; сценарии 1–6 §4 имеют зелёные проверки (5 — через существующие тесты #570).

## Порядок и зависимости

Task 1 → Task 2 → Task 3 (нужен health для pre-check canary и worker-гейта) → Task 4, Task 5 (после Task 3) → Task 6 (параллельно с 3–5 возможно, но смоук Task 7 требует всего) → Task 7 → Task 8. Коммит и PR — после Task 8; CI по PR-событию.
