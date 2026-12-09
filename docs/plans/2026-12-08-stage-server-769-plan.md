# План: Stage-сервер stage.colourmountains.ru (#769)

## Goal

Публичный стенд приёмки кандидата: ветка или stage-тег деплоится на stage.colourmountains.ru — второй compose-стек (stage-backend + stage-admin, копия данных прода) за единственным прод-nginx; прод не затронут до явного решения владельца.

## Architecture

- Один nginx (прод edge): stage-блок по точному `server_name`, статики кандидата из маунта `/opt/memo-stage/statics`, `/api`/`/admin` — прокси в stage-контейнеры через сеть `memo-stage-net` (`172.20.0.0/24`), edge в ней со статическим адресом `172.20.0.10` (доверие прокси для X-Forwarded-For).
- Stage-compose: `stage-backend`, `stage-admin` (без опубликованных портов), env из `/opt/memo-stage/env/stage.env`, маунты data/media.
- Конвейер: `deploy-stage.yml` (новый) — триггеры stage-тег/ручной ref → сборка 2 образов + статиков (экспорт builder-слоя `Dockerfile.edge`) → scp на сервер → `deploy-stage.sh`: stop → снимок БД+media → pull → миграции → зеркало статиков → up → health внутри контейнера.
- Прод: правки — stage-блок в `nginx.conf` (+зеркало+страж), маунты/сеть edge в prod-compose, один защитный шаг `nginx -t` в `deploy.yml`.
- Код backend/web/admin не меняется. Behavioral delta — в спеке §6; ниже DoD-якоря — приёмочные V-проверки спеки §9 (инфраструктурная задача: E2E-правило канона заменено V-проверками, сценарии US-1…7 → V-1…V-10, прецедент #774).
- **Про Dispatch-секции (замечание plan-reviewer):** канон требует Dispatch только для large-задач и standard-задач с >5 файлами или полными прогонами тестовых сюит. В плане large нет; Task 1 — 3 файла, Task 6 — 3 файла, остальные — по 1; полные прогоны тестов не затрагиваются (код приложения не меняется). Исполнение — эта же сессия последовательно (решение владельца: IMPL без контейнера opencode, контейнерных исполнителей @backend-coder и т.п. здесь нет) — фиктивные секции с несуществующими исполнителями вводить не буду.
- **Контракт рендера env сверен с `deploy/render-env.sh`**: `--output <path>` поддержан; stdin = строки KEY=VALUE (пустые и `#` пропускаются, битая строка = отказ до записи, exit 2); запись атомарная 0600 через временный файл в целевой папке.

## Tech Stack

nginx 1.29-alpine (конфиг запечён в образ), docker compose v2 (два проекта на VPS), SQLite backup API (python3, stdlib), GitHub Actions (buildx, environment `stage`), bash. Исполнение задач — эта же хост-сессия последовательно (решение владельца: IMPL без контейнера opencode); классификация оставлена как мера размера.

---

## Task 1: stage-блок nginx + зеркало в smoke + дрейф-страж

### Classification: standard

Файлы: `deploy/nginx.conf`, `deploy/nginx.smoke.conf`, `deploy/verify-edge.sh`.

1. В `nginx.conf` добавить `server { listen 443 ssl; server_name stage.colourmountains.ru; }` (те же пути сертификатов, что у прода):
   - свой `resolver 127.0.0.11 valid=10s`; upstream'ы только через переменные (`set $stage_backend_upstream http://stage-backend:8000; proxy_pass $stage_backend_upstream;`) — литеральный proxy_pass резолвится при разборе конфига и валит `nginx -t`/старт;
   - `add_header X-Robots-Tag "noindex, nofollow" always` на уровне блока и повтор в каждой локации со своим add_header (локация с собственным add_header перестаёт наследовать серверные);
   - `location = /robots.txt { default_type text/plain; return 200 "User-agent: *\nDisallow: /\n"; }`;
   - `root /var/www/stage-html; index index.html;`; `client_max_body_size 16m` (аватар, как прод);
   - локации: `/api/` (→ stage-backend, заголовки Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto как продовые), `/admin` (точная копия продовой локации `/admin` — префикс без слэша, basePath сохраняется — с заменой upstream на `stage-admin:3000`), `/images/public/` → `alias /var/www/stage-media-public/`, SPA-fallback `try_files $uri $uri.html $uri/index.html /index.html`;
   - короткие ссылки — скопировать дословно из продового 443-блока с сохранением их тел: регулярная `location ~ ^/booking_([A-Za-z0-9-]+)$` (302 на `/?locations=$1`) и три точных `location = /pay_*` (редиректы юкассы); при реализации — перенос существующих блоков как есть;
   - удалить `stage.colourmountains.ru` из map `$noncanon_host` (мёртвая строка после выделения блока).
2. `nginx.smoke.conf` — mirror stage-блока (smoke-серверы без TLS, как существующий плоский сервер).
3. `verify-edge.sh` — тегирование локаций парой (server_name, локация) вместо тега listen-порта, чтобы продовый и stage-блоки сверялись раздельно; механику сравнения не менять.

### Required Docs

Спека §3 (сеть, имена сервисов), §4.1, §4.2; шапка `deploy/nginx.conf` (контракт запечённого конфига и маунтов); комментарий-документация продового блока как образец стиля.

### DoD

`nginx -t` внутри собранного образа с фиктивной парой сертификатов — зелёный для обоих конфигов; `verify-edge.sh` находит расхождение при внесённой нарочно ошибке в smoke-зеркало (ручная проба) и зелёный на синхронных. Приёмочные якоря: V-3, V-7.

## Task 2: прод-compose — маунты и сеть для edge

### Classification: small

Файл: `deploy/docker-compose.prod.yml`.

- edge: +2 ro-маунта `/opt/memo-stage/statics:/var/www/stage-html:ro`, `/opt/memo-stage/media/public:/var/www/stage-media-public:ro`;
- edge: сети — текущая default без изменений + `memo-stage-net` (external) с `ipv4_address: 172.20.0.10`;
- top-level `networks:` — объявление `memo-stage-net: { external: true }`;
- остальное (backend/admin/ports/env) не трогать.

### Required Docs

Спека §3, §4.3; шапка prod-compose («единственный сервис с ports», контракт маунтов).

### DoD

`docker compose -f deploy/docker-compose.prod.yml config` валиден (external-сеть объявлена). Приёмочный якорь: V-2, V-7.

## Task 3: stage-compose (новый файл)

### Classification: small

Файл: `deploy/docker-compose.stage.yml`.

- сервисы `stage-backend` (env_file `/opt/memo-stage/env/stage.env`; маунты `/opt/memo-stage/data` и `/opt/memo-stage/media`; healthcheck python-urllib как у прода, на localhost контейнера) и `stage-admin` (`HOSTNAME=0.0.0.0`);
- образы из того же реестра/префикса, `MEMO_IMAGE_TAG` обязателен (fail-closed, как прод);
- сеть `memo-stage-net` — основная, с фиксированным `name:` и `ipam` подсетью `172.20.0.0/24`;
- без портов наружу, без edge/Redis/тройки уведомлений.

### Required Docs

Спека §4.4; prod-compose как структурный образец.

### DoD

`docker compose -f deploy/docker-compose.stage.yml config` валиден. Приёмочный якорь: V-4, V-5.

## Task 4: скрипт обновления данных stage

### Classification: small

Файл: `deploy/refresh_stage_data.py` (новый; образец — `deploy/backup_make.py`).

- args: пути прод-БД, stage-БД, prod-media, stage-media;
- снимок: `sqlite3.connect('file:<prod>?mode=ro', uri=True)` → `src.backup(dst)`;
- контроль: `PRAGMA integrity_check` + `foreign_key_check` на снимке; не «ok» → exit ≠ 0 (выкладка останавливается);
- media: зеркало `shutil` (копирование + удаление лишнего; на сервере нет rsync);
- идемпотентен, ничего не удаляет в прода; только чтение прода (read-only соединение).

### Required Docs

Спека §2 D1, §4.5 шаг 2; `deploy/backup_make.py` (приём: backup API + integrity-проверки).

### DoD

`python3 -m py_compile`; локальная проба на паре временных sqlite-файлов (снимок + integrity ok; на битом файле — ненулевой выход). Приёмочный якорь: V-6.

## Task 5: deploy-stage.sh — конвейер выкладки стенда

### Classification: standard

Файл: `deploy/deploy-stage.sh` (новый; образец и канон кодов выхода — `deploy/deploy.sh`).

Переменные: `MEMO_STAGE_DIR` (default `/opt/memo-stage`), `MEMO_IMAGE_TAG` (обязателен), `HEALTH_TIMEOUT_SECONDS`. Рабочие пути: скрипты живут в `$MEMO_STAGE_DIR/deploy/`, вызовы — по абсолютным путям.

Последовательность (строго, с логом и каноном выходов 0–5 как в deploy.sh):
1. проверки предусловий (тег, существование compose-файла и env-файла; python3 на хосте — проба здоровья без curl);
2. `docker compose -f docker-compose.stage.yml stop`;
3. обновление данных: `python3 "$MEMO_STAGE_DIR/deploy/refresh_stage_data.py" --prod-db /opt/memo/data/memo.db --stage-db "$MEMO_STAGE_DIR/data/memo.db" --prod-media /opt/memo/media --stage-media "$MEMO_STAGE_DIR/media"` (сбой — стоп выкладки, код 2);
4. `docker compose pull`;
5. миграции: `docker compose run --rm stage-backend alembic upgrade head` (сбой — код 2, стек остановлен; расходящаяся цепочка кандидата падает здесь);
6. статики: вход — архив по фиксированному пути `$MEMO_STAGE_DIR/deploy/statics.tar.gz` (его кладёт воркфлоу; нет файла — стоп, код 1): распаковка с `--strip-components=1` + assert на `index.html` в корне → зеркало python-stdlib statics.incoming/ → statics/ (обновление на месте; переименование-своп запрещено — bind-mount держит каталог по inode); единственный владелец распаковки — этот скрипт, воркфлоу архив только доставляет;
7. `docker compose up -d`;
8. health: python-loop `urlopen` **внутри контейнера** (`docker compose exec -T stage-backend python3 -c '…urllib…http://localhost:8000/api/v1/health…'`) — на сервере `127.0.0.1` указывает на прод-edge.

### Required Docs

Спека §4.5 (последовательность и причины каждого шага); `deploy/deploy.sh` (канон кодов выхода, стиль лога).

### DoD

`bash -n`; сухая прогонка предусловий на машине без сервера даёт понятную ошибку, не мусор. Приёмочные якоря: V-1, V-6.

## Task 6: stage-воркфлоу + защитный nginx -t в продовом

### Classification: standard

Файлы: `.github/workflows/deploy-stage.yml` (новый), `.github/workflows/deploy.yml` (один шаг), `deploy/Dockerfile.edge` (имя builder-слоя `AS builder`, если не назван).

`deploy-stage.yml`:
- триггеры: `push: { tags: ['stage-*'] }`, `workflow_dispatch` с входом `ref` (required);
- `concurrency: stage-deploy` (cancel-in-progress: false), `environment: stage`;
- разрешение тега: из stage-тега push; при dispatch — ref чекаут + вычисление `stage-YYYYMMDD[a-z]`: первая свободная буква по образам-тегам дня в GHCR (см. урок в спеке §4.5); guard на charset `^[A-Za-z0-9][A-Za-z0-9._-]*$` (как прод);
- сборка образов: buildx с `-f deploy/Dockerfile.backend` / `-f deploy/Dockerfile.admin`, контекст — корень репозитория (как в prod-воркфлоу); имена — `${префикс}/memo/backend:<тег>` и `${префикс}/memo/admin:<тег>` (префикс тот же, что в prod-воркфлоу — по умолчанию `ghcr.io/mkosinov/memo`); admin получает build-arg `NEXT_PUBLIC_APP_VERSION=<тег>` (у backend публичных args нет);
- статики web: `docker buildx build -f deploy/Dockerfile.edge --target builder --output type=local,dest=out --build-arg NEXT_PUBLIC_APP_VERSION=<тег> .` (контекст — корень репозитория) → tar папки `out` в артефакт `statics.tar.gz`; в `Dockerfile.edge` builder-слой получает имя `AS builder` (правка — только имя, если не назван);
- nginx-gate в stage-воркфлоу НЕ нужен — оно не собирает edge-образ; gate `nginx -t` живёт только в продовом `deploy.yml`;
- деплой: scp `deploy-stage.sh`, `docker-compose.stage.yml`, `render-env.sh`, `refresh_stage_data.py` → `/opt/memo-stage/deploy/`; scp `statics.tar.gz` → `/opt/memo-stage/deploy/statics.tar.gz` (фиксированное имя; распаковку делает deploy-stage.sh — см. Task 5 шаг 6); рендер env: строки `KEY=VALUE` поверх ssh stdin → `render-env.sh --output /opt/memo-stage/env/stage.env` (контракт сверен — см. шапку плана); запуск `deploy-stage.sh <тег>`;
- payload env: по контракту спеки §4.5 (ENV=production, пути stage, CORS stage, CALLCHECK_TRANSPORT=smsru + ключ из secrets, OTP_TRANSPORT пусто, NOTIFICATION_ENABLED=false, FORWARDED_ALLOW_IPS закрепляет stage-compose через environment, SECRET_KEY/OTP_PEPPER из secrets окружения stage, HAWK/REDIS/TELEGRAM отсутствуют).

`deploy.yml` (прод): один шаг после сборки edge — `nginx -t` внутри образа по образцу `verify-edge.sh` (создать контейнер, docker cp фиктивной пары сертификатов в `/etc/nginx/certs`, запустить, `nginx -t`; не «голый» прогон — упадёт на отсутствии сертификатов). Существование `.github/workflows/deploy.yml` перепроверить перед правкой (у ревьюера glob не нашёл файл — у скаутов он есть и разобран).

### Required Docs

Спека §4.3, §4.5; `deploy.yml` (контракт prod-джобы: scp-набор, рендер env через stdin, ControlMaster-лимит ssh-соединений — переиспользовать); [[gh-environment-secrets-vs-variables]] — учётные данные Secrets, конфигурация Variables.

### DoD

YAML валиден (python-yaml parse); логика dispatch-тега покрыта локальной репетицией вычисления буквы; diff deploy.yml = ровно один шаг. Приёмочные якоря: V-1, V-7, V-8.

## Task 7: локальная верификация набора + PR + CI

### Classification: standard

- nginx: `nginx -t` обоих конфигов в контейнере с фиктивной парой сертификатов; `verify-edge.sh` зелёный на синхронном зеркале (и красный на намеренно сломанном — проба стража);
- compose: `config` обоих файлов; bash: `bash -n` скриптов; python: `py_compile`;
- workflows: parse YAML + прогулка по логике (триггеры, guard, payload);
- ветка `769-stage-server` от свежего main (общий клон: `git branch --show-current` перед КАЖДЫМ коммитом; чужие незакомиченные правки backend не трогать, коммитить только свои файлы поимённо);
- PR: описание с `Closes #769`; карточка → `PR (G7)`; CI по PR-событию (если проверок нет — dispatch `test.yml` + `web-checks.yml` на ветку по рецепту ci-manual-dispatch); зелёный CI → squash-merge без дополнительного вопроса.

### Required Docs

AGENTS.md «Harness seam» (общее дерево), «Git: Merge Gate»; [[ci-manual-dispatch]], [[merge-on-green-ci-no-extra-ask]].

### DoD

Все локальные проверки зелёные; PR открыт; CI зелёный; мерж. Приёмочный якорь: V-7.

## Task 8: runbook первого запуска + приёмка

### Classification: standard

Операционная задача (спека §5):
1. первый stage-деплой: `gh workflow run deploy-stage.yml -f ref=main` (создаёт сеть, папки, стек, копию данных); до этого — окружение GitHub `stage` наполнено (Secrets: SSH-трио, SMSRU ключ, SECRET_KEY, OTP_PEPPER — новые значения; Variables: конфигурация по контракту); V-9 (DNS/серт) проверить до/по ходу;
2. релиз v0.9.3 поездом: `scripts/release.sh v0.9.3 --milestone v1` (флаг обязателен — открытых мильстоунов 5), деплой зелёный;
3. приёмка §9: V-1…V-3, V-7…V-10 — механически (curl/ssh/логи); V-4, V-5, V-6 — с телефоном владельца (звонковая проверка, вход, повторная выкладка);
4. отчёт владельцу: что проверено машиной, что осталось на телефон.

### Required Docs

Спека §5, §9; [[deploy-by-procedure]] (референс-деплой из канона); [[release-chain-explain-main-to-server]].

### DoD

Стенд отвечает на stage-имени со статиками кандидата; прод-релиз зелёный; приёмочные проверки исполнены или переданы владельцу с точным списком.
