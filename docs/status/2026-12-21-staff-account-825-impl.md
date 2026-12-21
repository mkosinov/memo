# #825 — текущий результат IMPL

## Реализовано

- Добавлены отдельные strict preview/attach контракты и admin-write маршруты с `Cache-Control: no-store`; preview отдаёт ограниченную проекцию кандидата и серверную подсказку роли.
- Подключение выполняется в одной транзакции: сравниваются просмотренные User/role, связь `staff.user_id` записывается условно из `NULL`, для нового User создаются парольная-запись без пароля и defaults `UserSettings`. Добавлены доменные ответы для archived/stale/conflict/busy, аудит связи и обновление staff/users событий.
- API client и mutation hooks поддерживают preview/attach. Карточка сотрудника разделена на клавиатурные вкладки; панель доступа создаёт или подключает User, сохраняет черновик отдельно, обновляет открытую карточку и выдаёт ссылку после создания нового User.

## Проверки

- `frontend/admin`: `tsc --noEmit` — успешно.
- `frontend/admin`: целевые тесты `StaffModal`, `StaffAccountBlock`, `StaffTable` — 79 passed.
- `backend`: `scripts/lint_budget.py` — зелёный, mypy — 0 ошибок.
- `backend`: account attach, error registry и master-scope наборы — 54 passed; тесты закрепляют preview, создание passwordless User + defaults, повторное подключение без дубля, client-only role promotion, stale preview, foreign holder, архивный Staff и inactive account.
- `git diff --check` — успешно.
- `visual-compliance-parser.js` распознал 10 проверок. Авторизованный визуальный прогон не выполнен.
- Существующие account/staff E2E обновлены на новые вкладки. Локальный E2E сервер на `127.0.0.1:3003` не запущен, поэтому E2E проверка остаётся за PR CI.
- Реальная SQLite/WAL concurrency matrix и desktop/mobile визуальная проверка ещё не выполнены.

## Осталось до завершения

- Выполнить текущий PR CI после изменений; исправить любые новые падения и повторять до полного green, включая все E2E shards.
- Провести визуальную проверку desktop/mobile и устранить найденные дефекты.
- После полного green выполнить squash merge по `AGENTS.md` и закрыть board flow.
