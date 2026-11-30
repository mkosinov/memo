# GH #650 — Алерт админу при отказе запуска проверки звонком: события в Hawk через `sentry-sdk` (backend)

- **Date**: 2026-11-30
- **Branch**: `650-error-tracking-hawk` (base `a527b75d` = main на момент
  старта IMPL; HEAD `91406c9e` = merge main `f1dbe493` (#611) — один
  конфликт в `test_auth_call_initiate.py` разрешён, кольцо B сохранено)
- **Status**: Completed — IMPL завершён (6/6 задач); PR pending — п.5
  приёмки (живой sms.ru-отказ на стенде) ждёт решения владельца
  (PR ждёт или мержится первым)
- **Range**: 7 коммитов ветки `b04ef3ac..c3d33293` + merge
  `91406c9e`; дельта против merged-main — 15 файлов, +1197/−12
  (7 `backend/src/**`, 1 `backend/scripts`, 3 `backend/tests/**`,
  `deploy.yml`, `pyproject.toml` + `uv.lock`, `.env.example`,
  `alembic/env.py`, errata-ревизия спеки)
- **Issue**: #650 — алерт админу при отказе запуска проверки звонком:
  события двух классов («Запуск проверки звонком недоступен» — 503:
  нет транспорта / ошибка провайдера sms.ru / глобальный потолок с
  тегом `gate=global-cap`; «Упор в рейт-лимит при запуске проверки
  звонком» — 429 с тегом гейта `phone|ip|distinct-phones`) уходят в
  Hawk (Sentry-совместимый трекер) через `sentry-sdk` 3.0.1; 422 и
  тихий 202 — без события; без `HAWK_DSN` поведение ровно прежнее
- **Спека**: `docs/specs/2026-11-29-error-tracking-hawk-650-design.md`
  — на main с фазы DESIGN (`1f342a11`, вместе со строкой канона
  `auth.md`); errata 30.11 по итогам дымового гейта — веткой
  (`95b73d22`, §7 п.4/§8)
- **План**: `docs/plans/2026-11-29-error-tracking-hawk-650-plan.md` —
  6 задач, на main с фазы DESIGN
- **Домен**: `docs/domain-rules/auth.md` — строка мониторинга в
  каноне с `1f342a11` (main); на ветке сверена со спекой §5.1/§5.3
  вкл. errata 30.11 — расхождений нет (файл не менялся)

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3 → 4 → 5 → 6.

1. **Зависимость и настройка (T1 small, `b04ef3ac`)** —
   `sentry-sdk>=3.0.1` в `pyproject.toml` + `uv.lock`; опциональная
   настройка `HAWK_DSN` (`SecretStr`) в `core/config.py` по образцу
   callcheck-настроек (без валидатора — фича опциональна по дизайну);
   `.env.example` с комментарием «опционально; без него алерты
   выключены». Ревью compliance ✅.
2. **Дымовой гейт Sentry-совместимости (T2 small, `b303a215`)** —
   `backend/scripts/hawk_smoke.py`: три события (два класса + error) на
   реальный DSN. Прогон владельца 30.11: `exit 0`, все 3 события
   доставлены в Hawk (`k1.hawk.so`) — доставка через
   Sentry-совместимый шлюз доказана. Errata спеки веткой (`95b73d22`):
   Hawk группирует **по заголовку** (клиентский fingerprint остаётся
   в payload, но группировкой не является); уровень события —
   `error`; владелец принял шум несгруппированных событий для v1.
   Ревью compliance ✅.
3. **Модуль `error_tracking.py` + кольцо A (T3 standard,
   `e05788d5` + фикс `98b65565`)** — инициализация до создания
   приложения (no-op без `HAWK_DSN`; битый DSN → no-op + warning,
   старт не ломается); автозахват выключен (события — только явные
   вызовы обёрток); `capture_callcheck_unavailable` /
   `capture_callcheck_rate_limit` над `capture_message` с
   константными заголовками, тегами `gate`/`environment`,
   `send_default_pii=False`; отбор 429 ≤20/мин на процесс;
   `before_send` — дублирующий скраб телефонных паттернов (фикс
   `98b65565`: границы hex — скраб не трогает hex-строки, тест
   `test_before_send_spares_hex_strings`); каждый capture параллельно
   пишет warning-строку в журнал (`memo.error_tracking`). Ревью
   compliance ✅ + quality ✅ (одна minor-правка regex — закрыта
   фиксом).
4. **Три точки capture + кольцо B (T4 standard, `a85bd2f5`)** —
   capture в существующих точках отказа: нет транспорта / ошибка
   провайдера / глобальный потолок (503-класс) и гейт-отказ 429
   (гейты в `callcheck_gates.py`); router-путь не дублирует (422 и
   тихий 202 — без события). Ревью compliance ✅ + quality ✅.
5. **Деплой (T5 small, `c3d33293`)** — `.github/workflows/deploy.yml`:
   env-строка + emit-строка `HAWK_DSN` в render-env-поток через
   `secrets.*` (+2 строки, по аналогии с callcheck-переменными).
   Spot-check архитектора (тривиальный критерий).
6. **Верификация и мета-доки (T6 standard)** — полный backend-прогон
   на merged-дереве, e2e cabinet/auth/callcheck без `HAWK_DSN`,
   CHANGELOG, сверка канона, этот файл. Ручные шаги владельца §7 —
   п.1–2 выполнены (регистрация + DSN; секрет GH Environment
   `production` существует с #574), п.3 (бот + правила) — владелец,
   п.4 дымовой гейт — выполнен 30.11 (errata), п.5 (стендовая приёмка
   на живом sms.ru-отказе) — PENDING (решение владельца: PR ждёт или
   мержится первым).

### Внеплановые правки (приняты)

- `backend/alembic/env.py`: `disable_existing_loggers=False` —
  alembic'овский `fileConfig` отключал журнальный логгер, и
  warning-строка `memo.error_tracking` терялась под миграциями.
- `backend/pyproject.toml`: per-file ignore `RUF001` — кириллические
  заголовки событий («Запуск проверки звонком…») триггерили правило
  о lookalike-пунктуации.

## Верификация (финальные прогоны на merged-дереве `91406c9e`)

| Проверка | Результат |
| --- | --- |
| Backend pytest (полный) | **4664 passed / 1 failed / 93 skipped** — единственный failure пре-существующий, env-зависимый `tests/test_callcheck_wiring.py::test_validator_smsru_without_key_field_fails_fast` (красный и на base) |
| Coverage | **90.03 %** |
| Линт-бюджет | ruff **104/104**, mypy **0** |
| Кольцо A | `tests/test_error_tracking.py` — обёртки, before_send (вкл. `test_before_send_spares_hex_strings`), отбор 429, no-op без DSN |
| Кольцо B | `tests/test_auth_call_initiate.py::TestInitiateCaptureRingB` — 7 тестов (503×3-причины, 429+тег гейта, отсутствие событий на 422/тихий 202) |
| Config | `tests/test_settings_hawk_dsn.py` — опциональность `HAWK_DSN` (`SecretStr`) |
| Тесты спеки 1–13 | зелёные на unit/API-уровне |
| Web e2e cabinet/auth/callcheck (8 файлов) | **15 passed / 0 failed** — стек из этого worktree БЕЗ `HAWK_DSN` (поведение прежнее) |
| Visual gate | спека не задает визуальных якорей — N/A → exit 0 |
| Дымовой гейт (владелец, 30.11) | `exit 0`, 3 события доставлены в `k1.hawk.so` (errata §7 п.4) |

## Приёмка (спека §7 — ручные шаги владельца)

1. **п.1–2** — сделаны владельцем: регистрация Hawk + DSN проекта;
   секрет GH Environment `production` `HAWK_DSN` существует с #574.
2. **п.3** (бот @hawkso_bot + правила уведомлений: 503 — немедленно,
   429 — порог) — владелец.
3. **п.4** (дымовой гейт на копии стенда) — выполнен 30.11, доставка
   доказана (errata).
4. **п.5** (приёмка на живом sms.ru-отказе: невалидный ключ →
   initiate → алерт в Telegram → вернуть ключ) — **PENDING**,
   решение владельца: PR ждёт приёмки или мержится первым.

## Behavioral Delta

По спеке (§3) — дополнение к пути initiate, контракт API не меняется:

- отказы initiate 503-класса и 429 дополнительно уходят в Hawk
  (уровень события `error`) и дублируются warning-строкой в серверный
  журнал `memo.error_tracking` — ответы клиенту прежние;
- в события попадают только обезличенные поля (`masked_phone`,
  `ip_hash`); `before_send`-скраб страхует телефонные паттерны;
- без `HAWK_DSN` поведение ровно прежнее (журнальная строка остаётся).

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- Hawk «Группировка событий» (regex-шаблоны слияния заголовков) —
  если шум несгруппированных событий вырастет (решение владельца
  30.11: «когда начнет заваливать, тогда и разберемся»).
- Политика ротации DSN.
- `tests/test_callcheck_wiring.py::test_validator_smsru_without_key_field_fails_fast`
  env-зависим (пре-существующий, см. #611 status).

## PR-заметки

- `Closes #650` — только в описании PR (канон репо), в коммиты не
  пишется.
- Спека (с errata `95b73d22`) и план — errata уедет с этим PR; спека
  и план на main с фазы DESIGN. Docser-коммит — только мета-доки
  (PLAN.md, CHANGELOG.md, этот файл); канон `auth.md` не менялся
  (расхождений со спекой нет).
- Доска: карточка #650 остаётся в рабочем статусе до решения по п.5
  и создания PR (перевод в `PR (G7)` — на моменте `gh pr create`, не
  docser).

## Тронутые файлы — 15 (`git diff f1dbe493..HEAD --name-only`), группировка

```
backend/src (7):
  error_tracking.py (new — T3), auth/callcheck_gates.py,
  auth/router.py, core/config.py, main.py (инициализация),
  alembic/env.py (внепланово: disable_existing_loggers=False)
backend/scripts (1): hawk_smoke.py (new — T2, дымовой гейт)
backend/tests (3): test_error_tracking.py (кольцо A, new),
  test_auth_call_initiate.py (кольцо B, TestInitiateCaptureRingB),
  test_settings_hawk_dsn.py (new)
backend конфиг (2): pyproject.toml (+sentry-sdk>=3.0.1, RUF001
  per-file ignore), uv.lock
deploy/CI (2): .github/workflows/deploy.yml (+2 строки secrets.HAWK_DSN),
  .env.example
docs (1): specs/2026-11-29-error-tracking-hawk-650-design.md
  (errata 30.11, 95b73d22)
```

## References

- **GitHub Issue**: #650
- **Design Spec**: `docs/specs/2026-11-29-error-tracking-hawk-650-design.md`
  (main `1f342a11` + errata 30.11 `95b73d22` — веткой)
- **Plan**: `docs/plans/2026-11-29-error-tracking-hawk-650-plan.md`
  (6 задач — на main)
- **Смежные**: #593 (callcheck initiate — точка отказа),
  #574 (GH Environment `production` — секрет DSN), #611 (merge-base
  `f1dbe493`, конфликт тест-файла разрешён)
