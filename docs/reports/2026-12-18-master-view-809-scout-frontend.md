# Разведка по #809 «Мастерский вид» — фронт админки (worktree fc11/memo, merged #808)

Дата разведки: 2026-12-18. Скаут: Explore (фронт-зона). Сырой отчёт скаута, дословно.

## 1. Админка: каталог, стек, роутинг

- `frontend/admin/` — приложение админки `@memo/admin`: Next.js 14.2 (App Router) + React 18 + TypeScript + Tailwind + TanStack Query v5 + lucide-react; пакеты-воркспейсы `@memo/api-client`, `@memo/domain`, `@memo/phone`, `@memo/url-state`. Второе приложение `frontend/web` — клиентский сайт, не админка. Тесты: Vitest (`__tests__/`) + Playwright (`e2e/`).
- **Роуты** (все клиентские страницы в группе `app/(main)/`, кроме login/password-setup):
  - `/` → редирект на `/schedule` (`app/(main)/page.tsx`);
  - `/schedule` — расписание (`app/(main)/schedule/page.tsx`);
  - `/records` — записи (`app/(main)/records/page.tsx`);
  - `/clients`, `/locations`, `/tags`, `/staff`, `/positions`, `/services`, `/photos`, `/audit` (`app/(main)/<section>/page.tsx`);
  - `/login`, `/password-setup` (+ `/password-setup/success`) — вне `(main)`, без сайдбара.
- Общая оболочка: `app/(main)/layout.tsx` — AuthGate + MainShell (Menubar + MobileHeader + контент).

## 2. Навигация: гамбургер и сайдбар

- `app/components/layout/Menubar.tsx` — десктопный сайдбар. Здесь единый источник пунктов: `NAV_ITEMS` (Расписание `/schedule`, Записи `/records`, Клиенты `/clients`), `DIRECTORY_ITEMS` (Сотрудники `/staff`, Услуги `/services`, Локации `/locations`, Теги `/tags`, Должности `/positions`), `PHOTO_ITEM` (`/photos`), `AUDIT_ITEM` (`/audit`, admin-only) и **`ADMIN_ONLY_SECTIONS`** = `['/clients','/locations','/tags','/staff','/positions','/audit']`. Списки захардкожены в коде (не из конфига/бэкенда), но **уже роль-фильтруются**: `getMenuItems(isAdmin)` (GH #263 T9) вырезает admin-only пункты для мастера; «Мастера»-коллапсибл и «Журнал» рендерятся только при `isAdmin` (`user?.role === 'admin'`).
- `app/components/layout/MobileHeader.tsx` — мобильная шапка #808 (`md:hidden`): гамбургер (`data-testid="mobile-menu-btn"`) открывает `Drawer` c **теми же** `getMenuItems`/`getSectionTitle` из Menubar (single source, GH #808); пункты = nav + «Справочники» + Ещё (Журнал admin-only, Фото). Т.е. при роли master мобильное меню автоматически сведётся к «Расписание» и «Записи» (см. Gaps — «Записи» и «Фото»/«Услуги» надо сверить с требованием «только Расписание»).
- `app/components/shared/drawer/Drawer.tsx` — shared drawer (portal в body, modal-tier z), тест-хук `mobile-drawer`.
- Правый слот шапки сам подставляет `MobileCreateButton` (`app/components/schedule/MobileCreateButton.tsx`, route-gated на `/schedule`) — для мастера «+ создание занятия» нужно будет скрывать/ограничивать.

## 3. Auth/роль на фронте

- `contexts/AuthContext.tsx` — ядро. Сессия — opaque cookie (не JWT на клиенте); bootstrap = whoami-цепочка `getMyWhoami()` → `getMyStaffProfile(branch)` из `@memo/api-client`. Контекст хранит `user` (`AuthUser`: id/phone/role/master_id/email), **`permissions: string[]`**, **`master: MasterSnapshot | null`**, **`branch: 'master'|'admin'|null`**, `can(permission)` (matcher `'*'` или точное вхождение), `login/logout/refresh`. Роль известна полностью — `whoami.roles` + `user.role`.
- **Логин**: `app/login/page.tsx` → `login(phone, password)` из контекста; `returnTo`-редирект с open-redirect-харденингом. 401-интерцептор (`setUnauthorizedHandler`) гонит на `/login?returnTo=…`.
- **Route guard**: `app/(main)/layout.tsx` — `AuthGate` (guest → `/login`, loading → спиннер) + **ролевой guard GH #263 T9**: master, зашедший на admin-only секцию, получает `NoAccessScreen` (`app/components/error/NoAccessScreen.tsx`, `data-testid="no-access"`, «Нет доступа к разделу»), без редиректа.
- **Существующие роль-кондиционалы** (наследие #263): фильтр меню в `Menubar.tsx`/`MobileHeader.tsx`; скрытие «Мастера»/«Журнал» для мастера; permission-условия `can('materials:read')`/`can('services:write')` в `app/(main)/services/page.tsx` и `services/components/ServicesTable.tsx`; `branch`-профиль в `UserMenu`/`MyDataModal`. Спека роли: `docs/specs/2026-09-10-master-role-design.md`, план `docs/plans/2026-09-10-master-role-263-plan.md`.
- Схемы: `packages/api-client/src/schemas.ts` — `MyWhoamiSchema` (`roles: master|admin|client`), `MyStaffProfileSchema` (с `master: MasterSnapshot`), `AuthMeSchema`; эндпоинты `getMyWhoami`/`getMyStaffProfile` в `packages/api-client/src/endpoints.ts`.

## 4. Виды расписания

- **Десктоп**: `app/components/schedule/WeekView.tsx`, `DayView.tsx`, `DayColumn.tsx`, `TimeColumn.tsx`, `ActivityCard.tsx`, `NowLine.tsx`, `OverlapPopover.tsx`, `CopyLastWeekPopover.tsx`, `ActivityDeleteConfirmDialog.tsx`.
- **Мобильные #808** (точка перелома — JS-ветвление по `useIsMobile`, `hooks/useIsMobile.ts`; ниже md контент ветвится в JS, шелл — CSS-классами):
  - `app/(main)/schedule/components/mobile/MobileDayView.tsx` — вид «День»: колонки = только занятые сущности дня (локации или мастера — режим `columnMode` из URL `?col=`), snap-скролл, long-press 500 мс = создание с подстановкой сущности колонки, карточки = десктопный `ActivityCard` 1:1, DnD/штамп нет;
  - `app/(main)/schedule/components/mobile/MobileWeekView.tsx` — «Неделя»: 2 колонки-дня, ручной pan-движок `hooks/useTouchPanScroll.ts`, линейка времени, now-line, тап по шапке дня → `openDayView`;
  - `app/(main)/records/…` — мобильный список записей карточками (#808) + `app/components/shared/drawer/…` — см. п.2.
- **Фильтры мастеров/локаций**: `app/components/layout/Topbar.tsx` — `MultiSelect` мастеров (`filterMasterIds`) и локаций (`filterLocationIds`) + селектор вида («День мастеров»/«День локаций»/«Неделя», виден и на телефоне с 16.12). Состояние фильтров — `contexts/schedule/ScheduleViewContext.tsx` (локальный useState, не URL); view-состояние — URL-хук `hooks/useScheduleView.ts` (`/schedule?view=&date=&col=`).
- **API событий**: `contexts/schedule/ScheduleDataContext.tsx` — `getActivities({ date_from: weekStart, date_to: weekEnd, per_page: 100 })` (ключ `qk.activityRange`); **параметра `master_id` у getActivities нет** (есть `date_from/date_to/service_id/q/page/per_page`, `packages/api-client/src/endpoints.ts:601`) — скоуп «только мои занятия» фронтоном не сделаешь без бэка либо клиентской фильтрации по `masterId`. Записи занятия: `useActivityRecords` в `hooks/useActivities.ts` — `getRecords({ activity_id, per_page: 100 })`; у `getRecords` параметр `master_id` **есть** (`endpoints.ts:727`).

## 5. Клик по событию

- Открывается **модалка** `app/components/modal/ActivityDetailsModal/ActivityDetailsModal.tsx` (portal в body, fullscreen ниже md — #808), а не drawer. Композиция: `TabNav` + вкладки.
- **«Настройка» (event edit)** = вкладка `SettingsTab.tsx` (`app/components/modal/ActivityDetailsModal/`) — инстант-патчи через `ScheduleDataContext.updateActivity` (PATCH `/api/v1/activities/{id}`): сервис, мастер, локация, вместимость, длительность, приватность, дата-время. Прочие edit-действия в модалке: футер **«Удалить активность»** (`btn-delete-activity`, deferred-удаление #286), вкладка **«+ Новая запись»** (`NewRecordTab.tsx`), вкладки клиентов `client-{recordId}` → `ClientTab.tsx` (полноценный CRUD записи: визиты, платежи, статусы, комментарии, удаление записи через `useDeleteRecord`), переход в профиль клиента через `open-profile-*`.
- **Список записей занятия** — уже отдельный data-flow: `useActivityRecords(activity.id)` в модалке строит вкладки из `RecordResponse[]`; сам `ClientTab` — автономный компонент на `useRecordData(recordId, clientId)` и собственных мутациях, т.е. «read-only список записей» можно собрать, выбрав из него блоки `RecordSummary`/`RecordVisitsTable`/`RecordPaymentsTable` (`app/components/shared/record/blocks/…`) и не монтируя мутационные части. Однако прямого read-only режима у модалки нет — режимы только `'edit' | 'quickAdd' | 'create'`.

## 6. PWA (#808)

- `app/lib/manifest.ts` (`buildAppManifest`) + `app/manifest.webmanifest/route.ts` — манифест подаётся route handler'ом (обход бага Next 14 с basePath); `<link rel="manifest">` задаётся явно в `app/layout.tsx` (`metadata.manifest`), плюс `viewportFit: 'cover'`, `themeColor: '#004D56'`.
- **Сервис-воркера нет** — grep по `serviceWorker/workbox/sw.js` пуст; installability держится на манифесте. Иконки: `app/icon.png` (192), `app/apple-icon.png` (180), `public/icons/icon-maskable.png` (512), генератор `scripts/generate-icons.mjs` (пиннится тестом `app/__tests__/generate-icons.test.ts`). Роли в PWA-слое нет — манифест един для всех; safe-area-инсеты в `MobileHeader.tsx` тоже роль-агностичны. Для #809 PWA трогать не нужно (кроме, возможно, `start_url`-логики — сейчас `${basePath}/` → редирект на `/schedule`, что для мастера как раз подходит).

## 7. Тесты (поверхность #809)

- **Unit** (`frontend/admin/__tests__/`):
  - меню/шелл: `Menubar.test.tsx`, `app/components/layout/__tests__/MobileHeader.test.tsx`, `MainLayoutGuard.test.tsx`, `MainShell.shell.test.tsx`, `AuthContext.test.tsx`, `UserMenu.test.tsx`, `MyDataModal.test.tsx`, `shared/drawer/__tests__/Drawer.test.tsx`;
  - расписание: `schedule/MobileDayView.test.tsx`, `schedule/MobileWeekView.test.tsx`, `DayView.test.tsx`, `WeekView.test.tsx`, `DayColumn.test.tsx`, `ActivityCard.test.tsx`, `ActivityDetailsModal.test.tsx`, `ActivityDetailsModal.mobileLayout.test.tsx`, `schedule/ScheduleDataContext.test.tsx`, `schedule/ScheduleViewContext.test.tsx`, `Topbar.test.tsx`, `Toolbar.test.tsx`;
  - PWA: `app/__tests__/manifest.test.ts`.
- **E2E** (`frontend/admin/e2e/`, проект `mobile` = `e2e/mobile/**`, конфиг `playwright.config.ts`):
  - роль: `master-role-menu.spec.ts` (S4a-c: guard, фильтр меню, read-only услуги), `master-role-schedule.spec.ts`, `master-role-smoke.spec.ts`, `auth-roles.spec.ts` и др.; мастер-сессия — фикстура `e2e/fixtures/master-session.ts` (`useMasterSession`, seed `+79990000002/master12345`);
  - мобильное #808: `e2e/mobile/schedule-day.spec.ts`, `schedule-week.spec.ts`, `records.spec.ts`, `record-create-transfer.spec.ts`, `manifest.spec.ts`, `visual-regression.spec.ts`, хелперы `e2e/mobile/helpers.ts`;
  - модалка/события: `activity-details-modal.spec.ts`, `schedule-day-view.spec.ts`, `schedule-filters.spec.ts`, `navigation.spec.ts`, `activity-deferred-delete.spec.ts`.

## CAVEAT: файлы мобильного Day view (точки коллизии с параллельной переработкой)

Ядро перерабатываемого мобильного «Дня» (uncommitted в host-дереве):
- `frontend/admin/app/(main)/schedule/components/mobile/MobileDayView.tsx` — сам компонент (колонки-фильтры, слоты, long-press, модалка);
- `frontend/admin/app/(main)/schedule/page.tsx` — JS-ветвление desktop/mobile (mount MobileDayView);
- `frontend/admin/__tests__/schedule/MobileDayView.test.tsx` — юнит-тесты;
- `frontend/admin/e2e/mobile/schedule-day.spec.ts` + `e2e/mobile/helpers.ts` — e2e (testid-контракты `mobile-day-*`);
- общие зависимости, которые Day view потребляет и которые может задеть параллельная работа: `ActivityCard.tsx`, `contexts/schedule/ScheduleDataContext.tsx` (`scheduleIndex`, busy-колонки), `hooks/useScheduleView.ts` (`?view=&date=&col=`), `contexts/schedule/GridSettingsContext.tsx`.

## Gaps for #809 frontend

**Чего не хватает:**
1. **Скоуп «только мои занятия»**: `getActivities` не принимает `master_id` (`endpoints.ts:601`) — фронт не может запросить расписание только мастера; нужен бэкенд-параметр или серверный скоуп по сессии (сейчас `ScheduleDataContext` тянет всю неделю и фильтрует по `filterMasterIds` на клиенте).
2. **Режим «мои записи» отдельного экрана**: страница `/records` не имеет master-скоупа и read-only режима; у `getRecords` параметр `master_id` есть — но UI-ветки «мои записи» нет.
3. **Read-only режим ActivityDetailsModal**: модалка знает только `edit/quickAdd/create`; нет пропа/режима, скрывающего `SettingsTab`, футер «Удалить активность», «+ Новая запись», `ClientTab`-мутации (требование: клик по событию → только read-only список записей).
4. **Меню мастера = только «Расписание»**: сейчас фильтр #263 оставляет мастеру «Расписание», «Записи», «Фото», «Услуги» (в «Справочниках») — требуемое сужение до одного пункта потребует правки `getMenuItems`/`ADMIN_ONLY_SECTIONS` (Menubar.tsx — единый источник для desktop и mobile).
5. **Скрытие мобильного «+» (`MobileCreateButton`) и создания по тапу/long-press** (слоты `MobileDayView`, canvas `MobileWeekView`) для read-only мастера — сейчас роль не проверяется ни в одной точке schedule-экрана.
6. **Автоскилер к «своей» колонке**: для мастера «День» должен, вероятно, открываться сразу на его колонке (сейчас initial scroll только в Week view на «сегодня»; в Day view скупа нет).
7. **Серверные/клиентские guard-и на мутации** (PATCH/DELETE activity, create record) для master-ветки UI — фронтовых условий нет, ставки только на бэкенд-permissions.

**Что переиспользуется:**
- Роль и права уже в контексте: `useAuth()` → `user.role`, `permissions`, `can()`, `master` (MasterSnapshot с id мастера — ключ для «моего» скоупа) — `contexts/AuthContext.tsx`.
- Готовый ролевой guard-паттерн и `NoAccessScreen` + master-фильтр меню #263 + master e2e-инфраструктура (`useMasterSession`, 8 spec'ов `master-role-*`).
- Мобильный layout #808 целиком: `MobileHeader`/Drawer (меню сведётся правкой одного источника), `MobileDayView`/`MobileWeekView` как каркас, `getSectionTitle`, `useIsMobile`-ветвление в `schedule/page.tsx`.
- Read-only-сырьё для списка записей: `useActivityRecords` + блоки `app/components/shared/record/blocks/*` (`RecordSummary`, `RecordVisitsTable`, `RecordPaymentsTable`, `RecordComments`) отделяются от мутационного `ClientTab`.
- Фильтры мастеров (`filterMasterIds` + `MultiSelect` в Topbar) — готовый механизм «одна колонка = мой мастер», если решено не трогать API.
- PWA (манифест + fullScreen-модалки + safe-area) — роль-агностична, ничего менять не требуется.

## Замечание главного сеанса (сверка двух скаутов)

Пункт 1 «Gaps» фронта скаут сформулировал без учёта бэкенда: серверный скоуп уже сужает `GET /activities` и `GET /records` до «своих» для мастер-сессии (см. бэкенд-отчёт, п.4–5) — фронт не обязан фильтровать сам, данные приходят уже только свои. Параметр `master_id` в списке занятий для этого и не нужен. Узкий контракт `/my/master/*` нужен по правилу «разный контракт = отдельный эндпоинт» (решение в спеке #809), а не потому, что фильтрация отсутствует.
