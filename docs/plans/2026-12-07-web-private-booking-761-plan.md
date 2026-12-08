# План #761 — форма индивидуальной записи на сайте: приватное занятие с клиентом в расписании

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Дата: 2026-12-07 · Задача: mkosinov/memo#761 · Спека: `docs/specs/2026-12-07-web-private-booking-761-design.md` (рев. 3, гейт B пройден)

Поправка 08.12.2026 (после ревью плана): занятие проходит схему сотрудника и проверку мастера явно, с тестом на схему; рабочие часы — настройки типа `time` (модуль правил остался ровно из 5 функций спеки); правила домена получили владельца и сверку с кодом (Task 11); решения сверх буквы спеки перечислены в Architecture.

Поправка 08.12.2026 (перед реализацией, решение владельца): базовая линия `main` (`85dc9e07`) принята с одним известным красным тестом — `web-e2e-tests`, `frontend/web/e2e/client-name-booking.spec.ts`, «US-1+US-2» (остальные 13 заданий зелёные, остальные 83 сквозных теста сайта проходят). Причина — флейк цели клика в помощнике `openBookingForm` того файла. Дефлейк помощника разрешён внутри этого PR отдельным коммитом в Task 6 (шаг 6.1a): меняется только цель клика; тела трёх тестов (US-1+US-2, US-3, US-4), их сценарии и проверки не меняются.

**Предусловие.** Реализация начинается только после мержа #759 (PR #763). План опирается на то, что попадает на `main` вместе с ним: помощник `saveClientName` и свойство `phoneConfirmed` (`frontend/web/app/hooks/useClientSession.ts`, `ContactForm.tsx`), правило имени `self_reported_name` (`backend/src/domain/client_names.py`), общий помощник лимитов `_rate_window_exception` (`backend/src/auth/service.py`), сквозной помощник входа кодом `verifySmsInForm`. Их точный состав — Приложение А в конце плана. В задаче стоит `depends-on: #759` — пока она открыта, конвейер не возьмёт карточку.

## Goal

Форма «Индивидуальный мастер-класс» на главной сайта создаёт настоящее занятие в расписании и запись клиента одним запросом к серверу. Сервер сам решает, кому ставить занятие и какое время разрешено; сотрудник видит занятие в открытом расписании без перезагрузки, а у записавшихся онлайн — значок в окне занятия.

## Architecture

- **Сервер — правила в одном доме.** Модуль чистых функций над наивным временем студии (`backend/src/domain/site_booking.py`): варианты начала, сетка, рабочие часы, запас, пересечение. Значения — настройки `SITE_BOOKING_*` в `backend/src/core/config.py`. Функция «сейчас по часам студии» (`business_now`) переезжает из модуля уведомлений в общий `backend/src/util/business_time.py`: новый сценарий не зависит от уведомлений.
- **Сервер — публичный список.** `GET /api/v1/public/individual-booking-options` отдаёт пригодные услуги (публичная, действующая, с действующим тарифом типа «индивидуальный»; длительность помещается в рабочий день) с длительностью и самым дешёвым индивидуальным тарифом, плюс правила времени. Анонимный, в разрешительном списке ADR-015. Существующий публичный справочник услуг не расширяется.
- **Сервер — запись.** `POST /api/v1/my/client/individual-bookings`: клиентская сессия + защита от межсайтовой подделки → лимит частоты (10 успехов за 15 минут) → 6 проверок по порядку → создание. Занятие проходит те же обязательные поля и проверки, что у сотрудника, — схему запроса сотрудника (`ActivityCreate`) и проверку «мастер действующий», — а строка вставляется прямым добавлением в сессию (так же создаёт неделю копирование): штатный метод создания фиксирует транзакцию и внутрь одной транзакции не встраивается. Запись с визитом — через тело сценария создания записи.
- **Один владелец транзакции.** Декоратор `@transactional` фиксирует транзакцию в конце каждого вызова, включая вложенный; строки журнала и доменного события вставляет только внешний вызов. Поэтому тело сценария `create_record` выносится в функцию `add_record` без границы транзакции, а `create_record` остаётся тонкой обёрткой с тем же поведением. Новый сценарий — сам `@transactional`, вызывает `add_record` и получает одну фиксацию: занятие, запись, визит, 2 строки журнала, событие — либо всё, либо ничего. Существующих вложенных вызовов сценарий не образует.
- **Признак записи.** Колонка `records.source` (`staff` / `site`), ставится только при создании — внутренним аргументом сценария, не полем договора. Существующие строки получают `staff`.
- **Общий пакет.** `packages/api-client`: 4 схемы и 2 функции; `RecordResponseSchema` получает обязательное поле `source`.
- **Сайт.** Чистые функции (`frontend/web/app/lib/individual-booking.ts`): варианты времени по тем же правилам, подпись длительности, строка цены карточки; «сейчас по часам студии» — новый помощник в существующем `business-time.ts`. Форма перестраивается по образцу групповой: `форма → вход → успех`. Цена карточки на главной — наименьшая цена индивидуальных тарифов из публичного списка.
- **Админка.** Значок «Записался онлайн» в полосе вкладок окна занятия, у записей с `source === "site"`.
- Поведенческая дельта — в спеке (`## Behavioral Delta`); задачи реализуют сценарии 1–6. «Required Docs» — документы, которые исполнитель читает и соблюдет: правила домена дополнены вместе со спекой (коммит `89e0b257`), их сверку с кодом держит Task 11.
- Сквозные сценарии сайта (Task 6) пишутся до реализации формы и в Task 6 красные; Task 7–9 делают их зелёными.

**Решения плана сверх буквы спеки** (поведение не меняют; перечислены, чтобы владелец мог отклонить любое):

1. **Тело сценария `create_record` вынесено в `add_record`** — иначе одна транзакция «занятие + запись + журнал» недостижима (см. «Один владелец транзакции»).
2. **Проверка настроек при старте шире одной:** кроме «начало раньше конца» ещё «запас не отрицателен» и «минуты начала рабочего дня кратны шагу» — иначе при начале вроде 10:15 каждый вариант отклоняется проверкой сетки молча.
3. **Свойство `testId` у общей кнопки сайта** — кнопка не передаёт прочие свойства элементу, а спека требует `data-testid="individual-submit"`.
4. **`ScheduleView.durationMinutes`** — у представления расписания длительность только подписью («2 ч»), а проверке занятости нужны минуты.

**Порядок:** Task 1 → 2 → 3 → 4 → 5; Task 6 после Task 5; Task 7 → 8 → 9 после Task 6; Task 10 после Task 2 и Task 5, независимо от сайта; Task 11 в конце. Все задачи — один PR реализации, по коммиту на задачу.

## Tech Stack

Python/FastAPI + Pydantic + SQLAlchemy (async) + Alembic (SQLite), pytest; TypeScript, zod (пакет `@memo/api-client`), React 18/Next.js 14 (статическая сборка), @tanstack/react-query 5, vitest + Testing Library, Playwright; pnpm workspace.

---

## Task 1: Сервер — общее время, настройки и правила записи с сайта

### Classification: standard

Два новых модуля и два новых тестовых файла, плюс переезд одной функции с переключением 3 импортов и 3 упоминаний — 11 файлов, без полного прогона.

### Required Docs

- `docs/domain-rules/activities.md` — пункт «Individual booking from the site (GH #761 …)»: дом правил, значения, новый дом `business_now`.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 1 — сигнатуры 5 функций и значения.
- `backend/src/util/utc.py` — различие времени расписания и мгновений UTC (не перепутать при переезде).

### Steps

- [ ] 1.1. Новый `backend/src/util/business_time.py` — функция переезжает дословно, меняется только-home в докстринге:

```python
"""Business wall clock — the studio's "now" (GH #761: moved here from
the notification module, its #482 birthplace, so that every consumer
shares one home and no second public name is left behind).

``activity.start`` is stored as naive local business time, so every
"the event is in the future" predicate — notifications, the site booking
lead time — needs a now() in the SAME interpretation: the wall clock of
the explicit ``BUSINESS_TIMEZONE`` — never the server TZ. The repo's
test contour pins TZ=UTC and containers default to UTC; a bare naive
``datetime.now()`` would silently shift the past/future boundary by the
zone difference.
"""

from datetime import datetime
from zoneinfo import ZoneInfo

from src.core.config import settings


def business_now() -> datetime:
    """Naive wall-clock time of the business zone (``BUSINESS_TIMEZONE``).

    Read from settings at call time — no caching beyond the settings
    object itself. Returns naive datetime to match how ``activity.start``
    is stored; compare directly (``activity.start > business_now()``).
    NOT for UTC instants (TTL, created/updated stamps, journal, audit) —
    for those use ``src/util/utc.py::utc_now()``.
    """
    return datetime.now(ZoneInfo(settings.BUSINESS_TIMEZONE)).replace(tzinfo=None)
```

- [ ] 1.2. Переключить потребителей на новый дом и удалить старый файл:
  - `backend/src/notification/scenarios.py:55` — `from src.util.business_time import business_now`;
  - `backend/tests/test_notification_settings_time.py:24` — то же;
  - удалить `backend/src/notification/time.py`;
  - докстринг `backend/src/util/utc.py:9` — `src/util/business_time.py::business_now()`;
  - докстринг `backend/tests/test_util_utc.py:6` — то же;
  - комментарий `backend/tests/test_notification_scenarios.py:108` — новый путь;
  - `docs/domain-rules/activities.md` — упоминание старого дома `business_now`: тот же оборот без пути («the notification module»).

  Проверка: `rg -n "notification\.time|notification/time" backend/src backend/tests docs/domain-rules docs/ARCHITECTURE.md` — 0 совпадений. (Поправка 08.12.2026, в реализации: дословный докстринг шага 1.1 ранее называл старый путь — это противоречило бы самой проверке и DoD задачи; происхождение названо без пути.)

- [ ] 1.3. Настройки и проверка при старте — `backend/src/core/config.py`. Импорты в шапке файла: `from datetime import time` и `from src.domain.site_booking import SITE_BOOKING_SLOT_MINUTES`. В класс `Settings`, после `BUSINESS_TIMEZONE`:

```python
    # GH #761 — the site individual booking: the studio working hours and
    # the lead time. The env carries the hours as "HH:MM" of the studio wall
    # clock (pydantic parses them into time values); ONE value for every
    # studio until #764 moves them onto the location.
    SITE_BOOKING_WORK_START: time = time(10, 30)
    SITE_BOOKING_WORK_END: time = time(21, 0)
    SITE_BOOKING_LEAD_MINUTES: int = 120
```

  И валидатор рядом с остальными `@model_validator(mode="after")`:

```python
    @model_validator(mode="after")
    def _validate_site_booking(self) -> "Settings":
        """GH #761: the site booking window must be usable. Start before
        end (the spec's rule); a non-negative lead; and the day starts on
        the slot grid — ``is_on_grid`` counts minutes from the hour, so a
        start like 10:15 would make every offered start invalid."""
        if self.SITE_BOOKING_WORK_START >= self.SITE_BOOKING_WORK_END:
            raise ValueError(
                "SITE_BOOKING_WORK_START must be earlier than SITE_BOOKING_WORK_END"
            )
        if self.SITE_BOOKING_LEAD_MINUTES < 0:
            raise ValueError("SITE_BOOKING_LEAD_MINUTES must not be negative")
        if self.SITE_BOOKING_WORK_START.minute % SITE_BOOKING_SLOT_MINUTES != 0:
            raise ValueError(
                "SITE_BOOKING_WORK_START minutes must be a multiple of the slot step"
            )
        return self
```

- [ ] 1.4. Новый `backend/src/domain/site_booking.py`:

```python
"""Pure time rules for booking from the site (GH #761).

Every value is a naive "floating" studio wall-clock time — the
``activities.start`` canon (no tzinfo, minutes resolution). The module
never touches the database. The public options endpoint, the booking
scenario and their tests share these functions, so the site list, the
server check and the tests cannot drift apart. Values live in
``src.core.config`` (``SITE_BOOKING_*``).
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta

#: The site/server grid step, minutes. Part of the wire contract between the
#: site form and the server — not a studio setting.
SITE_BOOKING_SLOT_MINUTES = 30


def slot_times(
    work_start: time, work_end: time, duration_minutes: int, slot_minutes: int
) -> list[time]:
    """Start options of one day (GH #761 §1): from ``work_start`` with the
    ``slot_minutes`` step while the whole event fits before ``work_end``."""
    if duration_minutes <= 0 or slot_minutes <= 0:
        return []
    options: list[time] = []
    cursor = datetime.combine(date.min, work_start)
    limit = datetime.combine(date.min, work_end)
    while cursor + timedelta(minutes=duration_minutes) <= limit:
        options.append(cursor.time())
        cursor += timedelta(minutes=slot_minutes)
    return options


def is_on_grid(start: datetime, slot_minutes: int) -> bool:
    """Zero seconds and minutes divisible by the step (GH #761 §1)."""
    return (
        start.second == 0
        and start.microsecond == 0
        and start.minute % slot_minutes == 0
    )


def fits_working_hours(
    start: datetime, duration_minutes: int, work_start: time, work_end: time
) -> bool:
    """Starts not before ``work_start``, ends not after ``work_end`` of the
    same day (GH #761 §1)."""
    if start.time() < work_start:
        return False
    end = start + timedelta(minutes=duration_minutes)
    return end.date() == start.date() and end.time() <= work_end


def meets_lead_time(start: datetime, now: datetime, lead_minutes: int) -> bool:
    """``start`` is at least ``lead_minutes`` after ``now``; the boundary
    counts (GH #761 §1)."""
    return start >= now + timedelta(minutes=lead_minutes)


def overlaps(
    start_a: datetime, duration_a: int, start_b: datetime, duration_b: int
) -> bool:
    """Strict interval overlap (GH #761 §1) — touching ends are not one."""
    return (
        start_a < start_b + timedelta(minutes=duration_b)
        and start_b < start_a + timedelta(minutes=duration_a)
    )
```

- [ ] 1.5. Новый `backend/tests/test_site_booking_domain.py` (красный до шага 1.4):

```python
"""GH #761 — pure time rules of the site individual booking (spec §1)."""

from datetime import datetime, time, timedelta

import pytest

from src.domain.site_booking import (
    SITE_BOOKING_SLOT_MINUTES,
    fits_working_hours,
    is_on_grid,
    meets_lead_time,
    overlaps,
    slot_times,
)

pytestmark = pytest.mark.pure_unit

WORK_START = time(10, 30)
WORK_END = time(21, 0)


def _dt(hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(2026, 12, 11, hour, minute, second)


class TestSlotTimes:
    def test_last_start_follows_the_duration(self) -> None:
        # (duration, last start, number of options) in the 10:30–21:00 day.
        for duration, last, count in ((60, "20:00", 20), (90, "19:30", 19), (180, "18:00", 16)):
            options = slot_times(WORK_START, WORK_END, duration, SITE_BOOKING_SLOT_MINUTES)
            assert options[0] == WORK_START, duration
            assert options[-1] == time.fromisoformat(last), duration
            assert len(options) == count, duration

    def test_service_longer_than_the_working_day_gives_nothing(self) -> None:
        # 10:30 → 21:00 is 630 minutes.
        assert slot_times(WORK_START, WORK_END, 630, SITE_BOOKING_SLOT_MINUTES) == [WORK_START]
        assert slot_times(WORK_START, WORK_END, 660, SITE_BOOKING_SLOT_MINUTES) == []

    def test_step_covers_the_whole_grid(self) -> None:
        options = slot_times(WORK_START, WORK_END, 60, SITE_BOOKING_SLOT_MINUTES)
        assert options[1:3] == [time(11, 0), time(11, 30)]


class TestGrid:
    def test_on_grid(self) -> None:
        assert is_on_grid(_dt(10, 30), SITE_BOOKING_SLOT_MINUTES)
        assert is_on_grid(_dt(12, 0), SITE_BOOKING_SLOT_MINUTES)

    def test_off_grid(self) -> None:
        assert not is_on_grid(_dt(12, 10), SITE_BOOKING_SLOT_MINUTES)
        assert not is_on_grid(_dt(12, 0, 30), SITE_BOOKING_SLOT_MINUTES)


class TestWorkingHours:
    def test_before_the_opening_time_is_rejected(self) -> None:
        assert not fits_working_hours(_dt(10, 0), 60, WORK_START, WORK_END)

    def test_ending_after_the_closing_time_is_rejected(self) -> None:
        assert not fits_working_hours(_dt(20, 30), 90, WORK_START, WORK_END)

    def test_touching_both_bounds_is_accepted(self) -> None:
        assert fits_working_hours(_dt(10, 30), 60, WORK_START, WORK_END)
        assert fits_working_hours(_dt(20, 0), 60, WORK_START, WORK_END)

    def test_crossing_midnight_is_rejected(self) -> None:
        # 23:00 + 120 min ends at 01:00 — the clock time alone would pass.
        assert not fits_working_hours(_dt(23, 0), 120, time(10, 0), time(23, 30))


class TestLeadTime:
    def test_exactly_the_lead_is_enough(self) -> None:
        now = _dt(12, 0)
        assert meets_lead_time(now + timedelta(minutes=120), now, 120)

    def test_one_minute_less_is_not(self) -> None:
        now = _dt(12, 0)
        assert not meets_lead_time(now + timedelta(minutes=119), now, 120)


class TestOverlaps:
    def test_disjoint_and_touching_do_not_overlap(self) -> None:
        assert not overlaps(_dt(10, 0), 60, _dt(12, 0), 60)
        assert not overlaps(_dt(10, 0), 120, _dt(12, 0), 60)
        assert not overlaps(_dt(12, 0), 60, _dt(10, 0), 120)

    def test_partial_and_nested_do_overlap(self) -> None:
        assert overlaps(_dt(10, 0), 120, _dt(11, 0), 120)
        assert overlaps(_dt(10, 0), 300, _dt(11, 0), 60)
```

- [ ] 1.6. Новый `backend/tests/test_site_booking_settings.py`:

```python
"""GH #761 — the site booking settings: defaults and startup validation."""

from datetime import time

import pytest
from pydantic import ValidationError

from src.core.config import Settings

pytestmark = pytest.mark.pure_unit


def _settings(**overrides) -> Settings:
    return Settings(_env_file=None, **overrides)


class TestSiteBookingSettings:
    def test_defaults(self) -> None:
        s = _settings()
        assert time(10, 30) == s.SITE_BOOKING_WORK_START
        assert time(21, 0) == s.SITE_BOOKING_WORK_END
        assert s.SITE_BOOKING_LEAD_MINUTES == 120

    def test_env_hhmm_is_parsed_into_a_time_value(self) -> None:
        s = _settings(SITE_BOOKING_WORK_END="20:30")
        assert time(20, 30) == s.SITE_BOOKING_WORK_END

    def test_empty_window_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="SITE_BOOKING_WORK_START"):
            _settings(SITE_BOOKING_WORK_START="21:00")

    def test_negative_lead_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="SITE_BOOKING_LEAD_MINUTES"):
            _settings(SITE_BOOKING_LEAD_MINUTES=-1)

    def test_start_off_the_grid_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="slot step"):
            _settings(SITE_BOOKING_WORK_START="10:15")

    def test_malformed_time_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _settings(SITE_BOOKING_WORK_END="evening")
```

  (Поправка 08.12.2026, по ревью качества: в трёх `assert` с `time(...)` значение времени стоит слева от `==` — имя настройки заглавными буквами слева триггерит ruff SIM300 и краснит бюджет линта CI.)

- [ ] 1.7. Прогон: `cd backend && uv run pytest tests/test_site_booking_domain.py tests/test_site_booking_settings.py tests/test_notification_settings_time.py tests/test_util_utc.py tests/test_notification_scenarios.py -q` — все пройдены.
- [ ] 1.8. Коммит: `feat(761): сервер — общее время студии, настройки и правила записи с сайта`.

### Dispatch:

1. Переезд `business_now`, переключение 3 импортов и 3 упоминаний — @backend-coder — верификация: grep старого пути — 0 совпадений; `tests/test_notification_settings_time.py`, `tests/test_util_utc.py`, `tests/test_notification_scenarios.py` зелёные.
2. Настройки с валидатором, модуль правил и 2 новых тестовых файла — @backend-coder — верификация: шаг 1.7 зелёный.

### DoD

- Один дом функции «сейчас по часам студии»: старого пути нет ни в коде, ни в докстрингах; поведение уведомлений не изменилось.
- 5 правил и значения — по спеке, раздел 1; неверные настройки останавливают сервер при старте.
- Новые тесты зелёные; тесты уведомлений и времени — зелёные без правок утверждений.

---

## Task 2: Сервер — признак «откуда запись» и тело сценария записи

### Classification: standard

Миграция, модель, перечисление, схема, сборщик ответа, сервис, два сценария и 3 тестовых файла — 12 файлов, без полного прогона. Попутно тело сценария `create_record` выносится в `add_record` (нужно Task 4 для одной транзакции).

### Required Docs

- `docs/domain-rules/records.md` — строка `source` в таблице полей, пункт «Record.source is creation-only provenance (GH #761)», строка перечисления `RecordSource`.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 4 — миграция, внутренний аргумент, схемы.
- `docs/domain-rules/audit_log.md` — состав строк журнала; в снимки журнала новое поле не добавляется.

### Steps

- [ ] 2.1. Миграция — новый `backend/alembic/versions/a7b3c9d1e5f2_records_source.py` (идентификатор `a7b3c9d1e5f2` в репозитории не занят; родитель — текущая голова `c1d2e3f4a5b6`; формат и защита от повторного запуска — как у миграции `e9f3a5c7b1d9_add_tariff_type_to_tariffs.py`):

```python
"""records.source — where the record came from: staff or site (GH #761)

Revision ID: a7b3c9d1e5f2
Revises: c1d2e3f4a5b6
Create Date: 2026-12-07 00:00:00.000000

Every row that exists before this revision — staff bookings, reference
imports — reads back as ``staff``: the column arrives NOT NULL with a
server default (SQLite needs one to add a NOT NULL column to a populated
table). Provenance is written at creation only and never edited.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a7b3c9d1e5f2'
down_revision: Union[str, Sequence[str], None] = 'c1d2e3f4a5b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(table: str, column: str) -> bool:
    """Check if a column exists (idempotent upgrade, local-run guard)."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    return column in [c["name"] for c in inspector.get_columns(table)]


def upgrade() -> None:
    """Upgrade schema."""
    if not _column_exists("records", "source"):
        with op.batch_alter_table('records', schema=None) as batch_op:
            batch_op.add_column(sa.Column(
                'source', sa.String(length=20), nullable=False,
                server_default='staff',
            ))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('records', schema=None) as batch_op:
        batch_op.drop_column('source')
```

- [ ] 2.2. Перечисление и модель. В `backend/src/models/enums.py`, после `RecordStatus`:

```python
class RecordSource(enum.StrEnum):
    """Provenance of a record — set at creation only (GH #761)."""
    STAFF = "staff"
    SITE = "site"
```

  В `backend/src/models/record.py` — импорт `from src.models.enums import RecordSource` и колонка после `notify`:

```python
    # GH #761: where the record came from — "staff" (staff API, imports) or
    # "site" (the client routes). Creation-only provenance: never edited and
    # not part of any create/update wire schema.
    source: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default=RecordSource.STAFF,
        server_default=RecordSource.STAFF.value,
    )
```

- [ ] 2.3. Сервис — `backend/src/services/record.py`:
  - `RecordService.create_row` получает именованный параметр `source: RecordSource = RecordSource.STAFF` (после `notify`) и передаёт его в конструктор `Record(...)`;
  - `map_record` (строка 114) передаёт `source=record.source` в `RecordResponse(...)`;
  - импорт `from src.models.enums import RecordSource` в шапке.

- [ ] 2.4. Схема — `backend/src/schemas/record.py`: в `RecordResponse` (не в `RecordBase`) поле `source: RecordSource`; импорт `from src.models.enums import RecordSource`. `RecordViewResponse` наследует поле автоматически.

- [ ] 2.5. Сценарий — `backend/src/usecases/records.py`. Тело `create_record` выносится в новую функцию, декорированная обёртка остаётся с прежним докстрингом и прежней сеткой событий:

```python
@transactional
async def create_record(
    db_session: AsyncSession,
    data: RecordCreate,
    *,
    source: RecordSource = RecordSource.STAFF,
) -> Record:
    """<докстринг прежнего create_record — без изменений>"""
    return await add_record(db_session, data, source=source)


async def add_record(
    db_session: AsyncSession,
    data: RecordCreate,
    *,
    source: RecordSource = RecordSource.STAFF,
) -> Record:
    """The creation chain WITHOUT the transaction boundary (GH #761).

    ``create_record`` is a thin ``@transactional`` wrapper over this
    function. A scenario that owns a WIDER transaction — the site
    individual booking, which adds the private activity to the same
    commit (``usecases/my_booking.py``) — calls ``add_record`` directly:
    a nested ``@transactional`` call would commit in the middle and leave
    the journal rows for a second commit. ``source`` is the record's
    provenance (domain rule, GH #761): an internal argument of the
    scenario, never a wire field.
    """
```

  В вынесенном теле меняется одна строка — вызов сервиса:

```python
    record = await get_record_service().create_row(
        db_session,
        activity_id=data.activity_id,
        client_id=client.id if client else data.client_id,
        seats=effective_seats,
        comment=data.comment,
        custom_price=data.custom_price,
        notify=notify_flag,
        source=source,
    )
```

  Импорт `from src.models.enums import RecordSource` в шапке. Порядок шагов тела, пометки `mark_changed`, `_mark_record_audit`, `mark_domain_event` — без изменений.

- [ ] 2.6. Клиентская групповая запись ставит признак — `backend/src/usecases/my_booking.py`: вызов сценария получает `source=RecordSource.site` (импорт перечисления в шапке):

```python
    record: Record = await create_record_scenario(
        db_session=db_session,
        data=_to_record_create(data, owner_client_id, prices),
        source=RecordSource.site,
    )
```

- [ ] 2.7. Снимки журнала не меняются: `rg -n "custom_price" backend/src/events/audit.py` показывает перечни полей сущности `records` — `source` в них не добавляется (решение спеки, раздел «Что сознательно НЕ делаем»).
- [ ] 2.8. Новый `backend/tests/test_migration_records_source.py`:

```python
"""GH #761 records.source — migration tests (the tariff_type precedent).

The migration adds a NOT NULL ``source`` column (String(20),
server_default ``"staff"``): every row that existed before — staff
bookings, reference imports — reads back as ``staff``. The step sits
under a ``_column_exists`` guard: a re-run against a DB that already has
the column is a no-op.
"""
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Revision right BEFORE the #761 source column (the new migration's parent).
LEGACY_REVISION = "c1d2e3f4a5b6"

HEAD_REVISION = ScriptDirectory(
    str(BACKEND_DIR / "alembic")
).get_current_head()

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched

_INSERT_RECORD = (
    "INSERT INTO records (id, activity_id, client_id, status, seats,"
    " comment, custom_price, notify, created_at, updated_at)"
    " VALUES ('r1', 'a1', NULL, 'waiting', 1, NULL, NULL, 0,"
    " datetime('now'), datetime('now'))"
)


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _run(db_path: Path, sql: str) -> None:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        conn.execute(text(sql))
    engine.dispose()


def _columns(db_path: Path, table: str) -> list[str]:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        cols = [row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))]
    engine.dispose()
    return cols


def _source_of(db_path: Path, record_id: str) -> str | None:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        value = conn.execute(
            text("SELECT source FROM records WHERE id = :id"), {"id": record_id}
        ).scalar_one()
    engine.dispose()
    return value


class TestRecordsSourceMigration:
    def test_existing_row_reads_back_as_staff(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source.db"
        command.upgrade(_cfg(db), LEGACY_REVISION)
        _run(db, _INSERT_RECORD)
        assert "source" not in _columns(db, "records")

        command.upgrade(_cfg(db), HEAD_REVISION)

        assert "source" in _columns(db, "records")
        assert _source_of(db, "r1") == "staff"

    def test_new_row_without_source_gets_the_default(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_default.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        _run(db, _INSERT_RECORD)
        assert _source_of(db, "r1") == "staff"

    def test_column_is_not_null_with_the_default(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_not_null.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        engine = create_engine(f"sqlite:///{db}")
        with engine.begin() as conn:
            row = conn.execute(text(
                "SELECT [notnull], dflt_value FROM pragma_table_info('records')"
                " WHERE name = 'source'"
            )).one()
        engine.dispose()
        assert tuple(row) == (1, "'staff'")

    def test_downgrade_drops_the_column(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_down.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        command.downgrade(_cfg(db), LEGACY_REVISION)
        assert "source" not in _columns(db, "records")
```

- [ ] 2.9. Тесты маршрутов. В `backend/tests/test_api_records.py`, в класс `TestRecordsCrud`:

```python
    def test_record_response_carries_source(self, api_client, create_activity, create_client) -> None:
        """GH #761: a staff-created record reads back as ``staff`` in both
        response schemas (RecordResponse and the inheriting RecordViewResponse)."""
        activity = create_activity()
        client = create_client()
        payload = {
            "activity_id": activity["id"],
            "client_id": client["id"],
            "visits": [{"price": 0, "status": "waiting"}],
        }

        created = api_client.post("/api/v1/records", json=payload)

        assert created.status_code == 201, created.text
        assert created.json()["source"] == "staff"
        listed = api_client.get(
            "/api/v1/records/view", params={"activity_id": activity["id"]}
        ).json()
        assert [row["source"] for row in listed["items"]] == ["staff"]

    def test_source_on_the_staff_wire_is_forbidden(self, api_client, create_activity, create_client) -> None:
        """GH #761: provenance is not a wire field — the strict schema answers 422."""
        activity = create_activity()
        client = create_client()
        payload = {
            "activity_id": activity["id"],
            "client_id": client["id"],
            "source": "site",
            "visits": [{"price": 0, "status": "waiting"}],
        }

        resp = api_client.post("/api/v1/records", json=payload)

        assert resp.status_code == 422
        rows = query_db(f"SELECT COUNT(*) AS n FROM records WHERE activity_id = '{activity['id']}'")
        assert rows[0]["n"] == 0
```

  В `backend/tests/test_my_records_api.py`, в класс `TestHappyPath`:

```python
    def test_record_is_marked_as_from_site(self, api_client, tariff_activity) -> None:
        """GH #761: the client route stamps ``source = site``."""
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))

        assert resp.status_code == 201, resp.text
        rows = query_db(f"SELECT source FROM records WHERE id = '{resp.json()['id']}'")
        assert rows[0]["source"] == "site"
```

- [ ] 2.10. Прогон: `cd backend && uv run pytest tests/test_migration_records_source.py tests/test_api_records.py tests/test_my_records_api.py tests/usecases -q` — все пройдены (тесты сетки событий `tests/usecases/test_records_update_patch.py` — без правок).
- [ ] 2.11. Коммит: `feat(761): сервер — признак «откуда запись», тело сценария записи без границы транзакции`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 2.8: в тест миграции добавлен помощник `_seed_activity()` (цепочка staff → masters → specialties → services → locations → занятие `a1`) — дословный `_INSERT_RECORD` с висящим `activity_id='a1'` падал по `FOREIGN KEY` (в тестовом процессе включён `PRAGMA foreign_keys=ON`), а не по отсутствующей колонке. Утверждения и ревизии без изменений.
- Шаги 2.3–2.4: в `map_record` — `source=RecordSource(record.source)` (дословное `source=record.source` — ошибка типов mypy: модель `str`, схема `RecordSource`); поведение то же.
- Шаг 2.6: `RecordSource.SITE` (не `RecordSource.site` — члены перечисления `STAFF`/`SITE`, строчная форма падала бы `AttributeError`).
- Шаг 2.5: импорт `RecordSource` в шапке `usecases/records.py` нужен в рантайме (значение по умолчанию при определении функции), поэтому охранный тест импортов (`tests/usecases/test_records_create.py`) получил единственное исключение — `src.models.enums`; импорты ORM-моделей по-прежнему запрещены.
- Шаг 2.6: тест признака `site` у клиентской групповой записи план не называл — добавлен `test_record_source_is_site` в `tests/test_my_records_api.py` (красный до правки: `assert 'staff' == 'site'`).
- Шаг 2.7: перечень полей снимка записи живёт в `_RECORD_DIFF_FIELDS` (`usecases/records.py`), а не в `events/audit.py`; вывод тот же — `source` в снимок не добавлен.
- Порядок импортов по ruff I001 в новых и тронутых файлах.

### Dispatch:

1. Миграция, перечисление, модель, схема, сервис — @backend-coder — верификация: `tests/test_migration_records_source.py` зелёный; `cd backend && uv run alembic heads` — одна голова `a7b3c9d1e5f2`.
2. Вынос `add_record`, признак в клиентской групповой записи — @backend-coder — верификация: `tests/usecases` и шаг 2.10 зелёные.
3. Тесты маршрутов записей — @tester — верификация: шаг 2.10.

### DoD

- Существующая запись после миграции читается как `staff`; колонка `NOT NULL` со значением по умолчанию.
- `create_record` ведёт себя как раньше: сетка событий и журнал закреплены прежними тестами.
- Ответ `RecordResponse` и унаследованный `RecordViewResponse` несут `source`; поле в теле сотрудника — 422; клиентская групповая запись — `site`.

---

## Task 3: Сервер — публичный список услуг и правил времени

### Classification: standard

4 рабочих файла и 1 новый тестовый файл; новое чтение делит с последующей проверкой записи одно правило пригодности услуги.

### Required Docs

- `docs/domain-rules/services.md` — пункт «Eligibility for the site individual booking (GH #761)» и строка маршрута в таблице.
- `docs/domain-rules/auth.md` — правила публичного доступа (ADR-015), строка маршрута.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 2 — состав списка, порядок, выбор тарифа, ответ.

### Steps

- [ ] 3.1. Схемы — `backend/src/schemas/service.py`, после `ServicePublicResponse`:

```python
class IndividualBookingTariff(BaseModel):
    id: str
    price: int


class IndividualBookingService(BaseModel):
    service_id: str
    title: str
    duration_minutes: int
    tariff: IndividualBookingTariff


class IndividualBookingSchedule(BaseModel):
    """The schedule rules of the site individual booking (GH #761 §1) — the
    ``SITE_BOOKING_*`` settings as the site consumes them."""
    work_start: str
    work_end: str
    slot_minutes: int
    lead_minutes: int


class IndividualBookingOptionsResponse(BaseModel):
    """``GET /api/v1/public/individual-booking-options`` (GH #761 §2)."""

    services: list[IndividualBookingService]
    schedule: IndividualBookingSchedule
```

- [ ] 3.2. Чтение — `backend/src/services/service.py`, после `list_public_services_view`. Недостающие импорты в шапке: `exists` (в строку `from sqlalchemy import asc, delete, not_, select`), `from collections.abc import Sequence`, `from src.core.config import settings`, `from src.domain.site_booking import SITE_BOOKING_SLOT_MINUTES, slot_times`, и 4 новые схемы.

```python
def _individual_booking_services_stmt():
    """Eligible services of the site individual booking (GH #761 — the rule
    lives in ``services.md``): public AND active, holding at least one ACTIVE
    tariff of type ``individual``. ONE statement for the options list and for
    the booking check, so the two never disagree."""
    return (
        select(Service)
        .where(
            Service.is_active.is_(True),
            Service.is_public.is_(True),
            exists().where(
                Tariff.service_id == Service.id,
                Tariff.is_active.is_(True),
                Tariff.tariff_type == TariffType.INDIVIDUAL,
            ),
        )
        .options(selectinload(Service.tariffs))
    )


def cheapest_individual_tariff(tariffs: Sequence[Tariff]) -> Tariff | None:
    """The service's active ``individual`` tariff with the lowest price; a tie
    goes to the smaller id (GH #761 §2)."""
    individual = [
        t
        for t in tariffs
        if t.is_active and TariffType(t.tariff_type) is TariffType.INDIVIDUAL
    ]
    return min(individual, key=lambda t: (t.price, t.id)) if individual else None


async def list_individual_booking_options_view(
    db_session: AsyncSession,
) -> IndividualBookingOptionsResponse:
    """``GET /api/v1/public/individual-booking-options`` (GH #761 §2) — the
    anonymous dictionary of the site individual booking form.

    Explicit mapper, never ``model_validate`` over the ORM object (the
    public dictionaries precedent). Order ``title ASC, id ASC``; a service
    whose duration does not fit the working day is left out — the site
    could not offer a single start for it. The ``BARE_LIST_MAX_ROWS``
    ceiling rides the same LIMIT+1 probe as every bare list.
    """
    stmt = (
        _individual_booking_services_stmt()
        .order_by(asc(Service.title), asc(Service.id))
        .limit(BARE_LIST_MAX_ROWS + 1)
    )
    rows = list((await db_session.execute(stmt)).scalars().all())
    if len(rows) > BARE_LIST_MAX_ROWS:
        raise BareListLimitExceededError(Service.__tablename__, BARE_LIST_MAX_ROWS)

    services: list[IndividualBookingService] = []
    for service in rows:
        tariff = cheapest_individual_tariff(service.tariffs)
        if tariff is None:
            continue  # unreachable: the statement filter guarantees one
        if not slot_times(
            settings.SITE_BOOKING_WORK_START,
            settings.SITE_BOOKING_WORK_END,
            service.duration,
            SITE_BOOKING_SLOT_MINUTES,
        ):
            continue  # the service does not fit inside the working day
        services.append(
            IndividualBookingService(
                service_id=service.id,
                title=service.title,
                duration_minutes=service.duration,
                tariff=IndividualBookingTariff(id=tariff.id, price=tariff.price),
            )
        )
    return IndividualBookingOptionsResponse(
        services=services,
        schedule=IndividualBookingSchedule(
            # The settings are time values; the wire carries "HH:MM".
            work_start=settings.SITE_BOOKING_WORK_START.strftime("%H:%M"),
            work_end=settings.SITE_BOOKING_WORK_END.strftime("%H:%M"),
            slot_minutes=SITE_BOOKING_SLOT_MINUTES,
            lead_minutes=settings.SITE_BOOKING_LEAD_MINUTES,
        ),
    )


async def get_individual_bookable_service(
    db_session: AsyncSession, service_id: str
) -> tuple[Service, Tariff] | None:
    """The service behind a site individual booking and its individual
    tariff (GH #761 §3, check 3) — None when the service is not bookable."""
    service = (
        await db_session.execute(
            _individual_booking_services_stmt().where(Service.id == service_id)
        )
    ).scalar_one_or_none()
    if service is None:
        return None
    tariff = cheapest_individual_tariff(service.tariffs)
    return None if tariff is None else (service, tariff)
```

- [ ] 3.3. Маршрут — `backend/src/api/v1/public.py`, после `/services` (импорт `list_individual_booking_options_view` и `IndividualBookingOptionsResponse`):

```python
@router.get(
    "/individual-booking-options",
    response_model=IndividualBookingOptionsResponse,
)
async def list_individual_booking_options(
    session: SessionDep,
) -> IndividualBookingOptionsResponse:
    """Options of the site individual booking form (GH #761 §2): the
    services a client may book individually — public, active, holding an
    active ``individual`` tariff, with a duration that fits the working
    day — each with its cheapest individual tariff, plus the schedule
    rules. Anonymous (ADR-015 allowlist), no parameters, public data
    only. The ``/public/services`` dictionary is NOT widened."""
    try:
        return await list_individual_booking_options_view(session)
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
```

- [ ] 3.4. Разрешительный список — `backend/src/auth/public.py`, в `PUBLIC_ROUTES` рядом с остальными публичными справочниками:

```python
    # GH #761: options of the site individual booking form — public data
    # only (eligible services + schedule rules).
    ("GET", "/api/v1/public/individual-booking-options"),
```

- [ ] 3.5. Новый `backend/tests/test_individual_booking_options_api.py` (красный до шагов 3.1–3.4):

```python
"""GH #761 — ``GET /api/v1/public/individual-booking-options`` (spec §2).

Paired seeding with a positive control (the #600/#601 wording): every
exclusion half is asserted together with the visible twin that stays in
the list — the filter is never proven by an empty answer alone.
"""
from __future__ import annotations

import secrets
from datetime import time

import pytest
from fastapi.testclient import TestClient

from src.auth.public import PUBLIC_ROUTES
from src.core.config import settings
from tests.conftest import query_db_params

pytestmark = pytest.mark.api

URL = "/api/v1/public/individual-booking-options"


@pytest.fixture
def anon_client(app):
    """A FRESH TestClient with an empty cookie jar (the locations precedent).

    Not the shared ``api_client`` with a cleared jar: the tests need BOTH
    views — an authenticated client to seed rows and an anonymous one to
    probe the public route."""
    client = TestClient(app)
    yield client
    client.close()


def _tariff(service_id: str, price: int, *, title="Индивидуальный",
            tariff_type="individual", is_active=True) -> str:
    """Direct-SQL tariff row → id (no tariff API exists)."""
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, tariff_type,"
        " is_active, created_at, updated_at) VALUES"
        " (:id, :svc, :title, :price, :type, :active,"
        " datetime('now'), datetime('now'))",
        {"id": tariff_id, "svc": service_id, "title": title, "price": price,
         "type": tariff_type, "active": int(is_active)},
    )
    return tariff_id


def _service_ids(body: dict) -> list[str]:
    return [item["service_id"] for item in body["services"]]


class TestComposition:
    def test_only_public_active_services_with_an_active_individual_tariff(
        self, api_client, anon_client, create_service
    ) -> None:
        visible = create_service(title="А видна", duration=90)
        _tariff(visible["id"], 3000)
        hidden = create_service(title="Б скрыта", duration=90)
        _tariff(hidden["id"], 3000)
        archived = create_service(title="В архив", duration=90)
        _tariff(archived["id"], 3000)
        archived_tariff = create_service(title="Г тариф в архиве", duration=90)
        _tariff(archived_tariff["id"], 3000, is_active=False)
        group_only = create_service(title="Д только групповой", duration=90)
        _tariff(group_only["id"], 2500, title="Взрослый", tariff_type="group")
        too_long = create_service(title="Е длиннее дня", duration=660)
        _tariff(too_long["id"], 3000)
        query_db_params(
            "UPDATE services SET is_public = 0 WHERE id = :id", {"id": hidden["id"]}
        )
        query_db_params(
            "UPDATE services SET is_active = 0 WHERE id = :id", {"id": archived["id"]}
        )

        body = anon_client.get(URL).json()

        assert _service_ids(body) == [visible["id"]]
        assert body["services"][0]["duration_minutes"] == 90

    def test_order_by_title_then_id(self, api_client, anon_client, create_service) -> None:
        late = create_service(title="Я поздняя", duration=90)
        _tariff(late["id"], 3000)
        first_twin = create_service(title="А близнец", duration=90)
        _tariff(first_twin["id"], 3000)
        second_twin = create_service(title="А близнец", duration=90)
        _tariff(second_twin["id"], 3000)

        body = anon_client.get(URL).json()

        twins = sorted([first_twin["id"], second_twin["id"]])
        assert _service_ids(body) == [*twins, late["id"]]

    def test_cheapest_individual_tariff_wins(self, api_client, anon_client, create_service) -> None:
        service = create_service(title="А два тарифа", duration=90)
        dear = _tariff(service["id"], 5000, title="Индивидуальный премиум")
        cheap = _tariff(service["id"], 3000)

        body = anon_client.get(URL).json()

        assert body["services"][0]["tariff"] == {"id": cheap, "price": 3000}
        assert dear != cheap

    def test_equal_price_goes_to_the_smaller_id(self, api_client, anon_client, create_service) -> None:
        service = create_service(title="А равные", duration=90)
        first = _tariff(service["id"], 3000, title="Индивидуальный первый")
        second = _tariff(service["id"], 3000, title="Индивидуальный второй")

        body = anon_client.get(URL).json()

        assert body["services"][0]["tariff"]["id"] == min(first, second)

    def test_empty_list_is_200_not_an_error(self, anon_client) -> None:
        resp = anon_client.get(URL)

        assert resp.status_code == 200
        assert resp.json()["services"] == []


class TestShape:
    def test_field_sets(self, api_client, anon_client, create_service) -> None:
        service = create_service(title="А форма", duration=120)
        _tariff(service["id"], 4500)

        body = anon_client.get(URL).json()

        assert set(body) == {"services", "schedule"}
        item = body["services"][0]
        assert set(item) == {"service_id", "title", "duration_minutes", "tariff"}
        assert set(item["tariff"]) == {"id", "price"}
        assert set(body["schedule"]) == {
            "work_start", "work_end", "slot_minutes", "lead_minutes",
        }

    def test_schedule_mirrors_the_settings(
        self, api_client, anon_client, create_service, monkeypatch
    ) -> None:
        monkeypatch.setattr(settings, "SITE_BOOKING_WORK_START", time(9, 0))
        monkeypatch.setattr(settings, "SITE_BOOKING_WORK_END", time(20, 0))
        monkeypatch.setattr(settings, "SITE_BOOKING_LEAD_MINUTES", 60)

        body = anon_client.get(URL).json()

        assert body["schedule"] == {
            "work_start": "09:00", "work_end": "20:00",
            "slot_minutes": 30, "lead_minutes": 60,
        }

    def test_anonymous_access_without_any_cookie(self, anon_client) -> None:
        resp = anon_client.get(URL)
        assert resp.status_code == 200

    def test_route_is_in_the_public_allowlist(self) -> None:
        assert ("GET", URL) in PUBLIC_ROUTES
```

- [ ] 3.6. Прогон: `cd backend && uv run pytest tests/test_individual_booking_options_api.py tests/test_public_services_api.py tests/test_auth_contract.py tests/test_auth_guards.py tests/test_dictionaries_guard.py -q` — все пройдены (общая проверка «каждый маршрут охраняется или в списке» — `tests/test_auth_contract.py` — зелёная без правок).
- [ ] 3.7. Коммит: `feat(761): сервер — публичный список услуг и правил времени для индивидуальной записи`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 3.2: `from collections.abc import Sequence` остался в блоке `TYPE_CHECKING` (план просил в шапку) — ruff TC003; при `from __future__ import annotations` поведение в рантайме то же.
- Шаг 3.2: `_individual_booking_services_stmt` получила аннотацию возврата `-> Select[tuple[Service]]` (в плане её не было) — бюджет mypy (`no-untyped-def`); по конвенции соседних сервисов.

### Dispatch:

1. Схемы, чтение с общим запросом пригодности, маршрут, разрешительный список — @backend-coder — верификация: `tests/test_auth_contract.py` и шаг 3.6 зелёные.
2. Тестовый файл состава и формы ответа — @tester — верификация: шаг 3.6.

### DoD

- Список содержит только публичные действующие услуги с действующим тарифом «индивидуальный», чья длительность помещается в рабочий день; порядок и выбор тарифа — по спеке.
- Пригодных услуг нет — 200 с пустым списком; доступ анонимный; маршрут в разрешительном списке; `/public/services` не изменился.
- Проверка записи (Task 4) и список читают пригодность одним запросом.

---

## Task 4: Сервер — запись с сайта: сценарий, маршрут, лимит

### Classification: large

Слои: коды ошибок, счётчик лимита, схемы, сценарий с 8 проверками и одной транзакцией, маршрут, плюс тестовый файл на каждый отказ — 7 файлов и полный прогон серверных тестов.

### Required Docs

- `docs/domain-rules/activities.md` — пункт «Individual booking from the site (GH #761 …)»: порядок проверок, мастер, занятость, принятые гонки; пункт «NO slot-conflict validation», исключением из которого сценарий является.
- `docs/domain-rules/auth.md` — пункт «Индивидуальная запись: `POST /api/v1/my/client/individual-bookings` (#761)»: защита, порядок отказов, лимит.
- `docs/domain-rules/records.md` — пункт «Individual booking (GH #761)»: запись с одним визитом.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 3 — таблица проверок, состав строк, журнал, сигнал.
- Скилл `pytest-patterns` — фикстуры и оформление тестов.

### Steps

- [ ] 4.1. Коды ошибок — `backend/src/errors.py`. В `ErrorCode` — по разделам статусов: 409 в блок «conflict», 422 рядом с остальными 422:

```python
    # 409 — the site individual booking conflicts (GH #761)
    BOOKING_DUPLICATE = "BOOKING_DUPLICATE"
    BOOKING_LOCATION_BUSY = "BOOKING_LOCATION_BUSY"
    # 422 — the site individual booking is not possible (GH #761)
    SERVICE_NOT_BOOKABLE = "SERVICE_NOT_BOOKABLE"
    LOCATION_NOT_BOOKABLE = "LOCATION_NOT_BOOKABLE"
    BOOKING_TIME_INVALID = "BOOKING_TIME_INVALID"
    MASTER_UNAVAILABLE = "MASTER_UNAVAILABLE"
```

  В `ERROR_MESSAGES`:

```python
    ErrorCode.SERVICE_NOT_BOOKABLE: "Эта услуга недоступна для записи",
    ErrorCode.LOCATION_NOT_BOOKABLE: "Эта студия не принимает запись",
    ErrorCode.BOOKING_TIME_INVALID: "Это время недоступно для записи",
    ErrorCode.MASTER_UNAVAILABLE: "Запись временно недоступна",
    ErrorCode.BOOKING_DUPLICATE: "Вы уже записаны на это время",
    ErrorCode.BOOKING_LOCATION_BUSY: "Студия занята в это время",
```

- [ ] 4.2. Лимит частоты — `backend/src/auth/service.py`, сразу после `register_booking`. Счётчик тот же магазин, что у записи и имени; ключ и потолок — по спеке:

```python
MY_BOOKING_INDIVIDUAL_LIMIT = 10


def individual_booking_gate(account_id: str) -> HTTPException | None:
    """Pre-work gate for ``POST /api/v1/my/client/individual-bookings``
    (GH #761 §3).

    Returns the 429 to raise when this account already banked 10
    successful individual bookings inside the current window, else None.
    The ceiling is below the 20 of ``booking_spam_gate`` — every success
    creates an activity in the schedule. Own counter: not shared with the
    record or the name wire. Pure projection: expired windows never block.
    """
    now = utc_now()
    _prune_counters(now)
    entry = _FAILURE_COUNTERS.get(f"mybook:individual:{account_id}")
    if entry is not None:
        count, started = entry
        if count >= MY_BOOKING_INDIVIDUAL_LIMIT and now - started < FAILURE_WINDOW:
            return _rate_window_exception(started, now)
    return None


def register_individual_booking(account_id: str) -> None:
    """Count one SUCCESSFUL individual booking (GH #761)."""
    _bump_counter(f"mybook:individual:{account_id}", utc_now())
```

- [ ] 4.3. Схемы — `backend/src/schemas/my.py`, после `MyRecordResponse`:

```python
class MyIndividualBookingCreate(BaseModel):
    """``POST /api/v1/my/client/individual-bookings`` body (GH #761 §3) —
    the strict wire.

    From the wire there is deliberately NO ``master_id`` / ``capacity`` /
    ``is_private`` / ``duration`` / ``price`` / ``name`` / ``phone`` /
    ``notify`` / ``source``: the master is picked by the server (the first
    active one in roster order), the activity is always private with one
    seat, duration and price come from the service and its individual
    tariff, the client is fixed by the session.
    """

    model_config = ConfigDict(extra="forbid")

    service_id: UUID
    location_id: UUID
    start: datetime
    comment: str | None = None

    @field_validator("start")
    @classmethod
    def _naive_studio_time(cls, value: datetime) -> datetime:
        """The studio wall clock carries no zone (the ``activities.start``
        canon) — a value with a zone is a plain 422."""
        if value.tzinfo is not None:
            raise ValueError("start must be a naive studio wall-clock time")
        return value


class MyIndividualBookingResponse(BaseModel):
    """201 of ``POST /api/v1/my/client/individual-bookings`` (GH #761 §3)."""

    record_id: str
    activity_id: str
    service_id: str
    location_id: str
    start: datetime
    duration_minutes: int
    price: int
    comment: str | None
```

  Импорты в шапке файла: `from uuid import UUID`; `field_validator` и `datetime` — если их там ещё нет (после #759 `field_validator` уже есть).

- [ ] 4.4. Сценарий — `backend/src/usecases/my_booking.py`. Дописать в модульный докстринг одно предложение: второй сценарий модуля — индивидуальная запись; его транзакцией владеет внутренний шаг `_book_individual`. Импорты в шапке (недостающие добавить; `create_record_scenario` и `RecordSource` уже есть после Task 2):

```python
from datetime import datetime, timedelta

from src.auth.service import (
    booking_spam_gate,
    individual_booking_gate,
    register_booking,
    register_individual_booking,
)
from src.core.config import settings
from src.domain.client_names import self_reported_name
from src.domain.site_booking import (
    SITE_BOOKING_SLOT_MINUTES,
    fits_working_hours,
    is_on_grid,
    meets_lead_time,
    overlaps,
)
from src.domain.visit_status import ACTIVE_RECORD_STATUSES
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.client import Client
from src.models.enums import RecordSource
from src.models.master import Master
from src.models.record import Record
from src.models.staff import Staff
from src.schemas.activity import ActivityCreate
from src.schemas.my import MyIndividualBookingCreate, MyIndividualBookingResponse
from src.services.activity import check_master_active
from src.services.decorators import transactional
from src.services.service import get_individual_bookable_service
from src.util.business_time import business_now
from src.usecases.records import add_record
```

  `Record` теперь нужен в рантайме (запрос повтора) — его импорт переносится из блока `TYPE_CHECKING` в рабочий блок; остальные уже имеющиеся импорты файла не дублируются.

  Код сценария — в конец файла:

```python
def _booking_error(status_code: int, code: ErrorCode) -> HTTPException:
    """A refusal of the site individual booking with its Russian text (GH #761)."""
    return HTTPException(
        status_code=status_code,
        detail=ErrorDetail(code=code, message=ERROR_MESSAGES[code]).model_dump(),
    )


async def _location_is_busy(
    db_session: AsyncSession, *, location_id: str, start: datetime, duration: int
) -> bool:
    """Any activity of the studio overlapping ``[start, start + duration)``
    (GH #761 rule 8) — private or not, with or without records.

    Exact for any duration: a candidate must start inside
    ``[start − the studio's longest activity, start + duration)`` — an
    earlier start cannot reach ``start``. The strict-overlap rule itself
    is the one shared definition (``domain.site_booking.overlaps``).
    """
    end = start + timedelta(minutes=duration)
    longest = (
        await db_session.execute(
            select(func.max(Activity.duration)).where(
                Activity.location_id == location_id, Activity.start < end,
            )
        )
    ).scalar_one()
    candidates = (
        await db_session.execute(
            select(Activity.start, Activity.duration).where(
                Activity.location_id == location_id,
                Activity.start >= start - timedelta(minutes=longest or 0),
                Activity.start < end,
            )
        )
    ).all()
    return any(overlaps(start, duration, row.start, row.duration) for row in candidates)


async def create_my_individual_booking(
    db_session: AsyncSession,
    data: MyIndividualBookingCreate,
    owner: AuthedUser,
) -> MyIndividualBookingResponse:
    """Individual booking from the site (GH #761 §3).

    The gate and the success counter stay OUTSIDE the transaction (the
    ``create_my_record`` split): the counter registers only bookings that
    really committed. Everything between — the checks and the creation —
    is ``_book_individual``: one transaction.
    """
    gate = individual_booking_gate(owner.id)
    if gate is not None:
        raise gate
    result = await _book_individual(db_session=db_session, data=data, owner=owner)
    register_individual_booking(owner.id)
    return result


@transactional
async def _book_individual(
    db_session: AsyncSession,
    data: MyIndividualBookingCreate,
    owner: AuthedUser,
) -> MyIndividualBookingResponse:
    """Checks 3–8 of the spec's table, in order, then the rows — ONE
    transaction: either every row appears or none, journal rows included
    (this wrapper owns the audit and domain-event accumulators).

    The activity passes the staff route's own checks — the wire schema and
    the "master is schedulable" rule — and is then inserted directly into
    the session, the copy-week way: the staff creation method commits and
    would end this transaction early.
    """
    now = business_now()
    service_id = str(data.service_id)
    location_id = str(data.location_id)

    # ── 3. The service is bookable ──────────────────────────────────
    bookable = await get_individual_bookable_service(db_session, service_id)
    if bookable is None:
        raise _booking_error(422, ErrorCode.SERVICE_NOT_BOOKABLE)
    service, tariff = bookable

    # ── 4. The studio is bookable ───────────────────────────────────
    location = (
        await db_session.execute(
            select(Location.id).where(
                Location.id == location_id,
                Location.is_active.is_(True),
                Location.is_public.is_(True),
            )
        )
    ).scalar_one_or_none()
    if location is None:
        raise _booking_error(422, ErrorCode.LOCATION_NOT_BOOKABLE)

    # ── 5. The time: grid, working hours, lead ──────────────────────
    if not (
        is_on_grid(data.start, SITE_BOOKING_SLOT_MINUTES)
        and fits_working_hours(
            data.start,
            service.duration,
            settings.SITE_BOOKING_WORK_START,
            settings.SITE_BOOKING_WORK_END,
        )
        and meets_lead_time(data.start, now, settings.SITE_BOOKING_LEAD_MINUTES)
    ):
        raise _booking_error(422, ErrorCode.BOOKING_TIME_INVALID)

    # ── 6. There is a master to assign ──────────────────────────────
    master_id = (
        await db_session.execute(
            select(Master.staff_id)
            .join(Staff, Master.staff_id == Staff.id)
            .where(Master.is_active.is_(True))
            .order_by(Staff.sort_order, Staff.first_name, Staff.id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if master_id is None:
        raise _booking_error(422, ErrorCode.MASTER_UNAVAILABLE)

    # The session owner's card — the record's client (the group-booking lookup).
    card = (
        await db_session.execute(
            select(Client.id, Client.name).where(Client.user_id == owner.id)
        )
    ).one_or_none()
    client_id = card.id if card is not None else None
    client_name = card.name if card is not None else None

    # ── 7. Not a repeat: same client, service and start ─────────────
    if client_id is not None:
        duplicate = (
            await db_session.execute(
                select(Record.id)
                .join(Activity, Record.activity_id == Activity.id)
                .where(
                    Record.client_id == client_id,
                    Record.status.in_(ACTIVE_RECORD_STATUSES),
                    Activity.is_private.is_(True),
                    Activity.service_id == service.id,
                    Activity.start == data.start,
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise _booking_error(409, ErrorCode.BOOKING_DUPLICATE)

    # ── 8. The studio is free ───────────────────────────────────────
    if await _location_is_busy(
        db_session, location_id=location_id, start=data.start, duration=service.duration
    ):
        raise _booking_error(409, ErrorCode.BOOKING_LOCATION_BUSY)

    # ── The activity: private, one seat, the service's duration ─────
    # The staff route's own checks, applied explicitly: the wire schema
    # (required fields and bounds) and the "master is schedulable" rule —
    # the latter is already guaranteed by the selection above. The row is
    # then inserted directly: the staff creation method commits, and this
    # transaction is owned here.
    activity_data = ActivityCreate(
        master_id=master_id,
        service_id=service.id,
        location_id=location_id,
        start=data.start,
        duration=service.duration,
        capacity=1,
        is_private=True,
    )
    await check_master_active(db_session, master_id)
    activity = Activity(**activity_data.model_dump())
    db_session.add(activity)
    await db_session.flush()

    # The scenario wrapper has no entity of its own — the repository
    # auto-collection is off, so the activity's journal row is marked
    # explicitly (the delete_activity precedent). LAZY audit import —
    # cycle discipline.
    from src.events.audit import derive_row_label, mark_audit, snapshot_pairs_after

    mark_audit(
        entity="activities",
        action="create",
        entity_id=activity.id,
        entity_label=derive_row_label("activities", activity),
        changes=snapshot_pairs_after("activities", activity),
    )
    # The open admin schedule shows the new activity without a reload.
    mark_changed("activities")

    # ── The record with ONE visit — the creation chain of any record ─
    record = await add_record(
        db_session,
        RecordCreate(
            activity_id=activity.id,
            phone=None,  # the owner is fixed by the session
            client_id=client_id,
            comment=data.comment.strip() if data.comment else None,
            custom_price=None,
            notify=False,
            visits=[
                VisitItem(
                    # The client's own name off the card; «Гость» → None.
                    name=self_reported_name(client_name),
                    age=None,
                    visitor_id=None,
                    tariff_id=tariff.id,
                    price=tariff.price,
                )
            ],
        ),
        source=RecordSource.SITE,
    )
    return MyIndividualBookingResponse(
        record_id=record.id,
        activity_id=activity.id,
        service_id=service.id,
        location_id=location_id,
        start=activity.start,
        duration_minutes=service.duration,
        price=tariff.price,
        comment=record.comment,
    )
```

  Строку импорта `from sqlalchemy import select` дополнить: `from sqlalchemy import func, select`. Имена `mark_changed`, `transactional`, `business_now` сценарий вызывает через пространство модуля — тесты подменяют их `monkeypatch.setattr(my_booking, ...)`.

- [ ] 4.5. Маршрут — `backend/src/api/v1/my_client.py`, после маршрута `POST /client/records` (импорт сценария — с суффиксом `_scenario`, как у соседнего; схемы — в существующий импорт):

```python
@router.post(
    "/client/individual-bookings",
    response_model=MyIndividualBookingResponse,
    status_code=201,
    # CSRF posture — the pair of POST /client/records (GH #761 §3): an
    # AUTHENTICATED mutation under the client session.
    dependencies=[Depends(verify_fetch_metadata), Depends(verify_origin)],
)
async def create_my_individual_booking(
    payload: MyIndividualBookingCreate,
    authed: _ClientUser,
    db_session: SessionDep,
) -> MyIndividualBookingResponse:
    """Individual booking from the web form (GH #761 §3): a private
    activity and the client's record in one transaction. The owner comes
    only from the session; every check and the creation live in the
    scenario."""
    return await create_individual_booking_scenario(
        db_session=db_session, data=payload, owner=authed,
    )
```

- [ ] 4.6. Новый `backend/tests/test_my_individual_booking_api.py` (красный до шагов 4.1–4.5). В сигнатурах тестов фабрики данных стоят раньше `owner`: помощник владельца меняет куки клиента теста с сотрудника на клиента.

```python
"""GH #761 — ``POST /api/v1/my/client/individual-bookings`` (spec §3).

Clock and settings are pinned for every test: «now» is the frozen
``business_now`` of the scenario module; the working day is 10:30–21:00
with a 2-hour lead. The DB is truncated before each test, so the pinned
date needs no relation to the real one.
"""
from __future__ import annotations

import secrets
from datetime import datetime, time, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from src.auth import service as service_module
from src.core.config import settings
from src.errors import ErrorCode
from src.schemas.activity import ActivityCreate
from src.util.utc import utc_now
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

URL = "/api/v1/my/client/individual-bookings"
CLIENT_PHONE = "+79995557702"
#: «Now» of the studio clock in every test — a winter noon.
NOW = datetime(2026, 12, 10, 12, 0)
#: A valid start: the next day, 14:00 — on the grid, inside the working day.
START = datetime(2026, 12, 11, 14, 0)
RESPONSE_FIELDS = {
    "record_id", "activity_id", "service_id", "location_id",
    "start", "duration_minutes", "price", "comment",
}


# ─── helpers (conftest direct-SQL pattern, test_my_records_api) ──────────────


def _tariff(service_id: str, price: int) -> str:
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, tariff_type,"
        " is_active, created_at, updated_at) VALUES"
        " (:id, :svc, 'Индивидуальный', :price, 'individual', 1,"
        " datetime('now'), datetime('now'))",
        {"id": tariff_id, "svc": service_id, "price": price},
    )
    return tariff_id


def _owner(api_client, phone: str = CLIENT_PHONE, name: str = "Анна Клиент") -> dict:
    """Client account + linked card + live client session on the jar."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, 1, datetime('now'), datetime('now'))",
        {"id": card_id, "name": name, "phone": phone},
    )
    user = insert_user(phone, None, role=None, client_id=card_id)
    token = secrets.token_urlsafe(32)
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, "
        "last_extended_at, idle_deadline, absolute_deadline) VALUES "
        "(:t, :u, 'client', datetime('now'), datetime('now'), "
        "datetime('now', '+6 days'), datetime('now', '+29 days'))",
        {"t": token, "u": user["id"]},
    )
    api_client.cookies.clear()
    api_client.cookies.set("memo_client_session", token)
    user["card_id"] = card_id
    return user


def _payload(ids: dict, **overrides) -> dict:
    return {
        "service_id": ids["service_id"],
        "location_id": ids["location_id"],
        "start": START.isoformat(),
        "comment": "  Хочу керамику  ",
        **overrides,
    }


def _count(table: str) -> int:
    return query_db(f"SELECT COUNT(*) AS n FROM {table}")[0]["n"]


def _refusal(api_client, bookable: dict, **overrides) -> tuple[int, str]:
    """One refused request → (status, code); nothing NEW was written."""
    before = (_count("activities"), _count("records"))
    resp = api_client.post(URL, json=_payload(bookable, **overrides))
    detail = resp.json()["detail"]
    assert set(detail) == {"code", "message"}, resp.text
    assert detail["message"], "the refusal carries a Russian text"
    assert (_count("activities"), _count("records")) == before
    return resp.status_code, detail["code"]


# ─── fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_counters():
    """Isolate the module-level in-memory counter store between tests."""
    service_module._FAILURE_COUNTERS.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()


@pytest.fixture(autouse=True)
def _pinned_world(monkeypatch):
    """The frozen studio clock and the settings every test relies on."""
    import src.usecases.my_booking as my_booking

    monkeypatch.setattr(my_booking, "business_now", lambda: NOW)
    for name, value in (
        ("SITE_BOOKING_WORK_START", time(10, 30)),
        ("SITE_BOOKING_WORK_END", time(21, 0)),
        ("SITE_BOOKING_LEAD_MINUTES", 120),
        ("CORS_ORIGINS", ["http://localhost:3000"]),
    ):
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def bookable(create_service, create_location, create_master) -> dict:
    """A public service with an active individual tariff + a public studio."""
    service = create_service(title="Керамика на колесе", duration=120)
    master = create_master()
    # The fixture master is SETUP for check 6, not a competitor: tests that
    # stage their own masters keep winning directory order (sort_order ASC).
    query_db_params(
        "UPDATE staff SET sort_order = 100 WHERE id = :id", {"id": master["id"]}
    )
    return {
        "service_id": service["id"],
        "location_id": create_location()["id"],
        "tariff_id": _tariff(service["id"], 4500),
        "price": 4500,
    }


@pytest.fixture
def owner(api_client) -> dict:
    """Depends on nothing that needs the staff cookie: list it LAST."""
    return _owner(api_client)


# ─── US-1: the booking — every row, one transaction ───────────────────────────


class TestHappyPath:
    def test_activity_record_visit_journal_and_response(
        self, api_client, bookable, create_master
    ) -> None:
        # Staff rows are built BEFORE the client session replaces the admin
        # cookie (the factories ride the staff jar, test_my_records_api).
        first = create_master(first_name="А_first")
        second = create_master(first_name="Б_second")
        # sort_order wins over the name: the second master goes first.
        query_db_params(
            "UPDATE staff SET sort_order = 5 WHERE id = :id", {"id": first["id"]}
        )
        query_db_params(
            "UPDATE staff SET sort_order = 1 WHERE id = :id", {"id": second["id"]}
        )
        owner = _owner(api_client)

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert set(body) == RESPONSE_FIELDS
        assert body["service_id"] == bookable["service_id"]
        assert body["location_id"] == bookable["location_id"]
        assert body["start"] == "2026-12-11T14:00:00"
        assert body["duration_minutes"] == 120
        assert body["price"] == 4500
        assert body["comment"] == "Хочу керамику"

        activity = query_db(f"SELECT * FROM activities WHERE id = '{body['activity_id']}'")[0]
        assert (
            activity["is_private"], activity["capacity"], activity["duration"]
        ) == (1, 1, 120)
        assert activity["master_id"] == second["id"]
        assert activity["comment"] is None and activity["record_info"] is None

        record = query_db(f"SELECT * FROM records WHERE id = '{body['record_id']}'")[0]
        assert (
            record["client_id"], record["seats"], record["notify"], record["source"]
        ) == (owner["card_id"], 1, 0, "site")
        assert record["comment"] == "Хочу керамику"
        assert record["custom_price"] is None

        visits = query_db(f"SELECT * FROM visits WHERE record_id = '{body['record_id']}'")
        assert len(visits) == 1
        assert (
            visits[0]["tariff_id"], visits[0]["price"], visits[0]["status"]
        ) == (bookable["tariff_id"], 4500, "waiting")
        visitor = query_db(
            "SELECT v.name, v.client_id FROM visitors v"
            f" JOIN visits vs ON vs.visitor_id = v.id WHERE vs.record_id = '{body['record_id']}'"
        )
        assert [(row["name"], row["client_id"]) for row in visitor] == [
            ("Анна Клиент", owner["card_id"])
        ]

        journal = query_db(
            "SELECT entity, action, entity_id, user_id, user_role FROM audit_logs"
            f" WHERE entity_id IN ('{body['activity_id']}', '{body['record_id']}')"
            " ORDER BY rowid"
        )
        assert [tuple(row.values()) for row in journal] == [
            ("activities", "create", body["activity_id"], owner["id"], None),
            ("records", "create", body["record_id"], owner["id"], None),
        ]

    def test_stub_card_name_leaves_the_visit_without_a_name(
        self, api_client, bookable, owner
    ) -> None:
        query_db_params(
            "UPDATE clients SET name = 'Гость' WHERE id = :id", {"id": owner["card_id"]}
        )

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text
        record_id = resp.json()["record_id"]
        visits = query_db(f"SELECT visitor_id FROM visits WHERE record_id = '{record_id}'")
        assert [row["visitor_id"] for row in visits] == [None]

    def test_comment_is_optional(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json={k: v for k, v in _payload(bookable).items() if k != "comment"})

        assert resp.status_code == 201, resp.text
        assert resp.json()["comment"] is None

    def test_lead_boundary_exactly_two_hours_passes(self, api_client, bookable, owner) -> None:
        boundary = (NOW + timedelta(minutes=120)).isoformat()

        resp = api_client.post(URL, json=_payload(bookable, start=boundary))

        assert resp.status_code == 201, resp.text

    def test_publishes_the_schedule_signal(self, api_client, bookable, owner, monkeypatch) -> None:
        from src.events.hub import hub

        published: list[set[str]] = []
        monkeypatch.setattr(
            hub, "publish", lambda entities, origin=None: published.append(set(entities))
        )

        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        marks = set().union(*published)
        assert {"activities", "records", "visits"} <= marks


# ─── US-2: refusals — one answer per rule ─────────────────────────────────────


class TestRefusals:
    def test_unknown_service(self, api_client, bookable, owner) -> None:
        assert _refusal(api_client, bookable, service_id=str(uuid4())) == (
            422, ErrorCode.SERVICE_NOT_BOOKABLE.value,
        )

    def test_hidden_service(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE services SET is_public = 0 WHERE id = :id",
            {"id": bookable["service_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_archived_service(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE services SET is_active = 0 WHERE id = :id",
            {"id": bookable["service_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_service_without_an_individual_tariff(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE tariffs SET tariff_type = 'group' WHERE id = :id",
            {"id": bookable["tariff_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_hidden_location(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE locations SET is_public = 0 WHERE id = :id",
            {"id": bookable["location_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.LOCATION_NOT_BOOKABLE.value)

    def test_unknown_location(self, api_client, bookable, owner) -> None:
        assert _refusal(api_client, bookable, location_id=str(uuid4())) == (
            422, ErrorCode.LOCATION_NOT_BOOKABLE.value,
        )

    def test_start_off_the_grid(self, api_client, bookable, owner) -> None:
        start = START.replace(minute=10).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_with_seconds(self, api_client, bookable, owner) -> None:
        start = START.replace(second=30).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_before_the_working_day(self, api_client, bookable, owner) -> None:
        start = START.replace(hour=10).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_end_after_the_working_day(self, api_client, bookable, owner) -> None:
        start = START.replace(hour=20).isoformat()  # 20:00 + 120 min = 22:00
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_inside_the_lead(self, api_client, bookable, owner) -> None:
        start = (NOW + timedelta(minutes=90)).isoformat()  # 13:30 — on the grid
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_no_active_master(self, api_client, bookable, owner) -> None:
        query_db_params("UPDATE masters SET is_active = 0")
        assert _refusal(api_client, bookable) == (422, ErrorCode.MASTER_UNAVAILABLE.value)


# ─── US-3: repeat and busy studio ─────────────────────────────────────────────


class TestRepeatAndBusy:
    def test_second_identical_request_is_a_duplicate(
        self, api_client, bookable, owner
    ) -> None:
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value
        assert _count("activities") == 1

    def test_repeat_is_checked_before_the_busy_rule(self, api_client, bookable, create_location) -> None:
        """The repeat overlaps its own first activity — the answer names the
        repeat, not the busy studio; and the repeat counts in any studio."""
        # The second studio is staff data: built BEFORE _owner wipes the jar.
        other = create_location()
        _owner(api_client)

        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        same_studio = api_client.post(URL, json=_payload(bookable))
        other_studio = api_client.post(URL, json=_payload(bookable, location_id=other["id"]))

        assert same_studio.status_code == 409
        assert same_studio.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value
        assert other_studio.status_code == 409
        assert other_studio.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value

    def test_another_client_gets_the_busy_studio(
        self, api_client, bookable
    ) -> None:
        owner = _owner(api_client)
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201
        second = _owner(api_client, phone="+79995557703")

        resp = api_client.post(URL, json=_payload(bookable))

        assert second["card_id"] != owner["card_id"]
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == ErrorCode.BOOKING_LOCATION_BUSY.value

    def test_cancelled_first_record_frees_the_repeat_rule(
        self, api_client, bookable, create_location
    ) -> None:
        # The second studio is staff data: built BEFORE _owner wipes the jar.
        other = create_location()
        _owner(api_client)

        first = api_client.post(URL, json=_payload(bookable))
        assert first.status_code == 201
        query_db_params(
            "UPDATE records SET status = 'cancelled' WHERE id = :id",
            {"id": first.json()["record_id"]},
        )

        # The first private activity still occupies its studio…
        same = api_client.post(URL, json=_payload(bookable))
        assert same.status_code == 409
        assert same.json()["detail"]["code"] == ErrorCode.BOOKING_LOCATION_BUSY.value
        # …while in another studio the repeat rule no longer blocks.
        assert api_client.post(
            URL, json=_payload(bookable, location_id=other["id"])
        ).status_code == 201

    def test_group_activity_without_records_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"], start=START, duration=90, capacity=8
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_private_activity_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"], start=START.replace(minute=30),
            duration=60, capacity=1, is_private=True,
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_activity_from_the_previous_day_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        """Overnight: 23:00 + 16 h ends at 15:00 of the booking day."""
        late = START.replace(day=10, hour=23)
        create_activity(
            location_id=bookable["location_id"], start=late, duration=16 * 60, capacity=8
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_touching_activities_do_not_block(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"],
            start=START - timedelta(minutes=120), duration=120, capacity=8,
        )
        create_activity(
            location_id=bookable["location_id"],
            start=START + timedelta(minutes=120), duration=90, capacity=8,
        )
        _owner(api_client)

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text


# ─── US-4: one transaction, guards, wire ──────────────────────────────────────


class TestAtomicity:
    def test_failure_after_the_activity_leaves_no_rows(
        self, app, api_client, bookable, owner, monkeypatch
    ) -> None:
        import src.usecases.my_booking as my_booking

        async def _boom(*args, **kwargs):
            raise RuntimeError("the record step failed")

        monkeypatch.setattr(my_booking, "add_record", _boom)

        # The catch-all handler's 500 JSON is visible only to a client that
        # does not re-raise server exceptions (test_error_handlers idiom).
        raw = TestClient(app, raise_server_exceptions=False)
        raw.cookies.update(api_client.cookies)

        audit_before = _count("audit_logs")
        resp = raw.post(URL, json=_payload(bookable))

        assert resp.status_code == 500
        assert resp.json()["detail"]["code"] == ErrorCode.INTERNAL_ERROR.value
        assert _count("activities") == 0 and _count("records") == 0
        assert _count("audit_logs") == audit_before
        key = f"mybook:individual:{owner['id']}"
        assert key not in service_module._FAILURE_COUNTERS

    def test_activity_goes_through_the_staff_schema(
        self, app, api_client, bookable, owner, monkeypatch
    ) -> None:
        """The same required fields and checks as the staff route: the wire
        schema stands on the path — its failure leaves no rows."""
        import src.usecases.my_booking as my_booking

        class _Rejecting(ActivityCreate):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                raise ValueError("the schema said no")

        monkeypatch.setattr(my_booking, "ActivityCreate", _Rejecting)

        # Same idiom: the 500 response, not the re-raised exception.
        raw = TestClient(app, raise_server_exceptions=False)
        raw.cookies.update(api_client.cookies)

        resp = raw.post(URL, json=_payload(bookable))

        assert resp.status_code == 500
        assert _count("activities") == 0 and _count("records") == 0


class TestGuards:
    def test_no_session_401(self, api_client, bookable) -> None:
        api_client.cookies.clear()
        assert api_client.post(URL, json=_payload(bookable)).status_code == 401

    def test_staff_session_is_not_accepted_401(self, api_client, bookable) -> None:
        # api_client carries the admin session only.
        assert api_client.post(URL, json=_payload(bookable)).status_code == 401

    def test_cross_site_sec_fetch_403(self, api_client, bookable, owner) -> None:
        resp = api_client.post(
            URL, json=_payload(bookable), headers={"Sec-Fetch-Site": "cross-site"}
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_foreign_origin_403(self, api_client, bookable, owner) -> None:
        resp = api_client.post(
            URL, json=_payload(bookable), headers={"Origin": "https://evil.example"}
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value


class TestWire:
    def test_extra_field_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, master_id="m1"))
        assert resp.status_code == 422

    def test_start_with_a_zone_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, start="2026-12-11T14:00:00+03:00"))
        assert resp.status_code == 422

    def test_malformed_id_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, service_id="not-a-uuid"))
        assert resp.status_code == 422

    def test_11th_success_is_429_and_counters_stay_separate(
        self, api_client, bookable, owner
    ) -> None:
        key = f"mybook:individual:{owner['id']}"
        service_module._FAILURE_COUNTERS[key] = (10, utc_now())

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 429
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert "retry-after" in {h.lower() for h in resp.headers}
        assert _count("activities") == 0

        service_module._FAILURE_COUNTERS.clear()
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201
        assert service_module._FAILURE_COUNTERS[key][0] == 1
        neighbours = [k for k in service_module._FAILURE_COUNTERS if not k.startswith("mybook:individual:")]
        assert neighbours == []
```

- [ ] 4.7. Целевой прогон: `cd backend && uv run pytest tests/test_my_individual_booking_api.py tests/test_my_records_api.py -q` — все пройдены.
- [ ] 4.8. Полный прогон серверных тестов (ожидание ~2–4 минуты): `scripts/with-test-lock.sh bash -c 'cd backend && uv run pytest'` — зелёный.
- [ ] 4.9. Коммит: `feat(761): сервер — индивидуальная запись с сайта: занятие и запись одной транзакцией`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 4.6, тест-файл — правки только подготовки и базальных подсчётов; названия, сценарии и содержательные проверки всех 35 тестов без изменений (блок выше приведён к файлу в репозитории):
  - фикстура `bookable` создаёт одного активного мастера с `sort_order = 100` — без мастера каждый тест с ожидаемым 201 получал отказ проверки 6 (`MASTER_UNAVAILABLE`), а `test_no_active_master` требовал тот же отказ от того же пустого состояния;
  - строки сотрудников (`create_master`, `create_activity`, `create_location`) создаются до входа клиентом: вызов `_owner(api_client)` перенесён внутрь тела теста (образец — `tests/test_my_records_api.py`), иначе фабрики получали 401 после подмены cookie;
  - помощник `_refusal` и тест отката сравнивают число строк с состоянием до запроса («ничего нового не записано») вместо абсолютного нуля — подготовка теста правомерно создаёт занятия и строки журнала;
  - тесты с ожидаемым 500 шлют запрос через `TestClient(app, raise_server_exceptions=False)` с cookie клиента (идиома `tests/test_error_handlers.py`): обычный клиент перевыбрасывает исключение сервера.
- Шаги 4.1–4.5: `# noqa: TC003` у рантайм-импорта `UUID` в `schemas/my.py` (бюджет линта; комментарий, как у соседнего `datetime`); порядок импортов по ruff I001; в докстрингах `my_booking.py` знак минуса и тире заменены на ASCII (RUF002). Поведения не меняют.
- Шаги 4.8–4.9, контрактные пины репозитория — в плане перечислены не были; идут отдельным коммитом `test(761): контрактные пины — 6 кодов ошибок, публичный маршрут индивидуальной записи, решения по мастер-скоупу` (коммит шага 4.9 содержит ровно шесть файлов задачи). Полный прогон серверных тестов (шаг 4.8; 4890 пройдено / 5 падений / 93 пропущено за 36:31 на загруженном боксе — вместо ожидаемых «2–4 минут») упал ровно на пяти тестах, фиксирующих точные составы и числа договора; при законном росте договора они обязаны двигаться, код продукта не менялся:
  - `tests/test_errors.py` — `TestErrorCodeEnum::test_total_code_count` и `TestErrorMessages::test_total_count_matches`: 47 → 53; `TestErrorCodeEnum::test_expected_codes_exist`: шесть новых кодов (шаг 4.1);
  - `tests/test_auth_permissions.py::TestPublicRoutes::test_equals_spec_allowlist_exactly` — `('GET', '/api/v1/public/individual-booking-options')` (маршрут Task 3);
  - `tests/test_master_scope_contract.py::TestMasterScopeCoverageContract::test_every_api_v1_route_is_scope_wired_or_allowlisted` — запись `ALLOWED_UNSCOPED` с обоснованием для обоих новых маршрутов (договор мастер-скоупа #263; Tasks 3 + 4).

  Верификация пинов и задачи: `cd backend && uv run pytest tests/test_errors.py tests/test_auth_permissions.py tests/test_master_scope_contract.py tests/test_my_individual_booking_api.py tests/test_my_records_api.py tests/test_auth_contract.py tests/test_auth_guards.py -q` — 216 пройдено; бюджет линта зелёный. Доказательство полным прогоном всей ветки — шаг 11.3.

### Dispatch:

1. Коды ошибок, лимит частоты, схемы — @backend-coder — верификация: `cd backend && uv run pytest tests/test_auth_contract.py tests/test_auth_guards.py -q` зелёные.
2. Сценарий с проверками и одной транзакцией, маршрут — @backend-coder — верификация: `cd backend && uv run pytest tests/test_my_records_api.py tests/test_auth_contract.py -q` зелёные (соседний сценарий и общий договор не задеты); новый тестовый файл прогоняется после шага 3.
3. Тестовый файл всех отказов, повтора, занятости, отката, защиты и провода — @tester — верификация: шаг 4.7.
4. Полный прогон серверных тестов — @tester — верификация: шаг 4.8 зелёный; падения вне новых файлов — вернуть задачу исполнителю шага 2, не править тесты.

### DoD

- Успешная запись: занятие (приватное, 1 место, длительность услуги, первый активный мастер в порядке справочника), прошедшее схему запроса сотрудника и проверку мастера; запись (`source = site`, `notify = false`, комментарий клиента), один визит с индивидуальным тарифом и именем с карточки, 2 строки журнала с актёром-клиентом, сигнал `activities`.
- Каждая строка таблицы проверок даёт свой код и статус; повтор проверяется раньше занятости; соседние занятия вплотную проходят; сбой после вставки занятия не оставляет ни одной строки.
- 401 без сессии и с сессией сотрудника; 403 на межсайтовый запрос и чужой Origin; 422 на лишнее поле, время с поясом и неверный идентификатор; 429 на 11-м успехе, счётчики записи и имени не затронуты.
- Полный прогон серверных тестов зелёный.

---

## Task 5: Общий пакет — схемы и функции индивидуальной записи

### Classification: small

4 файла одного пакета: схемы, функции, их тесты.

### Required Docs

- `docs/specs/2026-12-07-web-private-booking-761-design.md`, разделы 2, 3 и абзац «`packages/api-client`» раздела 5 — формы ответов и тела.
- `docs/domain-rules/records.md` — строка `source`: поле только ответа.
- Скилл `vitest-playwright-patterns` — оформление тестов пакета.

### Steps

- [ ] 5.1. Схемы — `packages/api-client/src/schemas.ts`. После `VisitStatusSchema`:

```ts
// GH #761: where a record came from — creation-only provenance. A response
// field only; absent from every create/update schema.
export const RecordSourceSchema = z.enum(['staff', 'site']);
export type RecordSource = z.infer<typeof RecordSourceSchema>;
```

  В `RecordResponseSchema` — после `custom_price`:

```ts
  // GH #761: creation-only provenance — "site" for the client routes.
  source: RecordSourceSchema,
```

  После `MyRecordResponseSchema`:

```ts
// ─── GH #761: individual booking from the site ──────────────────────────────

/** One service the site individual booking form may offer. */
export const IndividualBookingServiceSchema = z.object({
  service_id: z.string(),
  title: z.string(),
  duration_minutes: z.number().int().positive(),
  tariff: z.object({ id: z.string(), price: z.number().int().nonnegative() }),
});
export type IndividualBookingService = z.infer<typeof IndividualBookingServiceSchema>;

/** The schedule rules as the site consumes them (the SITE_BOOKING_* settings). */
export const IndividualBookingScheduleSchema = z.object({
  work_start: z.string(),
  work_end: z.string(),
  slot_minutes: z.number().int().positive(),
  lead_minutes: z.number().int().nonnegative(),
});
export type IndividualBookingSchedule = z.infer<typeof IndividualBookingScheduleSchema>;

/** `GET /api/v1/public/individual-booking-options`. */
export const IndividualBookingOptionsResponseSchema = z.object({
  services: z.array(IndividualBookingServiceSchema),
  schedule: IndividualBookingScheduleSchema,
});
export type IndividualBookingOptionsResponse = z.infer<
  typeof IndividualBookingOptionsResponseSchema
>;

/** `POST /api/v1/my/client/individual-bookings` body — the strict wire. */
export const MyIndividualBookingCreateSchema = z.strictObject({
  service_id: z.string(),
  location_id: z.string(),
  // Naive studio wall-clock time, "YYYY-MM-DDTHH:MM:00" (the activities.start canon).
  start: z.string(),
  comment: z.string().nullable().optional(),
});
export type MyIndividualBookingCreate = z.infer<typeof MyIndividualBookingCreateSchema>;

/** 201 of the individual booking. */
export const MyIndividualBookingResponseSchema = z.object({
  record_id: z.string(),
  activity_id: z.string(),
  service_id: z.string(),
  location_id: z.string(),
  start: z.string(),
  duration_minutes: z.number().int().positive(),
  price: z.number().int().nonnegative(),
  comment: z.string().nullable(),
});
export type MyIndividualBookingResponse = z.infer<typeof MyIndividualBookingResponseSchema>;
```

- [ ] 5.2. Функции — `packages/api-client/src/endpoints.ts`. После `getPublicServices`:

```ts
/** `GET /api/v1/public/individual-booking-options` — anonymous (ADR-015):
 * services eligible for the site individual booking + the schedule rules (GH #761). */
export async function getIndividualBookingOptions(): Promise<IndividualBookingOptionsResponse> {
  return api(
    '/api/v1/public/individual-booking-options',
    IndividualBookingOptionsResponseSchema,
  );
}
```

  После `createMyRecord`:

```ts
/** `POST /api/v1/my/client/individual-bookings` — a private activity + the
 * client's record in one transaction (GH #761). 201; 401 without a client
 * session; 403 CSRF; 422/409 by rule; 429 above 10 successes per 15 min. */
export async function createMyIndividualBooking(
  data: MyIndividualBookingCreate,
): Promise<MyIndividualBookingResponse> {
  return api('/api/v1/my/client/individual-bookings', MyIndividualBookingResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}
```

  Оба типа — в импорт схем в шапке файла.

- [ ] 5.3. Тесты схем — `packages/api-client/src/schemas.test.ts`. Заготовки записей получают обязательное поле: `validRecord` (строка 1901) — `source: 'staff'`, `recordRow` (строка 283) — то же (`recordViewRow` наследует). В `describe('RecordResponseSchema')`:

```ts
  it('requires source — creation-only provenance (GH #761)', () => {
    expectZodError(RecordResponseSchema, { ...validRecord, source: undefined });
    expect(RecordResponseSchema.parse({ ...validRecord, source: 'site' }).source).toBe('site');
  });
```

  Новый блок рядом с тестами `MyRecord*`:

```ts
describe('GH #761 — individual booking schemas', () => {
  const schedule = { work_start: '10:30', work_end: '21:00', slot_minutes: 30, lead_minutes: 120 };

  it('IndividualBookingOptionsResponseSchema parses the public options', () => {
    const options = {
      services: [
        { service_id: 's1', title: 'Керамика', duration_minutes: 120, tariff: { id: 't1', price: 4500 } },
      ],
      schedule,
    };
    expect(IndividualBookingOptionsResponseSchema.parse(options)).toEqual(options);
  });

  it('MyIndividualBookingCreateSchema accepts the wire and rejects an extra field', () => {
    const body = {
      service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00', comment: null,
    };
    expect(MyIndividualBookingCreateSchema.parse(body)).toEqual(body);
    expectZodError(MyIndividualBookingCreateSchema, { ...body, master_id: 'm1' });
  });

  it('MyIndividualBookingCreateSchema — comment is optional', () => {
    const body = { service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00' };
    expect(MyIndividualBookingCreateSchema.parse(body)).toEqual(body);
  });

  it('MyIndividualBookingResponseSchema parses the 201 body', () => {
    const created = {
      record_id: 'r1', activity_id: 'a1', service_id: 's1', location_id: 'l1',
      start: '2026-12-11T14:00:00', duration_minutes: 120, price: 4500, comment: 'Привет',
    };
    expect(MyIndividualBookingResponseSchema.parse(created)).toEqual(created);
  });
});
```

- [ ] 5.4. Тесты функций — `packages/api-client/src/endpoints.test.ts`: добавить 4 имени в импорт из `./endpoints` (строка 4) и схемы в импорт из `./schemas`; после блока `getPublicServices`:

```ts
describe('GH #761 — individual booking endpoints', () => {
  it('getIndividualBookingOptions — the anonymous bare GET', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      services: [],
      schedule: { work_start: '10:30', work_end: '21:00', slot_minutes: 30, lead_minutes: 120 },
    });
    await getIndividualBookingOptions();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/individual-booking-options',
      IndividualBookingOptionsResponseSchema,
    );
  });

  it('createMyIndividualBooking — POST, path, body, response schema', async () => {
    const body = {
      service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00', comment: null,
    };
    vi.mocked(api).mockResolvedValueOnce({
      record_id: 'r1', activity_id: 'a1', service_id: 's1', location_id: 'l1',
      start: '2026-12-11T14:00:00', duration_minutes: 120, price: 4500, comment: null,
    });
    await createMyIndividualBooking(body);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/individual-bookings',
      MyIndividualBookingResponseSchema,
      { method: 'POST', body: JSON.stringify(body) },
    );
  });
});
```

- [ ] 5.5. Прогоны: `pnpm --filter @memo/api-client type-check` — зелёный (компилятор перечисляет каждую заготовку записи без `source`; в этом пакете их две — шаг 5.3); `pnpm --filter @memo/api-client test` — зелёный.
- [ ] 5.6. Коммит: `feat(761): общий пакет — схемы и функции индивидуальной записи`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 5.3: помощник `expectZodError` в `schemas.test.ts` локален для блока «§3.3», и из новых блоков он недоступен — план этого не учёл; добавлена одна модульная копия помощника (тело без изменений, существующие тесты не тронуты). Заготовок записи, которым нужно `source: 'staff'`, три, а не две: кроме `validRecord` и `recordRow` — самостоятельная `validRecordView` (тип `RecordView` наследует поле). Шаг 5.2: «оба типа» в импорте — по факту три типа (`IndividualBookingOptionsResponse`, `MyIndividualBookingCreate`, `MyIndividualBookingResponse`) плюс две схемы, которые тела функций передают в `api`.
- Шаг 5.4: «4 имени» — это две функции из `./endpoints` и две схемы из `./schemas` (шаг 5.2 создаёт две функции, а не четыре).
- Замечание без действия: наследование поля `source` схемой `RecordViewResponseSchema` не закреплено отдельным runtime-тестом (держится на `.extend` и на типизированной заготовке); заготовки админки с типом `RecordResponse` / `RecordView` обновляет шаг 10.4.

### DoD

- `RecordResponseSchema` требует и принимает `source`; `RecordViewResponseSchema` наследует поле.
- 4 новые схемы и 2 функции закреплены тестами: метод, путь, тело, разбор ответа; `MyIndividualBookingCreate` отклоняет лишнее поле.

---

## Task 6: Сайт — сквозные сценарии 1–5 (красные до формы)

### Classification: standard

Новый сквозной файл, новый общий помощник входа кодом, 2 фабрики в существующем файле заготовок, правка импорта в спеке #759. Прогон — на стенде сайта (~5–8 минут с запуском стека).

### Required Docs

- `docs/specs/2026-12-07-web-private-booking-761-design.md` — `## User Scenarios` (сценарии 1–5), раздел 5 (идентификаторы `data-testid`, тексты отказов, экран успеха), раздел «Деградация».
- Скилл `vitest-playwright-patterns` — сквозные тесты сайта, заготовки через административный API.
- `frontend/web/e2e/lib/backend-url.ts` — рецепт стенда в шапке файла.
- `frontend/web/e2e/fixtures/admin-activity.ts` — правило в шапке: фабрики не вызывать на уровне модуля.

### Steps

- [ ] 6.1. Общий помощник входа кодом — новый `frontend/web/e2e/fixtures/otp-in-form.ts`. Тело переносится из `client-name-booking.spec.ts` (после мержа #759 оно на `main`; помощник там закрытый):

```ts
/**
 * otp-in-form.ts — the SMS leg of the in-form login (GH #759 → shared by
 * GH #761): method picker → code → verify. One OTP send per call; the suite
 * shares a 20-sends-per-15-min-per-IP wire — keep the OTP dances few.
 */
import { expect } from 'playwright/test';
import type { Page } from 'playwright/test';
import { readOtpCode } from './otp-code';

export async function verifySmsInForm(page: Page, phone: string) {
  await page.locator('[data-testid="auth-method-sms"]').click();
  await page.getByRole('button', { name: /Отправить код/i }).click();
  const code = readOtpCode(phone);
  await page.getByTestId('otp-code-input').fill(code);
  await page.getByRole('button', { name: /Подтвердить/i }).click();
}
```

  В `frontend/web/e2e/client-name-booking.spec.ts`: закрытую функцию `verifySmsInForm` удалить, добавить `import { verifySmsInForm } from './fixtures/otp-in-form';`; ставший лишним импорт `readOtpCode` убрать, если он больше не используется.

- [ ] 6.1a. (Поправка 08.12.2026, решение владельца — дефлейк, отдельный коммит.) В `frontend/web/e2e/client-name-booking.spec.ts` помощник `openBookingForm` кликает по всей карточке `[data-card-id="…"]`. Точка клика (центр карточки — область фото) перехватывается слайдом карусели главной — `<img alt="Акварель" …>` внутри `<div tabindex="0" draggable="false" class="absolute left-[3%] h-[98%] w-[80%] ">`, не потомка карточки; Playwright ждёт 15 с и падает с `TimeoutError: locator.click`. На `main` тест красный: прогон 47984148483 — падение и проход на повторе, прогон 47986018948 — падение в обеих попытках. Сделать цель клика устойчивой тем способом, каким карточки карусели открывают остальные спеки сайта (сначала найти готовый помощник или шаблон в `frontend/web/e2e/`; если его нет — стабильный внутренний элемент карточки: заголовок или кнопка). Тела трёх тестов (US-1+US-2, US-3, US-4), их сценарии и проверки не меняются. Доказательство: `cd frontend/web && bash scripts/test-e2e.sh e2e/client-name-booking.spec.ts` без повторов (`--retries=0`, если сценарий стенда пропускает аргументы Playwright) — 3 теста зелёные, строки `flaky` в итогах нет; в идеале 3 прогона подряд (либо `--repeat-each=3`). Коммит: `test(761): устойчивая цель клика в openBookingForm — дефлейк US-1+US-2 (#759)`.

- [ ] 6.2. Фабрики занятости — `frontend/web/e2e/fixtures/admin-activity.ts`, после `createTomorrowActivity`:

```ts
/** Options of `plantActivity` (GH #761). */
export interface PlantActivityOptions {
  /** ISO date "YYYY-MM-DD" of the stand's zone. */
  date: string;
  /** Wall-clock start "HH:MM". */
  start: string;
  /** Minutes. */
  duration: number;
  isPrivate: boolean;
  locationId: string;
  capacity?: number;
  /** The #634 override: the activity lands on THAT service. */
  serviceId?: string;
}

/** Plant an activity at an explicit date, time and studio (GH #761: the
 * busy-time fixtures of the individual booking) — the seed's first master
 * and, unless overridden, the first seed service. Returns the created row. */
export async function plantActivity(options: PlantActivityOptions): Promise<TestActivity> {
  const ctx = await adminContext();
  try {
    const [masters, service] = await Promise.all([
      firstItems(ctx, '/api/v1/masters'),
      resolveService(ctx, options.serviceId),
    ]);
    if (masters.length === 0) {
      throw new Error('[admin-activity] seed masters are empty');
    }
    const resp = await ctx.post('/api/v1/activities', {
      data: {
        master_id: masters[0].id,
        service_id: service.id,
        location_id: options.locationId,
        start: `${options.date}T${options.start}:00`,
        duration: options.duration,
        capacity: options.capacity ?? 8,
        is_private: options.isPrivate,
      },
    });
    if (!resp.ok()) {
      throw new Error(
        `[admin-activity] activity create failed: HTTP ${resp.status()} ` +
          (await resp.text()).slice(0, 200),
      );
    }
    return (await resp.json()) as TestActivity;
  } finally {
    await ctx.dispose();
  }
}

/** The first studio of the ANONYMOUS dictionary (GH #761) — a studio the
 * site form can offer for sure. */
export async function firstPublicStudio(): Promise<{ id: string; title: string }> {
  const resp = await playwrightRequest.get(`${resolveBackendUrl()}/api/v1/public/locations`);
  if (!resp.ok()) {
    throw new Error(`[admin-activity] public studios failed: HTTP ${resp.status()}`);
  }
  const locations = (await resp.json()) as Array<{ id: string; title: string }>;
  if (locations.length === 0) {
    throw new Error('[admin-activity] public studios are empty');
  }
  return locations[0];
}
```

- [ ] 6.3. Новый `frontend/web/e2e/individual-booking.spec.ts`:

```ts
/**
 * individual-booking.spec.ts — GH #761: the «Индивидуальный мастер-класс»
 * form on the home page books for real — a private activity + the client's
 * record in one server transaction.
 *
 * - US-1 (anonymous start): service, studio, date, time, name, phone and
 *   comment → the in-form SMS login → «Вы записаны!»; the DB holds exactly
 *   one private activity with one seat and one record of that client with
 *   source = site.
 * - US-2 (saved session): name and phone prefilled, the green «confirmed»
 *   check, no login step.
 * - US-3: a time overlapping a group activity of the studio is absent from
 *   the list; a PRIVATE activity (invisible to the site) is refused by the
 *   server — «Студия занята в это время».
 * - US-4: the same booking sent again — «Вы уже записаны на это время», no
 *   second activity.
 * - US-5: the cabinet's «Мои записи» lists the individual booking.
 *
 * Dates: every booking is 3 days ahead at 12:00 — away from the lead
 * boundary, so the stand's clocks cannot move a slot in or out. Run (the
 * recipe of e2e/lib/backend-url.ts): `cd frontend/web && bash scripts/test-e2e.sh
 * e2e/individual-booking.spec.ts`.
 */
import { test, expect } from 'playwright/test';
import type { Locator, Page, Request } from 'playwright/test';
import { plantActivity, firstPublicStudio, deleteTestActivity } from './fixtures/admin-activity';
import { uniqueTestPhone, cleanupCallcheckData, escSql } from './fixtures/callcheck';
import { verifySmsInForm } from './fixtures/otp-in-form';
import { BOOKING_PHONE } from './fixtures/api-booking';
import { isoDateDaysAhead } from './fixtures/calendar';
import { queryDB, queryDBRow, queryDBRows } from './fixtures/db-query';
import { cleanupActivityBookings } from './fixtures/seed-individual-activity';

/** A start far from the lead boundary and inside the working day. */
const TIME = '12:00';

/** The booking day — 3 days ahead, resolved at call time (never at import). */
function bookingDay(): string {
  return isoDateDaysAhead(3);
}

function isBookingPost(r: Request): boolean {
  return (
    r.url().includes('/api/v1/my/client/individual-bookings') && r.method() === 'POST'
  );
}

/** Open the home page and the individual form from its card; the panel is
 * the generic overlay-panel (the private form passes no panelTestId). */
async function openIndividualForm(page: Page): Promise<Locator> {
  await page.goto('/');
  const card = page.locator('[data-card-id="custom-booking"]');
  await card.click({ timeout: 30_000 }); // first hit compiles the route
  const panel = page.locator('[data-testid="overlay-panel"]');
  await expect(panel).toBeVisible();
  return panel;
}

/** Pick the first service, the studio, the date and a start time. */
async function fillBooking(panel: Locator, studioTitle: string, date: string, time: string) {
  await panel.locator('[data-testid="individual-service"]').selectOption({ index: 1 });
  await panel
    .locator('[data-testid="individual-location-list"]')
    .getByRole('button', { name: studioTitle })
    .click();
  await panel.locator('[data-testid="individual-date"]').fill(date);
  await panel.locator('[data-testid="individual-time"]').selectOption(time);
}

type Booked = { activity_id: string; record_id: string };

/** Book through the form under the current session; the 201 body is the proof. */
async function bookThroughForm(
  page: Page,
  studio: { id: string; title: string },
  time: string = TIME,
): Promise<Booked> {
  const panel = await openIndividualForm(page);
  await fillBooking(panel, studio.title, bookingDay(), time);
  const created = page.waitForResponse(
    (r) => isBookingPost(r.request()) && r.status() === 201,
  );
  await panel.locator('[data-testid="individual-submit"]').click();
  const body = (await (await created).json()) as Booked;
  await expect(page.locator('[data-testid="individual-success"]')).toBeVisible();
  return body;
}

/** Visitors of the seed client — to drop the ones a test created. */
function visitorIds(): string[] {
  return queryDBRows(
    `SELECT v.id FROM visitors v JOIN clients c ON c.id = v.client_id` +
      ` WHERE c.phone = '${escSql(BOOKING_PHONE)}'`,
  ).map((row) => String(row.id));
}

function removeNewVisitors(before: string[]): void {
  for (const id of visitorIds()) {
    if (!before.includes(id)) queryDB(`DELETE FROM visitors WHERE id = '${id}'`);
  }
}

/** Private activities of the seed client's records — the count US-4 checks. */
function privateActivitiesOfSeedClient(): number {
  return Number(
    queryDBRow(
      `SELECT COUNT(*) AS n FROM activities a` +
        ` JOIN records r ON r.activity_id = a.id` +
        ` JOIN clients c ON c.id = r.client_id` +
        ` WHERE c.phone = '${escSql(BOOKING_PHONE)}' AND a.is_private = 1`,
    )?.n,
  );
}

test.describe('#761 — анонимный старт', () => {
  // The project-level c1 storageState is opted out (the booking-callcheck pattern).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('US-1: новый клиент записывается из формы — занятие и запись созданы', async ({ page }) => {
    const phone = uniqueTestPhone();
    const studio = await firstPublicStudio();
    let activityId: string | null = null;
    try {
      const panel = await openIndividualForm(page);
      await fillBooking(panel, studio.title, bookingDay(), TIME);
      await panel.locator('#contact-name').fill('Максим');
      await panel.locator('#contact-phone').fill(`8${phone.slice(2)}`);
      await panel.locator('#contact-comment').fill('Позвоните мне заранее');

      const created = page.waitForResponse(
        (r) => isBookingPost(r.request()) && r.status() === 201,
      );
      await panel.locator('[data-testid="individual-submit"]').click();
      await verifySmsInForm(page, phone);
      const body = (await (await created).json()) as Booked;
      activityId = body.activity_id;

      const success = page.locator('[data-testid="individual-success"]');
      await expect(success).toBeVisible();
      await expect(success).toContainText('Вы записаны!');
      await expect(success).toContainText(studio.title);
      await expect(success).toContainText('Итого:');

      const activity = queryDBRow(
        `SELECT is_private, capacity FROM activities WHERE id = '${activityId}'`,
      );
      expect(activity).toMatchObject({ is_private: 1, capacity: 1 });
      const record = queryDBRow(
        `SELECT r.seats, r.source, r.comment FROM records r` +
          ` JOIN clients c ON c.id = r.client_id` +
          ` WHERE r.id = '${body.record_id}' AND c.phone = '${escSql(phone)}'`,
      );
      expect(record).toMatchObject({
        seats: 1, source: 'site', comment: 'Позвоните мне заранее',
      });
    } finally {
      cleanupCallcheckData(phone);
      if (activityId) await deleteTestActivity(activityId);
    }
  });
});

test.describe('#761 — под сохранённым состоянием клиента', () => {
  test('US-2: вошедший клиент — без шага входа, имя и телефон подставлены', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      const panel = await openIndividualForm(page);
      await expect(panel.locator('#contact-name')).toHaveValue('Анна Иванова');
      await expect(panel.locator('#contact-phone')).toHaveAttribute('readonly');
      await expect(panel.locator('[data-testid="phone-confirmed"]')).toHaveAttribute(
        'aria-label', 'Номер подтверждён',
      );

      await fillBooking(panel, studio.title, bookingDay(), TIME);
      const created = page.waitForResponse(
        (r) => isBookingPost(r.request()) && r.status() === 201,
      );
      await panel.locator('[data-testid="individual-submit"]').click();
      booked = (await (await created).json()) as Booked;
      await expect(page.locator('[data-testid="individual-success"]')).toBeVisible();

      // No login step ever opened.
      await expect(page.locator('[data-testid="auth-method-picker"]')).toHaveCount(0);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });

  test('US-3: время группового занятия отсутствует в списке; приватное занятие отсекает сервер', async ({ page }) => {
    const day = bookingDay();
    const studio = await firstPublicStudio();
    const group = await plantActivity({
      date: day, start: '12:00', duration: 120, isPrivate: false, locationId: studio.id,
    });
    const hidden = await plantActivity({
      date: day, start: '15:00', duration: 60, isPrivate: true, locationId: studio.id,
    });
    try {
      const panel = await openIndividualForm(page);
      await panel.locator('[data-testid="individual-service"]').selectOption({ index: 1 });
      await panel
        .locator('[data-testid="individual-location-list"]')
        .getByRole('button', { name: studio.title })
        .click();
      await panel.locator('[data-testid="individual-date"]').fill(day);

      const options = await panel
        .locator('[data-testid="individual-time"] option')
        .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
      // Positive control first: the day is bookable at all.
      expect(options).toContain('10:30');
      // The group activity (12:00–14:00) is known to the site — its time is gone.
      expect(options).not.toContain('12:00');
      expect(options).not.toContain('12:30');
      // The private one (15:00–16:00) is invisible — the site still offers 15:00.
      expect(options).toContain('15:00');

      await panel.locator('[data-testid="individual-time"]').selectOption('15:00');
      await panel.locator('[data-testid="individual-submit"]').click();

      const error = page.locator('[data-testid="individual-error"]');
      await expect(error).toContainText(
        'Студия занята в это время. Выберите другое время или другую студию.',
      );
      // Nothing was created: the two planted rows are the only ones of that studio and day.
      const count = queryDBRow(
        `SELECT COUNT(*) AS n FROM activities` +
          ` WHERE location_id = '${studio.id}' AND start LIKE '${day}T%'`,
      );
      expect(Number(count?.n)).toBe(2);
    } finally {
      await deleteTestActivity(group.id);
      await deleteTestActivity(hidden.id);
    }
  });

  test('US-4: повторная запись отклонена — второго занятия нет', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      booked = await bookThroughForm(page, studio);
      expect(privateActivitiesOfSeedClient()).toBe(1);

      // The same booking again, through the form (the success screen closed
      // the first one; a fresh open starts with empty fields).
      const panel = await openIndividualForm(page);
      await fillBooking(panel, studio.title, bookingDay(), TIME);
      await panel.locator('[data-testid="individual-submit"]').click();

      await expect(page.locator('[data-testid="individual-error"]')).toContainText(
        'Вы уже записаны на это время.',
      );
      expect(privateActivitiesOfSeedClient()).toBe(1);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });

  test('US-5: индивидуальная запись видна в «Мои записи»', async ({ page }) => {
    const studio = await firstPublicStudio();
    const visitorsBefore = visitorIds();
    let booked: Booked | null = null;
    try {
      booked = await bookThroughForm(page, studio);
      const serviceTitle = String(
        queryDBRow(
          `SELECT s.title FROM activities a JOIN services s ON s.id = a.service_id` +
            ` WHERE a.id = '${booked.activity_id}'`,
        )?.title,
      );

      await page.goto('/cabinet/records');

      const card = page.locator('[data-testid="my-record-card"]').first();
      await expect(card).toBeVisible();
      await expect(card).toContainText(serviceTitle);
      await expect(card.locator('[data-testid="my-record-time"]')).toContainText(TIME);
    } finally {
      if (booked) {
        cleanupActivityBookings(booked.activity_id);
        await deleteTestActivity(booked.activity_id);
      }
      removeNewVisitors(visitorsBefore);
    }
  });
});
```

- [ ] 6.4. Красный прогон на стенде (запуск стека, посев и Playwright — примерно 5–8 минут; предупредить в отчёте о задаче): `cd frontend/web && bash scripts/test-e2e.sh e2e/individual-booking.spec.ts e2e/client-name-booking.spec.ts`. Ожидаемый результат: 5 тестов `individual-booking.spec.ts` красные — каждый падает на первом действии с полем формы (`[data-testid="individual-service"]` не найден: старой форме он не знаком); 3 теста `client-name-booking.spec.ts` зелёные (перенос помощника входа ничего не сломал).
- [ ] 6.5. Коммит: `test(761): сайт — сквозные сценарии индивидуальной записи (красные до формы)`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 6.1a — цель клика: «стабильный внутренний элемент карточки» (заголовок, кнопка) не работает. Колода карусели (`MKCarousel.tsx`) кладёт карточки в стопку (сдвиг 30 px, масштаб 1 − 0,1i, `z-index` 30 − 5i); накрытая карточка перекрыта передней целиком — вместе с заголовком, ценой и кнопкой, — и обработчика клика у неё нет (`canInteract = isTop`); стрелок и точек у колоды нет, кликает только верхняя. Поверх цели оказывается другая карточка фабрики: `createTomorrowActivity` создаёт занятия на «завтра 12:00 UTC», публичный список сортирует по `start, id`, идентификаторы случайные — какая карточка сверху, решает жребий (в US-2 в колоде две карточки фабрики). Поэтому дефлейк сделан тем способом, каким держат одну карточку в колоде остальные спеки сайта (одно занятие на тест), — внутри помощника: если первая карточка колоды не цель, прочие карточки колоды (`[data-testid="activity-card"]` без `custom-booking`) удаляются через административный API уже импортированным `deleteTestActivity`, страница перезагружается, «Завтра» нажимается заново, затем прежний клик по всей карточке. Тела трёх тестов, импорты и заготовки не менялись. Это шире буквы решения владельца («меняется только цель клика») — подтверждение владельца запрашивается до мержа. Доказательства: RED воспроизведён на стенде — 2 падения / 7 проходов (`--retries=0 --repeat-each=3`, то же перехватывание слайдом); GREEN — 9/9 без строк `flaky`; спека зелёная без повторов и в прогоне шага 6.4.
- Шаг 6.1: дословный блок импортирует `expect`, не используя его, — импорт убран.
- Шаг 6.2: в дословном коде фабрики `firstPublicStudio` вызов `playwrightRequest.get(...)` не типизируется (`request` из `playwright/test` — это `APIRequest` только с `newContext()`); заменено на `newContext()` с `dispose()` в `finally` (приём соседнего `adminContext()`), тот же анонимный GET по полному адресу.
- Шаг 6.4: ожидание «каждый падает на `individual-service`» не точно для US-2 — он падает на одно утверждение раньше (`#contact-name` пуст: старая декоративная форма берёт имя из локальной модели, подстановки из сессии нет — её приносит новый помощник Tasks 7–9); причина та же — формы ещё нет. Итог прогона: 5 красных / 3 зелёных, повторы 0.
- Шаг 6.3, US-5: дословная проверка `toHaveText(TIME)` на `[data-testid="my-record-time"]` не могла сойтись — карточка записи (`MyRecordCard`) показывает диапазон «начало–конец» (`12:00–13:30` для 90-минутной услуги), а `toHaveText` требует точного совпадения; заменено на `toContainText(TIME)` (блок шага 6.3 выше поправлен). Найдено ревью качества (G6). Замечание без действия: дефлейк шага 6.1a делает один проход и видит только смонтированные карточки колоды (верхние две); при трёх и более карточках одного дня цель после перезагрузки могла бы снова оказаться накрытой — сегодня недостижимо (стенд размещает свои карточки на днях 6–11, каждая спека удаляет свои карточки в `finally`).

### Dispatch:

1. Дефлейк `openBookingForm` (шаг 6.1a) — @tester — верификация: шаг 6.1a — спека #759 зелёная без повторов; отдельный коммит. Идёт первым: правка и перенос помощника (подзадача 2) лежат в одном файле, поэтому коммит дефлейка делается до переноса и содержит только цель клика.
2. Общий помощник входа кодом и 2 фабрики занятости — @tester — верификация: `cd frontend/web && pnpm run type-check` зелёный.
3. Сквозной файл сценариев 1–5 — @tester — верификация: шаг 6.4 — ровно 5 красных и 3 зелёных; падение не на `individual-service` — повод разобраться в заготовках, а не в форме.

### DoD

- E2E-тесты сценариев 1–5 написаны (RED — по спеке, `## User Scenarios`); зелёными их делает Task 9.
- Спека #759 после переноса помощника входа зелёная без повторов — цель клика `openBookingForm` устойчива (шаг 6.1a, отдельный коммит).

---

## Task 7: Сайт — чистые функции, два хука, список студий, минуты длительности

### Classification: standard

4 новых модуля с тестами и 4 рабочих файла с правками, плюс добивка `durationMinutes` в заготовках представлений — свыше 12 файлов, без полного прогона.

### Required Docs

- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 5 — варианты времени, подписи длительности, отказы и их тексты, цена карточки.
- `docs/domain-rules/activities.md` — пункт «Individual booking from the site (GH #761 …)»: правила, которые функции зеркалят.
- `frontend/web/app/lib/business-time.ts` — шапка файла: время сайта, пояс сборки, стенд.
- Скилл `vitest-playwright-patterns` — юнит-тесты сайта.

### Steps

- [ ] 7.1. «Сейчас по часам студии» — `frontend/web/app/lib/business-time.ts`, после `dateFormatter`:

```ts
const timeFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Studio wall clock of an instant, "YYYY-MM-DDTHH:MM" (GH #761): the "now"
 * the individual booking form counts the lead time from — the same scale
 * as the API's naive `start` strings. */
export function businessTimeKey(instant: Date = new Date()): string {
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    timeFormatter.formatToParts(instant).find((part) => part.type === type)?.value ?? "";
  return `${field("year")}-${field("month")}-${field("day")}T${field("hour")}:${field("minute")}`;
}
```

- [ ] 7.2. Новый `frontend/web/app/lib/__tests__/business-time-clock.test.ts`:

```ts
import { describe, it, expect } from "vitest";

import { businessTimeKey } from "../business-time";

// GH #761: the studio wall clock of an instant. The module's zone is the
// default Europe/Moscow (no NEXT_PUBLIC_BUSINESS_TIMEZONE in the vitest run).
describe("businessTimeKey — studio wall clock (GH #761)", () => {
  it("date and minutes of the studio zone, on the day boundary", () => {
    // 23:30 Moscow = 20:30 UTC of the same day
    expect(businessTimeKey(new Date("2026-12-07T20:30:00Z"))).toBe("2026-12-07T23:30");
    // 00:30 Moscow on the 8th = 21:30 UTC of the 7th
    expect(businessTimeKey(new Date("2026-12-07T21:30:00Z"))).toBe("2026-12-08T00:30");
  });

  it("midnight is 00, never 24", () => {
    expect(businessTimeKey(new Date("2026-12-07T21:00:00Z"))).toBe("2026-12-08T00:00");
  });

  it("the default argument is the current instant", () => {
    expect(businessTimeKey()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});
```

- [ ] 7.3. Новый `frontend/web/app/lib/individual-booking.ts`:

```ts
/**
 * Individual booking from the site (GH #761): pure functions over the studio
 * wall clock — the start options of one day, the duration label and the home
 * card price line. Mirrors the server rules
 * (backend/src/domain/site_booking.py); the server stays the arbiter.
 */
import type { IndividualBookingOptionsResponse } from "@memo/api-client";

import { formatPrice } from "./mappers/format";

/** A studio-wall-clock moment or start, "YYYY-MM-DDTHH:MM" (the API's naive scale). */
export type StudioTime = string;

/** An activity the site already knows about (the loaded public schedule). */
export interface BusyInterval {
  start: StudioTime;
  /** Minutes. */
  duration: number;
}

export interface BuildIndividualSlotsArgs {
  /** "YYYY-MM-DD". */
  date: string;
  durationMinutes: number;
  schedule: IndividualBookingOptionsResponse["schedule"];
  /** «Now» of the studio clock — a parameter, so tests pin it. */
  now: StudioTime;
  busy: BusyInterval[];
}

/** Minutes since a common origin for a "YYYY-MM-DDTHH:MM" value — the fields
 * are read as written, no zone: the date and the clock of the studio. */
function minutesOf(value: StudioTime): number {
  const [date, clock] = value.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = clock.split(":").map(Number);
  return Date.UTC(year, month - 1, day, hour, minute) / 60_000;
}

function minutesOfDay(hhmm: string): number {
  const [hour, minute] = hhmm.split(":").map(Number);
  return hour * 60 + minute;
}

function clockOf(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor((minutes % 1440) / 60))}:${pad(minutes % 60)}`;
}

/** Start options "HH:MM" of one day (GH #761 §5): on the slot grid, the
 * whole event inside the working hours, not before "now + lead", and never
 * strictly overlapping a busy interval (touching ends are fine). */
export function buildIndividualSlots(args: BuildIndividualSlotsArgs): string[] {
  const { date, durationMinutes, schedule, now, busy } = args;
  if (schedule.slot_minutes <= 0 || durationMinutes <= 0) return [];
  const dayStart = minutesOf(`${date}T00:00`);
  const earliest = minutesOf(now) + schedule.lead_minutes;
  const busyRanges = busy.map((interval) => [
    minutesOf(interval.start),
    minutesOf(interval.start) + interval.duration,
  ]);
  const slots: string[] = [];
  for (
    let minute = minutesOfDay(schedule.work_start);
    minute + durationMinutes <= minutesOfDay(schedule.work_end);
    minute += schedule.slot_minutes
  ) {
    const start = dayStart + minute;
    const end = start + durationMinutes;
    if (start < earliest) continue;
    if (busyRanges.some(([busyStart, busyEnd]) => start < busyEnd && busyStart < end)) {
      continue;
    }
    slots.push(clockOf(minute));
  }
  return slots;
}

/** Russian plural by the last digits: 1 час, 2 часа, 5 часов, 21 час. */
function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «30 минут», «1 час», «2 часа», «5 часов», «21 час», «1 час 30 минут»,
 * «100 минут» (GH #761 §5) — full words, the form's own label. */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} минут`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hour = plural(hours, "час", "часа", "часов");
  if (rest === 0) return `${hours} ${hour}`;
  if (rest === 30) return `${hours} ${hour} 30 минут`;
  return `${minutes} минут`;
}

/** The home card price line (GH #761 §5): the lowest individual tariff price —
 * «8 200 ₽» when every eligible service costs the same, «от 3 000 ₽»
 * otherwise; no line without a loaded non-empty list. */
export function individualPriceLabel(
  options: IndividualBookingOptionsResponse | null | undefined,
): string | undefined {
  const prices = options?.services.map((service) => service.tariff.price) ?? [];
  if (prices.length === 0) return undefined;
  const min = Math.min(...prices);
  return min === Math.max(...prices) ? formatPrice(min) : `от ${formatPrice(min)}`;
}
```

- [ ] 7.4. Новый `frontend/web/app/lib/__tests__/individual-booking.test.ts` (красный до шага 7.3):

```ts
import { describe, it, expect } from "vitest";

import {
  buildIndividualSlots,
  formatDuration,
  individualPriceLabel,
} from "../individual-booking";

const SCHEDULE = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
/** A day far from any real «now». */
const DAY = "2030-01-15";
/** Two days before it — every slot of DAY is ahead of «now + lead». */
const NOW = "2030-01-13T12:00";

function slots(overrides: Partial<Parameters<typeof buildIndividualSlots>[0]> = {}) {
  return buildIndividualSlots({
    date: DAY,
    durationMinutes: 60,
    schedule: SCHEDULE,
    now: NOW,
    busy: [],
    ...overrides,
  });
}

describe("buildIndividualSlots (GH #761)", () => {
  it("the whole working day, on the grid", () => {
    const options = slots();
    expect(options).toHaveLength(20);
    expect(options[0]).toBe("10:30");
    expect(options[19]).toBe("20:00");
    expect(options.slice(0, 3)).toEqual(["10:30", "11:00", "11:30"]);
  });

  it("a longer event loses the late starts", () => {
    expect(slots({ durationMinutes: 180 }).at(-1)).toBe("18:00");
    expect(slots({ durationMinutes: 90 }).at(-1)).toBe("19:30");
  });

  it("an event that does not fit the day gives nothing", () => {
    expect(slots({ durationMinutes: 660 })).toEqual([]);
  });

  it("starts closer than the lead are cut", () => {
    expect(slots({ now: `${DAY}T11:00` })[0]).toBe("13:00");
  });

  it("the lead boundary itself counts", () => {
    // 16:00 + 2 h = 18:00 — the last start of a 3-hour event.
    expect(slots({ durationMinutes: 180, now: `${DAY}T16:00` })).toEqual(["18:00"]);
    expect(slots({ durationMinutes: 180, now: `${DAY}T16:30` })).toEqual([]);
  });

  it("a lead crossing midnight empties the current day and spares the next", () => {
    const lateEvening = `${DAY}T23:30`;
    expect(slots({ now: lateEvening })).toEqual([]);
    expect(slots({ date: "2030-01-16", now: lateEvening })).toHaveLength(20);
  });

  it("a past day gives nothing", () => {
    expect(slots({ date: "2030-01-12" })).toEqual([]);
  });

  it("busy intervals cut the overlapping starts, touching ends stay", () => {
    const options = slots({
      durationMinutes: 60,
      busy: [{ start: `${DAY}T11:00`, duration: 120 }],
    });
    expect(options.slice(0, 5)).toEqual(["10:30", "13:00", "13:30", "14:00", "14:30"]);
  });

  it("a busy interval of another day or studio does not count", () => {
    const otherDay = slots({
      busy: [{ start: "2030-01-14T11:00", duration: 600 }],
    });
    expect(otherDay).toHaveLength(20);
  });

  it("a whole day of group activities leaves nothing", () => {
    expect(
      slots({ busy: [{ start: `${DAY}T10:30`, duration: 630 }] }),
    ).toEqual([]);
  });
});

describe("formatDuration (GH #761)", () => {
  it.each([
    [30, "30 минут"],
    [45, "45 минут"],
    [60, "1 час"],
    [120, "2 часа"],
    [180, "3 часа"],
    [300, "5 часов"],
    [1260, "21 час"],
    [90, "1 час 30 минут"],
    [150, "2 часа 30 минут"],
    [100, "100 минут"],
    [75, "75 минут"],
  ])("%i минут → «%s»", (minutes, label) => {
    expect(formatDuration(minutes)).toBe(label);
  });
});

describe("individualPriceLabel (GH #761)", () => {
  const service = (price: number) => ({
    service_id: `s-${price}`,
    title: "Услуга",
    duration_minutes: 120,
    tariff: { id: `t-${price}`, price },
  });
  const schedule = SCHEDULE;

  it("equal prices — one price without «от»", () => {
    const options = { services: [service(8200), service(8200)], schedule };
    expect(individualPriceLabel(options)).toBe("8 200 ₽");
  });

  it("different prices — the lowest one with «от»", () => {
    const options = { services: [service(5500), service(3000)], schedule };
    expect(individualPriceLabel(options)).toBe("от 3 000 ₽");
  });

  it("no list, an empty list, a failed list — no line", () => {
    expect(individualPriceLabel(undefined)).toBeUndefined();
    expect(individualPriceLabel(null)).toBeUndefined();
    expect(individualPriceLabel({ services: [], schedule })).toBeUndefined();
  });
});
```

- [ ] 7.5. Хук списка — новый `frontend/web/app/hooks/useIndividualBookingOptions.ts`:

```ts
"use client";

import { useQuery } from "@tanstack/react-query";
import { getIndividualBookingOptions } from "@memo/api-client";
import type { IndividualBookingOptionsResponse } from "@memo/api-client";

/** The anonymous options of the site individual booking (GH #761 §2) — one
 * cached request behind the home card and the form. `staleTime: 0`: a FAILED
 * list is asked for again on the next mount (the form reopened → a new try),
 * a loaded one is served from the cache to both consumers. */
export function useIndividualBookingOptions(enabled = true) {
  const { data, isError, refetch, isLoading } = useQuery<
    IndividualBookingOptionsResponse,
    Error
  >({
    queryKey: ["individual-booking-options"],
    queryFn: () => getIndividualBookingOptions(),
    enabled,
    staleTime: 0,
  });
  return { data, isError, isLoading, refetch };
}
```

- [ ] 7.6. Хук отправки — новый `frontend/web/app/hooks/useCreateMyIndividualBooking.ts`:

```ts
"use client";

import { useCallback, useState } from "react";
import { createMyIndividualBooking, ApiError } from "@memo/api-client";
import type {
  MyIndividualBookingCreate,
  MyIndividualBookingResponse,
} from "@memo/api-client";

export type IndividualBookingStatus = "idle" | "submitting" | "success" | "error";

/** Why the server refused — the form reacts to the reason (GH #761 §5). */
export type IndividualBookingErrorCode =
  | "TIME_INVALID"
  | "LOCATION_BUSY"
  | "DUPLICATE"
  | "SERVICE_UNAVAILABLE"
  | "LOCATION_UNAVAILABLE"
  | "MASTER_UNAVAILABLE"
  | "RATE_LIMITED"
  | "FAILED";

const MESSAGES: Record<IndividualBookingErrorCode, string> = {
  TIME_INVALID: "Это время уже недоступно. Выберите другое время.",
  LOCATION_BUSY: "Студия занята в это время. Выберите другое время или другую студию.",
  DUPLICATE: "Вы уже записаны на это время.",
  SERVICE_UNAVAILABLE: "Эта услуга больше недоступна для записи. Выберите другую.",
  LOCATION_UNAVAILABLE: "Эта студия временно не принимает запись. Выберите другую.",
  MASTER_UNAVAILABLE: "Запись временно недоступна. Позвоните нам, пожалуйста.",
  RATE_LIMITED: "Слишком много попыток. Попробуйте позже.",
  FAILED: "Не удалось создать запись. Попробуйте еще раз.",
};

function classify(err: unknown): IndividualBookingErrorCode {
  if (err instanceof ApiError) {
    if (err.status === 429) return "RATE_LIMITED";
    switch (err.code) {
      case "BOOKING_TIME_INVALID":
        return "TIME_INVALID";
      case "BOOKING_LOCATION_BUSY":
        return "LOCATION_BUSY";
      case "BOOKING_DUPLICATE":
        return "DUPLICATE";
      case "SERVICE_NOT_BOOKABLE":
        return "SERVICE_UNAVAILABLE";
      case "LOCATION_NOT_BOOKABLE":
        return "LOCATION_UNAVAILABLE";
      case "MASTER_UNAVAILABLE":
        return "MASTER_UNAVAILABLE";
    }
  }
  return "FAILED";
}

export interface IndividualBookingSubmission {
  status: IndividualBookingStatus;
  /** The refusal line for the individual-error block. */
  error: string | null;
  errorCode: IndividualBookingErrorCode | null;
  /** The 201 body once the booking succeeded. */
  response: MyIndividualBookingResponse | null;
  /** «Отправить еще раз» makes sense for a network failure only: every
   * coded refusal needs a changed field first. */
  canRetry: boolean;
  /** Resolves to the 201 body, or null on a refusal. */
  submit: (payload: MyIndividualBookingCreate) => Promise<MyIndividualBookingResponse | null>;
  /** Back to idle (the overlay reopens for a fresh attempt). */
  reset: () => void;
}

/** `POST /api/v1/my/client/individual-bookings` submission state (GH #761). */
export function useCreateMyIndividualBooking(): IndividualBookingSubmission {
  const [status, setStatus] = useState<IndividualBookingStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<IndividualBookingErrorCode | null>(null);
  const [response, setResponse] = useState<MyIndividualBookingResponse | null>(null);

  const submit = useCallback(
    async (payload: MyIndividualBookingCreate) => {
      setStatus("submitting");
      setError(null);
      setErrorCode(null);
      try {
        const created = await createMyIndividualBooking(payload);
        setResponse(created);
        setStatus("success");
        return created;
      } catch (err) {
        const code = classify(err);
        setError(MESSAGES[code]);
        setErrorCode(code);
        setStatus("error");
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setStatus("idle");
    setError(null);
    setErrorCode(null);
    setResponse(null);
  }, []);

  return { status, error, errorCode, response, canRetry: errorCode === "FAILED", submit, reset };
}
```

  Его тест — новый `frontend/web/app/hooks/__tests__/useCreateMyIndividualBooking.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Mock } from "vitest";

vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return { ApiError, createMyIndividualBooking: vi.fn() };
});

import { ApiError, createMyIndividualBooking } from "@memo/api-client";
import { useCreateMyIndividualBooking } from "../useCreateMyIndividualBooking";

const mockedCreate = createMyIndividualBooking as unknown as Mock;
const PAYLOAD = {
  service_id: "s1", location_id: "l1", start: "2030-01-15T12:00:00", comment: null,
};
const CREATED = {
  record_id: "r1", activity_id: "a1", service_id: "s1", location_id: "l1",
  start: "2030-01-15T12:00:00", duration_minutes: 120, price: 4500, comment: null,
};

async function refuse(err: unknown) {
  mockedCreate.mockRejectedValueOnce(err);
  const { result } = renderHook(() => useCreateMyIndividualBooking());
  await act(async () => {
    await result.current.submit(PAYLOAD);
  });
  return result.current;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useCreateMyIndividualBooking (GH #761)", () => {
  it.each([
    ["BOOKING_TIME_INVALID", 422, "TIME_INVALID", "Это время уже недоступно. Выберите другое время."],
    ["BOOKING_LOCATION_BUSY", 409, "LOCATION_BUSY", "Студия занята в это время. Выберите другое время или другую студию."],
    ["BOOKING_DUPLICATE", 409, "DUPLICATE", "Вы уже записаны на это время."],
    ["SERVICE_NOT_BOOKABLE", 422, "SERVICE_UNAVAILABLE", "Эта услуга больше недоступна для записи. Выберите другую."],
    ["LOCATION_NOT_BOOKABLE", 422, "LOCATION_UNAVAILABLE", "Эта студия временно не принимает запись. Выберите другую."],
    ["MASTER_UNAVAILABLE", 422, "MASTER_UNAVAILABLE", "Запись временно недоступна. Позвоните нам, пожалуйста."],
  ])("%s → its own text, no retry button", async (code, status, expectedCode, text) => {
    const state = await refuse(new ApiError(status, "server text", code));
    expect(state).toMatchObject({ status: "error", errorCode: expectedCode, error: text, canRetry: false });
  });

  it("429 → the rate-limit text, no retry button", async () => {
    const state = await refuse(new ApiError(429, "locked", "AUTH_LOCKED_OUT"));
    expect(state).toMatchObject({
      status: "error",
      errorCode: "RATE_LIMITED",
      error: "Слишком много попыток. Попробуйте позже.",
      canRetry: false,
    });
  });

  it("a network failure → the common text and the retry button", async () => {
    const state = await refuse(new TypeError("Failed to fetch"));
    expect(state).toMatchObject({
      status: "error",
      errorCode: "FAILED",
      error: "Не удалось создать запись. Попробуйте еще раз.",
      canRetry: true,
    });
  });

  it("an unmapped server code counts as a common failure", async () => {
    const state = await refuse(new ApiError(500, "boom", "INTERNAL_ERROR"));
    expect(state.errorCode).toBe("FAILED");
  });

  it("201 → the body, success, no error", async () => {
    mockedCreate.mockResolvedValueOnce(CREATED);
    const { result } = renderHook(() => useCreateMyIndividualBooking());
    let created: unknown;
    await act(async () => {
      created = await result.current.submit(PAYLOAD);
    });
    expect(created).toEqual(CREATED);
    expect(result.current).toMatchObject({ status: "success", error: null, errorCode: null });
  });

  it("reset returns to idle", async () => {
    mockedCreate.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useCreateMyIndividualBooking());
    await act(async () => {
      await result.current.submit(PAYLOAD);
    });
    act(() => result.current.reset());
    expect(result.current).toMatchObject({ status: "idle", error: null, errorCode: null });
  });
});
```

- [ ] 7.7. Список студий без строки «Все студии» — `frontend/web/app/ui/LocationPickerList.tsx`: в `LocationPickerListProps` свойство

```ts
  /** GH #761: hide the «Все локации» row — the individual booking form needs
   * exactly one studio. Default false: the home page picker keeps the row. */
  hideAllRow?: boolean;
```

  Блок строки «Все локации» (кнопка с `LOCATION_FILTER_LABEL_ALL`, строки 38–78) обёртка `{!hideAllRow && ( … )}`; параметр `hideAllRow = false` в сигнатуре компонента. Новый `frontend/web/app/ui/__tests__/LocationPickerList.test.tsx`:

```tsx
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LocationPickerList } from "../LocationPickerList";
import { LOCATION_FILTER_LABEL_ALL } from "../../lib/location-link";

const LOCATIONS = [
  { id: "l1", title: "Студия на Арбате" },
  { id: "l2", title: "Студия на Патриарших" },
];

describe("LocationPickerList — the «all» row (GH #761)", () => {
  it("default: the row is there and picks «no single studio»", () => {
    const onPick = vi.fn();
    render(
      <LocationPickerList
        locations={LOCATIONS}
        allSelected
        selectedLocation={null}
        onPick={onPick}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: LOCATION_FILTER_LABEL_ALL }));
    expect(onPick).toHaveBeenCalledWith(null);
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
  });

  it("hideAllRow: the row is gone, both studios remain", () => {
    render(
      <LocationPickerList
        locations={LOCATIONS}
        allSelected={false}
        selectedLocation="l1"
        onPick={vi.fn()}
        hideAllRow
      />,
    );
    expect(
      screen.queryByRole("button", { name: LOCATION_FILTER_LABEL_ALL }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Студия на/ })).toHaveLength(2);
  });
});
```

- [ ] 7.8. Минуты длительности в представлении расписания. `frontend/web/app/lib/model/view/schedule.ts`, в `ScheduleView` после `duration`:

```ts
  /** GH #761: the same duration in minutes — the individual booking form's
   * busy check reads the clock, not the label. */
  durationMinutes: number;
```

  `frontend/web/app/lib/mappers/to-schedule-vm.ts`, после `duration: formatDuration(raw.durationMinutes),`: `durationMinutes: raw.durationMinutes,`.
- [ ] 7.9. Заготовки представлений (урок #708: новое обязательное поле бьёт по заготовкам). `cd frontend/web && pnpm run type-check` — компилятор перечисляет заготовки типа `ScheduleView` без поля; каждой добавить `durationMinutes` (в `frontend/web/app/lib/mappers/__tests__/to-schedule-vm.test.ts` — в каждый ожидаемый объект, тем же числом, что у источника). Ожидаемые кандидаты по grep `priceFormatted`: `frontend/web/app/__tests__/page.test.tsx`, `frontend/web/app/__tests__/fixtures/cabinet.tsx`, `frontend/web/app/hooks/__tests__/useSchedule.test.tsx`, `frontend/web/app/ui/__tests__/BookingOverlay.test.tsx`, `frontend/web/app/ui/__tests__/ActivityDetail.test.tsx`, `frontend/web/app/__tests__/page.toCardProps.test.tsx`. Итог: type-check зелёный.
- [ ] 7.10. Прогоны: `cd frontend/web && pnpm exec vitest run app/lib/__tests__/business-time-clock.test.ts app/lib/__tests__/individual-booking.test.ts app/hooks/__tests__/useCreateMyIndividualBooking.test.ts app/ui/__tests__/LocationPickerList.test.tsx app/lib/mappers/__tests__/to-schedule-vm.test.ts app/hooks/__tests__/useSchedule.test.tsx` — зелёные; `cd frontend/web && pnpm run lint` — зелёный.
- [ ] 7.11. Коммит: `feat(761): сайт — варианты времени, подписи, хуки индивидуальной записи`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 7.4, тест занятости: дословное ожидание включало вариант `«10:30»` для 60-минутного события при занятом интервале `[11:00, 13:00)` — событие 10:30–11:30 строго пересекает занятость (спека, раздел 5: «строгое пересечение»; правила домена), вариант обязан быть исключён; ожидание начинается с `«13:00»` (примыкающий концом к занятости вариант остаётся доступным). Поведение функций не менялось.
- Шаг 7.9: компилятор назвал из кандидатов только `frontend/web/app/__tests__/page.toCardProps.test.tsx` (помимо ожидаемых объектов `to-schedule-vm.test.ts`); остальные пять файлов правки не требуют — заготовки в них выводятся типом, объявлены `Partial` или строятся настоящим маппером.
- Шаг 7.8: в `to-schedule-vm.test.ts` добавлен случай `passes durationMinutes through to the view model (GH #761)` — единственная прямая проверка проброса минут (DoD, п. 3).

### Dispatch:

1. Чистые функции (`business-time.ts`, `individual-booking.ts`) и их тесты — @frontend-coder — верификация: 2 новых тестовых файла зелёные.
2. Два хука и тест хука отправки — @frontend-coder — верификация: `useCreateMyIndividualBooking.test.ts` зелёный.
3. `LocationPickerList.hideAllRow`, `ScheduleView.durationMinutes`, добивка заготовок — @frontend-coder — верификация: шаги 7.9–7.10 зелёные.

### DoD

- Варианты начала, подпись длительности и строка цены закреплены тестами по таблицам спеки; «сейчас» — параметр.
- Каждый отказ сервера получает свой текст; кнопка повтора — только у сетевого сбоя.
- Главная по-прежнему показывает строку «Все локации»; представление расписания несёт минуты.

---

## Task 8: Сайт — форма в 3 шага: форма → вход → успех

### Classification: large

Переписанный компонент (~420 строк), его тестовый файл (~330 строк), подключение на главной, 2 удаления — 6 файлов; верификация юнит-тестами, типами и lint.

### Required Docs

- `docs/design-system.md` — словарь приложения: цвета, скругления, кнопки, оверлей (форма сохраняет нынешний вид полей).
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 5 — поля по порядку, правила, тексты, экран успеха; раздел «Деградация».
- `frontend/web/app/ui/BookingActivityOverlay.tsx` — образец шагов, входа и блоков отказа (после #759).

### Steps

- [ ] 8.1. Кнопка получает идентификатор — `frontend/web/app/ui/Button.tsx`: в `ButtonProps` свойство

```ts
  /** Test hook — lands on the native button as data-testid (GH #761). */
  testId?: string;
```

  в сигнатуре `testId,` и на элементе: `data-testid={testId}`.
- [ ] 8.2. `frontend/web/app/ui/BookingPrivateOverlay.tsx` переписывается целиком:

```tsx
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  MyIndividualBookingCreate,
  MyIndividualBookingResponse,
} from "@memo/api-client";
import { useClientSession, saveClientName } from "@/app/hooks/useClientSession";
import { useOtpLogin } from "@/app/hooks/useOtpLogin";
import { useToday } from "@/app/hooks/useToday";
import { useIndividualBookingOptions } from "@/app/hooks/useIndividualBookingOptions";
import { useCreateMyIndividualBooking } from "@/app/hooks/useCreateMyIndividualBooking";
import { businessDateKey, businessTimeKey } from "@/app/lib/business-time";
import { buildIndividualSlots, formatDuration } from "@/app/lib/individual-booking";
import { formatDate, formatPrice } from "@/app/lib/mappers/format";
import type { ScheduleView } from "@/app/lib/model/view/schedule";
import { AuthScreen } from "./AuthScreen";
import { Button } from "./Button";
import { ContactForm } from "./ContactForm";
import { LocationPickerList } from "./LocationPickerList";
import { Overlay } from "./Overlay";

const UNAVAILABLE_MESSAGE =
  "Индивидуальная запись временно недоступна. Позвоните нам, пожалуйста.";
const NO_SLOTS_MESSAGE = "На эту дату свободного времени нет. Выберите другую дату.";
const FIELD_REQUIRED = "Обязательное поле";
const INPUT_CLASS =
  "w-full rounded-lg border border-[#E0E0E1] px-3 py-2 text-sm text-[#1a1a1a] transition focus:border-[#004D56] focus:outline-none disabled:opacity-50";
const LABEL_CLASS = "block text-sm font-medium text-[#555555] mb-1";
const ERROR_CLASS = "text-xs text-[#C8503C] mt-1";

type Step = "form" | "auth" | "success";

export interface BookingPrivateOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  /** The date picked on the home calendar — the form's initial date. */
  preferredDate?: string;
  /** The studio picked on the home page; undefined = «Все студии». */
  preferredLocation?: string;
  /** GH #761: the studios of the home page dictionary — the same picker. */
  locations: { id: string; title: string; shortTitle?: string; hint?: string }[];
  /** GH #761: the loaded public schedule — the group activities the form
   * treats as busy time (private ones stay invisible to the site; the
   * server is the arbiter). */
  schedules: ScheduleView[];
}

export function BookingPrivateOverlay({
  isOpen,
  onClose,
  preferredDate,
  preferredLocation,
  locations,
  schedules,
}: BookingPrivateOverlayProps) {
  const today = useToday();
  const todayKey = today ? businessDateKey(today) : "";
  const {
    data: options,
    isError: optionsFailed,
    refetch: refetchOptions,
  } = useIndividualBookingOptions(isOpen);
  const session = useClientSession(isOpen);
  const otp = useOtpLogin();
  const submission = useCreateMyIndividualBooking();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<Step>("form");
  const [serviceId, setServiceId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [contactName, setContactName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [comment, setComment] = useState("");
  const [isFormValid, setIsFormValid] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // #759 name-autofill guard: a name typed by the client wins over the
  // session one once the session appears.
  const [nameTouched, setNameTouched] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<MyIndividualBookingCreate | null>(null);
  const [booked, setBooked] = useState<MyIndividualBookingResponse | null>(null);
  // «Now» of the studio clock — the slot list is recounted every minute.
  const [nowKey, setNowKey] = useState(() => businessTimeKey());
  // Synchronous re-entry guard: a second call before the answer is ignored,
  // whatever the (state-driven) button says — a double tap on a phone.
  const inFlight = useRef(false);

  // Full reset on every open — the form always starts empty.
  useEffect(() => {
    if (!isOpen) return;
    setStep("form");
    setServiceId("");
    setLocationId(preferredLocation ?? "");
    setDate(preferredDate && todayKey && preferredDate >= todayKey ? preferredDate : "");
    setTime("");
    setContactName("");
    setFormPhone("");
    setComment("");
    setIsFormValid(false);
    setSubmitted(false);
    setNameTouched(false);
    setPendingPayload(null);
    setBooked(null);
    setNowKey(businessTimeKey());
    otp.reset();
    submission.reset();
    // Same dependency list as the group form's reset effect (BookingActivityOverlay).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, preferredDate, preferredLocation]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setNowKey(businessTimeKey()), 60_000);
    return () => clearInterval(timer);
  }, [isOpen]);

  // The refusal's reason drives the form: a gone time is recounted, a gone
  // service re-reads the options, a closed studio re-reads the dictionary.
  const errorCode = submission.errorCode;
  useEffect(() => {
    if (errorCode === "TIME_INVALID") setNowKey(businessTimeKey());
    if (errorCode === "SERVICE_UNAVAILABLE") void refetchOptions();
    if (errorCode === "LOCATION_UNAVAILABLE") {
      void queryClient.invalidateQueries({ queryKey: ["locations"] });
    }
  }, [errorCode, refetchOptions, queryClient]);

  const schedule = options?.schedule;
  const service = options?.services.find((item) => item.service_id === serviceId);
  const authenticated = session.client !== null;
  const phoneValue = authenticated ? session.client.phone : formPhone;
  const contactNameValue =
    authenticated && !nameTouched && session.client.name !== null
      ? session.client.name
      : contactName;

  // Busy time = the group activities of the chosen studio on the chosen
  // date, out of the schedule the home page has already loaded.
  const busy = useMemo(
    () =>
      schedules
        .filter((item) => item.location.id === locationId && item.date === date)
        .map((item) => ({ start: `${item.date}T${item.time}`, duration: item.durationMinutes })),
    [schedules, locationId, date],
  );
  const slots = useMemo(
    () =>
      service && schedule && todayKey
        ? buildIndividualSlots({
            date,
            durationMinutes: service.duration_minutes,
            schedule,
            now: nowKey,
            busy,
          })
        : [],
    [service, schedule, todayKey, date, nowKey, busy],
  );

  const optionsUnavailable =
    optionsFailed || (options !== undefined && options.services.length === 0);
  const timeValid = time !== "" && slots.includes(time);
  // No start at all for the chosen service and day — the button is off
  // (spec §5); the same for a loading list, an unchecked session and a
  // request in flight. A missing service/studio/date/time does NOT switch
  // the button off: the click then shows «Обязательное поле» under the field
  // (spec §5 — «как у остальных обязательных полей»).
  const noSlots = service !== undefined && date !== "" && slots.length === 0;
  const canSubmit =
    isFormValid &&
    options !== undefined &&
    !noSlots &&
    session.status !== "checking" &&
    submission.status !== "submitting";

  /** Send (or re-send) the booking; 201 → the success screen. */
  const sendBooking = async (payload: MyIndividualBookingCreate) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const created = await submission.submit(payload);
      if (created) {
        setBooked(created);
        setStep("success");
      }
    } finally {
      inFlight.current = false;
    }
  };

  /** The name goes first (#759); its failure never blocks the booking. */
  const sendNameThenBooking = async (payload: MyIndividualBookingCreate) => {
    await saveClientName(contactNameValue, session);
    await sendBooking(payload);
  };

  const handleSubmit = () => {
    setSubmitted(true); // the «Обязательное поле» hints follow the attempt
    if (!canSubmit || !service || !locationId || !date || !timeValid) return;
    const payload: MyIndividualBookingCreate = {
      service_id: service.service_id,
      location_id: locationId,
      // The server's form of the start: a naive studio wall-clock string.
      start: `${date}T${time}:00`,
      comment: comment.trim() || null,
    };
    setPendingPayload(payload);
    if (authenticated) {
      void sendNameThenBooking(payload);
    } else {
      setStep("auth");
    }
  };

  /** Verified: the session exists now — the pending booking goes out. */
  const handleVerifyCode = async (code: string) => {
    const client = await otp.verify(phoneValue, code);
    if (!client) return; // the step shows its own error
    setStep("form");
    await session.refresh();
    if (pendingPayload) await sendNameThenBooking(pendingPayload);
  };

  /** The call check confirmed: the poll's response set the session cookie. */
  const handleCallConfirmed = () => {
    setStep("form");
    void (async () => {
      await session.refresh();
      if (pendingPayload) await sendNameThenBooking(pendingPayload);
    })();
  };

  const handleAuthBack = () => {
    setStep("form");
    otp.reset();
  };

  /** A retry re-sends the record only — the name is not sent twice. */
  const handleRetry = () => {
    if (pendingPayload && submission.status !== "submitting") {
      void sendBooking(pendingPayload);
    }
  };

  const studioTitle =
    locations.find((location) => location.id === locationId)?.title ?? "";

  if (step === "success" && booked && service) {
    const bookedStudio =
      locations.find((location) => location.id === booked.location_id)?.title ?? "";
    return (
      // Terminal screen (#697): no back arrow — the button, the swipe and
      // the menu all close the overlay.
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Вы записаны!"
        hideClose
        swipeToClose
      >
        <div
          data-testid="individual-success"
          className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4"
        >
          {/* Palette icon */}
          <div className="w-20 h-20 rounded-full bg-[#004D56] flex items-center justify-center mb-6">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-10 h-10 text-white"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"
              />
            </svg>
          </div>

          <div className="space-y-1 text-[#555555] mb-8">
            <p className="text-base">{service.title}</p>
            <p className="text-sm">
              {formatDate(booked.start.slice(0, 10))}, {booked.start.slice(11, 16)} ·{" "}
              {formatDuration(booked.duration_minutes)}
            </p>
            <p className="text-sm">{bookedStudio}</p>
            <p className="text-lg font-semibold text-[#1a1a1a] mt-2">
              Итого: {formatPrice(booked.price)}
            </p>
          </div>

          <Button variant="primary" size="lg" onClick={onClose}>
            Готово
          </Button>
        </div>
      </Overlay>
    );
  }

  if (step === "auth") {
    return (
      // The panel header carries the step (arrow = back to the form); the
      // AuthScreen renders embedded — without its own top bars (#697).
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        size="full"
        title="Подтвердите телефон"
        onBack={handleAuthBack}
        hideClose
        swipeToClose
      >
        <AuthScreen
          phone={phoneValue}
          otp={otp}
          onSmsVerify={handleVerifyCode}
          onCallConfirmed={handleCallConfirmed}
          onBack={handleAuthBack}
          embedded
        />
      </Overlay>
    );
  }

  return (
    // The private form is the first step — the panel arrow closes the
    // overlay (= back onto the page).
    <Overlay
      isOpen={isOpen}
      onClose={onClose}
      size="full"
      title="Индивидуальный мастер-класс"
      onBack={onClose}
      hideClose
      swipeToClose
    >
      {optionsUnavailable ? (
        <p
          data-testid="individual-unavailable"
          className="text-sm text-[#555555] text-center py-10"
        >
          {UNAVAILABLE_MESSAGE}
        </p>
      ) : (
        <>
          {/* The chosen service and studio as the form fills in */}
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-lg bg-[#004D56]/10 flex items-center justify-center flex-shrink-0">
              <svg
                className="w-8 h-8 text-[#004D56]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"
                />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-medium text-[#1a1a1a]">
                Индивидуальный мастер-класс
              </h3>
              <p className="text-sm text-[#555555]">В удобное для вас время</p>
              {studioTitle && <p className="text-sm text-[#555555]">{studioTitle}</p>}
            </div>
          </div>

          <div className="space-y-4 mb-6">
            <div>
              <label htmlFor="individual-service" className={LABEL_CLASS}>
                Услуга
              </label>
              <select
                id="individual-service"
                data-testid="individual-service"
                value={serviceId}
                disabled={!options}
                onChange={(e) => {
                  setServiceId(e.target.value);
                  setTime(""); // another duration — another start list
                }}
                className={INPUT_CLASS}
              >
                <option value="">{options ? "Выберите услугу" : "…"}</option>
                {options?.services.map((item) => (
                  <option key={item.service_id} value={item.service_id}>
                    {`${item.title} — ${formatDuration(item.duration_minutes)} — ${formatPrice(item.tariff.price)}`}
                  </option>
                ))}
              </select>
              {submitted && !serviceId && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <span className={LABEL_CLASS}>Студия</span>
              <div data-testid="individual-location-list">
                <LocationPickerList
                  locations={locations}
                  allSelected={false}
                  selectedLocation={locationId || null}
                  onPick={(id) => {
                    if (id) setLocationId(id);
                  }}
                  hideAllRow
                />
              </div>
              {submitted && !locationId && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <label htmlFor="individual-date" className={LABEL_CLASS}>
                Дата
              </label>
              <input
                id="individual-date"
                type="date"
                data-testid="individual-date"
                min={todayKey || undefined}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setTime("");
                }}
                className={`${INPUT_CLASS} ${submitted && !date ? "border-[#C8503C]" : ""}`}
              />
              {submitted && !date && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
            </div>

            <div>
              <label htmlFor="individual-time" className={LABEL_CLASS}>
                Время
              </label>
              <select
                id="individual-time"
                data-testid="individual-time"
                value={time}
                disabled={!service || slots.length === 0}
                onChange={(e) => setTime(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">{options ? "Выберите время" : "…"}</option>
                {slots.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
              {submitted && !timeValid && <p className={ERROR_CLASS}>{FIELD_REQUIRED}</p>}
              {service && date && slots.length === 0 && (
                <p data-testid="individual-no-slots" className="text-xs text-[#888888] mt-1">
                  {NO_SLOTS_MESSAGE}
                </p>
              )}
            </div>
          </div>

          {/* The price of the chosen service — the server's tariff price */}
          {service && (
            <div className="mb-6 text-lg font-semibold text-[#1a1a1a]" data-testid="individual-total">
              Итого: {formatPrice(service.tariff.price)}
            </div>
          )}

          {/* Contact form — the group booking's set of props (#759) */}
          <div className="mb-6">
            <ContactForm
              onValidityChange={setIsFormValid}
              submitted={submitted}
              name={contactNameValue}
              onNameChange={(value) => {
                setNameTouched(true);
                setContactName(value);
              }}
              phone={phoneValue}
              onPhoneChange={setFormPhone}
              phoneReadOnly={authenticated}
              phoneConfirmed={authenticated}
              comment={comment}
              onCommentChange={setComment}
            />
          </div>

          {/* Booking refusal: the line + a retry for a network failure */}
          {submission.error && (
            <div
              data-testid="individual-error"
              className="mb-4 rounded-lg border border-[#C8503C]/40 bg-[#C8503C]/5 px-4 py-3"
            >
              <p className="text-sm text-[#C8503C] mb-3">{submission.error}</p>
              {submission.canRetry && (
                <Button variant="outline" size="sm" onClick={handleRetry}>
                  Отправить еще раз
                </Button>
              )}
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="w-full"
            testId="individual-submit"
          >
            Записаться
          </Button>
        </>
      )}
    </Overlay>
  );
}

export default BookingPrivateOverlay;
```

  **Когда кнопка доступна.** Два предложения раздела 5 спеки сведены так: кнопка выключена, пока список загружается, сессия проверяется, запрос летит или на выбранную услугу и дату нет ни одного варианта (прямые требования спеки); незаполненные услуга, студия, дата или время кнопку не выключают — нажатие показывает под ними «Обязательное поле» (тоже прямое требование: «отправка без выбора студии показывает под полем "Обязательное поле" — как у остальных обязательных полей»). При буквальном «доступна, когда все обязательные поля заполнены» это предложение было бы невыполнимым.

- [ ] 8.3. Главная подключает форму по-новому — `frontend/web/app/HomeView.tsx`:
  - рядом с `locationOptions` второй мемо — все публичные студии без фильтра по ключу ссылки (запись от ключа не зависит): `const bookingLocationOptions = useMemo(() => locations.map(toLocationOption), [locations]);`
  - вызов компонента (строки 488–499): убрать `defaultMaterial`, добавить два свойства:

```tsx
        <BookingPrivateOverlay
          isOpen={bookingFromLastCard}
          onClose={() => setBookingFromLastCard(false)}
          preferredDate={
            selectedDate ? calendarDateKey(selectedDate) : undefined
          }
          preferredLocation={selectedLocation ?? undefined}
          locations={bookingLocationOptions}
          schedules={schedules}
        />
```

  - состояние `lastViewedMaterial` (строка 127), его запись в обработчике карточки (строка 303 с комментарием) — удалить: единственный потребитель ушёл.
- [ ] 8.4. Мёртвый код старой формы: удалить `frontend/web/app/lib/model/view/booking.ts` (`PrivateBookingView`, `createPrivateBookingView`) и `frontend/web/app/lib/mappers/to-booking-dto.ts` (`toPrivateBookingDTO` — импортёров нет). Проверка: `rg -n "PrivateBookingView|createPrivateBookingView|toPrivateBookingDTO|defaultMaterial|lastViewedMaterial|MATERIAL_OPTIONS" frontend/web/app --glob '!**/__tests__/**'` — 0 совпадений.
- [ ] 8.5. Новый `frontend/web/app/ui/__tests__/BookingPrivateOverlay.test.tsx` (красный до шага 8.2):

```tsx
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Mock } from "vitest";
import { BookingPrivateOverlay } from "../BookingPrivateOverlay";
import { LOCATION_FILTER_LABEL_ALL } from "../../lib/location-link";
import type { ScheduleView } from "../../lib/model/view/schedule";

vi.mock("@memo/api-client", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
    ) {
      super(message);
      this.name = "ApiError";
    }
  }
  return {
    ApiError,
    getMyClient: vi.fn(),
    updateMyClient: vi.fn(),
    requestOtpCode: vi.fn(),
    verifyOtpCode: vi.fn(),
    getIndividualBookingOptions: vi.fn(),
    createMyIndividualBooking: vi.fn(),
    getAuthMethods: vi.fn(),
    initiateCallAuth: vi.fn(),
    callAuthStatus: vi.fn(),
  };
});

import {
  getMyClient,
  updateMyClient,
  verifyOtpCode,
  getIndividualBookingOptions,
  createMyIndividualBooking,
  getAuthMethods,
  ApiError,
} from "@memo/api-client";
import { createQueryWrapper } from "../../__tests__/fixtures/cabinet";

const mocked = {
  getMyClient: getMyClient as unknown as Mock,
  updateMyClient: updateMyClient as unknown as Mock,
  verifyOtpCode: verifyOtpCode as unknown as Mock,
  options: getIndividualBookingOptions as unknown as Mock,
  create: createMyIndividualBooking as unknown as Mock,
  getAuthMethods: getAuthMethods as unknown as Mock,
};

const SCHEDULE = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
const OPTIONS = {
  services: [
    {
      service_id: "s1",
      title: "Керамика",
      duration_minutes: 120,
      tariff: { id: "t1", price: 4500 },
    },
  ],
  schedule: SCHEDULE,
};
const BOOKED = {
  record_id: "r1",
  activity_id: "a1",
  service_id: "s1",
  location_id: "loc1",
  start: "2030-01-15T12:00:00",
  duration_minutes: 120,
  price: 4500,
  comment: "Привет",
};
const LOCATIONS = [
  { id: "loc1", title: "Студия на Арбате" },
  { id: "loc2", title: "Студия на Патриарших" },
];
/** A day far from any real «now»: the slot list is never lead-cut. */
const DAY = "2030-01-15";
const PAYLOAD = {
  service_id: "s1",
  location_id: "loc1",
  start: `${DAY}T12:00:00`,
  comment: null,
};

type Props = ComponentProps<typeof BookingPrivateOverlay>;

function groupActivity(overrides: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: "act-1",
    serviceId: "svc-9",
    title: "Групповое занятие",
    tags: [],
    imageUrl: "",
    time: "12:00",
    duration: "2 ч",
    durationMinutes: 120,
    location: { id: "loc1", title: LOCATIONS[0].title },
    guestsCount: 3,
    material: "",
    size: "",
    priceMin: 0,
    priceMax: 0,
    masterName: "",
    date: DAY,
    priceFormatted: "",
    dateFormatted: "",
    tagColors: [],
    ...overrides,
  };
}

function renderOverlay(props: Partial<Props> = {}) {
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      <BookingPrivateOverlay isOpen onClose={vi.fn()} locations={LOCATIONS} schedules={[]} {...props} />
    </Wrapper>,
  );
}

/** Wait for the options list, then pick service, studio, date and time. */
async function fillBooking(time = "12:00") {
  await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
  fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
  fireEvent.click(
    within(screen.getByTestId("individual-location-list")).getByRole("button", {
      name: LOCATIONS[0].title,
    }),
  );
  fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });
  fireEvent.change(screen.getByTestId("individual-time"), { target: { value: time } });
}

async function submit() {
  await waitFor(() => expect(screen.getByTestId("individual-submit")).not.toBeDisabled());
  fireEvent.click(screen.getByTestId("individual-submit"));
}

function timeOptions(): string[] {
  return within(screen.getByTestId("individual-time"))
    .getAllByRole("option")
    .map((option) => (option as HTMLOptionElement).value);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: an authenticated session, the options loaded, the booking passes.
  mocked.getMyClient.mockResolvedValue({ phone: "+79991234567", name: "Иван" });
  mocked.updateMyClient.mockResolvedValue({ phone: "+79991234567", name: "Иван" });
  mocked.options.mockResolvedValue(OPTIONS);
  mocked.create.mockResolvedValue(BOOKED);
  mocked.getAuthMethods.mockResolvedValue([
    { id: "sms_otp", available: true },
    { id: "call", available: true },
  ]);
  mocked.verifyOtpCode.mockResolvedValue({ phone: "+79991234567", name: null });
});

describe("BookingPrivateOverlay — the wire (GH #761)", () => {
  it("the body is exactly {service_id, location_id, start, comment}", async () => {
    renderOverlay();
    await fillBooking();
    fireEvent.change(screen.getByPlaceholderText("Комментарий"), {
      target: { value: "  Привет  " },
    });
    await submit();

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    expect(mocked.create.mock.calls[0][0]).toEqual({ ...PAYLOAD, comment: "Привет" });
  });

  it("the name goes before the record", async () => {
    renderOverlay();
    await fillBooking();
    const order: string[] = [];
    mocked.updateMyClient.mockImplementationOnce(async () => {
      order.push("name");
      return { phone: "+79991234567", name: "Иван" };
    });
    mocked.create.mockImplementationOnce(async () => {
      order.push("record");
      return BOOKED;
    });
    await submit();

    await screen.findByTestId("individual-success");
    expect(order).toEqual(["name", "record"]);
  });

  it("a failed name save does not block the booking", async () => {
    renderOverlay();
    await fillBooking();
    mocked.updateMyClient.mockRejectedValueOnce(new Error("put failed"));
    await submit();

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });

  it("the success screen: service, date and time, duration, studio, total", async () => {
    renderOverlay();
    await fillBooking();
    await submit();

    const success = await screen.findByTestId("individual-success");
    expect(screen.getByText("Вы записаны!")).toBeInTheDocument();
    expect(success).toHaveTextContent("Керамика");
    expect(success).toHaveTextContent("15 января, 12:00 · 2 часа");
    expect(success).toHaveTextContent(LOCATIONS[0].title);
    expect(success).toHaveTextContent("Итого: 4 500 ₽");
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
  });
});

describe("BookingPrivateOverlay — the session (GH #761)", () => {
  it("an authenticated client: no login step, name and phone prefilled, the check", async () => {
    renderOverlay();
    await fillBooking();
    await submit();

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(screen.queryByTestId("auth-method-picker")).not.toBeInTheDocument();
  });

  it("the prefilled contact block: session name, read-only phone, «confirmed» check", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByLabelText("Имя")).toHaveValue("Иван"));
    const phone = screen.getByLabelText("Телефон");
    expect(phone).toHaveAttribute("readonly");
    expect(screen.getByTestId("phone-confirmed")).toHaveAttribute(
      "aria-label",
      "Номер подтверждён",
    );
  });

  it("an anonymous visitor: the login step opens, and the booking goes after the code", async () => {
    mocked.getMyClient.mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    renderOverlay();
    await fillBooking();
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Максим" } });
    fireEvent.change(screen.getByLabelText("Телефон"), { target: { value: "+79995557701" } });
    await submit();

    // The login step, embedded in the form.
    fireEvent.click(await screen.findByRole("button", { name: /Код по SMS/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Отправить код/i }));
    fireEvent.change(await screen.findByTestId("otp-code-input"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: /Подтвердить/i }));

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });
});

describe("BookingPrivateOverlay — the start list (GH #761)", () => {
  it("a group activity of the studio removes its time; touching starts stay", async () => {
    renderOverlay({ schedules: [groupActivity()] }); // 12:00–14:00
    await fillBooking("10:30");

    const options = timeOptions();
    expect(options.slice(0, 2)).toEqual(["10:30", "13:00"]);
    expect(options).not.toContain("12:00");
    expect(options).not.toContain("13:30");
  });

  it("a group activity of another studio does not count", async () => {
    renderOverlay({
      schedules: [groupActivity({ location: { id: "loc2", title: LOCATIONS[1].title } })],
    });
    await fillBooking();

    expect(timeOptions()).toContain("12:00");
  });

  it("no option at all — the line under the field and a disabled button", async () => {
    renderOverlay({ schedules: [groupActivity({ time: "10:30", durationMinutes: 630 })] });
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
    fireEvent.click(
      within(screen.getByTestId("individual-location-list")).getByRole("button", {
        name: LOCATIONS[0].title,
      }),
    );
    fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });

    expect(screen.getByTestId("individual-no-slots")).toHaveTextContent(
      "На эту дату свободного времени нет. Выберите другую дату.",
    );
    expect(screen.getByTestId("individual-time")).toBeDisabled();
    expect(screen.getByTestId("individual-submit")).toBeDisabled();
  });
});

describe("BookingPrivateOverlay — the fields (GH #761)", () => {
  it("the order: Услуга, Студия, Дата, Время, then the contact fields and the button", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());

    const sequence = [
      screen.getByTestId("individual-service"),
      screen.getByTestId("individual-location-list"),
      screen.getByTestId("individual-date"),
      screen.getByTestId("individual-time"),
      screen.getByLabelText("Имя"),
      screen.getByLabelText("Телефон"),
      screen.getByPlaceholderText("Комментарий"),
      screen.getByTestId("individual-submit"),
    ];
    for (let i = 1; i < sequence.length; i += 1) {
      // DOCUMENT_POSITION_FOLLOWING: the next element comes after the previous one.
      expect(
        sequence[i - 1].compareDocumentPosition(sequence[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("the studio field has no «Все локации» row and is required", async () => {
    renderOverlay();
    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    fireEvent.change(screen.getByTestId("individual-service"), { target: { value: "s1" } });
    fireEvent.change(screen.getByTestId("individual-date"), { target: { value: DAY } });
    fireEvent.change(screen.getByTestId("individual-time"), { target: { value: "12:00" } });
    expect(
      within(screen.getByTestId("individual-location-list")).queryByRole("button", {
        name: LOCATION_FILTER_LABEL_ALL,
      }),
    ).not.toBeInTheDocument();

    expect(screen.getByTestId("individual-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("individual-submit"));
    expect(screen.getAllByText("Обязательное поле")).toHaveLength(1);
  });

  it("the studio picked on the home page is preselected — its title is the form's third line", async () => {
    renderOverlay({ preferredLocation: "loc2" });

    // Twice: the picker row and the summary line under the form title.
    expect(await screen.findAllByText(LOCATIONS[1].title)).toHaveLength(2);
  });

  it("a date from the home calendar earlier than today is not prefilled", async () => {
    renderOverlay({ preferredDate: "2001-01-01" });

    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    expect(screen.getByTestId("individual-date")).toHaveValue("");
  });
});

describe("BookingPrivateOverlay — refusals and states (GH #761)", () => {
  it("a double tap sends one request", async () => {
    renderOverlay();
    await fillBooking();
    let release!: (value: typeof BOOKED) => void;
    mocked.create.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await submit();
    fireEvent.click(screen.getByTestId("individual-submit"));
    fireEvent.click(screen.getByTestId("individual-submit"));

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    release(BOOKED);
    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["BOOKING_TIME_INVALID", 422, "Это время уже недоступно. Выберите другое время."],
    ["BOOKING_LOCATION_BUSY", 409, "Студия занята в это время. Выберите другое время или другую студию."],
    ["BOOKING_DUPLICATE", 409, "Вы уже записаны на это время."],
    ["MASTER_UNAVAILABLE", 422, "Запись временно недоступна. Позвоните нам, пожалуйста."],
    ["AUTH_LOCKED_OUT", 429, "Слишком много попыток. Попробуйте позже."],
  ])("%s → its line, no retry button, the form keeps its values", async (code, status, text) => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new ApiError(status, "server text", code));
    await submit();

    expect(await screen.findByTestId("individual-error")).toHaveTextContent(text);
    expect(
      screen.queryByRole("button", { name: "Отправить еще раз" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("individual-service")).toHaveValue("s1");
    expect(screen.getByTestId("individual-date")).toHaveValue(DAY);
  });

  it("a gone service re-reads the options", async () => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new ApiError(422, "gone", "SERVICE_NOT_BOOKABLE"));
    const before = mocked.options.mock.calls.length;
    await submit();

    await waitFor(() => expect(mocked.options.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findByTestId("individual-error")).toHaveTextContent(
      "Эта услуга больше недоступна для записи. Выберите другую.",
    );
  });

  it("a network failure — the common line; the retry sends the record only", async () => {
    renderOverlay();
    await fillBooking();
    mocked.create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await submit();
    await screen.findByTestId("individual-error");

    fireEvent.click(screen.getByRole("button", { name: "Отправить еще раз" }));

    expect(await screen.findByTestId("individual-success")).toBeInTheDocument();
    expect(mocked.create).toHaveBeenCalledTimes(2);
    expect(mocked.updateMyClient).toHaveBeenCalledTimes(1);
  });

  it("while the list loads — empty and disabled selects, the button is off", async () => {
    mocked.options.mockReturnValueOnce(new Promise(() => {}));
    renderOverlay();

    const service = screen.getByTestId("individual-service");
    expect(service).toBeDisabled();
    expect(within(service).getAllByRole("option")).toHaveLength(1);
    expect(screen.getByTestId("individual-time")).toBeDisabled();
    expect(screen.getByTestId("individual-submit")).toBeDisabled();
  });

  it("a failed list — the «temporarily unavailable» line instead of the fields", async () => {
    mocked.options.mockRejectedValueOnce(new ApiError(500, "down", "INTERNAL_ERROR"));
    renderOverlay();

    expect(await screen.findByTestId("individual-unavailable")).toHaveTextContent(
      "Индивидуальная запись временно недоступна. Позвоните нам, пожалуйста.",
    );
    expect(screen.queryByTestId("individual-service")).not.toBeInTheDocument();
  });

  it("an empty list — the same line", async () => {
    mocked.options.mockResolvedValueOnce({ services: [], schedule: SCHEDULE });
    renderOverlay();

    expect(await screen.findByTestId("individual-unavailable")).toBeInTheDocument();
  });

  it("reopening starts with empty fields", async () => {
    const { rerender } = renderOverlay();
    await fillBooking();
    await submit();
    await screen.findByTestId("individual-success");

    const Wrapper = createQueryWrapper();
    const closed = (
      <Wrapper>
        <BookingPrivateOverlay
          isOpen={false}
          onClose={vi.fn()}
          locations={LOCATIONS}
          schedules={[]}
        />
      </Wrapper>
    );
    rerender(closed);
    rerender(
      <Wrapper>
        <BookingPrivateOverlay
          isOpen
          onClose={vi.fn()}
          locations={LOCATIONS}
          schedules={[]}
        />
      </Wrapper>,
    );

    await waitFor(() => expect(screen.getByTestId("individual-service")).not.toBeDisabled());
    expect(screen.getByTestId("individual-service")).toHaveValue("");
    expect(screen.getByTestId("individual-date")).toHaveValue("");
    expect(screen.getByTestId("individual-time")).toHaveValue("");
    expect(screen.queryByTestId("individual-success")).not.toBeInTheDocument();
  });
});
```

- [ ] 8.6. Прогон формы: `cd frontend/web && pnpm exec vitest run app/ui/__tests__/BookingPrivateOverlay.test.tsx app/ui/__tests__/BookingOverlay.test.tsx app/__tests__/page.test.tsx` — зелёные.
- [ ] 8.7. Типы и стиль: `cd frontend/web && pnpm run type-check` и `pnpm run lint` — зелёные.
- [ ] 8.8. Коммит: `feat(761): сайт — форма индивидуальной записи в 3 шага: форма, вход, успех`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Порядок подзадач: тестовый файл (пункт 2 раскладки) писался ПЕРВЫМ, до переписанного компонента (пункт 1), — иначе у шага 8.2 нет красной фазы («красный до шага 8.2» — заметка самого шага 8.5). RED зафиксирован: 26 падений / 0 проходов на старом компоненте, 6 ошибок типов (`locations`, `schedules`).
- Шаг 8.2: дословная цепочка `session.client…` не сужает тип через псевдоним `authenticated` (TS18047 ×3) — поднята локальная `const client = session.client;` (та же семантика).
- Шаг 8.5, тест-файл — пять дефектов дословного блока; правки только в подготовке и ожиданиях, сценарии без изменений (блок выше оставлен как в плане):
  - в `beforeEach` не был выставлен `requestOtpCode` — добавлен `requestOtpCode.mockResolvedValue({})` (идиома соседнего `BookingOverlay.test.tsx`);
  - код из СМС «1234» → «123456» (`OtpStep` ждёт 6 цифр и держит «Подтвердить» выключенным);
  - ожидание вариантов при занятости `[12:00, 14:00)` и 120-минутной услуге: `["14:00", "14:30"]` вместо `["10:30", "13:00"]` (строгое пересечение; примыкающее начало остаётся) и срез `slice(1, 3)` — первый вариант списка всегда пустой заголовок;
  - тест «студия обязательна»: дословно требовал одновременно выключенную кнопку и подсказку после клика — в jsdom клик по выключенной кнопке подавляется. Спека (раздел 5: «отправка без выбора студии показывает под полем „Обязательное поле“ — как у остальных обязательных полей») и комментарий шага 8.2 решают: незаполненное обязательное поле кнопку НЕ выключает — строка `toBeDisabled()` удалена, клик и подсказка остались.
- Шаг 8.6: сверх трёх файлов один раз прогнан весь юнит-сьют сайта — 854/854 (226 с), ничего вне трёх файлов не пострадало.
- 08.12.2026, перед мержем PR #786 (решение владельца): кнопка экрана успеха — «Закрыть», не «Готово» — единое имя с групповой формой (#780); спека — рев. 4. В блоках кода выше (шаги 8.1 и 8.5) остался текст «Готово» как писался; в коде правка коммитом `03319bb2` — компонент (`Закрыть`) и тест-файл (`getByRole("button", { name: "Закрыть" })`). E2E-спеки кнопку по тексту не знают — экран успеха держат по `data-testid="individual-success"`.

### Dispatch:

1. Свойство `testId` у кнопки и переписанный компонент формы — @frontend-coder — верификация: `cd frontend/web && pnpm run type-check` зелёный.
2. Тестовый файл формы (провод, сессия, список времени, поля, отказы и состояния) — @tester — верификация: `app/ui/__tests__/BookingPrivateOverlay.test.tsx` зелёный после шага 1.
3. Подключение на главной и удаление мёртвого кода — @frontend-coder — верификация: grep шага 8.4 — 0 совпадений; `app/__tests__/page.test.tsx` зелёный.
4. lint и типы сайта — @tester — верификация: шаг 8.7 зелёный.

### DoD

- E2E-тесты сценариев 1–5 проходят (RED-GREEN-REFACTOR): красная фаза — Task 6, шаг 6.4; эту задачу они встречают красными, зелёными их делает Task 9 (шаг 9.4) после рефакторинга шага 8.4.
- Юнит-тесты формы зелёные: тело запроса в точности `{service_id, location_id, start, comment}`; имя раньше записи; отказ имени не блокирует; вошедший — без шага входа с подстановкой и галочкой; не вошёл — шаг входа и запрос после подтверждения; варианты времени без времени групповых занятий; пустые варианты — строка и выключенная кнопка; двойное нажатие — один запрос; каждый код отказа — свой текст; сетевой сбой — кнопка повтора шлёт только запись; экран успеха; загрузка списка, пустой список и отказ списка; повторное открытие — пустые поля.
- На главной не осталось вписанной цены формы, списка материалов и модели старой формы.

---

## Task 9: Сайт — цена карточки из индивидуальных тарифов; сценарии 1–5 зелёные

### Classification: standard

3 рабочих файла с тестами главной, затем зелёный прогон сквозных сценариев на стенде и полный прогон юнит-тестов сайта.

### Required Docs

- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 5 — абзац «Карточка на главной»; `## User Scenarios` (сценарии 1–5).
- `docs/design-system.md` — карточка главной: заголовок, описание, строка цены.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел «Риски и допущения» — цена карточки зависит от публичного списка.

### Steps

- [ ] 9.1. Карточка принимает готовую строку цены — `frontend/web/app/ui/MKCard.tsx`. В `MKCardProps` после `price`:

```ts
  /** GH #761: a ready-made price line for the custom variant («8 200 ₽» /
   * «от 3 000 ₽») — the home card shows the lowest individual tariff price
   * of the public options; when set it replaces `price`. */
  priceLabel?: string;
```

  В деструктуризации параметров компонента добавить `priceLabel`; в варианте `custom` строку цены (сегодня `{price !== undefined && (…)}`) заменить на:

```tsx
        {priceLabel !== undefined ? (
          <p className="text-base font-bold text-[#1a1a1a] mt-3" data-testid="custom-price">
            {priceLabel}
          </p>
        ) : (
          price !== undefined && (
            <p className="text-base font-bold text-[#1a1a1a] mt-3">
              {price.toLocaleString("ru-RU")} ₽
            </p>
          )
        )}
```

- [ ] 9.2. Главная — `frontend/web/app/HomeView.tsx`: среди хуков данных `const { data: individualOptions } = useIndividualBookingOptions(!fallback);`; мемо `lastCard` (строки 259–268) вместо вписанной цены:

```tsx
  const lastCard = useMemo(
    () =>
      ({
        id: "custom-booking",
        variant: "custom" as const,
        title: "Индивидуальный мастер-класс",
        description: "В удобное для вас время. Материал — на ваш выбор.",
        // GH #761: the lowest individual tariff price; undefined until the
        // public options arrive (or on their failure) — then no price line.
        priceLabel: individualPriceLabel(individualOptions),
      }) as MKCardProps & { id: string },
    [individualOptions],
  );
```

  Импорты: `useIndividualBookingOptions` (`@/app/hooks/useIndividualBookingOptions`), `individualPriceLabel` (`@/app/lib/individual-booking`).
- [ ] 9.3. Тесты главной — `frontend/web/app/__tests__/page.test.tsx`. Хук списка подменяется той же формой, что `useLocations` в этом файле: в hoisted-объект `mocks` — `useIndividualBookingOptions: vi.fn()`, рядом с остальными — `vi.mock("../hooks/useIndividualBookingOptions", () => ({ useIndividualBookingOptions: mocks.useIndividualBookingOptions }));`; в `beforeEach` — значение по умолчанию:

```ts
    mocks.useIndividualBookingOptions.mockReturnValue({
      data: undefined,
      isError: false,
      isLoading: false,
      refetch: vi.fn(),
    });
```

  Новый блок внутри `describe("Home (HomeView)")`:

```ts
  describe("the individual card price (GH #761)", () => {
    const schedule = { work_start: "10:30", work_end: "21:00", slot_minutes: 30, lead_minutes: 120 };
    const service = (price: number) => ({
      service_id: `s-${price}`,
      title: "Услуга",
      duration_minutes: 120,
      tariff: { id: `t-${price}`, price },
    });
    const withOptions = (services: ReturnType<typeof service>[]) =>
      mocks.useIndividualBookingOptions.mockReturnValue({
        data: { services, schedule },
        isError: false,
        isLoading: false,
        refetch: vi.fn(),
      });

    it("no price line until the options arrive, or when they fail", () => {
      renderHome();
      expect(screen.getByText("Индивидуальный мастер-класс")).toBeInTheDocument();
      expect(screen.queryByTestId("custom-price")).not.toBeInTheDocument();
    });

    it("equal individual tariffs — one price without «от»", () => {
      withOptions([service(8200), service(8200)]);
      renderHome();
      expect(screen.getByTestId("custom-price")).toHaveTextContent("8 200 ₽");
    });

    it("different individual tariffs — «от» and the lowest", () => {
      withOptions([service(5500), service(3000)]);
      renderHome();
      expect(screen.getByTestId("custom-price")).toHaveTextContent("от 3 000 ₽");
    });
  });
```

  Карточка «Индивидуальный мастер-класс» показывается каруселью при меньше чем 3 занятиях; если заготовка `mockSchedules` этого файла даёт 3 и более — в трёх проверках блока перед `renderHome()` поставить `mocks.useSchedule.mockReturnValue({ schedules: mockSchedules.slice(0, 2), getByDate: mocks.getByDate, isLoading: false, error: null });`.
- [ ] 9.4. Зелёный прогон сценариев на стенде (≈ 8–12 минут с запуском стека): `cd frontend/web && bash scripts/test-e2e.sh e2e/individual-booking.spec.ts e2e/client-name-booking.spec.ts e2e/individual-tariff-group.spec.ts` — всё зелёное: 5 сценариев записи, 3 сценария #759, шаги S1–S5 групповой формы (S5 открывает приватную форму: панель `overlay-panel` и поле имени на месте).
- [ ] 9.5. Юнит-тесты сайта целиком: `cd frontend/web && pnpm exec vitest run app/__tests__/page.test.tsx app/ui/__tests__/MKCard.test.tsx app/ui/__tests__/MKCarousel.test.tsx` — зелёные (`MKCard.test.tsx` без правок: карточка получает готовые значения); затем полный прогон `scripts/with-test-lock.sh bash -c 'cd frontend/web && pnpm run test'` — зелёный.
- [ ] 9.6. Коммит: `feat(761): сайт — цена карточки из индивидуальных тарифов`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Шаг 9.3: защитная подмена `mocks.useSchedule.mockReturnValue(...slice(0, 2)...)` из дословного блока не нужна и опущена — карточка заказа монтируется и с тремя `mockSchedules` (`MKCarousel`: `regularSlots = lastCard ? 2 : 3`); спецификаторы импортов `@/app/...` заменены на относительные — как в самом файле.
- Шаг 9.4, дословный `individual-booking.spec.ts` — три дефекта, найденных первым зелёным прогоном (отдельный коммит `test(761): сквозные сценарии — заголовок успеха в панели оверлея, контроль 14:00 у 150-минутной услуги, формат даты SQLite`): заголовок «Вы записаны!» рендерится в шапке панели оверлея (`Overlay`), а не внутри блока успеха — проверка перенесена на `[data-testid="overlay-panel"]`; положительный контроль US-3 `«10:30»` невозможен для услуги № 1 («Акварель», 150 минут: 10:30 + 150 минут пересекает подсованную группу 12:00–14:00) — заменён на `«14:00»`; запрос счётчика к SQLite: время хранится как `2026-05-19 17:00:00` (с пробелом), шаблон `start LIKE '<день>T%'` заменён на `'<день> %'`. Сценарии и остальные проверки без изменений.
- Шаг 9.4, стенд: прогоны 2–3 дали два флейка среды без продуктовой причины (`socket hang up` на входе сотрудника в подготовке; таймаут 15 с `waitForResponse` посреди СМС-цепочки) — прогон 4 на тихом боксе: 13/13 без повторов. Дефект харнесса (вне задачи, кандидат в последующие работы): очистка мёртвых аренд падает на `scripts/lib/shard-helpers.sh:1195: ROOT: unbound variable` при запуске из `frontend/web/scripts/test-e2e.sh` (там определён `ROOT_DIR`, не `ROOT`); обход — `export ROOT=<корень репозитория>`.

### Dispatch:

1. `MKCard.priceLabel`, цена карточки на главной, тесты главной — @frontend-coder — верификация: шаг 9.5 (целевые файлы) и `pnpm run type-check` зелёные.
2. Сквозной прогон сценариев 1–5 и соседних спек — @tester — верификация: шаг 9.4 зелёный.
3. Полный прогон юнит-тестов сайта — @tester — верификация: шаг 9.5 зелёный.

### DoD

- E2E-тесты сценариев 1–5 проходят (RED-GREEN-REFACTOR) — шаг 9.4; красная фаза зафиксирована в Task 6.
- Цена карточки — наименьшая цена индивидуальных тарифов: «8 200 ₽» при равных, «от 3 000 ₽» при разных, без строки пока список не загружен или не получен; описание карточки прежнее.
- Существующая спека групповой формы и визуальные базлайны сайта без изменений (базлайны сняты с карточек занятий и групповой панели, не с карточки заказа).

---

## Task 10: Админка — значок «Записался онлайн» и сценарий 6

### Classification: standard

Новый компонент, 2 рабочих файла, тест окна занятия, добивка `source` в заготовках админки (около 20 тестовых файлов) и новая сквозная проверка; верификация юнит-тестами, типами и одной спекой админки.

### Required Docs

- `docs/design-system.md` — подраздел «Online-booking Icon (GH #761)» и соглашение «Status Icons — Inline SVG Convention».
- `docs/domain-rules/records.md` — пункт «Record.source is creation-only provenance (GH #761)»: кто читает признак.
- `docs/specs/2026-12-07-web-private-booking-761-design.md`, раздел 4 (значок) и `## User Scenarios` (сценарий 6).
- Скилл `vitest-playwright-patterns` — юнит-тесты и сквозные тесты админки.

### Steps

- [ ] 10.1. Новый `frontend/admin/app/components/shared/icons/OnlineBookingIcon.tsx`:

```tsx
'use client';

import React from 'react';

/**
 * «Записался онлайн» — an attribute marker of a record created through the
 * site (GH #761), NOT a status. Rendered in the activity modal's tab strip
 * right after the client name, only for records with `source === "site"`.
 *
 * Accessibility (docs/design-system.md, «Online-booking Icon»): the wrapper
 * is the accessible image carrying the single name; the SVG figure is
 * hidden from the accessibility tree and holds the `title` tooltip — no
 * double announcement. Color inherits the row (currentColor), no new token.
 */
export function OnlineBookingIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Записался онлайн"
      data-testid="icon-online-booking"
      className={`inline-flex shrink-0 align-text-bottom ${className}`}
    >
      <svg
        className="w-full h-full"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <title>Записался онлайн</title>
        <circle cx="12" cy="12" r="10" />
        <path d="M2 12h20" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </svg>
    </span>
  );
}
```

- [ ] 10.2. Красный юнит-тест — `frontend/admin/__tests__/ActivityDetailsModal.test.tsx`, новый блок после блока `#140 US-2`:

```tsx
// ─── GH #761 US-6: the «Записался онлайн» marker on site records ────────────

describe('ActivityDetailsModal — online-booking icon (GH #761 US-6)', () => {
  it('shows the icon on a site record tab and not on a staff record tab', () => {
    stubClientsById({
      c1: { data: mockClient },
      c2: { data: { ...mockClient, id: 'c2', name: 'Борис Петров' } },
    });
    stubActivityRecords([
      { ...mockRecord, id: 'r1', source: 'site' },
      { ...mockRecord, id: 'r2', client_id: 'c2', source: 'staff' },
    ]);

    render(
      <ActivityDetailsModal isOpen={true} onClose={vi.fn()} activity={mockActivity} mode="edit" />,
    );

    const siteTab = screen.getByTestId('tab-client-r1');
    const icon = within(siteTab).getByTestId('icon-online-booking');
    expect(icon).toHaveAttribute('aria-label', 'Записался онлайн');
    expect(siteTab.textContent).toContain('Анна Иванова');
    expect(
      within(screen.getByTestId('tab-client-r2')).queryByTestId('icon-online-booking'),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('tab-client-r2').textContent).toContain('Борис Петров');
  });
});
```

- [ ] 10.3. Реализация. `frontend/admin/app/components/modal/ActivityDetailsModal/ClientLabelById.tsx` — свойство `trailing` (узел сразу после имени, в строке имени):

```tsx
export function ClientLabelById({
  clientId,
  trailing,
}: {
  clientId: string | undefined;
  /** GH #761: a marker right after the client name (the «Записался онлайн»
   * icon) — rendered only on the resolved label. */
  trailing?: React.ReactNode;
}) {
```

  В разрешённой ветке (клиент найден) разметка имени:

```tsx
    <div className="flex flex-col min-w-0">
      <span className="flex items-center gap-1 min-w-0">
        <span className="truncate">{name || phone || 'Дорогой гость'}</span>
        {trailing}
      </span>
      {phone && <span className="text-xs text-ink-light truncate">{phone}</span>}
    </div>
```

  Ветки «Без контакта» и «…» не меняются. `frontend/admin/app/components/modal/ActivityDetailsModal/ActivityDetailsModal.tsx`: импорт `import { OnlineBookingIcon } from '@/app/components/shared/icons/OnlineBookingIcon';` и в `clientTabs`:

```tsx
            <ClientLabelById
              clientId={record.client_id ?? undefined}
              // GH #761: the «Записался онлайн» marker right after the name —
              // only records created through the site carry `source === "site"`.
              trailing={record.source === "site" ? <OnlineBookingIcon /> : undefined}
            />
```

- [ ] 10.4. Заготовки записей админки (урок #708: новое обязательное поле ответа бьёт по заготовкам). `cd frontend/admin && pnpm run type-check` — компилятор перечисляет каждую заготовку типа `RecordResponse`/`RecordView` без `source`; каждой добавить `source: 'staff'`. Центральные: `frontend/admin/__tests__/helpers/mockData.ts` (`mockRecord`) и `frontend/admin/__tests__/helpers/clientRecordTabSetup.ts` (`mockRecord`). Остальные кандидаты по grep `custom_price`: `ActivityDetailsModal.test.tsx`, `ClientQuickCard.test.tsx`, `ClientsIntegration.test.tsx`, `ClientTab.integration.test.tsx`, `ClientRecordTab.*.test.tsx` (4 файла), `RecordVisitsTable.test.tsx`, `RecordsTable.test.tsx`, `RecordsContext.test.tsx`, `recordsColumns.test.tsx`, `recordsTimeParity.test.ts`, `useDeleteRecord.test.ts`, `useReactQueryHooks.test.tsx`, `useRecordData.test.tsx`, `useRecordMutations.test.ts`, `recordCacheSync.test.ts`. Итог: type-check зелёный.
- [ ] 10.5. Юнит-прогон: `cd frontend/admin && pnpm exec vitest run __tests__/ActivityDetailsModal.test.tsx __tests__/ClientLabelById.test.tsx` — зелёный (проверка шага 10.2 стала зелёной); затем `cd frontend/admin && pnpm run lint` — зелёный.
- [ ] 10.6. Красная сквозная проверка — `frontend/admin/e2e/activity-details-modal.spec.ts`, в конец `test.describe('ActivityDetailsModal — Real User Scenarios')`:

```ts
  test('20. US-6 (GH #761): the «Записался онлайн» icon — on a site record, absent on a staff record', async ({
    page,
    request,
  }) => {
    const seeded: Awaited<ReturnType<typeof createTestClient>>[] = [];
    let activity: any = null;
    const records: any[] = [];
    try {
      const online = await createTestClient(request, { name: 'us6-online' });
      const staff = await createTestClient(request, { name: 'us6-staff' });
      seeded.push(online, staff);
      activity = await createTestActivity(request);
      const siteRecord = await createTestRecord(request, activity.id, online.id);
      const staffRecord = await createTestRecord(request, activity.id, staff.id);
      records.push(siteRecord, staffRecord);
      // Provenance is not a wire field (records.md): the staff API has no way
      // to set it — the site marker is planted by a direct update.
      queryDB(`UPDATE records SET source = 'site' WHERE id = '${siteRecord.id}'`);

      await page.goto(`/schedule?date=${SEED_WEEK_MONDAY}`);
      await page.waitForSelector('[data-testid^="activity-"]', { timeout: 15_000 });
      await openModal(page, { recordId: siteRecord.id });

      const siteTab = page.locator(`[data-testid="tab-client-${siteRecord.id}"]`);
      await expect(siteTab).toBeVisible({ timeout: 15_000 });
      await expect(siteTab).toContainText('us6-online');
      const icon = siteTab.locator('[data-testid="icon-online-booking"]');
      await expect(icon).toHaveCount(1);
      await expect(icon).toHaveAttribute('aria-label', 'Записался онлайн');

      const staffTab = page.locator(`[data-testid="tab-client-${staffRecord.id}"]`);
      await expect(staffTab).toContainText('us6-staff');
      await expect(staffTab.locator('[data-testid="icon-online-booking"]')).toHaveCount(0);
    } finally {
      for (const record of records) await cleanupRecord(request, record.id);
      if (activity) await cleanup(request, `/api/v1/activities/${activity.id}`);
      for (const c of seeded) {
        await cleanup(request, `/api/v1/clients/${c.id}`);
      }
    }
  });
```

  Импорт `queryDB` в шапке спеки: сегодня там `{ queryDBRow, queryDBRows } from './fixtures/db-query'` — добавить `queryDB`.
- [ ] 10.7. Красная фаза сквозной проверки: спрятать правку шага 10.3 — `git stash push -- frontend/admin/app/components/modal/ActivityDetailsModal` — и прогнать команду шага 10.8: тест красный (значок `icon-online-booking` не найден на вкладке). Вернуть правку — `git stash pop`.
- [ ] 10.8. Зелёный сквозной прогон (стенд админки: сервер на 8000 и админка на 3005; ≈ 3–5 минут с компиляцией): `cd frontend/admin && SHARD_PORT=3005 BACKEND_URL=http://127.0.0.1:8000 NEXT_PUBLIC_API_URL=http://127.0.0.1:8000 pnpm exec playwright test e2e/activity-details-modal.spec.ts -g "20\\. US-6"` — зелёный. Затем снимки окна занятия (занятия тестовых данных без онлайновых записей — значка на них нет): `cd frontend/admin && pnpm run test:e2e:visual` — без отличий.
- [ ] 10.9. Коммит: `feat(761): админка — значок «Записался онлайн» в окне занятия`.

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Подзадачи 1 и 2 раскладки выполнялись одной сессией: добивка `source` в заготовки (шаг 10.4) механическая, а без неё типы админки не зелёные.
- Шаг 10.3: дословный тип `React.ReactNode` заменён на `import type { ReactNode }` — в файле нет импорта `React` (тип и линт чисты, семантика та же). Новая разметка строки имени (`trailing`) сдвинула индексы `querySelectorAll('span')` в пяти существующих проверках GH #414 файла `ClientLabelById.test.tsx` — они переведены на текстовые запросы RTL с теми же закрепляемыми значениями.
- Шаг 10.4: компилятор назвал 13 файлов заготовок (2 помощника + 11 тестовых), все — `source: 'staff'`; среди них `app/components/shared/records/__tests__/RecordHeader.test.tsx`, которого в списке grep плана нет.
- Шаг 10.8, снимки: локальный прогон `test:e2e:visual` даёт 22 отличия — природа контейнера (дрейф шрифтов, #278; в конфиге: «локальные визуальные прогоны — чистый шум среды»); тот же набор из 22 падений получен контрольным прогоном на `HEAD` без правок задачи, три снимка окна занятия с правкой прошли; базлайны не трогались.
- Стенд админки: сервер поднимался с `ENV_FILE=.env.test` (свежая `test_memo.db` + `gen_seed_canon.py` — этого требует globalSetup), админка — `next dev` на `3005` под управлением Playwright.

### Dispatch:

1. Значок, свойство `trailing`, окно занятия и юнит-тест — @frontend-coder — верификация: шаги 10.2–10.3 и 10.5 зелёные.
2. Добивка `source` в заготовки админки — @frontend-coder — верификация: `cd frontend/admin && pnpm run type-check` зелёный.
3. Сквозная проверка US-6 и снимки — @tester — верификация: шаги 10.7 (красный) и 10.8 (зелёный); отличие снимка — стоп и отчёт (базлайны руками не перезаписывать — воркфлоем `update-snapshots.yml`, scope=admin).

### DoD

- E2E-тест сценария 6 проходит (RED-GREEN-REFACTOR): красная фаза — шаг 10.7 (прогон без правки окна занятия), зелёная — шаг 10.8.
- У записи с `source === "site"` значок с доступным именем «Записался онлайн» стоит сразу после имени; у записи сотрудника значка нет; существующие проверки окна занятия и снимки без изменений.

---

## Task 11: Журнал изменений и полная регрессия

### Classification: standard

Правка журнала, сверка правил домена с кодом и полный прогон всех наборов — единый судья перед PR.

### Required Docs

- `CHANGELOG.md` — формат записей верхнего блока Unreleased.
- `AGENTS.md` (корень) — правило: ключевые слова закрытия задач — только в описании PR, не в коммитах.
- `docs/domain-rules/activities.md`, `records.md`, `services.md`, `auth.md`, `docs/design-system.md` — дополнены вместе со спекой (коммит `89e0b257`); шаг 11.2 сверяет их тексты с кодом.

### Steps

- [ ] 11.1. `CHANGELOG.md`, верхний блок `## [Unreleased] — 2026-12-04`. В `### Added`, первыми записями:

```markdown
- **Индивидуальная запись на сайте — по-настоящему** — по решениям владельца
  07.12.2026 (#761): форма «Индивидуальный мастер-класс» на главной создаёт
  приватное занятие в расписании и запись клиента одним запросом. В форме
  выбираются услуга (с длительностью и ценой индивидуального тарифа), студия,
  дата и время из разрешённых вариантов (рабочие часы 10:30–21:00, шаг 30
  минут, не ближе 2 часов, студия свободна); вход — подтверждением телефона
  прямо в форме, как в групповой записи. Мастер — первый активный в порядке
  справочника. Повтор того же клиента и занятая студия отклоняются сервером
  с понятным текстом. Закрывает тест-долг по входу через карусель (#665).
- **Значок «Записался онлайн» в окне занятия** — у записей, сделанных с сайта
  (групповых и индивидуальных), в полосе клиентов слева (#761). У записи
  появился признак «откуда запись»; существующие записи считаются созданными
  сотрудником.
```

  Между `### Added` и `### Fixed` этого блока — новый подзаголовок `### Changed` с записью:

```markdown
- **Цена карточки «Индивидуальный мастер-класс» — из базы** — наименьшая
  цена индивидуальных тарифов вместо вписанной в код (решение владельца
  07.12.2026, #761): «8 200 ₽», если цены равны, и «от N ₽», если различаются.
  Описание карточки не менялось.
```

- [ ] 11.2. Сверка правил домена с кодом (спека, раздел «Тесты»: «правятся вместе с задачей»). Тексты дополнены вместе со спекой; задача шага — убедиться, что каждое утверждение совпало с реализацией, и поправить расхождения в этом же PR:

  | Файл | Что сверить | С чем |
  |---|---|---|
  | `docs/domain-rules/activities.md` | пункт «Individual booking from the site (GH #761 …)»: дом правил, имена настроек, новый дом `business_now`, «повтор раньше занятости»; строка маршрута в таблице | Task 1, Task 4 |
  | `docs/domain-rules/records.md` | строка `source` (тип, умолчание `staff`, «ставится только при создании»), пункт «creation-only provenance», пункт «Individual booking (GH #761)», строка `RecordSource` | Task 2, Task 4 |
  | `docs/domain-rules/services.md` | пункт пригодности (тип тарифа — критерий; самый дешёвый, при равенстве меньший идентификатор); строка маршрута | Task 3 |
  | `docs/domain-rules/auth.md` | пункт «Индивидуальная запись: `POST /api/v1/my/client/individual-bookings` (#761)»: состав тела, 6 кодов со статусами, `individual_booking_gate`, ключ `mybook:individual:<user_id>`, потолок 10; две строки таблицы маршрутов; перечень кодов ошибок | Task 3, Task 4 |
  | `docs/design-system.md` | подраздел «Online-booking Icon (GH #761)»: путь файла, размер `w-3.5 h-3.5`, `stroke="currentColor"`, `role="img"`, `aria-label="Записался онлайн"`, `data-testid="icon-online-booking"`, `aria-hidden="true"` и `title` на фигуре | Task 10 |

  Известное расхождение, поправить заранее: `records.md` (строка `source` и пункт «creation-only provenance») называет внутренним аргументом `create_record(..., source=…)`. Для групповой записи это так; индивидуальный сценарий передаёт признак в тело сценария — `add_record(..., source=…)` (Task 2, Task 4). В обоих местах дописать: «или в `add_record` — тело сценария, когда транзакцией владеет более широкий сценарий (GH #761)».

  Проверка: каждое имя функции, настройки, кода и тестового идентификатора из этих текстов находится в коде grep-ом (например `rg -n "individual_booking_gate|mybook:individual" backend/src` — совпадения в `auth/service.py` и `usecases/my_booking.py`).
- [ ] 11.3. Полная регрессия перед PR (все наборы; суммарно 20–35 минут — предупредить в отчёте):
  - сервер: `scripts/with-test-lock.sh bash -c 'cd backend && uv run pytest'`;
  - пакеты: `scripts/with-test-lock.sh bash scripts/run-workspace-tests.sh`;
  - админка, юнит: `scripts/with-test-lock.sh bash -c 'cd frontend/admin && pnpm run test'`;
  - сайт, юнит: `scripts/with-test-lock.sh bash -c 'cd frontend/web && pnpm run test'`;
  - сайт, сквозные целиком: `cd frontend/web && pnpm run test:e2e:stack`;
  - админка, сквозные целиком с визуальными проверками: из корня репозитория `pnpm test:all`.

  Ожидаемый результат: всё зелёное. Падение вне файлов задачи — стоп и отчёт менеджеру (не править чужие тесты).
- [ ] 11.4. Коммит: `docs(761): журнал изменений — индивидуальная запись, значок, цена карточки`. PR открывает контейнер по своему потоку; в описании PR — `Closes #761` и `Closes #665` (ключевые слова закрытия — только там, не в коммитах).

**Поправки по ходу реализации (08.12.2026, решение архитектора — план и код сведены):**

- Подзадачи 1 и 2 раскладки выполнены одной сессией @docser (коммит `872ad51d`): записи журнала — дословно; сверка построчно: `activities.md`, `services.md`, `auth.md`, `design-system.md` подтверждены без правок, `records.md` — два заранее известных уточнения про `add_record`; конфликтов «код неверен, текст верен» нет.
- Шаг 11.3, сайт-сквозные: в полном прогоне US-2 падал на подстановке имени — получил «Тест Лимит» вместо «Анна Иванова». Причина не в продукте: US-2 наследует сохранённую сессию сеяного клиента c1 и ждёт сеяное имя, а `free-slots-capacity.spec.ts` (идёт раньше по алфавиту) отправляет групповую форму с именем «Тест Лимит» — `PUT /my/client` перезаписывает имя карточки c1 (перезапись безусловна, #759), и его `finally` имя не возвращает. Исправление в файле задачи (коммит `084487df`): перед US-2 — и только перед ним: восстановления «на каждый тест» исчерпывают общий лимит 10 переименований за 15 минут (US-5 получил 429) — имя c1 восстанавливается через `PUT /api/v1/my/client`. Сценарии и проверки без изменений. Повторный прогон: 89/89 без повторов.
- Шаг 11.3, админка: команда «из корня репозитория `pnpm test:all`» на этом дереве не выполнима (дефект харнесса, вне задачи, существовал до ветки): turbo включает `@memo/web#test:all`, чей «голый» `playwright test` падает на защитной проверке `BACKEND_URL` (#387) при загрузке конфига и отменяет параллельно запущенную задачу админки. Набор админки выполнен в штатном автономном режиме визуальных проверок (`E2E_VISUAL=1`): 602 пройдено / 22 падения — все из эталонного набора шума снимков (#278) / 6 пропущено (спеки стека воркера уведомлений, среда); невизуальных падений 0, снимки окна занятия прошли. Единый судья перед мержем — CI.

### Dispatch:

1. Записи журнала изменений — @docser — верификация: `git diff CHANGELOG.md` — 3 записи в верхнем блоке Unreleased.
2. Сверка правил домена и словаря интерфейса с кодом, правка расхождений — @docser — верификация: таблица шага 11.2 пройдена построчно; `git diff docs/domain-rules docs/design-system.md` содержит только подтверждённые правки.
3. Полная регрессия по 6 наборам — @tester — верификация: шаг 11.3 зелёный целиком.

### DoD

- Журнал отражает 3 изменения для пользователя.
- Тексты правил домена и словаря интерфейса совпадают с кодом; расхождения исправлены в этом PR.
- Все наборы зелёные на одном коммите; PR готов к открытию.

---

## Перед развёртыванием — шаги владельца (вне задач реализации)

По разделу «Перед выкладкой на прод» спеки; порядок обязателен.

1. Поставить Марину Косинову первой в порядке справочника (`staff.sort_order` меньше, чем у остальных мастеров) — разовый прямой запрос к боевой базе. Без этого новые индивидуальные занятия достаются нынешнему первому мастеру (Маргарите); редактирование порядка появится с #767.
2. Проверить у двух новых индивидуальных услуг, что у тарифа стоит тип «Индивидуальный»: форма подбирает услуги по типу, а в админке тип выбирается отдельным полем со значением по умолчанию «Групповой». Услуга с неверным типом в форму не попадёт.
3. Приёмка руками после развёртывания: записаться с нового телефона; увидеть занятие в расписании и значок в окне занятия; увидеть запись в «Мои записи»; попробовать повторно и на занятое время; сверить цену карточки на главной с ценами индивидуальных тарифов.

## Соответствие спеке

| Спека | Задача |
|---|---|
| Раздел 1 — правила записи, значения, переезд `business_now` | Task 1 |
| Раздел 2 — публичный список услуг и правил времени | Task 3; пакет — Task 5 |
| Раздел 3 — маршрут записи: защита, лимит, проверки, одна транзакция, журнал, сигнал | Task 4; предел и сценарий записи — Task 2 |
| Раздел 4 — признак `source`, миграция, значок в админке | Task 2 (сервер), Task 5 (пакет), Task 10 (значок) |
| Раздел 5 — сайт: карточка, форма, варианты времени, отказы, экран успеха, пакет | Task 7 (функции и хуки), Task 8 (форма), Task 9 (карточка), Task 5 |
| «Что сознательно НЕ делаем» и «Деградация» | Не реализуются; деградации закреплены тестами Task 8 (загрузка, отказ списка, пустой список) и Task 6 (US-3 — приватное занятие отсекает сервер) |
| Сценарии 1–5 | Task 6 (E2E, красные) → Task 9 (зелёные) |
| Сценарий 6 | Task 10 (E2E админки) |
| «Тесты» — сервер, пакет, сайт, сквозные | Task 1–4, 5, 7–10; полный прогон — Task 11 |
| «Тесты», последний абзац — правила домена и словарь интерфейса «правятся вместе с задачей» | Дополнены вместе со спекой (коммит `89e0b257`); сверка с кодом и правка расхождений — Task 11, шаг 11.2 |
| Visual Compliance Checks — машинная проверка карточки | Task 9: заголовок, описание и `data-card-id` карточки не меняются, цена — строка `custom-price`; проверки формы и окна занятия — ручные, в E2E |
| «Перед выкладкой на прод» | Раздел «Перед развёртыванием» |
| «Риски и допущения» | Принятые гонки — без замка (Task 4); цена карточки зависит от списка (Task 9); счётчики в памяти (Task 4) |

## Замечания вне скоупа (в задачи не входят)

- **Отменённая запись оставляет приватное занятие в расписании.** Студия остаётся занятой для онлайн-записи на это время, пока сотрудник не удалит пустое занятие, — прямое следствие правила «занятость — любое занятие, даже без записей». Закреплено тестом `test_cancelled_first_record_frees_the_repeat_rule` (Task 4).
- **Декоратор `@transactional` не поддерживает вложенность:** каждый вызов фиксирует транзакцию, строки журнала вставляет только внешний. План обходит это выносом тела сценария (`add_record`); сам механизм не меняется — при втором сценарии, которому нужна составная транзакция, вопрос стоит поднять отдельно.
- **Занятость на сайте неполная по построению** (спека, «Деградация»): сайт знает только групповые занятия в загруженном окне расписания; приватные отсекает сервер.
- **#764** (часы и запас по студии), **#765** (групповые ближе 2 часов), **#767** (порядок мастеров перетаскиванием) — отдельные задачи; их решения владельца учтены здесь только границами.
- **Сотрудник не получает уведомления** о новой индивидуальной записи — видит её в открытом расписании; уведомления сотрудникам — отдельная тема.
- Сквозные тесты оставляют в общей тестовой базе строки журнала изменений и доменных событий от тестовых записей — как и остальные спеки записи; запись, визит и занятие убираются.

## Приложение А — что появляется на `main` вместе с #759 (PR #763)

Ветка `feat/client-name-self-rename-759` смержена 08.12.2026 (PR #763 → `main` `85dc9e07`; 30 файлов, +1416/−57 — при написании плана было посчитано +1411/−57, состав по символам совпал). Перечисленное ниже — на `main`; исполнитель и ревьюер сверяют состав по мержу.

**Сервер.**

- `backend/src/domain/client_names.py` (новый): `CLIENT_STUB_NAME = "Гость"` и `def self_reported_name(name: str | None) -> str | None` — пустое имя и заглушка «Гость» дают `None`, иначе имя как есть.
- `backend/src/auth/service.py`: `MY_NAME_LIMIT = 10`; `client_name_gate(account_id) -> HTTPException | None` и `register_client_name(account_id) -> None` (ключ `myname:<account_id>`, тот же магазин `_FAILURE_COUNTERS`); приватный помощник `_rate_window_exception(started: datetime, now: datetime) -> HTTPException` — 429 `AUTH_LOCKED_OUT` с `Retry-After`, общий для лимитов записи и имени (заменяет бывший `_my_booking_exception`).
- `backend/src/api/v1/my_client.py`: `PUT /client` (`update_my_client`); `backend/src/schemas/my.py`: `MyClientNameUpdate` (`extra="forbid"`, `name` 1–200 знаков).
- `client_login.py`: заглушка имени карточки — через `CLIENT_STUB_NAME`.

**Общий пакет.** `MyClientNameUpdateSchema` (`z.strictObject`), тип `MyClientNameUpdate`, функция `updateMyClient(data): Promise<MyClient>` (`PUT /api/v1/my/client`).

**Сайт.**

- `frontend/web/app/hooks/useClientSession.ts`:

```ts
export type ClientSessionStatus = "checking" | "anonymous" | "authenticated" | "error";

export interface ClientSession {
  status: ClientSessionStatus;
  client: MyClient | null;
  /** Re-run the check (e.g. after an OTP login established the session). */
  refresh: () => Promise<MyClient | null>;
}

export async function saveClientName(rawName: string, session: ClientSession): Promise<void> {
  const name = rawName.trim();
  if (!name) return;
  try {
    await updateMyClient({ name });
  } catch (err) {
    // The session status in the warning tells pre-login (checking) from
    // post-login (authenticated) failures apart when reading logs.
    console.warn("saveClientName: имя не сохранено", session.status, err);
  }
}
```

- `frontend/web/app/ui/ContactForm.tsx` — свойства: `onValidityChange?`, `submitted?`, `name?`, `onNameChange?`, `phone?`, `onPhoneChange?`, `confirmation?`, `onConfirmationChange?`, `comment?`, `onCommentChange?`, `phoneReadOnly?`, `phoneConfirmed?`. Действительность: имя от 2 знаков, телефон целиком, способ подтверждения выбран (внутреннее значение по умолчанию `"telegram"`). Подтверждённый телефон — `data-testid="phone-confirmed"` с `aria-label="Номер подтверждён"`.
- Групповая форма передаёт `ContactForm` ровно этот набор: `onValidityChange`, `submitted`, `name`, `onNameChange`, `phone`, `onPhoneChange`, `phoneReadOnly`, `phoneConfirmed`, `comment`, `onCommentChange`.
- `frontend/web/e2e/client-name-booking.spec.ts` (новый, 280 строк): внутри файла закрытый помощник

```ts
async function verifySmsInForm(page: Page, phone: string) {
  await page.locator('[data-testid="auth-method-sms"]').click();
  await page.getByRole('button', { name: /Отправить код/i }).click();
  const code = readOtpCode(phone);
  await page.getByTestId('otp-code-input').fill(code);
  await page.getByRole('button', { name: /Подтвердить/i }).click();
}
```

  — Task 6 переносит его в общий модуль; проверки спеки (3 теста: US-1+US-2, US-3, US-4) не меняются — правится только цель клика в помощнике `openBookingForm` (поправка 08.12.2026, шаг 6.1a).
