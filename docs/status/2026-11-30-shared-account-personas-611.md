# GH #611 — «Одна учётка, две персоны»: инверсия связей карточка↔учётка, аудитные сессии и клиент-логин по карточке (backend)

- **Date**: 2026-11-30
- **Branch**: `611-shared-account-personas` (base `44f9a644` = main на
  момент старта IMPL; HEAD `9dee6ae3` = merge origin/main — 18 файлов
  deploy/CI/docs из main, ноль app-кода фичи)
- **Status**: Completed — IMPL завершён (7/7 задач + поправка плана
  7.3); PR pending — CI-watch/merge на finishing/@manager
- **Range**: 37 коммитов ветки `b26dd155..61047ae7` + merge
  `9dee6ae3`; дельта против merged-main — 101 файл, +6389/−1018
  (56 `backend/tests/**`, 32 `backend/src/**`, 5 alembic-ревизий,
  1 `backend/scripts`, 3 domain-rules, 2 `packages/api-client/src`,
  2 admin-файла `StaffModal`)
- **Issue**: #611 — «одна учётка, две персоны». Связи
  карточка↔учётка инвертированы: на карточках — `staff.user_id` /
  `clients.user_id` (замена `users.staff_id` / `users.client_id`),
  SQL-сессии несут `audience` (`client`/`staff`), проверяемую
  гвардами; `User.role` описывает только staff-права
  (admin/master/NULL; член enum `client` удалён); клиентскость = связанная
  карточка Client + сессия с аудиторией `client`. Ответ `/my`
  (контракт #584) не меняется — `roles` содержит `client` для
  клиентской сессии комбинированной учётки
- **Спека**: `docs/specs/2026-11-19-shared-account-personas-611-design.md`
  — рев.2, на main с фазы DESIGN; гейты A/B/C пройдены, карточка
  `In IMPL`
- **План**: `docs/plans/2026-11-29-shared-account-personas-611-plan.md`
  — 7 задач, на main с фазы DESIGN; в ране добавлена поправка 7.3
  (api-client, small — см. ниже)
- **Домен**: `docs/domain-rules/audit_log.md` (nullable role-снапшот),
  `deletion.md`, `staff.md` (карточная связь, master-якорь,
  `archive_user` на обе аудитории) — обновлены на ветке; `auth.md` /
  `clients.md` актуальны с фазы DESIGN

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3 → 4 → 5 → 6 → 7 (+ поправка
7.3 frontend-coder'а в ране).

1. **Миграции person + модели + сид (T1 large)** — цепочка из четырёх
   ревизий: preflight `624dc96d91a1` (стоп на NULL-ссылках и
   неизвестных ролях, дублях связей, client-роли при staff-ссылке,
   сиротской сессии) → expand `b5d62c8260ba` (`staff.user_id` /
   `clients.user_id`, обратная совместимость чтения) → backfill
   `b7e4d2a8c6f1` (перенос связей с `users.*_id` на карточки) →
   contract `d8a6f0c4e2b9` (дроп старых колонок). Модели, сид —
   ✅ обе ревью-проходки.
2. **Сессии с аудиторией (T2 large)** — выдача с `audience`
   (`client`/`staff`), резолвер, гварды `require_client_session` /
   `require_any_session`, principal `role: str | None`. Матрица отзыва
   — `tests/test_session_audience_matrix.py` ✅.
3. **Клиент-логин (T3 large, 3 подзадачи)** — тихий пропуск телефона
   только для INACTIVE-учёток; переиспользование активной `User` по
   точному телефону (роль NULL при создании); приоритет своей
   карточки; биндинг карточки только среди несвязанных
   (`user_id IS NULL`); коридор гонки конкурентных подтверждений на
   savepoint. `/otp/verify` берёт имя через `Client.user_id`;
   `dev_code` за `dev_code_enabled()`. ✅ (+ ревью-фикс: initiate-тесты
   call-check перепины под новое правило скипа).
4. **`create_staff_account` — переиспользование учётки (T4
   standard)** — существующая `User` по телефону переиспользуется
   (роль назначается при NULL; пароль/настройки не трогаются;
   `PHONE_TAKEN` 422 при чужой связи; повторное сохранение
   идемпотентно) ✅.
5. **Потребители обратной связи (T5 standard, 4 подзадачи)** —
   проекции учётных записей через инвертированную связь (включая
   `PATCH /users/{id}` и SQLAdmin); `AuthedUser.client_id` удалён
   (кабинет/бронь/чтения через `Client.user_id`); master-якорь через
   карточку Staff; аудит-джойны на обратной связи;
   `audit_logs.user_role` nullable (миграция `f2a4b6c8d0e2` с
   boundary-guarded downgrade); 5 схем nullable (admin/master/null);
   `UserRole.CLIENT` удалён; роли `/my` собираются из аудитории
   сессии; гвард `password_setup` → no-staff-role ✅.
6. **Жизненный цикл карточек и учётки (T6 large, 3 подзадачи)** —
   условный hard-delete карточек Staff/Client (связь очищается; при
   удалении карточки Staff — отзыв staff-сессий и снятие staff-роли);
   teardown last-card учётки в одной транзакции (сессии → профиль →
   настройки → User → карточка; аудит `user_id` SET NULL; токены
   CASCADE; FK-гард); `archive_user` деактивирует учётку и отзывает
   ОБЕ аудитории; контракт при выключенном флаге не меняется; архив
   Client остаётся archive-proof ✅.
7. **Статические гейты и зачистка (T7 standard)** — `mypy src` 0
   ошибок; бюджет линта ужесточён (F841 10→9, RUF003 2→1, TC002
   13→12, SIM118 2→0); round-trip миграций upgrade→downgrade→upgrade
   зелёный на копии dev-БД (`b5d62c8260ba` → head `f2a4b6c8d0e2`);
   сweep тестов старой формы (фикстуры `role="client"`, raw SQL
   `users.staff_id`/`users.client_id`, INSERT-сессии без аудитории,
   легаси-миграционные тесты перепины по ревизиям, компат-шим
   `insert_user` удалён); закрытие покрытия §8; полный backend-прогон
   ✅.

### Поправка плана в ране (7.3, small, frontend-coder)

`packages/api-client` выровнен с контрактом ролей бэкенда — план
(backend-only) упустил сторону потребителя; парити-гард бэкенда
`tests/test_api_client_enum_parity.py` это подсветил: `UserRoleSchema`
= `['admin','master']`, новый `MyRoleSchema` = `['admin','master',
'client']` для `MyWhoamiSchema.roles`, `StaffAccountSchema.role` /
`UserResponseSchema.role` nullable (бэкенд шлёт `null` для
карточно-связанных client-only учёток — строгий парс сломал бы весь
список сотрудников админки), словарь ролей в `StaffModal.tsx`.
Только типы, визуальных изменений нет.

## Верификация (финальные прогоны на merged-дереве `9dee6ae3`)

| Проверка | Результат |
| --- | --- |
| Backend pytest (полный) | **1 failed, 4647 passed, 92 skipped** — единственный failure пре-существующий, env-зависимый `tests/test_callcheck_wiring.py::test_validator_smsru_without_key_field_fails_fast` (идентично красный на base-коммите; ветка его не трогала; CI на базлайне зелёный) |
| `mypy src` | **0 ошибок** (196 файлов) |
| Линт-рахет `tests/test_lint_budget.py` | **38/38** (бюджет ужесточён: F841 10→9, RUF003 2→1, TC002 13→12, SIM118 2→0) |
| Round-trip миграций | upgrade→downgrade→upgrade `b5d62c8260ba` → head `f2a4b6c8d0e2` — зелёный на копии dev-БД |
| Sweep тестов старой формы | пусто: нет фикстур `role="client"`, raw SQL `users.staff_id`/`users.client_id`, INSERT-сессий без аудитории; легаси-миграционные тесты перепины по ревизиям; `insert_user`-шим удалён |
| api-client vitest | **653 passed / 0 failed** |
| admin vitest (полный) | **3261 passed / 0 failed** |
| `tsc --noEmit` (admin) / type-check (api-client) | clean / clean |
| Visual compliance gate | спека §VCC — `N/A` → **exit 0** |

## Приёмка (спека §8 «Проверки» — 10 пунктов, все покрыты)

1. **§8.1 модель/миграция** — `test_persona_migration.py` (связи и
   аудит-сессии переносятся, preflight останавливается на NULL/
   неизвестной роли/дублях связей/client-роли при staff-ссылке/
   сиротской сессии; downgrade восстанавливает/останавливается;
   round-trip up-down-up; round-trip на копии dev-БД; audit-роль
   nullable), `test_user_client_link.py`, `test_models.py`,
   `test_auth_session_model.py`.
2. **§8.2 сценарии входа** — matrix `test_client_only_account_password_login_refused_with_unexpected_hash`,
   `test_auth_api.py::test_login_client_only_account_401_even_with_correct_password`,
   `test_client_login_personas.py::test_staff_phone_opens_client_persona`
   (роль/пароль/настройки/staff-сессия сохранены),
   `::test_active_client_only_user_can_reenter`,
   `test_auth_call_status.py` финалайзер → аудитория client.
3. **§8.3 матрица жизненного цикла сессий** —
   `test_session_audience_matrix.py` (staff-логин / клиент-логин /
   logout ×2 / смена пароля / password setup / archive_user).
4. **§8.4 одна строка User** —
   `test_client_login_personas.py::test_second_user_row_is_never_created`.
5. **§8.5 именованный конкурентный тест** —
   `::test_concurrent_confirmations_bind_one_card_and_issue_two_sessions`.
6. **§8.6 auth-регрессии** — matrix
   `test_session_audience_mismatch_is_unauthorized`,
   `test_expired_or_inactive_session_still_401_both_audiences`,
   `test_client_session_requires_client_card`; personas
   `test_inactive_user_phone_is_silently_skipped`;
   `test_api_my_whoami.py::test_archived_user_401`;
   `test_api_my_staff_branches.py::test_client_token_in_staff_cookie_401`.
7. **§8.7 контракт `/my`** —
   `test_api_my_whoami.py::TestCombinedAccountRoles`.
8. **§8.8 жизненный цикл** — `test_deletion_lifecycle.py` (5),
   `test_staff_archive_user.py::test_client_card_archive_stays_archive_proof`,
   matrix C6 `test_archive_user_revokes_all_sessions_both_audiences`.
9. **§8.9 анти-перечисление OTP** — personas
   `test_otp_request_has_uniform_202` (тело/статус + тайминг),
   `test_auth_otp_api.py` унифицированные 401 и лимиты 429.
10. **§8.10 конкурентные подтверждения существующей staff-учётки** —
    `test_client_login_personas.py::test_concurrent_confirmations_of_existing_staff_user_bind_one_card`.

Новые/расширенные фича-сьюты: `tests/test_client_login_personas.py`,
`tests/test_session_audience_matrix.py`,
`tests/domain_events/test_persona_migration.py`,
`tests/test_deletion_lifecycle.py`,
`tests/test_staff_archive_user.py`,
`tests/test_schemas_user_role.py`, `tests/test_auth_scope.py`,
`tests/test_api_my_whoami.py::TestCombinedAccountRoles`.

## Behavioral Delta

По спеке — только бэкенд + типы api-client:

- связи карточка↔учётка инвертированы: `staff.user_id` /
  `clients.user_id` на карточках вместо `users.staff_id` /
  `users.client_id`;
- SQL-сессии несут `audience` (`client`/`staff`), гварды проверяют
  аудиторию; чужая аудитория → 401;
- `User.role` — только staff-права (admin/master/NULL); член enum
  `client` удалён (и из api-client: `UserRoleSchema` = admin/master);
- клиентскость = связанная карточка Client + сессия с аудиторией
  `client`; клиент-логин по телефону заводит/переиспользует одну
  `User` без пароля и staff-роли, биндит свободную карточку;
- удаление карточек — условный hard-delete с очисткой связи; teardown
  учётки на last-card атомарен; `archive_user` отзывает обе аудитории;
- `audit_logs.user_role` nullable (снапшот роли client-only учётки —
  NULL);
- ответ `/my` (контракт #584) не меняется: `roles` содержит `client`
  для клиентской сессии комбинированной учётки; админская витрина не
  меняется (nullable `role` в схемах сотрудников — транспорт
  client-only учёток).

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- Дрейф типов колонок: ревизия `b5d62c8260ba` объявляет
  `staff.user_id` / `clients.user_id` как `sa.Integer()`, модели
  декларируют `String(36)` — на SQLite безвредно (UUID-текст хранится
  без потерь, FK/unique целы), запинено в `tests/test_user_client_link.py`;
  batch-ревизии выровнять тип.
- Дублирование тест-хелперов (`_phone`, `_insert_session`,
  `_session_rows`, `_jar`, `_assert_unauthorized`,
  `_insert_client_card`) в трёх сьютах (~90 строк) — кандидат в
  общий модуль тест-хелперов.
- `tests/test_callcheck_wiring.py::test_validator_smsru_without_key_field_fails_fast`
  красный локально в зависимости от окружения (в CI зелёный) — стоит
  сделать env-независимым.
- `revoke_sessions_for_staff_archive` живёт в `domain/deletion.py`,
  хотя это archive-time хелпер (вкусовщина о локальности).

## PR-заметки

- `Closes #611` — только в описании PR (канон репо), в коммиты не
  пишется; issue закрывается PR IMPL-этапа.
- Спека (рев.2) и план (7 задач) — на main с фазы DESIGN; docser-коммит
  — только мета-доки (PLAN.md, CHANGELOG.md, этот файл).
- Доска: карточка #611 остаётся в `In IMPL` до создания PR (перевод в
  `PR (G7)` — на моменте `gh pr create`, не docser).

## Тронутые файлы — 101 (`git diff --name-only origin/main..HEAD`), группировка

```
backend/alembic/versions (5):
  624dc96d91a1_611_persona_preflight.py (new),
  b5d62c8260ba_611_persona_expand.py (new),
  b7e4d2a8c6f1_611_persona_backfill.py (new),
  d8a6f0c4e2b9_611_persona_contract.py (new),
  f2a4b6c8d0e2_611_audit_role_snapshot_nullable.py (new)
backend/src (32):
  models (5), auth (5), schemas (5), services (6), usecases (6),
  api/v1 (2), domain (1: deletion.py — +revoke_sessions_for_staff_archive),
  admin (1), seed (1)
backend/tests (56):
  новые (6): test_client_login_personas.py,
    test_session_audience_matrix.py,
    domain_events/test_persona_migration.py,
    test_deletion_lifecycle.py, test_staff_archive_user.py,
    test_schemas_user_role.py;
  мигрированные/расширенные (50): auth/api/models/usecases/services/
    domain_events — сweep старой формы (фикстуры role="client",
    raw SQL users.staff_id/client_id, сессии без аудитории,
    легаси-миграционные пины)
backend/scripts (1)
docs/domain-rules (3): audit_log.md, deletion.md, staff.md
packages/api-client/src (2): schemas.ts (UserRole/MyRole/nullable role),
  schemas.test.ts
frontend/admin (2): app/(main)/staff/components/StaffModal.tsx
  (словарь ролей), __tests__/StaffModal.test.tsx
```

## References

- **GitHub Issue**: #611
- **Design Spec**: `docs/specs/2026-11-19-shared-account-personas-611-design.md`
  (рев.2 — на main)
- **Plan**: `docs/plans/2026-11-29-shared-account-personas-611-plan.md`
  (7 задач — на main; поправка 7.3 — в ране)
- **Смежные**: #584 (контракт `/my` — не меняется, `roles` из
  аудитории сессии), #348 (управление учётками — база
  `create_staff_account`/password setup), #651 (вход в кабинет —
  потребители OTP-шва), #593 (callcheck — смежный финалайзер
  аудитории)
- **PR**: https://github.com/mkosinov/memo/pull/660
