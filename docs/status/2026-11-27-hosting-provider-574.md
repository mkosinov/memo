# GH #574 — VPS-хостинг прода (Selectel): редирект не-канонов, ежечасная проба доступности, скрипт провижинирования хоста

- **Date**: 2026-11-27
- **Branch**: `574-hosting-provider-prod-vps` (base `b2d7a927` = main на
  момент старта IMPL; HEAD `ded51044`)
- **Status**: Completed — код (3/4 задач); PR IMPL-этапа открывается
  сразу после docser-коммита (CI-watch/merge — finishing/@manager).
  Task 4 — ручной этап (владелец + сеанс) ПОСЛЕ мержа, выполняемым не
  считается
- **Range**: base `b2d7a927` — 3 код-коммита `9556fc48..ded51044`,
  4 файла, +1132/−0
- **Issue**: #574 — VPS-хостинг прода (Selectel): выбор провайдера,
  создание сервера, домены. Милстоун v1 (релиз 2026-12-01). Цель
  владельца — сервис открывается с мобильного во время режимов «белых
  списков»; провайдер — Selectel (реестр РКН + сигнал выживания
  подсетей), канон — `colourmountains.ru`, `www` и кириллический
  `.рф` — постоянный 301 на канон. Issue закрывается PR IMPL-этапа
- **Спека**: `docs/specs/2026-11-27-hosting-provider-574-design.md`
  (рев.2; `## Visual Compliance Checks` = N/A) — на main, unchanged
  by IMPL
- **План**: `docs/plans/2026-11-27-hosting-provider-574-plan.md`
  (4 задачи: 1–3 код, 4 — ручной этап) — на main, unchanged by IMPL
- **Смежные волны**: #616 (деплой-стек, в main через PR #629 — база
  этой волны), #617 (nginx/TLS/продление сертификатов), #618 (бэкапы),
  #619 (go-live ранбук; snapshot-before-release уходит туда)

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3; 4 — ручной этап после мержа
(сервер ещё не существует — редирект и провижининг должны быть на main
к моменту релизного деплоя).

1. **Edge — редирект не-канонов (T1, `9556fc48` small)** —
   `deploy/nginx.conf` (+24): `map $host $memo_noncanon { hostnames;
   default 1; colourmountains.ru 0; }` на http-уровне + server-level
   `if ($memo_noncanon) { return 301
   https://colourmountains.ru$request_uri; }` в существующем
   443-server. Без новых location/server-блоков; port 80 (редирект +
   ACME) и HSTS не тронуты. `www.colourmountains.ru` и punycode
   `xn--b1acfa3biol7a6ce.xn--p1ai` получают 301 с сохранением пути и
   query до любых ответов приложения (куки на не-канонах не ставятся).
2. **Ежечасная проба доступности (T2, `9140d337` ci small)** —
   `.github/workflows/uptime.yml` (новый, 30 строк): `schedule` cron
   `5 * * * *` + `workflow_dispatch`, один job `probe`, один шаг
   `curl -fsS --max-time 30 https://colourmountains.ru/api/v1/health`,
   `permissions: contents: read`. Раннеры GitHub — вне РФ: доступность
   пробы не зависит от белых списков.
3. **Скрипт провижинирования хоста (T3, `ded51044` standard)** —
   `deploy/provision-vps.sh` (новый, 559 строк): CLI
   `--user <name> [--pubkey <path|key>] [--email <addr>]`, preflight
   root + Ubuntu, восемь идемпотентных блоков в порядке плана, каждый
   печатает следующий ручной шаг; три env-шва для тестов
   (`PROVISION_ETC_ROOT`, `PROVISION_OPT_ROOT`, `PROVISION_SWAPFILE`).
   Hermetic dry-run сьют `deploy/provision-vps.sh.test.sh` (новый,
   519 строк, PATH-шим-архитектура, не подключён к CI — как сиблинги
   `deploy/*.test.sh`).

### Архитекторские решения IMPL (объясняют поведение скрипта)

1. CLI `--user/--pubkey/--email`; preflight root + Ubuntu; восемь
   идемпотентных блоков, каждый печатает следующий ручной шаг; три
   env-шва тестов.
2. **Lock-out guard**: у deploy-пользователя должен быть ≥1 authorized
   key (из `--pubkey` или `~/.ssh/authorized_keys` вызывающего) до
   любой записи sshd-харденинга; sudoers drop-in валидируется
   `visudo -cf` до установки; passwordless sudo — только для key-only
   deploy-пользователя.
3. **DNS-гейт (закрытый зазор плана)**: план планирует DNS A-записи
   после первого прогона скрипта, поэтому блок 7 отказывает в выпуске
   сертификата, пока хотя бы одно из трёх имён не резолвится — печатает
   ручной шаг и завершается кодом 10 («paused: owner action required —
   re-run»).
4. **Deploy-hook (закрытый зазор плана)**: продления certbot обновляют
   только `/etc/letsencrypt`; бинд-маунт-копия в `/opt/memo/certs`
   обновляется самим хуком (dereference + атомарная замена) перед
   `docker exec edge nginx -t && docker exec edge nginx -s reload`
   (с 30.11 контейнер находится по compose-метке — см. обновление ниже).
5. `/opt/memo/deploy` создаётся и отдаётся deploy-пользователю
   (GitHub Actions кладёт туда deploy-скрипты по scp); права:
   `env` + `deploy` → deploy-пользователь, `data` + `media(+public)` →
   uid 1001, `certs` + `acme` → root (сверено с `deploy/render-env.sh`,
   `.github/workflows/deploy.yml`, `deploy/docker-compose.prod.yml`,
   `deploy/Dockerfile.backend`).

## Follow-up 2026-11-29 — план-пробел Task 2: ложно-зелёная проба на 302, schedule выключен до go-live

Branch `574-uptime-probe-strict` (base `f3fc9300`), 2 коммита
`3fea6c7a..6dead7e3`, 4 файла. Task 4 (ручной этап владельца) —
в процессе, issue #574 остаётся открытой (результат = созданный
сервер). **Дефект (найден 29.11):** проба T2
`curl -fsS --max-time 30` выходит 0 на любом HTTP < 400, а домен
сейчас отвечает 302 → лендинг Tilda — все 3 плановых прогона на main
были ложно зелёными, письмо о провале не ушло ни разу; после go-live
проба не заметила бы откат DNS на Tilda.

1. **Фикс пробы (`3fea6c7a`, standard, two-stage review ✅)** —
   логика пробы вынесена в новый `deploy/uptime-probe.sh`: exit 0
   ТОЛЬКО для HTTP 200 с маркером `"status"\s*:\s*"ok"` в теле;
   редиректы никогда не следуются; `--max-time 30` и URL unchanged;
   печатает `HTTP <code>`; транспортная ошибка → ненулевой выход.
   `.github/workflows/uptime.yml` — `actions/checkout@v4` + запуск
   `bash deploy/uptime-probe.sh`. Hermetic-сьют
   `deploy/uptime-probe.sh.test.sh` (новый) гоняет реальный скрипт
   против локальных python3-стабов на 127.0.0.1 — **22 passed /
   0 failed**, `bash -n` чисто; RED-базлайн против старой команды:
   302 → exit 0, 200-без-маркера → exit 0 (тест воспроизводит
   дефект). Evidence — статус → код выхода:

   | стаб-ответ | stdout | exit |
   | --- | --- | --- |
   | 200 `{"status":"ok","db":"connected"}` | `HTTP 200` | 0 |
   | 200 `{"status": "ok"}` (пробелы вокруг двоеточия) | `HTTP 200` | 0 |
   | 200 `{"status":"ok","db":"disconnected"}` | `HTTP 200` | 0 — только liveness, состояние БД вне зоны пробы |
   | 302 → Location на 200-стаб | `HTTP 302` + stderr «expected status 200, got 302 — redirects are not followed» | 1 |
   | 404 | `HTTP 404` | 1 |
   | 500 | `HTTP 500` | 1 |
   | 200 HTML без маркера | `HTTP 200` + stderr «health marker … missing» | 1 |
   | connection refused | `HTTP 000` + stderr curl + «curl transport error (curl exit 7)» | 1 |

2. **Решение владельца 29.11 (`6dead7e3`, trivial, architect
   spot-check ✅)** — `schedule:` в `uptime.yml` закомментирован
   в-файле с явным маркером: выключен до go-live (≈24 письма о
   провалах в день до запуска — шум); `workflow_dispatch` остаётся —
   ручной прогон до go-live ожидаемо красный; возврат 2026-12-01 —
   plain uncomment, cron `5 * * * *`; строка добавлена в go-live
    чеклист `docs/release/v1-2026-12-01.md`; `gh workflow disable` НЕ
    использовался.

## Follow-up 2026-11-30 — репетиционный вход memo.colourmountains.ru: исключение в map, поэтапный выпуск сертификата, гейт по memo

Branch `574-rehearsal-memo-entry` (base `94afaabd` = main на момент
старта), 4 коммита `96f974ac..b2947d38`, 5 файлов. Task 4 (ручной
этап владельца) — в процессе, issue #574 остаётся открытой
(результат = созданный сервер). **Решение владельца 29.11:**
репетиционная A-запись `memo.colourmountains.ru → 111.88.83.169`
снимает паузу провижининга БЕЗ перевода трёх главных имён — они
держат живой сайт Tilda до go-live; `memo.` обслуживается на edge
как есть — постоянный второй вход без канонизации (опция v1.x).
**Почему выпуск поэтапный:** Let's Encrypt HTTP-01 валидирует каждое
имя сертификата против сервера, куда то резолвится, — сертификат на
4 имени до перевода DNS выпустить нельзя (старый гейт пропускал на
VM потому, что главные имена резолвились на СТАРЫЙ сервер).

1. **Edge (`96f974ac`, trivial)** — `deploy/nginx.conf`: одна запись
   map `memo.colourmountains.ru 0;` рядом с `colourmountains.ru 0;`
   (точный хост, без wildcard; `www` и IDN сохраняют 301). Новых
   location/server-блоков нет; port 80, HSTS, `nginx.smoke.conf` и
   `verify-edge.sh` не тронуты.
2. **Провижининг (`1e82d72c` standard, комплаенс-фикс `28825ed7`;
   two-stage review ✅)** — CLI `--cert-mode rehearsal|golive`
   (default `rehearsal` — режим, который не может упасть на
   непропагированных именах) и `--server-ip A.B.C.D` (env-фолбэк
   `PROVISION_SERVER_IP`; явный — никогда не автоопределяется).
   DNS-гейт (оба режима; ТОЛЬКО `memo.colourmountains.ru`, три
   главных имени на него не влияют): `dig +short +time=3 +tries=1`
   @8.8.8.8, затем @1.1.1.1 — первый ответивший с ≥1 IPv4 решает,
   ответ обязан содержать IP сервера; иначе пауза exit 10 (IP не
   задан / имя не резолвится / резолвится мимо — печатается observed
   vs expected / оба резолвера недоступны); занятый port 80 в
   rehearsal — exit 11. Rehearsal: `certbot certonly --webroot`,
   `--cert-name colourmountains.ru`, один `-d memo.colourmountains.ru`
   (без `--expand` — существующая линия не ужимается). Go-live: тот
   же блок с `--expand` и `-d` ×4 (канон, `www`, IDN, `memo.`);
   занятый port 80 — без temp-server (ACME webroot отдаёт edge);
   пара в `/opt/memo/certs` заменяется, edge перезагружается,
   приёмочные команды печатаются; имя линии и deploy-hook unchanged.
3. **Доки (`b2947d38`)** — однострочные уточнения плана и спеки
   (решения 3–4, §DNS, сценарий 1).

**Команды сеанса Task 4.** Репетиция (сейчас): `sudo
./provision-vps.sh --user <user> --pubkey <pubkey> --email <email>
--server-ip <публичный IPv4>`. Go-live (после перевода трёх
A-записей и ожидания публичных резолверов): то же +
`--cert-mode golive` → SAN ×4, пара сертификатов заменена, edge
перезагружен → деплой релизного тега.

**Evidence:** сьют `deploy/provision-vps.sh.test.sh` RED `PASS 30 /
FAIL 103` (новый сьют против неизменённого скрипта) → GREEN
**PASS 155 / FAIL 0** (независимо перепрогнан quality-ревьюером);
`bash -n` чисто; `deploy/verify-edge.sh` **6/6** (три прогона: coder
×2, quality ×1); `git diff --check` чисто. Explore: ни один
app/deploy allow-list не требует `memo.` — host-only cookies
(`backend/src/auth/router.py:192-198`), нет TrustedHost-middleware,
same-origin `/api` (`packages/api-client/src/client.ts`),
`server_name _` + `Host $host`, ноль захардкоженных хостов в deploy.
Приёмка: A ✅ (map-запись, ограничения, verify-edge) · B ✅
(поэтапный выпуск, гейт, RED→GREEN) · C ✅ (однострочники план/спека).
Неблокирующие замечания ревью: комментарий теста «Documentation IPs
(RFC 5737)» неточен для `OLD_IP=132.243.191.28`; `--server-ip` не
range-проверяет октеты (худший случай — чистая пауза exit 10).

**Watch-item репетиции (CHECK, не дефект этой ветки):** в проде
`CORS_ORIGINS` остаётся на localhost-дефолтах (ничто в deploy его
не задаёт), а проверка login-CSRF
(`backend/src/auth/permissions.py:126-130`) требует, чтобы
присутствующий `Origin` был в этом списке → на сеансе Task 4
проверить логин и POST бронирования на
`https://memo.colourmountains.ru`.

**Решено 2026-11-30 отдельным PR (решение владельца — вариант A;
ветка `574-deploy-cors-hawk-dsn`, Refs #574):** в env/emit-список шага
`render prod env` в `deploy.yml` добавлены `CORS_ORIGINS`
(`vars.CORS_ORIGINS`; значение уже задано в окружении `production` —
оба канон-домена) и `HAWK_DSN` (`secrets.HAWK_DSN`; секрет уже
существовал, приложение начнёт читать его с #650). Пустые значения
по-прежнему опускаются `emit`-ом; `deploy/render-env.sh` не тронут;
спека #616 §3.3 синхронизирована.

**Инцидент репетиционного деплоя 2026-11-30 (run 46400217729; ветка
`574-deploy-ssh-multiplex`, Refs #574):** build job зелёный — 3 образа
`:rehearsal-20261130` в GHCR; deploy job упал на шаге «Copy deploy
files»: ufw `limit 22/tcp` на VPS — keyscan ×5 + ssh = 6 НОВЫХ
подключений за 30 с → REJECT, ядро `[UFW LIMIT BLOCK]` в 10:31:13Z.
Фикс — ssh-мультиплексирование + keyscan только ed25519 в
`deploy.yml` (этот PR); перезапуск — новый тег на main после мержа
(`gh run rerun` переиспользует старый файл workflow).

**Обновление 2026-11-30 (ветка `574-deploy-refresh-env`, коммит
`2738f8e9`, Refs #574):** деплой теперь при каждом прогоне обновляет
`/opt/memo/deploy/.env` (`MEMO_IMAGE_TAG` + `MEMO_REGISTRY_PREFIX`,
0644, без секретов) — ручные compose-команды на VPS резолвят образы;
dry-run-сьют `deploy.sh` 58/58. Task 4 продолжается, issue #574
остаётся открытой.

**Обновление 2026-11-30 (ветка `574-edge-reload-by-label`, коммит
`eb8312a3`, Refs #574):** дефект репетиции 30.11 — certbot deploy-hook
и ветка golive обращались к контейнеру `edge` по имени сервиса
(реальное имя `deploy-edge-1`, compose-проект `deploy`) →
`No such container: edge`: продление сертификата проходит, reload
nginx — нет; в golive пара копируется без reload. Исправлено (OK
владельца 30.11): контейнер находится по метке
`com.docker.compose.service=edge` (`docker ps -q --filter …`),
ноль/несколько совпадений — громкий отказ без угадывания имени
(в golive «ноль» = edge не запущен — некритично, как раньше). Сьют
`deploy/provision-vps.sh.test.sh` RED `PASS 159 / FAIL 17` → GREEN
**PASS 176 / FAIL 0** (quality-ревьюер перепрогнал). После мержа
(Task 4): перекопировать скрипт на VM, повторить rehearsal-режим
(идемпотентно — hook перезапишется), `sudo -n certbot renew --dry-run
--run-deploy-hooks --no-random-sleep-on-renew`.

## Верификация (финальные прогоны)

| Проверка | Результат |
| --- | --- |
| T1 — throwaway dockerized probe P1–P5 | green: не-канонические `www` и punycode → 301 с точным `Location` (path + query сохранены), без `Set-Cookie`; канон не редиректится; port 80 без изменений |
| T1 — `deploy/verify-edge.sh` | **6/6** стадий green |
| T2 — throwaway js-yaml валидатор workflow | **18/18** |
| T2 — behavioral-стаб пробы | 200 → exit 0, 404 → exit 22 |
| T3 — `bash deploy/provision-vps.sh.test.sh` | **PASS 94 / FAIL 0** |
| T3 — `bash -n` / shellcheck | чисто / без находок |
| Ревью | T1 code-compliance ✅; T2 code-compliance ✅; T3 code-compliance ✅ (вкл. аудит герметичности/безопасности) + code-quality ✅ (5 неблокирующих замечаний) |
| Visual gate (спека `## Visual Compliance Checks`) | N/A → exit 0 |
| Полный CI | гейт PR (manager-owned) |

## Behavioral Delta

Пользовательского поведения в коде нет — фича инфраструктурная. Дельта
вступает в силу после ручного этапа (Task 4) и релизного деплоя с этим
редиректом: клиент с не-канона (`www.colourmountains.ru`, кириллический
`.рф`) по HTTPS получает 301 на канон с сохранением пути и query (куки
не ставятся — редирект уровня nginx до приложения); владелец получает
ежечасную внешнюю пробу доступности прода. Целевая цель спеки —
достижимость сервиса с мобильного в режимах белых списков —
верифицируется приёмкой Task 4 (наблюдение владельца + сверка /24
выданного IP с сообществскими списками выживших подсетей).

## Известные остатки (open items, issues НЕ заводятся из этой волны)

- **Task 4 — ручной этап (владелец + сеанс), после мержа**: VM Selectel
  2 vCPU/2 ГБ/30 ГБ Ubuntu 24.04, проверка выданного IP (белые списки,
  пересоздание до остальной настройки при «мёртвой» подсети), DNS
  A-записи `@`, `www`, `xn--b1acfa3biol7a6ce.xn--p1ai` (Яндекс DNS),
  GitHub-секреты `DEPLOY_SSH_HOST/USER/KEY` + app-секреты, еженедельные
  снапшоты Selectel, проба egress ghcr.io, релизный деплой (нужен
  редирект на main), 5 приёмочных сценариев спеки +
  `certbot renew --dry-run --run-deploy-hooks`; снапшот-перед-релизом
  уходит в ранбук #619.
- **Uptime-воркфлоу**: ежечасная краснота с мержа до go-live снята
  решением владельца 29.11 — `schedule:` закомментирован до go-live,
  возврат 2026-12-01 (см. follow-up выше); ручной
  `workflow_dispatch`-прогон до go-live ожидаемо красный.
- **Неблокирующие замечания ревью** `deploy/provision-vps.sh(.test.sh)`:
  сценарий с падающим certbot-шимом (ассерт STARTED→STOPPED
  temp-server); `bash -n` сгенерированного хука; дублирование прозы
  header ↔ `usage()`; внятная ошибка при наличии docker CLI без
  compose-плагина; python3-шим оставляет один осиротевший `sleep`.
- **Кандидат**: подключить `deploy/*.test.sh` в CI (сейчас ни один из
  них не гоняется в CI; follow-up 29.11 добавил сиблинга
  `deploy/uptime-probe.sh.test.sh` — тоже вне CI).

## PR-заметки

- `Closes #574` — только в описании PR (канон репо), в коммиты не
  пишется; issue закрывается PR IMPL-этапа.
- Спека рев.2 и план (4 задачи) — на main, unchanged by IMPL;
  docser-коммит — только мета-доки (PLAN.md, CHANGELOG.md, этот файл).
- Доска: карточка #574 остаётся в рабочем статусе до создания PR
  (перевод в `PR (G7)` — на моменте `gh pr create`, не docser).

## Тронутые файлы (`git diff --name-only b2d7a927..ded51044`)

```
.github/workflows/uptime.yml
deploy/nginx.conf
deploy/provision-vps.sh
deploy/provision-vps.sh.test.sh
```

Дополнительно — follow-up 2026-11-29, branch `574-uptime-probe-strict`
(`git diff --name-only f3fc9300..6dead7e3`; исходный диапазон выше не
переписывается):

```
.github/workflows/uptime.yml
deploy/uptime-probe.sh
deploy/uptime-probe.sh.test.sh
docs/release/v1-2026-12-01.md
```

Дополнительно — follow-up 2026-11-30, branch
`574-rehearsal-memo-entry` (`git diff --name-only
94afaabd..b2947d38` — 4 коммита фичи; исходные диапазоны выше не
переписываются; docser-коммит поверх `b2947d38` сверх этого добавляет
только мета-доки: этот статус-файл и CHANGELOG.md):

```
deploy/nginx.conf
deploy/provision-vps.sh
deploy/provision-vps.sh.test.sh
docs/plans/2026-11-27-hosting-provider-574-plan.md
docs/specs/2026-11-27-hosting-provider-574-design.md
```

## References

- **GitHub Issue**: #574
- **Design Spec**: `docs/specs/2026-11-27-hosting-provider-574-design.md`
  (рев.2)
- **Plan**: `docs/plans/2026-11-27-hosting-provider-574-plan.md`
- **Смежные**: #616 (деплой-стек), #617 (nginx/TLS/DNS), #618 (бэкапы),
  #619 (go-live ранбук)
- **PR**: открывается сразу после docser-коммита
