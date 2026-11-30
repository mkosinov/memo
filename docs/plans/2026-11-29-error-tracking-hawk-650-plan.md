# План #650 — Алерт админу при отказе запуска проверки звонком (Hawk)

Спека: `docs/specs/2026-11-29-error-tracking-hawk-650-design.md` (в main, 1f342a11; строка канона auth.md — в том же коммите). Поведенческая дельта — в спеке (§3), сценарии — §4, тесты — §6, ручные приёмки — §7. Правки план-ревьюера 29.11 вкомментированы: дымовой гейт — отдельная Task 2 сразу после зависимостей (спека зовёт его «задача 1 внедрения» — по смыслу это первый содержательный шаг, Task 1 — только окружение); test_no_token_noop перенесён в Task 3; глотание ошибок SDK — явно в Task 3; регистрация у Hawk — в Task 6; Dispatch — только исполнители-агенты, ручные шаги владельца — в теле Task 6.

## Goal

При отказе `POST /api/v1/auth/call/initiate` класса «сервис лежит» (503: нет транспорта / ошибка провайдера sms.ru / глобальный потолок) и при упоре в рейт-лимиты (429) бэкенд отправляет событие в Hawk (алерт админу в Telegram, у 429 — по порогу на стороне Hawk) и пишет warning-строку в серверный журнал. 422 и тихий 202 стафф-номеров не отправляются. Сырые PII в события не попадают никогда. Без `HAWK_DSN` поведение ровно прежнее.

## Architecture

```mermaid
flowchart TD
    A["initiate: отказ"] --> B{"Класс отказа"}
    B -->|"503: нет транспорта / ошибка провайдера"| C["capture в router.py:541-542"]
    B -->|"503: глобальный потолок"| D["capture в callcheck_gates (raise)"]
    B -->|"429: гейт лимита"| E["capture в usecase (gate известен)"]
    C --> W["обёртка error_tracking.py: warning в журнал + fingerprint + теги"]
    D --> W
    E --> W
    W --> S{"отбор rate-limit: не более 20/мин"}
    S --> T["sentry-sdk transport — фоновый поток с таймаутом"]
    T --> H["Hawk: группа по fingerprint, алерт @hawkso_bot"]
```

Точки capture — существующие точки возникновения/маппинга отказа (§5.3 спеки); новых слоёв абстракции нет. Автозахват sentry-sdk отключён — события рождаются только явными вызовами обёртки.

## Tech Stack

Python 3.12, FastAPI, SQLAlchemy (существующее), `sentry-sdk` (новая зависимость, транспорт на DSN проекта Hawk), pytest.

## Task 1: Зависимости и настройка `HAWK_DSN`

### Classification: small

`backend/pyproject.toml` (+`uv.lock`): `sentry-sdk`; mypy-оверрайд `ignore_missing_imports` для пакета (по образцу telethon). `backend/src/core/config.py`: `HAWK_DSN` — опциональный `SecretStr`, без валидатора fail-fast (контраст с обязательным валидатором callcheck-транспорта — фича опциональна по дизайну). `backend/.env.example`: строка с комментарием «опционально; без него алерты выключены».

### Required Docs

Спека §5.2; `docs/domain-rules/auth.md` (дисциплина маскирования).

### DoD

`uv sync` в контейнере проходит с новой зависимостью; `Settings` читает `HAWK_DSN` как опциональный `SecretStr` (юнит-тест конфига без ключа — старт без исключений; сам capture-нооп проверяется в Task 3, `test_no_token_noop` там же).

## Task 2: Дымовой гейт Sentry-совместимости Hawk

### Classification: small

**Гейт всего плана — до написания кода обёртки и инструментирования.** Скрипт `backend/scripts/hawk_smoke.py`: инициализация `sentry-sdk` (без интеграций автозахвата) на DSN из env, `capture_message` с тестовым fingerprint и тегом `smoke`. DSN предоставляет владелец в момент запуска (не в репо; у владельца проект зарегистрирован). Прогон: `python backend/scripts/hawk_smoke.py` с `HAWK_DSN` владельца.

Критерии прохождения (спека §7 п.4): событие видно в дашборде Hawk; fingerprint группирует (событие легло в группу по тестовому fingerprint); Telegram-алерт от @hawkso_bot пришёл владельцу.

### Required Docs

Спека §7 п.4, §8 (риск Sentry-совместимости, запасной путь — нативный `hawk-python-sdk`).

### DoD

Владелец подтвердил: событие в дашборде, группировка работает, алерт в Telegram получен. Провал любого критерия → **СТОП**: возврат к выбору SDK — запасной путь требует возврата в дизайн (спека §8), задачи 3–6 не начинаются.

## Task 3: Модуль-обёртка `backend/src/error_tracking.py` + кольцо A тестов

### Classification: standard

Один модуль (весь импорт SDK — здесь): `init_from_env(settings)` — ранний вызов в `backend/src/main.py` до создания приложения, **без** интеграций автозахвата (Starlette/FastAPI/system hook off), DSN-инициализация в try/except (битый DSN → no-op + warning); `send_default_pii=False`. `capture_callcheck_unavailable(masked_phone, ip_hash)` и `capture_callcheck_rate_limit(masked_phone, ip_hash, gate)` — `capture_message` с константными заголовками («Запуск проверки звонком недоступен», «Упор в рейт-лимит при запуске проверки звонком») и fingerprint (`callcheck-initiate-unavailable` / `callcheck-rate-limit`), теги `gate`/`environment`, контекст — только обезличенные поля; каждый capture пишет warning в серверный журнал (логгер `memo.error_tracking`). Отбор rate-limit: ≤20 событий/мин на процесс, сверх — дроп. `before_send`: рекурсивная чистка телефонных паттернов (`+7…`, `8…`, разделители) во вложенных строках, падение чистки → событие отбрасывается. **Глотание ошибок — явно**: любой сбой вызова SDK (транспорт кидает исключение / возвращал ошибку) глотается обёрткой с warning своими средствами — нейтрализация печати SDK в stdout (спека §5.1).

Тесты кольца A (новый файл `backend/tests/test_error_tracking.py`, паттерн — транспорт-заглушка sentry Client + caplog по образцу `test_auth_otp_api.py`): `test_hawk_down_does_not_break_initiate` (зависающий транспорт — вызывающий код не блокируется), `test_transport_error_swallowed` (транспорт кидает исключение — проглочено, warning в журнале), `test_before_send_scrubs_phone_shapes`, `test_rate_limit_sampling_caps_burst`, `test_bad_dsn_noop`, `test_capture_writes_warning_log`, `test_no_token_noop` (спека, тест 13).

### Required Docs

Спека §5.1, §6 (кольцо A); `docs/domain-rules/auth.md` (маскирование).

### DoD

Тесты кольца A (спека, тесты 1–5 + 13) green — RED-GREEN-REFACTOR; сценарий 7 покрыт (`test_hawk_down_does_not_break_initiate`, `test_no_token_noop`).

## Task 4: Инструментирование пути initiate

### Classification: standard

Три точки capture (спека §5.3): маппинг `CallcheckUnavailableError`/`CallcheckProviderError` в роутере — `capture_callcheck_unavailable`; raise глобального потолка в `callcheck_gates.py` — тот же capture с `gate=global-cap`; отказ гейтов 429 в usecase (`callcheck_login.py:174-175`, идентичность гейта известна в месте raise) — `capture_callcheck_rate_limit` с `gate=phone|ip|distinct-phones`. 422 и тихий 202 стафф-номеров — без capture. `mask_phone`/`hash_ip` — существующие функции.

Тесты кольца B — расширение `backend/tests/test_auth_call_initiate.py` (паттерн `stub_provider` + spy на capture-обёртке): тесты 6–12 спеки (`test_initiate_provider_error_captures_event`, `test_initiate_no_transport_captures_event`, `test_global_cap_captures_event`, `test_rate_limit_captures_event_with_gate_tag`, `test_phone_invalid_no_event`, `test_capture_event_tags_and_context`, `test_repeat_failures_share_fingerprint`).

### Required Docs

Спека §5.3, §6 (кольцо B), §4 (сценарии); `docs/domain-rules/auth.md` (раздел «Методы авторизации клиента» — строка про мониторинг уже в main с коммитом спеки 1f342a11, использовать как справочник).

### DoD

E2E-якоря сценариев green — RED-GREEN-REFACTOR: сценарий 1 (`test_initiate_provider_error_captures_event`), сценарий 2 (`test_initiate_no_transport_captures_event`), сценарий 3 (`test_global_cap_captures_event`), сценарий 4 (`test_repeat_failures_share_fingerprint`), сценарий 5 (`test_rate_limit_captures_event_with_gate_tag`), сценарий 6 (`test_capture_event_tags_and_context`).

## Task 5: Деплой-обвязка

### Classification: small

`.github/workflows/deploy.yml`: env-строка и emit-строка `HAWK_DSN` в render-env-поток (по аналогии с `CALLCHECK_TRANSPORT`/`SMSRU_CALLCHECK_API_KEY`, deploy.yml:203-204,273-274). Сам секрет в GH Environment `production` — ручной шаг владельца (Task 6), в репо не попадает.

### Required Docs

Спека §5.2, §7; конвенции деплоя #616.

### DoD

YAML валиден, имя переменной совпадает с конфигом; CI PR green.

## Task 6: Полная верификация и ручные дымовые приёмки

### Classification: standard

Полный прогон бэкенд-тестов; фронтовые e2e не затрагиваются (фикстуры `frontend/web/e2e/fixtures/callcheck.ts` перехватывают initiate на уровне сети — убедиться одним прогоном cabinet/auth-спеков). CHANGELOG (конвенция репо для фич — дополнение к спеке, не новая поведенческая дельта).

Ручные шаги владельца (гейт приёмки задачи, не Dispatch) — спека §7 полностью, по порядку:
1. Регистрация на hawk-tracker.ru, проект «memo-backend», сверить актуальный прайс (Task 2 уже требовала DSN — если владелец делал регистрацию ради дымового гейта, шаг засчитан);
2. DSN проекта → GH Secret окружения `production`;
3. бот @hawkso_bot + правила уведомлений (503 — немедленно, 429 — порог 10/15 мин);
4. приёмка на копии стенда: невалидный ключ sms.ru → initiate → алерт пришёл в Telegram → вернуть ключ.

### Dispatch:

1. Полная верификация (бэкенд-сюита + lint) — @tester — зелёная сюита, отчёт о падениях.
2. Прогон cabinet/auth e2e-спеков (не затронуты) — @tester — green.
3. CHANGELOG + сверка канона со спекой (канон auth.md уже в main с 1f342a11 — только проверить, что формулировка не разошлась со спекой) — @docser — строка в CHANGELOG, расхождений нет.

### Required Docs

Спека §6, §7; CHANGELOG-конвенции репо.

### DoD

Полная бэкенд-сюита green (тесты 1–13 спеки); e2e-прогон cabinet/auth без регрессий; владелец подтвердил получение Telegram-алерта на стенде (сценарий 1 на живом sms.ru-отказе).
