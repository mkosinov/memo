# GH #648 — web: «Связаться с нами» — общий компонент (кнопка + 4 канала:
# Max, Telegram, телефон, почта) на экране входа и в меню гамбургера +
# подложка кнопки меню в шапке сайта

- **Date**: 2026-12-03
- **Branch**: `feat/648-web-contact-button` (base `12b4329a` = merge-base
  с `origin/main`; HEAD `9812cf33` — 12 коммитов ветки: 2 DESIGN
  (спека рев.5, план) + 10 IMPL, `origin/main` `69d3adbb` досмержен
  merge-коммитом `9812cf33`)
- **Status**: Tasks 1–6 — **completed** (все DoD выполнены; каждый
  код-этап прошёл двухступенчатое ревью — code-compliance ✅ →
  code-quality ✅; Task 2 (small) и Task 6 (docs) — compliance ✅;
  полный web e2e — джоба CI `web-e2e-tests` на PR)
- **Range**: 14 коммитов `12b4329a..9812cf33`; дельта против
  `origin/main` (`69d3adbb`) — 22 файла, +1505/−286
- **Issue**: #648 — feat(web): «Связаться» — общий компонент web:
  кнопка «Связаться с нами» с иконками 4 каналов на экране входа
  и в меню гамбургера; подложка кнопки меню в шапке сайта
- **Спека**: `docs/specs/2026-12-03-web-contact-button-648-design.md`
  (рев. 5); дополнительно приведена спека №593
  `docs/specs/2026-11-11-auth-callcheck-design.md` → рев.10
  (коммит `37c693a1`)
- **План**: `docs/plans/2026-12-03-web-contact-button-648-plan.md`
  (6 задач)

## Что выполнено

Порядок исполнения по плану: 1 → 2 → 3 → 4 → 5 → 6.

1. **Данные и знаки каналов (T1 standard)** — `f58b1ad2` — список
   `CONTACT_CHANNELS` в новом модуле `frontend/web/app/lib/contacts.ts`;
   знаки каналов (`contact-icons.tsx` + официальный знак Max
   `frontend/web/public/images/contact-max.svg`, скачан без
   изменений); компонент `ContactUsChannels`; юнит 8 тестов.
2. **Кнопка «Связаться с нами» (T2 small)** — `be6ab9bc` —
   `ContactUsButton` (disclosure: `contact-toggle` / `contact-channels`,
   `aria-controls` только в раскрытом состоянии, фокус остаётся
   на кнопке); юнит 4 теста.
3. **Экран входа (T3 standard)** — `def15715`, `d5762c34` —
   `AuthScreen.tsx` на `ContactUsButton`, нижняя полоса `flex-wrap`;
   удаление `AuthContactChannels` + тест + 4 старые константы;
   юнит-наборы `AuthScreen` / `BookingOverlay` / `cabinet` и e2e US-4
   (`booking-callcheck.spec.ts`) + US-2 (`cabinet-callcheck.spec.ts`)
   под новый контракт.
4. **Блок в меню гамбургера (T4 standard)** — `895c44e8`, `9b835c37` —
   блок «Всегда на связи:» в меню под разделителем
   (`menu-contact-channels`; меню не закрывается по клику на канал);
   e2e `contact-channels.spec.ts` (US-2, US-4: матрица `href`, зона
   нажатия ≥ 44×44, порядок Tab и видимый фокус, знак Max как svg);
   шаг «меню из шапки панели записи» в US-4
   `booking-callcheck.spec.ts`.
5. **Подложка кнопки меню (T5 standard)** — `7db8ea66`, `f95f0191`,
   `6ff79fb1` — подложка кнопки меню в `Header.tsx` (светлый круглый
   44×44 `#EDEDEE`, обводка `#E0E0E1`, hover — белый), юнит-тест,
   e2e (≥ 44×44, контраст полосок к подложке ≥ 3:1).
6. **Спека №593 → рев.10 (T6 standard, docs)** — `37c693a1` —
   `docs/specs/2026-11-11-auth-callcheck-design.md` приведена к спеке
   #648 (10 мест по списку раздела «Документы» спеки #648;
   контрольный grep пуст); сквозная проверка.

## Верификация

| Проверка | Результат |
| --- | --- |
| web vitest (смёрженное дерево `9812cf33`) | **657/657** ✅ (66 файлов) |
| `tsc --noEmit` (web) | чисто ✅ |
| eslint (web) | **0 errors** / 21 warning (базовая линия `main`, новых нет) ✅ |
| e2e точечно на смёрженным дереве | `contact-channels` 4 + `booking-callcheck` 2 + `cabinet-callcheck` 4 = **10/10** ✅ |
| Visual compliance gate (`scripts/visual-compliance-check.sh`) | exit 0 — 1 автоматическая проверка (кнопка меню на `/about`), 4 строки на ручной приёмке ✅ |
| Полный web e2e | джоба CI `web-e2e-tests` на PR (итог — в PR) |

Веб-визуальные базлайны не затронуты (единственный visual-спек
`free-slots-visual.spec.ts` снимает только карточку/панели).

## Поправка A1 (в ходе прогона; поведение спеки не меняет)

В e2e-тесте подложки (T5) замер коробки кнопки обёрнут в
`expect(async () => {…}).toPass()`: в RED-прогоне
`Locator.boundingBox()` вернул `null` сразу после прошедшего
`toBeVisible()` — это однократное чтение без повтора, и на холодном
dev-сервере в окно между проверкой и замером попал коммит гидратации.
Анализ (read-only): приложение кнопку не скрывает — `Header.tsx`
без состояний и эффектов; 19 пробных загрузок — 0 воспроизведений.
Все утверждения теста сохранены. Повторный GREEN-прогон на холодном
стеке — дважды 4/4.

## Behavioral Delta

- **web (продукт)**: посетитель клиентского сайта в любой трудной
  ситуации может связаться со студией: на экране входа (кабинет
  и форма записи) кнопка «Связаться с нами» раскрывает строку из
  4 иконок каналов (Max, Telegram, телефон, почта) с подписями; тот же
  блок стоит в меню гамбургера — на всех страницах и в меню из шапки
  панелей записи (#697); кнопка меню видна на любом фоне (светлая
  подложка 44×44 в цвет фона сайта).
- **Доступность**: мессенджеры открываются в новой вкладке
  (`rel="noopener noreferrer"` + скрытое предупреждение для
  скринридера), телефон и почта — в той же вкладке; доступное имя
  каждой ссылки = видимая подпись.
- **Чистка**: старый `AuthContactChannels`, его тест и 4 старые
  константы контактов удалены; текст заявки не подставляется,
  кнопки копирования нет. Перенос контактов в админку — #692
  (не входит).

## Известные остатки (follow-up-кандидаты, НЕ в этом PR; issues заводит менеджер отдельно)

- `ContactChannelIcon` (`contact-icons.tsx`): `switch` без
  compile-time проверки полноты — 5-й тип канала скомпилируется
  и вернёт `undefined` (minor).
- Урок для скилла тестов: `Locator.boundingBox()` — чтение без
  повтора; сразу после загрузки страницы замер оборачивать в
  `toPass()` (скилл-файлы — через @infra).
- `AuthScreen.test.tsx` считает ссылки через `querySelectorAll("a")`,
  тогда как соседние наборы — через `getAllByRole("link")`
  (косметика, код плана).
- HTML-репортёр Playwright (`open: on-failure`) блокирует
  headless-прогон при падениях — тестировщикам приходится снимать
  свой дочерний процесс; в `test-e2e.sh` стоит задать
  `PLAYWRIGHT_HTML_OPEN=never`.

## PR-заметки

- PR на момент статуса не создан — ссылка будет добавлена при
  открытии; ветка `feat/648-web-contact-button`.
- Владелец утвердил вживую на стенде 2026-12-03 (до написания
  тестов) вид иконок, плиток, блока в меню и подложки кнопки;
  код компонентов — файлы стенда.
- `Closes #648` — только в описании PR (канон репо), в коммиты
  не пишется.
- Спека #648 и план — в ветке с фазы DESIGN; спека №593 рев.10 —
  в ветке (коммит `37c693a1`); docser-коммит — только мета-доки
  (этот файл + CHANGELOG.md). Карточку #648 на доске ведёт
  менеджер (docser доску не трогает).

## Тронутые файлы — 22 (`git diff 69d3adbb..HEAD --name-only`), группировка

```
docs (1): specs/2026-11-11-auth-callcheck-design.md (№593 → рев.10, T6)
web код (7): app/lib/contacts.ts (НОВЫЙ, T1), app/ui/contact-icons.tsx
  (НОВЫЙ, T1), app/ui/ContactUsChannels.tsx (НОВЫЙ, T1),
  app/ui/ContactUsButton.tsx (НОВЫЙ, T2), app/ui/AuthScreen.tsx (T3),
  app/ui/HamburgerMenu.tsx (T4), app/ui/Header.tsx (T5);
  app/ui/AuthContactChannels.tsx (УДАЛЁН, T3)
web юниты (9): lib/__tests__/contacts.test.ts (НОВЫЙ, T1),
  ui/__tests__/ContactUsChannels.test.tsx (НОВЫЙ, T1),
  ui/__tests__/ContactUsButton.test.tsx (НОВЫЙ, T2),
  ui/__tests__/AuthScreen.test.tsx (T3), ui/__tests__/
  BookingOverlay.test.tsx (T3), app/__tests__/cabinet.test.tsx (T3),
  ui/__tests__/HamburgerMenu.test.tsx (T4),
  ui/__tests__/Header.test.tsx (T5); ui/__tests__/
  AuthContactChannels.test.tsx (УДАЛЁН, T3)
web ресурсы (1): public/images/contact-max.svg (НОВЫЙ, T1)
web e2e (3): contact-channels.spec.ts (НОВЫЙ, T4/T5),
  booking-callcheck.spec.ts (T3/T4), cabinet-callcheck.spec.ts (T3)
```

## References

- **GitHub Issue**: #648
- **Design Spec**: `docs/specs/2026-12-03-web-contact-button-648-design.md`
  (рев. 5)
- **Plan**: `docs/plans/2026-12-03-web-contact-button-648-plan.md`
  (6 задач)
- **Смежные**: #593 (спека auth-callcheck → рев.10, коммит `37c693a1`),
  #697 (меню из шапки панелей записи — шаг в US-4),
  #692 (перенос контактов в админку — отдельная задача),
  #652 (джоба `web-e2e-tests` — полный прогон на PR)
