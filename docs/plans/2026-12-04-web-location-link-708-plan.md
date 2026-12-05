# План #708 — прямая ссылка на расписание студий: выбранные студии в адресе главной (ключ — короткое название)

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Дата: 2026-12-04 · Задача: mkosinov/memo#708 · Спека: `docs/specs/2026-12-04-web-location-link-708-design.md` (рев.3, гейты B и C пройдены)

Поправка 05.12.2026 (после CI PR #726): в Task 3 добавлены правки тестовых данных двух старых сценариев сайта (шаг 3.9) и полный прогон сквозных тестов сайта (шаг 3.10). В плане их не было, из-за этого проверки CI были красными; код продукта не менялся.

## Goal

Главная страница сайта хранит выбранные студии в адресе — `/?locations=<ключ>`, несколько студий повторением параметра; ключ — короткое название студии (`short_title`). Страница открывается по ссылке без мигания и прокручивается к расписанию. Сервер даёт короткому названию формат, обязательность при включённой видимости и уникальность; админка объясняет отказы; временные перенаправления #710 становятся одним общим правилом.

## Architecture

- **Общий пакет.** Хук адреса `useTableUrlState` (сегодня `frontend/admin/hooks/useTableUrlState.ts`, 409 строк, 49 проверок) переезжает в рабочий пакет `@memo/url-state` по образцу `@memo/phone`. Контракт хука не меняется: 9 файлов-обёрток админки меняют только строку импорта.
- **Сайт** (статическая сборка `output: 'export'`). Хук читает адрес через `useSearchParams`, а в статике такому компоненту нужна Suspense-граница, и в статический HTML попадает запасное содержимое границы. Состав `app/page.tsx`: серверный компонент с границей; внутри — клиентский `HomeUrlState` (вызывает хук, передаёт ключи в `HomeView`); `HomeView` — нынешнее содержимое главной со списком ключей и функцией записи через свойства. Запасное содержимое — та же `HomeView` с пустым списком ключей.
- **Сервер.** Три проверки по порядку: формат — в схемах Pydantic; обязательность по итоговому состоянию записи и уникальность — в сервисе (предварительная проверка + перехват `IntegrityError`, образец — направления); уникальный частичный индекс `lower(trim(short_title))` — в миграции. Отказ уникальности — 409 с кодом `LOCATION_SHORT_TITLE_TAKEN`.
- **Перенаправления.** Одно правило по регулярному выражению `/booking_<слово>` → `/?locations=<слово>` в `deploy/nginx.conf` и его дословном зеркале `deploy/nginx.smoke.conf`.
- Поведенческая дельта — в спеке (`## Behavioral Delta`); задачи ниже реализуют сценарии 1–8 спеки. «Required Docs» — документы, которые исполнитель читает и соблюдает в задаче, а не список к правке: правила домена по студиям уже дополнены вместе со спекой (`docs/domain-rules/locations.md`).

**Порядок:** Task 1 → Task 3 → Task 4 (сайту нужен пакет); Task 2 → Task 5 (админке нужен код 409); Task 6 независимо. Все задачи — один PR реализации, по коммиту на задачу.

## Tech Stack

TypeScript/React 18/Next.js 14.2.35 (app router; сайт — статическая сборка), pnpm workspace (пакет: tsup cjs+esm+dts, vitest + jsdom + Testing Library), @tanstack/react-query 5, vitest, Playwright; Python/FastAPI + Pydantic + SQLAlchemy + Alembic (SQLite), pytest; nginx.

---

## Task 1: Общий пакет @memo/url-state

### Classification: standard

Больше 5 файлов, но правка механическая — перенос дословно и замена строк импорта: каркас пакета (6 файлов), переезд хука и теста, 9 обёрток админки, по 3 файла подключения в каждом из 2 приложений, 2 Dockerfile, `pnpm-lock.yaml`. Новой логики нет.

### Required Docs

- `docs/status/2026-10-04-table-url-filters-349.md` — контракт хука (адрес — единственный источник, тихие отступы к значениям по умолчанию при чтении, `update` — единственный писатель, `router.push` на каждое изменение): переносится дословно.
- `packages/phone/` — образец рабочего пакета с React-зависимостью: `package.json`, `tsconfig.json`, `vitest.config.ts`, `vitest.setup.ts`, `tsup.config.ts`, `__tests__/distDirective.test.ts`.

### Steps

- [ ] 1.1. Каркас `packages/url-state/`. `tsconfig.json`, `vitest.config.ts`, `vitest.setup.ts` — копии файлов `packages/phone/` без изменений (`include: ['__tests__/**/*.test.{ts,tsx}']`, jsdom, `pool: 'forks'`). `package.json`:

```json
{
  "name": "@memo/url-state",
  "version": "0.1.0",
  "private": true,
  "main": "./dist/index.js",
  "module": "./dist/index.mjs",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.mjs",
      "require": "./dist/index.js"
    }
  },
  "sideEffects": false,
  "scripts": {
    "build": "node -e \"require('fs').rmSync('dist', { recursive: true, force: true })\" && tsup",
    "dev": "node -e \"require('fs').rmSync('dist', { recursive: true, force: true })\" && tsup --watch",
    "test": "vitest run",
    "type-check": "tsc --noEmit"
  },
  "peerDependencies": { "react": "^18", "next": "14.2.35" },
  "devDependencies": {
    "@testing-library/dom": "^10.4.1",
    "@testing-library/jest-dom": "^6.9.1",
    "@testing-library/react": "^16.3.2",
    "@types/react": "^18.3.12",
    "jsdom": "^29.1.1",
    "next": "14.2.35",
    "react": "^18",
    "react-dom": "^18",
    "tsup": "^8.0.0",
    "typescript": "^5.4.0",
    "vitest": "^4.1.7"
  }
}
```

- [ ] 1.2. `packages/url-state/tsup.config.ts` — один вход; `next/navigation` перечислена явно (tsup выносит вовне зависимости и peer-зависимости, но не их подпути):

```ts
import { defineConfig } from 'tsup';

// Single entry — the useTableUrlState hook, a 'use client' module. The banner
// keeps the directive the FIRST statement of both dist bundles (the
// @memo/phone components contract; __tests__/distDirective.test.ts asserts it).
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  banner: { js: "'use client';" },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'next', 'next/navigation'],
});
```

- [ ] 1.3. Переезд хука: `git mv frontend/admin/hooks/useTableUrlState.ts packages/url-state/src/useTableUrlState.ts` — тело без изменений. Новый `packages/url-state/src/index.ts`:

```ts
export {
  useTableUrlState,
  type ArrayOfPreset,
  type DatePairPreset,
  type DateRange,
  type EnumPreset,
  type IntPreset,
  type PresetValue,
  type StringPreset,
  type TableUrlConfig,
  type TableUrlPreset,
  type TableUrlState,
  type UpdateOptions,
} from './useTableUrlState';
```

- [ ] 1.4. Переезд теста: `git mv frontend/admin/__tests__/useTableUrlState.test.tsx packages/url-state/__tests__/useTableUrlState.test.tsx`; единственная правка — импорт `from '../src/useTableUrlState'`. Все 49 проверок остаются как есть. Добавить `packages/url-state/__tests__/distDirective.test.ts` по образцу `packages/phone/__tests__/distDirective.test.ts`, одна конфигурация вместо двух: тест «ESM-сборка `index.mjs` начинается с `'use client';`» и тест «CJS-сборка `index.js` начинается с `'use client';`». Тест сам собирает пакет с рабочей конфигурацией `tsup` во временный каталог и от каталога `dist/` не зависит — проходит и до шага сборки. Баннер в конфигурации сборки нужен для режима `dist` (директива — первый оператор обеих сборок), тест его сторожит — часть контракта образца `@memo/phone`.
- [ ] 1.5. Обёртки админки — в 9 файлах заменить обе строки импорта (`useTableUrlState` и типы) с `'@/hooks/useTableUrlState'` на `'@memo/url-state'`: `frontend/admin/app/(main)/clients/useClientsUrlState.ts`, `records/useRecordsUrlState.ts`, `services/useServicesUrlState.ts`, `audit/useAuditLogUrlState.ts`, `locations/useLocationsUrlState.ts`, `tags/useTagsUrlState.ts`, `positions/usePositionsUrlState.ts`, `staff/useStaffUrlState.ts`, `photos/usePhotosUrlState.ts` (пути после `(main)/`). Проверка: `grep -rn "hooks/useTableUrlState" frontend packages --include='*.ts' --include='*.tsx'` — 0 совпадений. Каталог `frontend/admin/hooks/` не удалять — в нём остаются другие хуки.
- [ ] 1.6. Подключения в приложениях. `frontend/admin/package.json` и `frontend/web/package.json`: `"@memo/url-state": "workspace:*"` строкой после `"@memo/phone"`. `frontend/admin/tsconfig.json` и `frontend/web/tsconfig.json` (блок `paths`): `"@memo/url-state": ["../../packages/url-state/src/index.ts"]`. `frontend/admin/vitest.config.ts` и `frontend/web/vitest.config.ts` (`resolve.alias`): `'@memo/url-state': path.resolve(__dirname, '../../packages/url-state/src/index.ts')`. Затем `pnpm install` в корне — обновлённый `pnpm-lock.yaml` входит в коммит (CI ставит зависимости с `--frozen-lockfile`).
- [ ] 1.7. Образы. `deploy/Dockerfile.edge` и `deploy/Dockerfile.admin`: в слое манифестов после `COPY packages/phone/package.json packages/phone/` добавить `COPY packages/url-state/package.json packages/url-state/`; в слое исходников после `COPY packages/phone packages/phone` добавить `COPY packages/url-state packages/url-state`; в комментариях рядом («All five workspace manifests», «the three workspace packages») поправить количество и дописать `@memo/url-state` — pnpm собирает пакеты в порядке зависимостей до `next build`.
- [ ] 1.8. Проверки: `pnpm --filter @memo/url-state test` — 51 пройдена (49 + 2 теста директивы); `pnpm --filter @memo/url-state build` и `pnpm --filter @memo/url-state type-check` — зелёные; в `frontend/admin` и `frontend/web` — `pnpm run lint`, `pnpm run type-check`; `deploy/verify-edge.sh` — зелёный (сборка образа сайта с новым пакетом); `docker build -f deploy/Dockerfile.admin .` — зелёная (образ админки).
- [ ] 1.9. Коммит: `refactor(708): общий пакет @memo/url-state — хук адреса переезжает из админки, оба приложения и оба образа подключены`.

### Dispatch:

1. Каркас пакета, переезд хука и 49 проверок, тест директивы dist — @frontend-coder — верификация: `pnpm --filter @memo/url-state test` (51 пройдена), `build`, `type-check` пакета — зелёные.
2. 9 обёрток админки и подключения в оба приложения (package.json, `paths`, vitest-alias, lockfile) — @frontend-coder — верификация: grep старого пути — 0 совпадений; `pnpm run lint` и `pnpm run type-check` в `frontend/admin` и `frontend/web` — зелёные.
3. Два Dockerfile — @frontend-coder — верификация: `deploy/verify-edge.sh` и `docker build -f deploy/Dockerfile.admin .` — зелёные.
4. Прогон юнит-тестов пакетов и админки — @tester — верификация: `bash scripts/run-workspace-tests.sh` (все пакеты, новый входит в список автоматически) и `pnpm run test` в `frontend/admin` — полностью зелёные.

### DoD

- Хук и его контракт не изменились: 49 проверок зелёные в пакете.
- Фильтры в адресах страниц админки работают как раньше: юнит-тесты админки зелёные.
- Ни одного импорта по старому пути; образы сайта и админки собираются.

---

## Task 2: Сервер — ключ ссылки и публичный справочник

### Classification: large

Задача из нескольких независимых частей: модель и миграция с преобразованием данных, схемы, сервис с тремя переписанными писателями, ошибки, роутер, сид и фабрика тестов — свыше 20 файлов в 5 слоях, плюс новые тесты и правка 12 тестовых файлов с прямыми запросами.

### Required Docs

- `docs/domain-rules/locations.md` — строка `short_title` в таблице полей, правило «`is_public = true` требует короткое название», уникальность в инвариантах, публичный справочник (5 полей).
- `docs/domain-rules/specialties.md` — описание механики уникальности (предварительная проверка, индекс, 409), которую переносим.
- Скилл `pytest-patterns` — фикстуры и оформление тестов.

### Steps

- [ ] 2.1. Модель `backend/src/models/location.py`: импорт `Index, text` из `sqlalchemy`; в класс `Location` — индекс (нужен и для `Base.metadata.create_all` — так дев-база получает схему в сиде):

```python
    __table_args__ = (
        # GH #708: the site link key is unique case- and edge-space-insensitively
        # across the whole table, archived rows included; «not set» (NULL) never
        # collides. Handwritten in the migration too (autogenerate skips
        # expression indexes); ``lower`` is the deterministic SQLite UDF the
        # connect listener registers (src/db/database.py) — the specialty index
        # keys on the same one.
        Index(
            "ux_locations_lower_short_title",
            text("lower(trim(short_title))"),
            unique=True,
            sqlite_where=text("short_title IS NOT NULL AND trim(short_title) <> ''"),
        ),
    )
```

- [ ] 2.2. Миграция `backend/alembic/versions/c1d2e3f4a5b6_location_short_title_link_key.py` вслед за головной ревизией `e9f3a5c7b1d9`:

```python
"""location short_title becomes the site link key (GH #708)

Revision ID: c1d2e3f4a5b6
Revises: e9f3a5c7b1d9
Create Date: 2026-12-04 00:00:00.000000

Step 1 normalizes the legacy «empty» values (the admin form used to save an
unfilled key as '' or spaces) to NULL. Step 2 creates the partial unique index
on ``lower(trim(short_title))``. Existing duplicate keys make step 2 fail —
the owner checks production with three read-only queries BEFORE deploying.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'c1d2e3f4a5b6'
down_revision: Union[str, Sequence[str], None] = 'e9f3a5c7b1d9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(sa.text(
        "UPDATE locations SET short_title = NULL "
        "WHERE short_title IS NOT NULL AND trim(short_title) = ''"
    ))
    op.create_index(
        'ux_locations_lower_short_title',
        'locations',
        [sa.text('lower(trim(short_title))')],
        unique=True,
        sqlite_where=sa.text("short_title IS NOT NULL AND trim(short_title) <> ''"),
    )


def downgrade() -> None:
    op.drop_index('ux_locations_lower_short_title', table_name='locations')
```

- [ ] 2.3. Схемы `backend/src/schemas/location.py`. Новый тип — только для схем записи; `LocationResponse` наследует прежний `short_title: str | None` от `LocationBase`, поэтому строки со старым русским значением продолжают читаться:

```python
import re
from typing import Annotated
from pydantic import AfterValidator, BeforeValidator

_SHORT_TITLE_RE = re.compile(r"^[A-Za-z0-9-]{1,50}$")


def _normalize_short_title(value: object) -> object:
    """Edge-trim; an empty or whitespace-only value becomes «not set» (None)."""
    if not isinstance(value, str):
        return value
    return value.strip() or None


def _check_short_title(value: str | None) -> str | None:
    if value is not None and not _SHORT_TITLE_RE.fullmatch(value):
        raise ValueError(
            "short_title: latin letters, digits and hyphen only, 1-50 chars"
        )
    return value


#: The site link key (GH #708) — WRITE schemas only (the response schema keeps
#: the plain ``str | None`` so legacy rows keep parsing on reads).
ShortTitle = Annotated[
    str | None,
    BeforeValidator(_normalize_short_title),
    AfterValidator(_check_short_title),
]
```

  В `LocationCreate`, `LocationUpdate` и `LocationPatch` объявить `short_title: ShortTitle = None`. В `LocationPublicResponse` после `title` добавить `short_title: str | None = None`; описание схемы — «exactly the 5 fields». Комментарии «4-field» в `backend/src/api/v1/public.py` (строка функции `list_public_locations`) и `backend/src/auth/public.py` (разрешение маршрута) — на «5-field».
- [ ] 2.4. Ошибки. `backend/src/domain/errors.py` — два класса рядом с `SpecialtyTitleTakenError`:

```python
class LocationShortTitleTakenError(Exception):
    """Another location (archived included) holds this link key case- and
    edge-space-insensitively (GH #708). Raised by the SELECT precheck AND by
    the IntegrityError catch. The router maps it to 409
    ``LOCATION_SHORT_TITLE_TAKEN``."""

    def __init__(self, short_title: str) -> None:
        super().__init__(f"Location short title {short_title!r} is already taken")
        self.short_title = short_title


class LocationShortTitleRequiredError(Exception):
    """A location shown on the site (``is_public = true``) has no link key
    (GH #708). Checked against the FINAL row state on every write. The router
    maps it to 422 ``VALIDATION_ERROR``."""

    def __init__(self) -> None:
        super().__init__(
            "У студии, видимой на сайте, должно быть заполнено короткое название"  # noqa: RUF001
        )
```

  `backend/src/errors.py`: в `ErrorCode` рядом с `LOCATION_NOT_FOUND` — `LOCATION_SHORT_TITLE_TAKEN = "LOCATION_SHORT_TITLE_TAKEN"  # 409 — ключ ссылки занят`; в таблице стандартных сообщений — `ErrorCode.LOCATION_SHORT_TITLE_TAKEN: "Студия с таким коротким названием уже есть",  # noqa: RUF001`.
- [ ] 2.5. Сервис `backend/src/services/location.py` — переписать три писателя (образец — `SpecialtyService`; `ArchiveService` их не переопределяет, ничего не теряется). Импорты: `BaseModel`, `func`, `IntegrityError`, `transactional`, два новых класса ошибок; аннотация `_model: type[Location]`:

```python
    async def _ensure_short_title_present(
        self, *, is_public: bool, short_title: str | None
    ) -> None:
        if is_public and not short_title:
            raise LocationShortTitleRequiredError()

    async def _ensure_short_title_free(
        self, db_session: AsyncSession, short_title: str, exclude_id: str | None = None
    ) -> None:
        # The same expression as the unique index; NULL and '' never match.
        stmt = (
            select(func.count())
            .select_from(Location)
            .where(func.lower(func.trim(Location.short_title)) == short_title.lower())
        )
        if exclude_id is not None:
            stmt = stmt.where(Location.id != exclude_id)
        if (await db_session.execute(stmt)).scalar_one():
            raise LocationShortTitleTakenError(short_title)

    @transactional
    async def create(
        self, db_session: AsyncSession, data: LocationCreate
    ) -> LocationResponse:
        await self._ensure_short_title_present(
            is_public=data.is_public, short_title=data.short_title
        )
        if data.short_title:
            await self._ensure_short_title_free(db_session, data.short_title)
        try:
            orm = await self._repository.create(db_session, data, self._model)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(data.short_title)) from exc
        return self._response_schema.model_validate(orm)

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: LocationUpdate
    ) -> LocationResponse | None:
        await self._ensure_short_title_present(
            is_public=data.is_public, short_title=data.short_title
        )
        if data.short_title:
            await self._ensure_short_title_free(db_session, data.short_title, exclude_id=id)
        try:
            orm = await self._repository.update(db_session, self._model, id, data)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(data.short_title)) from exc
        if orm is None:
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> LocationResponse | None:
        payload = self._patch_payload(data)
        current = await self._repository.get(db_session, self._model, id)
        if current is None:
            return None
        # The rule is checked on the FINAL state: a sent key (None included —
        # an explicit null or '' clears it) wins over the stored one.
        final_public = payload.get("is_public", current.is_public)
        final_short = payload["short_title"] if "short_title" in payload else current.short_title
        await self._ensure_short_title_present(
            is_public=final_public, short_title=final_short
        )
        if payload.get("short_title"):
            await self._ensure_short_title_free(
                db_session, payload["short_title"], exclude_id=id
            )
        try:
            orm = await self._repository.patch(db_session, self._model, id, payload)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(payload.get("short_title", ""))) from exc
        if orm is None:
            return None
        return self._response_schema.model_validate(orm)
```

- [ ] 2.6. Роутер `backend/src/api/v1/locations.py`: две функции-строителя по образцу `_title_taken` в `api/v1/specialties.py` — `_short_title_taken()` → `HTTPException(409, ErrorDetail(code=ErrorCode.LOCATION_SHORT_TITLE_TAKEN, message="Студия с таким коротким названием уже есть"))` и `_short_title_required(exc)` → `HTTPException(422, ErrorDetail(code=ErrorCode.VALIDATION_ERROR, message=str(exc)))`. Вызовы `service.create` / `service.update` / `service.patch` в `create_location`, `update_location`, `patch_location` обернуть: `except LocationShortTitleTakenError as exc: raise _short_title_taken() from exc` и `except LocationShortTitleRequiredError as exc: raise _short_title_required(exc) from exc`.
- [ ] 2.7. Дев-сид `backend/src/seed/seed.py`, `_LOCATION_RAW`: «Альпика» — `"short_title": "alpika"`, «Гранд Отель Поляна» — `"grand"`, «Поляна 1389» — `"1389"`.
- [ ] 2.8. Тестовые данные (сначала RED — прогон показывает, что падает):
  - `backend/tests/conftest.py`, фабрика `create_location`: в словарь по умолчанию добавить `"short_title": f"test-studio-{_counter}"` (счётчик свой у каждого теста, между тестами база очищается — ключ уникален). Тесты про отсутствие ключа пишут `create_location(short_title="", is_public=False)`.
  - Прямые `POST /api/v1/locations` без ключа в 12 файлах (`test_api_payments.py`, `test_put_is_active.py`, `test_integration_flows.py`, `test_api_activities.py`, `test_coverage_boost.py`, `test_auth_guards.py`, `test_sort_order.py`, `test_patch_is_active.py`, `test_update_rejects_is_active.py`, `test_api_locations.py`, `conftest.py`, `fixtures/seed.py`) — добавить в тело уникальный ключ вида `loc-<назначение>-<n>` либо `is_public: False`, по смыслу теста.
  - `backend/tests/generic_contract.py`: `"short_title": "Флигель"` → `"fligel"`. `backend/tests/test_location_short_title.py`: `"Гранд"` → `"grand"`; тесты «без короткого названия» (создание, очистка) — студия скрытая (`is_public: False`). `backend/tests/test_location_is_public.py` и прочие фикстуры со студиями без ключа при включённой видимости — по той же строке.
- [ ] 2.9. Тесты (RED до кода 2.1–2.6):
  - `backend/tests/test_schemas_location.py`: для `LocationCreate`, `LocationUpdate`, `LocationPatch` — `'  grand  '` → `'grand'`; `''` и `'   '` → `None`; `None` проходит; `Гранд`, `grand hotel`, 51 знак — `ValidationError`; `LocationResponse(short_title='Гранд')` разбирается (схема чтения без проверок).
  - `backend/tests/test_api_locations.py` — матрица мутаций спеки (раздел 5): `test_create_public_without_short_title_422`, `test_create_hidden_without_short_title_201`, `test_create_with_free_short_title_201`, `test_put_rules_by_final_state`, `test_patch_enable_public_without_key_422`, `test_patch_clear_short_title_on_public_422` (и `""`, и `null`), `test_patch_other_fields_hidden_without_key_200`, `test_archive_restore_need_no_key`. Уникальность (эталон — `test_api_specialties.py`): `test_create_taken_key_409`, `test_put_taken_key_409`, `test_patch_taken_key_409`, `test_case_and_edge_space_variant_409` (`Grand`, `' grand '`), `test_rename_to_own_case_variant_ok`, `test_archived_row_holds_key_409`, `test_integrity_error_path_409` (monkeypatch на `_repository.create` поднимает `IntegrityError`), `test_validation_order_format_required_unique`. Утверждения — по `resp.json()["detail"]["code"]` (`VALIDATION_ERROR`, `LOCATION_SHORT_TITLE_TAKEN`).
  - `backend/tests/test_public_locations_api.py`: `PUBLIC_FIELDS = {"id", "title", "short_title", "address", "location_hint"}`; в докстринге — «ровно 5 полей»; `test_public_dictionary_returns_short_title`.
  - Новый `backend/tests/test_migration_location_short_title.py` — миграция на временной базе (образец — `tests/test_user_client_migration.py`: `pytestmark = pytest.mark.pure_unit`, файловая база во временном каталоге, `command.upgrade` до нужной ревизии): база поднята до `e9f3a5c7b1d9`, в `locations` вставлены строки с `short_title` = `''`, `'   '`, `NULL`, `grand`; после `upgrade` до `head` пустые и пробельные значения стали `NULL`, индекс `ux_locations_lower_short_title` существует; вставка второй строки с `GRAND` падает с `IntegrityError`; база с дублями (`grand` и `GRAND`) до миграции — `upgrade` падает с `IntegrityError` (миграция не проходит молча); `downgrade` до `e9f3a5c7b1d9` снимает индекс.
- [ ] 2.10. Проверки: `cd backend && uv run pytest tests/test_migration_location_short_title.py tests/test_schemas_location.py tests/test_public_locations_api.py tests/test_location_short_title.py tests/test_api_locations.py -q` — зелёные; полный прогон `uv run pytest -n auto` — зелёный.
- [ ] 2.11. Коммит: `feat(708): сервер — короткое название студии как ключ ссылки: формат, обязательность, уникальность, 5 полей в публичном справочнике`.

### Dispatch:

1. Миграция (с тестом на временной базе), индекс в модели, сид, фабрика `create_location` — @backend-coder — верификация: `uv run pytest tests/test_migration_location_short_title.py -q` зелёный (пустые → `NULL`, индекс создан, дубли не проходят); `uv run pytest tests/test_location_short_title.py -q` зелёный после правки значений.
2. Схемы, сервис, ошибки, роутер, публичный справочник (5 полей) — @backend-coder — верификация: `uv run pytest tests/test_schemas_location.py tests/test_public_locations_api.py -q` зелёный.
3. Тесты матрицы мутаций и уникальности в `test_api_locations.py` — @tester — верификация: `uv run pytest tests/test_api_locations.py -q` зелёный.
4. Полный прогон серверных тестов, правка фикстур и прямых POST без ключа (перечень в 2.8) — @tester — верификация: `uv run pytest -n auto` полностью зелёный.

### DoD

- Матрица мутаций спеки покрыта тестами API; 409 `LOCATION_SHORT_TITLE_TAKEN` — на создании, полном и частичном обновлении; ответы сервера — предмет тестов API (сценарий 8 спеки, серверная часть).
- Публичный справочник отдаёт ровно 5 полей.
- Дев-сид: у трёх студий ключи `alpika`, `grand`, `1389`.

---

## Task 3: Сайт — выбранные студии в адресе

### Classification: large

Главная страница делится на 3 компонента с новым режимом запасного содержимого, добавляются чистые функции, меняется контракт `LocationFilter`, схема в `@memo/api-client` и модель представления: около 15 файлов в 2 пакетах плюс новый e2e-файл на 7 сценариев.

### Required Docs

- `docs/domain-rules/locations.md` — раздел «Ссылка на расписание студий (GH #708)»: контракт `?locations=`, ключ — короткое название, сравнение без учёта регистра и крайних пробелов.
- Спека #708, разделы 1, 2, 4 и «User Scenarios» (сценарии 1–7).
- Скилл `vitest-playwright-patterns` — подмена ответа API в e2e сайта (образец — `mockScheduleRoutes` в `frontend/web/e2e/activity-tag-filter.spec.ts`), локаторы, геометрия.

### Steps

- [ ] 3.1. Публичная схема в `packages/api-client/src/schemas.ts`, `LocationPublicResponseSchema`: после `title` — `short_title: z.string().nullable()`; комментарий схемы — «exactly the 5 fields». В `packages/api-client/src/schemas.test.ts` (блок публичного словаря) добавить разборы: `short_title: 'grand'` → `'grand'`, `short_title: null` → `null`.
- [ ] 3.2. Модель представления сайта: `frontend/web/app/lib/model/view/location.ts` — в `LocationView` добавить `shortTitle?: string`; `frontend/web/app/lib/mappers/to-location-vm.ts`, `toLocationViewFromResponse` — добавить `shortTitle: raw.short_title ?? undefined` и поправить комментарий (справочник несёт 5 полей); комментарий «4-field rows» в `frontend/web/app/hooks/useLocations.ts` — на «5-field». В мок `mockLocations` файла `frontend/web/app/__tests__/page.test.tsx` и в фикстуры `useLocations.test.tsx` добавить `shortTitle`.
- [ ] 3.3. Новый `frontend/web/app/lib/location-link.ts` — чистые функции:

```ts
import type { LocationView } from '@/app/lib/model/view/location';

export const LOCATION_FILTER_LABEL_ALL = 'Все локации';
export const LOCATION_FILTER_LABEL_LOADING = 'Локация';

/** Ключ студии — короткое название без крайних пробелов, в одном регистре;
 * пустое короткое название → undefined (студия без ключа). */
function keyOf(location: LocationView): string | undefined {
  const key = location.shortTitle?.trim();
  return key ? key.toLowerCase() : undefined;
}

/** Ключи из адреса → знакомые студии справочника. Сравнение без учёта регистра
 * и крайних пробелов — то же правило, что у сервера; незнакомые ключи
 * отбрасываются; итог — в порядке справочника, порядок ключей не влияет. */
export function resolveLocationsByKeys(
  keys: readonly string[],
  locations: readonly LocationView[],
): LocationView[] {
  const wanted = new Set(keys.map((key) => key.trim().toLowerCase()));
  return locations.filter((location) => {
    const key = keyOf(location);
    return key !== undefined && wanted.has(key);
  });
}

/** Подпись пилюли выбора студии (спека #708, раздел 1). */
export function locationFilterLabel(args: {
  hasKeys: boolean;
  selectedLocations: readonly LocationView[];
  dictionaryLoaded: boolean;
}): string {
  const { hasKeys, selectedLocations, dictionaryLoaded } = args;
  if (selectedLocations.length >= 2) {
    return selectedLocations.map((location) => location.title).join(', ');
  }
  if (selectedLocations.length === 1) return selectedLocations[0].title;
  if (hasKeys && !dictionaryLoaded) return LOCATION_FILTER_LABEL_LOADING;
  return LOCATION_FILTER_LABEL_ALL;
}
```

  Новый `frontend/web/app/lib/__tests__/location-link.test.ts`: незнакомый ключ отброшен; `GRAND` и `' grand '` находят «Гранд Отель Поляна»; порядок итога не зависит от порядка ключей; студия без `shortTitle` не находится; подпись — ключей нет → «Все локации», ключи есть и справочник не загружен → «Локация», ключи есть, справочник загружен, знакомых нет → «Все локации», одна знакомая → её полное название, две → полные названия через запятую в порядке справочника.
- [ ] 3.4. `frontend/web/app/ui/LocationFilter.tsx`: в типе элемента `locations` добавить необязательное `shortTitle?: string` (пункт селектора несёт ключ — слой из раздела 5 спеки); в `LocationFilterProps` добавить `label: string` (текст пилюли — считает родитель через `locationFilterLabel`) и `active: boolean` (в адресе есть ключи — пилюля заполнена цветом `bg-[#004D56] text-white`, строка «Все локации» в списке не подсвечена). Тот же необязательный `shortTitle?: string` — в типе свойства `locations` компонента `Hero` (`frontend/web/app/sections/Hero.tsx`, `HeroProps`). В компоненте: удалить `currentLabel`; кнопка-пилюля получает `data-testid="location-filter-trigger"`, текст `{label}`, классы по `active`; подсветка и галочка строки «Все локации» — по `!active`. Зачем `active`: при двух и больше ключах и пока справочник не загружен единственного выбранного идентификатора нет — без этого признака пилюля выглядела бы невыбранной, а строка «Все локации» — выбранной. `onSelectLocation` и `selectedLocation` (ровно одна знакомая студия — её id, иначе `null`) без изменений. В `frontend/web/app/ui/__tests__/LocationFilter.test.tsx`: в 6 существующих отрисовках добавить `label` и `active`; добавить тесты — подпись для нуля, одной и двух студий и для незагруженного справочника (текст из `label` виден на кнопке), `data-testid`, «Все локации» вызывает `onSelectLocation(null)`, студия — её `id`.
- [ ] 3.5. Разделение страницы `frontend/web/app/page.tsx` (427 строк, сейчас клиентский компонент):
  - Новый `frontend/web/app/HomeView.tsx` (`'use client'`): туда переносятся вспомогательные функции (`toActivityView`, `toLocationOption`, `toGuestPhoto`, `findNearestLocationId`) и всё нынешнее содержимое компонента. Свойства: `{ locationKeys: string[]; onSelectLocations: (keys: string[]) => void; fallback?: boolean }` (деструктурирование — `fallback = false`). `toLocationOption` возвращает `{ id, title, shortTitle }` (`shortTitle: vm.shortTitle` — слой из раздела 5 спеки). Состояние `selectedLocation` (`useState`) упраздняется, вместо него — производные величины:

```tsx
  const {
    locations,
    isLoading: locationsLoading,
    error: locationsError,
  } = useLocations();
  // Справочник загружен и пришёл; во время загрузки и после ошибки — нет.
  const dictionaryLoaded = !locationsLoading && !locationsError;
  const hasKeys = locationKeys.length > 0;
  const selectedLocations = useMemo(
    () => resolveLocationsByKeys(locationKeys, locations),
    [locationKeys, locations],
  );
  // Для одиночного селектора и окна «Рядом с вами»: одна знакомая студия.
  const selectedLocation = selectedLocations.length === 1 ? selectedLocations[0].id : null;
  const filterLabel = useMemo(
    () => locationFilterLabel({ hasKeys, selectedLocations, dictionaryLoaded }),
    [hasKeys, selectedLocations, dictionaryLoaded],
  );
  // Студия без ключа не выбирается и не показывается в селекторе.
  const locationOptions = useMemo(
    () => locations.filter((location) => location.shortTitle?.trim()).map(toLocationOption),
    [locations],
  );
```

  Отбор занятий: при одной знакомой студии — `getByDate(selectedDateStr, selectedLocation)`, иначе `getByDate(selectedDateStr, 'all')`; при двух и больше — затем `result.filter((s) => selectedIds.has(s.location.id))`, где `selectedIds` — `Set` идентификаторов знакомых студий; фильтр по тегу без изменений. Без мигания (спека, раздел 2): в запасном режиме (`fallback`) карточек нет — запасное содержимое не покажет общий каталог, даже если занятия придут до смены содержимого; на реальной странице, пока в адресе есть ключи и справочник не загружен, карточки тоже не показываются — `cards` пуст, даже если занятия пришли:

```tsx
  const showCards = !fallback && (!hasKeys || dictionaryLoaded);
  const cards = useMemo(
    () =>
      showCards
        ? filteredActivities.map((vm) => toCardProps(vm, selectedLocations.length !== 1))
        : [],
    [showCards, filteredActivities, selectedLocations],
  );
```

  Пилюля студии на карточке (`toCardProps`) показывается, когда знакомых студий не ровно одна. Обработчик выбора — единственный писатель адреса через свойство:

```tsx
  const handleSelectLocation = useCallback(
    (locationId: string | null) => {
      if (locationId === null) {
        onSelectLocations([]);
        return;
      }
      const key = locations.find((location) => location.id === locationId)?.shortTitle?.trim();
      onSelectLocations(key ? [key] : []);
    },
    [locations, onSelectLocations],
  );
```

  `Hero` получает прежние свойства (`locations={locationOptions}`, `selectedLocation`, `onSelectLocation={handleSelectLocation}`); `LocationFilter` — плюс `label={filterLabel}` и `active={hasKeys}`.
  - Новый `frontend/web/app/HomeUrlState.tsx`:

```tsx
'use client';

import { useTableUrlState } from '@memo/url-state';
import { HomeView } from './HomeView';

/** GH #708, раздел 1: единственный объявленный параметр главной страницы.
 * `arrayOf` — повторением параметра, как в админке; сам хук отбрасывает пустые
 * и слишком длинные значения, снимает повторы, держит не более 10. */
const HOME_URL_CONFIG = {
  locations: {
    kind: 'arrayOf',
    maxItems: 10,
    defaultValue: [],
    validate: (value: string) => value.length <= 50,
  },
} as const;

export function HomeUrlState() {
  const { state, update } = useTableUrlState(HOME_URL_CONFIG);

  return (
    <HomeView
      locationKeys={state.locations}
      onSelectLocations={(keys) => update({ locations: keys })}
    />
  );
}
```

  - `frontend/web/app/page.tsx` становится серверным компонентом (убрать `'use client'`): `export default function Page()` возвращает `<Suspense fallback={<HomeView locationKeys={[]} onSelectLocations={() => {}} fallback />}><HomeUrlState /></Suspense>` (встроенный скрипт добавляет Task 4).
- [ ] 3.6. `frontend/web/app/hooks/useSchedule.ts`: второй необязательный параметр `options: { enabled?: boolean } = {}`; в каждом из 4 запросов `useQueries` — `enabled: options.enabled ?? true`. Зачем: при каждом открытии `/` `HomeView` монтируется дважды — сначала запасное содержимое, потом реальное (спека, раздел 4). Запасное содержимое передаёт `enabled: false`, поэтому занятия (у них `staleTime: 0` — обновление при возврате на вкладку, #680) запрашивает только реальная страница: одно обращение за открытие при любой скорости загрузки, без порогов по времени. `staleTime`, `refetchInterval` и `refetchOnWindowFocus` не меняются. Вызов в `HomeView`: `useSchedule({ dateStart, dateEnd: dateEndStr, location: selectedLocation ?? undefined, tag: selectedTag ?? undefined }, { enabled: !fallback })`. В `frontend/web/app/hooks/__tests__/useSchedule.test.tsx` — тест: при `enabled: false` ни один запрос не отправляется.
- [ ] 3.7. Юнит-тесты `frontend/web/app/__tests__/page.test.tsx`: `renderHome()` отрисовывает `<HomeView locationKeys={[]} onSelectLocations={vi.fn()} />` (импорт `HomeView` вместо `Home`); существующие тесты остаются. Добавить мок `vi.mock('@memo/url-state', …)`: `useTableUrlState(config)` запоминает конфигурацию и возвращает `{ state: { locations: mockKeys }, update: mockUpdate, navigate: vi.fn() }`. Новые тесты:
  - `HomeUrlState` вызывает хук с конфигурацией ровно из одного параметра `locations` (`kind: 'arrayOf'`, `maxItems: 10`, `defaultValue: []`, `validate` — функция); выбор «Гранд Отель Поляна» → `mockUpdate` вызван с `{ locations: ['grand'] }`; «Все локации» → `{ locations: [] }`.
  - Без мигания: `locationKeys={['grand']}`, справочник `isLoading: true` → названий карточек в документе нет; справочник загружен — карточка только этой студии.
  - Запасной режим: `<HomeView … fallback />` при пришедших занятиях (`getByDate` возвращает расписание) — карточек в документе нет; у `useSchedule` запрошен `enabled: false`.
  - Два ключа `['alpika', 'grand']` → карточки обеих студий, подпись пилюли «Гранд Отель Поляна, Альпика»; незнакомый ключ `['old-name']` → все карточки, подпись «Все локации»; студия без `shortTitle` отсутствует в списке селектора.
  - Проверки: `cd frontend/web && pnpm run test -- app/__tests__/page.test.tsx app/ui/__tests__/LocationFilter.test.tsx app/lib/__tests__/location-link.test.ts app/hooks/__tests__/useSchedule.test.tsx` — зелёные; `pnpm run lint`, `pnpm run type-check`, `pnpm run build` (статическая сборка) — зелёные.
- [ ] 3.8. E2E — новый `frontend/web/e2e/location-link.spec.ts`, сценарии 1–7 спеки, проект `e2e` (desktop 1280×720, UTC). Анонимный посетитель: `test.use({ storageState: { cookies: [], origins: [] } })` (образец отказа от сессии — `locations-web-visibility.spec.ts`). Подмена ответов — один `route.fulfill({ json })` на маршрут до `page.goto` (образец — `mockScheduleRoutes` в `activity-tag-filter.spec.ts`; подмена переживает перезагрузку): справочник `GET /api/v1/public/locations` — 3 студии с ключами `grand` («Гранд Отель Поляна»), `alpika` («Альпика»), `1389` («Поляна 1389»); занятия — по одному на студию на сегодня, у каждой своё занятие-услуга с уникальным заголовком `h3` («Занятие grand», «Занятие alpika», «Занятие 1389»). Пилюля — `page.getByTestId('location-filter-trigger')`; пункт списка — `page.getByRole('button', { name: <название>, exact: true })`; ключи адреса — `new URL(page.url()).searchParams.getAll('locations')`. Каждый сценарий — отдельный тест со своим открытием страницы:
  1. `/?locations=grand`: подпись «Гранд Отель Поляна»; «Занятие grand» видно, «Занятие alpika» — 0; обращения к `/api/v1/public/locations` и к `/api/v1/public/activities` за открытие страницы — по одному (счётчик `page.on('request')`, установлен до `goto`).
  2. `/` → выбор «Альпика»: адрес — `['alpika']`, подпись «Альпика»; `window.scrollY` до и после выбора одинаков.
  3. `/?locations=grand` → `page.reload()`: подпись «Гранд Отель Поляна».
  4. `/` → «Альпика» → «Гранд Отель Поляна» → `page.goBack()`: «Альпика», и метка `window.__memo708 = 1`, поставленная перед «назад», сохранилась (страница не перезагружалась); `page.goForward()` → «Гранд Отель Поляна».
  5. `/?locations=grand` → в списке «Все локации»: параметра в адресе нет, видны все 3 занятия.
  6. `/?locations=old-name`: подпись «Все локации», 3 занятия; `/?locations=old-name&locations=grand`: только «Занятие grand», адрес не переписан (оба ключа на месте).
  7. `/?locations=alpika&locations=grand`: 2 занятия, подпись «Гранд Отель Поляна, Альпика»; выбор «Альпика» → `['alpika']`; `page.goBack()` → снова два ключа и два занятия.
- [ ] 3.9. Тестовые данные двух старых сценариев сайта — привести к новым правилам:
  - `frontend/web/e2e/fixtures/location-visibility-pair.ts` — в `INSERT INTO locations` добавить `short_title` обеим студиям пары (уникальные латинские ключи, например `e2e-601-hidden`, `e2e-601-visible`): студия без ключа в селектор не попадает, поэтому без правки падают US-2 и US-4 сценария `locations-web-visibility.spec.ts`;
  - `frontend/web/e2e/activity-tag-filter.spec.ts` — в подмену `GET /api/v1/public/locations` (строка с `id: 'loc-713'`) добавить `short_title` (например `'arb'`): клиентская схема требует это поле, без него запрос справочника отклоняется, а `useSchedule` при ошибке словаря отдаёт пустое расписание — без правки падают сценарии 1–3.
- [ ] 3.10. Проверки E2E: `bash frontend/web/scripts/test-e2e.sh e2e/location-link.spec.ts` — 7 из 7; полный прогон всех сценариев сайта — `bash frontend/web/scripts/test-e2e.sh` без аргументов — зелёный; `cd frontend/web && pnpm run test` — полный прогон vitest сайта зелёный.
- [ ] 3.11. Риск R1 спеки — мигание баннера при смене запасного содержимого на реальное. На работающем e2e-стеке открыть `/` и 5 раз перезагрузить страницу, следя за баннером. Заметного мигания нет — шаг завершён. Есть — в этой же задаче вынести фон баннера за Suspense-границу: в `page.tsx` вне границы отрисовать контейнер баннера той же высоты (`36svh`, минимум `240px`, максимум `300px`, `relative overflow-hidden`) с тем же `<img src="/images/public/wallpaper/main.jpeg" data-testid="hero-bg">` (классы `absolute inset-0 w-full h-full object-cover`), а из `frontend/web/app/sections/Hero.tsx` картинку убрать; e2e `hero-background.spec.ts` остаётся зелёным.
- [ ] 3.12. Коммит: `feat(708): сайт — выбранные студии в адресе главной, ключ — короткое название; открытие по ссылке без мигания`.

### Dispatch:

1. Публичная схема в `@memo/api-client`, модель представления, `location-link.ts` с тестами — @frontend-coder — верификация: `location-link.test.ts`, `schemas.test.ts` пакета, `useLocations.test.tsx` — зелёные.
2. Разделение страницы (`page.tsx`, `HomeUrlState`, `HomeView`), `LocationFilter`, запасной режим и параметр `enabled` в `useSchedule`, юнит-тесты, проверка риска R1 на стенде (шаг 3.11) — @frontend-coder — верификация: `page.test.tsx`, `LocationFilter.test.tsx`, `useSchedule.test.tsx` зелёные; `pnpm run lint`, `pnpm run type-check`, `pnpm run build` в `frontend/web` зелёные; баннер при перезагрузках не мигает (если мигал и фон вынесен — `hero-background.spec.ts` зелёный).
3. E2E `location-link.spec.ts`, сценарии 1–7, и тестовые данные двух старых сценариев (шаг 3.9) — @tester — верификация: `bash frontend/web/scripts/test-e2e.sh e2e/location-link.spec.ts` зелёный; полный прогон web e2e — `bash frontend/web/scripts/test-e2e.sh` без аргументов — зелёный; `pnpm run test` в `frontend/web` (полный прогон) зелёный.

### DoD

- E2E test for scenarios 1–7 passes (RED-GREEN-REFACTOR) — без утверждений о прокрутке, их добавляет Task 4.
- Селектор выбирает одну студию; «назад» и «вперёд» идут по выборам; незнакомый ключ даёт общий каталог; адрес при открытии не переписывается.
- За открытие страницы — по одному обращению к справочнику и к занятиям.
- Машинные визуальные проверки спеки 1 и 2 — зелёные на гейте конвейера: кнопка выбора студии помечена `data-testid="location-filter-trigger"`; без параметров в адресе на ней текст «Все локации».
- На стенде баннер не мигает при открытии `/` (риск R1); если мигал — фон вынесен за границу в этой же задаче.

---

## Task 4: Сайт — прокрутка к расписанию

### Classification: standard

Больше 5 файлов: новый модуль скрипта и его тест, `page.tsx`, `HomeUrlState.tsx`, `HomeView.tsx`, `page.test.tsx`, e2e-файл.

### Required Docs

- Спека #708, раздел 3 (прокрутка) и раздел 2 (запасное содержимое).
- `frontend/web/e2e/mk-card-location.spec.ts` — образец утверждений по геометрии (`boundingBox`) в e2e сайта.

### Steps

- [ ] 4.1. Новый `frontend/web/app/lib/location-link-scroll.ts` — текст встроенного скрипта (отдельный модуль, потому что файл страницы может экспортировать только имена, известные Next.js):

```ts
/** GH #708, раздел 3: прокрутка к расписанию на первой же отрисовке — встроенный
 * <script> в статическом HTML, он выполняется при разборе страницы (после
 * стилей, до скриптов приложения). try/catch — ошибка не задевает страницу;
 * history.scrollRestoration = 'manual' — иначе перезагрузка вернёт позицию
 * браузера вместо нашей. app/page.tsx вставляет его через
 * dangerouslySetInnerHTML; после подключения скриптов HomeUrlState повторяет
 * прокрутку один раз — второй слой на случай, когда скрипт не сработал. */
export const LOCATION_LINK_SCROLL_SCRIPT = `(function(){try{var k=new URLSearchParams(window.location.search).getAll('locations'),i;for(i=0;i<k.length;i++){if(k[i].trim()){break;}}if(i===k.length){return;}history.scrollRestoration='manual';var t=document.getElementById('schedule');if(t){t.scrollIntoView();}}catch(e){}})();`;
```

- [ ] 4.2. `frontend/web/app/page.tsx`: импорт `LOCATION_LINK_SCROLL_SCRIPT`; после границы — `<script id="location-link-scroll" dangerouslySetInnerHTML={{ __html: LOCATION_LINK_SCROLL_SCRIPT }} />` (после содержимого страницы — элемент расписания уже разобран).
- [ ] 4.3. `frontend/web/app/HomeView.tsx`: «липкому» блоку расписания добавить `id="schedule"` и `data-testid="schedule-section"` (`<div id="schedule" data-testid="schedule-section" className="sticky top-0 h-[100dvh] flex flex-col bg-surface">`).
- [ ] 4.4. `frontend/web/app/HomeUrlState.tsx` — дублирующий слой: один раз за появление страницы, если в адресе есть непустой ключ; читает адрес сам, поэтому у эффекта нет зависимостей:

```tsx
import { useEffect } from 'react';
…
  useEffect(() => {
    const hasKeys = new URLSearchParams(window.location.search)
      .getAll('locations')
      .some((value) => value.trim());
    if (!hasKeys) return;
    document.getElementById('schedule')?.scrollIntoView();
  }, []);
```

- [ ] 4.5. Тесты. Новый `frontend/web/app/lib/__tests__/location-link-scroll.test.ts`: `window.history.pushState({}, '', '/?locations=grand')`, `HTMLElement.prototype.scrollIntoView = vi.fn()`, выполнить `new Function(LOCATION_LINK_SCROLL_SCRIPT)()` → `scrollIntoView` вызван на элементе с `id="schedule"` (заранее добавленному в `document.body`), `history.scrollRestoration === 'manual'`; без параметра и с `?locations=` — не вызван. `frontend/web/app/__tests__/page.test.tsx`: `HomeView` отрисовывает элемент `id="schedule"` с `data-testid="schedule-section"`; `HomeUrlState` с ключами вызывает `scrollIntoView` один раз, без ключей — не вызывает.
- [ ] 4.6. E2E `frontend/web/e2e/location-link.spec.ts`: вспомогательная функция `expectScheduleOnScreen(page)` — `await page.evaluate(() => document.fonts.ready)`, `await page.waitForLoadState('networkidle')`, затем `boundingBox()` элемента `schedule-section`: `Math.abs(box.y) <= 2`. Вызвать в сценарии 1 (после утверждений о студии), в сценарии 3 (после открытия и после перезагрузки), в сценарии 6 (на обеих страницах). В сценарии 2 прежнее сравнение `scrollY` остаётся.
- [ ] 4.7. Проверки: юнит — как в 3.7 плюс `app/lib/__tests__/location-link-scroll.test.ts`; E2E — `bash frontend/web/scripts/test-e2e.sh e2e/location-link.spec.ts` — 7 из 7; `pnpm run build` в `frontend/web` — зелёный.
- [ ] 4.8. Коммит: `feat(708): сайт — прокрутка к расписанию при открытии по ссылке (встроенный скрипт и второй слой)`.

### Dispatch:

1. Модуль скрипта и его тест (4.1, 4.5 — тест `location-link-scroll.test.ts`) — @frontend-coder — верификация: `location-link-scroll.test.ts` зелёный.
2. Вставка скрипта в страницу, якорь блока расписания, дублирующий слой, юнит-тесты страницы (4.2–4.5) — @frontend-coder — верификация: `page.test.tsx` зелёный; `pnpm run lint`, `pnpm run type-check`, `pnpm run build` в `frontend/web` зелёные.
3. Утверждения о прокрутке в E2E (4.6) — @tester — верификация: `bash frontend/web/scripts/test-e2e.sh e2e/location-link.spec.ts` — 7 из 7.

### DoD

- E2E test for scenarios 1, 3 and 6 passes (RED-GREEN-REFACTOR) — с утверждениями о прокрутке: верх блока расписания совпадает с верхним краем экрана (допуск 2 px).
- Прокрутки нет при смене фильтра на открытой странице (сценарий 2).
- `data-testid="schedule-section"` на месте — третья машинная визуальная проверка спеки исполняется конвейером.

---

## Task 5: Админка — форма студии и отказ «ключ занят»

### Classification: standard

Больше 5 файлов: конфигурация полей, форма и её тест, таблица с обработчиками и её тест, `parseApiError.ts` и его тест, схема записи в `@memo/api-client` и её тест, e2e-фабрика и 2 e2e-файла.

### Required Docs

- `docs/domain-rules/locations.md` — поля `short_title` и `is_public`, таблица паритета клиент-сервер.
- `docs/design-system.md` — сообщение под полем и всплывающее сообщение в админке (существующие компоненты, новая разметка не нужна).
- Спека #708, раздел 6 и сценарий 8.
- Скилл `vitest-playwright-patterns`.

### Steps

- [ ] 5.1. `frontend/admin/app/(main)/locations/components/locationFields.tsx`: у поля `short_title` подсказка `'Например: grand'` (было `'Например: Гранд'`); подпись поля без изменений.
- [ ] 5.2. `frontend/admin/app/(main)/locations/components/LocationModal.tsx`, функция `validate` — после цикла по полям (формат — всегда; обязательность — при включённой видимости, правило сервера):

```tsx
    // GH #708: the link key mirrors the server rule (domain rules, locations.md):
    // format always — charset and the 50-char ceiling, the server rule;
    // required when the studio is shown on the site.
    const shortTitle = String(formData.short_title ?? '').trim();
    if (shortTitle.length > 50 || (shortTitle && !/^[A-Za-z0-9-]+$/.test(shortTitle))) {
      newErrors.short_title = 'Только латинские буквы, цифры и дефис';
    } else if (!shortTitle && formData.is_public === true) {
      newErrors.short_title =
        'Заполните короткое название — по нему студия находится в ссылках на сайт';
    }
```

- [ ] 5.3. Форма остаётся открытой при отказе сервера. Сегодня обработчики `handleEdit` и `handleCreateSubmit` в `frontend/admin/app/(main)/locations/components/LocationsTable.tsx` показывают всплывающее сообщение и не пробрасывают ошибку, поэтому `handleSubmit` формы доходит до `onClose()` и закрывает окно. В обоих обработчиках после `showToast(parseApiError(err).message, 'error')` добавить `throw err;` — форма остаётся открытой с введёнными значениями при любом отказе сервера (сценарий 8 спеки: отказ по занятому ключу — форма открыта; решение владельца на гейте C, 04.12 — вариант A: при любом отказе).
- [ ] 5.4. `frontend/admin/app/lib/api/parseApiError.ts`, `CODE_DEFAULTS`: после `LOCATION_NOT_FOUND` — `LOCATION_SHORT_TITLE_TAKEN: 'Студия с таким коротким названием уже есть'`. `frontend/admin/__tests__/parseApiError.test.ts` — тест: ошибка с этим кодом и любым текстом сервера даёт этот текст (образец — проверка `SPECIALTY_TITLE_TAKEN`).
- [ ] 5.5. Паритет клиент-сервер: `packages/api-client/src/schemas.ts`, `LocationCreateSchema`: `short_title: z.string().trim().regex(/^[A-Za-z0-9-]*$/).max(50).optional().default('')` (пустое — «не задано»; `LocationUpdateSchema` наследует через `.strict()`; правило то же, что у сервера, — `^[A-Za-z0-9-]{1,50}$`). `packages/api-client/src/schemas.test.ts`: `'  grand '` → `'grand'`; `'Гранд'` и 51 знак — ошибка схемы.
- [ ] 5.6. Юнит-тесты. `frontend/admin/__tests__/LocationModal.test.tsx`: в существующих отрисовках с отправкой при включённой видимости заполнить «Короткое название»; новые — кириллица в ключе и 51 знак латиницей → сообщение «Только латинские буквы, цифры и дефис», `onSubmit` не вызван; видимость включена, ключ пуст → «Заполните короткое название — по нему студия находится в ссылках на сайт», `onSubmit` не вызван; видимость выключена, ключ пуст → `onSubmit` вызван. `frontend/admin/__tests__/LocationsTable.test.tsx`: отказ сервера при создании — показано сообщение об ошибке и промис обработчика завершается ошибкой (окно остаётся открытым).
- [ ] 5.7. E2E-фабрика `frontend/admin/e2e/fixtures/factories.ts`, `createTestLocation`: в тело по умолчанию добавить уникальный ключ — `short_title: \`loc-${uid().replace(/_/g, '-')}\`` (вид `loc-e2e-<время>-<номер>`: `uid()` считает вызовы, потому ключ уникален; подчёркивания заменены — ключ их не допускает). Фабрикой пользуются 9 e2e-файлов — правки в них не нужны. `frontend/admin/e2e/capacity-range.spec.ts`, `saveWithTitleAndCapacity`: заполнить `dialog.getByLabel('Короткое название')` уникальным значением `\`cap-${Date.now()}-${capacity}\`` (студия создаётся с включённой видимостью). `frontend/admin/e2e/locations-web-hidden.spec.ts` проходит без правок: US-1 создаёт студию скрытой (без ключа — разрешено), US-4 включает видимость студии из фабрики — у той уже есть ключ.
- [ ] 5.8. E2E сценарий 8 — новый `test.describe` в `frontend/admin/e2e/locations-crud.spec.ts` (импорты и `cleanup` — как в `locations-web-hidden.spec.ts`; кнопка добавления — `page.getByText('+ Добавить локацию')`; сообщение об ошибке — `page.getByTestId('toast-error')`):
  1. Занятый ключ: фабрика создаёт студию с ключом `taken`; в форме создания заполнить название, «Короткое название» = `TAKEN` (другой регистр), вместимость; «Сохранить» → ответ `POST /api/v1/locations` — 409, сообщение содержит «Студия с таким коротким названием уже есть», окно формы (`page.getByRole('dialog')`) остаётся видимым. Удалить студию-владельца ключа через `cleanup`.
  2. Кириллица в ключе («Гранд») → под полем текст «Только латинские буквы, цифры и дефис»; `POST` не отправлялся (счётчик `page.on('request')`).
  3. Видимость включена (по умолчанию), ключ пуст → под полем «Заполните короткое название — по нему студия находится в ссылках на сайт»; `POST` не отправлялся.
- [ ] 5.9. Проверки: юнит — `cd frontend/admin && pnpm run test -- LocationModal LocationsTable parseApiError` и тесты схем пакета; E2E — `pnpm exec playwright test --project=e2e e2e/locations-crud.spec.ts e2e/capacity-range.spec.ts e2e/locations-web-hidden.spec.ts --workers=1`; полный прогон `pnpm exec playwright test --project=e2e --workers=1`.
- [ ] 5.10. Коммит: `feat(708): админка — короткое название в форме студии: подсказка, проверки, форма открыта при отказе сервера, текст отказа 409`.

### Dispatch:

1. Форма (подсказка, 2 проверки, открытая форма при отказе сервера), текст отказа в `parseApiError`, паритет схемы записи, юнит-тесты — @frontend-coder — верификация: `LocationModal.test.tsx`, `LocationsTable.test.tsx`, `parseApiError.test.ts`, `schemas.test.ts` пакета — зелёные; `pnpm run lint`, `pnpm run type-check` в `frontend/admin` и `packages/api-client` — зелёные.
2. E2E: фабрика с ключом, `capacity-range.spec.ts`, сценарий 8 в `locations-crud.spec.ts` — @tester — верификация: 3 файла из 5.9 зелёные; полный прогон admin e2e зелёный.

### DoD

- E2E test for scenario 8 passes (RED-GREEN-REFACTOR).
- Тексты проверок — под полем; отказ 409 — всплывающим сообщением над открытой формой.

---

## Task 6: Перенаправления #710 — общее правило

### Classification: small

2 файла конфигурации и ручная проверка.

### Required Docs

- Спека #708, раздел 7 и риск R5.
- `deploy/verify-edge.sh` (заголовок) — что и в каком порядке проверяет страж: сверка двух конфигураций, сборка образа, `nginx -t` для обеих, живой запрос.
- `docs/domain-rules/locations.md`, раздел «Ссылка на расписание студий» — контракт перенаправления.

### Steps

- [ ] 6.1. `deploy/nginx.conf`: три блока `location = /booking_grand`, `location = /booking_1389`, `location = /booking_alpika` заменить одним правилом; блок `location = /pay_*` не трогать. Комментарий над правилом переписать: одно общее правило для напечатанных QR-кодов; ключи студий живут только в базе (`locations.short_title`), конфигурация от их значений не зависит; незнакомое слово сайт игнорирует (общий каталог); 302 намеренно — браузеры не кэшируют цель; запроса с завершающим слэшем нет (решение владельца 04.12).

```nginx
    location ~ ^/booking_([A-Za-z0-9-]+)$ {
        return 302 /?locations=$1;
    }
```

- [ ] 6.2. `deploy/nginx.smoke.conf`: та же замена тем же текстом (дословное зеркало, коммент «Short links (GH #710)» обновить).
- [ ] 6.3. Проверки. `deploy/verify-edge.sh` из корня — зелёный (страж синхронности двух конфигураций, сборка образа, `nginx -t` для обеих, выдача сайта). Ключей в конфигурации не осталось: `grep -n -E "grand|1389|alpika" deploy/nginx.conf deploy/nginx.smoke.conf` — только строки `location = /pay_*`. Живые запросы в контейнере (образ `memo-edge:test` собирает страж; шаги — как в ступени 5/6 стража: `docker run -d --name memo-708-redirects memo-edge:test`, `docker cp deploy/nginx.smoke.conf memo-708-redirects:/etc/nginx/conf.d/default.conf`, `docker restart memo-708-redirects`; запрос — `docker exec memo-708-redirects curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://127.0.0.1<путь>'`; по окончании `docker rm -f memo-708-redirects` — это временный контейнер проверки, не сервис):

  | Путь | Ожидание |
  |---|---|
  | `/booking_grand` | `302` и адрес назначения `/?locations=grand` |
  | `/booking_1389` | `302` и `/?locations=1389` |
  | `/booking_alpika` | `302` и `/?locations=alpika` |
  | `/pay_grand` | как до правки: `302` на страницу ЮKassa |
  | `/booking_` (без слова) | `200` — общая страница сайта |
  | `/booking_grand/` (слэш в конце) | `200` — общая страница сайта |

- [ ] 6.4. Коммит: `fix(710): перенаправления записи — одно общее правило /booking_<слово> → /?locations=<слово> (#708)`.

### DoD

- Обе конфигурации проходят `nginx -t` и страж синхронности; 3 старых адреса отвечают 302 с новым адресом назначения; в конфигурации нет ни одного ключа студии.

---

## Перед развёртыванием — шаги владельца (вне задач реализации)

Порядок обязателен (спека, раздел «Порядок, зависимости и релиз»). До этих шагов версию с уникальным индексом на бой не выкладывать.

1. В админке на бою задать коротким названиям студий латинские ключи — у всех студий, включая архивные: русские значения не пройдут новую проверку формата при следующем сохранении записи. Можно сделать заранее: действующая форма принимает любые значения. Чтобы старые напечатанные QR-коды вели на свои студии, ключи трёх студий должны совпасть со словами старых ссылок: `grand`, `1389`, `alpika`.
2. Проверить боевые данные тремя запросами только на чтение (SQLite, таблица `locations`); каждый должен вернуть 0 строк. Запросы повторяют выражение и условие индекса:

   - повторы без учёта регистра и крайних пробелов: `SELECT lower(trim(short_title)), count(*) FROM locations WHERE short_title IS NOT NULL AND trim(short_title) <> '' GROUP BY 1 HAVING count(*) > 1;`
   - показанные на сайте без ключа: `SELECT id, title FROM locations WHERE is_public = 1 AND (short_title IS NULL OR trim(short_title) = '');`
   - недопустимые значения: `SELECT id, title, short_title FROM locations WHERE short_title IS NOT NULL AND trim(short_title) <> '' AND (short_title GLOB '*[^A-Za-z0-9-]*' OR short_title <> trim(short_title) OR length(short_title) > 50);`

   Почему порядок обязателен: третий запрос гарантирует, что остались только латинские значения — на латинице сравнение без учёта регистра в запросе и в индексе совпадает. Пустые значения миграция приведёт к «не задано» сама. При наличии дублей миграция индекса не выполнится, поэтому проверка — до развёртывания.

Развёртывание: версия с #708 и переписанными перенаправлениями (Task 6) доставляется на сервер до перевода домена — перенаправления, стоящие на сервере сейчас, ведут на цель `/?location=<название>`, которую сайт не понимает.

Приёмка готового (один раз, вручную; риск R2 спеки): мгновенность прокрутки к расписанию при открытии по ссылке на телефоне или при замедленной сети. Машинной проверкой этот случай не покрывается — момент «до первой отрисовки» браузер не гарантирует.

## Соответствие спеке

| Спека | Задача |
|---|---|
| Раздел 1 — адрес, подпись пилюли, селектор, служебные подписи | Task 3 (кнопка), Task 4 (блок расписания) |
| Раздел 2 — открытие без мигания | Task 3 |
| Раздел 3 — прокрутка к расписанию | Task 4 |
| Раздел 4 — пакет, Suspense-граница, без повторных запросов | Task 1, Task 3 (граница и запрос занятий), Task 4 (скрипт в границе) |
| Раздел 5 — сервер и справочник | Task 2; справочник на сайте (`@memo/api-client`, модель представления) — Task 3 |
| Раздел 6 — админка | Task 5 |
| Раздел 7 — перенаправления | Task 6 |
| Раздел 8 — правила домена | Дополнены вместе со спекой; исполнитель сверяет тексты с кодом |
| Сценарии 1–7 | Task 3 (E2E), прокрутка сценариев 1, 3, 6 — Task 4 |
| Сценарий 8 | Task 2 (ответы сервера), Task 5 (форма, E2E админки) |
| Visual Compliance Checks — 3 машинные проверки | Task 3 (кнопка и её подпись без параметров), Task 4 (блок расписания); исполняются скриптом конвейера |
| «Порядок, зависимости и релиз» | Раздел «Перед развёртыванием — шаги владельца» |
| Риски R1–R4 | R1 — шаг 3.11; R2 — приёмка (раздел «Перед развёртыванием»); R3 — шаг 2.8, арбитр — полный прогон серверных тестов; R4 — шаг владельца 1 |

## Замечания вне скоупа (в задачи не входят)

- Форма направлений (`SpecialtiesTable.tsx`) при отказе сервера закрывается так же, как форма студии до этой правки.
- Загрузчик боевых данных из CSV (`backend/src/seed/reference.py`, `_apply_locations`) пишет строки напрямую в базу, минуя схемы: формат ключа на этом пути не проверяется, повтор ключа останавливает загрузку ошибкой индекса.
- CI не запускает `deploy/verify-edge.sh` — проверка конфигурации nginx в деплой-пайплайне остаётся задачей #716.
