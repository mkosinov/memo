# План: 574 — VPS-хостинг прода (Hostkey)

Дата: 2026-11-27 · Задача: #574 (остаётся открытой до готовности сервера — Task 4) · Спека: `docs/specs/2026-11-27-hosting-provider-574-design.md`

## Goal

Ввести прод-сервер (Hostkey vm.nano, Москва, 2 ГБ) в строй: единственная кодовая правка (edge-редирект), скрипт провижининга хоста, workflow ежечасной пробы доступности — и ручной этап создания сервера с приёмкой по 5 сценариям спеки. Поведенческая дельта — в спеке (`## Behavioral Delta`), здесь не дублируется.

## Architecture

Три зоны изменений поверх стека #616 (compose в main, PR #629):

```mermaid
flowchart TD
    UI["Браузер клиента (мобильный в Сочи)"] -->|"HTTPS 443"| EDGE["edge (nginx) в VM Hostkey (Москва)"]
    GW["GitHub Actions"] -->|"деплой по SSH, schedule-проба"| VM["VM: 2 vCPU / 2 ГБ + swap / Ubuntu 24.04"]
    VM --> EDGE
    EDGE -->|"не-канон: 301 на канон"| UI
    EDGE -->|"канон"| APP["backend + admin + статика web"]
```

- `deploy/nginx.conf` — map + server-level `return 301` для не-канонов (единственная правка продукта);
- `deploy/provision-vps.sh` — новый скрипт провижининга (новый файл);
- `.github/workflows/uptime.yml` — новый scheduled-воркфлоу (новый файл);
- VM, DNS-записи, GitHub-секреты — вне git (панели Hostkey/Яндекса/GitHub — владелец, Task 4).

## Tech Stack

nginx 1.29-alpine (edge), Docker CE + compose v2, certbot (snap), GitHub Actions, Ubuntu 24.04 LTS, SQLite (без изменений).

---

## Task 1: Edge — редирект не-канонов на 443

### Classification: small

В существующем 443-сервере `deploy/nginx.conf`:
- на уровне http (conf.d-файл включается в http) — `map $host $memo_noncanon { hostnames; default 1; colourmountains.ru 0; }`;
- на уровне server — `if ($memo_noncanon) { return 301 https://colourmountains.ru$request_uri; }`.

Хосты не-каноны (любой, кроме канона) → `301 https://colourmountains.ru$request_uri`; канон — без изменений. **Ограничения из спеки обязательны**: без новых location-станз, без второго server-блока, порт 80 не трогать (ACME `^~ /.well-known/acme-challenge/` живёт в port-80 catch-all), HSTS-строку не менять, `nginx.smoke.conf` и `deploy/verify-edge.sh` не трогать.

### Required Docs

- Спека §«Edge: редирект не-канонов» (механика, статус 301 и почему не 308) и §«Зафиксированные решения» п.3 (матрица имён);
- Заголовок `deploy/nginx.smoke.conf` (KEEP IN SYNC-контракт) и header `deploy/verify-edge.sh` (что именно сверяет страж stage 1).

DoD: `deploy/verify-edge.sh` проходит все стадии (в diff нет новых location-станз — страж не задет); `nginx -t` на prod-конфе зелёный; живая curl-проба редиректа — в приёмке Task 4 (сценарий 2 спеки).

---

## Task 2: Workflow ежечасной пробы доступности

### Classification: small

Новый `.github/workflows/uptime.yml`:
- триггеры: `schedule: cron "5 * * * *"` (ежечасно, 5-я минута) + `workflow_dispatch`;
- один шаг: `curl -fsS --max-time 30 https://colourmountains.ru/api/v1/health` — провал = красный run → штатное уведомление GitHub (email владельца);
- URL захардкожен с комментарием (один прод-домен, переменная не нужна); job-комментарий: «до go-live run'ы ожидаемо красные».

### Required Docs

- Спека §«Зафиксированные решения» п.7 (этаж мониторинга) и §«Сеть» (путь healthcheck через edge).

DoD: `workflow_dispatch` прогон выполняется (на PR — синтаксис и права); после go-live — зелёный ежечасный run. Внешний чек сценария 1 спеки.

---

## Task 3: Скрипт провижининга хоста

### Classification: standard

Новый `deploy/provision-vps.sh` (bash, `set -euo pipefail`, безопасен к повторному запуску): по порядку из спеки §«Требования» —
1. non-root sudo-пользователь + SSH-хардендинг (`PasswordAuthentication no`, `PermitRootLogin no`, вход только по ключу);
2. `ufw`: `limit 22/tcp`, allow 80/443;
3. swap 2 ГБ + `vm.swappiness=10`;
4. Docker CE из официального репозитория + compose-плагин v2; проверка `python3` (health-проба деплой-скрипта; в Ubuntu 24.04 есть штатно — скрипт проверяет и доустанавливает при отсутствии);
5. certbot из snap (+ штатный systemd-таймер);
6. хост-пути: `/opt/memo/env` (production.env 0600 — сам файл рендерится деплой-воркфлоу при каждом деплое; `ENV=production` вшито литералом в его payload), `/opt/memo/data` (chown 1001:1001), `/opt/memo/media` (+`media/public`), `/opt/memo/certs`, `/opt/memo/acme`;
7. bootstrap-выпуск сертификата (курица-яйцо: edge отказывается стартовать без пары сертификатов, поэтому webroot-выпуск до деплоя обслуживает временный сервер): поднять временный `python3 -m http.server 80 -d /opt/memo/acme` (python3 уже установлен шагом 4, порт 80 свободен — edge ещё не деплоился) → `certbot certonly --webroot -w /opt/memo/acme -d colourmountains.ru -d www.colourmountains.ru -d xn--b1acfa3biol7a6ce.xn--p1ai -d memo.colourmountains.ru` → остановить временный сервер → скопировать пару в `/opt/memo/certs`. Продления после деплоя идут webroot'ом через ACME-location самого edge; выпуск поэтапный (поправка 2026-11-29: HTTP-01 валидирует каждое имя на сервере, куда оно резолвится, а основные имена до флипа смотрят на Tilda): репетиция — `--cert-mode rehearsal` (по умолчанию) выпускает только `-d memo.colourmountains.ru` в lineage `--cert-name colourmountains.ru`; гоу-лайв — тот же блок с `--cert-mode golive` (`--expand` до четырёх имён, пара в `/opt/memo/certs` заменяется, edge перезагружается); гейт паузы (exit 10) — `memo.colourmountains.ru` через публичный резолвер (8.8.8.8/1.1.1.1) → IP этого сервера (`--server-ip`), основные имена в гейте не участвуют;
8. deploy-hook reload: hook-файл certbot (контейнер edge находится по compose-метке `com.docker.compose.service=edge` — имя контейнера `deploy-edge-1`, не `edge`; `docker exec "$cid" nginx -t && … nginx -s reload`) — срабатывает при продлениях после деплоя (проверка хука — Task 4: до деплоя контейнера edge не существует).

В скрипт НЕ входит (ручные шаги Task 4): создание VM, DNS-записи, GitHub-секреты, деплой. Скрипт печатает следующий ручной шаг после каждого завершённого блока.

### Required Docs

- Спека §«Требования» (полный перечень) и §«Готовность к белым спискам» (чек-лист выполняется ДО скрипта — сверка IP первый шаг);
- Header `deploy/deploy.sh` (контракт путей, которые скрипт готовит: env/data/media/certs/acme, пара fullchain.pem+privkey.pem).

DoD: прогон на свежесозданной VM (Task 4) завершается без ошибок; деплой-скрипт проходит префлайт (пути, python3 и сертификаты найдены). Проверка deploy-hook (`certbot renew --dry-run --run-deploy-hooks`) — в Task 4 после деплоя: до него контейнера edge не существует. Прибор приёмки — сценарии 1–3 спеки на живом сервере.

---

## Task 4: Создание сервера и приёмка (ручной этап — владелец + этот сеанс)

### Classification: standard

(многошаговый этап приёмки всего релизного стека; кода не касается и файлов не меняет — Dispatch-секция не требуется: нет ни >5 файлов, ни полного прогона тестов; исполнители указаны в шагах)

Не-кодовый этап, исполняют владелец (панели) и сеанс (проверки). Порядок:
1. Владелец: VM в Hostkey — тариф vm.nano (2 vCPU, 2 ГБ RAM, 60 ГБ SSD), локация **Москва**, Ubuntu 24.04 LTS, выделенный статический IPv4. Цена RU-слота фиксируется при заказе (отказ-порог ~1500 ₽/мес → Timeweb 800 ₽ регионы; лестница отката — в спеке, решение 1).
2. **Сразу после создания** — сверка выданного IP со списками выживших подсетей (спека §«Готовность к белым спискам»; промах → пересоздание VM до любых настроек). *Выполнено 29.11: точного /24 и покрывающих CIDR нет ни в одном списке, ASN подтверждён (AS50867) — для Hostkey это «нет данных» (провайдер не мерялся), VM оставлена.*
3. Прогон `deploy/provision-vps.sh` (Task 3) — инфра-часть (шаги 1–6); скрипт встаёт в штатную паузу (exit 10) до DNS. Репетиция стека до флипа — TLS-off оверрайдом, пробы по IP; DNS до гоу-лайва не трогать.
4. Владелец: убеждается в доступе к ЕСИА; секреты в GitHub: `DEPLOY_SSH_HOST` / `DEPLOY_SSH_USER` / `DEPLOY_SSH_KEY` и учётные данные приложения (`SECRET_KEY`, `OTP_PEPPER`, `SMSRU_CALLCHECK_API_KEY`). Бэкапы/снапшоты Hostkey: еженедельные по расписанию (50 ГБ); ручной снапшот перед каждым релизом (единственный слот) — в ранбук релиза. Проба egress: pull тестового образа из ghcr.io; при провале — зеркало + `MEMO_REGISTRY_PREFIX`.
5. **ГОУ-ЛАЙВ** (час выбирает владелец; до этого момента домены обслуживают текущий сайт на Tilda — **DNS не переключать**; `memo.colourmountains.ru` уже указывает на сервер и используется репетиционным входом): флип трёх A-записей в панели Яндекса (`@`, `www`, punycode-IDN → IP сервера) → распространение (проверка через публичные резолверы) → довыполнение provision (cert-часть: сертификат уже выпущен на этапе репетиции через memo, при необходимости продлить/перевыпустить) → деплой релизного тега → сид контента (ранбук #612, `--csv`) → приёмка по сценариям спеки: 1 — HTTPS 200, SAN на четыре имени, `Set-Cookie: Secure; HttpOnly; SameSite=Lax`; 2 — `301` с сохранением пути/query на оба не-канона, без `Set-Cookie`; 3 — деплой из GitHub Actions зелёный (пробы ранбука #619); 4 — restore-drill из снапшота + `PRAGMA integrity_check`; 5 — IP в списках + наблюдение владельца во время ограничения; плюс `certbot renew --dry-run --run-deploy-hooks`. Клиентский зазор между флипом и зелёной приёмкой — минуты.

### Required Docs

- Спека целиком (сценарии = чек-лист приёмки, §«SSH и деплой» — секреты);
- Ранбук приёмки #619 (пробы сценариев 1–3).

DoD: все 5 сценариев спеки имеют зафиксированный результат (зелёный чек или зафиксированное отклонение с комментарием на issue); карточка #574 → `In-main` после закрытия PR IMPL-этапа.
