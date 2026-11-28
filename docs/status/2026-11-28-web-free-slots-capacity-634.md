# GH #634 — Свободные места и вместимость в карточке занятия + ограничение суммы счётчиков брони (web)

- **Date**: 2026-11-28
- **Branch**: `634-web-free-slots-capacity` (base `bc1430ca` = main на
  момент старта IMPL; HEAD `6f59704a`)
- **Status**: Completed — IMPL завершён (9/9 задач); PR pending —
  CI-watch/merge на finishing/@manager
- **Range**: base `bc1430ca` — 15 коммитов `590d77ea..6f59704a`,
  29 файлов, +1648/−127 (13 под `frontend/web/app/**`, 13 под
  `frontend/web/e2e/**`, `frontend/web/playwright.config.ts`,
  2 docs; `backend/**` не тронут)
- **Issue**: #634 — свободные места и вместимость в карточке занятия +
  ограничение суммы счётчиков брони (web). Милстоун v1, `app:web`.
  Клиент видит на карточке остаток «Свободно F из M» вместо «Уже N
  гостя/гостей», при исчерпании — «Мест нет» с неактивной кнопкой
  «Участвовать»; сумма счётчиков брони ограничена свободными местами;
  серверный 409 «Недостаточно мест» остаётся только на гонку
- **Спека**: `docs/specs/2026-11-27-web-free-slots-capacity-634-design.md`
  — на main (гейт A 26.11: вход в форму при «Мест нет» закрыт, панель
  7/7); ревизия 28.11 идёт веткой (`ec558037`, гейт G4.5 — решение
  юзера 27.11): визуальные состояния верифицируются эталонными
  снимками Playwright `toHaveScreenshot`, §6 и «Visual Compliance
  Checks» переадресованы — без зацепок раннера
- **План**: `docs/plans/2026-11-27-web-free-slots-capacity-634-plan.md`
  — на main (8 задач); правка 28.11 (тот же `ec558037`) добавляет
  задачу 9 — визуальные эталонные снимки

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9
(задача 9 добавлена правкой плана 28.11 после гейта G4.5).

1. **E2E-фикстуры (T1 `590d77ea`, small)** — услуга с двумя тарифами
   (для US-4), `serviceId`-оверрайд фикстуры занятия, помощник
   `bookViaApi` — бронирование через API для конкурентной брони
   US-5. Фикстуры не зависят от сида (§6 спеки).
2. **RED-спека свободных мест (T2 `58afe0dd`, small)** — новый
   `frontend/web/e2e/free-slots-capacity.spec.ts`: US-1 (вместимость
   10 задаётся явно — дефолт фикстуры 8; «Свободно 7 из 10» на
   середине диапазона), US-3 (вместимость 1, место занято заранее →
   «Мест нет»), US-4 (сумма счётчиков 2+1, «+» гаснет на потолке).
   RED на main — побит до фич-коммитов T3–T5.
3. **Экранная модель + строка состояния карточки (T3 standard,
   3 подзадачи)** — `3464aa81`: `capacity`/`free` на view-моделях —
   `toScheduleView` вычисляет `free = max(0, capacity − occupied)`,
   адаптер `toActivityView` пробрасывает; `add5ef5a`: `MKCard` —
   строка состояния из free/capacity («Свободно F из M» / «Мест нет»)
   с деградацией на прежнюю «Уже N гостя» при неизвестных полях;
   `ec443db4`: `toCardProps` пробрасывает free/capacity в
   `MKCarousel`; юнит-тесты строки статуса на странице и карусели.
4. **Детальное окно + гвард страницы (T4 `179c5020`, small)** —
   `ActivityDetail`: «Участвовать» неактивна (нативный `disabled`) и
   рядом подпись «Мест нет» при исчерпании; `handleBook` на странице
   — заслон: форма брони не открывается при нуле свободных.
5. **Форма брони — инвариант суммы + полный сброс (T5 `303847f1`,
   small)** — `BookingActivityOverlay`: потолок каждого счётчика
   `max_i = max(0, free − (total − count_i))` — реактивные потолки,
   «+» гаснет на достигнутом потолке суммы; полный сброс формы при
   открытии и при смене занятия. Овербукинг срезается в форме —
   серверный 409 остаётся только на гонку.
6. **`booking-closed-activity.spec.ts` переписан на US-2 (T6
   `7f1dc7bf`, small)** — главный ассерт: «Участвовать» неактивна и
   форма не открылась; «Мест нет» на карточке; отсутствие POST и
   записи в БД — дополнительные. Де-флейк `d69cbcdb`: убран forced
   click по неактивной кнопке (флейк полного прогона; не в плане —
   санкционированное отклонение). Затрагивает занятие из
   `booking-error-l10n.spec.ts` — общие помощники вынесены.
7. **US-1 в `booking-error-l10n.spec.ts` перестроен на честную гонку
   (T7 `5d72d00d`, small)** — прежний второй акт (#538:
   перезагрузка исчерпанного занятия) после этой спеки невозможен
   («Участвовать» неактивна при F=0); теперь занятие вместимости 2
   на двухтарифной услуге, форма остаётся открытой, конкурентная
   бронь через `bookViaApi` уносит последнее место, отправка → 409
   `ACTIVITY_AT_CAPACITY` и словарное «Недостаточно мест» без
   английского (US-5).
8. **Полная локальная верификация (T8 standard)** — результаты в
   таблице ниже. Попутный фикс (drive-by, `6654998a`): см. раздел
   «Попутный фикс».
9. **Визуальные эталонные снимки (T9 standard)** — `49fa4b27`:
   проект `visual` в `playwright.config.ts`, спека
   `frontend/web/e2e/free-slots-visual.spec.ts` (4 состояния спеки
   §Visual Compliance Checks), 4 linux-эталона, общий помощник
   `e2e/fixtures/free-slots-flow.ts`; `0e1afef7`: проверка
   отсутствия остатков записей в finally (общий помощник — тест
   чистит за собой); `6f59704a`: видимая цель маски перед снимком
   (нулевое совпадение маски Playwright игнорирует молча), единый
   `page` в помощниках, страж платформы на уровне describe — вне
   linux сьют `skipped`, не зелёный.

Док-коммит `ec558037` (до T9) — ревизия спеки и плана по гейту G4.5:
визуальные проверки переезжают с зацепок раннера на эталонные снимки
web-e2e; план получает задачу 9.

### Архитекторские решения IMPL

1. `guestsCount` остаётся на view-моделях и в `MKCard` как вход
   только для деградации («Уже N» — когда free/capacity неизвестны);
   новые поля — `free`/`capacity`.
2. Нативный `disabled` для «Участвовать» (без aria-обходов).
3. Forced click по неактивной кнопке убран — флейк полного прогона,
   в плане не значился; главный ассерт US-2 — «форма не открылась».
4. Визуальные эталоны linux-only с describe-уровневым стражем
   платформы: на других платформах сьют `skipped` (не зелёный —
   честный сигнал отсутствия эталона).
5. Каждая маска снимка предваряется гардом видимости цели (Playwright
   молча игнорирует маску с нулём совпадений).

## Верификация (финальные прогоны на HEAD `6f59704a`)

| Проверка | Результат |
| --- | --- |
| web vitest (весь) | 64 файла / **598 тестов** passed |
| web e2e на свежем стеке | 16 спеков / **36 тестов** passed, 0 failed, 0 flaky (под `scripts/with-test-lock.sh`) |
| Визуальные эталоны (`--repeat-each 3`) | **12/12**, четыре PNG не менялись |
| Snapshot-режим Playwright | дефолт 1.60: нет эталона → записывается И тест падает; перегон — только явное решение `--update-snapshots` |
| Visual-compliance runner по рев.28.11 спеки | **exit 0** (якорь автоматизирован, 4 состояния — эталон-снимками e2e) |
| Полный CI | гейт PR (manager-owned); web-e2e в CI пока не гоняются (#637 — зафиксированное принятие риска) |

## Приёмка

- US-1…US-5 — e2e зелёные.
- «Visual Compliance Checks» рев.28.11: якорь автоматизирован
  (runner); строки 2–5 верифицированы эталон-снимками, одобренными
  независимой визуальной проверкой —
  `frontend/web/e2e/free-slots-visual.spec.ts-snapshots/{card-free-7-of-10,card-sold-out,detail-sold-out,form-sum-cap}-visual-linux.png`.

## Behavioral Delta

По §4 спеки — только `frontend/web`:

- карточка занятия: «Уже N гостя» → «Свободно F из M»; при
  исчерпании — «Мест нет»;
- закрытое занятие (вместимость 0): карточка «Мест нет», в
  детальном окне «Участвовать» неактивна + подпись «Мест нет»;
- форма брони недостижима при нуле свободных мест;
- сумма счётчиков брони ограничена свободными местами (реактивные
  per-counter потолки);
- форма полностью сбрасывается при открытии и при смене занятия;
- овербукинг срезается в форме; 409 «Недостаточно мест» остаётся
  только на гонку (US-5).

Сервер, API-контракт и другие экраны не меняются.

## Попутный фикс (drive-by, `6654998a`)

`e2e/fixtures/service-visibility-pair.ts` — pre-existing поломка на
main `services-web-visibility.spec.ts` (#606): фикстура использовала
колонку `specialty`, дропнутую #599 (PR #625); мигрирована на
`specialty_id` по паттерну доноров `ensureSpecialtyId`. Помечено
владельцу как drive-by (чинит сломанный на main спек, продуктового
кода не трогает).

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- `frontend/web/playwright.config.ts` — HTML-репортеру нужен
  `open: 'never'`: после любого падения он блокирует процесс, вечно
  обслуживая отчёт; каждый локальный прогон приходилось запускать с
  `PLAYWRIGHT_HTML_OPEN=never`.
- Долгоживущие web-e2e стеки копят OTP-login-попытки c1 (по одному
  globalSetup-логину на прогон) и ловят `429 AUTH_LOCKED_OUT` после
  ~9 прогонов; data-only canon replay не снимает — нужен свежий стек
  (или рестарт backend). Кандидат: переиспользование storageState /
  ослабление auth-лимитера в e2e-профиле backend.
- #637 (web e2e в CI) — когда доедет, linux-эталоны становятся
  CI-enforced.
- Харнесс-уроки (сабагенты не могут ждать PTY exit-нотификации между
  ходами → рецепт in-turn wait; bash ревьюера read-only; рецепт
  canon-restore тестера) → infra/superagents.

## PR-заметки

- `Closes #634` — только в описании PR (канон репо), в коммиты не
  пишется; issue закрывается PR IMPL-этапа.
- Спека (рев.27.11) и план (8 задач) — на main; ревизия 28.11 (гейт
  G4.5 + задача 9) идёт в PR веткой (`ec558037`); docser-коммит —
  только мета-доки (PLAN.md, CHANGELOG.md, этот файл).
- Доска: карточка #634 остаётся в текущем статусе до создания PR
  (перевод в `PR (G7)` — на моменте `gh pr create`, не docser).

## Тронутые файлы (`git diff --name-only bc1430ca..6f59704a`)

```
docs/plans/2026-11-27-web-free-slots-capacity-634-plan.md
docs/specs/2026-11-27-web-free-slots-capacity-634-design.md
frontend/web/app/__tests__/page.test.tsx
frontend/web/app/lib/mappers/__tests__/to-schedule-vm.test.ts
frontend/web/app/lib/mappers/to-schedule-vm.ts
frontend/web/app/lib/model/view/activity.ts
frontend/web/app/lib/model/view/schedule.ts
frontend/web/app/page.tsx
frontend/web/app/ui/ActivityDetail.tsx
frontend/web/app/ui/BookingActivityOverlay.tsx
frontend/web/app/ui/MKCard.tsx
frontend/web/app/ui/__tests__/ActivityDetail.test.tsx
frontend/web/app/ui/__tests__/BookingOverlay.test.tsx
frontend/web/app/ui/__tests__/MKCard.test.tsx
frontend/web/app/ui/__tests__/MKCarousel.test.tsx
frontend/web/e2e/booking-closed-activity.spec.ts
frontend/web/e2e/booking-error-l10n.spec.ts
frontend/web/e2e/fixtures/admin-activity.ts
frontend/web/e2e/fixtures/api-booking.ts
frontend/web/e2e/fixtures/free-slots-flow.ts
frontend/web/e2e/fixtures/hide-dev-overlay.css
frontend/web/e2e/fixtures/service-visibility-pair.ts
frontend/web/e2e/free-slots-capacity.spec.ts
frontend/web/e2e/free-slots-visual.spec.ts
frontend/web/e2e/free-slots-visual.spec.ts-snapshots/card-free-7-of-10-visual-linux.png
frontend/web/e2e/free-slots-visual.spec.ts-snapshots/card-sold-out-visual-linux.png
frontend/web/e2e/free-slots-visual.spec.ts-snapshots/detail-sold-out-visual-linux.png
frontend/web/e2e/free-slots-visual.spec.ts-snapshots/form-sum-cap-visual-linux.png
frontend/web/playwright.config.ts
```

## References

- **GitHub Issue**: #634
- **Design Spec**: `docs/specs/2026-11-27-web-free-slots-capacity-634-design.md`
  (рев.27.11 на main; ревизия 28.11 — ветка, `ec558037`)
- **Plan**: `docs/plans/2026-11-27-web-free-slots-capacity-634-plan.md`
  (8 задач на main; задача 9 правкой 28.11 — ветка)
- **Смежные**: #551 (серверный 409 «Недостаточно мест», capacity
  0–99 — носитель текста US-5), #538 (словарь booking-error l10n —
  перестроенный US-1), #599/#606 (specialty_id — причина drive-by
  фикса), #637 (web e2e в CI)
- **PR**: _(to be added after PR creation)_
