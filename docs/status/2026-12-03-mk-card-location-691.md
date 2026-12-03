# GH #691 — web: пилюля локации на карточке карусели мастер-классов + сид-стенд `ev_web_*` + web-ветка `update-snapshots.yml`

- **Date**: 2026-12-03
- **Branch**: `feat/691-mk-card-location` (base `12b4329a` = merge-base
  с `origin/main`; HEAD `5935f827` — 14 коммитов ветки, `origin/main`
  досмержен в ветку merge-коммитом `3303811b`)
- **Status**: Tasks 1–4 — **completed** (все DoD выполнены; приёмка
  на CI пройдена — visual-прогон run 47176396087 зелёный)
- **Range**: 14 коммитов ветки `12b4329a..5935f827`; дельта против
  base — 16 файлов, +793/−48
- **Issue**: #691 — bug(web): карусель мастер-классов не показывает,
  где проводится занятие, пока локация не выбрана. При фильтре
  «Все локации» на каждой карточке карусели видна белая пилюля
  локации поверх фото (значок карты + название студии,
  `data-testid="card-location"`, под пилюлей категории); при
  выбранной локации пилюли нет
- **Спека**: `docs/specs/2026-12-03-mk-card-location-691-design.md`
  (рев. 3 + поправки IMPL внесены в текст в ветке)
- **План**: `docs/plans/2026-12-03-mk-card-location-691-plan.md`
  (+ поправки IMPL в тексте)

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3 → 4.

1. **Пилюля на карточке (T1 small)** — `frontend/web/app/ui/MKCard.tsx`:
   новый проп `locationTitle`, белая пилюля локации поверх фото под
   пилюлей категории (`data-testid="card-location"`); +3 юнит-теста в
   `MKCard.test.tsx`.
2. **Условие страницы (T2 small)** — чистый маппер
   `toCardProps(vm, includeLocation)` в новом модуле
   `frontend/web/app/lib/mappers/to-card-props.ts`; `page.tsx`
   передаёт `selectedLocation === null` через явную стрелку, deps
   `useMemo` расширен; +2 юнит-теста в
   `page.toCardProps.test.tsx`. Вынос из `page.tsx` — поправка IMPL
   № 1 (см. ниже).
3. **Сид-стенд + e2e (T3 standard)** — `backend/src/seed/seed.py`:
   блок `ev_web_*` (3 публичные студии × 3 занятия) на окне дней
   6..11 относительно запуска сида (`WEB_STAND_FIRST_DAY_OFFSET = 6`,
   якорь — полночь запуска сида); +тесты в `backend/tests/test_seed.py`.
   Новый спек `frontend/web/e2e/mk-card-location.spec.ts` — US-1…US-3
   (read-only, стенд-день today+6). Перенос стенда с дней 0–5 на 6..11 —
   поправка IMPL № 2.
4. **Web-ветка update-snapshots (T4 standard)** —
   `.github/workflows/update-snapshots.yml`: новый вход `scope`
   (`admin` | `web` | `both`, default `admin` — прежние dispatch'ы
   ведут себя как раньше), новая джоба `update-snapshots-web`;
   web-визуальные эталоны `free-slots-visual` (4 PNG) перебазированы
   прогоном в CI. В `test.yml` — одна строка комментария
   (web-e2e-tests: 20 spec-файлов / 48 тестов). Гейтинг и порядок
   write-back — поправка IMPL № 5.

## Верификация

| Проверка | Результат |
| --- | --- |
| web vitest | **649/649** ✅ |
| `tsc --noEmit` (web) | чисто ✅ |
| eslint (web) | **0 errors** ✅ |
| Полный web e2e локально (`--project=e2e`) на смёрженным кодом | **44/44, flaky 0** ✅ |
| backend `tests/test_seed*.py` | **152/0** ✅, ruff чисто |
| CI visual verification — run **47176396087** (`scope=web`, `mode=changed`) | **4 passed**, «No snapshot changes» ✅ |
| Visual compliance gate | exit 0 — 1 автоматизируемая проверка пройдена, 1 ручной пункт покрыт e2e US-2 ✅ |

## Поправки IMPL (спека/план поправлены в тексте в ветке)

1. **`toCardProps` вынесен из `page.tsx` в
   `lib/mappers/to-card-props.ts`** — Next 14.2 отвергает любой
   именованный экспорт из route-файла (сгенерированный type-guard
   `checkFields<Diff<…>>` ломает `tsc`/`next build`).
2. **Сид-стенд перенесён с дней 0–5 на дни 6..11** — исходное окно
   ломало 15 существующих web e2e тестов: фабричные карточки спеков
   обязаны быть единственной карточкой своего дня, «Сегодня» обязано
   быть пустым (`individual-tariff-group.spec.ts` S5). Дни 0..5
   остаются за существующими спеками, «Сегодня» из коробки пустое.
3. **`E2E_VISUAL` — не web-механизм** (admin-only): web-проект
   `visual` собирается безусловно, CI-джоба `web-e2e-tests` гоняет
   оба проекта (20 spec-файлов / 48 тестов).
4. **Первая в истории перебаза web-визуальных эталонов в CI** —
   кроме пилюли, дифф поглотил пре-существующий дрейф цены
   «2 000 – 4 000 ₽» → «2 000 – 2 800 ₽» от #688 (`tariff_type`,
   смержен 30.11 после последней записи эталонов 28.11); vision-ревью
   подтвердило: на фото карточки только пилюля, высота карточки не
   изменилась, админские PNG не тронуты.
5. **Уроки дизайна workflow** (оба фикса доказаны прогонами CI):
   зависимый скипнутого `needs`-джоба скипается, пока в его `if` нет
   `always()` (run 47169982924); порядок write-back обязан быть
   add → commit → `pull --rebase` → push (run 47172762017);
   финальный зелёный прогон — 47176396087.

## Behavioral Delta

- **web (продукт)**: при «Все локации» на карточке карусели МК видна
  пилюля локации (`locationTitle` + чистый маппер
  `toCardProps`); при выбранной локации — прежнее поведение без
  пилюли.
- **seed (тестовая инфраструктура)**: канон пополнен блоком
  `ev_web_*` на днях 6..11; дни 0..5 и «Сегодня» — за фабричными
  спеками, из коробки пустые (правило зафиксировано в
  `docs/tests_workflow.md`).
- **CI**: `update-snapshots.yml` — вход `scope` + джоба
  `update-snapshots-web` (перебаза web-эталонов в CI); `test.yml` —
  только комментарий. Прод-контракт backend/admin не менялся.

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- Visual-проверка № 2 спеки (пилюля скрыта при выбранной локации)
  остаётся ручной — покрыта e2e US-2.
- Строка про диапазоны дней web e2e в `docs/tests_workflow.md` —
  добавлена в этом docser-коммите, отдельных действий не требует.

## PR-заметки

- `Closes #691` — только в описании PR (канон репо), в коммиты не
  пишется.
- Спека и план — в ветке (поправлены IMPL-поправками); docser-коммит —
  только мета-доки (CHANGELOG.md, этот файл, `tests_workflow.md`).
  Карточка #691 на доске — ведёт менеджер (docser доску не трогает).

## Тронутые файлы — 16 (`git diff 12b4329a..HEAD --name-only`), группировка

```
CI (2): .github/workflows/test.yml (1 строка комментария — 20 spec
  файлов / 48 тестов), .github/workflows/update-snapshots.yml
  (вход scope + джоба update-snapshots-web, T4)
backend (2): src/seed/seed.py (стенд ev_web_* дни 6..11, T3),
  tests/test_seed.py (+тесты стенда)
web код+юниты (5): app/ui/MKCard.tsx (проп locationTitle + пилюля,
  T1), app/page.tsx (условие + deps, T2), app/lib/mappers/
  to-card-props.ts (НОВЫЙ, T2), app/ui/__tests__/MKCard.test.tsx
  (+3, T1), app/__tests__/page.toCardProps.test.tsx (+2, T2)
web e2e (5): mk-card-location.spec.ts (НОВЫЙ, US-1…US-3, T3),
  4 PNG free-slots-visual (перебаза в CI, T4)
docs (2): specs/…691-design.md, plans/…691-plan.md (поправки IMPL
  в тексте)
```

## References

- **GitHub Issue**: #691
- **Design Spec**: `docs/specs/2026-12-03-mk-card-location-691-design.md`
  (рев. 3 + IMPL)
- **Plan**: `docs/plans/2026-12-03-mk-card-location-691-plan.md`
  (4 задачи + IMPL)
- **Смежные**: #652 (джоба `web-e2e-tests` — гоняет оба web-проекта),
  #688 (`tariff_type` — дрейф цены, поглощённый перебазой эталонов),
  #415 (строгий флейк-гейт)
