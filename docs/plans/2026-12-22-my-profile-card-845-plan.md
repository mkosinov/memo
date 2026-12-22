# #845 — план: карточка сотрудника в плашке и вкладки «Мои данные»

## Goal

Реализовать US-1–US-7 спеки `docs/specs/2026-12-21-my-profile-card-845-design.md` (рев. 5, утверждена владельцем).

Статус: проверен OpenCode `plan-reviewer`; замечания (композиция `get()`, grep, доменные правила и докстринги, поведение модалки, `AuthGate`, формат Dispatch) внесены.

## Architecture

Бэкенд: отдельный read-only `ProfileService._card` для отображения (архивная карточка тоже), `_context` остаётся путём записи; `master` удаляется из логина и профиля; добавляется `positions`. Клиент: `AuthContext` пишет снимок сессии атомарно из цепочки whoami → профиль, `UserMenu` читает `card`; `StaffModalTabs` выносится в `shared/Tabs` и используется обеими модалками. Миграций БД нет.

## Tech Stack

FastAPI, Pydantic, SQLAlchemy async, pytest; Next.js/React, TanStack Query, Zod, Vitest, Playwright. Новых зависимостей нет.

## Порядок и исполнитель

Task 1 → 2 → 3 → 5; Task 4 независим, но до Task 5; Task 6 последним. Исполняет Claude в этом чате (решение владельца), последовательно, в одной ветке `feat/845-staff-card-mydata-tabs` в worktree через `.opencode/scripts/create-worktree.sh`. Метки `@executor`/`@tester` означают роли, а не запуск субагентов. Ветка целиком зелёная только после Task 3 (контракт меняется в Task 1), поэтому PR один. Черновик `fast-track/mydata-tabs-plate-name` — только справочный материал, в ветку не мержится и без команды владельца не удаляется.

## Task 1: Контракт `/my` и логина

- **Класс:** standard. **User Scenarios:** US-1, US-2, US-3, US-5, US-6.
- **Required Docs:** спека §2, §3.1–3.3, Tests (T1–T7); `docs/domain-rules/{profile,auth,staff,service-layer}.md`.
- **Файлы:** `backend/src/{services/profile.py,schemas/my.py,schemas/auth.py,api/v1/my.py,auth/router.py}`; `backend/tests/{test_api_my_staff_branches.py,test_auth_api.py,test_auth_change_password.py,test_auth_guards.py,test_auth_login_phone_reduction.py}`.
- **Первый шаг:** исчерпывающий grep тестов, фикстур и кода, привязанных к снапшоту `master` (`MasterSnapshot*`, `me.master`, `prof.master`, `master: null|undefined` в состоянии `AuthContext`), включая `frontend/web` и `packages/*`; список распределить по Task 1–3 и 6. Мастер-секцию `master` в схемах staff не трогать.
- `ProfileService`: `get()` берёт из `_card()` имя, фамилию, аватар, `positions` и `has_staff = card is not None and card.is_active` (единственный расчёт), из `_context()` — `has_master`, `specialties`, путь записи; `_to_response` принимает карточку отдельным аргументом.
- Сначала тесты T1–T7d, затем код. `test_login_master_returns_linked_master_snapshot` (`test_auth_api.py:202`) заменяется на T6; два `test_master_snapshot_*` удаляются (T6b). `_card`: `Staff.user_id == user_id` без `is_active`; должности `ORDER BY title, id`. В `_build_me_response` остаётся чтение `User.email`. Обновить докстринги и комментарии: `schemas/{auth,my}.py`, `api/v1/my.py`, `auth/router.py`, `services/profile.py`, комментарии тестов логина. T7a–d живут в `test_auth_guards.py` или, если там уже лежит проверка архивного логина, в `test_auth_login_phone_reduction.py`.
- **Готово:** `cd backend && uv run pytest tests/test_api_my_staff_branches.py tests/test_auth_api.py tests/test_auth_change_password.py tests/test_auth_guards.py tests/test_auth_login_phone_reduction.py` зелёный; `grep -rn MasterSnapshot backend/src` пуст.

### Dispatch:

1. `@tester`: grep и тесты T1–T7d; проверка — новые тесты контракта падают по ожидаемой причине (T7a–c фиксируют существующее поведение и зелёные).
2. `@executor backend`: схемы, сервис, роутеры, докстринги; проверка — команда из «Готово».


## Task 2: Схемы api-client

- **Класс:** small. **User Scenarios:** US-1, US-5.
- **Required Docs:** спека §3.4, Tests (api-client).
- **Файлы:** `packages/api-client/src/{schemas.ts,schemas.test.ts}`, `index.ts` при реэкспорте.
- Удалить `MasterSnapshotSchema`/`MasterSnapshot` и поле `master` в `AuthMeSchema`, `MyStaffProfileSchema` (не путать с мастер-секцией `master` в схемах staff — она остаётся). `positions: z.array(z.string()).nullable().default(null)` в базовой схеме профиля. Переписать тесты снапшота. Обновить комментарии о снапшоте в `schemas.ts`.
- **Готово:** `pnpm --filter @memo/api-client test` и `type-check` зелёные.

## Task 3: `AuthContext` и плашка

- **Класс:** standard. **User Scenarios:** US-1, US-2, US-3, US-7.
- **Required Docs:** спека §3.4, Tests (админка); `frontend/admin/contexts/AuthContext.tsx`.
- **Файлы:** `contexts/AuthContext.tsx`, `app/components/layout/UserMenu.tsx`, тесты `AuthContext`, `UserMenu`, `Menubar`, `LoginPage`, `MainLayoutGuard`, фикстуры `master: null|undefined` полного состояния AuthContext (`__tests__/helpers/{mockContexts,mockData}.ts`, `MobileHeader.test.tsx` и остальные по grep).
- `master` → `card`; `login`: `apiLogin` → `++refreshSeq` → `fetchStaffSnapshot` → одна запись; любой сбой → `apiLogout`, `resetSession`, выброс (если seq устарел — только выброс). `data-testid="user-menu-name"`; `useMyProfile` в `UserMenu` не вызывается. Обновить комментарии в `AuthContext.tsx`. Тест `AuthGate`: спиннер при `loading`, оболочка и `card` только при `authenticated`.
- **Готово:** `pnpm --filter admin exec vitest run AuthContext AuthGate UserMenu Menubar LoginPage MainLayoutGuard` зелёный.

### Dispatch:

1. `@tester`: тесты логина, `card`, плашки и `AuthGate`; проверка — новые тесты `card` падают.
2. `@executor frontend`: контекст, меню, фикстуры; проверка — команда из «Готово».


## Task 4: Общий `shared/Tabs`

- **Класс:** standard. **User Scenarios:** US-4 (поведение модалки сотрудника из #825 сохраняется).
- **Required Docs:** спека §5; `docs/specs/2026-12-20-staff-account-825-design.md` (вкладки).
- **Файлы:** новые `app/components/shared/Tabs.tsx` и `__tests__/Tabs.test.tsx`; `app/(main)/staff/components/StaffModal.tsx`; удалить `StaffModalTabs.tsx`.
- Перенос без изменения поведения: ручная активация, равные колонки по числу вкладок, `idPrefix="staff"`.
- **Готово:** тест `Tabs` и `StaffModal.test.tsx` зелёные, ожидания `StaffModal` не менялись.

### Dispatch:

1. `@executor frontend`: компонент, тест, перевод `StaffModal`; проверка — `pnpm --filter admin exec vitest run Tabs StaffModal`.


## Task 5: Вкладки и поля «Мои данные»

- **Класс:** standard. **User Scenarios:** US-2, US-3, US-4, US-5.
- **Required Docs:** спека §4, §5, Tests (`MyDataModal`), Visual Compliance Checks.
- **Файлы:** `app/components/modal/MyDataModal.tsx`, `myDataFields.ts` при необходимости, `__tests__/MyDataModal.test.tsx`.
- Три вкладки на `shared/Tabs`, панели через `hidden`; read-only поля `disabled`; должности, телефон, почта, цвет; режим `has_staff=false`; `fullScreenOnMobile` (проверить сочетание с собственной обёрткой-оверлеем модалки, чтобы не было двойного фона); валидация открывает «Основное» и фокусирует поле, ошибка снимается при исправлении и переживает переключение вкладок.
- При `has_staff=false` «Сохранить» отправляет только `_PROFILE_FIELDS`; кнопок аватара нет, отдельный текст для 422 не нужен. Ошибки сервера при сохранении и чтении профиля показываются как сейчас, без смены вкладки. Сохраняются confirm при закрытии с изменениями и порядок Escape (календарь раньше модалки); смена вкладки закрывает календарь. Все пункты покрываются тестами из спеки.
- **Готово:** тесты `MyDataModal` зелёные; все `data-testid` из Visual Compliance присутствуют.

### Dispatch:

1. `@tester`: компонентные тесты по спеке; проверка — тесты новых вкладок падают.
2. `@executor frontend`: модалка; проверка — `pnpm --filter admin exec vitest run MyDataModal`.


## Task 6: E2E и полная проверка

- **Класс:** standard. **User Scenarios:** US-1–US-7.
- **Required Docs:** спека User Scenarios, Tests (E2E), Visual Compliance Checks.
- **Файлы:** `frontend/admin/e2e/{cabinet.spec.ts,master-role-smoke.spec.ts,fixtures/factories.ts}`.
- S6 обновить, S7–S12 добавить; `master-role-smoke.spec.ts:61` перевести на `first_name`/`last_name`; `staff-modal-tabs-mobile` остаётся зелёным. `master:` в фабриках staff — мастер-секция, не снапшот.
- `profile.md`/`auth.md`/`staff.md` уже обновлены вместе со спекой (c80fa508); если реализация расходится с ними, исправить их в этой же ветке.
- **Готово:** полный прогон ниже зелёный, визуальные проверки пройдены, PR открыт с `Closes #845`; мерж только по зелёному CI, без `--auto`.

### Dispatch:

1. `@executor frontend`: E2E S6–S12, фабрики, `master-role-smoke`, выравнивание доменных правил; проверка — `pnpm --filter admin exec playwright test cabinet.spec.ts master-role-smoke.spec.ts`.
2. `@tester`: полный прогон: `cd backend && uv run pytest`; `pnpm lint`; `pnpm test`; `pnpm --filter admin build`; `pnpm --filter admin test:e2e`; визуальные проверки спеки.

