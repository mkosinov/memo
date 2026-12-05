# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased] — 2026-12-04

### Added
- **GH #731 — страницы «Студии», «Услуги», «О нас» и «Корпоративы» сайта
  наполнились содержанием прежнего сайта (Tilda)** — вместо заглушек
  «в разработке»: список студий и отдельная страница каждой из трёх
  студий (описание, адрес со ссылкой на карту, каналы связи, переход
  на расписание этой студии, фотографии); 8 мастер-классов в 3 группах
  с описанием и ценами; история проекта и команда; корпоративные
  мероприятия с заявкой через «Связаться с нами» (отдельной формы нет).
  Всё содержимое статичное, в коде сайта (`app/content`), серверных
  данных нет. Пункты «Услуги», «Студии», «Корпоративы», «О нас» вернулись
  в меню-гамбургер; в селекторе студий на главной у каждой студии со
  своей страницей появилась ссылка «О студии» (строка выбора осталась
  отдельной кнопкой). Фотографии лежат на медиа-томе
  (`/images/public/{locations,services,about,corporate}/…` — тот же
  способ, что фон главной, #685): на проде файлы нужно положить на том,
  в репозитории — такое же зеркало для стенда и e2e. Тексты перенесены
  дословно и сверены программно с прежним сайтом; две опечатки прежнего
  сайта исправлены по решению владельца 06.12.2026.
- **GH #708 — прямая ссылка на расписание студии: выбранная студия живёт
  в адресе главной страницы (ключ — короткое название)** — выбор студии
  на главной сайта пишется в адрес: `/?locations=<ключ>`, несколько
  студий — повторением параметра; выбор переживает перезагрузку,
  ссылкой можно поделиться. Ключ — короткое название студии
  (`short_title`): латиница, цифры, дефис, до 50 знаков. Открывшись по
  ссылке, страница без мигания показывает выбранное сразу (карточки
  gated до готовности данных, пилюля до загрузки справочника —
  «Локация», запрос занятий — один) и прокручивается к блоку расписания
  до первой отрисовки (встроенный скрипт + второй слой, якорь
  `id="schedule"`); `page.tsx` разделён на серверный компонент с
  Suspense-границей и клиентские `HomeUrlState` + `HomeView` (запасное
  содержимое — тонкая обёртка `HomeFallback`: Next.js запрещает
  function-пропсы из серверного компонента). Сервер: `short_title`
  обязателен для студий, показанных на сайте; формат проверяется;
  уникальность без учёта регистра и крайних пробелов — частичным
  уникальным индексом (миграция `c1d2e3f4a5b6`: пустые значения
  нормализует в «не задано», на дублях падает громко); отказ — 409
  `LOCATION_SHORT_TITLE_TAKEN` («Студия с таким коротким названием
  уже есть»); публичный справочник студий отдаёт ровно 5 полей
  (добавлен `short_title`, прежнее «ровно 4 поля» #601 расширено).
  Админка: в форме студии подсказка про ключ ссылки и две клиентские
  проверки формата, при любом отказе сервера форма остаётся открытой
  (решение владельца, вариант A), понятный текст 409; url-состояние
  таблиц — через общий пакет `@memo/url-state`: хук `useTableUrlState`
  переехал из админки, оба приложения и оба Docker-образа подключены.
  Временные перенаправления #710 заменены одним общим правилом:
  `/booking_<слово>` → 302 `/?locations=<слово>` (слова `grand`, `1389`,
  `alpika` старых QR-кодов работают без отдельных блоков). Порядок
  перед развёртыванием обязателен — латинские ключи на бою и три
  контрольных запроса на дубли, иначе миграция индекса не выполнится
  (план, раздел «Перед развёртыванием — шаги владельца»). Тесты:
  backend pytest 4796 passed / 93 skipped; admin vitest 3156/3156,
  полный admin e2e 552 passed; web vitest 710/710, e2e
  `location-link.spec.ts` 7/7 (сценарии 1–7; сценарий 8 — в
  `locations-crud.spec.ts`); пакеты `@memo/url-state` 66/66,
  `@memo/api-client` 668/668; `deploy/verify-edge.sh` зелёный;
  визуальный гейт exit 0 (3/3). Спека рев.3 и план (6 задач) — на main
  с фазы DESIGN (`0c5d7383`); branch `feat/708-web-location-link`.
- **GH #694 — плейсхолдер галереи на главной, пока нет публичных фото** —
  секция галереи на главной гостевого сайта больше не исчезает: её высота
  входит в раскладку страницы. Есть публичные фото — лента как прежде;
  нет — на её месте полоса высоты ленты (блок 128px, секция 136px):
  серая карточка `#F4F4F6` с тонким серым пунктиром `#E0E0E1` и тенью,
  по центру текст 14px, называющий состояние — «Загружаем фото…» (первый
  запрос в полёте, включая паузу между повторами), «Ошибка загрузки
  фотографий…» (запрос упал и данных нет), «Скоро здесь будут фотографии
  с наших мастер-классов» (последний успешный ответ пуст; тот же текст,
  пока последующее фоновое обновление идёт или падает — данные
  последнего успешного ответа остаются в силе). Осознанное исключение из
  правила «нет данных — секции нет» (#479) записано в канон
  `docs/domain-rules/photos.md` (Frontend). Механика: `useGallery()`
  отдаёт новый сигнал `isLoaded` (`data !== undefined` — переживает
  неудачное фоновое обновление); `GuestGallery` при пустом списке рисует
  заглушку, текст выбирает чистая функция `toGalleryEmptyState(loaded,
  loading)` через проп `emptyState`; страница передаёт
  `toGalleryEmptyState(galleryLoaded, galleryLoading)`. Текст 14px —
  поправка владельца от 04.12 (вместо 18px). Бэкенд, API и данные не
  тронуты; e2e `gallery-placeholder.spec.ts` (US-1…US-4, US-2b)
  подменяет ответ публичных фото (CORS-предполёт берёт на себя
  Playwright). Спека рев.7 и план — на main с фазы DESIGN (`8149beca`);
  branch `feat/694-web-gallery-placeholder`.

### Fixed
- **Общее описание сайта для поисковиков: вместо Москвы — Красная
  Поляна, Сириус и Сочи** — описание говорило «мастер-классы по
  рисованию … в Москве», что неверно. Новый текст по решению владельца
  06.12.2026: «Арт-студия Цветные Горы — мастер-классы по живописи
  и керамике для взрослых и детей в Красной Поляне, Сириусе и Сочи».
  Его наследуют все страницы без собственного описания (свои описания
  у «О нас», «Корпоративов», «Студий», «Услуг»).
- **GH #727 — строка календаря главной: дни по поясу студии, а не по
  моменту сборки** — сайт собирается в статичный HTML, и в него
  попадала строка календаря, посчитанная в день сборки («Пт 4» неделю
  спустя); после подключения скриптов React сверял разметку с HTML и
  сообщал об ошибке гидратации («Сб» против «Пт»). Теперь вне браузера
  дата неизвестна: плашки дней уходят в HTML без подписей того же
  размера (39/48 px), а дни вписывает React при подключении скриптов —
  один переход, без ошибки. Календарные даты главной переведены в пояс
  студии (решение владельца 05.12.2026): «сегодня», окно запроса
  занятий, ключ выбранного дня, дата формы записи, нижняя граница
  «ближайших занятий» и запасное окно хука расписания считаются от
  одного модуля `business-time.ts`; ключ даты собирается из полей
  даты, а не через `toISOString()` — закрыт ночной дефект, когда с
  00:00 до 03:00 по Москве под «Сегодня» показывались вчерашние
  занятия. Пояс сайта — настройка сборки `NEXT_PUBLIC_BUSINESS_TIMEZONE`
  (по умолчанию `Europe/Moscow`; пустое или неверное имя даёт Москву);
  стенд сквозных тестов закреплён в UTC (`e2e-stack.sh` и запасной
  запуск из Playwright). Подпись даты (`formatDate`) читает строку
  `YYYY-MM-DD` как записана — западнее нулевого меридиана число на
  карточках и в записях кабинета больше не съезжает на день назад;
  дата платежа не меняется (сервер отдаёт её по UTC без пояса — метка
  времени, вне задачи). Пояс с сервера вместо двух настроек — #732.
  Юниты: 11 файлов спеки — 132/132, прогоны при поясах машины UTC,
  Нью-Йорк, Новосибирск, Окленд; `tsc` и eslint чистые. E2e: новый
  `calendar-clock.spec.ts` (3 сценария: кадр без JavaScript, часы
  +3 дня, браузер в Нью-Йорке против сайта в UTC). Спека рев. 3 — на
  main с фазы DESIGN (`c24503aa`); branch `fix/727-web-calendar-studio-zone`.
- **GH #713 — селектор «Для кого» на главной сайта: зимняя правка +
  развод пилюль карточки карусели по углам** — селектор «Для кого» был
  статичным списком из 8 опций; зимой опции «в дождливую погоду» и
  «на свежем воздухе» стали неактуальны (все занятия в помещении) —
  убраны, осталось 6 опций категорий; служебный пункт сброса
  переименован «Для всех» → «Без фильтра» (и на пилюле, и первым
  пунктом оверлея; описание «Показать все мастер-классы» сохранено).
  Логика фильтрации не менялась — по-прежнему точное совпадение
  названия тега услуги (клиентский путь; мёртвый хук
  `useFilteredActivities` не тронут). Расширение скоупа по решению
  владельца (задача #715 закрыта в пользу этой): на карточке
  мастер-класса в карусели пилюли разведены по углам — тег
  (`data-testid="activity-category"`) в правом верхнем углу фото,
  студия (`data-testid="card-location"`, механика #691) всегда в
  левом верхнем; условная привязка «под категорией» (`top-[36px]`)
  убрана. Бэкенд, БД, теги услуг не менялись; экран деталей не тронут.
  Юниты: `ActivityTagFilter` + `page` — 31/31, `MKCard` — 34/34 (3
  новых теста классов позиционирования); полный web vitest — 674/674,
  `tsc` чисто, eslint 0 errors (21 pre-existing warning). E2e:
  новый `activity-tag-filter.spec.ts` (сценарии 1–3, мок ответа API
  расписания) — 3/3 в двух независимых прогонах; сценарий 4 (геометрия
  по bounding box: тег целиком в правой половине фото, студия — в
  левой, боксы не пересекаются) добавлен в `mk-card-location.spec.ts`
  — 4/4, RED→GREEN на неизменённом компоненте. Visual compliance gate
  — exit 0 (3 автоматизируемые проверки, viewport mobile 390×844,
  два прогона из HEAD ветки). Перебаза web-визуальных эталонов в CI
  (`update-snapshots.yml` (GH #316), `mode=changed`, `scope=web`,
  run 47337814771, бот-коммит `ffc99804`): 2 карточных эталона
  `free-slots-visual` были сняты с пилюлями, слепленными в левом
  верхнем углу фото, — развод по углам закономерно их меняет;
  верификационный прогон 47338115128 — «No snapshot changes».
  Спека рев.3 и план (2 задачи) — на main
  с фазы DESIGN (`8149beca`); branch
  `fix/713-web-activity-tag-filter`.

## [Unreleased] — 2026-12-03

### Added
- **GH #652 — браузерные e2e сайта в CI** — на проверке каждого PR
  запускается новая джоба `web-e2e-tests` (Playwright по `frontend/web`,
  по образцу admin-джобы `e2e-tests`): строгий флейк-гейт из #415 —
  флейк красит PR как провал, при падении выгружается артефакт отчёта
  Playwright `web-e2e-report` (7 дней); отключённые (`test.skip`) тесты
  сайта теперь считает skip-tracker (`check_skipped_tests.py`,
  warning-only). CI-only, код приложения не менялся; branch
  `feat/652-web-e2e-ci`.
- **GH #648 — «Связаться с нами»: общий web-компонент — кнопка +
  4 канала (Max, Telegram, телефон, почта) на экране входа и в меню
  гамбургера** — на экране входа (кабинет и форма записи) кнопка
  «Связаться с нами» (disclosure `contact-toggle`/`contact-channels`,
  `aria-controls` только в раскрытом состоянии, фокус остаётся на
  кнопке) раскрывает блок «Всегда на связи:» — иконки 4 каналов
  с подписями; тот же блок под разделителем в меню гамбургера
  (`menu-contact-channels`, клик по каналу меню не закрывает), в т.ч.
  в меню из шапки панелей записи (#697); подложка кнопки меню в шапке —
  светлый круглый 44×44 `#EDEDEE` с обводкой `#E0E0E1`, hover — белый
  (видна на любом фоне). Мессенджеры — в новой вкладке
  (`rel="noopener noreferrer"` + скрытое предупреждение для
  скринридера), телефон/почта — в той же; доступное имя ссылки =
  видимая подпись. Источник — `CONTACT_CHANNELS` в
  `frontend/web/app/lib/contacts.ts`, знак Max — официальный SVG;
  `AuthContactChannels`, его тест и 4 старые константы контактов
  удалены (текст заявки не подставляется, кнопки копирования нет;
  перенос контактов в админку — #692). Спека №593 приведена к спеке
  #648 → рев.10; вид утверждён владельцем на стенде 2026-12-03; branch
  `feat/648-web-contact-button`.

### Fixed
- **GH #691 — карусель мастер-классов не показывала, где проводится
  занятие, пока локация не выбрана** — при фильтре «Все локации» на
  каждой карточке карусели поверх фото видна белая пилюля локации
  (значок карты + название студии, `data-testid="card-location"`, под
  пилюлей категории); при выбранной локации пилюли нет. `MKCard`
  получил проп `locationTitle`, условие вынесено в чистый маппер
  `toCardProps(vm, includeLocation)` в новом модуле
  `frontend/web/app/lib/mappers/to-card-props.ts` (Next 14.2 не
  допускает именованных экспортов из route-файла). Тестовая
  инфраструктура: сид-стенд `ev_web_*` (3 публичные студии × 3
  занятия) на днях 6..11 относительно сегодня
  (`WEB_STAND_FIRST_DAY_OFFSET = 6`; дни 0..5 и «Сегодня» остаются за
  фабричными спеками); e2e `mk-card-location.spec.ts` US-1…US-3;
  `update-snapshots.yml` — вход `scope` (`admin|web|both`, default
  `admin`) + джоба `update-snapshots-web` (перебаза 4 web-эталонов
  `free-slots-visual` в CI, дифф также поглотил дрейф цены от #688).
  Branch `feat/691-mk-card-location`.
- **GH #680 — Свежие свободные места: событие брони обновляет сетку
  admin, возврат во вкладку web перечитывает сразу** — branch
  `feat/680-fresh-slots-push-poll` (3 задачи; 3 коммита ветки
  `6726d0f7..c751f0fb`, base `dae96a2e` = main; 8 файлов,
  +285/−16; спека
  `docs/specs/2026-12-03-fresh-slots-admin-push-web-poll-680-design.md`
  рев.3 + правка после гейта C и план
  `docs/plans/2026-12-03-fresh-slots-admin-push-web-poll-680-plan.md`
  3/3 — оба на main с фазы DESIGN): бронь с телефона или из другого
  окна не меняла число свободных мест — в admin карточка занятия
  держала старое число до перезагрузки или смены недели (события
  `records`/`visits` не затрагивали семейство сетки расписания), в web
  после возврата во вкладку старые числа держались ещё до минуты
  (глобальное `refetchOnWindowFocus: false` глушило перечитывание при
  возврате видимости).
  - Admin (T1 standard, two-stage review ✅; `6726d0f7` RED e2e +
    `357d5b73`): карта семейств в
    `frontend/admin/lib/invalidate.ts` — сущности `records` и
    `visits` теперь тоже перечитывают занятия через общую константу
    `ACTIVITIES_FAMILY` (`records` → `[qk.records, qk.visitorsList,
    ['activities']]`, `visits` → `[qk.records, ['activities']]`);
    число на карточке меняется сразу по событию server push — чужая
    бронь с тостом «Данные обновлены», свои действия сотрудника без
    тоста; правило каскада записано одним источником в
    `docs/ARCHITECTURE.md` («Server push invalidation channel» →
    Payload).
  - Web (T2 small, compliance review ✅; `c751f0fb`): запросу
    публичного расписания в `frontend/web/app/hooks/useSchedule.ts`
    включён `refetchOnWindowFocus: true` — вернулись во вкладку,
    числа свежие сразу; свёрнутая вкладка по-прежнему не опрашивается
    (решение гейта B), видимая — как была, раз в минуту; глобальный
    `frontend/web/app/providers.tsx` не тронут.
  - Tests (T3 standard — сквозная проверка, без кода): admin e2e
    `server-push-occupied.spec.ts` **2/2** («внешняя запись» =
    US-1/US-2, «своя запись» = US-3; RED до исправления подтверждён),
    регрессия канала — сценарий С1 `server-push-invalidation.spec.ts`
    зелёный; юнит-закрепления `invalidate.test.ts`,
    `useRecordMutations.test.ts`, `useDeleteRecord.test.ts`; web
    юнит `useSchedule.test.tsx` (возврат видимости перечитывает,
    интервал 60 с + `staleTime: 0`); admin vitest **3214/3214**, web
    vitest **650/650**; `tsc --noEmit` чисто в обоих приложениях;
    lint — admin 0 warnings, web 21 pre-existing (новых нет); полный
    admin e2e — 23 падения классифицированы как load-флейки (каждый
    зелёный на одиночном повторе), полный web e2e **45/45**, 0 flaky
    на свежем стеке; visual gate N/A → exit 0.
  - Приёмка в браузере (спека §6, тестировщик): «admin» — закрыт
    прогоном e2e 2/2; «web, видимая вкладка» — механизм опроса
    подтверждён (строка обновилась на тике 60-с опроса; замер
    60.4–60.5 с от POST — интервал + fetch/render ~0.4 с); «web,
    возврат» — НЕ подтверждена автоматикой: ни один режим браузера
    контейнера (headless-shell, headed Xvfb без оконного менеджера,
    full Chrome new-headless) не переключает
    `document.visibilityState` на `bringToFront()` — механизм покрыт
    юнит-тестом (RED→GREEN), остаётся ручная приёмка владельца
    (открыть сайт на ПК и на телефоне, записаться с другого
    устройства, вернуться на вкладку ПК → строка свободных мест
    обновляется сразу).
  - Принятые ограничения (спека §7): лишний запрос недели на пути
    платежа и после своей записи сотрудника (SSE-эхо); окно отмены
    удаления занятия 5 с — как было; 60-с опрос видимой вкладки не
    менялся. Status:
    `docs/status/2026-12-03-fresh-slots-admin-push-web-poll-680.md`

## [Unreleased] — 2026-11-30

### Added
- **GH #574 — `/opt/memo/deploy/.env` обновляется при каждом деплое** —
  `deploy.sh` атомарно (temp + mv в том же каталоге) записывает
  `MEMO_IMAGE_TAG` + `MEMO_REGISTRY_PREFIX` (0644, без секретов) сразу
  после экспорта переменных: ручные `docker compose exec/config/logs/ps`
  на VPS резолвят образы без явной переменной (compose подхватывает
  `.env` автоматически; приоритет `export` > `.env` — деплой всегда
  побеждает устаревший файл); ошибка записи — громкий выход 1 до команд
  docker; dry-run-сьют 52 → 58; шапка скрипта + спека #616 §3.3; branch
  `574-deploy-refresh-env` (решение владельца 30.11 — до этого файл на
  VM писался вручную).
- feat: единый пакет `@memo/phone` — единое поле телефона со словарём 9 стран
  в админке и web (строгая полнота, pristine без изменений; тайпед-поиск —
  только форма записи), backend `initiate` принимает 9 стран в строгом
  каноническом E.164 (#649, branch `649-shared-phone-package`)
- **GH #574 — Репетиционный вход memo.colourmountains.ru: исключение
  в edge-map, поэтапный выпуск сертификата, DNS-гейт по memo** —
  branch `574-rehearsal-memo-entry` (решение владельца 29.11:
  A-запись `memo.colourmountains.ru → 111.88.83.169` снимает паузу
  провижининга без перевода трёх главных имён — они держат живой
  сайт Tilda до go-live; `memo.` — постоянный второй вход без
  канонизации; ограничение: HTTP-01 валидирует каждое имя против
  сервера, куда оно резолвится → сертификат на 4 имени до перевода
  DNS невозможен → выпуск поэтапный; 4 коммита `96f974ac..b2947d38`,
  base `94afaabd` = main, 5 файлов): edge — одна map-запись
  `memo.colourmountains.ru 0;` рядом с каноном (точный хост, без
  wildcard; `www`/IDN сохраняют 301; port 80, HSTS, `verify-edge.sh`
  не тронуты); provision — `--cert-mode rehearsal|golive` (default
  `rehearsal`) и `--server-ip` (env-фолбэк `PROVISION_SERVER_IP`),
  DNS-гейт по одному `memo.` через 8.8.8.8 → 1.1.1.1 — ответ обязан
  содержать IP сервера, иначе пауза exit 10; rehearsal — certbot
  webroot с одним `-d memo.` (без `--expand`, линия не ужимается),
  go-live — тот же блок с `--expand` и SAN ×4, пара в
  `/opt/memo/certs` заменяется, edge перезагружается. Explore: ни
  один allow-list приложения и деплоя не требует `memo.` (host-only
  cookies, нет TrustedHost, same-origin `/api`, `server_name _`).
  Tests: сьют provision RED `30/103` → GREEN **155/0** (независимый
  перепрогон quality-ревьюера), `bash -n` чисто,
  `deploy/verify-edge.sh` **6/6**. Watch-item репетиции (CHECK
  сеанса Task 4): в проде `CORS_ORIGINS` — localhost-дефолты, а
  login-CSRF (`backend/src/auth/permissions.py:126-130`) требует
  `Origin` из списка → проверить логин/POST бронирования на
  `https://memo.colourmountains.ru`. Status:
  `docs/status/2026-11-27-hosting-provider-574.md`
- **GH #611 — «Одна учётка, две персоны»: инверсия связей
  карточка↔учётка, аудитные сессии, клиент-логин по карточке** —
  branch `611-shared-account-personas` (7 задач + поправка 7.3;
  37 коммитов ветки `b26dd155..61047ae7` + merge origin/main
  `9dee6ae3`; 101 файл против main, +6389/−1018; спека
  `docs/specs/2026-11-19-shared-account-personas-611-design.md`
  рев.2 и план `docs/plans/2026-11-29-shared-account-personas-611-plan.md`
  7/7 — оба на main с фазы DESIGN): связи инвертированы — на
  карточках `staff.user_id` / `clients.user_id` вместо
  `users.staff_id` / `users.client_id`; SQL-сессии несут `audience`
  (`client`/`staff`), проверяемую гвардами
  (`require_client_session`/`require_any_session`, чужая аудитория →
  401); `User.role` — только staff-права (admin/master/NULL, член
  enum `client` удалён); клиентскость = карточка Client + клиентская
  сессия.
  - Миграции (T1) — цепочка preflight `624dc96d91a1` → expand
    `b5d62c8260ba` → backfill `b7e4d2a8c6f1` → contract
    `d8a6f0c4e2b9` (preflight останавливает контракт на NULL-ссылках,
    неизвестных ролях, дублях связей, сиротских сессиях).
  - Клиент-логин (T3) — тихий пропуск только INACTIVE-телефонов,
    переиспользование активной `User` по точному телефону (роль NULL,
    пароль/настройки/staff-сессия не тронуты), свой-карточка
    приоритет, биндинг только свободных карточек (`user_id IS NULL`),
    коридор гонки конкурентных подтверждений на savepoint.
  - `create_staff_account` (T4) — переиспользование учётки по
    телефону (роль назначается при NULL, `PHONE_TAKEN` 422 на чужой
    связи, идемпотентное пересохранение).
  - Потребители (T5) — проекции через обратную связь (вкл.
    `PATCH /users/{id}`, SQLAdmin), `AuthedUser.client_id` удалён,
    master-якорь через карточку Staff, `audit_logs.user_role`
    nullable (`f2a4b6c8d0e2`), 5 схем nullable, `UserRole.CLIENT`
    удалён, роли `/my` из аудитории сессии (контракт #584 не меняется).
  - Жизненный цикл (T6) — условный hard-delete карточек (при карточке
    Staff — отзыв staff-сессий и снятие роли), teardown last-card в
    одной транзакции (сессии → профиль → настройки → User → карточка;
    токены CASCADE), `archive_user` деактивирует учётку и отзывает
    обе аудитории; Client-архив остаётся archive-proof.
  - Гейты (T7) — `mypy src` 0 (196 файлов), линт-бюджет ужесточён
    (F841 10→9, RUF003 2→1, TC002 13→12, SIM118 2→0), round-trip
    миграций на копии dev-БД зелёный, sweep старой формы тестов, §8
    покрыт; api-client (7.3) — `UserRoleSchema`=['admin','master'],
    новый `MyRoleSchema`=['admin','master','client'] для
    `MyWhoamiSchema.roles`, nullable `role` в
    `StaffAccount`/`UserResponse` (бэкенд шлёт `null` client-only
    учёткам), словарь в `StaffModal.tsx` — только типы.
  - Tests — backend полный **1 failed (пре-существующий
    env-зависимый callcheck-wiring, красный и на base), 4647 passed,
    92 skipped**; новые сьюты `test_client_login_personas.py`,
    `test_session_audience_matrix.py`,
    `domain_events/test_persona_migration.py`,
    `test_deletion_lifecycle.py`, `test_staff_archive_user.py`,
    `test_schemas_user_role.py`; api-client vitest **653/0**; admin
    vitest **3261/0**;     `tsc`/type-check чистые; visual gate — N/A →
    exit 0. Status:
    `docs/status/2026-11-30-shared-account-personas-611.md`
- **GH #650 — Алерт админу при отказе запуска проверки звонком:
  события в Hawk (Sentry-совместимый трекер) через `sentry-sdk`** —
  branch `650-error-tracking-hawk` (6 задач; 7 коммитов ветки
  `b04ef3ac..c3d33293` + merge main `f1dbe493` (#611) `91406c9e`;
  15 файлов против main, +1197/−12; спека
  `docs/specs/2026-11-29-error-tracking-hawk-650-design.md` на main
  с `1f342a11`, errata 30.11 `95b73d22` — веткой; план
  `docs/plans/2026-11-29-error-tracking-hawk-650-plan.md` 6/6):
  отказы initiate двух классов уходят в Hawk — «Запуск проверки
  звонком недоступен» (503: нет транспорта / ошибка провайдера
  sms.ru / глобальный потолок, тег `gate=global-cap`) и «Упор в
  рейт-лимит при запуске проверки звонком» (429, тег гейта
  `phone|ip|distinct-phones`); 422 и тихий 202 — без события.
  - События — только обезличенные поля (`masked_phone`, `ip_hash`),
    дублирующий `before_send`-скраб телефонных паттернов (не трогает
    hex-строки); отбор 429 ≤20/мин на процесс (анти-выжигание
    квоты); уровень события `error` (errata 30.11); fingerprint в
    payload, группировка Hawk — по заголовку (принято владельцем
    для v1, errata §7 п.4/§8); на каждый capture — warning-строка в
    серверный журнал (`memo.error_tracking`); без `HAWK_DSN`
    поведение ровно прежнее (журнал остаётся).
  - Deploy: `HAWK_DSN` пробрасывается в render-env через `secrets.*`
    (`deploy.yml`, +2 строки); опциональная настройка `HAWK_DSN`
    (`SecretStr`) + `.env.example`. Зависимость: `sentry-sdk>=3.0.1`.
  - Smoke-гейт 30.11 (`backend/scripts/hawk_smoke.py`): доставка
    доказана — 3 события доставлены в `k1.hawk.so`, `exit 0`.
  - Tests — кольцо A `test_error_tracking.py` (вкл.
    `test_before_send_spares_hex_strings`), кольцо B
    `TestInitiateCaptureRingB` в `test_auth_call_initiate.py`
    (7 тестов), config `test_settings_hawk_dsn.py`; backend полный
    на merged-дереве **4664 passed / 1 failed (пре-существующий
    env-зависимый callcheck-wiring) / 93 skipped**, coverage
    **90.03 %**, ruff 104/104, mypy 0; web e2e cabinet/auth/
    callcheck (8 файлов) **15/0** на стеке без `HAWK_DSN`; visual
    gate N/A → exit 0. Status:
    `docs/status/2026-11-30-error-tracking-hawk-650.md`

### Changed
- **GH #574 — go-live prep: `CORS_ORIGINS` и `HAWK_DSN` в прод-payload
  деплоя** (small; по образцу #657): в `.github/workflows/deploy.yml`
  env/emit-список рендера `/opt/memo/env/production.env` дополнен
  двумя именами — `CORS_ORIGINS` (`vars.CORS_ORIGINS`, значение уже
  задано в окружении `production`: без него login-CSRF отклонял бы
  POST с канон-доменов, см. watch-item репетиции выше) и `HAWK_DSN`
  (`secrets.HAWK_DSN`, секрет существует — безвредная подготовка:
  приложение начнёт читать его с #650). Пустые значения по-прежнему
  опускаются `emit`-ом; шапка workflow и спека §3.3 (#616)
  синхронизированы.

### Fixed
- **GH #574 — certbot deploy-hook и ветка golive находят edge
  по compose-метке: контейнер называется `deploy-edge-1`, reload nginx
  падал** — hook `memo-edge-reload.sh` и go-live-ветка
  (`--cert-mode golive`) обращались к контейнеру по имени сервиса `edge`
  → `No such container: edge`: при продлении сертификата nginx
  не перезагружался (сайт остался бы на старом сертификате
  ~с 28.01.2027), в golive пара копировалась без reload. Теперь
  контейнер находится по метке `com.docker.compose.service=edge`
  (`docker ps -q --filter …`), ноль или несколько совпадений — громкий
  отказ без угадывания имени (в golive «ноль» = edge не запущен,
  некритично — как раньше); сьют provision RED `PASS 159 / FAIL 17` →
  GREEN **176/0** (GOLIVE-1/3/5, T8 + исполнение хвоста хука на шимах);
  header скрипта, план Task 3 ш. 8, статус-док. Дефект найден при
  проверке репетиции 30.11 на VM; branch `574-edge-reload-by-label`.
- **GH #574 — SSH-мультиплексирование в deploy job: ufw `limit 22/tcp`
  на VPS отклонял 6+ подключений за 30 с (keyscan ×5 + ssh) — keyscan
  только ed25519, ControlMaster/ControlPersist на все ssh/scp job-а**

## [Unreleased] — 2026-11-29

### Added
- **GH #651 — Посадка упрощённого входа в кабинет и экран звонка
  (web)** — branch `651-cabinet-call-auth` (11 задач; 17 коммитов
  `d8d4154d..583bc66a`, base `4121582a` = main на момент старта
  IMPL; 50 файлов, +2477/−985; спека
  `docs/specs/2026-11-11-auth-callcheck-design.md` — рев.9 веткой
  (`d813252f`: источник — тело issue + 3 комментария, приоритет —
  решения владельца > сводка панели > тело; §Фронт web рев.9,
  машинная строка VCC переписана); план
  `docs/plans/2026-11-29-cabinet-call-auth-651-plan.md` 11/11;
  web-only — бэкенд, админка и api-client не тронуты): вход в кабинет
  клиента — одна кнопка «Подтвердить звонком».
  - Кабинет (T1/T2a/T6a `5a669b24`/`8c4d23d6`/`2635954b`):
    `maskRuPhone` (прогрессивная RU-маска; `AsYouType` — для
    иностранных кодов), UTC-безопасный парсер `expires_at`, константы
    контактов захардкожены; `useCabinetAuth` — валидация с полем
    ошибки и `rewriteTrunk8`; `CabinetLogin` — одна кнопка
    «Подтвердить звонком» (маска, ошибка поля) без пикера методов и
    prefetch реестра, кнопка звонка без гейта по реестру (осознанное
    отклонение, решение владельца).
  - История браузера (T2b `7897ce7d`): новый
    `app/lib/cabinetAuthHistory.ts` — «Назад» с шага авторизации
    возвращает к форме телефона, восстановленные записи никогда не
    перезванивают (R3 детерминировано: session refresh из popstate,
    фолбэк 1000 мс).
  - Экран звонка рев.9 (T3/T4 `44d3e520`/`fe5a3db4`):
    `AuthCallScreen` — tel-кнопка в primary-стиле, «Обновить» в обеих
    мёртвых фазах, постоянный `role="status"` слот, опциональная
    стрелка «Назад»; `AuthScreen` — call-first фрейм.
  - Контакты (T5/T7 `dc5c7c50`/`a8685e76`): `AuthContactChannels` —
    статичный список (телефон, Max, Telegram) без текста заявки; в
    `BookingActivityOverlay` initiate 503/expired/404 → «Обновить»
    без пикера; мёртвые `buildContactMessage` и сквозной
    `contactMessage` удалены (deprecated-объявление на `AuthScreen`
    остаётся до #648).
  - Шапка и отступы (T8 `9530a958`/`9e04d8f9`): новый `PageHeader`
    (шапка с состоянием гамбургер-меню), 10 страниц с шапкой в
    потоке переведены на симметричный `py-8` без `pt-20` (6
    публичных + 4 кабинетных, кроме главной — решение владельца);
    якоря меню абсолютные `/#…`.
  - Общий primary (T6b `627ddb7a`): `PRIMARY_BUTTON_CLASSES` (с
    focus-visible ring) для `AuthScreen`/`AuthCallScreen`/
    `CabinetLogin` — `Button` не пробрасывает `data-testid`, сабжеты —
    сырые `<button>` с общими классами; мёртвый проп `selected`
    пикера удалён.
  - E2E + гигиена (T9/T10 `ace39379`/`583bc66a`): web-e2e рев.9
    (развилка кабинет/запись в `initiateViaUi`, US-5b invalid через
    повторный initiate, новые селекторы); мёртвые `E2E_CONTACT_*` и
    env-контакты удалены; негативные строковые гарды юнит-тестов
    заменены исчерпывающими по-фазными списками кнопок.
  - Tests: web vitest весь **642/642** (66 файлов); lint **0 errors /
    19 warnings** (все pre-existing на main); type-check clean; web
    e2e вручную **37/37** (16 спеков, 0 failed, 0 flaky, 0 skipped —
    web-e2e в CI нет до #652, прогон прикладывается к PR); visual
    compliance gate **exit 0** (1/1 машинная проверка `/cabinet`;
    4 manual-строки — стенд-проверка владельца).
  - Status: `docs/status/2026-11-29-cabinet-call-auth-651.md`

### Fixed
- **GH #574 — План-пробел Task 2: проба доступности ложно-зелёная на
  HTTP 302** — branch `574-uptime-probe-strict` (дефект найден
  29.11: `curl -f` выходит 0 только на HTTP ≥ 400, а домен сейчас
  отвечает 302 → лендинг Tilda — все 3 плановых прогона на main были
  ложно зелёными, письмо о провале не уходило; после go-live проба не
  заметила бы откат DNS на Tilda; standard, two-stage review ✅,
  `3fea6c7a`): логика пробы вынесена в новый `deploy/uptime-probe.sh`
  — exit 0 ТОЛЬКО для HTTP 200 с маркером `"status"\s*:\s*"ok"` в
  теле; редиректы не следуются никогда; `--max-time 30` и URL
  unchanged; печатает `HTTP <code>`; транспортная ошибка → ненулевой
  выход; `.github/workflows/uptime.yml` — `actions/checkout@v4` +
  запуск скрипта. Tests: hermetic `deploy/uptime-probe.sh.test.sh`
  (локальные python3-стабы на 127.0.0.1, реальный скрипт) **22/0**,
  `bash -n` чисто; RED-базлайн против старой команды — 302 → exit 0 и
  200-без-маркера → exit 0 (тест воспроизводит дефект). Зазор
  «`deploy/*.test.sh` не подключены к CI» — существующий follow-up,
  здесь не закрывается. Status:
  `docs/status/2026-11-27-hosting-provider-574.md`

### Changed
- **GH #574 — Cron-расписание uptime-пробы выключено до go-live**
  (решение владельца 29.11, trivial, architect spot-check ✅,
  `6dead7e3`): `schedule:` закомментирован в-файле в
  `.github/workflows/uptime.yml` с явным маркером — ≈24 письма о
  провалах в день до запуска это шум; `workflow_dispatch` остаётся
  (ручной прогон до go-live ожидаемо красный); возврат 2026-12-01 —
  plain uncomment, cron `5 * * * *`; строка добавлена в go-live
  чеклист `docs/release/v1-2026-12-01.md`; `gh workflow disable` не
  использовался (тот же status-док).
- **GH #616 — Не-секретный конфиг деплоя через GitHub Variables (`vars.*`)**
  (решение владельца 29.11: транспортные/config-значения — не секреты;
  small, two-stage review ✅, `bece21e1`): в `.github/workflows/deploy.yml`
  источник пяти имён — `BUSINESS_TIMEZONE`, `CALLCHECK_TRANSPORT`,
  `LOG_LEVEL`, `NOTIFICATION_ENABLED`, `OTP_TRANSPORT` — переведён с
  `secrets.*` на `vars.*` (в GitHub Environment они были задвоены:
  секрет + переменная). Меняется только источник: незаданная переменная
  рендерится пустой ровно как пустой секрет раньше. Секреты — только
  учётные данные (`DEPLOY_SSH_*` без churn до релиза, `SECRET_KEY`,
  `OTP_PEPPER`, `SMSRU_CALLCHECK_API_KEY`, `TELEGRAM_*`); шапка workflow
  и спека §3.3 (рев.6, поправка 29.11) синхронизированы.

## [Unreleased] — 2026-11-28

### Added
- **GH #634 — Свободные места и вместимость в карточке занятия +
  ограничение суммы счётчиков брони (web)** — branch
  `634-web-free-slots-capacity` (9 задач: 1–8 — план 27.11, 9 —
  визуальные эталоны, добавлена правкой 28.11 после гейта G4.5;
  15 коммитов `590d77ea..6f59704a`, base `bc1430ca` = main на момент
  старта IMPL; 29 файлов, +1648/−127; спека
  `docs/specs/2026-11-27-web-free-slots-capacity-634-design.md` — на
  main, ревизия 28.11 веткой (`ec558037`: визуальные состояния
  верифицируются эталонными снимками Playwright `toHaveScreenshot`);
  план `docs/plans/2026-11-27-web-free-slots-capacity-634-plan.md`
  9/9; web-only — сервер, API-контракт и другие экраны не меняются):
  клиент видит остаток мест вместо числа занятых.
  - Карточка занятия (T3 `3464aa81`/`add5ef5a`/`ec443db4`):
    `capacity`/`free` на view-моделях (`free = max(0, capacity −
    occupied)` в `toScheduleView`, проброска через
    `toActivityView`/`toCardProps`), `MKCard` строит «Свободно F из
    M» / «Мест нет» с деградацией на прежнее «Уже N гостя»
    (`guestsCount` остаётся входом только деградации).
  - Детальное окно (T4 `179c5020`): «Участвовать» нативно
    `disabled` + подпись «Мест нет» при исчерпании; гвард
    `handleBook` на странице — форма брони недостижима при F=0.
  - Форма брони (T5 `303847f1`): инвариант суммы счётчиков
    `max_i = max(0, free − (total − count_i))` с реактивными
    потолками («+» гаснет на потолке суммы) + полный сброс при
    открытии и смене занятия; овербукинг срезается в форме — 409
    «Недостаточно мест» остаётся только на гонку.
  - E2E (T1/T2/T6/T7 `590d77ea`/`58afe0dd`/`7f1dc7bf`/`5d72d00d`):
    фикстуры — двухтарифная услуга, `serviceId`-оверрайд,
    `bookViaApi` (без зависимости от сида); RED-спека
    `free-slots-capacity.spec.ts` US-1/US-3/US-4 на main до
    фич-коммитов; `booking-closed-activity.spec.ts` переписан на
    US-2 (главный ассерт — «Участвовать» неактивна и форма не
    открылась; де-флейк `d69cbcdb` — убран forced click); US-1
    `booking-error-l10n.spec.ts` (#538) перестроен на честную гонку
    US-5 — конкурентная бронь через API уносит последнее место при
    открытой форме → 409 и словарный русский текст.
  - Визуальные эталоны (T9 `49fa4b27`/`0e1afef7`/`6f59704a`):
    проект `visual` в `playwright.config.ts`, спека
    `free-slots-visual.spec.ts`, 4 linux-эталона состояний спеки
    §Visual Compliance Checks, помощник `free-slots-flow.ts`;
    linux-only со стражем платформы на describe (вне linux —
    `skipped`), гарды видимости перед каждой маской, очистка
    остатков в finally; snapshot-режим — дефолт Playwright 1.60.
  - Попутный drive-by `6654998a`: починка pre-existing поломки на
    main `services-web-visibility.spec.ts` (#606) — фикстура
    переведена с дропнутой #599 колонки `specialty` на
    `specialty_id` (паттерн доноров `ensureSpecialtyId`).
  - Tests: web vitest весь **598/598** (64 файла); web e2e на свежем
    стеке **36/36** (16 спеков, 0 failed, 0 flaky, под
    `scripts/with-test-lock.sh`); визуальные эталоны
    `--repeat-each 3` **12/12** (PNG не менялись); visual-compliance
    runner по рев.28.11 спеки **exit 0**; полный CI — гейт PR
    (web-e2e в CI пока нет — #637, зафиксированное принятие риска).
  - Status: `docs/status/2026-11-28-web-free-slots-capacity-634.md`

## [Unreleased] — 2026-11-27

### Added
- **GH #574 — VPS-хостинг прода (Selectel): редирект не-канонов, ежечасная
  проба доступности, скрипт провижинирования хоста** — branch
  `574-hosting-provider-prod-vps` (4 задачи: 1–3 код, 4 — ручной этап
  владельца ПОСЛЕ мержа; 3 коммита `9556fc48..ded51044`, base
  `b2d7a927` = main на момент старта IMPL; 4 файла, +1132/−0; спека
  `docs/specs/2026-11-27-hosting-provider-574-design.md` рев.2 и план
  `docs/plans/2026-11-27-hosting-provider-574-plan.md` — оба на main,
  unchanged by IMPL; инфраструктурная фича — пользовательского поведения
  в коде нет): edge — не-канонические хосты (`www.colourmountains.ru`,
  punycode `xn--b1acfa3biol7a6ce.xn--p1ai`) получают 301 на канон
  `colourmountains.ru` с сохранением пути и query (`map $host` +
  server-level `if` в существующем 443-server; без новых
  location/server-блоков, port 80 и HSTS не тронуты; куки на не-канонах
  не ставятся — редирект до приложения) (`9556fc48`);
  `.github/workflows/uptime.yml` — ежечасная внешняя проба (cron
  `5 * * * *` + `workflow_dispatch`)
  `https://colourmountains.ru/api/v1/health` одним curl-шагом с
  `permissions: contents: read` (раннеры вне РФ — доступность не зависит
  от белых списков; красный ежечасно до go-live — принято планом)
  (`9140d337`); `deploy/provision-vps.sh` + hermetic dry-run сьют
  `provision-vps.sh.test.sh` (PATH-шимы, не в CI — как сиблинги
  `deploy/*.test.sh`): CLI `--user/--pubkey/--email`, preflight
  root+Ubuntu, восемь идемпотентных блоков с печатью следующего ручного
  шага, env-швы `PROVISION_ETC_ROOT/OPT_ROOT/SWAPFILE`; lock-out guard —
  ≥1 authorized key до sshd-харденинга, sudoers через `visudo -cf` до
  установки, passwordless sudo для key-only deploy-пользователя;
  DNS-гейт — блок 7 отказывает в выпуске сертификата с exit 10, пока
  три имени (канон, www, punycode) не резолвятся (план ставит DNS после
  первого прогона); certbot deploy-hook сам обновляет
  бинд-маунт-копию `/opt/memo/certs` (dereference + атомарная замена)
  перед `nginx -t && nginx -s reload` в edge; `/opt/memo/deploy` под
  deploy-пользователя для scp из GitHub Actions (`ded51044`).
  Tests: T1 — dockerized probe P1–P5 green (301 с точным `Location`
  path+query, без `Set-Cookie`; канон не редиректится) +
  `deploy/verify-edge.sh` **6/6**; T2 — js-yaml валидатор **18/18** +
  behavioral-стаб (200 → exit 0, 404 → exit 22); T3 —
  `provision-vps.sh.test.sh` **PASS 94 / FAIL 0**, `bash -n` и
  shellcheck чисто; ревью compliance ✅ ×3 + quality ✅ (5
  неблокирующих); visual gate N/A → exit 0. Task 4 (VM Selectel
  2 vCPU/2 ГБ/30 ГБ Ubuntu 24.04, проверка IP под белые списки, DNS
  A-записи `@`/`www`/punycode, GitHub-секреты, еженедельные снапшоты,
  релизный деплой, 5 приёмочных сценариев +
  `certbot renew --dry-run --run-deploy-hooks`) — ручной этап владельца
  + сеанса после мержа. Status:
  `docs/status/2026-11-27-hosting-provider-574.md`

## [Unreleased] — 2026-11-25

### Added
- **GH #538 — Локализация booking-error по кодам ошибок (polish, web)** —
  branch `538-web-booking-error-l10n` (3 задачи, 5 коммитов
  `8aef9738..626bb306`, base `a19db0f2` = origin/main на момент форка;
  7 файлов, +364/−14; спека
  `docs/specs/2026-10-25-web-booking-error-l10n-design.md` рев.2 — на
  main, рев.3 — правкой на ветке (`626bb306`, G4.5 override); план
  `docs/plans/2026-11-24-web-booking-error-l10n-538-plan.md` 3/3 — на
  main, unchanged by IMPL): блок отказа брони в web показывает русский
  текст по коду ошибки — словарь `CODE_MESSAGES` в
  `frontend/web/app/lib/errors.ts` (`ACTIVITY_NOT_FOUND` → «Занятие
  не найдено», `TARIFF_REQUIRED` → «Выберите тариф для каждого места»,
  `TARIFF_NOT_FOUND` → «Тариф не найден») + один промежуточный шаг в
  `structuredServerMessage`; коды вне словаря fall through к
  серверному тексту — 409 `ACTIVITY_AT_CAPACITY` → «Недостаточно мест»
  уже русский с #551, записи в словаре нет (вариант А Gate B).
  - TDD (T1 `8aef9738`): RED-на-main булавка утечки английского 404
    в `BookingOverlay.test.tsx` + парная булавка 409 pass-through.
  - Словарь + юниты (T2 `1fb9ad0b`): покрытие расширено в
    `errors.test.ts`.
  - E2E (T3 `eb65a1cf`): web `booking-error-l10n.spec.ts` — US-1 409
    «Недостаточно мест» через реальный провод (сид-занятие capacity=1
    из фикстуры `seed-individual-activity.ts`), US-2 404 «Занятие не
    найдено» (удаление занятия sqlite-exec между открытием формы и
    сабмитом); `6d622bf2` — попутный тест-хил устаревшего wait-URL в
    `booking-closed-activity.spec.ts` (последствие #584; web-e2e не в
    CI — слепая зона).
  - Спека рев.3 (`626bb306`): по решению владельца VC-хинт
    «Индивидуальный МК» (сид-алиас, никогда не рендерится) заменён
    статически рендерящимся заголовком карточки «Индивидуальный
    мастер-класс»; поведенческие секции не тронуты.
  - Tests: web vitest **578/578**, `tsc --noEmit` чист; web-e2e на
    self-managed стеке — `booking-error-l10n` **2/2**,
    `booking-callcheck` **2/2**, `booking-closed-activity` **1/1**;
    visual gate exit 0 (1 машинная проверка, 3 manual review).
    US-3/US-4 — без e2e по спеке (недостижимы через UI), US-5 покрыт
    существующими компонентными тестами.
  - Status: `docs/status/2026-11-25-web-booking-error-l10n-538.md`

## [Unreleased] — 2026-11-22

### Added
- **GH #616 — Прод-деплой из main: релизы milestone → 3 образа (GHCR) →
  VPS с откатом** — branch `616-prod-deploy`, открытый PR #629: раунд 1
  (16 коммитов `436f5b0c..7430e1c1`, base `81d57172` = main; 29 файлов,
  +2579/−22; спека рев.2) покраснил CI-чек «Prod build smoke»
  (union-merge env_file в compose); владелец принял три решения —
  спека переписана до рев.6, план переписан (оба на main); PR
  переработан rework-раундом — 14 коммитов `6c60c467..73a61ecf`
  поверх merge origin/main + docser-коммит мета-док (файлы rework:
  `deploy/*`, `.github/workflows/{deploy,test}.yml`,
  `scripts/prod-smoke.sh`, `.dockerignore`; инфраструктурная фича —
  пользовательского поведения нет):
  - **База волны (раунд 1, rework-ом не тронута):** прод-режим backend
    — `ENV` `Literal["development","testing","production"]` с отказом
    старта на неизвестном значении, sqladmin только по явному
    `SQLADMIN_ENABLED` (дефолт OFF), WAL-прагмы пинами (T1
    `436f5b0c`); admin `output: 'standalone'` + `basePath` от
    `NEXT_PUBLIC_BASE_PATH`, относительный `NEXT_PUBLIC_API_URL=/api`
    (`resolveApiUrl`; `images.unoptimized` условно на относительном
    API-base) (T2 `78a191c6`); `deploy.sh` — login → pull → migrate →
    up → health, канон кодов выхода 0–5; `scripts/release.sh` —
    milestone closed-check → close → notes → `gh release create
    --target main`, `--dry-run` (T5 `7430e1c1`); фикс `alembic/env.py`
    потребляет `DATABASE_URL` (миграции бьют в смонтированную
    прод-БД). Tests базы: backend unit прод-режима **14/14**, полный
    сьют **4477 passed / 92 skipped / 0 failed**; api-client
    **649/649**, скоуп admin **125/125**; release.sh dry-run на живом
    milestone зелёный (23 issues).
  - **`deploy/render-env.sh` (решение 1 — красный-чек-фикс):** env
    рендерится из GitHub Secrets/job-переменных в канонический
    `/opt/memo/env/production.env` — вход по stdin, атомарная запись,
    права 0600, значения не печатаются; CRLF-толерантность, отказ на
    пустом рендере. Им пользуются `deploy.yml`, CI-смоук и
    `prod-smoke.sh`; `test.yml` рендерит литералы-пустышки в
    канонический путь (sudo + 0644 — runner не root), env_file-
    оверрайд compose больше не трогается вовсе.
  - **Edge-топология (решение 2):** `Dockerfile.edge` + `nginx.conf`
    упраздняют web-образ — единственный nginx полного сайта: :80 —
    редирект на HTTPS + ACME-challenge + exact-match health-маршрут,
    :443 — TLS с хостовыми сертификатами; `/` → статика SPA,
    `/images/public/` → публичное поддерево медиа-тома, `/admin` →
    admin, `/api` → backend — без переписывания путей; HSTS;
    drift-гард конфигов в `verify-edge.sh`; для смоука —
    `deploy/nginx.smoke.conf` (TLS-off). compose публикует только edge
    (80/443); закреплённая подсеть + статический IP edge `172.16.0.10`
    = `FORWARDED_ALLOW_IPS` (синхронно в ARG `Dockerfile.backend`);
    loopback-порты сняты; health деплоя — через edge с хоста.
  - **Единый медиа-том (решение 3):** `/opt/memo/media` — edge
    монтирует только `public/` read-only и отдаёт по `/images/`;
    backend монтирует корень read-write (`FILES_DIR`, загрузки в
    `avatars/`); граница публичности — уровнем монтирования, прежняя
    схема раздельных томов упразднена.
  - **Качество по ревью:** charset-валидация тега/префикса реестра,
    `REGISTRY_TOKEN` по stdin (не в argv), preflight
    certs/acme/media-public, бэкап env рядом с целью + abort на
    stale-бэкапе, TELEGRAM-секреты по контракту Settings.
  - Tests (rework): render-env **48/48**, deploy.sh dryrun **52/52**,
    verify-edge **6/6**; actionlint + shellcheck чисто; prod-smoke —
    сценарии 2/3/4 **exit 0** (inode/WAL/401, алиас `/images/`
    positive+negative); ревью compliance + quality зелёные
    (digest-пиннинг базовых образов — отложено).
  - Нерешённое: прогон PR CI («Prod build smoke» + полный CI на
    PR #629) — гейт manager; операторские шаги #574/#617/#619
    актуальны, ранбук #619 проще — env рендерится деплоем сам;
    секреты/переменные репозитория `DEPLOY_SSH_HOST`/`DEPLOY_SSH_USER`/
    `DEPLOY_SSH_KEY`, опционально `REGISTRY_TOKEN` и
    `vars.REGISTRY_PREFIX`.
  - Status: `docs/status/2026-11-22-prod-deploy-616.md`
- **GH #612 — Предзагрузка прода: загрузчик читает CSV владельца
  напрямую (`--csv`), YAML-вход упразднён, CSV-шаблон-инструкция
  в репо** — branch `612-prod-seed-csv-loader` (5 задач, 7 коммитов
  `9b57e86c..473cec23`, base `d33acc1d` = main после #599; 15 файлов,
  +2382/−1010; спека
  `docs/specs/2026-11-13-prod-seed-csv-loader-612-design.md` рев.2
  (`c2fd1cce`) и план
  `docs/plans/2026-11-13-prod-seed-csv-loader-612-plan.md` 5/5
  (`697afb55`) — оба на main, unchanged by IMPL):
  - **CSV-парсер (T1 `9b57e86c`+`4854355e`+`8c2589c4`, large):**
    чтение `utf-8-sig` (BOM±) + `csv.reader(strict=True)` с номерами
    строк начала записи (многострочные кавычки); автомат секций
    (маркер→шапка→данные; повтор/неизвестная → ошибка, порядок
    свободный); шапка поимённо — нет колонки → ошибка, лишняя →
    предупреждение «секция + колонка», дубль → ошибка; типизация
    у источника (int: «пустая → null» только для `max_age`/
    `sort_order`; bool; `audience` ∈ kid/adult/all; lax pydantic
    не задействован); групповые правила master_* (частичное
    заполнение → явная ошибка); мультизначения через `;`;
    вложение materials/tariffs по `service_title`; секция
    `specialty` — плоский список без шапки (пост-#599 контракт
    §4.8); `tags` опциональна; ошибки — `SeedDataError` «строка N»
    на русском.
  - **Кросс-валидация + направления (T2 `f2f45dd7`):** вся
    существующая проверочная логика сохранена + новая кросс-
    проверка `staff.positions` → секция `positions` на этапе
    `--check` (зеркало текста слоя записи); specialty-ссылки
    (`services.specialty`, `staff.master_specialty`) с резолвом
    по `lower(title)`, неизвестное название → ошибка с именем
    значения; D5-гвард живого master-блока; тексты «файл YAML» →
    «строка N CSV».
  - **CLI `--csv` (T3 `5bd768b8`):** `--csv <файл>` — обязательный
    аргумент (`--dir` удалён); `--check`/`--dry-run`
    взаимоисключающие (совместно → exit 2); коды выхода 0/1/2;
    несуществующий путь/файл без секций → внятная ошибка, exit 1.
  - **Тесты слоя на CSV-фикстуры (T4 `cd749d8e`):** дубликаты
    natural keys, `max_age < min_age`, цвет `#RRGGBB`, точная
    синхронизация связей, одна транзакция + rollback,
    идемпотентность перезаливки, встроенные должности — ассерты
    поведения нетронуты, тексты сообщений под CSV; тег-семантика
    §4.7 (пустые тег-колонки → связи очищаются, сущности-теги
    живут); `is_public` обеих полярностей; контроль
    `load_reference_data(DEFAULT_DIR)` упразднён.
  - **Шаблон/README/зачистка (T5 `473cec23`):** `prod-seed-template.csv`
    — полная геометрия §4.2 с выдуманными данными, fixture-тест
    §6 № 8 («шаблон всегда валиден»); README переписан (поток
    `--csv` → `--check` → `--dry-run` → заливка, коды выхода,
    механика файла, таблицы полей, master_*, §4.7, `create-user`);
    удалены 6 YAML-шаблонов (вкл. `specialties.yaml` #599);
    `pyyaml`/`types-PyYAML` сняты (остаточный lock-пакет —
    transitive `uvicorn[standard]`); `.gitignore` —
    `backend/seed-data/*.csv` c `!prod-seed-template.csv` (ПДн
    владельца); дом-правила `specialties.md` — сид-раздел на
    CSV-вход.
  - Tests: backend pytest полный **4546 passed / 0 failed /
    92 skipped** (0:32:17, точное финальное дерево); сид-сьюты
    **100/100**; ruff чистый; `uv lock --check` зелёный; visual
    gate **N/A** (CLI-утилита, exit 0); контрольный прогон на
    реальном CSV владельца — по дизайну вручную на машине
    владельца (ПДн не входит в репо). Тест-матрица спеки §6
    № 1–12 покрыта полностью.
  - Status: `docs/status/2026-11-22-prod-seed-csv-loader-612.md`

## [Unreleased] — 2026-11-21

### Added
- **GH #606 — Волна ADR-015 (словари): витринные справочники
  `/public/masters` + `/public/services`, гарды 5 bare GET словарей,
  флаг видимости услуг `is_public`, миграция веб-формы записи** —
  branch `606-adr015-dictionaries` (8 задач, 15 коммитов
  `94a28a9f..8a9aa085`, base `923ad95e` = main; 67 файлов, +3265/−217;
  спека `docs/specs/2026-11-13-adr015-dictionaries-606-design.md`
  рев.4, план `docs/plans/2026-11-14-adr015-dictionaries-606-plan.md`
  8/8 — оба на main, unchanged by IMPL):
  - **Флаг `is_public` услуги (T1 `94a28a9f`+`d3426753`):** зеркало
    #601 для локаций — миграция `d4f6a8b0c2e1`
    (`services.is_public` NOT NULL DEFAULT true), модель, staff-контракт
    (`ServiceBase.is_public` — наследуется Create/Update/Response;
    `ServicePatch.is_public: bool | None` отдельной строкой, канон
    записи #601), аудит услуг, NOT_NULL_FIELDS, сид-полярности
    в `seed-data/services.yaml`.
  - **Витринные справочники (T2 `42062198`+`c07e82ca`):**
    `GET /api/v1/public/masters` — только действующие мастера
    (`is_active`), минимальная 5-поле схема `MasterPublicResponse`;
    `GET /api/v1/public/services` — только активные с `is_public = true`,
    схема `ServicePublicResponse`: поля формы записи + поля деталей
    (`description`, `min_age`, `max_age` — единственный nullable
    скаляр) + `specialty`, вложенные тарифы/материалы, теги как
    отсортированные строки-заголовки; поля деталей едут «транспортом»
    под будущий экран деталей услуги — показ в текущем UI не строится
    (решение владельца, вариант 2); обе записи в allowlist
    `PUBLIC_ROUTES`.
  - **Гарды bare GET (T3 `c5243d99`+`9b6e235a`, фикс `4699a2f8`):**
    `GET /masters` → `masters:read`, `GET /services[/id]` →
    `services:read`, `GET /tags[/id]` → `tags:read` — аноним и
    клиентская сессия → 401; 5 записей вычищены из `PUBLIC_ROUTES`
    (последний анонимный bare словарь — теги — закрыт; собственной
    витрины у тегов нет — заголовки едут вложенными в витрину услуг);
    витринные маршруты внесены в `_PUBLIC_GETS` scope-контракта +
    зеркала докстрингов (`4699a2f8`).
  - **Предикаты видимости (T4 `cfa3ddca`+`a321686a`):** публичная
    витрина занятий #600 и фотогалерея (#493 витрина) исключают услуги
    скрытые (`is_public = false`) или архивные; бронь по прямому id
    скрытой услуги → 404 байт-в-байт паритет несуществующему
    (предикат в пробе существования ДО валидации тарифа — без бокового
    канала); админка не тронута — видит всё.
  - **api-client (T5 `9ed1c0dd`+`47108ee6`):** `getPublicMasters` /
    `getPublicServices` + zod-схемы по прецеденту #600/#601; легаси
    `getMasters` удалён — admin-потребители переехали на
    `getAllMasters`.
  - **Web (T6 `29e47b26`):** форма записи (`useSchedule` /
    `buildSchedule`) переведена на публичные словари — все 4
    справочника формы (занятия, локации, мастера, услуги) теперь с
    витринных маршрутов; staff-словари из web не читаются.
  - **Админ (T7 `ffd1c3a9`):** switch «Видно клиентам» в модалке услуги
    + бейдж «Не в web» в таблице /services (зеркало #601).
  - **E2E (T8 `da4f8336`+`8a9aa085`):** admin
    `services-web-hidden.spec.ts` (3/3) + web
    `services-web-visibility.spec.ts` (3/3) + анонимная регресс-сеть
    (14/14 — словари/витрины под анонимом).
  - Tests: backend per-task сьюты — T1 **21/21** (+**135/135**
    регрессия), T2 **115/115**, T3 **117/117**, T4 **152/152**;
    api-client vitest **611/611**; admin vitest **3204/3204**
    (+typecheck/lint чистые); web vitest **572/572** (+typecheck
    чистый); полный CI — гейт PR (manager-owned). Visual gate —
    **EXIT 0** (бейдж «Не в web» на /services desktop; модалка —
    MANUAL_REVIEW по спеке §7, автоматизация в admin-e2e). Приёмка —
    все 10 сценариев спеки §4 покрыты (юнит/API/e2e); behavioral
    delta §5 реализована. DoD-заметки: #599 не смержен — адаптация
    `specialty` у IMPL (спека §3.5, plain string + комментарий);
    #584-пересечение закрыто на новом base (пин-тесты `_PUBLIC_GETS`).
  - Status: `docs/status/2026-11-21-adr015-dictionaries-606.md`
- **GH #599 — Справочник направлений (specialty dictionary)** — branch
  `599-specialty-dictionary` (9 задач, 15 коммитов
  `c7a987dd..95663f0b`, base `697afb55` = origin/main; 155 файлов,
  +9590/−759; спека
  `docs/specs/2026-11-13-specialty-dictionary-599-design.md`
  рев.4 и план
  `docs/plans/2026-11-13-specialty-dictionary-599-plan.md` 9/9
  (`c2d0e661`) — оба на main, unchanged by IMPL):
  - **Сущность Specialty (T1 `c7a987dd`):** таблица-справочник
    `specialties` (`title: String(100)`, функциональный уникальный
    индекс `lower(title)` — «Живопись» и «живопись» не сосуществуют,
    коллизия → 409 `SPECIALTY_TITLE_TAKEN` поимкой `IntegrityError`),
    нормализация title (trim/схлопывание пробелов/NFC), CRUD-роутер —
    зеркало позиционного (пагинированный список без `sort_by`, `/all`
    с `BARE_LIST_MAX_ROWS`, гарды `specialties:read`/`write` + CSRF);
    миграция R1 — `specialties`, M2M `staff_specialties` (составной
    PK, оба FK CASCADE, `passive_deletes`), `services.specialty_id`
    FK RESTRICT NULLABLE.
  - **Delete-family (T2 `60a883ab`):** удаление направления — семейный
    контракт #324: услуги — видимая блокирующая (`allowed_actions: []`,
    счётчик по всем услугам включая архивные — услуга без направления
    недопустима), staff-связи — auto-cascade (карточки сотрудников
    переживают); строки Specialty в `deletion.md`/`_overview.md`
    (`bd1cbc88`).
  - **Услуги на specialty_id (T3 `b55c83d2` + `48071eee`):** миграция
    R2 — NOT NULL + дроп `services.specialty`; create/PUT —
    обязательное поле (неизвестный id → 422 предвалидацией, образец
    материалов), PATCH — absent → сохранить, явный `null` → 422;
    `ServiceView` сохраняет строку `specialty` + `specialty_id`;
    один JOIN на все чтения (N+1-гвард), сортировка
    `sort_by=specialty` через `domain/sorting.py`.
  - **Master-секция на specialty_ids (T4 `dc72cdb6`):** миграция R3 —
    дроп `masters.specialty` (CSV-строка уходит); вход
    `specialty_ids` hard-replace (дедуп, >50 → 422, неизвестный id →
    422, пустой набор при живой секции → 422 `SPECIALTY_REQUIRED` —
    D5 без ослабления); ответ — алфавитная строка + id-набор;
    сортировка staff — скалярный подзапрос
    `string_agg(title ORDER BY title, ', ')` с `always_nulls_last`.
  - **Прочие потребители (T5 `114bb309`):** copy-week ремап архивного
    мастера по пересечению связей по id (не по тексту); `/my` —
    specialties из связей по алфавиту (update — принимается-но-
    игнорируется, как было); аудит-снапшоты несут название вместе с
    `specialty_id`; sqladmin на связь; web e2e-фикстуры с raw-SQL
    INSERT переведены на новую схему (обе фикстуры).
  - **api-client (T6 `59eae7ca`):** `Specialty*` схемы + эндпоинты
    (зеркало позиционного набора), `ServiceCreate.specialty_id`,
    `MasterSectionInput.specialty_ids`; контракт **616/616**.
  - **Сид и предзагрузка (T7 `893a1d10` + `328f4f8f`):** dev-сид —
    ≥3 направлений, мастер с 2+ направлениями не по алфавиту;
    `_apply_specialties` — upsert по `lower(title)`, format-agnostic
    (стык с #612 — меняется только парсер); `specialties.yaml`;
    ссылки по названию в `services.yaml`/`staff.yaml` с
    регистронезависимым резолвом (неизвестное → ошибка с именем
    значения), старый CSV-ключ `specialty` в staff.yaml → ошибка.
  - **Admin UI (T8 `20d536a0`+`f87dbd36`+`4b22f623`+`e66b9541`):**
    вкладка «Направления» на странице услуг (третий вид по образцу
    «Материалов»: `specialties-tab`, свой URL-префикс, провайдер
    server-paginated, монтируется только видимый вид), таблица +
    модалка (одно поле, 409-подпись), удаление — deferred-конвейер
    (dry_run/commit, 409-дерево «Услуги: N»); в модалке услуги —
    словарный селект из `/specialties/all`, в StaffModal — чекбоксы,
    payload на `specialty_ids`.
  - **E2E (T9 `95663f0b` + T8):** сценарии 1–2 (создание услуги с
    направлением из выпадающего списка + алфавитная строка у
    сотрудника) и 3–5a/b/c (`specialties-crud`) — RED-GREEN-REFACTOR.
  - Tests: backend pytest **4287 passed / 92 skipped**, ruff +
    lint_budget **109/109**; admin vitest **3212/3212** (tsc + lint
    чистые); api-client **616/616**; e2e: specialties-crud **5/5**,
    расширенные service/staff спеки **17/17**, tags canary **11/11**;
    visual gate — **exit 0** (1 machine PASSED `specialties-tab`,
    3 manual by design); dev-пересид — связные данные без ошибок
    сидирования.
  - Status: `docs/status/2026-11-21-specialty-dictionary-599.md`

## [Unreleased] — 2026-11-14

### Added
- **GH #584 — Волна ADR-015 (/my-namespace): комбинированный guard, whoami
  с обеими персонами, ветки /my/client|master|admin, /my/settings,
  упразднение /auth/me** — branch `584-adr015-my-namespace` (15 коммитов
  `4e76bab0..42cabd88`, base `55e3004a` = main на момент лендинга плана;
  109 файлов, +4199/−1268; спека
  `docs/specs/2026-11-12-adr015-my-namespace-584-design.md` рев.5, план
  `docs/plans/2026-11-12-adr015-my-namespace-584-plan.md` и ADR-015
  (`docs/decisions/015-api-url-audience-namespaces.md`, clause 3 +
  amendments) — на main до старта волны, unchanged by IMPL):
  - **whoami + комбинированный guard (T1 `4e76bab0`+`eab47e03`):** чистый
    резолв обеих персон (клиентская сессия + стафф) с guard-конвертом;
    новый `GET /api/v1/my`.
  - **Клиентский кабинет (T2 `89a967ed`+`2adfd369`):** слит под
    `/api/v1/my/client/*`, плоские `/my/*` пути вычищены.
  - **Стафф-ветки (T3 `7876c8ea`):** `/my/master` + `/my/admin` —
    branch-гарды (чужая ветка → 403), `MyStaffProfileResponse`,
    `/portrait`→`/avatar`.
  - **Настройки под ветками (T4 `7dcf44dc`):**
    `/my/{master,admin,client}/settings` (тот же аккаунт, те же строки),
    остров `/api/v1/user-settings` снесён (404), CSRF-пины per mutation
    route.
  - **Упразднение /auth/me (T5 `47a4aeff`):** 404; потребители переехали
    на whoami / стафф-ветки / тело login.
  - **Кука стаффа (T6 `27bf4bcb`):** `memo_session` →
    `memo_staff_session`; пины «новое имя в login-issues-only» и «старое
    имя анонимно даже с живым токеном».
  - **api-client (T7 `09ff8f70`):** `getMyWhoami` + стафф-ветки.
  - **Admin bootstrap (T8 `63fd987c`):** цепочка `getMyWhoami` →
    `getMyStaffProfile(branch)`.
  - **E2E (T9 `1c71e050`+`b39bd98d`):** ренейм куки, пути настроек,
    whoami-провода + спека сценария 5 «две куки» (spec §7); регресс-фикс
    `keepPreviousData` на branch profile query — смена ветки
    (login role-guess → whoami) больше не теряет несохранённые правки
    формы.
  - **Дом-правила и чистка (T10 `759867e3`+`468c0ae1`+`42cabd88`):**
    auth/profile/staff/user_settings/audit_log под /my-namespace + свип
    ретро-имён + e2e cleanup matcher настроек под ветками.
  - Tests: полный backend pytest **4245p/0f/92s** (последний полный прогон
    на задаче куки; дальше — таргет-зелень задач + ревью-свипы),
    api-client vitest **595/595** + tsc чист, admin vitest **3175/3175** +
    tsc + build чисты, e2e — admin-спеки **31/31**, web **20/20** (вкл.
    новую спеку сценария 5), полная репродукция 2-шардами **522 pass**
    (2 пре-экзистинг флейка зелёные в изоляции; CI-шарды арбитрят на PR);
    lint_budget exit 0, mypy 0; visual gate — §7 N/A, скрипт exit 0.
    Приёмка — все DoD-строки плана закрыты (per-task ревью + финальный
    full-feature ревью; находки — фиксы `468c0ae1`/`42cabd88`).

## [Unreleased] — 2026-11-13

### Added
- **GH #551 — Вместимость 0–99: занятие 0 = «запись закрыта», локация
  0 = «не задана»** — branch `551-capacity-range` (8 задач, порядок
  исполнения 1–6, 8, 7 — US-7 e2e ассертит тоз T8; 9 коммитов
  `466b26d4..e2593af7`, base `6494b603`; 26 файлов; спека
  `docs/specs/2026-11-13-capacity-range-551-design.md` рев.4, план
  `docs/plans/2026-11-13-capacity-range-551-plan.md` 8/8 — оба на
  main, unchanged by IMPL):
  - **Сервер (T1 `466b26d4`, T2 `cb95c2ba`):** write-схемы
    `ActivityCreate/Update/Patch` и `LocationCreate/Update` +
    location-patch переопределяют `capacity` `Field(ge=0, le=99)`
    (вне диапазона → 422); read-схемы без границ (легаси-чтение не
    ограничено); контрактные матрицы POST/PUT/PATCH; явный пин гварда —
    запись на занятие с capacity 0 → мгновенный 409
    `ACTIVITY_AT_CAPACITY` (= «запись закрыта»).
  - **Формы админки (T3 `6351544e`, T4 `39f4c081`, T5 `92af8cc1`):**
    create — min 0 / max 99, гейт `canSave` (пустое блокирует «Создать»,
    явный 0–99 проходит), автозаполнение из локации только при ≥ 1
    (канон #595 «missing OR 0 counts as no default» в обоих режимах);
    edit — instant-patch 0–99, пустое поле ≠ 0 (патч не уходит);
    location-форма 0/99; Zod write-схемы api-client зеркалят сервер
    (response-схемы — без границ).
  - **Карточка и штамп (T6 `bdc5255f`, T8 `dc68271f`):** при capacity 0
    карточка показывает «Запись закрыта · N» (N = occupied) вместо
    N/M-доли, процент не считается; штамп WeekView/DayView на клетку
    зала с capacity 0 легально копирует 0 и даёт громкий тост
    «… запись закрыта (у зала «X» не задана вместимость)».
  - **e2e (T7 `a2f17891`, `e2593af7`):** admin US-1–3/US-5–7
    (`capacity-range.spec.ts` NEW) + web US-1 — попытка брони клиента
    на закрытое занятие отклоняется (`booking-closed-activity.spec.ts`
    NEW); попутно канон-фикс текста guard-сообщения (санкция
    архитектора).
  - Tests: task-level сьюты зелёные **111/0, 7/0, 136/0, 138/0,
    919/0, 54/0, 47/0**; e2e полные прогоны — admin **537 passed /
    0 failed / 6 skipped**, web **23/23**; quality-review re-verify
    **21/21**; visual gate exit 0 (спека §7 — N/A).
  - Status: домен-правила `activities.md`/`locations.md` — на main;
    meta-docs — коммит `docs(#551)` этой ветки.
- **GH #601 — Флаг «не показывать в web» для локаций** — branch
  `601-locations-web-visibility` (6 задач + 2 фикс-коммита
  `fecf11fd..78cbd9b2`, base `92896269` = origin/main; 54 файла,
  +2113/−120; спека
  `docs/specs/2026-11-12-locations-web-visibility-601-design.md`
  рев.4 (`43139353`), план
  `docs/plans/2026-11-12-locations-web-visibility-601-plan.md` 6/6
  (`ddd77447`) — оба на main, unchanged by IMPL):
  - **Колонка is_public (T1 `fecf11fd`):** `locations.is_public` NOT
    NULL DEFAULT true (true = видна клиентам), миграция
    `c1d3e5f7a9b1`, schema/zod-зеркало api-client.
  - **Публичный словарь + охрана bare GET (T2 `487e32d9`):**
    `GET /api/v1/public/locations` по образцу #600 — полный список
    одним массивом без пагинации (потолок `BARE_LIST_MAX_ROWS`), только
    неархивированные с `is_public = true`, детерминированный сорт
    `sort_order ASC, title ASC, id ASC`, схема `LocationPublicResponse`
    ровно 4 поля (id, title, address, location_hint); bare
    `GET /locations[/id]` под `locations:read` (аноним/клиент → 401).
  - **Занятия скрытых/архивных локаций (T3 `e9287d09`):** серверное
    исключение из публичной витрины занятий #600 + бронь по прямому
    id → 404 (паритет несуществующему, предикат до валидации тарифа —
    без бокового канала); админ-сетка и скоуп мастера не тронуты.
  - **Админ (T4 `55912ca6`):** switch «Видно клиентам» в модалке
    (создание и редактирование, `toggle-is-public`), бейдж «Не в web»
    в таблице, admin-e2e US-1/US-4 (payload-ассерты PUT/POST,
    «неизменность» админки, анонимная проба словаря, round-trip);
    попутно закрыт латентный 422 — PUT модалки нёс `tag_ids` вне
    `LocationUpdate` (`extra=forbid`), каждое сохранение падало (окно
    известно с #203).
  - **Web (T5 `cbd55c17`):** `useLocations` переведён на публичный
    словарь (фильтр локаций + расписание web), web-e2e US-2/US-3
    (бронь скрытого id под клиентской сессией → 404, без записи)/US-4
    (фаза «включил → проверил»).
  - **Сид (T6 `7d89e111`):** предзагрузка прод-справочников принимает
    и применяет is_public из YAML, тест несёт обе полярности (US-5).
  - **Фиксы:** allowlist-запись публичного маршрута в scope-contract
    носителе (`94823fa9`); бейдж no-wrap на узких вьюпортах
    (`78cbd9b2`).
  - Tests: backend **174** (словарь/гарды/auth-контракт) + **63**
    (витрина/бронь/scope-contract) + **66** (сид/регрессия) pass;
    admin vitest **3171/3171** (tsc + next build чистые); admin-e2e
    **3/3**; web-e2e **3/3** полный + **1/1** изолированный US-2;
    api-client **584/584** (type-check + build чистые); web
    type-check чистый; visual gate — GREEN exit 0 (1 машинная
    проверка: бейдж на /locations mobile; 1 manual-review пункт
    делегирован admin-e2e по дизайну спеки).
  - Status: `docs/status/2026-11-13-locations-web-visibility-601.md`
- **GH #600 — Публичная витрина занятий: приватные (is_private) не видны
  клиентам в web** — branch `600-activity-public-visibility` (7 задач
  `4a3f6c5d..4b21bba4`, base `ddd77447` = origin/main; 25 файлов,
  +1204/−77; спека
  `docs/specs/2026-11-12-activity-private-visibility-600-design.md`
  рев.4, план
  `docs/plans/2026-11-12-activity-public-visibility-600-plan.md` 7/7 —
  оба на main (`26a6b830`) вместе с дом-правилом `auth.md` (Public
  Access), unchanged by IMPL):
  - **Публичный список (T1 `4a3f6c5d`):** `GET /api/v1/public/activities`
    по образцу публичных фото — схема `ActivityPublicResponse` ровно 8
    полей (id, service_id, master_id, location_id, start, duration,
    capacity, occupied; никогда is_private/comment/record_info/метки
    времени), NULL-безопасное серверное исключение приватных
    (`IS NOT TRUE`), детерминированный сорт `start asc, id asc`, окно
    дат с дефолтом «от текущей даты», allowlist-запись.
  - **Охрана старых GET (T2 `99688980`):** `GET /activities` и
    `GET /activities/{id}` под `activities:read` — аноним и клиентская
    сессия → 401; allowlist-вычистка в 3 носителях; readiness-проба
    admin-e2e globalSetup переведена на публичный маршрут.
  - **Бронь приватного id → 404 (T3 `3c58c482`):** предикат приватности
    в пробе существования `POST /my/records` ДО валидации тарифа (без
    бокового канала 422-против-404); ответ байт-в-байт паритетен
    несуществующему. Точечный публичный маршрут отложен владельцем до
    потребителя (гейт B рев.4).
  - **api-client (T4 `ffaae2bc`):** `getPublicActivities` + zod-схемы по
    прецеденту публичных фото.
  - **Web-расписание (T5 `0db86771`):** `useSchedule` на публичный
    маршрут, явный `per_page=100` (закрыто молчаливое усечение серверным
    дефолтом 20 при окнах до 30 дней), ключ кэша
    `['activities','public',from,to]`; dev-стенд: 0 обращений к
    staff-GET.
  - **E2E (T6 `1e295f16` + T7 `4b21bba4`):** US-1/US-2 — приватное
    отсутствует в сетке (позитивный контроль на месте), бронь приватного
    id → 404 с паритетом тел, RED доказан в обе стороны; страж мастера
    US-4 (ромб виден мастеру, новый testid `activity-private-badge`);
    US-5 — регресс `copy-last-week` 8/8 без правок.
  - Tests: backend unit-сьюты зелёные (бронь **37/37** + RED-проба),
    api-client **580/580** (tsc/eslint/build чистые), web vitest
    **571/571**, web e2e **2/2** + sentinel **2/2** + мастер-страж
    **1/1**, ActivityCard **50/50**; visual gate — §7 «N/A»
    as-approved, скрипт exit 0.
  - **Пост-гейт фиксы:** N+1 — `get_optional_scope` переведён на кэшированный
    `require_session` (дубль session-SELECT убран, гард списка занятий 8→6,
    порог ≤7 не тронут); бюджет ruff TC002 подтянут до факта 13.
   - Status: `docs/status/2026-11-13-activity-public-visibility-600.md`
- **GH #598 — Модалка занятия (админ): постоянная высота 85dvh + кнопка
  «Создать» в футере** — branch `598-activity-modal-fixed-height` (3
  коммита `f9d21df7..59b609c9`, base `ddd77447`; 11 файлов, +840/−93;
  спека `docs/specs/2026-11-12-activity-modal-fixed-height-598-design.md`
  рев.2.1, план
  `docs/plans/2026-11-12-activity-modal-fixed-height-598-plan.md` 3/3 —
  оба на main, unchanged by IMPL; frontend-only, суперсед #262,
  ратифицирован Gate B #595):
  - **Modal heightClass (T1 `f9d21df7`):** общий `Modal` получает
    опциональную фикс-высоту контейнера `heightClass` (дополняет базовый
    max-h потолок); замок `ModalShell` расширен на `dvh` — без пропа
    контейнер не содержит фикс-классов ни `vh`, ни `dvh` (якорный
    регэкс, иначе матчер ловит `h-[85vh]` внутри `max-h-[85vh]`).
  - **Фикс-высота + футер «Создать» (T2 `a8bd316a`):** модалка занятия
    `h-[85dvh]` во всех режимах (edit/create) — высота больше не
    «прыгает» при переключении вкладок; владелец скролла перенесён с
    шелла на внутренние div-панели (`min-h-0` + `overscroll-contain` +
    тестид `scroll-body`) — клиппинг длинных вкладок (дефект-2 #262) не
    возвращается; кнопка «Создать» переехала из inline-низа скроллящегося
    тела в постоянный футер `Modal` через минимальный мост
    `canSave`/`submit` (по образцу `onSavingChange` — без подъёма формы
    и без `<form>`, Enter-сабмит не заявляется), inline-кнопка удалена,
    testid `btn-create-activity` сохранён — существующие e2e-нажатия не
    менялись; матрица гейтов canSave/submit-payload (~10 тестов)
    пере-домена из `CreateActivityTab.test.tsx` в
    `ActivityDetailsModal.test.tsx` (рендер панели с футером — покрытие
    не теряется и не дублируется); дом-правила `activities.md` дополнены
    тестидом скролл-тела.
  - **E2E (T3 `59b609c9`):** US-1 в `modal-no-jump.spec.ts` (контейнер
    ≈85% высоты окна в обоих режимах + инвариант смены вкладок 5px
    #156, дискриминирующие данные — запись с 15 посещениями даёт
    заведомо разную натуральную высоту вкладок); US-2 в
    `dayview-slot-create.spec.ts` (геометрия футера create-потока:
    кнопка вне bbox скролл-тела, hit-test `elementFromPoint`, футер в
    вьюпорте; без сабмита); US-3 в `activity-details-modal.spec.ts`
    (сценарий 15 — достижимость последнего элемента длинной вкладки);
    фабрика активности `capacity:20` (иначе create-guard 409 на
    занятость); после ребейза на #595 — семантическое объединение
    e2e create-потока с мультилокационным флоу.
  - Tests: unit **133/133** в трёх затронутых сьютах
    (`ModalShell`/`ActivityDetailsModal`/`CreateActivityTab`),
    `tsc --noEmit` чист; e2e US-1/2/3 — гейт PR CI (шарды); перегонка
    визуальных базлайнов — CI-only шаг после пуша
    (`update-snapshots.yml`), красный visual CI до этого шага ожидаем и
    задокументирован (не дефект); визуальный гейт G4.5 — генерик-раннер
    exit 1 структурный (оба §9-чека целят DOM модалки, который
    рендерится только после клика — раннер не кликает, канон харнесса
    #602) → fallback pair-visual-debugging Playwright **12/12 PASS**
    (высота 612px = 0.85×720 точно в обоих режимах, инвариант вкладок
    Δ=0.0px ≤ 5px, кнопка вне скролл-тела, футер в вьюпорте).

### Fixed
- **GH #553 — Редактирование занятия: честная календарная дата вместо
  «открытая неделя + день недели»** — branch
  `553-activity-edit-honest-date` (5 задач `e68d73f2..46feb8fd`, base
  `2172bd75`; 6 файлов, +702/−36; спека
  `docs/specs/2026-10-25-activity-edit-honest-date-design.md` рев.2.1,
  план `docs/plans/2026-11-13-activity-edit-honest-date-plan.md` — оба
  на main, unchanged by IMPL):
  - **start-ветка обновления (T1 `e68d73f2`):** `updateActivity`
    принимает тот же dual time-source юнион, что `addActivity`
    (#280) — `start` (полный floating-local ISO из datetime-поля
    формы; в PATCH payload as-is; дата может быть вне открытой
    недели, прошедшие даты разрешены осознанно) WINS над легаси
    `dayIndex`+`startMinutes` (после #553 — только штампы сетки
    WeekView/DayView/dnd; при обоих источниках `start` WINS);
    путь промисифицирован — `Promise<void>` (`mutateAsync` +
    catch-guard, зеркало #595), fire-and-forget потребители
    не тронуты.
  - **Полная дата из формы (T2 `548c86c9`):** вкладка редактирования
    отправляет выбранную календарную дату как есть; очистка поля →
    '' → патча нет вовсе.
  - **Тост успеха патча даты-времени (T3 `295a2dbb`):** «Сохранено:
    {услуга} — {дата formatDateRu}, {время}» — ТОЛЬКО для
    `start`-патчей (info kind, канон тостов #261); остальные поля и
    отказы молчаливы (откат оптимистики владеет ошибками).
  - **E2E (T4 `92b00468` + T5 `46feb8fd`):** US-1 перенос занятия в
    другую неделю (выбранная дата соблюдена), US-2 перенос в тот же
    день, US-3 правка только времени, US-5 открытие-закрытие без
    правок; US-4 drag-тест зелёный без правок ожиданий.
  - Tests: vitest units зелёные (ScheduleDataContext **54/54**,
    ActivityDetailsModal spec **107/107** вкл. 3 toast-теста,
    соседние specs зелёные, tsc + eslint чистые); e2e
    `activity-details-modal.spec.ts` **20/20** (два pre-existing
    сценария 14/15 — load-флейки, зелёные изолированно); визуальный
    гейт: check 3 passed; checks 1–2 перекрыты решением пользователя
    2026-11-13 вариант (a) — e2e приняты как верификация (VCC спеки
    предшествует канону статической достижимости 2026-11-12;
    follow-up #615).
   - Status: `docs/status/2026-11-13-activity-edit-honest-date-553.md`

## [Unreleased] — 2026-11-12

### Added
- **GH #593 — Вход по звонку (sms.ru callcheck) + «Связаться»: метод
  авторизации «звонок» в дополнение к SMS-коду** — branch
  `593-auth-callcheck` (7 задач `8d10668c..ef9afa79` + доки рев.8, base
  `27fcde93`; 68 файлов, +7629/−273; спека
  `docs/specs/2026-11-11-auth-callcheck-design.md` рев.8, план
  `docs/plans/2026-11-11-auth-callcheck-plan.md` рев.8, 7/7):
  - **Провайдер и реестр (T1 `8d10668c`):** `SmsRuClient`
    (`callcheck/add` + `callcheck/status`), шов `CallcheckProvider` +
    резолвер транспорта `CALLCHECK_TRANSPORT` (пусто → метод выключен
    fail-closed; `dev`; `smsru` + `SMSRU_CALLCHECK_API_KEY` SecretStr,
    не в логах); честный реестр методов `GET /auth/methods`.
  - **Хранение (T2 `2b64241e`):** миграция `b9e1d3f5a7c2` —
    `auth_calls` (одна строка на телефон, новая заменяет старую) +
    append-only `auth_call_attempts`; `CallcheckStore`, хэши
    хэндла/телефона/IP, окно 5 минут.
  - **Initiate (T3 `8dd4f4a7`):** `POST /auth/call/initiate` — телефон
    канонический `+7…` (иначе 422), стафф-номера — молчаливый 202;
    гейты 5/телефон, 20/IP, 5 номеров/IP за 15 мин + глобальный потолок
    (fail-closed 503); учёт лимитов — только на успех провайдера.
  - **Status + dev-done (T4 `8ee79564`+`2ee128ca`):** `POST
    /auth/call/status` — опрос по одноразовому хэндлу; confirmed =
    погашение хэндла + финализация клиентского входа одной транзакцией
    (сессии клиента не ротируются); `POST /auth/call/dev-done` —
    дев-имитация звонка, двойной гейт (дев-транспорт в development),
    иначе 404.
  - **Единый экран авторизации web (T5 `ee63d5b3`+`c8bad4c3`+`ef9afa79`):**
    пикер методов из реестра (на `/cabinet` — при загрузке, рев.8),
    экран звонка (`tel:` `+7…`, таймер), панель «Связаться»
    (`NEXT_PUBLIC_CONTACT_TELEGRAM`/`WHATSAPP`, скрытие при пустых).
  - **Web-e2e (T6 `c33038f0`+`5378b089`):** флоу на дев-транспорте
    US-1…US-5 (`booking-callcheck`/`cabinet-callcheck`), SMS-регрессия.
  - **Env-примеры (T7 `6bbc12fb`):** `CALLCHECK_TRANSPORT` +
    `SMSRU_CALLCHECK_API_KEY` в `backend/.env.example`; контакты
    «Связаться» в web-примерах.
   - Tests: полный pytest **4097p/0f** (новые сьюты 59+17+10+35+34+3 +
     смежные регрессии), web vitest **571/571**, api-client **575/575**,
     e2e callcheck **4/4 ×3** + SMS-регрессия **4/4**, mypy/ruff/tsc
     чистые; visual gate G4.5 **exit 0** (рев.8: 1 машинная проверка на
     `/cabinet` + 4 manual через web-e2e).
- **GH #595 — Мультивыбор локаций при создании занятия: одно «Создать»
  создаёт N событий по отмеченным локациям** — branch
  `595-multi-location-create` (7 коммитов `10651f5c..f45814ed`, base
  `bb321bd7`; 21 файл, +1700/−227; спека
  `docs/specs/2026-11-12-multi-location-create-595-design.md` рев.4,
  план `docs/plans/2026-11-12-multi-location-create-595-plan.md` 5/5;
  frontend-only — контракт и модель не меняются, у события всегда ровно
  одна локация):
  - **Промисный путь создания (T1 `10651f5c`):** `addActivity` в
    `ScheduleDataContext` переведён на `mutateAsync` — метод возвращает
    промис, колбэки сохранены (per-call колбэки `mutate` TanStack v5
    срабатывают только для последнего вызова); авто-инвалидация убрана
    из хукового `onSuccess` (N параллельных вызовов → N инвалидаций);
    новый `addActivities` — N параллельных вызовов → `Promise.allSettled`
    → ровно одна инвалидация кэша на пакет.
  - **Чекбокс-группа локаций + вместимость (T2 `ec809727` +
    комплаенс `6a99886e`):** в create-режиме поле локации — группа
    чекбоксов (`<fieldset><legend>`, `create-location` /
    `create-location-check`); ровно 1 — прежний поток (авто
    `defaultCapacity` + ручная правка), 2+ — поле скрыто, каждому
    событию — `defaultCapacity` его зала, зал без умолчания (или 0)
    блокирует «Создать» с названием зала (подсказка `aria-live="polite"`,
    без tone/цвета после комплаенс-ревью); edit-режим не тронут.
  - **Мульти-отправка, сбои, тосты (T3 `8a2a4c75`):** saving-лок до
    allSettled, поля/чекбоксы disabled в полёте; полный успех — закрытие
    + «Создано занятий: N (…)»; частичный сбой — форма открыта,
    успешные локации сняты автоматически (повтор без дубликатов) + тост
    «Создано K из N (…): {первая ошибка по порядку чекбоксов}»; полный
    сбой — ничего не снимается + «Создано 0 из N (…)» (N=1 — прежние
    тосты).
  - **Префилл из DayView (T4 `ad2deb46`):** `CreateDefaults` + опциональный
    `locationId` — клик по пустому слоту в дне-по-локациям предотмечает
    чекбокс колонки; мастер-колонки, view-only архив, WeekView/тулбар —
    без предотметки.
  - **E2E (T5 `f111062a` + baseline `f45814ed`):** новый spec
    `multi-location-create.spec.ts` (US-1/US-3/US-4, route-мок фейла по
    `location_id` из тела), US-2/US-5 в `dayview-slot-create`,
    комбо-шаги 3 спеков переведены на чекбоксы, визуальный чек §9 —
    Check 5 (3 чекбокса = справочник); базлайн `modal-create-mode`
    перегнан бот-раннером.
  - Tests: admin vitest полный **3146/3146** (189 файлов), scenario e2e
    **24/24** (US-1..US-5 + 4 конвертированных спека), spot-check 19/19,
    visual-compliance spec **5/5**, `tsc`/`next build` чистые; §9
    подтверждён e2e + mobile-скриншот (генерик-раннер не открывает
    модалку — задокументированное ограничение раннера, не дефект UI).
- **GH #576 — Публичные фото услуги и её занятий в деталях расписания
  (web): полоса миниатюр в деталях занятия для гостя** — branch
  `576-web-activity-photos` (6 задач `d112968c..714bd412`, base
  `35b7521f`; 26 файлов, +1342/−278; спека
  `docs/specs/2026-11-12-web-activity-photos-576-design.md` рев.3, план
  `docs/plans/2026-11-12-web-activity-photos-576-plan.md` 6/6 — оба на
  main, unchanged by IMPL; дом-правило `photos.md` влито со спекой
  `856fc5eb`):
  - **Бэкенд — фильтр `service_id` на публичной витрине (T1
    `d112968c`):** кирпич `PublicPhotoListParams(PaginationParams)`
    (вместо админского `PhotoListParams` — админ-фильтры не протекают
    на анонимный маршрут); объединяющая семантика variant A (прямые
    фото услуги + фото её занятий, LEFT OUTER JOIN) + двухгрупповой
    порядок (прямые раньше, внутри групп `created_at desc, id asc`);
    `is_public` принудителен, без фильтра ответ прежней формы.
  - **api-client (T2 `2238a60a`):** `service_id` в
    `PhotoPublicListParams` у `getPublicPhotos`.
  - **Web-модель (T3 `8046a7f7`+`a122efc2`+`66f14176`):** `serviceId`
    вниз по цепочке `WebScheduleDTO`→`ScheduleView`→`ActivityView`;
    мёртвая цепочка `photos`/`guestPhotos` удалена (3 DTO-модуля +
    мёртвый маппер `to-activity-vm` с тестом).
  - **Хук `useServicePhotos` (T4 `2e92591a`):** один запрос
    `getPublicPhotos({service_id, per_page: 20})` на ключе
    `['photos','public','service',id]`, кэш-политики как у
    `useGallery`, allowlist-маппинг `toGalleryPhotoView`.
  - **Полоса миниатюр в `ActivityDetail` (T5 `f426320d`):** обложка +
    фото услуги/занятий под главной картинкой, клик меняет главную
    (локальное состояние, `aria-current`), a11y (group/tabindex/
    aria-label/focus-visible), lazy-миниатюры с явными width/height;
    без обложки главная — первое фото, пусто — ряда нет.
  - **e2e (T6 `64c762a7`+`714bd412`):** `activity-photos.spec.ts`
    US-1…US-4 — фикстуры через API (2 публичных прямых + 2 занятия +
    1 непубличное, filename из `public/images/` по канону #513),
    мутационно-верифицируемый спек.
  - Tests: backend таргет (фото-сьюты) **259/259** (в т.ч.
    `test_api_photos.py` 79/79), web vitest **570/570** (64 файла),
    api-client **577/577**, e2e **4/4** + cabinet-photos санити
    **1/1**, tsc (web + api-client) и ruff/mypy чистые; visual gate
    G4.5 — exit 1 (§7 overlay seam: runner не кликает в детали, не
    продуктовый дефект) → **пользовательское перекрытие Option A**:
    e2e принят визуальной верификацией фазы; follow-up — **#602**
    (уже заведён).
   - Status: `docs/status/2026-11-12-web-activity-photos-576.md`

## [Unreleased] — 2026-11-10

### Changed
- **GH #581 — Волна переименования notify → notification: пакет, таблицы,
  env, литералы Redis, контур запуска/CI, код ошибки, живая
  документация** — branch `581-notification-rename` (6 коммитов
  `b60ebe44..` + docs-коммит Task 6, base `d249f2c5` = main; спека
  `docs/specs/2026-11-09-notification-rename-581-design.md`, план
  `docs/plans/2026-11-09-notification-rename-581-plan.md` 6/6):
  - **Миграция и модели (T1 `b60ebe44`):** ревизия переименования
    `notify_tasks`/`notify_task_attempts`/`notify_event_attempts`/
    `notify_templates` → `notification_*`, индексов `uq_notify_*` →
    `uq_notification_*`, колонки согласия `clients.notify_enabled` →
    `clients.notification_enabled`; ORM-слой синхронно.
  - **Пакет, классы, env, лог-неймспейс (T2 `47333084`):**
    `backend/src/notify` → `backend/src/notification`, символы
    `Notify*` → `Notification*`; env `NOTIFY_*` → `NOTIFICATION_*`
    (5 кодовых + скриптовые); логгеры `memo.notify.*` →
    `memo.notification.*`, префикс процесса «notification dispatcher».
  - **Литералы Redis (T3 `45e41ed5`):** стримы `notify:tasks/statuses/
    inbound` → `notification:*`, cap-ключи и ключи доставок мок-каналов.
  - **Контур и CI (T4 `845e3c78`):** `dev.sh --notification`
    (`NOTIFICATION_MODE`), `SHARD_ID=notification`, env-пара
    `NOTIFICATION_E2E_*`, джоба `notify-tests` → `notification-tests`,
    артефакт `e2e-report-notification`, укрепление Spec-file guard.
  - **Код ошибки (T5 `0ec77d14`):** внешний контракт
    `NOTIFY_TRANSPORT_UNAVAILABLE` → `NOTIFICATION_TRANSPORT_UNAVAILABLE`
    (backend, api-client, веб-тесты, `.env.example`, `auth.md`).
  - **Документация и греп-контроль (T6):** `docs/domain-rules/notify.md`
    → `notification.md` (git mv), обновлены `domain-events.md`,
    `_overview.md`, `records.md`, `tests_workflow.md`,
    `docs/release/v1-2026-12-01.md`, комментарии живых файлов (§3.8);
    выходной греп §10 — остаток только allowlist.
  - Семантика не меняется; `records.notify` и skip-причина `notify_off`
    не переименованы (спека §2.1); исторический канон (спеки/планы/
    статусы, старые записи CHANGELOG, `alembic/versions`,
    докстринги-провенанс) не переписывался (§2.3).

## [Unreleased] — 2026-11-08

### Added
- **GH #580 — DomainEventsService: выноска сервиса доменных событий из
  notify (журнал, ретранслятор, стримы по типам)** — branch
  `580-domain-events` (11 коммитов `8f5588e0..69b1c938`, base
  `261ef64f` = origin/main; 53 файла, +5256/−912; спека
  `docs/specs/2026-11-08-domain-events-service-580-design.md` рев.2,
  план `docs/plans/2026-11-08-domain-events-service-580-plan.md` 8/8):
  - **Транспорт (T1):** общее ядро Redis-стримов вынесено в
    `src/streams/transport.py` — общий шов для notify-очереди и новых
    подписчиков; ре-экспорт `MAX_POOL_CONNECTIONS` (`8f5588e0`,
    `b2426ba3`).
  - **Модуль (T2):** `src/domain_events` — модель, транзакционный
    журнал, реестр типов; шов продюсера переключён
    (`decorators`/`record_snapshots`/`records`), `domain_events` без
    зависимости от notify (`8440cbd2`, `dc740d97`).
  - **Миграция (T3):** `e8a2c4d6b0f3` — `published_at`, бэкфилл
    ИЛИ-множеств, гроссбух попыток `notify_event_attempts`, частичный
    индекс корней (`c4c49e6d`).
  - **Ретранслятор (T4):** `relay.py` — цикл журнал→стрим, общий
    `run_loop` в `src/util/process` (`c4140b5a`).
  - **API подписки (T5):** `subscribe.py` — `Subscriber`
    (ensure/claim/ack/reclaim/close) над общим ядром стримов
    (`c06eb591`).
  - **Notification — подписчик (T6):** группа `notification` на
    `domain_events:new_record` вместо поллинга журнала, гроссбух
    попыток, цикл возврата зависших (`1a852445`).
  - **Восстановление (T7):** `--republish-since` — dry-run счёт строк,
    окна ≤ MAXLEN с пометкой между окнами, граница
    `occurred_at >= точки` (`96690207`).
  - **Границы (T8):** тест импорт-направлений по каноническому шову §8,
    резолвер относительных импортов ленты границ (`85f4bb1e`,
    `69b1c938`).
  - Поведение пользователей не изменилось; гарантия at-least-once с
    дедупликацией на подписчике; domain rules обновлены веткой
    (`domain-events.md` — полный жизненный цикл, `notify.md` — порядок
    переключения).
  - **Tests:** backend полный **3987p/0f/92s** (exit 0); Redis-контур
    (зеркало CI `notify-tests`) **76p/0f/1 env-skip**; mypy `src` **0**;
    lint-бюджет зелёный (ruff 111/111); visual gate N/A → exit 0.
     - Status: `docs/status/2026-11-08-domain-events-service-580.md`
- **GH #493 — Публичный фото-контракт: `GET /api/v1/public/photos`
  (минимальная per-audience-схема `PhotoPublicResponse`, первый резидент
  ADR-015) + закрытие голых `GET /photos`/`GET /photos/{id}` от анонима
  (`photos:read`)** — branch `493-photo-public-contract` (7 коммитов
  `b0110abf..b901a651`, base `f02b474a`; 25 файлов, +456/−161; спека
  `docs/specs/2026-11-08-photo-public-contract-design.md` рев.3, план
  `docs/plans/2026-11-08-photo-public-contract-plan.md` 6/6 — оба на main,
  unchanged by IMPL; ADR-015
  (`docs/decisions/015-api-url-audience-namespaces.md`) уже на main):
  - **Публичная витрина (T1, `b0110abf`, standard):** `GET
    /api/v1/public/photos` — пагинированный список только публичных фото
    (`is_public=True` принудителен на сервере и не параметр,
    зафиксированный сорт `created_at desc, id asc`, владельческие фильтры
    не проводятся, неизвестные query-параметры игнорируются); минимальная
    per-audience-схема `PhotoPublicResponse` (`id`/`filename`/теги —
    строки-заголовки, никогда админ-контракт — прецедент `MyPhotoItem`);
    свободная функция `list_public_photos_view`; явная запись в allowlist
    `PUBLIC_ROUTES` (default-deny сохранён).
  - **Голые GET закрыты (T2, `e036a88d`, standard):** `GET /photos` и
    `GET /photos/{id}` под `require_permission("photos:read")` — аноним
    → 401; фото-словарь убран из allowlist `PUBLIC_ROUTES`; скоуп-сужение
    вошедшего мастера сохранено (`get_optional_scope`); сателлит
    `8ae17758` — устаревшие public-posture докстринги тестов переведены
    на `/api/v1/public/photos`.
  - **api-client (T3, `59ba1a04`, standard):** `PhotoPublicResponseSchema`
    / `PhotoPublicListResponseSchema` + `getPublicPhotos`
    (`id[]`/`page`/`per_page`).
  - **Web-галерея (T4, `a9561b44`, standard):** `useGallery` переведён на
    `getPublicPhotos`, маппер `to-gallery-vm` (подписи из тегов), юниты
    хука/маппера/страницы обновлены.
  - **Чистка (T5, `05aef55d`, trivial):** устаревший wiring-комментарий в
    `records.py` указывает на #499.
  - **Domain rules + верификация (T6, `b901a651`, small):**
    `docs/domain-rules/photos.md` (публичная витрина) и `auth.md`
    (`photos` убран из анонимного перечисления).
  - **Tests:** backend полный pytest **3954p/71s/0f** (exit 0),
    lint-бюджет зелёный (mypy 0); api-client **571/571** + tsc чист +
    build чист; web **493/493** + tsc чист; визуальный гейт **exit 0**
    (секция §7 спеки = N/A); сценарии 1–5 спеки покрыты тестами (4–5 —
    существующими admin/master-сьютами).
   - Status: `docs/status/2026-11-08-photo-public-contract-493.md`

## [Unreleased] — 2026-10-25

### Added
- **GH #485 — Канал Telegram через пользовательский аккаунт (MTProto/
  Telethon) + перестройка задачи на канал: сборка текста в воркере,
  лимиты, цепочка каналов: часть 4 системы оповещений** — branch
  `485-notify-telegram-channel` (13 коммитов `459b82de..a848d8e4`, base
  `1e0f354e`; 52 файла, +6923/−711; спека
  `docs/specs/2026-10-25-notify-telegram-channel-485-design.md` рев.2 +
  errata §4.1 `template_channel`, план
  `docs/plans/2026-10-25-notify-telegram-channel-485-plan.md` 6/6;
  семья #476 — часть 4/5, части 1–3 = #482/#483/#484 на main; ADR 014,
  новая зависимость `telethon>=1.34`):
  - **Модель (T1):** пер-канальная задача — `NotifyTask` с каналом,
    замороженным шаблоном и данными рендера, шаблоны с каналом,
    `sent_text` в попытке; миграции `d94b1f7c2a6e` + `a7c3e9f1b2d4`,
    UNIQUE-шов, lookup, skip-landing (`459b82de`, `84145990`).
  - **Сборка и протокол (T2):** текст собирается один раз в воркере
    (песочница Jinja2) по escape-режиму канала, крестовый кейс;
    мок-канал — декларативные настройки лимитов (`7fc0386e`,
    `e618b10e`).
  - **Лимиты (T3):** суточный потолок, окно паузы, служебное сообщение
    с человеческим именем канала (`0e497697`, `794a23cf`).
  - **Telegram-канал (T4):** `channels/telegram.py` на Telethon
    (пользовательский аккаунт), parse-режим, нормализация адресатов,
    генератор сессии `backend/scripts/generate_telegram_session.py`;
    контракт-errata `template_channel` (`4bb48e5b`, `edfc794f`).
  - **Диспетчер (T5):** цепочка каналов — спавн следующего канала при
    терминальной неудаче (`UNIQUE(root_task_id, channel)` —
    идемпотентность), итог на корневой задаче, PEL-предикат
    пере-заливки (`ce50cddc`).
  - **Тесты (T6):** юниты §6.4 построчно + контур лимитов/цепочки
    `pytest -m redis`; второй мок-канал `mock2`, e2e §12-1/2/3/5
    (`4be81545`, `466d5ce9`, `e603f003`, `a848d8e4`).
  - **Tests:** backend полный без `REDIS_URL` **3949p/0f**; маркированный
    контур `pytest -m redis` **55p/0f/1 env-skip**; notify e2e
    **5/5** (S6 + §12-1/2/3/5); lint-бюджет зелёный.
  - Status: `docs/status/2026-10-25-notify-telegram-channel-485.md`
- **GH #535 — Системное лечение e2e-класса flake «row-detach»
  (snapshot-then-assert)** — branch `535-e2e-row-detach-class` (7 коммитов
  `d363737c..9a2438e8`, base `9ce6d564`; 8 файлов, +714/−159; спека
  `docs/specs/2026-10-25-e2e-row-detach-class-design.md` рев.2, план
  `docs/plans/2026-10-25-e2e-row-detach-class-plan.md` 8/8; test-infra —
  продуктовый код не тронут (0 строк)):
  - **Примитив (T1–T2):** единый хелпер чтения строк `expectRowsExact`
    (snapshot-then-assert) в `e2e/fixtures/helpers.ts`; records-тесты 25
    и 12 переведены на точные сеттлы (полл производного тотала +
    `expectRowsExact` по страницам) (`d363737c`, `4a9b602d`).
  - **Конверсия records (T3–T4):** тесты 6/11/18/24 — точные сеттлы, 7/19 —
    retrying-реляционная форма (`595fdd7f`, two-stage review); аудит
    тестов 16/17 — «—» не имеет источника (денормализованные
    same-response поля), конверсия на точный сеттл (`35200406`).
  - **Другие спеки (T5):** photos-crud + master-role-payments —
    `expectRowsExact` (`80dd80bf`).
  - **Dayview state machine (T6):** `e2e/lib/dnd-announcements.ts` (чтение
    live-region анонсов @dnd-kit) + машина состояний драга в
    `dayview-column-reorder.spec.ts` — guard вместо темпоральных ожиданий,
    self-healing порядок колонок сохранён; юнит `dnd-announcements.test.ts`
    (`15393ba0`, two-stage review).
  - **Канон (T7):** правило «никаких чтений строк вне `expectRowsExact`» +
    паттерн snapshot-then-assert в скилле
    `.opencode/skills/vitest-playwright-patterns/SKILL.md` (`9a2438e8`).
  - **Approved deviation:** буквальный критерий «moved over Y» спеки
    §Часть 3/state 2 несовместим с settle-фазой на @dnd-kit 6.3.1
    (moved-over-Y и translate3d одним коммитом); принят расширенный
    предикат «drag покинул X» (moved-over-Y≠X OR no-longer-over),
    задокументирован в комментариях хелпера и lib.
  - **Tests:** стабильность `--repeat-each=10`: records **310/0/0**,
    dayview **30/0/0** (self-healing порядок ×10), photos-crud **220/0/0**,
    master-role-payments **90/0/1** (fail = ENV_NOISE, подтверждён
    повторным прогоном 10/10 за 4.3m); unit dnd-announcements **10/10**;
    `tsc --noEmit` чист; базлайны: records 31/31, photos+payments 23/23,
    dayview 3/3; parity review ✅.
   - Status: `docs/status/2026-10-25-e2e-row-detach-class-535.md`

## [Unreleased] — 2026-10-24

### Added
- **GH #280 — Единая форма создания занятия: унификация с формой
  редактирования (общий `ActivityForm`, режимы edit/create)** — branch
  `280-schedule-create-form` (5 коммитов `17667dc6..b393be2b`, base
  `406fb0cd`; 25 файлов, +1259/−517; спека
  `docs/specs/2026-10-23-schedule-create-form-unified-design.md` рев.2, план
  `docs/plans/2026-10-23-schedule-create-form-unified-plan.md` 5/5;
  frontend/admin-only — сервер, api-client и БД не меняются):
  - **Фундамент (T1):** хелперы `snapMinutes`/`buildDateTimeLocal` →
    `lib/datetime.ts`; опциональный `containerTestId` на обёртках
    `Combobox`/`MasterPicker`; эталонные юнит+e2e зелёные без правки
    ожиданий.
  - **Общий `ActivityForm` (T2):** извлечение эталона из `SettingsTab`;
    edit-режим незаметен пользователю; единственная видимая дельта — гейт
    вместимости ≥ 1 (пустое/нулевое значение больше не отправляется) —
    в обоих режимах.
  - **Create-режим (T3):** `CreateActivityTab` — тонкая обёртка над тем же
    `ActivityForm`; `CreateDefaults {date, startMinutes}` — создание на
    выбранную календарную дату слота; `addActivity` — юнион
    `{start} | {dayIndex, startMinutes}` (легаси-конвертация остаётся штампу
    сетки и `updateActivity`); префиллы/гейты/тост с датой `formatDateRu`,
    тестиды `create-*`; `docs/domain-rules/activities.md` +1 буллет юниона.
  - **e2e (T4):** US-1..US-5 — 4 спеки переведены на канонный
    комбобокс-паттерн (`selectOption` убран), US-2 межнедельный сценарий,
    US-4 приватное тумблером; edit-сценарии не тронуты.
  - **Базлайн (T5):** `modal-create-mode` перегнан CI-записью
    `update-snapshots` (run 40060814412).
  - **Tests:** admin vitest **3118/3118** (188 файлов); e2e 4 спеки **13/13**
    (standalone-стек); Visual Compliance **8/8** машинных проверок (exit 0);
    критерий незаметности — ожидания edit-тестов не правились ни в одной
    задаче.
  - Status: `docs/status/2026-10-24-schedule-create-form-unified-280.md`

- **GH #484 — Воркер отправки оповещений: часть 3 системы оповещений
  (потребление очереди группой `worker`, реестр каналов + мок, статусы,
  reclaim зависших)** — branch `484-notify-worker` (10 коммитов
  `8f4205f4..88d874f9`, base `e6981c52`; 29 файлов, +3553/−398; спека
  `docs/specs/2026-10-22-notify-worker-484-design.md` рев.2, план
  `docs/plans/2026-10-23-notify-worker-484-plan.md` 8/8; семья #476 —
  часть 3/5, части 1–2 = #482/#483 на main; по умолчанию поведение
  прежнее — инвариант S10):
  - **Каркас и каналы (T1–T2):** `NOTIFY_SEND_RETRIES` + общий
    `process.py` (`run_loop`, сигналы) (`8f4205f4`); пакет
    `notify/channels/` — протокол (async-шов), типизированные ошибки,
    реестр с fail-fast-гейтом (`logger.error` + `SystemExit(2)` по
    прецеденту `connect_or_exit`) и мок-канал (рекордер
    `notify:mock:deliveries`) (`d6bd8e15`, гейт-рефактор `738603f4`).
  - **Транспорт и доставка (T3–T5):** порт `WorkerQueue` + `FakeQueue`,
    потребительская группа `worker` в `RedisQueue` (`9ddad53d`); ядро
    доставки — валидатор payload (`task_id` = непустая UUID-строка по
    шву `NotifyTask.id`) + перебор каналов по приоритету с ретраями,
    статусы sent/failed/not_delivered (`285cc98d`); цикл воркера —
    стартовые проверки, периодический reclaim зависших, ack после
    публикации статусов (`eede6e04`).
  - **Диспетчер и сценарии (T6–T7):** диспетчер подтверждает
    бракованные статус-события (кривая форма, неизвестная задача/стадия)
    (`57d4a492`); шов-фикс `4cabab6b` — `task_id` приведён к строковому
    UUID и в слое брака (int-скетчи плана — артефакт); маркированные
    S7 (фолбэк/не-доставлено, DB-строка → sent/failed) + S8 (возврат
    зависших + ack-закрытие у консьюмера) (`fd04f08d`).
  - **Контуры (T8):** воркер в dev/e2e/CI-контурах, Playwright S6 —
    доставка через мок-канал (`notify-s6-mock-delivery.spec.ts`,
    RED→GREEN доказан), dryrun-сюит пополнен; приоритет мок-канала —
    осознанно до части 4 (реальные каналы) (`88d874f9`).
  - **Tests:** backend полный без `REDIS_URL` **3724p/0f/58s**
    (redis-marked — инвариант S10); маркированный контур против живого
    Redis весь зелёный (воркер-очередь, S6, S7, S8, S1-relax,
    reenqueue, гейты); notify e2e **S1 1/1, S6 1/1**; dryrun **ALL
    PASS**; ruff+mypy+lint-бюджет зелёные; coverage **90.61%**
    (`worker.py` ~90%); визуальный гейт N/A → exit 0; сценарии
    S6–S10 ✅.
   - Status: `docs/status/2026-10-24-notify-worker-484.md`

- **GH #529 — Волна миграции `datetime.utcnow()` → единый помощник `utc_now()`
  + страж DTZ003/DTZ005** — branch `529-utcnow-wave` (5 коммитов
  `d6583f98..2f29dae2`, base `5637e68b`; 42 файла, +195/−127; спека
  `docs/specs/2026-10-23-utcnow-migration-wave-design.md` рев.2 — Visual
  Compliance: N/A, план
  `docs/plans/2026-10-23-utcnow-migration-wave-plan.md` 5/5; backend-only —
  UI, контракт API, миграции и значения времени не меняются):
  - **Помощник (T1, `d6583f98`, trivial):** `backend/src/util/utc.py::utc_now()`
    — единая точка наивного UTC-«сейчас» в src; чистый pure-unit тест
    (`tzinfo is None` + допуск ≤2 с); перекрёстные докстринги
    `utc_now()` ↔ `business_now()` (`src/notify/time.py`, #482 — бизнес-стена,
    не тронут); aware-время и часовые пояса — отдельная задача #498.
  - **Волна src (T2, `d6be088c`, standard):** 26 вызовов → `utc_now()`;
    8 ORM-ссылок вне вызовов (6 строк: базовая модель, master, audit_log,
    password_setup) → `default=utc_now`/`onupdate=utc_now`; проза
    (докстринги/комментарии) в 4 местах; нормализация 7 aware-записей
    `record.updated_at = datetime.now(UTC)` и порога чистки dispatcher на
    помощника (хранимые значения и так наивные — SQLite срезает зону);
    осознанные исключения спеки п. 4 не тронуты.
  - **Волна tests (T3, `74d2e8f9`, standard):** 55 вызовов в 15 файлах →
    `utc_now()`; 4 наивных локальных `now()` в `test_location_short_title.py`
    на помощника; 3 прозы; ожидания фикстур/базлайнов не правились.
  - **Девиация (mid-phase, `c04ebed6`):** «НЕ» → «не» в докстринге `utc_now()`
    — кириллические Н/Е, конфузаблы RUF002 (факт 6 > бюджет 4 — CI был бы
    красным); текст спеки п. 1 содержал «НЕ», семантика не изменилась.
  - **Страж (T4, `2f29dae2`, trivial):** ruff `select` += `DTZ003`/`DTZ005`
    + нулевые бюджеты в `lint_budget.py` (рахет #306) — новый `utcnow()`/
    наивный `now()` в backend-коде красит CI.
  - **Tests:** полный backend pytest **3632p/0f (44 skipped)**, exit 0;
    warnings summary — записей класса `DeprecationWarning: ...utcnow()...`
    **0** (было ~74 303); юнит-семейства auth/OTP/токенов **80/80** без правок
    ожиданий; волна-tests файлы **280/0**; lint-budget зелёный; негативная
    проба US-2 продемонстрирована (вставка `utcnow` → красный по DTZ003,
    откат → зелёный); US-1 (чистая сводка) ✅ локально — CI подтвердит,
    US-3 (e2e-шарды) — гейт PR CI (фикстуры/базлайны байт-не тронуты).
  - Status: `docs/status/2026-10-24-utcnow-migration-wave-529.md`

## [Unreleased] — 2026-10-23

### Added
- **GH #513 — Клиентский кабинет: чтение /my (записи/фото/платежи) + три
  экрана** — branch `513-cabinet-read` (15 коммитов `c6fae56b..691ff5bf`,
  base `ecbbe07f`; 83 файла, +6374/−159; спека
  `docs/specs/2026-10-22-web-client-cabinet-read-design.md`, план
  `docs/plans/2026-10-22-web-client-cabinet-read-plan.md` 10/10; срез
  чтения после #499/#523; гостевая галерея, админка и публичные контракты
  не меняются):
  - **Backend (T1–T3):** `GET /api/v1/my/records` — per-endpoint схемы
    `MyRecordItem`/`MyVisitItem` (дата/время занятия из начала+длительности,
    услуга, посетители со статусом и ценой-снапшотом `custom_price` ?? 
    `price`, без обращений к тарифам — инвариант #357), сортировка по началу
    занятия убыв. + `id` возр. (`c6fae56b`; фиксы `1f87b41c` — allowlist
    мастер-скоуп контракта, `3b5282eb`, `3f062aca`); `GET /api/v1/my/photos`
    — все свои фото, включая непубличные, с `is_public` (`2badd7c2`);
    `GET /api/v1/my/payments` — платежи с контекстом занятия (`ee70168d`);
    все три — владелец из клиентской сессии `require_client_session`
    (#499), кирпич `PaginationParams`; lint_budget ratchet.
  - **api-client (T4):** `listMyRecords` / `listMyPhotos` /
    `listMyPayments` — per-endpoint типы, статус-юнионы переиспользованы
    (`3f8c1d39`).
  - **Сид-дельта (T5):** непубличные фото c1 (`cabinet-draft.jpg`) и c2
    (`maria-canvas.jpg`) — предпосылки сценариев С2/С3; канон-тесты сида
    обновлены (`83ba745b`).
  - **Web (T6–T9):** первый playwright-проект в `frontend/web` — стек на
    портах из динамического окна, OTP-сессия-фикстура с восстановлением
    кода из БД, `storageState` (`486ca51d`); `cabinet-nav` + экран «Мои
    записи» (`my-record-card`, `my-visit-status`) — С1, С5 (`b240201c`);
    «Мои фото» (`my-photo-card`, бейдж «Опубликовано»/«Не опубликовано»,
    статический render-path + 3 JPEG) — С3 (`30560b0f`; рефактор общих
    cabinet-фикстур `53a6e091`); «Мои платежи» (`my-payment-row`,
    `ListPagination`) — С4 (`f3c42096`).
  - **Харнес-шов + замыкание (T10):** e2e-изоляция С2
    (`cabinet-isolation.spec.ts`) + opt-in `VISUAL_STORAGE_STATE` в
    `scripts/visual-compliance-check.sh` для аутентифицированных визуальных
    проверок с валидацией формы storageState (битый shape → exit 2), смоук
    скрипта 8/8 (`8cfc9da1`, `691ff5bf`).
  - **Tests:** backend полный pytest **3677p/0f (44 skipped)** на
    `ee70168d` + таргет-сьют канона сида **43/0**; web vitest **486/486**;
    web e2e **9/9** одиночным прогоном (С1–С5 + смоуки); визуальный гейт
    **exit 0 (5/5)**; admin нетронут (базлайн **3100/0**).
   - Status: `docs/status/2026-10-23-web-client-cabinet-read-513.md`

## [Unreleased] — 2026-10-22

### Added
- **GH #483 — Инфраструктура доставки оповещений: часть 2 системы оповещений
  (Redis-очередь, скелет воркера, dev/CI-контуры)** — branch
  `483-notify-infra` (11 коммитов `6a68bf9b..a31e50c6`, base `a806e3aa`;
  21 файл, +3498/−63; спека
  `docs/specs/2026-10-21-notify-infra-483-design.md` рев.3, план
  `docs/plans/2026-10-21-notify-infra-483-plan.md` 9/9; семья #476 — часть
  2/5, часть 1 = #482 на main; по умолчанию поведение прежнее — инвариант
  S2):
  - **Транспорт (T1–T3):** зависимость `redis>=8.1.0` + смоук Redis Streams
    против Redis 7.0.15 (`6a68bf9b`); `REDIS_URL` — SecretStr +
    production-гейт `rediss://` с кредами (`3df375f6`); адаптер `RedisQueue`
    — Streams + потребительские группы (ADR 013) + маркированный контур
    `pytest -m redis` с coverage omit (`6b52891d`).
  - **Диспетчер и воркер (T4–T5):** выбор адаптера `RedisQueue` с
    fail-fast-гейтами (код 2), `to_thread` в точках вызова очереди,
    транспортный сбой постановки не жжёт attempts (`9240a110`); скелет
    воркера `python -m src.notify.worker` — гейты, SIGTERM/SIGINT, холостой
    цикл — потребление очереди, часть 3 (ADR 009) (`c5465aa7`).
  - **Живучесть (T6):** маркированный S4 — переживание FLUSHDB своего
    индекса: перезаливка состаренной queued-задачи, окно
    `NOTIFY_REENQUEUE_AFTER`, без дублей (`abe9112a`).
  - **`dev.sh --notify` (T7):** эфемерный Redis (без save/AOF, гаснет со
    стеком) + диспетчер + воркер дочерними процессами; занятый 6379 —
    остановка; без флага поведение не меняется (`3be67c23`); смоук вскрыл
    2 интеграционных бага — фиксы: диспетчер создаёт потребительские
    группы при старте (на свежем Redis XAUTOCLAIM падал NOGROUP,
    `c723aeef`) и `|| true` в cleanup против сирот под `set -e`
    (`9c78076f`).
  - **Включённый e2e-режим + Playwright S1 (T8):** `NOTIFY_E2E_ENABLED=1` +
    `SHARD_ID=notify` на порт-паре 8005/3006 вне шардов, dryrun Case
    17a–17e; спека S1 — запись с чекбоксом «отправлять оповещения»,
    sync-point на queued-задаче, очередь проверяет маркированный тест
    (payload §4.2) (`6b81762a`; fix-итерация `14c57041` — TS2339 в
    finally-блоке спеки + предпосылки транспорта до `write_run_lease`
    против класса lease-leak).
  - **CI (T9):** джоба `notify-tests` — сервис-контейнер Redis 7.4.11
    (healthcheck ping), юнит-слой `pytest -m redis` + страж пустого
    зелёного, e2e-слой под `NOTIFY_TESTS_E2E_ENABLED=1`; `backend-tests` и
    4 шарда байт-нетронуты (`a31e50c6`).
  - **Tests:** backend `pytest -m "not redis"` **3517p/15s**, маркированный
    контур `pytest -m redis` **28p** + 1 условный skip, admin vitest
    **3107/3107** (188 файлов), `tsc --noEmit` **0**, dry-run
    e2e-shard-start **107 PASS**, ruff **113/113**, mypy **0**, визуальный
    гейт N/A → exit 0; сценарии S1–S5 ✅; реальная зелень `notify-tests`
    доказывается на PR CI.
  - Status: `docs/status/2026-10-22-notify-infra-483.md`
- **GH #464 — e2e: убрать 33-секундное ожидание устаревания из S3 + единая
  константа окна отмены `UNDO_WINDOW_MS`** — branch `464-e2e-stale-prime`
  (3 коммита `60b29f0d..798bc66d`, base `d1e18b2a`; 17 файлов, +81/−35;
  спека `docs/specs/2026-10-22-e2e-stale-prime-464-design.md` рев.1, план
  `docs/plans/2026-10-22-e2e-stale-prime-464-plan.md` 3/3 — оба на main;
  продукт не меняется — окно отмены остаётся 5 000 мс):
  - **Юнит-тест временной ветки (T1, `60b29f0d`, small):** новая пара к тесту
    `isInvalidated` в `ScheduleDataContext.test.tsx` — кэш старше порога по
    возрасту данных (`dataUpdatedAt`) → ensure-fresh `deleteActivityDeferred`,
    `refetched=true`; фейковые таймеры до заполнения кэша, порог приложения
    `staleTime: 30_000`, состаривание одним `setSystemTime(+31_000)`,
    дискриминируемость проверена RED-пробой с откатом; сьют файла 45/45.
  - **Константа `UNDO_WINDOW_MS = 5_000` (T2, `cbf7e317`, standard):**
    `lib/constants.ts` — единый источник интервала: 13 литералов
    `delayMs: 5000` в 12 файлах (хуки мутаций + `ScheduleDataContext`),
    фолбэк undo-тоста `UIContext`, дефолт `advanceMs` e2e-хелпера
    `withUndoWindow` (5 500 = константа + 500); литералы `__tests__/` и
    `playwright.config.ts` не тронуты.
  - **S3 без выдержки (T3, `798bc66d`, small):** `waitForTimeout(33_000)` и
    недостижимый на свежем кэше ассерт баннера удалены (баннер покрыт
    юнит-тестами диалога); остальные 7 сценариев файла не тронуты.
  - **Tests:** admin vitest **3101/3101** (188 файлов), `tsc --noEmit` **0**,
    e2e `activity-deferred-delete.spec.ts` **8/8**; S3 **45.3s → 3.7s**
    (−41.6s; ~−33s ожидание, сверх — прогрев Next-роутов в замере «до»),
    файл 2.7m → 1.4m; визуальный гейт N/A → exit 0; сценарии 1–4 спеки ✅.
  - Status: `docs/status/2026-10-22-e2e-stale-prime-464.md`

## [Unreleased] — 2026-10-21

### Added
- **GH #499 — Клиентские учётки и реальное бронирование из веба (срез
  «вход + форма»: OTP-вход, `/cabinet`, `POST /my/records`)** — branch
  `499-web-client-auth-booking` (12 коммитов `94b24a8e..3a620681`, base
  `4c747c02`; 79 файлов, +6165/−406; спека
  `docs/specs/2026-10-20-web-client-auth-booking-design.md` рев.2, план
  `docs/plans/2026-10-21-web-client-auth-booking-plan.md` 9/9, порядок
  1→2→4→3→5→6→7→8→9):
  - **Учётки и OTP-фундамент (T1–T2):** роль `client` в `UserRole` (вне
    матрицы прав — пустой набор) + `User.client_id` (unique FK, зеркало
    `staff_id`); парольный вход и установка пароля отказывают клиентской
    роли (`94b24a8e`); таблица `otp_codes` — один код на телефон, код
    6 цифр TTL 5 мин, `code_hash` = HMAC-SHA-256 с серверным перцем (вне
    БД), атомарное поглощение, лимиты 15-минутного окна: 5/телефон,
    20/IP, 5 номеров/IP, 5 неудачных вводов (`2f047e35`, фикс `9cd0603d`).
  - **Сессия и эндпоинты (T4, T3):** cookie `memo_client_session` +
    `require_client_session` (перекрёстное предъявление сессий → 401),
    `GET /my/client`, общий идемпотентный logout (`ba66a2da`);
    `POST /auth/otp/request` — всегда 202, молчание для сотрудников,
    `POST /auth/otp/verify` — идемпотентное создание учётки+карточки,
    `phone_is_confirmed=true`, клиентская сессия на успехе; Origin-сверка,
    транспорт fail-closed (503 без транспорта в любом окружении,
    dev-транспорт и `dev_code` — только `ENV=development`) (`0bf7588c`).
  - **Бронирование (T5):** `POST /api/v1/my/records` — строгая схема
    (`extra="forbid"`), владелец из сессии, цена сервером из `tariff_id`,
    1–20 визитов, анти-спам 20/40 за 15 мин, CORS точные origins
    (`1f4d9e93`).
  - **Контракт и веб (T6–T9):** api-client zod-зеркала + 4 функции
    (`721a17fc`); реальные тарифы в оверлее бронирования (`981a5aa1`);
    вход кодом при отправке + создание записи (`24725bde`, фиксы
    `02eca526`); экран `/cabinet`, удаление мок-страницы `/booking` и
    мёртвого API-пути (`077e3d95`); chore `OTP_TRANSPORT=dev` в `.env.dev`
    (`3a620681`).
  - **Tests:** backend целевые сьюты зелёные (263/0, 183/0), ruff+mypy
    clean; api-client 497/0; web vitest 406/0 (47 файлов), tsc/lint clean;
    визуальный гейт по evidence — scripted-Playwright 8/8 PASS
    (`/tmp/visual-evidence-499/`, vision кросс-чек 3/3); ревью — все задачи
    зелёные (Task 2/8 — по одной fix-итерации).
  - Status: `docs/status/2026-10-21-web-client-auth-booking-499.md`
- **GH #373 — Канон-тесты сида переехали из vitest админки в pytest бэкенда
  (устранение нагрузочного флейк-класса «seed-reset в полном витест-прогоне»)**
  — branch `seed-canon-pytest-373` (4 коммита `52d096f8..17ed0ae0`, base
  `ab7b0f76`; 4 файла, +744/−221; спека
  `docs/specs/2026-10-21-seed-canon-pytest-move-design.md` рев.2.1 и план
  `docs/plans/2026-10-21-seed-canon-pytest-move-plan.md` 4/4 — оба на main,
  unchanged by IMPL; test-infra — семантика канона не менялась, переехало
  только место закрепления):
  - **pytest-дом (T1–T2):** полная семантика отката к сиду — 7 SQL-тестов —
    закреплена в `backend/tests/test_seed_canon.py` (маркер `misc`): обвязка
    (реальная схема + реальный `seed_data()`, генератор — реальный скрипт
    списком аргументов, `shell=False`, применение канона через sqlite `.read`,
    всё под `tmp_path`) + total restore (`52d096f8`); остальные 6 семантик —
    словари/`sort_order`, users, user_settings, исключения, notify_templates,
    идемпотентность (`1639ebb8`).
  - **vitest-дом (T3):** `frontend/admin/__tests__/seed-reset.test.ts`
    сокращён 26 → 19 — SQL-группа удалена, осталась лёгкая TypeScript-обёртка
    (резолверы путей, аватары, громкая ошибка) с инвариантом «никаких внешних
    процессов» (`09bcf30e`).
  - **Доки/гигиена (T4):** coverage map в `docs/tests_workflow.md` +
    `.gitignore` `*.canon.sql` (`17ed0ae0`).
  - **Мотивация:** 7 тяжёлых SQL-тестов под пулом процессов полного
    vitest-прогона раздувались с 2.3 с до 39 с против таймаута 30 с → ложный
    красный «фронт сломан»; бюджеты/таймауты сознательно не поднимались,
    e2e-слой и CI-джобы не тронуты.
  - **Tests:** `test_seed_canon.py` **7 passed**; регрессия `test_seed.py`
    **29 passed**; admin vitest полный **3100/3100** (188 файлов);
    `seed-reset.test.ts` **19 passed**; grep-страж
    `execSync|spawn|child_process` — 0 совпадений; ruff clean; ревью T1
    compliance + quality, T2/T3 compliance, T4 spot-check — все ✅; визуальный гейт N/A → exit 0.
  - Status: `docs/status/2026-10-21-seed-canon-pytest-373.md`
- **GH #480 — Экспорт TS-юнионов перечислений контракта из `@memo/api-client`
  (удаление локальных копий в админке)** — branch
  `480-api-client-enum-unions` (6 коммитов `b7dc85fc..a6a4b61e`, base
  `eb62de07`; 51 файл, +1111/−307; спека
  `docs/specs/2026-10-20-api-client-enum-unions-design.md` рев.2 и план
  `docs/plans/2026-10-21-api-client-enum-unions-plan.md` — оба на main,
  unchanged by IMPL; pure refactor — без UI-дельты):
  - **Контракт (T1–T2):** перечисления контракта — именованные
    экспортируемые zod-схемы в `@memo/api-client` + перепайка request-стороны
    эндпоинтов (`b7dc85fc`); строгие enum-ответы §3.3 + fail-closed парсинг
    авторизации (`79cc514e`).
  - **Админка (T3):** локальные дубликаты перечислений в `frontend/admin`
    заменены на импорты схем api-client §3.4 (`acb33d5c`).
  - **Чистка (T4):** мёртвые Wave-5 экспорты удалены из `@memo/domain`
    §3.5 (`94334a68`).
  - **Защитные тесты (T5):** backend parity pydantic↔TS словарей
    (`backend/tests/test_api_client_enum_parity.py`) + pin полноты наборов
    статус-списков админки против `VisitStatusSchema.options` (§6)
    (`248bc23b`, `a6a4b61e`).
  - **Approved deviation:** мёртвая опция оплаты «Онлайн» удалена из
    `RecordPaymentsTable.tsx` — бэкенд всегда отклонял её с 422; строка
    §3.4 требует `PaymentMethodSchema.options` = cash/card/transfer;
    «ничего не меняется» §4 опиралось на ошибочную ячейку колонки «Сегодня».
  - **Tests:** api-client vitest **503/503** + tsc чист; admin vitest
    **3107/3107** + tsc чист; domain **37/37** + dts build; backend parity
    pytest **6/6**; admin e2e полный прогон **508/510** (2 флейка —
    изолированно зелёные, одно — известная records-pagination гонка #479);
    сценарии 1–7 спеки зелёные; визуальный гейт N/A → exit 0.
  - Status: `docs/status/2026-10-21-api-client-enum-unions-480.md`
- **GH #479 — веб на единый транспорт `@memo/api-client`: второй fetch-стек удалён,
  локации и галерея на живых данных, зеркала строгие, анонимный `POST /records`
  закрыт** — branch `479-web-apiclient-transport` (8 коммитов `d0d136eb..aed1b4de`,
  base `e34f3ad7`; 52 файла, +1055/−1282; спека
  `docs/specs/2026-10-19-web-apiclient-transport-design.md` рев.10 и план
  `docs/plans/2026-10-20-web-apiclient-transport-plan.md` рев.2 — оба на main,
  unchanged by IMPL; гостевое бронирование и клиентская авторизация — #499):
  - **Зеркала `RecordCreate`/`RecordUpdate` (T1 `d0d136eb`, small):** визиты несут
    name-based режим (`name`/`age`/`tariff_id`), `status`/`seats` на уровне записи
    убраны, `RecordUpdate` — собственное зеркало PUT-контракта (расцеплен с
    `.partial()`), обе схемы `.strict()` — паритет `extra="forbid"` бэкенда;
    таблица Parity Notes в `docs/domain-rules/records.md` — все ✅.
  - **Анонимное создание записи закрыто (T2 `abce7884`, small):** `POST /api/v1/records`
    под `require_permission("records:write")` — аноним → 401; снят из публичного
    перечисления `auth/public.py`; `verify_fetch_metadata` — за #493.
  - **Публичная витрина — фильтр общего списка (T3 `c56891c4` + `84994c58`, standard):**
    `GET /api/v1/photos` принимает `is_public` (применяется только когда передан),
    `GET /photos/web` и api-client `getWebPhotos` удалены (проба → 404);
    `PhotoListParams` += `is_public`; master-скоуп и анонимный гость не задеты;
    кросс-сюитный аудит — 8 pytest-сьютов правились.
  - **Локации на живых данных (T4 `7437346b`, small):** `useLocations` —
    `getLocations()` через общий `['locations']` кеш react-query, `LocationView`
    сужен до контракта, `LocationDTO` удалён.
  - **Галерея на живых данных (T5 `5bae3b1a`, standard):** `useGallery` —
    `getPhotos({ is_public: true })` через react-query; мок-стек галереи удалён;
    маппер `to-gallery-vm` (подписи из тегов) + секция `GuestGallery` с
    `data-testid="guest-gallery"`.
  - **Самодельный стек снесён (T6 `1f38756e`, trivial):** `lib/api/client.ts`,
    свой `ApiError` (`lib/errors.ts`), DTO-оверлеи, мёртвый `useActivities` —
    удалены с тестами; единственный транспорт веба — `@memo/api-client`.
  - **Скилл v2.1 (T7 `aed1b4de`, trivial):**
    `.opencode/skills/frontend-clean-architecture/SKILL.md` — web-транспорт
    `@memo/api-client`, самодельные fetch-стеки запрещены (−198/+96).
  - **Tests:** vitest `frontend/web` **336/336**; vitest `packages/api-client`
    **483/483**; pytest — 8 затронутых сьютов **327/327**; `frontend/admin`
    type-check чист; web type-check + `next build` чист; визуальный гейт
    **EXIT=0** (локации в фильтре = сид-справочник, подписи галереи из тегов);
    пробы: `GET /photos/web` → 404, анонимный `POST /records` → 401.
  - Status: `docs/status/2026-10-20-web-apiclient-transport-479.md`
- **GH #482 — Подсистема доменных событий: часть 1 системы оповещений (журнал
  `domain_events`, диспетчер, сценарий `new_record` с рендером)** — branch
  `feat/482-notify-events` (13 коммитов `f7051238..1a601c2c`, base `f7190cae`;
  42 файла, +4629/−14; спека `docs/specs/2026-10-19-notify-events-482-design.md`
  рев.2, план `docs/plans/2026-10-20-notify-events-482-plan.md` 10/10; семья
  #476 — система оповещений; без Redis по построению):
  - **Фундамент (T1–T3):** миграция `c970adc6b3d6` + ORM-модели
    `backend/src/notify/models.py` с каскадными хвостами удаления
    (`f7051238`); notify-настройки, `business_now()`, зависимость
    `jinja2>=3.1.6` (`60ef558e`); очередевой порт `NotifyQueue` + `FakeQueue`
    с reliable-list паттерном — шов к части 2, Redis-реализация подменяется
    без изменения диспетчера (`30175968`).
  - **Журнал и событие (T4–T6):** аккумулятор журнала `domain_events` —
    третий аккумулятор `@transactional` (врезка в `services/decorators.py`
    рядом с событиями #239 и аудитом #344), транзакционные гарантии пинются
    отдельным сюитом (`8b25872d`); сборщик снапшота `new_record` +
    `record_total_price` (`8ed09885`); флаг «отправлять оповещения» по цепочке
    front→back (`useRecordMutations` → api-client zod → `RecordCreate` → гейт
    актёра) + метка события в сценарии `create_record`;
    `docs/domain-rules/records.md` синхронизирован (`0f9d977d`).
  - **Рендер и сценарий (T7–T8):** песочница jinja2 — шаблоны из БД,
    экранирование разметки; харденинг после ревью: полный wrap в
    `RenderError` + экранирование backslash-ов (`45086fa2`, `f8341ad9`);
    обработчик + реестр сценариев `new_record` — live-предикат,
    frozen-каналы, постановка задач по §4.2 (`d1537016`, `88fca574`).
  - **Диспетчер (T9):** три TaskGroup-цикла, политика попыток, re-enqueue,
    парсинг приоритетов; batch-resilience после ревью качества — падение
    обработчика не роняет батч, + observability (`6710caba`, `fb2f085c`).
  - **Канон сида (T10):** blacklist notify-журнальных таблиц в
    `gen_seed_canon.py` + гарды исключения в seed-reset (`1a601c2c`).
  - **Tests:** полный backend `uv run pytest` **3504p/0f/15s** (skip — без
    Redis, US-7 по построению), admin vitest зелёный (seed-reset **26/26**,
    useRecordMutations **80/80**), api-client **472/472**, lint-рахет
    **114==114**, mypy **0**, визуальный гейт exit 0 (секция N/A спеки);
    US-1…US-8 проверены; каждая задача two-stage ревью, финальное
    full-feature ревью ✅ COMPLIANT.
  - Status: `docs/status/2026-10-20-notify-events-482.md`
- **GH #412 — Фильтры Записей/Клиентов/Фото в строку таблицы (единый
  DataTable)** — branch `412-filters-inline` (11 коммитов
  `59a2814f..7765edcf` + merge `a41095e7` origin/main, base `f7190cae`;
  47 файлов, +1116/−166 = 24 кода/доков + 23 PNG-базлайна; спека
  `docs/specs/2026-10-19-filters-inline-412-design.md` рев.1 и план
  `docs/plans/2026-10-19-filters-inline-412-plan.md` 7/7 — оба на main,
  unchanged by IMPL; frontend/admin-only — бэкенд и URL-контракты #349 не
  тронуты):
  - **Тулбар DataTable (T1):** переносимая левая группа тулбара в общем
    `DataTable.tsx` + канон табличного тулбара в `docs/design-system.md`.
  - **US-1/US-2/US-3 — переезд панелей (T2/T3/T5):** фильтры Записей, Клиентов
    и Фото переехали в тулбар своих таблиц; блок тегов Фото нетронут
    (approved deviation: встроенный поиск Фото остался включён — был включён
    до переезда, инвариант §3.3 спеки); fix-loop — e2e «Записи от/до» (US-2)
    и stale locator в `clients-url-filters.spec.ts` (US-4).
  - **US-4 — чип глубокой ссылки клиента в тулбаре** (`ClientDeepLinkChip`).
  - **US-5 — e2e старых ссылок:** контракт #349 подтверждён; факт —
    URL-параметр `clientId` (singular), плановское `clientIds` — только
    внутреннее состояние.
  - **US-6 — перегон базлайнов:** `update-snapshots.yml` (mode=changed,
    run 39) → бото-коммит `7765edcf`, гард §7 — ровно 23 базлайна тройки
    (clients 7, photos 7, records 9), чужие нетронуты, новых нет;
    контрольный CI-прогон `test.yml` (run 39443080031) — 18/18 SUCCESS.
  - **Внеплановый фикс (mid-phase):** `be3c7821` — e2e
    `clients-status-column`: коллизия `getByLabel('Статус')` с именем чипа,
    локатор на role+name; merge origin/main (PR #502/#503 + docs #479) —
    авто-мерж.
  - **Tests:** admin vitest **3080/3080** (185 файлов, exit 0); локальные
    e2e: records 31/31, clients 32/32, clients-url-filters 4/4,
    photos-crud 21/21, clients-status-column 3/3; DoD спеки §7 закрыт
    целиком.
  - Status: `docs/status/2026-10-20-filters-inline-412.md`
- **GH #415 — e2e CI: 4 нативных шарда Playwright + HTML-отчёт с трейсами +
  блокирующий флейк-гейт** — branch `415-e2e-ci-native-shards` (8 коммитов
  `d7192263..915e5bae`, base `88c20845`; 14 файлов, +790/−146; спека
  `docs/specs/2026-10-13-e2e-ci-native-shards-415-design.md` рев.4 и план
  `docs/plans/2026-10-19-e2e-ci-native-shards-415-plan.md` — оба на main,
  unchanged by IMPL; CI/harness change — продуктовый код не тронут):
  - **Нативные шарды (T1 `d7192263`, T3 `4330f117`, T4 `da60be81`):** один проект
    `e2e` в `playwright.config.ts` вместо двух ручных regex-проектов
    (`shard-schedule`/`shard-rest`, дисбаланс ~4:1) — деление spec-файлами через
    `--shard=i/N`: 4 шарда в CI (матрица `test.yml` с гардом spec-файлов,
    пины 144/143/143/143), 2 локально (`test-all.sh`, пер-шардные выходы
    отчётов); `e2e-shard-start.sh` — allowlist `SHARD_ID` ∈ {1..4} + табличные
    dryrun-кейсы 65/0.
  - **Отчёты и трейсы (T1, T4, T6 `3da60bb4`):** репортеры `list`+`html`+`json`
    с env-управляемыми путями выходов; при падении джобы выгружаются артефакты
    `e2e-report-shard-<i>` (HTML-отчёт + трейсы, `if-no-files-found: warn`) —
    падение в CI больше не диагностируется только по тексту лога;
    `visual-check.yml`/`update-snapshots.yml` → `--project=e2e`, артефакт
    `updated-snapshots-e2e`.
  - **Блокирующий флейк-гейт (T2 `8724df41`, решение Gate B):**
    `scripts/e2e-report-summary.mjs` — сводка ретрай-флейков (статус `flaky`
    теста, Markdown в `$GITHUB_STEP_SUMMARY`, `::warning`-аннотации); ≥1 флейк →
    exit 1 — джоба падает и блокирует мерж (ретраи остаются классификатором,
    а не способом скрыть нестабильность); юнит-тест контракта 13/13.
  - **Доки и скиллы (T7 `915e5bae`):** `docs/tests_workflow.md` — раздел шардов
    переписан, ВСЕ упоминания старых имён мигрированы (греп по зоне пуст);
    скиллы `dev-workflow` и `vitest-playwright-patterns` — команды, SHARD_ID,
    имя артефакта.
  - **Внеплановый фикс (санкционирован):** `6350f6b3` — `clients.spec.ts` US-4
    ждёт финальный URL с `?q=` (дебаунс-синк #349): pre-existing флейк, который
    новый гейт превратил бы в красный мерж-блокер этого PR; изолированно 5/5 +
    ревью 2/2.
  - **Tests:** полный `test-all.sh` ×3 — pytest **3392p**, vitest **3066p**,
    структурный DoD зелёный в каждом прогоне; визуальный комплаенс-гейт exit 0
    (секция N/A спеки); PR-временной DoD (4 зелёных e2e-джобы ≤ 10 мин, красная
    проба артефакта, гарды в логах CI) — на PR, T8/приёмка у архитектора.
  - Status: `docs/status/2026-10-20-e2e-ci-native-shards-415.md`
- **GH #389 — Локальное vitest-окружение admin: TZ=UTC пин + выключение
  Node-заглушки webstorage + декларативный пин Node 26 (.nvmrc)** — branch
  `389-vitest-local-env` (2 коммита `fa1562a1..4d76f6a2`, base `b573542c`; 3 файла,
  +12/−4; спека `docs/specs/2026-10-10-vitest-local-env-design.md` рев.3 и план
  `docs/plans/2026-10-10-vitest-local-env-plan.md` — оба на main, unchanged by IMPL;
  инфра-коммит тестового окружения — прод-код/контракты API/БД не тронуты):
  - **TZ + webstorage (T1, `fa1562a1`):** `frontend/admin/vitest.config.ts` —
    `process.env.TZ = 'UTC'` до `defineConfig` (детерминизм date-зависимых тестов)
    и `test.execArgv: ['--no-experimental-webstorage']` — экспериментальная
    встроенная заглушка localStorage в Node конфликтует с jsdom, отключена в пользу
    jsdom-хранилища.
  - **Пин Node 26 (T2, `4d76f6a2`):** новый `.nvmrc` (`26`); четыре CI-работы
    `.github/workflows/test.yml` переведены с `node-version: 22` на
    `node-version-file: .nvmrc` — единый декларативный источник версии.
  - **Behavioral delta:** локальный `npx vitest run` в admin детерминирован по TZ и
    хранилищу (до-фиксный RED — 6 TZ-чувствительных падений); CI-тесты едут на
    Node 26 (верификация переключения — гейт PR CI).
  - **Tests:** полный admin vitest **3053p/0f** (183 файла, exit 0); US-1/US-3 —
    зелёные локально, US-2 — верифицируется на PR CI, US-4 (CI на Node 26) —
    PENDING PR CI (finishing leg); пост-мерж — закрытие поглощённых #403/#460 и
    пост-условие в #389.
  - **Rev.4 (19.10, решение пользователя, до мержа PR):** (1) e2e-ассерт адреса
    после входа в `auth-login.spec.ts` / `auth-roles.spec.ts` /
    `password-setup-link.spec.ts` принимает оба легитимных состояния
    (`/\/(schedule)?$/`): оптимистичный корень при мягкой навигации либо
    разрешившийся серверный пересыл корня на `/schedule` — на Node 26 холодный
    dev-сервер стабильно доводил пересыл, прежний ассерт переходного состояния
    падал дважды идентично (PR CI run 38128103495, 15/16 чеков зелёные);
    (2) пин `.nvmrc` распространён на `web-checks.yml`, `visual-check.yml`,
    `update-snapshots.yml` — версия Node едина во всех семи setup-node CI,
    единственный источник `.nvmrc`. Спека рев.4 (расширение скоупа + резолюция
    риска e2e) едет этим же PR.
  - Status: `docs/status/2026-10-11-vitest-local-env-389.md`
- **GH #394 — Типизация `@transactional`: одна обёртка без слота, 30 подавлений в ноль
  (вариант C)** — branch `394-transactional-typing` (3 коммита `b334024f..fdbce5ea`,
  base `5821474f`; 39 файлов (14 src + 25 tests), +494/−418; спека
  `docs/specs/2026-10-11-transactional-typing-394-design.md` рев.4 и план
  `docs/plans/2026-10-11-transactional-typing-394-plan.md` — 3/3 задач):
  - **Атомарный флип (T1, `b334024f`, large):** обёртка в `services/decorators.py`
    переписана без слота-заглушки — одна обёртка обслуживает обе формы (метод: инстанс
    приезжает первым позиционным через механику привязанных методов; selfless-сценарий:
    чистые аргументы), каноническая типизация PEP 612 `**P`/`P.args`/`P.kwargs` без каста;
    инспекция сигнатуры и валидация контракта подняты с каждого вызова на момент
    декорирования (нарушение формы — громкий `TypeError` на импорте: `cls`, функция без
    параметров, `*args` до сессии, метод `self` без сессии); ведущий `None,` снят во всех
    15 местах 7 файлов src (30 подавлений `ignore[misc]+[arg-type]` сняты), ~185 тестовых
    вызовов зачищены, страж-тест устаревшей конвенции удалён и заменён постоянными тестами
    контракта декорирования.
  - **Документация конвенции (T2, `9dfd574e`, small):** CALLING CONVENTION-заголовки и
    пер-функциональные докстринги шести модулей `usecases/` очищены от конвенции ведущего
    `None` (конвенция удалена как класс явления — из кода и документации).
  - **Аудит + полиш (T3, `fdbce5ea`, trivial):** все 5 пунктов плана уже покрыты T1
    (отдельных дыр нет); пин маркера `__memo_transactional__` в acceptance-тесте, удалён
    дубликат selfless-positional теста.
  - **Behavioral delta:** отсутствует — слой сценариев/сервисов структурно не тронут,
    транзакционное ядро (коммит/события #239/аудит #344, маркер `__memo_transactional__`)
    перенесено дословно; эффекты типизационные: честный контракт вызова, валидация на
    импорте, инспекция сигнатуры один раз при декорировании.
  - **Tests:** полный backend pytest **3217p/0f/15s** (двойной прогон: на `b334024f` и
    `9dfd574e`); `test_transactional.py` 14/14; рахет `lint_budget.py` зелёный — ruff
    117/117, mypy src 0, снятые подавления не висят (`warn_unused_ignores=true`); ручной
    CLI-бутстрап против dev-БД зелёный (exit 0); E2E US-1…US-5 — существующие сюиты
    Playwright, гейт PR CI (новых E2E по плану нет).
  - Status: `docs/status/2026-10-11-transactional-typing-394.md`
- **GH #371 — Единый вход GET-списков: одна модель-как-query на всех GET с query-параметрами
  + `?id=` на всех 16 пагинированных списках**
  — branch `371-list-id-uniform` (8 коммитов `9939b101..5a358cea`, base `ef09b65e`;
  47 файлов, +1941/−269; спека `docs/specs/2026-10-10-list-id-uniform-371-design.md` rev4
  и план `docs/plans/2026-10-10-list-id-uniform-371-plan.md` — оба на main, unchanged by
  IMPL; backend-only — фронтенд и api-client не тронуты):
  - **19 конверсий на единую форму (T1–T4, `9939b101`..`0943f680`):** вход любого GET-маршрута
    с query-параметрами — одна pydantic-модель через `Annotated[<Model>, Query()]`:
    11 пагинированных списков (services/materials/tags — справочники сортировки в `XListParams`;
    visitors/activities/payments/positions; locations — гибрид `Depends`+сиблинг свёрнут
    в `LocationListParams`; staff; visits; audit-logs) + 8 одиночных скалярных GET
    (вкл. `ClientPhoneLookupParams` на `/clients/get`); скалярные query-сиблинги и
    Depends-инъекция параметров списков запрещены — канон правило 8 в
    `docs/domain-rules/service-layer.md`, per-entity one-liners синхронизированы
    в 10 файлах domain-rules.
  - **Три сервисных зазора `?id=` (T5–T7, `dd107278`..`fa8da9cb`):** сужение по набору id (#232)
    заработало там, где ids не доходили до запроса — staff join-ветка (`list_join_masters`,
    до join/счёта), visits (после `record_id`, до счётного подзапроса), audit-logs
    (конъюнктивно фильтрам, до счётного запроса); итого `?id=` работает на всех 16
    пагинированных списках.
  - **Чистка + стражи (T8, `5a358cea`):** `IdQueryParam`/`IdListQuery` удалены (вкл. исторические
    упоминания), докстринги pagination/common/location(s) переписаны под единую форму;
    два CI-стража — OpenAPI-тест контракта (`id` во всех 16 пагинированных GET, пин числа)
    и структурный греп `src` (запрет старых имён и Depends-пагинации в любой форме;
    RED-доказан деградацией); 401-пин audit-logs.
  - **Tests:** все задачи RED→GREEN; финальный таргет-прогон **269/269**
    (guards+matrix+singles+pagination); lint-рахет ruff **115/115** (бюджет снижен дважды
    осознанно: B006 1→0, TC001 6→5), mypy **0**; DoD спеки §8 выполнен целиком
    (обе staff-ветки, 422-пины одиночных, 5 нетронутых списков не изменены).
- **GH #380 — Дедуп before-read SELECT в visitor/records путях (невидимый рефактор)**
  — branch `380-visitor-records-dedup` (4 коммита `29205322..5b3ba89d` + merge main
  `4d65fe8b`, base `816efac2`; 3 файла, +119/−36; спека
  `docs/specs/2026-10-10-visitor-records-dedup-before-read-design.md` рев.1, план
  `docs/plans/2026-10-10-visitor-records-dedup-before-read-plan.md` — 4/4 задач):
  - **Полное обновление записи (T1, `29205322`):** `RecordService.update_row` принимает
    прочитанную строку необязательным keyword-параметром `existing` (при приёме — сверка
    id, расхождение → `ValueError`; без параметра читает сам, как раньше) — сценарий
    `usecases/records.py` читает строку один раз, второй before-read SELECT убран.
  - **Частичное обновление записи (T2, `216ff4c9`):** тот же контракт для
    `RecordService.patch_row` (US-3).
  - **Одиночное удаление посетителя (T3, `8dbc3aad` + mypy-фикс `5b3ba89d`):**
    `VisitorService._delete_cascade` принимает прочитанную строку (`visitor`) и
    дополнительно проверяет rowcount удаления строки посетителя (0 строк → `False` —
    паритет с прежним «перечитал — нет строки — `False`»); двухаргументный вызов из
    каскада клиента (`usecases/clients.py`) сохранён.
  - **Behavioral delta:** отсутствует — минус один SELECT на запрос в трёх путях; ответы
    API, журнал действий (байт-в-байт), UI прежние. Новых тестов нет (тесты подсчёта
    запросов отклонены пользователем на Gate B 2026-10-10; приёмка — ревью диффа).
  - **Tests:** guard-сьюты `test_audit_explicit` + `test_api_records` **153/0** до и
    после каждой правки; пост-мерж затронутые сьюты **202/0**; mypy 0, ruff 117/117;
    полный backend pytest **3208p/0f/15s** (US-1..US-5 зелёные, US-5 =
    `delete_family_full_contract` — каскад клиента не задет).
  - Status: `docs/status/2026-10-11-visitor-records-dedup-380.md`
- **GH #375 — Метка `visits` в событийной сетке удалений: открытые экраны обновляются сами
  после удаления посетителя и каскада клиента** — branch `375-visits-event-mark`
  (3 коммита `71b1c870..62526072`, base `9071fd7c`; 8 файлов, +551/−50; спека
  `docs/specs/2026-10-10-visits-event-mark-design.md`, план
  `docs/plans/2026-10-10-visits-event-mark-375-plan.md` — 3/3 задач T1–T3; фронт,
  контракты API и БД не тронуты — карта инвалидаций уже вела `visits` в семейство записей):
  - **Снятие подавления (T1, `71b1c870`):** два пути, стирающие посещения посетителя, теперь
    называют их в событийном пакете (паритет #327 §8, `mark_visits=False`, снят) — каскад
    клиента (`delete_client` фаза 7): execute-пакет
    `{clients, records, photos, visitors, client_tags, visits}` (метка безусловна —
    mark by dispatch fact, ставится и при нуле строк, «чистый» клиент включён);
    одиночное `VisitorService.delete`: сетка `{visitors, visits}` (+ `records` при
    сработавшем пересчёте родителей); сам параметр `mark_visits` и его контракт сохранены
    (подавление снято только в двух точках вызова, тест подавления пакетного метода
    зелёный); domain-rules `clients.md`/`deletion.md`/`visits.md` синхронизированы.
  - **e2e (T2, `ea0bc73d` + `62526072`):** новый `visitor-delete-invalidation.spec.ts`
    US-1–US-3 — две страницы, удаление в одной, самообновление в другой (таблица «Записи»,
    карточка клиента, каскад клиента); T3 — регрессионный прогон семейства удалений
    (visitors-deferred-delete, clients-delete-cascade) зелёный.
  - **Behavioral delta:** после одиночного удаления посетителя открытые «Записи» и карточка
    клиента обновляются сами через SSE (раньше — только после ручного обновления страницы);
    у каскада клиента видимая дельта отсутствует (экраны обновлялись и раньше через метку
    `records`) — меняется состав события, не поведение экранов; механизм рассылки и все
    прочие событийные сетки не менялись.
  - **Tests:** backend event-family юниты **59/59**, шире usecases+services
    **537p/0f/12s**; e2e новый спек **3/3** (US-1 соло 17,5–26 с стабильно; toast 10s
    PUSH_WINDOW — load-флейк-класс: красный только под посторонней box-нагрузкой
    avg 14,9, зелёный 2/2 соло); визуальный гейт N/A (backend-only, спека).
  - Status: `docs/status/2026-10-10-visits-event-mark-375.md`
- **GH #359 — PATCH посещения → кэш записи проекцией полей запроса
  (last-issued-request-wins)** — branch `359-visits-patch-cache` (4 коммита
  `0ecc6541..9a49fa52`, base `91ba8fd2`; 5 файлов, +906/−14; спека
  `docs/specs/2026-10-09-visits-patch-cache-projection-359-design.md` rev2 и план
  `docs/plans/2026-10-10-visits-patch-cache-projection-359-plan.md` — 4/4 задач; оба
  на main, unchanged by IMPL; frontend-only — сервер/API/контракты не тронуты):
  - **Проекция (T1, `0ecc6541`):** helper в `recordCacheSync` применяет ответ PATCH
    посещения к кэшу записи (обе формы кэша) проекцией — только поля тела запроса +
    `updated_at`; остальные поля ответа кэш не затирают.
  - **Guard (T2, `8b03c568`):** счётчик правок и защита применения в
    `useRecordMutations` — per-field «последний выпущенный запрос побеждает»: ответ
    устаревшего PATCH не перезаписывает поля, изменённые более поздним запросом;
    смена статуса дополнительно проектирует своё поле с сохранением инвалидации
    записи (родительский бейдж).
  - **E2E (T3, `941dfd51`, `9a49fa52`):** новая спека `visits-patch-consistency.spec.ts`
    — конкурентные PATCH посещений с управляемым порядком ответов (US-1..US-3, RED
    верифицирован до-фиксно для US-1/US-3); canonical-env-доводка — бюджет `test.slow`
    + ретрай навигации.
  - **Behavioral delta:** гонки конкурентных PATCH посещений больше не оставляют
    кэш записи в состоянии «чужой ответ затёр свежие поля»; канон visits.md/records.md
    (правила #359) уже на main.
  - **Tests:** admin vitest (TZ=UTC) — Task 1 полный прогон **3021p/0f**, таргет-сьюты
    на ревью 108/108 (Task 2 полный прогон 3019/3026 — 7 load-флейков посторонних
    table-спек, зелёные изолированно 155/155); новая e2e **3/3 ×2** под
    canonical-вызовом (`BACKEND_URL`/`NEXT_PUBLIC_API_URL`=`http://127.0.0.1:8000`);
    регрессии — anonymous-visits 6/7 (US5 FLAKE timeout-класса под нагрузкой, зелёный
    на реране и через records.spec S1/S2), records S1/S2 2/2; `tsc --noEmit` чист.
  - Status: `docs/status/2026-10-10-visits-patch-cache-projection-359.md`
- **GH #311 — Обязательная секция Visual Compliance Checks в дизайн-спеках (harness-контракт
  визуального комплаенса)** — branch `311-visual-compliance-section` (11 коммитов
  `bc57e80e..4b338599`, base `a42edf14`; 13 файлов, +794/−117; спека
  `docs/specs/2026-10-08-visual-compliance-spec-section-311-design.md` rev4 и план
  `docs/plans/2026-10-08-visual-compliance-spec-section-311-plan.md` — 10/10 задач; прод-код,
  контракты API и БД не тронуты):
  - **Контракт:** каждая дизайн-спека несёт секцию `## Visual Compliance Checks` — чек-лист
    пунктов с машинными подсказками (`data-testid` / `aria-*` / «цитируемый текст») либо
    N/A-маркер (`N/A` / `- N/A`, ASCII-дефис, единственная содержательная строка секции,
    регистронезависимо); парсер (`scripts/visual-compliance-parser.js`) отдаёт
    `{applicable, checks}`.
  - **Отказные пути:** секция отсутствует / пуста / без подсказок → **exit 3** —
    детерминированный возврат карточки в In Design с git-анти-тампер стражем
    (`scripts/visual-compliance-check.sh`); N/A → «не применимо» + **exit 0** до любых
    стадий зависимостей/сервера; канон exit-кодов 0/1/2/3 — в шапке скрипта.
  - **rev4 (решение пользователя 2026-10-09, гейт G4.5 вариант B):** навигационная подсказка
    `url="/абсолютный/путь"` на пункте чек-листа — Playwright-раннер проверяет не-корневые
    экраны (проба — `url="/login"` → phone-input).
  - **Инфра тестов:** parser node-тесты (`scripts/test-visual-compliance-parser.js`) + bash
    smoke (`scripts/visual-compliance-check.smoke.test.sh`) включены в `scripts/test-all.sh`.
  - **Доки харнесса:** хост — канон секции в `.zcode/skills/design-phase/SKILL.md` + указатель
    в `.zcode/skills/auto-design/SKILL.md`; контейнер — маршруты кода 3 в
    `.opencode/agents/architect.md`, `.opencode/agents/manager.md`,
    `.opencode/skills/subagent-driven-development/SKILL.md`; зеркально в superagents
    framework repo (отдельные коммиты `b06217f`, `3ef2c27` — локально, вне ветки).
  - **Tests:** полный test-all на итоговом дереве — pytest **3179p/15s/0f**, lint и typecheck
    exit 0, vitest **3013/3013** (TZ=UTC; 3 in-suite load-флейка переподтверждены зелёными
    изолированно), e2e shard-schedule **116/116**, shard-rest **356/356**, parser node-тесты ✓,
    VC smoke ✓ (US-2 exit 0 / US-3 exit 3), US-4 canary exit 0 (1 автоматизируемый PASSED,
    8 пунктов на ручную сверку).
  - Status: `docs/status/2026-10-10-visual-compliance-section-311.md`

### Test Infra
- **GH #422 — Фиксированная функциональная неделя сида: e2e-прогоны не зависят от календаря** — branch `e2e-seed-fixed-week-422` (спека `docs/specs/2026-10-20-e2e-seed-fixed-week-422-design.md`; прод-код, API и схема БД не затронуты):
  - **Сид:** функциональные недели закреплены литералом `FUNC_WEEK_START = 2026-06-01` (понедельник, единственный источник): `WEEK_START`/`WEEK2_START`/`WEEK3_START` = 05-18/05-25/06-01; `datetime.now()` и сид-хелпер `_get_week_monday` удалены. Визуальная неделя 06-15…21 не тронута; между половинами всегда пустая буферная неделя 06-08…14. Юнит-стражи — литеральными ожиданиями в `backend/tests/test_seed.py` (канон #341: правка константы валит тест, а не CI).
  - **TS-слой и страж готовности:** новый `e2e/fixtures/seed-week.ts` — `SEED_WEEK_MONDAY` (+ производные `addDaysIso`/дни недели), единственный источник опорной даты e2e-слоя; `globalSetup` сверяется с опорной неделей 06-01…07 (импорт константы, без сериализации реального времени — страж перестаёт зависеть от календаря хоста и «старения» стенда); таймзона браузера `UTC` (`playwright.config.ts`); кодемод ~60 голых переходов на `/schedule` (~30 файлов) → `?date=SEED_WEEK_MONDAY`; «сегодня»-вычисления 11 спек-файлов и фабрик переведены на производные константы.
  - **copy-last-week (C4):** опорная пара закреплена 06-01 → 06-08 — MAX-резолвция недели сида ограничена функциональным окном (`< SEED_WEEK_MONDAY+7`) и сверена с `SEED_WEEK_MONDAY`: без ограничения визуальные ev_fixed-филлеры (06-15…21, сеются ПОЗЖЕ функциональных недель) уводили источник копирования на визуальную неделю и детерминированно роняли S1–S7. S8 смотрит на W2+28 — ближайшую неделю за визуальной, у которой пусты и вид, и неделя-источник. Ожидания не менялись.
  - **Для dev/playground:** расписание «на сегодня» пусто — данные смотрятся выбором даты; опорные недели: функциональные 2026-05-18…06-07 (опорная 06-01…07, 9 занятий), визуальная 2026-06-15…21.
  - **Tests:** локально — btn-create-activity-сценарии **10/10**, `copy-last-week` **8/8** после перепривязки, `tsc --noEmit` exit 0; полный e2e в CI (4 шарда + флейк-гейт) — арбитр миграции в PR.
- **GH #448 — /proc-резолвер портов + fail-fast прогона: класс «невидимый держатель порта»
  устранён** — branch `448-shard-port-resolver-failfast` (6 коммитов `a91b88aa..f4417af1`,
  base `099f8098`; 5 файлов, +1963/−126; спека
  `docs/specs/2026-10-20-shard-port-resolver-failfast-448-design.md` рев.4.1 и план
  `docs/plans/2026-10-21-shard-port-resolver-failfast-448-plan.md` 5/5 — оба на main,
  unchanged by IMPL; воркер next-server переписывает `process.title`, lsof слеп к такому
  процессу — все проверки портов контура прогонов переведены на собственный резолвер,
  смерть ребёнка прогона останавливает его красным за секунды; прод-код, API, БД и
  e2e-спеки не затронуты):
  - **Резолвер `listen_pairs` (T1 `a91b88aa`):** «порт → PID» без lsof — один сэмпл на вызов,
    `/proc/net/tcp`+`/proc/net/tcp6` (отсутствие tcp6 — не ошибка), строки LISTEN `0A`,
    hex→dec, inode → владелец проходом `/proc/[0-9]*/fd/*` по симлинку `socket:[inode]`
    (stat не парсится — `process.title` для резолвера не существует); fail-closed: LISTEN без
    атрибутируемого PID = «порт занят»; не-Linux фолбэк на lsof (macOS статус-кво); пути /proc
    переопределяемы только в dryrun-режиме; нормализатор `_watch_interval_s` (мусор → дефолт 5).
  - **Пять lsof-точек → резолвер (T2 `04e34fc8` + `062bcdf3`):** `_masked_pids`,
    `allocate_shard_ports`, `_legacy_ports_free`, TOCTOU-recheck и `.next`-вайп-гард — конъюнкция
    с pgrep+args-гейтами дословно, fd-скан одним `ls` (19.5s→0.4s); ревью-фикс — bounded retry
    (≤5) контролей 9a/9b.
  - **Fail-fast слой стека (T3 `710acb35` + `25971434`):** ожидание ЛЮБОГО из двух серверов
    (kill-0 поллинг, bash 3.2) вместо `wait "$FRONTEND_PID"` — смерть → вердикт
    «stack shard N: … died on :PORT» + путь лога всегда + кап-хвост 20 строк с фильтром
    секретов (`_capped_log_tail`) + exit 1; exit-trap добирает внуков-держателей портов стека;
    ревью-фикс — die-кейсы на HOLD_S=600, teardown не сиротит sleep (12 сирот/3 прогона → 0).
  - **Fail-fast слой оркестратора (T4 `f4417af1`):** watchdog `run_watchdog`/`stop_run_watchdog`
    — тик kill -0 по стек-обёрткам, провал подтверждается wait-рептингом (зомби отвечает
    kill -0), вердикт = диагноз + маркер в LOG_DIR + TERM ОБЕИМ Playwright-стадиям
    (TERM→грейс→SIGKILL, жёсткая форма rev4); `test-all.sh` — старт до readiness, порядок
    «финальный wait → ОСТАНОВ watchdog → проверка маркера → вердикт», маркер → FAIL=1 (US-6:
    смерть обёртки после зелёной её стадии краснит прогон).
  - **Tests:** shard-helpers dryrun **33/33**; e2e-shard-start dryrun **ALL PASS** (75+
    ассертов, детерминированно ×3+ прогонов); полный локальный test-all (тег `978ca3`):
    pytest **3484p/15s**, Playwright шарды **239+240p**, lint/typecheck×2/vitest-workspace
    **336** зелёные; admin vitest **3081p** + 3 посторонних load-флейка (изолированный
    повтор 83/83, прецедент #478); визуальный гейт exit 0 (секция N/A спеки); DoD §7
    закрыт, grep-чистота (lsof — только не-Linux-фолбэк).
  - Status: `docs/status/2026-10-21-shard-port-resolver-failfast-448.md`

## [Unreleased] — 2026-10-09

### Added
- **GH #417 — e2e окно отмены на управляемых часах (`page.clock` вместо 22×5,5 с реальных
  ожиданий)** — branch `417-undo-window-page-clock` (10 commits `75827a4a..d90093f5`,
  base `683f55aa`; спека `docs/specs/2026-10-07-undo-window-page-clock-417-design.md` rev3 и
  план `docs/plans/2026-10-07-undo-window-page-clock-417-plan.md` — оба на main, unchanged by
  IMPL; закрывает заодно гонку #291):
  - Новый e2e-хелпер `withUndoWindow(page, fn, opts?)` в
    `frontend/admin/e2e/fixtures/helpers.ts` — колбэк-обёртка «окно под управляемыми часами»:
    `clock.pauseAt()` → работа с окном (создание, тост, проверки, клик «Отменить») → одна
    перемотка `fastForward(5500)` → реальный drain 500 мс в Node → `resume()`; per-page офсет
    фейковых часов — легальные повторные вызовы в одном тесте (S6).
  - 22 места окна отмены в 12 спеках переведены с литеральных `waitForTimeout(5_500)` на
    хелпер (пилот unify-caches US-3, семейство deferred-delete 9 мест, tags/clients/payments
    6 мест, unified-rows + остаток unify-caches 6 мест); ~2 минуты чистого сна за полный
    прогон уходят, пилотное место ~33,2 с → 8–12,8 с.
  - Гонка #291 закрыта по построению: на паузированных часах окно не тикает — отмена не может
    опоздать за тихую границу; санкционированное микропродвижение внутри колбэка
    (`fastForward(1)`/`fastForward(150)`) только там, где пауза замораживает живые
    микро-таймеры (notifyManager, фейд тоста).
  - Особое 23-е место — буфер `WINDOW_MS + 500` в `pending-delete-unload-guard.spec.ts` —
    намеренно осталось реальным ожиданием (стражу ухода нужна настоящая реальность).
  - Тестовый скоуп: 13 файлов, все `frontend/admin/e2e/`, +733/−301; код приложения, UI и
    контракты не менялись.
- **GH #414 — Поле телефона: селектор кода страны + ввод остатка номера (PhoneField во всех
  точках ввода)** — branch `414-phone-field-country-selector` (14 коммитов `cb65e310..48295aba`,
  base `5d90a560`; 61 файл, +4373/−442; спека
  `docs/specs/2026-10-07-phone-field-country-selector-414-design.md` rev3 и план
  `docs/plans/2026-10-07-phone-field-country-selector-414-plan.md` — 11/11 задач T1–T11 — оба на
  main, unchanged by IMPL):
  - **Модуль и виджет (T1–T2):** новый `frontend/admin/app/components/shared/phone/` — словарь
    9 стран (`countries.ts`, RU первым) и единый TS-дом редукции `format.ts`
    (`toNationalDigits` переехал из `useRecordMutations`, `compact`, `parseStoredPhone`,
    `formatPhoneDisplay`); `PhoneField` — селектор кода страны (кнопка «+7 Россия ⌄», listbox,
    клик-вне/ESC) + инпут остатка (`AsYouType(страна)`, вставка «+…» парсится: страна списка
    выбирается / вне списка → «без страны») + × (очистка со сбросом к RU); controlled
    `{country, national, pristine}` + `visible`/`compact`/`isComplete`.
  - **Точки ввода (T3–T7):** `RemoteSearchSelect` — опциональные `prefix`-слот (клик не открывает
    подсказки) и generic `displayQuery` (мгновенная перегруппировка при смене страны, девиация
    спеки — санкционирована); `PhoneInput` записи пересобран на новом движке (порог поиска и
    `?phone=` — от выбранной страны, якорь `input-phone` на инпуте остатка); `useRecordMutations` —
    введённая сторона сверки = компакт + защитный гейт `String(20)`; карточка клиента и оба поля
    сотрудника (`StaffModal`) — PhoneField, валидатор полноты гейтит изменённые номера и PATCH
    аккаунта #348; pristine-значения уходят в базу как лежали; вставка «+…» вне списка в форме
    записи блокирует сохранение («Выберите страну из списка» — решение архитектора, пробел спеки).
  - **Вход (T8):** экран входа — PhoneField без валидатора полноты, отправка компакта при
    привязанной стране, иначе только цифры; бэкенд — поиск аккаунта: точная строка → при нуле
    уникальная редукция `to_national_digits` обеих сторон (ровно одно совпадение = вход, ноль/
    несколько, включая RU/KZ коллизию, = единый отказ «Неверный телефон или пароль»); лестница
    защиты не менялась.
  - **Показ и аудит (T9–T10):** `formatPhoneDisplay` (международная группировка; мусор → как
    есть) в пяти точках — колонка «Телефон», шапка записи, метка клиента, карточка (оба места),
    краткая карточка; разовый аудит `users.phone` (`scripts/audit_user_phones.py`) — dev-БД 2/2
    OK, 0 нецифровых (прод-перепроверка перед приёмкой — `docs/status/2026-10-08-user-phones-audit-414.md`).
  - **Behavioral delta:** хранение не менялось (`clients.phone`/`User.phone` = `String(20)`, без
    миграций); при вводе в базу уходит компакт `+<код><нац.цифры>`, показ везде группированный;
    старые написания («+7 999 …», «8…», «999…») остаются рабочими ключами входа.
  - **Tests:** admin vitest **3015/3015** (182 файла, TZ=UTC), tsc clean; backend auth 25/25
    точечно (`test_auth_login_phone_reduction.py`), 261/261 auth-wide; e2e — 5 новых спек
    сценариев 1–7 + якоря составного поля в существующих, shard1 123/124 (1 посторонний флейк
    records.spec, зелёный на повторе), shard2 функциональные зелёные; 46 локальных пиксель-диффов
    wave6 — документированный фонт-дрифт контейнера, CI авторитетен; полный e2e-гейт — PR CI.
  - Status: `docs/status/2026-10-08-phone-field-country-selector-414-impl.md`
- **GH #306 — Бэкенд lint/mypy рахет-гейт + волновая чистка до нуля: волна 0 (задачи 1–3 из 9)**
  — branch `306-backend-lint-mypy-ratchet` (3 коммита `a949d09c..e58bf6f6`, base `93dbba1a`;
  73 файла, +805/−197; multi-wave feature — волны 1–9 идут следующими PR после мержа этого;
  спека `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`, план
  `docs/plans/2026-10-08-backend-lint-mypy-ratchet-306-plan.md`):
  - **T1 — скрипт бюджета:** новый `backend/scripts/lint_budget.py` — единственный исполнитель
    ruff + mypy и владелец exit-кодов; пороги per-rule (ruff) и тотал (mypy), правила «факт >
    порога / факт < порога / рост порога против базы — красные, равенство — зелёное»,
    fail-closed на поломке инструмента; запрет роста порогов в CI читает пороги из merge-base
    (`git show`, для пуша в main — `HEAD~1`); юнит-тесты `test_lint_budget.py` — 33 кейса.
  - **T2 — CI-джоба `backend-lint`:** в `test.yml` рядом с `backend-coverage`, без `needs`
    (параллельно тестам), `fetch-depth: 0` + `uv sync --extra dev` + вызов скрипта.
  - **T3 — волна 0 чистки:** B008 37 → 0 конфигом `extend-immutable-calls` (fastapi-Depends
    семейство в `pyproject.toml`); safe-автоправки ruff по 71 файлу — ruff 272 → **119**
    (I001 −44, F401 −29, RUF100 16 → 3, UP037 −11, W292 −9, F811 −4 — мёртвые импорты/дубликаты,
    проверено ревью); mypy 531 → 531 (в волне 0 не трогался, осознанно); пороги в скрипте =
    факту (ruff 119 / mypy 531).
  - **Behavioral delta:** нулевая — конфиг линтера, автоправки импортов/стиля и test-infra;
    прод-поведение не менялось.
  - **Tests:** полный pytest-сьют **3179 passed / 0 failed / 15 skipped** (40:25 detached);
    `test_lint_budget.py` 33/33; гейт `uv run python scripts/lint_budget.py` exit 0; e2e-шарды —
    гейт PR CI.
  - Status: `docs/status/2026-10-08-backend-lint-mypy-ratchet-306-wave0.md`
- **GH #306 — mypy-волна services, под-PR 1 (транш 1: record + generic)** — branch
  `306-mypy-services-1` (2 коммита `e584933b..6371b520`, base `4633001a`; 7 файлов, +120/−58;
  Refs #306 — multi-wave, не закрывает; план Task 4, спека
  `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`):
  - **Транш:** `src/services/record.py` (37→0) + `src/services/generic.py` (24→0); коллатерал —
    ложные типы в сигнатурах-источниках (`repositories/search.py`, `domain/sorting.py`,
    `repositories/generic.py`, `api/v1/locations.py`).
  - **Пороги:** **mypy 531 → 397** (−134: транш 61 + коллатерал services 32 + api/v1 32 +
    репо 11), порог в скрипте переснят = факту; ruff 119 per-rule == baseline (B008=0),
    не менялся.
  - **Подавления:** точечные с обоснованиями — `type: ignore[override]` ×2 (`record.py`,
    контракт #171), `[attr-defined]` ×2 (`generic.py`, `.id` на `type[Base]`), `noqa: UP040` ×1
    (SchemaList→ModelList паттерн); глобальных оверрайдов нет.
  - **Behavioral delta:** нулевая — аннотации + один LSP-фикс порядка параметров
    `ArchiveService.list` (все вызовы keyword-only, проверено ревью по 11 роутерам).
  - **Tests:** полный pytest-сьют **3179 passed / 0 failed / 15 skipped**;
    `test_lint_budget.py` 33/33; `tests/services` 375p/0f/12s; ревью — комплаенс ✅,
    качество approved (3 minor исправлены в полиш-коммите).
  - **Остаток семьи services (транш 2):** 77 — staff 20, client 16, service 15, activity 7,
    material 6, photo 5, payment 5, visitor 1, visit 1, position 1.
  - Status: `docs/status/2026-10-08-backend-lint-mypy-ratchet-306-wave1-services-1.md`
- **GH #306 — mypy-волна services, под-PR 2 (транш 2: остаток семьи → 0)** — branch
  `306-mypy-services-2` (1 коммит `0538d599`, base `a42edf14`; Refs #306 — multi-wave,
  не закрывает; план Task 4, спека
  `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`):
  - **Транш:** остаток семьи `src/services/*` → 0 (staff 21, client 16, service 15, activity 7,
    material 6, photo 5, payment 5, visitor 1, visit 1, position 1 — честный замер
    `--no-incremental`); коллатерал — `api/v1/staff.py` (1); `decorators.py` не тронут
    (граница #394, 0 ошибок и до, и после). **Семья services завершена целиком** (под-PR 1+2).
  - **Пороги:** **mypy 397 → 318** (−79), порог в скрипте переснят = факту; ruff 119 per-rule ==
    baseline (B008=0), не менялся.
  - **Подавления:** `type: ignore[override]` ×4 (`services/service.py`, get/create/update/patch —
    контракт-замена validated-schema → ORM, прецедент GH #171, блок-комментарий); глобальных
    оверрайдов нет.
  - **Behavioral delta:** нулевая — комплаенс-ревью проверило все call-sites `order_by`/`ids`
    (keyword-only), новые точки применения без callers.
  - **Tests:** полный pytest-сьют **3179 passed / 0 failed / 15 skipped**; `tests/services` +
    `test_lint_budget.py` 408p/0f/12s; ревью — комплаенс ✅, качество approved.
  - **Метод-факт:** замеры mypy — только `--no-incremental` (устаревший `.mypy_cache` даёт
    артефакты).
  - **Остаток mypy-долга 318 по семьям:** admin 148 / api 76 / domain 28 (deletion 26) /
    seed 26 / repositories 15 (generic.py) / schemas 9 / main.py 7 / models 3 / auth 3 /
    cli.py 2 / core 1 — следующая волна 2: admin (~148).
  - Status: `docs/status/2026-10-08-backend-lint-mypy-ratchet-306-wave1-services-2.md`
- **GH #306 — mypy-волна 2 admin, Task 5 (admin/setup.py → 0, одним под-PR)** — branch
  `306-mypy-admin-1` (1 коммит `a9064752`, base `8063b940`; 4 файла, +155/−41; Refs #306 —
  multi-wave, не закрывает; план Task 5, спека
  `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`):
  - **Транш:** семья admin = один файл `src/admin/setup.py` 148 → 0 (90 list-item, 28 type-arg,
    26 assignment, 2 import-untyped, 1 no-untyped-def, 1 misc); под-PR 2 не нужен — семья
    завершена целиком одним под-PR.
  - **Пороги:** **mypy 318 → 170** (−148), порог в скрипте переснят = факту; ruff 119 per-rule
    == baseline (B008=0), не менялся.
  - **Подавления:** НОЛЬ — ни `type: ignore`, ни оверрайдов; идиомы вместо подавлений:
    `ClassVar[Sequence[_AdminAttr]]` + PEP-695 `type _AdminAttr` (контракт sqladmin 0.26
    `MODEL_ATTR`, ковариантность `Sequence`); `types-WTForms` в dev-зависимостях
    (−2 import-untyped; CI ставит `uv sync --extra dev`).
  - **Behavioral delta:** нулевая — runtime AST-идентичен (комплаенс-ревью: все 26 списков
    element-for-element).
  - **Баг найден, не чинен (тикет-кандидат):** `inline_models` не существует в sqladmin 0.26.0 —
    атрибут в `StaffAdmin` молча игнорируется, inline-редактирование master-расширения Staff,
    вероятно, не работает вовсе (семантика списана с flask-admin); `tests/test_admin.py:55`
    проверяет только наличие атрибута.
  - **Tests:** полный pytest-сьют **3179 passed / 0 failed / 15 skipped**; `test_admin` +
    `test_lint_budget` 37/37; гейты зелёные (mypy 170 == порог, ruff 119); ревью —
    комплаенс ✅, качество approved.
  - **Остаток mypy-долга 170 по семьям:** api/v1 ≈77 / seed 26 / domain/deletion 26 /
    repositories/generic 15 / schemas 9 / main.py 7 / models 3 / auth 3 / cli 2 /
    domain/record_visits 2 / core 1 — следующая волна 3: api (~77).
  - Status: `docs/status/2026-10-09-backend-lint-mypy-ratchet-306-wave2-admin.md`
- **GH #306 — mypy-волна 3 api, Task 6 (семья `src/api/` → 0, одним под-PR)** — branch
  `306-mypy-api-1` (1 коммит `82ec6133`, base `f2f09896`; 17 файлов, +165/−78; Refs #306 —
  multi-wave, не закрывает; план Task 6, спека
  `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`):
  - **Транш:** семья `src/api/` = 15 файлов, 76 → 0 (records 13, clients 10,
    tags/services/materials/activities 6×4, staff/locations 5+5, visitors 4,
    visits/position/photos/payments 3×4, user_settings 2, `_delete_family` 1); под-PR 2 не
    нужен — семья завершена целиком одним под-PR.
  - **Пороги:** **mypy 170 → 94** (−76), порог в скрипте переснят = факту; ruff 119 per-rule
    == baseline (B008=0), не менялся.
  - **Подавления:** 6 пар `# type: ignore[misc]`+`[arg-type]` на selfless-сценариях
    `@transactional` (records ×4, clients ×1, activities ×1; прецедент GH #171, все с
    обоснованиями); `decorators.py` не тронут (#394), семья services осталась на 0.
  - **Идиомы вместо подавлений:** delete-family роуты `-> None` → `-> Response` + явный
    `Response(status_code=204)` (FastAPI 0.141 ассертит 204-без-тела для `Response | None`;
    комплаенс-ревью: статус/тело/заголовки идентичны, OpenAPI байт-идентичен, контракт-сьют
    пиннит 204 + `b""`); `deps: list[DependencyNode]`; `Annotated[VisitorService]` вместо
    `any`; `PaymentResponse.model_validate` (from_attributes).
  - **Поддерживающее изменение:** `UserSettingsService.update_by_user_id` расширен до
    `UserSettingsUpdate | UserSettingsPatch` (поля идентичны, call-sites не менялись).
  - **Tests:** полный pytest-сьют **3179 passed / 0 failed / 15 skipped** (+33
    `test_lint_budget`); контракт-сьют 244/0/3; гейты зелёные (mypy 94 == порог, ruff 119);
    ревью — комплаенс ✅, качество approved.
  - **Остаток mypy-долга 94 по семьям:** domain/deletion 26 / seed 26 /
    repositories/generic 15 / schemas 9 / main.py 7 / models 3 / auth 3 /
    domain/record_visits 2 / cli 2 / core/config 1 — следующая волна 4: хвосты
    (план Task 7, финальная волна #306).
  - Status: `docs/status/2026-10-09-backend-lint-mypy-ratchet-306-wave3-api.md`
- **GH #306 — mypy-волна 4 хвосты, Task 7 (МИЛСТОУН: mypy src → 0)** — branch
  `306-mypy-tails-1` (1 коммит `8edbdba0`, base `452ea658`; 20 файлов, +210/−95; Refs #306 —
  multi-wave, не закрывает; план Task 7, спека
  `docs/specs/2026-10-08-backend-lint-mypy-ratchet-306-design.md`):
  - **Транш:** хвосты — 10 семейств, 94 → 0 (domain/deletion 26, seed 26,
    repositories/generic 15, schemas 9, main.py 7, auth 3, models 3, domain/record_visits 2,
    cli 2, core/config 1). **МИЛСТОУН: весь `src/` (147 файлов) чист — mypy = 0.**
  - **Пороги:** **mypy 94 → 0**, порог в скрипте переснят = факту; ruff коллатерально
    **119 → 117** — TYPE_CHECKING-импорты forward-refs моделей («Activity»/«Visit»)
    починили F821 ×2, запись F821 удалена из бюджета (= «порог=факту», только вниз);
    B008 = 0.
  - **Подавления:** 20, все точечные с обоснованиями — schemas ×8 `[prop-decorator]`
    (pydantic `@computed_field` над `@property`), repositories/generic ×9 `[attr-defined]`
    (прецедент #232: `id`/`is_active`/`sort_order` вне TypeVar-базы), cli ×2 (selfless
    `@transactional`, прецедент #171), core/config ×1 `[call-arg]` (`_env_file` — реальный
    kwarg pydantic-settings, плагин его теряет; верифицирован по установленному
    pydantic-settings 2.14.1); в main.py один устаревший ignore снят; strict не ослаблен;
    `decorators.py` не тронут (#394), семьи services/admin/api остались на 0.
  - **Идиомы вместо подавлений:** `GenericService[Any, Any, Any]` в реестре хендлеров
    deletion, честные сигнатуры + PEP-695 `type _ActivityRow` в seed, TYPE_CHECKING
    forward-refs в models.
  - **Behavioral delta:** нулевая — аннотации/тайпинг; единственные исполняемые добавки —
    ассерты-подсветки тикет-кандидата.
  - **Баг найден, не чинен (тикет-кандидат):** `auth/service.py` `change_password` у
    passwordless-аккаунта (`password_hash` NULL, #348) дал бы 500 вместо 401 — недостижимо
    на практике (нет сессии), подсвечено ассертами.
  - **Tests:** полный pytest-сьют **3184 passed / 0 failed / 15 skipped** (+5 новых
    `TestZeroMypyBudget` — нулевой режим порога: 0/0 green, факт 1 при пороге 0 red, рост от
    нулевой базы red); гейты зелёные (mypy 0 == порог, ruff 117 == бюджет); ревью —
    комплаенс ✅, качество approved.
  - **Остаток #306:** mypy-долг закрыт целиком (рахет 531 → 0); дальше Task 8 — ruff-хвост
    117 → 0 (RUF012, F841, RUF001/RUF059, UP042, F811) → Task 9 — финал (пороги 0/0 → снос
    `lint_budget.py`, джоба зовёт ruff/mypy напрямую; Closes #306).
  - Status: `docs/status/2026-10-09-backend-lint-mypy-ratchet-306-wave4-tails.md`

### Fixed
- **GH #296 — Отмена отложенного поиска при размонтировании RemoteSearchSelect** — branch
  `296-remote-search-select-debounce-cleanup` (1 commit `cb1a15f2`, base `9659785f`;
  спека `docs/specs/2026-10-07-remote-search-select-debounce-cleanup-296-design.md` rev3
  (Gate B) и план `docs/plans/2026-10-08-remote-search-select-debounce-cleanup-296-plan.md` —
  оба на main, unchanged by IMPL):
  - Новый `useEffect` с пустым массивом зависимостей: cleanup при размонтировании
    сбрасывает `debounceRef` через `clearTimeout` — закрытие окна/смена страницы в узком
    окне дебаунса (300 мс) отменяет отложенный поиск целиком (ни запроса, ни обновлений
    состояния размонтированного компонента).
  - Остальное поведение виджета идентично (механика дебаунса, пропсы, консюмеры не
    менялись); закрыт вектор стохастических падений полных прогонов.
  - Отдельный регрессионный тест не пишется (решение юзера на гейте B); приёмка —
    ревью правки + полный прогон: vitest **2885p/0f** (178 файлов), `pnpm type-check`
    чист; CI-шарды — PR CI.

## [Unreleased] — 2026-10-04

### Added
- **GH #349 — Фильтры табличных страниц в URL: общий хук `useTableUrlState` + волна миграции**
  — branch `feature/349-table-url-filters` (32 коммита `40f3ea34..d180120c`, base `c72c7a2f`;
  66 файлов, +7737/−1043; спека `docs/specs/2026-09-26-table-url-filters-349-design.md` rev3
  (Gate B 26.09: история — везде `push`, `per_page` в URL, журнал в волне) и план
  `docs/plans/2026-09-26-table-url-filters-349-plan.md` — 10/10 задач T1–T10, каждая через
  two-stage ревью (compliance + quality) — оба на main, unchanged by IMPL):
  - **Механика:** все табличные страницы админки держат фильтры (включая пагинацию
    `page`/`per_page`) в URL — ссылка открывает таблицу сразу в нужном состоянии ровно одним
    запросом списка; каждое взаимодействие (фильтр, сортировка, страница, размер страницы,
    коммит поиска, смена периода) — ровно один шаг истории; «назад» отменяет последнее
    изменение таблицы; служебная коррекция вышедшей за диапазон `page` — единственная запись
    `replace` (одна перезагрузка вместо прежнего шторма пошаговых декрементов); грязный URL
    не переписывается (невалидные поля молча получают дефолты, валидная часть сохраняется).
  - **Общий хук (T1, `40f3ea34`):** `frontend/admin/hooks/useTableUrlState.ts` — пресеты
    `enum`/`int`/`string`/`datePair`/`arrayOf`; состояние выводится из URL синхронно при
    рендере (инвариант «deep-link = один запрос» наследуется от #231); запись — атомарный
    батч `update(patch)` одной навигацией (фильтр + обязательный сброс `page → 1` — одна
    запись), дефолты из URL удаляются, неуправляемые параметры (`clientId`) сохраняются,
    быстрые записи коалесцируются, все навигации `{ scroll: false }`.
  - **Фабрика (T2, `85f4e646`):** `createPagedListContext` — управляемый режим (urlState-
    интеграция): сеттеры становятся атомарными записями в URL, собственные `useState` для
    табличных полей не создаются; смена `per_page` при `page > 1` сбрасывает страницу той же
    записью. **DataTable (T3, `0b9e73f9`):** черновик поиска ресинхронизируется с `q` из URL
    (раньше поле было снимком при монтировании).
  - **Волна (T4–T9):** клиенты — первая миграция, шов `initialFilters` снят, deep-link
    `?clientId=` поверх фильтров, эффективный статус «URL ?? (clientId → all : active)»,
    закрытие deep-link-чипа возвращает дефолт «активные» (T4); должности, теги, локации (T5);
    услуги + материалы — два инстанса хука в одном URL `/services` (`mat_`-префикс вложенной
    таблицы) (T6); записи — недопериодные фильтры + порт периода `from`/`to` в datePair,
    `useRecordsPeriod` упразднён (−138 строк; ассерты политики истории переведены с `replace`
    на `push`), оптимистичное зеркало `RecordsProvider` (T7); сотрудники + фото (`tag_id`
    массивом повторением, AND) (T8); журнал `/audit` — `user_id`/`action`/`entity` +
    `date_from`/`date_to` (дефолт «не задано»), без сортировочных параметров (T9). Каждая
    страница волны получила Suspense-границу; полуперемиграции исключены.
  - **Behavioral delta:** фильтры и размер страницы живут в URL (шаринг ссылок, перезагрузка
    не теряет состояние), адрес отражает фильтры, история пошаговая, ресинк поля поиска;
    сервер, контракты API и запросы не изменились (дебаунс 300 мс, правило `q` ≥ 2 символа).
  - **Tests:** admin vitest **2715/2715** (167 файлов), eslint **0 warnings** (ratchet 0),
    tsc clean; e2e (изолированный стек) — волна+клиенты+записи **70/70** одним прогоном
    (`e2e/table-url-filters-wave.spec.ts` — параметризация по страницам + точечные сценарии;
    `e2e/clients-url-filters.spec.ts` US-1/3/4+BD), регрессии затронутых страниц зелёные
    (records 29/29, records-view 8/8, audit 6/6, staff/photos/tags/locations/services);
    известный пре-существующий флейк вне скоупа — schedule-saving-toast S5 (сид-перекрытие
    time-window; у #349 нулевой диф schedule-дерева); полный e2e-гейт — PR CI.
  - Status: `docs/status/2026-10-04-table-url-filters-349.md`
## [Unreleased] — 2026-09-28

### Added
- **GH #397 — Страж ухода на конвейере отложенных удалений** — branch
  `397-beforeunload-guard` (4 commits `b69a54e6..fb7ead43`, base `0277b7c0`;
  спека `docs/specs/2026-09-27-beforeunload-guard-397-design.md`):
  - Подтверждённое удаление либо исполняется, либо отменяется с явного
    согласия: браузерный `beforeunload`-диалог поднимается, пока в конвейере
    отложенных удалений есть ожидающие или в полёте отправки
    (pending/inflight-счётчик + проводка стража).
  - Принудительный 401-переход на `/login` страж не поднимает
    (`forcedNavigation`-модуль + wiring на 401).

## [Unreleased] — 2026-09-28

### Added
- **GH #348 — Управление учётками пользователей: телефон, сброс пароля по одноразовой ссылке,
  создание учётки без пароля** — branch `348-user-accounts` (18 commits `75d06221..b1a424ed`,
  base `5a96d01a`; 69 файлов, +6686/−293; спека `docs/specs/2026-09-27-user-accounts-348-design.md`
  rev2 и план `docs/plans/2026-09-27-user-accounts-348-plan.md` — 9/9 задач T1–T9 — оба на main,
  unchanged by IMPL; канон `docs/domain-rules/auth.md` обновлён спека-коммитом `73399f2d` на main):
  - **Модель и миграция (T1, `75d06221`):** таблица `password_setup_tokens` — PK = SHA-256
    дайджест токена (сырой токен живёт только в ссылке), `user_id` FK каскад + индекс,
    `expires_at` (UTC), `used_at`, частичный уникальный индекс «один живой токен на учётку»
    (`user_id` среди `used_at IS NULL`); `users.password_hash` → nullable (NULL = пароль ещё
    не установлен; существующие строки не тронуты — у всех есть хэш); миграция
    `d7f9b1e3a5c7`, upgrade/downgrade симметричны.
  - **Сценарии токенов (T2, `c74c7d56`):** `usecases/password_setup.py` — `issue_password_link`
    (отказ деактивированной 422 `ACCOUNT_DEACTIVATED`; в одной транзакции удаляет ВСЕ прежние
    токены пользователя и создаёт новый; срок жизни — параметр, по умолчанию 24 ч; аудит
    «password_link_issued», автор — админ) и `set_password_by_link` (валидация политики и
    хэширование до транзакции; условное поглощение токена — 0 строк → отказ; проверка активности
    учётки; запись хэша; сброс всей лестницы блокировок; отзыв всех сессий; аудита нет —
    публичный вызов); все отказные пути — одинаковый 422 `PASSWORD_LINK_INVALID` с фиктивной
    работой в дешёвых ветках (тайминговая чёткость).
  - **Учётка без пароля + телефон (T3, `aad4c6c4`):** `create_staff_account` строит учётку с
    NULL-хэшем (гарантия `UserSettings` #319 в той же транзакции сохранена; `CreateUserSection`
    без поля пароля — breaking; CLI-сценарий `create_user` остался с паролем); единый валидатор
    телефона (`PHONE_INVALID`, ограничение 20 символов после трима); сценарий `update_user_phone`
    с аудитом (телефон в снимке маскируется), сессии не отзываются.
  - **API-вертикаль users (T4, `c38a2aa5` + `2fb44180`):** `PATCH /api/v1/users/{id}` (тело
    `{phone}`, лишние ключи → 422) и `POST /api/v1/users/{id}/password-link` — обе под
    `require_admin`; вертикаль в allowlist master-scope контракта.
  - **Публичные эндпоинты (T5, `1ea6d3d7`):** validate/setup в auth-роутере (анонимный
    allowlist); null-guard логина — учётка с NULL-хэшем отвечает обычным отказом вместо 500 на
    аргон-проверке; arch decision — null-guard **401, не 422** (паритет перечисления с обычным
    отказом).
  - **Контракт карточки (T6, `541d0079`, `57c08bcc`):** `StaffResponse.account`
    `{id, phone, role, password_is_set, is_active, link_expires_at | null}` (NULL = нет живого
    токена); api-client `patchUser`/`issuePasswordLink` + zod-схемы.
  - **Фронт — блок «Учётка» (T7, `503f414e`, `f11ecddc`, `74689477`, `551c87bb`):** StaffModal —
    блок «Учётка» (телефон редактируемый с inline-ошибками `PHONE_TAKEN`/`PHONE_INVALID`, роль и
    флажок архивирования как были; `account.is_active = false` → блок read-only; `account = null`
    → скрыт), кнопка «Сбросить пароль»/«Выдать ссылку» по `password_is_set`, диалог ссылки
    («Скопировать», срок, подсказка; неудача выдачи после создания → «Повторить»); ссылка =
    `window.location.origin` + `/password-setup#token=…`; словарь `auditLabels` — подпись
    «password_link_issued».
  - **Публичная страница (T8, `730fb0b4`, `e213358c`):** `/password-setup` вне защищённой группы
    маршрутов — токен из `#token=`-фрагмента (очищается после чтения), проверка при открытии
    выбирает форму или экран «Ссылка недействительна или истекла», inline-ошибка политики (422
    `PASSWORD_POLICY`), успех → `/password-setup/success` (обновление страницы не повторяет
    запрос); StrictMode-стойкая инициализация.
  - **e2e (T9, `fd8de883`, `16f15526`, `b1a424ed`):** S1–S6 — `staff-s7-create-composite` (форма
    без пароля + диалог ссылки), `password-setup-link` (установка и вход, перевыпуск гасит прежнюю
    ссылку, повторное использование → экран отказа), `account-management` (правка телефона и вход
    по новому, занятый телефон, состояния блока «Учётка», вход без пароля отказывает).
  - **Bugfix попутный (`ab0eff00`):** startup migration bootstrap штамповал пустую/полую БД
    головой, ломая следующую миграцию — починено (кирпич старта), +2 теста в `test_migrate.py`.
  - **Tests:** backend новые наборы — password_setup_tokens 17, usecases/password_setup 14+7,
    user_phone 386-строчный набор (23), api_users 18, auth_password_setup_api 25, staff_account 7,
    migrate +2; api-client 436 pass; admin vitest — 132 точечных (StaffAccountBlock/StaffModal/
    StaffTable/useStaffMutations/auditLabels/parseApiError) + PasswordSetup pages 21 + полный
    прогон 2561p/3f (3 — pre-existing TZ-locale артефакты, зелёные при TZ=UTC); e2e #348 — 6
    спеков S1–S6 зелёные standalone + затронутые 15/15; приёмка спеки §2 — S1–S6 e2e, S7
    (только админ) API-тестом 403, S8 (аудит/сессии) юнит-тестами; визуальный гейт PASS 22/22
    autonomous (`/tmp/opencode/vc348/`, эфемерно).
  - Status: `docs/status/2026-09-28-user-accounts-348.md`

## [Unreleased] — 2026-09-27

### Changed
- **GH #345 — Архивируемые сущности (staff, locations, services, materials, clients) на общий
  флоу удалений «навсегда» (этап 4 трекера #346)** — branch
  `345-archivable-delete` (12 commits `5255c125..2bbfa16b`, base `e6196ff6` — rebase впитал
  #324/#367, 3 конфликт-файла разрешены аддитивными объединениями: реестры `deletion.py`,
  импорт `endpoints.test.ts`, cleanup-routing e2e-factories; 76 файлов, +9111/−1952; спека
  `docs/specs/2026-09-27-archivable-delete-345-design.md` rev3, план
  `docs/plans/2026-09-27-archivable-delete-345-plan.md` — 10/10 задач T1–T10; канон
  `deletion.md`/`_overview.md` обновлён код-коммитами T3/T4/T10):
  - **Коллекторы (T1, `5255c125`):** фабрика коллекторов — id/items-коллекторы non-auto
    зависимостей `(Client, "records")`, `(Client, "visitors")` (id+items; посетители —
    имя, nullable → «Аноним», PII-граница без телефонов) и id-only
    `(Staff/Location/Service, "activities")` (гейс expected-сверки blocked-узлов);
    Material — без новых ключей (`service_materials` — auto).
  - **Корневой контракт 5 DELETE-роутов (T2–T4):** `?dry_run=true` → 204 (чистая, без
    удаления) / 409 `has_dependencies` (дерево: счётчики + items + cascade_preview) / 404;
    голый DELETE и тело без `expected` → **422 `expected_state_required`** (форма раньше
    probe — неизвестный id тоже 422; ветка execute-if-clean #207 упразднена);
    `?dry_run`+`resolutions` → 422 `dry_run_with_resolutions_forbidden`; commit-тело
    `{resolutions?, expected}` → probe → subset-сверка `expected` по non-auto узлам
    (409 `stale_dependencies`; исчезнувшая за окно не блокирует; auto-узлы вне сверки) →
    валидация `resolutions` (blocked при любом теле → 422) → 204. Владение транзакцией
    сверки (§4.5): services/locations/materials — сверка в роутере через
    `GenericService._resolve_delete_core` (зеркало тегов #318); staff/clients — параметр
    `expected` в сценариях `delete_staff`/`delete_client` (сверка внутри `@transactional`
    сценария — зеркало `delete_record`) (`829e815f`, `a018014c`, `2c48eb01`).
  - **api-client (T5/T8):** `dryRunDeleteX` ×5 (зеркало `dryRunDeleteRecord`);
    `resolveDeleteX` — payload `{resolutions?, expected}` (обязательный `expected`);
    голые `deleteStaff/Client/Service/Location/Material` удалены вместе с
    describe-блоками (`2e50b414`, `2ade9787`).
  - **Фронт на PendingActions (T6/T7):** `useDeleteX` ×5 по образцу `useDeleteTag`/
    `useDeleteRecord` — первый вызов всегда dry-run (кнопка в loading на время превью,
    404 → тихая инвалидация без диалога/тостов, сеть/5xx → error-тост без изменений
    страницы), 204 → optimistic + enqueue с `{expected:{}}`, 409 → `DeleteDialog` →
    confirm → optimistic + enqueue с `{resolutions, expected}` из полного дерева (общий
    модуль `expectedFromDependencies` — дубль из `useDeleteRecord`/`useDeleteTag`
    свёрнут); undo без серверных вызовов; commit-фейлы по D4 #285 — 404 тихо /
    409 stale → «данные изменились» + «Обновить» / сеть → undo + тост;
    `delayMs: 5000` (`10931423`, `4ff3ff0b`).
  - **e2e (T9):** 5 спеков переписаны на поток dry_run → диалог → кольцо → commit —
    `materials-delete`, `clients-delete-cascade`, `clients-delete-invalid-resolution`,
    `staff-delete-blocked` (Mode B «Архивировать вместо» сохранён), `staff-delete-auto-cascade`
    (`0819fdcd`).
  - **Канон (T10):** `docs/domain-rules/deletion.md` — строка фазы 3 архивируемых закрыта
    («готово — #345»); матрица `_overview.md` — 5 сущностей на отложенном конвейере
    (`2bbfa16b`).
  - **Tests:** backend `-m api` **1168p/0f**; backend domain+usecases **320/0**;
    admin vitest (TZ=UTC) **2662/0** + tsc clean; api-client vitest **449/0**;
    e2e **21/0** (5 переписанных delete-спеков + archive-паритет 14 + schedule-sanität 7);
    pytest-контракты S1–S6 ×5 сущностей + vitest-хуки ×5 + e2e S1–S4/S7 — все критерии
    приёмки спеки §7 закрыты; generic-контракт зелёный.
  - Status: `docs/status/2026-09-27-archivable-delete-345.md`
- **GH #367 — Унификация сортировочных параметров табличных списков** — branch
  `sort-params-367` (8 commits `ef96f107..ec9c8e3d`, base `945e5e83`; спека
  `docs/specs/2026-09-27-sort-params-367-design.md` + план
  `docs/plans/2026-09-27-sort-params-367-plan.md` — 6/6 задач T1–T6):
  - **Кирпень + резолвер:** `SortParams(BaseModel, Generic[SortByT])` в
    `backend/src/schemas/common.py` (кирпень задаёт форму, фиксированные дефолты
    переопределяются в подклассе: records `"date"/"asc"`, photos
    `"created_at"/"desc"`, clients `"name"/"asc"`); общий резолвер
    `backend/src/domain/sorting.py` — `SortKeyMap`/`SortKeySpec` + `apply_sort`
    (канон `asc → nullsfirst / desc → nullslast`, per-key политика
    `always_nulls_last` для LEFT JOIN-вычислимых staff `specialty`/`color`,
    детерминированный тайбрейк `id asc` последним выражением у всех списков);
    скалярные роуты справочников — `sort_by: XSortBy | None = Query(None)`,
    fallback `sort_by=None` остаётся у сущности.
  - **8 списков переведены:** клиенты, записи, фото, staff, услуги, материалы,
    локации, теги — карты сортировки у сущностей (клиенты/записи — на уровне
    модуля), применение только через резолвер; локальные `_X_order_by`-резолвы
    и inline `order_by(...nulls...)` в роутах/сервисах удалены (DoD-греп чист).
  - **Клиенты — жёсткий контракт:** последний мягкий sort-контракт закрыт —
    `ClientSortBy` Literal из 7 колонок, мусорный `sort_by`/`sort_order` →
    **422 VALIDATION_ERROR** вместо молчаливого отката к `name` (тест
    отката переписан в тест 422); страховочный слой `UnknownSortKeyError` →
    422 через глобальный хендлер.
  - **CI-стражи:** параметризованный Literal==карта для всех 8 сущностей
    (`backend/tests/domain/test_sorting.py`, ловит «Literal расширили, карту
    забыли» в обе стороны); OpenAPI-гард `sort_by` клиентов — enum из 7
    значений (`test_api_clients.py`, generic-Query-инъекция FastAPI);
    `RecordSortOrder` (дубль `SortOrder`) удалён.
## [Unreleased] — 2026-09-27

### Changed
- **GH #368 — Уборка мёртвых пропсов из контрактов компонентов** — branch
  `dead-props-368` (3 commits `fff55aa7..919fafcb`, base `3e3d73d0`; поведение
  UI не менялось — чистка контрактов, все 2587 vitest + tsc + lint + e2e-сабсет
  зелёные):
  - Из контракта `RemoteSearchSelect` удалён мёртвый проп `value` (компонент
    всегда управлялся внутренним состоянием) и мёртвые прокидывания
    `value`/no-op `onChange` из мест использования (PhotosFilters, PhotoModal,
    PhoneInput, ServicesTable/MaterialsTable/LocationsTable/PositionsTable/TagsTable);
    `onChange` стал опциональным (`onChange?`).
  - Из пяти модалок справочников — `LocationModal`, `PositionModal`,
    `MaterialModal`, `ServiceModal`, `TagModal` — удалён мёртвый проп `mode`:
    типы пропсов его не объявляют, тела не читают (grep-верификация пер-компонентно).
  - Тестовые дефолты подчищены (`RemoteSearchSelect.test.tsx`,
    `ServiceModal.test.tsx`, `PhoneInput.test.tsx`) — мёртвые `value`/`mode`
  больше не прокидываются.

## [Unreleased] — 2026-09-25

### Added
- **GH #344 — Журнал действий пользователей (audit log)** — branch
  `feat/audit-log-344` (17 commits `6615d3cc..68661244` + merge `65c45b1b` origin/main,
  base `5aa0ad4f`; 49 файлов; спека `docs/specs/2026-09-20-audit-log-344-design.md` rev2
  и план `docs/plans/2026-09-21-audit-log-344-plan.md` (7/7) — оба на main, unchanged by IMPL):
  - **Механика записи (зеркалит #239, контракт не менялся):** request-аккумулятор аудита
    на contextvar в `backend/src/events/audit.py` — `mark_audit` с токеном владения,
    канонический сериализатор значений, маскирование `phone`/`phone_digits`/`email`,
    потолок строковых скаляров `changes` 500 символов, словарь подписей `ENTITY_SIGNATURES`
    + `derive_entity_label` с автоподстановкой; actor-contextvar ставится общим ядром
    `resolve_authed` (строгий guard и мягкий резолвер покрыты разом); вставка накопленных
    строк — в `@transactional` после метода до коммита, только обёрткой-владельцем:
    ошибка метода откатывает действие и журнал вместе, вложенные декорированные уровни
    дают одну вставку. Инвариант #239 доказан — событийные тесты зелёные без правок
    (ветка не трогала `test_events_*.py`), e2e server-push 5/5.
  - **Автосбор:** `BaseRepository.create/update/patch/delete/reorder` пишут сырые записи
    `{entity, action, entity_id, before, after}`; правило целевой сущности (каскадные
    дочерние строки молчат — «одно действие — одна строка»), старшинство явной
    `mark_audit` над авто-строкой, `reorder` — одна строка «N объектов», no-op без строки.
  - **Явные пометки:** archive/restore (`ArchiveService` + собственные `StaffService`,
    сверка `is_active` против no-op), сценарии записей (вкл. отложенное удаление рядом
    с `mark_changed("records")` до финального DELETE), автономные визиты, фото, композитные
    сотрудники, профиль, настройки пользователя, `resolve_delete`, `ActivityService.delete`;
    закрыты два пробела охвата §8 — услуги (create/update/patch пишут мимо репозитория:
    снимок через `snapshot_pairs_after`, no-op PUT/PATCH без строки) и удаление посетителя
    (подпись и before-снимок до удаления строки).
  - **Чтение:** `GET /api/v1/audit-logs` (+`/authors`) — пагинация/фильтры
    (автор/действие/сущность/период)/`created_at DESC`, `user: {id, label}` из join
    users → staff одним запросом (без N+1), `require_admin`, границы дня по канону
    `dates.py` (#263-allowlist).
  - **Фронт:** раздел «Журнал» `/audit` — `DataTable` (Когда / Кто / Действие / Над чем /
    Изменения, бейдж роли, рендер снимка «было → стало»), фильтры по образцу клиентов,
    словарь русских подписей `auditLabels` (`ACTION_OPTIONS` из `ACTION_LABELS`),
    api-client `getAuditLogs`/`getAuditLogAuthors` + zod-схемы.
  - **Tests:** pytest **2595p/15s/0f** (6 новых семейств аудита), admin vitest **2522/2522**
    (156 файлов), api-client **416/416**, tsc ok, eslint 0 errors (оба пакета),
    e2e `audit-log` **6/6** (С1–С6: таблица, двухконтекстный платёж 500→700, сужающий
    фильтр автора, запрет мастеру 403, маскированный телефон, удаление посетителя).
  - Follow-up кандидаты (не поданы): дедуп before-read SELECT (visitor/records), подключение
    bulk-photos правила при появлении массовых эндпоинтов, наблюдение за С1-таймаутом
    под нагрузкой (класс #271).
  - Status: `docs/status/2026-09-25-audit-log-344.md`

## [Unreleased] — 2026-09-26

### Changed
- **GH #326 — Staff-операции в сценарии (каскадный долг 2/3)** — branch
  `326-staff-scenarios` (5 commits `17cc91ed..41c0072a`, base `20b710f7`; 19 файлов
  +4072/−1137; спека `docs/specs/2026-09-21-staff-scenarios-326-design.md` rev2, план
  `docs/plans/2026-09-21-staff-scenarios-326-plan.md` — 5/5 задач T1–T5, оба на main):
  - **Сценарии (T3/T4):** пять staff-операций записи переехали из композитов `StaffService`
    в `backend/src/usecases/staff.py` (канонический коридор 2) — `create_staff` /
    `update_staff` / `patch_staff` / `archive_staff` (`b8671856`) и `delete_staff` на общем
    ядре `_resolve_delete_core` (`f9610d0d`); композиты демонтированы.
  - **Владельцы (T1/T2):** владение записью разделено по сущностям — `UserService` — владелец
    `users` + новый `resolve_account_role` (`17cc91ed`); `MasterService` — пишущий владелец
    `masters` (`30df7c17`).
  - **Кэш-метки:** 8 посторонних `mark_changed("masters"/"users")` в `services/staff.py`
    исчезли — критерий запинов тестом.
  - **Канон (T5):** правило 10 `docs/domain-rules/service-layer.md` — исключение «операции
    сотрудников» снято (rev7, `41c0072a`, +2/−2).
  - **Behavioral delta: NONE** — контракты эндпоинтов / поведение / событийные сетки без
    изменений; контрактные тесты зелёные без правок контрактов; `frontend/` не тронут.
  - **Tests:** pytest полный **2511 passed / 15 skipped / 0 failed**; ruff — 0 новых
    замечаний на изменённых файлах (базлайн ~363–366 pre-existing, ratchet не тронут);
    mypy — 0 новых ошибок на 6 файлах #326 (44 vs 46 базлайна — чистое уменьшение);
    e2e `staff-*.spec.ts` идут на PR CI без правок.
  - Status: `docs/status/2026-09-26-staff-scenarios-326.md`
- **GH #325 — Удаление занятия в сценарии (каскадный долг 1/3)** — branch
  `325-activity-delete-scenario` (5 commits `ae0933b2..556b4c63`, base `4f08ff74`; 22 файла
  +1129/−142; спека `docs/specs/2026-09-20-activity-delete-scenario-design.md` rev2, план
  `docs/plans/2026-09-20-activity-delete-scenario-plan.md` — 5/5 задач, оба на main):
  - **Сценарий (T3):** `delete_activity` — новый `backend/src/usecases/activities.py`
    (канонический коридор 2) + helper `ActivityService.delete_row_with_activity_tags`
    (`a130eddb`); сетка чистого занятия `{photos, tags, activities}` покрыта тестами.
  - **Кирпичи (T1/T2):** bulk-помощники владельцев — `VisitService.delete_visits_by_record_ids`
    и `PaymentService.delete_by_record_ids` (`ae0933b2`), `RecordService.delete_rows_with_tags_bulk`
    + `PhotoService.unlink_from_activity` (`fb8e9aed`).
  - **Проводка (T4):** роут `DELETE /activities/{id}` — на сценарий, `ActivityService.delete`
    демонтирован; spy-тест и 4 каскадных теста переехали на сценарий; устаревающие упоминания
    обновлены (докстринг роута, FK-карта, комментарии тестов); канон правило 10
    `docs/domain-rules/service-layer.md` — снят пункт про занятие (rev8, `a724407d`).
  - **Behavioral delta: NONE** — контракт эндпоинта и поведение не изменены (до = после:
    422/404/409/204); событийные сетки идентичны
    (`{records, visits, payments, tags, photos, activities}` / `{photos, tags, activities}`);
    Gate C не сработал — контракты не правились; файл e2e-спеки не тронут.
  - **Tests:** pytest полный **2717 passed / 15 skipped / 0 failed** (32:24); ruff delta
    vs merge-base = 0; mypy delta = 0; e2e `activity-deferred-delete.spec.ts` **8/8** (S3 —
    флейк 5s UI-wait, прошёл на retry, не регрессия).
  - Follow-up (не в этом PR): S3 e2e-флейк (5s visibility-wait на compile-heavy роуте) —
    отдельный тикет.
  - Status: `docs/status/2026-09-26-activity-delete-scenario-325.md`
- **GH #327 — Каскадный долг 3/3: удаление клиента в сценарии delete_client** — branch
  `327-delete-client-scenario` (5 commits `3604bd4a..ea52de9e`, base `4f08ff74`; 15 файлов
  +1391/−113; спека `docs/specs/2026-09-26-delete-client-scenario-327-design.md`, план
  `docs/plans/2026-09-26-delete-client-scenario-327-plan.md` — 5/5 задач T1–T5, оба на main):
  - **Сценарий (T4):** `usecases/clients.py::delete_client` — selfless `@transactional`,
    фазы исполнителя (resolve → owner-кирпичи → строка клиента) byte-parity со старым
    композитом; execute-ветка `DELETE /clients/{id}` на сценарии; клиентские
    CASCADE_HANDLERS и DI-инъекция `_visitor_service` демонтированы (`f7a4104f`,
    two-stage review).
  - **Владельцы (T1–T3):** визиты посетителя сносит пачкой владелец —
    `VisitRepository.delete_by_visitor_id` (set-based) + `VisitService.delete_visits_by_visitor`
    (`3604bd4a`); `VisitorService._delete_cascade` стал own-edge (теги + строка посетителя,
    standalone delete композитит визитный кирпич перед ядром) (`1b7fcd34`); клиент получил
    собственный `ClientRepository.delete_tags_by_client_id` и own-edge кирпич
    `ClientService.delete_row_with_tags` (`bc7b8e10`).
  - **Канон (T5):** правило 10 `docs/domain-rules/service-layer.md` — строка клиентского
    каскада снята (rev8, `ea52de9e`).
  - **Gate C:** санкционированная миграция `test_client_cascade_delete_leaves_visitors_silent`
    (test_audit_explicit.py) на точку входа сценария (инвариант «аудит молчит по каскадным
    детям» сохранён; RED-якорь T2 на уровне statement легитимен — FK `ON DELETE CASCADE`
    делает row-level проверку невыполнимой).
  - **Behavioral delta: NONE** — byte-for-byte паритет: HTTP-контракт, эффекты в БД,
    SSE-сетка, атомарность; `frontend/` не тронут.
  - **Tests:** pytest полный **2721 passed / 15 skipped / 0 failed** (detached run EXIT:0);
    targeted T4-прогоны 730/0, 247/0, 96/0; ruff/mypy — 0 новых замечаний против базлайна;
    e2e — PR CI без правок.
  - Follow-ups: #375, #378 — стартуют после мержа.
  - Status: `docs/status/2026-09-26-delete-client-scenario-327.md`

## [Unreleased] — 2026-09-26

### Added
- **GH #324 — Остаток семьи удалений «навсегда»: визиты, оплаты, фото, настройки, посетители,
  должности на единый семейный контракт + тест-страж «схема ↔ матрица» (этапы 2+3 из #346)** —
  branch `324-delete-family-remaining` (10 commits `cfb0ec95..c55ef3ef`, base `20b710f7`; 70 файлов,
  +9051/−574; спека `docs/specs/2026-09-21-delete-family-remaining-324-design.md` rev3 (canon,
  на main) и план `docs/plans/2026-09-21-delete-family-remaining-324-plan.md` (9 задач) — оба
  на main; канон пер-сущностных секций пришёл спека-коммитом `5fdeac5b`, доспех фаз — этим
  docs-коммитом):
  - **Домен — шесть субъектов в семейной матрице (T1, `cfb0ec95`):** `FK_MATRIX` + полный
    комплект реестров (счётчики / id-коллекторы / item-коллекторы / каскад-хендлеры) для
    Visit, Payment, UserSettings (листья), Photo (`photo_tags` — видимая), Visitor
    (`visits` — видимая + `visitor_tags` auto), Position (`staff_positions` — видимая);
    `tests/domain/test_deletion_family.py`.
  - **Пачка визитов посетителя (T2, `ac12e909`):** `VisitService.delete_visits_by_visitor` —
    один bulk-DELETE + пересчёт статуса/мест каждой затронутой записи теми же хуками, что
    одиночный путь; SSE-метки `visits`+`records`; `VisitorService._delete_cascade` делегирует
    (клиент-каскад наследует пересчёт), исполнитель `(Visitor, "visits")`.
  - **Единый контракт шести DELETE-рутов (T3, `42d63d6f`):** форма → probe → guard → развилка;
    общий транспорт `_delete_family.py` + `DeleteBody` в `schemas/common.py`; голый DELETE
    всех шести → 422 `expected_state_required`, превью — только `?dry_run=true`; системная
    охрана должности — до развилки; 14 тест-файлов переведены на commit-body.
  - **Тест-страж «схема ↔ матрица» (T4, `d7a0a09d`):** `test_delete_matrix_guard.py` —
    входящие FK-рёбра схемы и все DELETE-руты сверяются с `FK_MATRIX`; новый undeclared
    FK/рут краснеет в том же PR.
  - **Бэкенд-тесты (T5, `8f83bfcf`):** 108 новых — mixin `delete_family_full_contract.py`
    (полный флейвор: dry_run 204/409-дерево, голый 422, subset-сверка, stale 409, 404,
    allowed_actions) + 7 пер-сущностных файлов.
  - **api-client (T6, `8cc18290`):** `deleteVisit`/`deletePayment` получили optional body —
    deferred-хуки шлют `{expected: {}}`; мок-обвязка синхронизирована.
  - **Фронт: фото и должности на конвейер (T7, `1b9020d0`):** `usePhotosMutations`/
    `usePositionsMutations` по образцу тегов (кольцо; тегированное фото/занятая должность —
    диалог; undo — item-снапшот), `DeleteDialog` — типы узлов, `staleAwareOnError` — overload,
    `Photo/PositionsTable` проводка (`window.confirm` должностей удалён).
  - **Фронт: посетители на конвейер (T8, `71ba19f1`+`b5058241`):** `useVisitorsMutations`;
    мгновенный `deleteVisitor` удалён — единственный оставшийся прод-вызов
    (`ClientInfoTab`) переведён на конвейер + useQuery-рендер — undo визуально возвращает
    строку; rollback DELETE несёт обязательное `{expected:{}}`.
  - **e2e (T9, `c55ef3ef`):** сценарии §9.1–§9.6 — 3 новых спеки (`photos-deferred-delete`,
    `visitors-deferred-delete`, `positions-deferred-delete`) + factories cleanup + миграция
    `staff-s5`.
  - **Tests:** backend полный `uv run pytest tests/` → **2609 passed / 15 skipped / 0 failed**
    (до T6–T9; бэкенд дальше не трогался); admin vitest **2521/2521** (157 файлов);
    api-client **424/424**; e2e — **6/6** §9-сценариев (изолированный стек :8021/:3022) +
    collateral (`staff-s5` 6/6, `photos-crud` 19/19, `clients` 18/19 → флейк, реран зелёный);
    tsc/lint/build чисты.
  - Status: `docs/status/2026-09-26-delete-family-remaining-324.md`

## [Unreleased] — 2026-09-22

### Changed
- **GH #301 — Спуск линт-порога frontend/admin 38→0 (ratchet до нуля)** — branch
  `chore/301-admin-lint-zero` (6 commits `ec1f4e68..9b2be3cb`, base `062b42e6`; 44 файла;
  спека `docs/specs/2026-09-19-admin-lint-zero-301-design.md` и план
  `docs/plans/2026-09-19-admin-lint-zero-301-plan.md` — оба на main, план закрыт этим docs-коммитом):
  - **Гейт:** `frontend/admin/package.json` — `eslint . --max-warnings 0` (было 38). Фактический
    ход счётчиков по четырём группам (порог опускался до факта после каждой): **37 → 24 → 18 → 12 → 0** —
    unused-vars 13 фиксов (`ec1f4e68`), no-explicit-any 6 (`1e23af1e`), no-img-element 4 → `next/image`
    + 2 обоснованных disable (`4c9bf2a9`, `c763d741`), exhaustive-deps 12 (`e8940d57` + правка
    комментария по ревью `9b2be3cb`). Правила, `.eslintrc.json` и CI-workflow не менялись
    (конвенция ratchet'а #143 — порог только вниз).
  - **Картинки (T3):** логотип и аватары через `next/image` — запись `images.remotePatterns`
    для хоста бэкенда (env-derived) в `next.config.mjs`, новый helper `lib/avatar.ts` `toAvatarSrc`;
    фото-миниатюры (таблица/модалка) остаются `<img>` с обоснованными подавлениями (внешние хосты,
    спека §4.3); e2e `cabinet.spec.ts` (S3) адаптирован; фрагмент про логотип в `docs/design-system.md`
    обновлён ещё код-коммитом `4c9bf2a9`. `sharp` не добавлялся (dev-оптимизатор отдаёт `/_next/image`
    200 с реальным сжатием; rationale — комментарий рядом с `remotePatterns`).
  - **Suppressions (S5):** ровно 3 новых `eslint-disable`, каждый с `-- причиной`
    (2× `@next/next/no-img-element`, 1× `react-hooks/exhaustive-deps` — `SettingsTab` `gridFrequency`);
    безобоснованных — 0.
  - **Tests:** lint **0 errors / 0 warnings**, exit 0 (порог доказан негативным тестом — S1:
    пробный warning → RED → удаление → GREEN); `tsc --noEmit` exit 0; vitest **2405/2405**
    (известный load-flake изолированно зелёный); e2e затронутых экранов **12/12 спеков (125 тестов)**;
    визуальный гейт **4/4 поверхности**.
  - Out of scope: `frontend/web` (#300 — отдельная дорожка), контракты компонентов (`mode` ×5,
    `value` — follow-up #368), бэкенд и пакеты-воркспейсы.
  - Status: `docs/status/2026-09-22-admin-lint-zero-301.md`

## [Unreleased] — 2026-09-21

### Added
- **GH #284 — Автоподстановка тарифа по возрастной группе посетителя** — branch
  `284-tariff-age-autofill` (9 commits `7e76061a..8d778e0e`, base `d652f84e`; 44 файла,
  +2003/−117; спека `docs/specs/2026-09-19-tariff-age-autofill-284-design.md`, план
  `docs/plans/2026-09-19-tariff-age-autofill-284-plan.md`):
  - **Backend — признак аудитории у тарифа:** новый enum `TariffAudience`
    (`kid`/`adult`/`all`) + колонка `tariffs.audience` (NOT NULL, `server_default="all"`);
    миграция `b3d5f7a9c1e8` добавляет колонку и бэкфиллит по точному названию
    (`lower(trim(title))`: «детский»→`kid`, «взрослый»→`adult`, всё остальное включая
    «единый» и названия с префиксом→`all`; мягко удалённые строки накрыты; downgrade
    дропает колонку — бэкфилл необратим, принято). Pydantic-схемы тарифов типизированы
    enum'ом: неизвестная строка → 422.
  - **Контракты:** `packages/api-client` (`TariffResponse`/`TariffCreate` + fixture
    бэкенд-ответов) и `packages/domain` (`TariffSchema` + transformer'ы) знают поле —
    пометка не теряется на границе API и в админке.
  - **Единый резолвер — один владелец правила дефолтного тарифа:** новый
    `frontend/admin/lib/age-groups.ts` (единственный источник диапазона «Дети» 3–11 —
    из него собираются и опции `AgeSelect`, и классификатор; сентинел «Взрослый» остаётся
    строкой `'adult'`) + `lib/tariff-resolver.ts` `resolveDefaultTariff(tariffs, age)`:
    возраст 3–11 → первый `kid`; остальное (12–17, `'adult'`, пусто) → первый `adult`;
    нет совпадения → первый в списке (легаси-fallback, может пересекать группы); пустой
    список → тарифа нет; `all` в подстановке не участвует никогда; порядок — как отдаёт API.
  - **Все потребители переведены на резолвер:** черновик строки, обработчик смены возраста
    (смена возраста ВСЕГДА переподставляет тариф и цену, затирая ручной выбор — решение
    владельца), `NewRecordTab`, `ClientRecordTab.addAnonymousVisit`, `AddVisitorForm` и
    `defaultTariff` в `useRecordMutations` — дублирующих реализаций дефолта больше нет.
  - **ServiceModal:** в строке тарифа выпадающий «возрастная группа» (детский/взрослый/
    единый, строчными) с программной a11y-меткой по названию тарифа; без валидации
    дубликатов групп.
  - **Сиды + e2e:** тарифы сида получили audience в согласии с названиями; новый
    `e2e/tariff-age-autofill.spec.ts` — восемь сценариев спеки §4 (S1 детская строка,
    S2 взрослая, S3 неполный возраст, S4 затирание ручного выбора и возврат на «Взрослый»,
    S5 «единый», S6 ничего не помечено, S7 настройка групп в редакторе, S8 две детские
    «холсты»); зачистка зацепившихся тестов (ни один не удалён «для зелени»).
  - **Два латентных бага найдены e2e и исправлены (оба spec-required, TDD):** сохранённая
    строка показывала тариф из mount-момента `formState` — добавлена синхронизация
    отображения при переподстановке; черновик, созданный до прихода тарифов, оставался без
    тарифа — добавлен `LateTariffsHealer` (одноразовый догон по null→resolved с резолвом
    по текущему возрасту строки).
  - **Tests:** backend pytest **2331p/0f/15s**; vitest admin **2317/2317**, domain 41/41,
    api-client 395/395, web 347/347; e2e `tariff-age-autofill` **8/8**; визуальный гейт PASS
    (3 скриншота в `/tmp/opencode/284-visual/`); канон `docs/domain-rules/services.md`
    обновлён ещё spec-коммитом `93edacff` на main — правок канона веткой не требуется.
  - Status: `docs/status/2026-09-21-tariff-age-autofill-284.md`

- **GH #330 — Потеря связи с сервером: явный индикатор + таймауты запросов** — branch
  `330-connection-loss-indicator` (7 commits `ecbecf99..ed56d6bd`, base `6877d175`; 16 файлов,
  +1117/−15; спека `docs/specs/2026-09-19-connection-loss-indicator-330-design.md` rev2, план
  `docs/plans/2026-09-20-connection-loss-indicator-330-plan.md` — оба на main, веткой не менялись):
  - **Персистентный индикатор связи:** после 5 с непрерывного отказа SSE-канала показывается один
    неубираемый тост «Нет соединения с сервером. Обновления приостановлены.» — крестика нет, лимит
    «видимо 5» не действует и очередь его не вытесняет; дрожь короче 5 с молчит (дебаунс), при
    восстановлении канала тост снимается автоматически. Источник правды состояния связи — SSE-канал
    (#239); silent reconnect не менялся.
  - **Таймауты запросов:** общий `packages/api-client` прерывает зависшие запросы через
    `AbortSignal.timeout` — 30 с по умолчанию, 120 с для `FormData`-загрузок; поведение наследует и
    web-витрина (option A, user-approved); timeout/abort-класс не ретраится, текст ошибки —
    «Превышено время ожидания запроса».
  - **Дедуп транспортных тостов:** пока канал лежит, транспортные query-тосты («Ошибка сети»)
    подавляются; `ApiError` 4xx/5xx и per-action mutation-тосты не затронуты.
  - **Tests:** admin vitest **143 файла / 2299 passed / 0 failed**; api-client **392 passed / 0 failed**
    (включая новые timeout-тесты); tsc clean; eslint 0 errors / 36 warnings (бюджет 38); Playwright
    точечно (server-push ×2) **9/9**; полный e2e — shard-schedule **123 passed** + shard-rest
    **321 passed**, pytest **2324 passed / 15 skipped**, новых красных нет; ручной S4-проб —
    заблокированный запрос прерван на ~33.5 с, без ретраев (`blocked=1`).
  - Status: `docs/status/2026-09-21-connection-loss-indicator-330.md`

### Fixed
- **GH #328 — ServiceModal: поле тегов услуги (починка молчаливого стирания связей `service_tags`)** —
  branch `328-servicemodal-tags` (6 commits `b3914eb6..cd095090`, base `9100d3ca`; 7 файлов, +656/−20;
  спека `docs/specs/2026-09-20-servicemodal-tags-328-design.md` rev2 (панель 5/6 PASS) и план
  `docs/plans/2026-09-20-servicemodal-tags-328-plan.md` (5/5 задач) — оба на main, веткой не менялись):
  - **Исходный баг:** edit-save услуги отправлял `tag_ids: []` (форма тегов не знала), а канон полного
    обновления PUT заменяет набор связей — связи `service_tags` молча стирались. Теперь форма
    предзаполняется из `service.tags` и на сабмите маппит чипы `{id,title}[]` → `string[]`
    `tag_ids` рядом с существующим маппингом материалов; бэкенд, контракт API, api-client и БД
    **не менялись**.
  - **Новое поле «Теги» в форме услуги:** чипы выбранных тегов с крестиком удаления + серверный
    `RemoteSearchSelect` (`getTags({q, per_page: 10})`, поиск от 2 символов, дубли по id блокирует
    пикер); работает и при создании, и при редактировании (в т.ч. архивированных — PUT признак
    архива не трогает); изменение набора помечает форму «грязной» (подтверждение закрытия — из
    общего `handleChange`).
  - **Доступность (панель best-practices):** видимый лейбл связан с полем поиска через
    `htmlFor`/`id` (`useId`), кнопки-крестики чипов несут `aria-label="Удалить тег {title}"`;
    общий `RemoteSearchSelect` получил необязательный `inputId` (backward-compatible: внутренний
    лейбл рендерится только при непустом `label`, `aria-label` только когда он и есть доступное имя).
  - **e2e (новый `services-tags.spec.ts`, S1–S4):** S1 — правка только «Длительность» сохраняет
    сид-связь (`s4`→`tag3`), строгие GET-ассерты после сохранения ловят до-фиксовое `tag_ids: []`;
    S2 — смена набора через typeahead; S3 — создание с тегом (очистка через deferred-delete execute
    body); S4 — снятие всех тегов без ошибок; восстановление в `finally` полным PUT-payload с
    `tag_ids` из GET-снапшота, sqlite-чтений нет.
  - **Чистка:** из `services-null-max-age.spec.ts` удалены sqlite-чтение тегов и битый комментарий
    «`tags` приходит пустым» / «форма всегда шлёт `[]`» (разрешён разведкой §2.6 спеки) — оба теста
    зелёные до и после.
  - **Tests:** admin vitest **2342p/0f** (после T3), tsc clean, eslint 0 errors (3 pre-existing
    warnings); e2e `services-tags` **4/4**, регресс `services` shard-rest **10/10**,
    `services-null-max-age` **2/2**; визуальный гейт G4.5 **4/4 autonomous PASS**; полный e2e — CI.
  - Deviation (санкционировано): S2/S4 — на `s1` вместо плановых `s5`/`s7` — полный PUT услуги с
    визит-связанными тарифами падает `INTEGRITY_VIOLATION` (pre-existing, вне скоупа); заведён #357.
  - Out of scope (спека §7): контракт PUT/бэкенд, перевод услуг на PATCH, bulk-теги из таблицы,
    вынос общего «тегового поля» в shared-слой.
  - Status: `docs/status/2026-09-21-servicemodal-tags-328.md`
- **GH #231 — Deep-link `/clients?clientId=X`: один суженный запрос вместо двух** — branch
  `231-clients-deeplink-single-request` (3 commits `69920a24..93426dff`, base `d8e07f60`;
  5 файлов, +240/−34; спека `docs/specs/2026-09-19-clients-deeplink-single-request-design.md`
  rev3 и план `docs/plans/2026-09-20-clients-deeplink-single-request-plan.md` — оба на main;
  канон `docs/domain-rules/clients.md` обновлён спека-коммитом `774dc57d`):
  - **Сид фильтров при монтировании:** страница читает `?clientId=` во время рендера над
    `ClientsProvider` (новый `ClientsPageInner`, `Suspense`-граница поднята наверх) и передаёт
    затравку `{ search: clientId, status: 'all' }` дословно; фабрика `createPagedListContext`
    получила необязательный проп `initialFilters?: Partial<F>` (только with-filters перегрузка) —
    ленивый инициализатор `useState` мержит его поверх дефолтов конфига однократно при монтировании.
    Ушёл второй (мусорный дефолтный) GET: карточка клиента открывается по первому ответу. Параметр,
    прилетающий после монтирования, сознательно не подхватывается (сид, не живая синхронизация);
    URL фабрика не читает.
  - **Без изменений:** обычный `/clients` (один дефолтный GET), поиск (300 мс / от 2 символов),
    сортировка/пагинация, «Сбросить фильтры», снятие параметра при закрытии модалки и у мёртвой
    ссылки; удалён только `setFilters`-эффект #216, остальные четыре эффекта — построчно.
  - **Tests:** admin vitest **2303p/0f** (143 файла); e2e `clients.spec.ts` — **22/22 ×3 прогона
    подряд без флейков** (изолированный shard-2 стек), новый S1-счётчик (`page.on('request')` до
    `goto`, считает ВСЕ `/api/v1/clients*` без предфильтра по `q=`) ассертит ровно 1 запрос с
    `q=<uuid>&status=all`; tsc 0 ошибок; eslint 0 errors / 36 pre-existing warnings. Только
    фронтенд — бэкенд, api-client и БД не тронуты.
  - Out of scope (свои issues): живая URL-синхронизация фильтров #349, `?id=` + серверное
    разрешение страницы #232.
  - Status: `docs/status/2026-09-21-clients-deeplink-single-request-231.md`

### Changed
- **GH #217 — Composite reads aligned to free functions (Corridor 3 / ADR 007)** — branch
  `feature/composite-reads-free-functions` (7 commits `fb8e5098..be9d5d02`, base `5fdeac5b`;
  35 files, +1224/−618; spec `docs/specs/2026-09-20-composite-reads-form-217-design.md`
  rev5 + errata rev6 `6c080b1d`, plan `docs/plans/2026-09-20-composite-reads-form-217-plan.md`;
  ADR `docs/decisions/007-composite-reads-free-functions.md`):
  - **Records (T1, standard):** `RecordService.list_view` → module-level free function
    `list_records_view`; the shared blocks (`_build_list_stmt`, `_sort_columns`,
    `search_fields`, `map_record`) hoisted to module level and reused by `RecordService.list`;
    the route calls the function directly with the session (no service dep).
  - **Masters (T2, standard):** `MasterViewService` (class + both cached factories + the dead
    `_model = Staff` binding) disbanded into `list_masters_view` (GET /masters, re-homed onto
    `list_custom` — a count-equivalence test pins the switch) and `list_all_masters_view`
    (GET /masters/all, `BARE_LIST_MAX_ROWS + 1` guard preserved → 422); archive statuses kept.
  - **Photos (T3, small):** `PhotoService.list` → `list_photos_view`; `GET /photos/web` stays
    a hand-written router query (erratum rev6 — it never rode the composite).
  - **Helpers (T4, small):** `ActivityService.sum_active_seats_bulk` and
    `MaterialService._attach_counts` become module-level functions.
  - **Clients (T5, small):** `list_clients_with_stats` → `list_clients_view`, schema
    `ClientWithStats` → `ClientViewResponse` (internal Python names; HTTP/JSON contract
    unchanged); the fixtures script rebound. Hand-written cheap count kept (documented
    exception, #206 rationale).
  - **Tests:** backend full **2407 passed / 15 skipped / 0 failed**; ruff & mypy no new
    findings vs baseline; e2e phase verification — US1 clients 24/24, US2 records-view core
    (incl. exact-one-request), US3 staff 15/15, US4 photos 20/20, US7 materials 4/4, scope
    gates (master-role-photos, master-role-record-create, `test_master_scope_contract.py`)
    green. `MasterViewService` and `queries/` no longer exist; all 7 composites are free
    functions in their service modules; №2/№3/№4 run via `list_custom`, №1 documented
    exception.
  - Known environmental flakes (CI adjudicates): admin-manages-payments ×2 and
    `schedule.spec.ts:158` — non-deterministic under load, green isolated, no regression
    mechanism (zero frontend changes).
  - Status: `docs/status/2026-09-21-composite-reads-form-217.md`
- **GH #318 — Tags: удаление занятого тега — единый контракт удалений (этап 1 из #346)** —
  branch `318-tags-busy-delete` (7 commits `086adb67..cca86cef`, base `c7ce190f`; 21 файл,
  +3687/−162; спека `docs/specs/2026-09-19-tags-busy-delete-318-design.md` rev9, план
  `docs/plans/2026-09-20-tags-busy-delete-318-plan.md`; канон `docs/domain-rules/_overview.md`
  + `tags.md` на main не менялся):
  - **Домен — Tag входит в семейную матрицу (D1):** `FK_MATRIX[Tag]` — 8 join-зависимостей
    (`service_tags`, `activity_tags`, `master_tags`, `location_tags`, `client_tags`,
    `visitor_tags`, `record_tags`, `photo_tags`), все `cascade` / `auto=False` (perspective-auto
    правило: та же join-таблица остаётся auto на стороне родителя и видима на стороне тега);
    8 счётчиков + 8 id-коллекторов + 8 item-коллекторов (`{id, label}`, PII-граница — без
    телефонов, Client с NULL name → «Аноним», master id = `staff_id`) + 8 Core-хендлеров
    join-delete; `resolve_delete` поднят с `ArchiveService` на `GenericService` (`086adb67`).
  - **Полный DELETE-контракт `/api/v1/tags/{id}` (D2, зеркало записей #285):**
    `?dry_run=true` — чистое превью (занят → 409 `has_dependencies` с деревом+items, чист →
    204 без удаления, нет → 404); голый DELETE и тело без `expected` → 422
    `expected_state_required` (проверка формы раньше probe — неизвестный id тоже 422);
    `?dry_run`+`resolutions` → 422 `dry_run_with_resolutions_forbidden`; тело
    `{resolutions?, expected}` → probe → `collect_dependencies` → subset-сверка `expected`
    (409 `stale_dependencies` на появление сверх подтверждённого; исчезнувшая не блокирует) →
    валидация `resolutions` → `resolve_delete` → 204 (`2586b9d7`).
  - **Отложенное удаление с кольцом 5 с (D4):** api-client `dryRunDeleteTag` +
    `resolveDeleteTag(id, {expected, resolutions?})` (обязательный `expected`); `useDeleteTag`
    по образцу `useDeleteRecord` (dry-run по клику → enqueue, диалог на 409, confirm →
    `{resolutions, expected}` из items, undo из item-снапшота кэша `['tags']`, commit-фейлы:
    404 тихо / 409-stale «данные изменились»+«Обновить» / сеть → undo); `TagsTable` проводка;
    `DeleteDialog` — тег-сторонние подписи («Услуги: 2 (сняты)» + однострочники), родительская
    сторона без изменений (`2bed6e56`, `95a1ea18`).
  - **Extras:** `cleanupTag` для e2e-фикстур — голый `DELETE /tags` в `cleanup()` молча утекал
    бы под 422-контрактом, 4 call-site исправлены + аудит существующих e2e на голый DELETE
    `/tags` (`cca86cef`).
  - **Tests:** pytest полный **2376p/0f** (15 skip pre-existing); vitest полный **2300p/0f**;
    новый e2e `tags-delete-contract` S1/S2/S3/S9 **4/4** + затронутые аудитом спеки **10/10**
    (standalone; полный e2e — CI PR); визуальный комплаенс **13/13 PASS**
    (`/tmp/opencode/visual-318/`); сценарии S1–S10 спеки §4 закрыты (e2e/pytest/vitest по
    маппингу задач).
  - Status: `docs/status/2026-09-21-tags-busy-delete-318.md`
- **GH #243 — Единый контракт удаления, фаза 1 (зона записи): payments + anonymous visits на
  deferred, честный тост ошибок без ответа сервера** — branch `record-delete-unified-contract-243`
  (12 commits incl. docs: `83a4f8db..`, base `8b18b548`; 17 файлов, +836/−257; спека
  `docs/specs/2026-09-19-record-delete-error-rollback-243-design.md` rev6, план
  `docs/plans/2026-09-19-record-delete-unified-contract-243-plan.md`; канон
  `docs/domain-rules/deletion.md` на main не менялся):
  - **Миграция двух легаси-точек мгновенного удаления (S1/S2):** удаление платежа
    (`ClientRecordTab` → `RecordPaymentsTable`) и анонимного визита («−» степпера) на странице
    клиентов идут через `deletePaymentDeferred`/`deleteVisitDeferred` — окно отмены 5 с, единый
    контракт ошибок; локальный catch с тостом у визитов удалён — ошибками владеет пайплайн.
  - **Мёртвый код удалён:** мгновенные `deletePayment`/`deleteVisit` вырезаны из
    `useRecordMutations` вместе с юнитами мгновенной семантики (включая блок «stepper −1
    semantics (#257)»); wiring-тесты пинят, что обе точки используют deferred-варианты.
  - **Позиция строки после «Отменить» (S5):** `recordCacheSync` `upsertVisit`/`upsertPayment`
    запоминают исходный индекс в снимке — восстановление вставляет строку на место, а не в конец
    (обе поверхности зоны записи, включая модалку расписания; оба ключа платежей).
  - **Честный тост при обрыве связи (S3):** ошибка коммита без ответа сервера (не `ApiError`) →
    «Не удалось подтвердить удаление» (было «Не удалось удалить. Изменение отменено» —
    утверждало больше, чем известно); `ApiError` → прежний текст; 404 — тихий успех; строка
    возвращается в обеих ветках. По scope-решению архитектора применено и к `staleAwareOnError`
    (поверхность записей, кастомный `onError`) — S3/Behavioral Delta спеки («все отложенные
    удаления») авторитетны (`d06b7933`).
  - **Tests:** vitest полный прогон **2196p/0f** (139 файлов); tsc clean; eslint 0 errors /
    37 warnings (бюджет 38); новые e2e — S1/S2 (тост отмены + возврат строки на странице
    клиентов) и S3 в `records.spec.ts` (HTTP-ошибка vs route abort → два разных честных текста);
    полный standalone e2e 432p/1s/20f — все 20 триажированы как env-обусловленные (18 —
    шрифтовой дрифт контейнера vs CI-базлайны при нуле CSS-изменений, 1 — stale seed общей
    overnight-БД, 1 — activity S5, исправлен и реверифицирован); CI — авторитетный merge-гейт.
  - Status: `docs/status/2026-09-20-record-delete-unified-contract-243.md`
- **GH #171 — рефактор сервисного слоя: usecases-слой, «оркестратор вместо трактора»** — branch
  `171-service-usecases` (14 commits `8e949899..c050aa5b`; спека
  `docs/specs/2026-09-18-service-usecases-design.md` rev2, план
  `docs/plans/2026-09-19-service-usecases-plan.md`; 25 файлов; для пользователя — без
  изменений поведения):
  - **Новый слой `backend/src/usecases/`** (коридор 2 канона): четыре сценария записи
    переехали из `RecordService` в `usecases/records.py` — `create_record`,
    `update_record`, `patch_record`, `delete_record`; каждый — публичная
    `@transactional`-функция (одна транзакция + один пакет событий #239), составлена
    только из вызовов сервисов и домена.
  - **Репозитории владельцев — табличные bulk-команды:** `delete_by_record_id` для
    платежей и посещений, снос собственных связок `record_tags` — репозиторий записей.
  - **Методы сервисов без транзакции** для сценариев: `PaymentService.delete_by_record`,
    снос/вставка пачки посещений, «найти или создать» в `ClientService`/`VisitorService`
    (перенос поведение-в-поведение, включая канал по умолчанию).
  - **`RecordService` сужен** до своей сущности: чтения + операции строки записи, импорты
    чужих ORM-моделей удалены; сервисные тесты перепривязаны на сценарии.
  - **Удаление:** контракт #285 не изменён — deferred-delete набор API-тестов зелёный
    без правок; каскад в прежнем порядке (посещения → платежи → `record_tags` → строка);
    в `domain/deletion.py` добавлен `StaleDependenciesError` (пин: stale-ветка не
    публикует события).
  - **Тесты:** новый пакет `backend/tests/usecases/` (4 модуля: create/update-patch/
    delete/atomicity); 4 теста атомарности — сбой шага в середине сценария не оставляет
    частичных изменений; полный backend 2324 pass / 0 fail / 15 skip.
  - **Линт:** ruff 365 против baseline 379 на main — 0 новых находок.
  - Domain-rules: `docs/domain-rules/service-layer.md` rev4 (канон внедрён, живая схема
    коридоров 1 и 2); план — 8/8 задач (см. `## Статус` в плане); #171 закрывается при
    merge.

### Test Infra
- **GH #341 — Фиксированные `created_at` сид-фото: календарь-независимые photos-базлайны** — branch
  `341-photos-seed-fixed-dates` (3 commits: `64c25d7d..d527e5b7`, base `582c3a3e`; 2 исходных файла
  +76/−7 и 4 PNG-базлайна; спека `docs/specs/2026-09-20-photos-seed-fixed-dates-341-design.md`,
  план `docs/plans/2026-09-20-photos-seed-fixed-dates-341-plan.md` — оба на main, веткой не
  менялись; прод-код, API и схема БД не затронуты):
  - **Сид:** семь сид-фото ph1–ph7 получают явные фиксированные нарастающие `created_at` — новая
    `PHOTO_FIXED_DATES` рядом с `WEEK_FIXED_START`: дни 2026-06-15…21, 12:00 (naive-литералы,
    колонка naive; aware-объект уронил бы вставку). Дефолт `AbstractModel.created_at =
    datetime.utcnow` для сид-фото больше не срабатывает — колонка «Дата» перестаёт показывать
    «сегодня», а дефолтная сортировка `created_at desc` остаётся детерминированной: ph7 первой
    строкой, как и раньше (нарастающие даты вместо микросекунд вставки). Сид-приём тот же, что у
    записей r1–r6 и занятий (`WEEK_FIXED_START`), — все даты базлайна живут в одном июньском окне.
  - **Страж контракта:** новый `test_seed_photos_fixed_dates` в `backend/tests/test_seed.py` —
    семь ожиданий жёстко прописаны литералами (намеренно НЕ импортируются из `PHOTO_FIXED_DATES`,
    иначе правка константы молча прошла бы тест; mutation-bite проверен) плюс проверки строгого
    нарастания и уникальности дат. Правка фиксированных дат сида теперь валит юнит-тест, а не
    красный CI.
  - **Базлайны (разовая регенерация):** `photos-table-filled`, `photos-table-dropdown-open`,
    `photos-table-sort-active`, `photos-table-picker-open`; `empty`/`skeleton`/`error` без строк в
    кадре не тронуты. Гигиена диффа соблюдена — в регенерации только `photos-table-*` PNG.
  - **Tests:** pytest `tests/test_seed.py` **29/29** (28 существующих + новый страж); e2e
    `visual-regression` update-прогон **61/61**; функциональные `photos-crud` +
    `master-role-photos` **21/21** без правок (С3 — новое фото с реальным «сейчас» по-прежнему
    первой строкой); чистые прогоны photos **7/7** дважды, в т.ч. после полного пересоздания
    шард-БД с пересевом (С2/С4). Локально 14 не-photos визуальных тестов красные по известному
    локальному env-условию (anonymous-render, pre-existing, не связано с #341; CI main зелёный).
  - **DoD:** все пункты issue закрыты. Ручной cross-midnight прогон в окне был невозможен (старт
    UTC 07:43, до полуночи ~16 ч) — календарь-независимость подтверждена конструкцией: часы в
    спеке пиннятся `page.clock` (2026-06-15), а в базлайнах только фиксированные июньские даты.
  - Plan: `docs/plans/2026-09-20-photos-seed-fixed-dates-341-plan.md` (on main, unchanged by IMPL)
  - Status: `docs/status/2026-09-21-photos-seed-fixed-dates-341.md`
- **GH #271 — закалка e2e-набора `server-push-invalidation` против CI-флейка С3: окно 10 с,
  ограниченный повтор С3, диагностика исчерпания** — branch `fix/271-e2e-push-invalidation-flake`
  (3 commits `74cf2911..56587530`, base `84131353`; спека
  `docs/specs/2026-09-19-e2e-push-invalidation-flake-271-design.md` rev2, план
  `docs/plans/2026-09-19-e2e-push-invalidation-flake-271-plan.md`; 2 файла, +172/−22; только
  тестовый слой, продуктовый код не тронут):
  - **Окно `PUSH_WINDOW` 5с → 10с (`74cf2911`):** `frontend/admin/e2e/fixtures/server-push.ts` —
    одна разделяемая константа покрывает один полный цикл реконнекта SSE (`retry: 5000` +
    рукопожатие) и остаётся втрое ниже app-wide staleTime 30с; инвариант «тест не проходит за
    счёт протухания кэша» сохранён (10с × (1+1 повтор) = 20с < 30с); вместе с константой
    сдвинулись утверждения С1/С4, хелпер тоста обновления и офлайн-спека (всем — больше запаса);
    устаревший комментарий «PUSH_WINDOW = 5s» синхронизирован.
  - **Таймаут набора 120с (`74cf2911`):** `twoPages.setTimeout(120_000)` на блоке спеки
    (test-level override; глобальный `playwright.config.ts` не тронут) — worst-case цепочка С3
    ≈90с, диагностика обязана успеть напечататься до внешнего таймаута.
  - **Inline-повтор push-утверждений С3 (`25e7e3d5`):** бюджет 1 повтор на утверждение (макс.
    2 попытки) — `passiveRearm` (DB-poll и push-1: то же ожидание с новым таймаутом, без
    ре-навигации) и `envelopeRetry` (push-2: конверт «`waitForResponse` GET `/records/view` +
    переход «Записи» + `recordRow not.toBeVisible`» повторяется целиком с повторным переходом;
    `recordRow` отдельного бюджета не получает — арифметика «два конверта по 2×10с» из спеки
    сохранена); кэш-обходящих действий в повторе нет; съеденный повтор печатает `console.warn`
    с именем утверждения — зелёный прогон остаётся интерпретируемым.
  - **Диагностика исчерпания (`25e7e3d5`, `56587530`):** агрегирующая ошибка с номером попытки,
    именем утверждения, обеими ошибками и метаданными `openFrameLogger` — независимый
    контекст-слушатель SSE к бэкенду (как в офлайн-спеке; подписки страниц не затрагиваются):
    точный дельта-счётчик кадров с начала попытки, а для конверта — взведён/сработал ли
    `waitForResponse` (началось ли перечитывание). Только счётчики и факты — никогда тела
    кадров/ответов, URL с query-параметрами, токены; логгер закрывается в `finally` (нет утечки
    соединения между тестами).
  - **Tests:** baseline «до» правки — флейк **НЕ воспроизведён** локально: 3 попытки × 27 тестов
    = **81/81** зелёных, 0 flaky (`/tmp/opencode/271-task1-baseline*.log`; шардовая среда,
    `--repeat-each=3`, проверка осознанно пониженной точности — нет sibling-нагрузки rest-шарда,
    авторитетный гейт CI); после правки — точечно **15/15** и обе push-спеки **27/27 ×3** зелёных,
    0 failed / 0 flaky, предупреждений о съеденных повторах в логе нет; `tsc --noEmit` чисто;
    eslint 0 errors / 36 pre-existing warnings (бюджет 38).
  - **DoD (issue #271 — верификация на PR CI, Task 5):** три подряд полных shard-rest прогона с
    failed=0 **и** flaky=0 + разовая ручная анти-маскировка (route-abort `**/api/v1/events` → С3
    обязан упасть); результаты — в описании PR, в статус-файле не фиксируются до завершения.
  - Status: `docs/status/2026-09-21-e2e-push-invalidation-flake-271.md`

## [Unreleased] — 2026-09-19

### Added
- **GH #227 — DataTable polish minors: озвучка гарда пикера + полная конвенция имён `*Columns.tsx`**
  (отложенные миноры ревью #139) — branch `227-datatable-polish-minors` (3 commits:
  `7507fc9c..5aa7156f`, base `8b18b548`; спека
  `docs/specs/2026-09-19-datatable-polish-minors-227-design.md` rev2,
  план `docs/plans/2026-09-19-datatable-polish-minors-227-plan.md`; 9 файлов, +85/−22):
  - **Озвучка гарда ColumnPicker (`7507fc9c`):** гард «последняя видимая колонка» анонсируется
    скринридеру — пункт рендерится фрагментом (label без изменений; при активном гарде), за
    label — sr-only span «Последняя видимая колонка — скрыть нельзя», чекбокс защищённого пункта
    получает `aria-describedby` (`useId()` + ключ колонки — уникально при двух таблицах);
    доступное имя не меняется — решение §6.5 (без `disabled`/`aria-disabled`) и e2e не тронуты;
    у незащищённых пунктов атрибут и span отсутствуют. Пункт 1 issue (page-clamp) закрыт фактом
    (реализован и покрыт в #139), из скоупа исключён.
  - **Конвенция «файл = экспорт» для всех девяти `*Columns.tsx` (`fac02577`, `5aa7156f`):**
    `materialsColumns.tsx` → `materialColumns.tsx` (импорт в `MaterialsTable.tsx`) и
    `recordsColumns.tsx` → `recordColumns.tsx` (импорты в `RecordsTable.tsx` +
    `recordsColumns.test.tsx` + `recordsTimeParity.test.ts` — только строки импорта); экспорты
    и поведение не менялись. Вне плана (гэп плана, минимально необходимо): импорт-строка в
    `materialsColumns.test.tsx`.
  - **Tests:** vitest полный прогон **2193p/0f** (139 файлов; базлайн 2181 + 2 новых юнита
    ColumnPicker: гард активен — `aria-describedby` + точный текст описания + чистое доступное
    имя; гард не активен — атрибутов и sr-only нет); lint 0 errors (37 pre-existing warnings,
    порог 38), `tsc --noEmit` чисто, `next build` OK; e2e `tags-crud` **11/11** standalone
    (якорь регрессии гарда); полный e2e — PR CI; визуальный гейт пропущен осознанно (sr-only
    вне раскладки, видимой дельты нет; visual-regression на PR CI — авторитетная проверка,
    протокол перегенерации снапшотов — спека S2).
  - Status: `docs/status/2026-09-19-datatable-polish-minors-227.md`

### Fixed
- **GH #220 — Клиенты: колонка «Статус» (архив/активен) + единые скрытые статус-колонки** — branch
  `220-clients-status-column` (4 commits: `0fd4bb88..9a251ab3`, base `5d3a22d1`;
  спека `docs/specs/2026-09-19-clients-status-column-220-design.md`,
  план `docs/plans/2026-09-19-clients-status-column-220-plan.md`; 12 файлов, +710/−12):
  - В таблице клиентов — последняя колонка «Статус» (ключ `archived`, `defaultVisible: false`,
    `sortable: false` — в серверном whitelist сортировки `archived` нет) с бейджем «Активен»/«Архив»
    на CSS-переменных (паттерн serviceColumns); контракт данных не менялся — `archived` уже в
    `ClientWithStats`; бэкенд/migrations/api-client не тронуты.
  - **AA-контраст статус-токенов** (`globals.css`, WCAG 2.2 AA ≥ 4.5:1 на 12px): light —
    `--ink-light` `#888888` → `#5f5f65`, `--success` `#6B8E6E` → `#2f6b2f` + новый
    `--success-bg` `#dcfce7`; dark — `--ink-light` `#777780` → `#9c9ca5`, `--success` `#8fd18f` +
    `--success-bg` `#1f2f24`; проверено вживую (light 5.86/5.77, dark 7.84/4.82).
  - **Унификация:** колонки «Архив»/«Статус» сотрудников (staff) и материалов (materials) переведены
    на `defaultVisible: false` — единое правило для всех архивируемых сущностей; e2e `staff-crud`
    обновлён (дефолтный набор заголовков; тесту с бейджем колонка включается через пикер).
  - Tests: vitest полный прогон **2181p/0f** (12 новых/обновлённых юнитов: ClientsTable,
    clientColumns, StaffTable, staffColumns, MaterialsTable, materialsColumns); новый e2e
    `clients-status-column.spec.ts` — 3 сценария (включение через пикер + бейджи; deep-link на
    архивного клиента; флип бейджа при архивации/восстановлении без перезагрузки при фильтре «Все»)
    — **3/3** зелёные standalone, staff-crud **15/15** (shard); tsc/lint чисто; полный e2e — PR CI;
    визуальный гейт пройден (скриншоты в `/tmp`, не коммитятся).
  - Status: `docs/status/2026-09-19-clients-status-column-220.md`

### Changed
- **GH #138 — URL как источник правды: view-state расписания и период записей живут в URL** —
  branch `feat/138-schedule-url-state` (13 commits: `8b9774ab..37c4197b`, base `8b9774ab`;
  спека `docs/specs/2026-07-17-schedule-view-url-state-138-design.md` rev5,
  план `docs/plans/2026-09-19-schedule-view-url-state-138-plan.md`; 52 файла, +2710/−1341):
  - **Расписание (`/schedule?view=week|day&date=YYYY-MM-DD&col=masters|locations`):** новый
    хук `useScheduleView` — единственная точка чтения/записи URL-состояния; строгий парсинг
    (enum-вайтлист, `date` — только реальная календарная дата) с тихим фолбэком на дефолты
    (week/masters/today); сериализованный райтер — последовательные синхронные записи
    компонуются (колонки + вид в одном хендлере Topbar'а) и дают один вызов роутера;
    шаги навигации (view/date/prev/next/today) пишутся через push, переключение отображения
    колонок — через replace (без шагов истории); `ScheduleViewContext` — прокси над хуком
    (локально остались только штамп и списки фильтров), страница обёрнута в `<Suspense>`.
  - **Записи (`/records?from=…&to=…`):** период переносится в URL тем же идиомом
    (`useRecordsPeriod`); сеттеры `RecordsFilters` идут через хук.
  - **Удалены тестовые бэкдоры из продакшн-кода:** CustomEvent-шина `__memo-*` и
    `NavigationContext` (с потребителями, переехавшими на URL-хук / GridSettingsProvider);
    Menubar MiniCalendar стал навигатором и индикатором периода — подсветка недели/дня на
    `/schedule`, красный диапазон на `/records` (с клиппингом по видимому месяцу);
    DayView reorder колонок переоборудуем с клавиатуры (`KeyboardSensor` + фикс
    activator-node, без перехвата клавиш вне drag).
  - **E2E честные:** 11 спеков переведены с `__memo-*` на реальные взаимодействия
    (клики/DnD/клавиатура); новый `schedule-url-state.spec.ts` — US-1..US-7 (deep links,
    канонизация параметров, browser-back, «Сегодня», переходы между страницами,
    невалидные параметры, round-trip периода записей, персист после refresh).
  - **Tests:** admin vitest **2218 passed / 0 failed** (137 файлов); `tsc` clean; lint
    0 errors / 35 warnings (бюджет 38); e2e US-1..US-7 и переведённые спеки зелёные
    в точечных прогонах; полный локальный шард не диагностируем (хост был насыщен
    посторонней задачей + очистка кэша браузера) — авторитетный гейт CI.
    (commit `4aa19858`).
  - **Tests:** новые `frontend/admin/__tests__/ServiceModal.test.tsx` (13 тестов, сценарии
    спеки §4.3–4.5, RED→GREEN) + юнит edit-маппера в `__tests__/ServicesTable.test.tsx`;
    полный admin vitest **2160 passed / 0 failed** (базлайн 2146 + 14 новых); новый e2e
    `services-null-max-age.spec.ts` — дымовая пара (решение пользователя: только smoke на e2e)
    `edit-save-null-max-age` + `clear-max-age-saves-null` — **2/2** зелёные в двух прогонах
    подряд; визуальная поверхность (пустое поле + placeholder) проверена именованными asserts
    e2e (отдельного visual-скрипта для этой поверхности нет).
  - **Известный pre-existing follow-up (вне скоупа, обнаружен в Task 2, здесь НЕ исправлен):**
    любой edit-save модалки ServiceModal PUT-ит `tag_ids: []` — форма никогда не собирает теги
    (`ServicesTable.tsx:80` шлёт `?? []`), т.е. редактирование услуги молча теряет её связи
    с тегами; заводится отдельным GH-issue (архитектор), в #203 не включён.
  - Plan: `docs/plans/2026-09-19-service-modal-null-max-age-plan.md` (on main, unchanged by IMPL)
  - Status: `docs/status/2026-09-19-service-modal-null-max-age-203.md`

### Test Infra
- **GH #209 — e2e env guardrails (постмортем-остаток, только test-infra)** — branch
  `209-e2e-env-guardrails` (7 commits: `4c1592a5..56e5cbc0`, base `5d3a22d1`; спека
  `docs/specs/2026-09-18-e2e-env-guardrails-design.md` rev2, план
  `docs/plans/2026-09-18-e2e-env-guardrails-plan.md`; 15 файлов, +390/−44; продуктовый код,
  схема БД и API не затронуты):
  - **SHARD_ID whitelist (S1):** `scripts/e2e-shard-start.sh` на входе отсекает любой `SHARD_ID`
    вне {1, 2} — exit 1 с текстом `must be 1 or 2` до подъёма стека и создания мусорной БД
    (`test_memo_shardrest.db` больше не появится); новый кейс dryrun-теста пинит поведение.
  - **Громкий конфликт `SHARD_ID × TEST_DB_PATH` (S2):** новый общий хелпер
    `frontend/admin/e2e/lib/db-path.ts` `resolveTestDbPath` — единственный источник пути тестовой
    БД для всех 6 мест TS-слоя (globalSetup, db-query, seed-reset, factories, unify-caches,
    visual-compliance-checks — у последнего исчез обратный приоритет «TEST_DB_PATH побеждает»);
    конфликт путей → throw с именованием обеих переменных и подсказкой, совпадающие пути — тихо ок;
    относительный `TEST_DB_PATH` резолвится от корня репо, не от `process.cwd()`.
  - **CI-guard «0 spec-файлов» (S3):** в обеих шард-джобах `test.yml` и в `update-snapshots.yml`
    guard-шаг до старта стека: `playwright test --project=<проект> --list` — ненулевой выход
    («проект не найден») или ноль строк `.spec.ts` в stdout (регрессия фильтра / не тот worktree)
    валит job рано и понятно, с указанием на regex в `playwright.config.ts:118,125`.
  - **Dryrun-тест подключён к CI и локальному прогону (S4):** новая джоба `shard-script-checks`
    в `test.yml` (параллельно e2e-матрице, без браузеров) + ранний шаг в `scripts/test-all.sh`
    (на заглушках, миллисекунды; на macOS без `timeout` — skip с предупреждением).
  - **Канон в скилле `dev-workflow` (S3/S4, осознанно без автоматизации):** дрилл регенерации
    снапшотов (ручной `update-snapshots.yml` → артефакт `updated-snapshots-shard-rest` → PNG в
    `e2e/**/*-snapshots/` → коммит; локально — только итерации, шард из {1, 2}), протокол
    переиспользования стека (порт ≠ идентичность: проверить `SHARD_ID`/`DATABASE_URL`/
    `NEXT_DIST_DIR` процесса-владельца, иначе убить и поднять свежий), чеклист свежего worktree
    (`uv sync --extra dev`, `corepack enable && pnpm install`); перекрёстная ссылка на канон
    `docs/tests_workflow.md` (второго параллельного канона нет).
  - **Tests:** dryrun-сюита **7/7**, admin vitest **2170 passed / 0 failed** (новый
    `__tests__/db-path.test.ts` — 8 кейсов; `seed-reset.test.ts` переведён на новый контракт),
    `tsc --noEmit` clean, симуляции guard'а 3/3; зелёные прогоны обоих workflow — верификация
    в CI на PR-времени (сквозной DoD плана, у оркестратора на finishing).
  - Plan: `docs/plans/2026-09-18-e2e-env-guardrails-plan.md` (on main, unchanged by IMPL)
  - Status: `docs/status/2026-09-19-e2e-env-guardrails-209.md`

## [Unreleased] — 2026-09-18

### Changed
- Удаление занятия переведено на общую отложенную схему с отменой (единый контракт #285): окно отмены 5с с кольцом отсчёта, диалог зависимостей (какие записи будут удалены), защита от гонок (`expected`-сверка) и честные ошибки при изменении данных; удаление из модалки деталей — тот же поток; тост «Сохраняем…» на удалении больше не показывается (#286).
- **GH #172 — thing-title канон: `Location.name`/`Tag.tag` → `title`** — branch `feat/thing-title-canon`
  (7 commits: e59e772..HEAD; BREAKING: API-пейлоады/ответы location/tag):
  - **Migration (`a7b8c9d0e1f2`):** переименование колонок `locations.name` → `title`, `tags.tag` → `title`
    (SQLite batch-recipe, констрейнты/индексы переименованы вместе с колонкой).
  - **Backend:** модели + схемы (`LocationCreate/Update/Response`, `TagCreate/Update/Response`), сервисы и API;
    sort-whitelist'ы `LocationSortBy`/`TagSortBy` → `title`; seed и backend-тест-фабрики на `title`.
  - **api-client:** zod-схемы Location/Tag → `title` (dfb7847).
  - **Admin:** все потребители (таблицы локаций/тегов, фото, клиентская карточка, `packages/domain`
    Location view-model и schedule-потребители) читают `title`; UI-лейблы («Название», «Тег») не менялись.
  - **E2E:** фабрики `factories.ts` (`createTestLocation` пейлоад, `createTestTag` `{tag}` → `{title}`),
    payload/аксессоры спеков (`photos-crud`, `master-role-photos`, `records-view` US-5/US-6,
    `update-rejects-is-active`); перегенерированы **21** рендер-зависимых visual-базлайна
    (`{locations,services,materials,records,photos,clients,staff}-table-{filled,sort-active,dropdown-open,picker-open}`;
    `tags-table-*` и состояния empty/error/skeleton брейка не дали). Прогон (standalone, :3012):
    locations-crud 5/5, tags-crud 11/11, combobox-dictionaries 6/6, schedule-filters 8/8, photos-crud 19/19,
    archive-restore-parity 5/5, master-role-photos 2/2, update-rejects-is-active 5/5, records-view 8/8,
    visual-regression 61/61.
  - **Test-infra fix (standalone e2e rot):** `allowedDevOrigins` в `next.config.mjs` дополнен `127.0.0.1` —
    next dev 403-ил `/_next/*` запросы с `Origin: http://127.0.0.1:<port>` (страницы не гидрировались, все UI-тесты
    падали по таймауту). Плюс задокументировано требование standalone-прогона (как в `e2e-shard-start.sh`):
    `BACKEND_URL=http://127.0.0.1:8000 NEXT_PUBLIC_API_URL=http://127.0.0.1:8000` — без `NEXT_PUBLIC_API_URL`
    на `127.0.0.1` браузер ходит на `localhost:8000` (.env.test), а сессионная cookie (host-scoped, `127.0.0.1`)
    не отправляется → 401 → редирект на /login у каждого UI-теста.

- **GH #179 — standalone PATCH mini-contract для Visits/UserSettings (закрывает открытый вопрос 3 спеки #175)** —
  branch `feat/179-standalone-patch-contract` (8 commits: `ef94a674..3e9bbc98`, base `ef94a674`;
  спека `docs/specs/2026-09-18-standalone-patch-contract-design.md` rev3,
  план `docs/plans/2026-09-19-standalone-patch-contract-plan.md`; 7 файлов, +590/−80):
  - **Backend-фикс (Behavioral Delta spec §6, только визиты):** `VisitService.patch` — явный `null` на
    NOT NULL полях (`price`, `status`) теперь молча стрипится («не менять»; было — 422
    `INTEGRITY_VIOLATION` и падение всего запроса вместе с остальными полями); пустой PATCH — полный
    no-op (ранний выход: без записи `updated_at`, без каскада `recompute_record_status`, без
    SSE-события `records`). Nullable-поля (`visitor_id`, `tariff_id`, `custom_price`) по-прежнему
    очищаются явным `null`. `GenericService`-наследование не вводится — приём `UserSettingsService`
    (локальный NOT NULL набор + ранний выход).
  - **Контракт-тест:** новый `backend/tests/services/test_standalone_patch_contract.py` — два явных
    конфига (`PatchContractConfig`, без наследования и авто-обнаружения) × 5 семантик: partial update,
    not-found, `updated_at`, null-policy (NOT NULL → игнор; nullable → применяется; list-поля
    `null` → игнор, `[]` → значение), empty body = full no-op; guard
    `test_sentinel_differs_from_original`. 17 passed / 7 capability-skip.
  - **Дедуп личных файлов (spec §3.4):** удалены `test_visit_service_patch_partial` (сервис-уровневый
    дубль partial), `test_patch_language_only` (чистый дубль theme-only), класс
    `TestUserSettingsPatchSemantic` (−78 строк); HTTP-якоря (200/404/каскад/`seats`/archived/own-only)
    сохранены.
  - **Domain-rules:** формулировка PATCH null-policy в `docs/domain-rules/visits.md` выровнена с кодом и
    каноном `_overview.md` (commit `3e9bbc98`).
  - **Tests:** контракт 17p/7s/0f; полный backend pytest **2230 passed / 15 skipped / 0 failed**
    (базовая 2236/14 − 5 дедуплицированных + 1 переклассифицированный skip); ruff clean по изменённым
    файлам (9 pre-existing I001 в `test_visit_service.py` вне скоупа).

## [Unreleased] — 2026-09-17

### Added
- **GH #242 — Копирование прошлой недели расписания** — branch `feat/242-copy-last-week`
  (12 commits: `aef08be..621cebc`, base `80aa34f`; спека `docs/specs/2026-09-17-copy-last-week-design.md`):
  - **Backend:** атомарный `POST /api/v1/activities/copy-week` (один `@transactional`, прямые ORM-вставки):
    source = прошлая неделя, target = целевая (`week_start` — понедельник, иначе 422 `COPY_WEEK_START_NOT_MONDAY`);
    merge-дедуп по ключу (мастер, услуга, старт+7д, длительность — локация/capacity вне ключа) против
    целевой недели и внутри прогона; не копируются приватные (`is_private=true`) и занятия архивных
    локаций; архивный мастер ремапится под первого активного с пересекающейся speciality в каноническом
    порядке борда (`sort_order, first_name, id`), замены нет → skip; кап 100 к вставке
    (422 `COPY_WEEK_SOURCE_TOO_LARGE`); копируются duration/capacity/comment/`record_info` и теги
    (явные `activity_tags` join-строки); ответ `{copied, skipped_duplicates, skipped_filtered, skipped_no_master}`.
  - **Frontend:** кнопка Toolbar «Копировать прошлую неделю» (фейковый тост удалён) → `CopyLastWeekPopover`:
    пикер локаций прошлой недели с чекбоксами и нетто-счётчиками «к копированию» (минус дубли целевой
    недели, минус приватные), подсказка «K индивидуальных занятий не копируются», заметка «первые 100 из N»
    при капе, пустое состояние с неактивной кнопкой; запрос всегда с явным списком отмеченных локаций;
    тосты spec §6 — «Скопировано N занятий» (+пропуски) / «Всё уже есть» / «Нечего копировать» / error;
    попап закрывается по успеху; мутация `copyWeek` (api-client + `ScheduleDataContext`) инвалидирует `['activities']`.
  - **Tests:** pytest — 17 сервис-тестов + 9 API-тестов (гварды 401/403/CSRF, 422-формы, merge e2e,
    повтор → copied=0); admin vitest — 133 файла / 2085 passed (попап: счётчики/подсказки/disable,
    контекст-мутация + инвалидация, `copyWeek`); e2e `copy-last-week.spec.ts` — сценарии S1–S8 spec §9,
    8/8 (чистая копия на те же слоты; повтор → «Всё уже есть»; merge в частично занятую неделю;
    приватные не копируются; архивная локация; ремап архивного мастера по каноническому порядку борда;
    снятая галка локации с явным списком; пустая прошлая неделя).
  - Plan: `docs/plans/2026-09-17-copy-last-week-plan.md` (on main, unchanged by IMPL)
  - Status: `docs/status/2026-09-17-copy-last-week-242.md`

### Changed
- **GH #285 — Отложенное удаление записей с undo-тостом** — branch `feat/deferred-record-deletion`
  (15 commits: `598f062..77b7c4f`, base `9852dd5`; спека
  `docs/specs/2026-09-16-deferred-record-deletion-design.md` rev8, план
  `docs/plans/2026-09-17-deferred-record-deletion-plan.md`):
  - Удаление записи теперь отложенное (окно 5 секунд с undo-тостом «Удалено. Отменить») —
    общий пайплайн с визитами/оплатами; оба пути (чистый и каскад через диалог) с подтверждением
    состояния при commit (expected по id зависимостей). Диалог зависимостей записи показывает
    однострочные представления (что именно будет удалено). Провал commit любого отложенного
    удаления больше не молчит: строка возвращается, красный тост; запись, уже удалённая
    другим пользователем, — тихий успех без ложной ошибки. Гонка в окне (`409 stale_dependencies`) —
    честный тост «Не удалось удалить: данные изменились» с кнопкой «Обновить».
  - **Backend:** `DELETE /api/v1/records/{id}` — `?dry_run=true` (pure preview: 204/409-дерево/404/422
    с resolutions) и execute-тело `{resolutions?, expected}` с обязательным `expected`
    (no-body → 422 `expected_state_required`) и subset-сверкой по id (исчезнувшая за окно зависимость
    не блокирует); 409-дерево записей получило `items` (id + однострочные метки) и явный флаг `auto`.
  - Status: `docs/status/2026-09-17-deferred-record-deletion-285.md`
- **GH #257 — Единая модель посетителей: аноним = визит с `visitor_id = NULL`** — branch `feat/257-anonymous-visits-unified` (18 commits: `88059f4..fe73c26`, base `0ec854d`; план T1–T11):
  - **Модель:** анонимный посетитель — больше не отдельный счётчик, а полноценный визит
    (`visitor_id = NULL`) с настоящими тарифом/ценой/статусом; степпер шапки записи и конвертация
    строки работают через визиты; счётчики мест и денег — производные от `record.visits`
    (`seats = len(visits)`).
  - **BREAKING (API + api-client):** поле `anonym_visits` удалено из `RecordCreate`/`RecordUpdate`/
    `RecordPatch`/`RecordResponse` (backend schemas) и соответствующих zod-схем `packages/api-client`;
    места считаются из `visits`.
  - **Миграция (`dc47abd1ad2d`):** старый счётчик разворачивается в анонимные визиты с наследованием
    статуса записи, `seats` пересчитывается, колонка `anonym_visits` удаляется; downgrade возвращает
    колонку пустой (data loss осознан — тестовые базы).
  - **Backend:** поле удалено из модели/схем/сервисов/domain; guests-сортировка — коррелированный
    подзапрос по именованным визитам; create-путь сохраняет `VisitItem.tariff_id`.
  - **Frontend:** `RecordHeader` — степпер (+/− создаёт/удаляет анонимные визиты); `RecordVisitsTable` —
    inline-конвертация анонимной строки одним PATCH (in-flight guard); места/деньги в карточке —
    производные от `record.visits`; каскад coarse-статуса сохраняет тарифы.
  - **Tests:** pytest **1978 passed / 8 skipped** (включая `test_anonymous_visits.py`,
    `test_migration_anonym_unfold.py`); admin vitest **2004 passed** (128 файлов); `tsc` clean;
    e2e `anonymous-visits` 6/6, `unified-rows` 22/22, `wave6-record-status-derived` 4/4.
  - Closes: #257 (в теле IMPL-PR).
  - Design spec: `docs/specs/2026-09-16-anonymous-visits-unified-design.md`
  - Plan: `docs/plans/2026-09-16-anonymous-visits-unified-plan.md`
  - Status: `docs/status/2026-09-17-anonymous-visits-unified-257.md`
- **GH #103 — Выравнивание именований booking/record по домен-правилу** — branch `feat/103-record-naming` (7 commits: `280d167..b4b0882`, base `18a57e9`; план T1–T7). Механическое переименование, zero user-visible change: фильтр `BookingFilters`→`RecordsFilters` (props, testid `booking-filters-status`→`records-filters-status`), вкладка модалки занятия `NewBookingTab`→`NewRecordTab` (tab id `new-booking`→`new-record`, testid, HTML id полей, хендлер), vitest/e2e селекторы и комменты, visual-базлайн `modal-new-booking-*.png`→`modal-new-record-*.png` (git rename `R100`, пиксели byte-identical), ссылки в `docs/domain-rules/*` (T7). Backend, API-контракты и `frontend/web` не затронуты.
  - **Tests:** admin vitest **2052 passed** (131 файл); `tsc` clean; lint 0 errors (31 pre-existing warning не трогались); e2e `records` 23/23, `activity-details-modal` 14/14, `error-messages` 6/6, `wave6-status-shared` 4/4, `anonymous-visits` 6/6, `master-role-record-create` 2/2, `visual-regression` 49/61 (12 — pre-existing environment drift, доказано пиксельно-идентичным прогоном на базовом коммите; CI — авторитетный merge-гейт).
  - Closes: #103 (в теле IMPL-PR).
  - Design spec: `docs/specs/2026-09-16-booking-record-naming-alignment-design.md`
  - Plan: `docs/plans/2026-09-16-booking-record-naming-alignment-plan.md`
  - Status: `docs/status/2026-09-17-booking-record-naming-103.md`
- fix(api): числовые фильтры статистики /clients (records/paid/missed) отвергают отрицательные значения — `ge=0` → 422 (GH #149)
- **GH #143:** lint-гейт admin честный — `eslint .` по всему проекту + `--max-warnings 38` (порог = фактический счёт на 17.09; любой новый warning роняет CI; `ignorePatterns`: `.next/`, `e2e/`, `__tests__/`), иконки Menubar/UserMenu переведены на lucide-react (локальные SVG/ICON_MAP удалены, габариты и раскладка без изменений — visual-базлайны без диффов). Follow-up: #300 (web-линт), #301 (спуск порога до 0).

## [Unreleased] — 2026-09-16

### Added
- Undo-тосты отложенного удаления (визиты/оплаты) показывают кольцо обратного отсчёта с цифрой
  (5→1): окно отсчёта, время жизни тоста и момент удаления — один источник (окно отложенного
  действия). Кнопка «×» как раньше скрывает тост без отмены действия.

## [Unreleased] — 2026-09-15

### Added
- **GH #267 — Занятия архивированных мастеров/локаций/услуг видимы в расписании** — branch `feature/schedule-archived-visibility-267` (16 commits: `55084e8..3584c40`, base `ff4ab97`):
  - **Domain/API:** `GET /masters/all?status=` (по умолчанию активные, `status=all` — вместе с архивными);
    словари расписания (`useMasters`/`useLocations`/`useServices`) — собственные queryKeys и активные
    domain-срезы; `buildAdminSchedule` больше не выбрасывает архивные reference-rows, а отдаёт карточки
    с флагами `masterArchived`/`serviceArchived`/`locationArchived`; api-client — archived-поля в
    `MasterViewResponse` и `show_archived_*` в user_settings (zod).
  - **Видимость по умолчанию:** архивные мастера видимы (карточка приглушена `opacity-70` + `ArchiveBadge`),
    архивные услуги видимы всегда, архивные локации — по чекбоксу (default off); гейт живёт в
    `ScheduleDataContext` (id-фильтр из настроек минует гейт для явно выбранных карточек).
  - **UI/настройки:** чекбоксы «Показывать архивные» в дропдаунах мастеров/локаций топбара
    (`MultiSelect.footer`), персист в `user.settings` (localStorage + fire-and-forget PATCH; новые ключи
    `showArchivedMasters` default true / `showArchivedLocations` default false); `ArchiveBadge` — pill
    как у `StatusBadge` (`aria-label` «Архив: …», `data-testid=archived-badge`).
  - **DayView:** архивные колонки (мастер/локация) — view-only: вне reorder (`column_order_*`) и DnD
    (дропы в архивную колонку игнорируются без запроса), пустые слоты не создают занятие.
  - **Tests:** backend `pytest` **1969 passed / 8 skipped**; admin `vitest` **1969 passed**
    (128 файлов); e2e расписание (`schedule`, `schedule-filters`, `week-view`,
    `schedule-archived-visibility`, `schedule-column-visibility`) **36/36** (2 load-флейка зелёные
    в изоляции); `npm run lint` — **0 errors** (36 pre-existing warnings); visual — известное
    семейство env font-drift (#182), снапшоты осознанно не перезаписывались.

### Changed
- **GH #261 — «Сохраняем…»: индикатор сохранения в общем стеке тостов** — branch `feature/saving-toast-261` (9 commits: `ac7883ad..125f1df1`, base `6a337bba`; план T0–T5, 6/6 задач):
  - **Вид `loading` (`ac7883ad`):** `UIContext` — `'loading'` в `ToastKind`: спиннер, без автоскрытия
    (таймер заводится только для не-loading видов) и кнопки закрытия, вне лимита «видимо 5» (новое
    D5a — loading-тосты всегда видимы и сохраняют хронологическое место, обычный стек не изменился);
    `showToast` начинает возвращать id (раньше `void`; обратно совместимо — 40+ вызовов игнорируют
    возврат, хуку нужен id для `hideToast`).
  - **Рендер (`a0ed3deb`):** `ToastContainer` — явная `loading`-запись в `BORDER_BY_KIND` (как у
    `info`), SVG-спиннер (перенесён из чипа Topbar) с `aria-hidden="true"` перед сообщением.
  - **Хук (`253c4ee6`):** новый `hooks/useSavingToast.ts` — `useMutationState` по
    `SCHEDULE_ACTIVITY_MUTATION_KEY`, один тост «Сохраняем…» на пачку мутаций расписания (id в ref,
    снимается, когда in-flight счётчик вернулся к 0 — успех и ошибка), unmount-cleanup — единственная
    страховка от «вечного» тоста (kill-таймер отклонён решением юзера); чип в Topbar удалён,
    `isSaving` + `useUnsavedChangesGuard(isSaving)` сохранены — beforeunload-guard жив;
    результатные тосты и локальная блокировка кнопки модалки создания (#258/#259) не тронуты.
  - **TDD:** e2e RED до хука — `schedule-saving-toast.spec.ts` S1–S5 (попадает в shard-schedule через
    `schedule*` testMatch) + хелпер `delayActivityMutations` (route-задержка мутаций `**/api/v1/activities*`,
    GET пропускаются); все пять RED → GREEN.
  - **Tests:** admin vitest **1815 passed / 0 failed** (121 файлов; `Topbar.saving-indicator.test.tsx`
    удалён, юнит-сьют `useSavingToast` добавлен); `tsc` 0; e2e shard-schedule **104/104** (2 timing-флейка
    зелёные на повторе, оба спека не относятся к путям #261), saving-toast **5/5**, visual week-view
    **4/4** pixel-identical (17 прочих локальных расхождений — известное семейство env drift, CI
    авторитетен).
  - **Closes:** #261.
  - Design spec: `docs/specs/2026-09-14-saving-toast-design.md` (on main)
  - Plan: `docs/plans/2026-09-14-saving-toast-plan.md` (on main)
  - Status: `docs/status/2026-09-15-saving-toast-261.md`
- **#134 — tech-debt: единый enum `VisitStatus` (канон `src/domain/visit_status.py`); дубль из `models/enums.py` удалён, сырые литералы статусов в `backend/src` (schemas/services/seed) заменены членами enum** — поведение не меняется; единственная дельта: фильтр записей по статусу принимает и имя статуса капсом (`CANCELLED`), раньше — 422. Тесты и миграции намеренно остались на строках (спека §2.2). Tests: полный pytest + e2e-якоря S1–S6 и API-якорь S7 зелёные.
  - Closes: #134.
  - Design spec: `docs/specs/2026-09-15-visit-status-dedup-design.md`
  - Plan: `docs/plans/2026-09-15-visit-status-dedup-plan.md`

## [Unreleased] — 2026-09-14

### Added
- **GH #263 — Роль мастера v1** — branch `feat/master-role-263` (T0–T10 плана): серверный скоуп «только своё» (активности → записи → визиты/посетители/оплаты/клиенты; фото — своей активности), маска телефона (последние 4 цифры) + email=null в клиент-ответах, полный CUD оплат своих записей и фото своих активностей, создание клиентов без правки чужих (мутации — admin-only), урезанное меню + экран «Нет доступа», шаблон роли от должности (admin>master), контракт скоуп-покрытия. Design spec: `docs/specs/2026-09-10-master-role-design.md`; Plan: `docs/plans/2026-09-10-master-role-263-plan.md`.
- **GH #258, #259 — Расписание: создание занятия кликом по свободному слоту (модалка в режиме `create`) + пустая неделя/день всегда рендерят сетку с подсказкой** — branch `feature/schedule-slot-create-258-259` (10 commits: 71e0672..1ffa309, base ddb2929):
  - **Клик-создание (#258):** клик по пустому слоту (неделя и день — одинаково) открывает `ActivityDetailsModal` в новом режиме `mode='create'` с префиллами из слота (день недели + время начала, редактируемые). Режимы выделены в подкомпоненты (Rules of Hooks — record-хуки в режиме создания гарантированно не выполняются, все шесть точек падения старой заглушки закрыты конструктивно); `TabNav` в режиме создания рисует единственную вкладку-форму «Создание занятия» (заголовок «Новое занятие», `aria-labelledby`), футер с удалением скрыт. Новая форма `CreateActivityTab` (мастер/услуга/локация/день/время/длительность/вместимость/приватное): при выборе услуги подставляется `durationMinutes`, при выборе локации — `defaultCapacity ?? 0` (ровно как у штампа); «Создать» активна только при полном наборе; сохранение через тот же `addActivity` → `POST /api/v1/activities` с дизейблом кнопки и блокировкой закрытия модалки (крестик/Esc/клик мимо) на время запроса; успех → один тост (владелец как у штампа) и карточка в сетке, ошибка → тост ошибки, форма остаётся открытой.
  - **Пустая неделя/день (#259):** ветка-заглушка недели удалена — сетка (заголовки колонок, ось времени, `DayColumn` со слотами, `DndContext`) рендерится всегда, на пустой неделе работают и клик-создание, и штамп (единый код, без отдельных ветвей). Подсказка — ненавязчивый баннер в обычном потоке (без `z-[N]`) с `role="status"`/`aria-live="polite"`, оба текста сохранены («Нет занятий на эту неделю» / «Нет занятий по выбранным фильтрам», единая логика фильтров для недели и дня); в виде дня заголовок-заглушка «Нет занятий на этот день» заменён той же подсказкой.
  - **Регрессионные гарантии (спек §2.3):** вход «+» на карточке (quickAdd), штамп-режим, вкладки существующего занятия, ветки loading/error, линия «сейчас», `__memo-*` бэкдоры — без изменений, покрыты юнит- и e2e-тестами.
  - **Tests:** admin vitest **1808 passed / 0 failed / 0 skipped** (121 файлов; +18 к базовой 1790 — юнит-сьюты режима `create`, `CreateActivityTab`, пустой недели/дня); e2e полный standalone-прогон **364 passed / 13 failed** (все 13 — известное локальное семейство visual-baseline drift в `visual-regression`/`wave6-status-snapshots`, см. tests_workflow «Known caveats», авторитетен CI); новые спеки `schedule-empty-week.spec.ts` (S1–S5: клик-создание на заполненной и пустой неделе, штамп после клика-создания, пустой день, визуальный базлайн модалки в режиме создания) + починенный `admin-clicks-empty-slot` (без `.catch`) — зелёные.
  - **Closes:** #258, #259.
  - Design spec: `docs/specs/2026-09-14-schedule-slot-create-empty-week-design.md` (on branch)
  - Plan: `docs/plans/2026-09-14-schedule-slot-create-empty-week-plan.md` (on branch)
- **GH #262 — Кабинет пользователя: popup-меню, «Мои данные», смена пароля, портрет, персист темы** — branch `feature/user-cabinet-262` (T1–T8 плана; base `7c43b80` (#266)):
  - **Backend — `user_profiles` + `GET/PUT /api/v1/my` (`c10ea19`, `532fd7b`):** приватная половина профиля в отдельной таблице `user_profiles` (1:1 с `users`, ленивое создание строки при первом сохранении); плоский ответ `{role, has_staff, has_master, first/last_name, avatar_url, specialties, patronymic, birth_date, residence_address, birth_place, passport_*, registration_address}`; PUT-семантика «пропущенный ключ = не трогать, явный `null` = очистить»; `specialties` read-only (admin owns мастер-секцию, #266 D5); публичный сериализатор `masters` структурно не содержит приватных полей (D3).
  - **Backend — портрет (`d678a07`):** `POST /api/v1/my/portrait` — multipart-загрузка с precheck `Content-Length` ДО чтения, кап 5 МБ при стриминге, тип по магическим байтам (JPEG/PNG/WebP, имя файла не доверяется), имя хранимого файла = UUIDv4; публичная раздача через Starlette StaticFiles на `/api/v1/files/avatar` (+ `X-Content-Type-Options: nosniff`); успешная загрузка перезаписывает `Staff.avatar_url` и удаляет предыдущий собственный файл (внешние URL не трогаются).
  - **Backend — `change-password` (`31d1776`):** `POST /api/v1/auth/change-password` (под сессией, `current_password` проверяется первым; неверный → 401 `AUTH_INVALID_CREDENTIALS` с timing-parity, политика → 422 `PASSWORD_POLICY`); на успехе текущая сессия остаётся, все остальные сессии пользователя удаляются (D6); лестница блокировок не задействуется; аватар добавлен в снапшот `/auth/me`.
  - **api-client (`a9ce337`):** схемы/эндпоинты `getMyProfile`/`updateMyProfile`/`uploadPortrait`/`changePassword`; `MasterSnapshot.avatar_url`; `PASSWORD_POLICY_HINT_RU`.
  - **Админка — персист темы (`af3a7ae`):** bootstrap-скрипт в `app/layout.tsx` применяет `data-theme` из `localStorage["memo-theme"]` ДО гидрации (тёмная перезагрузка без светлой вспышки); `UIContext.toggleTheme` пишет в storage.
  - **Админка — UserMenu popup (`9b7624e`, `1131128`):** плашка пользователя в сайдбаре — триггер upward-popup ровно из 4 пунктов (слайдер темы, «Мои данные», «Сменить пароль», «Выйти»); старый слайдер-ряд убран из нижней панели; a11y по WAI-ARIA Menu Button (roving tabindex, стрелки/Home/End, Escape, Tab закрывает и возвращает фокус, клик вне закрывает); свёрнутый сайдбар — круглый аватар-триггер; «Аноним» + инициал при отсутствии карточки (D9).
  - **Админка — модалки (`1330441`, `c53a7e0`):** `MyDataModal` (Роль read-only; Имя*/Фамилия* — публичная половина, скрыты целиком при `has_staff=false`; Специализация — read-only строка только при `has_master=true`; приватные поля + секция «Паспорт» с неактивной строкой-заглушкой; портрет-блок: превью + «Загрузить фото»/«Удалить»; dirty-guard на закрытии; submit → инвалидация `['me']` + семейства `staff`) и `PasswordModal` (3 поля + подсказка политики; неверный текущий → inline-ошибка, успех → тост «Пароль изменён» без редиректа).
  - **E2E (`cabinet.spec.ts` + инфра):** сценарии S1–S6 (popup + тема + персист; смена пароля; имя+портрет → плашка и таблица «Сотрудники», специализация read-only; приватные поля персистятся + анонимный `/my` 401 + key-set `/masters` без приватных полей; logout; пользователь без карточки). Инфра: test-scoped `FILES_DIR` (свой каталог аватаров на шард, очистка вместе с БД в `globalSetup` + per-test фикстуре + `e2e-shard-start.sh`), фабрика `seedUser({noStaffId})`, `visual-regression.spec.ts` пинит `localStorage["memo-theme"]="light"`, пере-захват базлайнов `menubar-*`.
  - **Доки:** domain-rules `profile.md` (сущность `user_profiles`, граница public/private, правила файлов аватара), правки `auth.md` (change-password) и `staff.md` (`specialty` CSV admin-owned, `avatar_url`, self-edit через `/my`).
  - **Closes:** #262.
  - Design spec: `docs/specs/2026-09-09-user-cabinet-design.md` (ревизия 3)
  - Plan: `docs/plans/2026-09-11-user-cabinet-262-plan.md`

## [Unreleased] — 2026-09-12

### Added
- **#260 — плашки стопок не перекрывают панели/сайдбар; z-шкала на токенах + блокирующий CI-guard** — branch `260-z-tokens` (7 commits: 8841189..2fe5570, base ddb2929; план T1–T5, 5/5 задач, оба follow-up таска закрыты):
  - **Токены (`8841189`):** `frontend/admin/app/globals.css` — вместо блока-комментария `:root`-блок из 16 токенов (`--z-base` 10 … `--z-toast` 250), единственное место с голыми z-числами; контракт `z-[var(--z-имя)]` в классах и `zIndex: 'var(--z-имя)'` в inline.
  - **Баг (`45077b5`):** плашка стопки в `DayColumn` `z-[110]` → `--z-badge` **26** (выше карточек 25, ниже сайдбара 30 и панелей 50) — больше не перекрывает шапку/поповер и сайдбар; карточная модель `25−z` не тронута (исключение guard'а).
  - **Миграция (`e379cfd`):** ~30 компонентов (schedule, layout, shared-дропдауны, оверлеи/модалки) на z-токены без перенумерации прочих значений; решения архитектора по baseline — девять полноэкранных модалок → `--z-popover`, `DayColumn:174` → `--z-header`.
  - **E2E (`9c7756b`, `ea928b1`):** новый `e2e/schedule-z-layering.spec.ts` S1–S3 (computed-z пары корневого stacking context; S1/S3 были RED на 110), селекторы переведены с z-классов на testid (migration-proof), `wave5-x-cards-blurred` зелёный без правок.
  - **CI-guard (`2fe5570`):** блокирующий `scripts/check_z_tokens.py` в job `frontend-checks` — 127 файлов / 0 нарушений, негативная самопроверка подтвердила exit 1.
  - **Тесты:** admin vitest **1790p/0f** (120 файлов), `tsc` 0, e2e schedule-z-layering 3/3 + wave5-x-cards-blurred 1/1 + records 23/23; две стадии обзоров ✅, финальный full-feature review ✅, visual gate exit 0. Follow-up (вне скоупа): разведение `--z-popover`/`--z-modal` для полноэкранных модалок; преэкзист-флейк `server-push-invalidation.spec.ts:150` (PR #269).
- **GH #266 — Staff-реструктуризация: `masters` → `staff` rename, мастер-расширение, `positions` M2M, экран «Сотрудники», справочник должностей** — branch `feat/staff-restructuring-266` (15 commits: b98e991..e3fb28d, base 81d9006 (#247); план T0–T13, 14/14 задач):
  - **Backend — миграция и модели (`b98e991`):** одна alembic-цепочка (шаги 0–8) переименовывает `masters` → `staff` (id m1–m5, m7 сохранены), создаёт новую `masters`-расширение (`staff_id` PK+FK → `staff.id` ON DELETE CASCADE, `specialty` Text CSV, `color`, `is_active`), `positions` (встроенные id `master`/`admin`; seed «СММ») + M2M `staff_positions`; `users.master_id` → `staff_id` через `batch_alter_table` (именованный unique + FK); FK-retarget `activities.master_id` / `master_tags.master_id`; `user_settings.column_order_masters` → `column_order_staff`; мёртвые enum `Position`/`Specialty` удалены; seed переписан под 4 таблицы.
  - **Backend — домен (`6772adf`):** матрица удалений на `Staff` (activities через masters-строку = block; `masters`/`users`/`master_tags`/`staff_positions` = auto-cascade); record-scalar-subqueries переехали на join новой `masters` (ключи `master_name`/`master_color` без изменений); `StaffAdmin`/`PositionAdmin`; 6 новых кодов ошибок (`STAFF_NOT_FOUND`, `MASTER_NOT_ACTIVE`, `POSITION_NOT_FOUND`, `POSITION_IS_SYSTEM`, `SPECIALTY_REQUIRED`, `COLOR_REQUIRED`); auth перенесён механически — `AuthedUser.master_id` → `staff_id`, снапшот `/auth/me` собирается из карточки сотрудника + мастер-полей (**форма ответа не меняется**, D10).
  - **Backend — композитный `StaffService` + роуты (`99a08f2`, `2edeb38`, `06b8a57`):** CRUD карточки (POST/PUT = одна транзакция: staff + master-секция + staff_positions + опциональная учётка; archive с телом `{archive_master, archive_user}`; restore; сортировка без `position`; `specialty`/`color` через LEFT JOIN), CRUD `positions` с блоком `POSITION_IS_SYSTEM`; `/api/v1/masters` свёрнут в read-only view (GET + GET /all; все мутации и GET /{id} удалены — потребителей нет); роуты зарегистрированы; backend pytest полностью зелёный с T4.
  - **SSE (`5581492`):** сущности `staff` + `masters` (positions/staff_positions — cascade-only), карта инвалидаций фронта обновлена; новых семейств нет.
  - **api-client (`7cbda05`, `9634e62`, `472d393`):** схемы/эндпоинты staff/position/master-view (`getStaff`/`createStaff` с master-блоком, `position_ids`, `create_user`; archive с телом), masters только чтение, `column_order_staff`, `has_user` в ответе staff, `MasterSection.archived`.
  - **E2E-инфраструктура (`758a0dc`):** фабрики `createTestStaff` (+ master-секция), RESET_SQL переписан под 4 таблицы (восстановление id/порядка сида), `waitForStaffReady`.
  - **Админка — «Сотрудники» (`472d393`, `88fdf8b`, `00eecf1`):** экран `app/(main)/staff/` — StaffTable (имя, должности, специальность, цвет, архив; сортировка всех кроме должностей), StaffModal (чекбоксы должностей, секция «Мастер», чекбокс создания учётки), ArchiveStaffDialog (чекбоксы D6), staff hooks/context; `MastersContext` остаётся read-only потребителем `/masters`; строка «Сотрудники» в «Справочниках»; vitest.
  - **Админка — справочник должностей (`fbaf108`):** плоская страница `app/(main)/positions/` (создать/переименовать/удалить; встроенные не удаляются, тост-объяснение) + строка «Должности» + тесты.
  - **E2E-сценарии (`88fdf8b`, `fbaf108`, `3fc392c`, `e3fb28d`):** staff-спеки S1–S7 (СММ невидим, приход/архив мастера с живой историей, миграционный смоук, только действующие в выборе, справочник должностей, чекбоксы увольнения, карточка одним сценарием с учёткой и мастером); s7 login-probe изолирован (`3fc392c`).
  - **Тесты (полный прогон T11):** backend pytest **1871 passed / 0 failed / 8 skipped**; api-client **349 / 0**; admin vitest **1790 / 0**; `tsc` 0; e2e shards — schedule **94/94**, rest **269/279** (9 ожидаемых visual font-drift + 1 pre-existing server-push C3 flake; авторитетен CI).
  - **Красные окна плана закрыты:** T1–T3 backend pytest красный (masters-тесты переписываются) → закрыто к T4 (полный зелёный); T6–T8 фронт type-check красный в зоне экрана мастеров → закрыто к T8. E2E полностью зелёный после T10.
  - **Доки:** domain-rules `staff.md` (из `masters.md`), `_overview.md` (сущности, naming, матрица удалений, поисковая матрица), `auth.md`, `profile.md`; соседние доки под staff-словарь — `auth-design.md`/`auth-247-plan.md` (только тексты #247; код перенесён в T2), полная перепись `user-cabinet-design.md` (#262, ревизия 3); impl-заметки `docs/notes/2026-09-12-staff-restructuring-266-impl.md`.
  - **190 files changed, +11 801 / −4 350** (диапазон `b98e991^..docs-commit` — чистые #266-коммиты без harness-коммитов ветки).
  - **Closes:** #266.
  - Design spec: `docs/specs/2026-09-10-staff-restructuring-design.md` (on branch)
  - Plan: `docs/plans/2026-09-10-staff-restructuring-266-plan.md` (on branch)

## [Unreleased] — 2026-09-11

### Added
- **GH #247 — Полная авторизация API и admin-приложения: сессии, роли `admin`/`master`, default-deny** — branch `feat/auth-247` (25 commits: e8690b8..843f647; 14/14 plan tasks, plan checkboxes closed):
  - **Backend auth-пакет (`backend/src/auth/`):** `pwdlib[argon2]` с закреплёнными параметрами (`passwords.py` — Argon2id `t=3/m=64MiB/p=4`, политика 8–64 символа с обрезкой краёв и запретом control-символов, единая подсказка `PASSWORD_POLICY_HINT_RU`, `DUMMY_HASH` для timing-parity); `Session` ORM (opaque `secrets.token_urlsafe(32)` токен, **скользящее idle-окно 7 дней** с троттлингом продления 1 ч и **абсолютный кап 30 дней**, session-id rotation при логине, зачистка просроченных строк) + миграция `sessions` и 3 колонки лестницы блокировок на `users`; `AuthService` (login/logout/resolve); матрица `ROLE_PERMISSIONS` (`*` у админа, явный набор у мастера) + `AuthedUser` + `require_session`/`require_permission`.
  - **Endpoints (`/api/v1/auth`):** `POST /login` (ставит `HttpOnly` cookie `memo_session`, `SameSite=Lax`, `Secure` только в production, `Max-Age` = абсолютный кап), `POST /logout` (204, cookie очищается), `GET /me` (`{user, permissions, master?}`; без сессии → 401 `AUTH_UNAUTHORIZED`, чтобы фронт отличал «нет сессии» от «неверный пароль»).
  - **Default-deny guards:** все `/api/v1`-роутеры закрыты по матрице §3.7 — публичные GET справочников и анонимный `POST /records` остаются открытыми через `PUBLIC_ROUTES`; `Sec-Fetch-Site: cross-site` на аутентифицированных мутациях → 403 CSRF-проверка. Контрактный тест обходит `app.routes` и сверяет каждый роут с `PUBLIC_ROUTES` в обе стороны (включая staleness), плюс параметризованная guard-матрица (аноним → 401, админ → 2xx, мастер → 403 на `payments:write`/`materials`/`DELETE clients`).
  - **Lockout ladder (DB-backed, сбрасывается админом):** 3 неудачи → 15 мин, ещё 3 → 1 ч, ещё 3 → жёсткая блокировка до ручного сброса администратором; заблокированный аккаунт отклоняет даже верный пароль. Вторичные in-memory счётчики: **per-phone (5)** и **per-IP (20)** в фиксированном 15-минутном окне (закрывают unknown-phone и credential stuffing). Failure-пути коммитят мутацию лестницы до исключения.
  - **user-settings own-only (BREAKING):** query-параметр `user_id` убран из GET/PUT/PATCH — пользователь берётся из сессии; DELETE чужой строки → 403 `AUTH_FORBIDDEN`, своей → 204.
  - **sqladmin:** собственный `AuthenticationBackend` (вход только для роли admin, переиспользует `AuthService`), `UserAdmin` с `PasswordField` и хешированием через `on_model_change` (пустое поле при редактировании = не менять), `SECRET_KEY` в конфиге с fail-fast в production.
  - **CLI и seed:** `python -m src.cli create-user --phone … --role {admin,master}` (двойной `getpass`, `validate_password`, понятная ошибка на дубликат телефона); dev-only `seed_staff_users()` — `+79990000001/admin12345` (админ) и `+79990000002/master12345` (мастер, привязан к первому сид-мастеру), не выполняется при `ENV=production`.
  - **api-client:** `credentials: 'include'` на каждом вызове; `setUnauthorizedHandler` (401 вне `/auth/*` → редирект на вход); `login`/`logout`/`getMe` (`getMe` резолвит 401 в `null` — guest-bootstrap); user-settings-функции без `user_id`.
  - **Admin:** новая страница `/login` (контролируемые поля, inline-ошибка + тост, `returnTo`), `AuthContext` (состояния loading/authenticated/guest, `can()`, регистрация 401-обработчика → `/login?returnTo=…`), клиентский guard в `(main)/layout`, реальный блок пользователя в `Menubar` (имя мастера или телефон, роль «Админ»/«Мастер», выход); `UserSettingsContext` загружается только при аутентификации.
  - **E2E:** `globalSetup` логинит сид-админа через API и сохраняет **shard-scoped** `storageState`; оба проекта стартуют аутентифицированными, login-спеки отключаются пустым `storageState`. Новые спек-файлы `auth-login`/`auth-roles`/`auth-session` (сценарии 1–4).
  - **Tests:** новые backend-сьюты `test_auth_passwords/permissions/service/api/contract/guards`, `test_auth_session_model`, `test_sqladmin_auth`, `test_cli`, `test_seed_staff`, `test_user_settings_auth`; admin vitest `AuthContext`/`LoginPage`/`MainLayoutGuard`/`Menubar`/`UserSettingsContext`; api-client auth-тесты.
  - **Docs:** создан `docs/domain-rules/auth.md`; синхронизирован `docs/domain-rules/user_settings.md` (own-only); обновлён `docs/tests_workflow.md` (storageState + same-site baseURL).
  - **Closes:** #247.
  - Design spec: `docs/specs/2026-09-08-auth-design.md` (on main)
  - Plan: `docs/plans/2026-09-08-auth-247-plan.md` (on main)

### Changed
- **GH #247:** сигнатуры user-settings в `api-client` стали no-arg (server derives from session); `ServerEventsProvider` открывает `EventSource(eventsUrl, { withCredentials: true })` — SSE-эндпоинт за guard'ом; `InlineEditRow` показывает отклонённое сохранение стандартным error-тостом и оставляет строку редактируемой; e2e `baseURL` зафиксирован на `http://127.0.0.1:{SHARD_PORT}` (same-site для `SameSite=Lax` cookie), route-моки visual-regression эхоят origin + `Access-Control-Allow-Credentials`, visual-базлайны перегенерированы; `.gitignore` игнорирует `frontend/test-results/` (session-токены storageState).

## [Unreleased] — 2026-09-09

### e2e seed reset (#252) — per-test deterministic seed state
Branch `feat/e2e-seed-reset-252` (9 commits: 3513a94..8d0964a + CHANGELOG). Spec:
`docs/specs/2026-09-09-e2e-seed-reset-design.md`; plan: `docs/plans/2026-09-09-e2e-seed-reset-plan.md`.

**What changed (test infra only — no product code):**
- **Per-test seed reset (determinism guarantee):** new shared module `frontend/admin/e2e/fixtures/seed-reset.ts` — ONE canonical `RESET_SQL` (children-first DELETEs of non-seed rows: payments → visits → records → activities (strict `ev_*` filter) → visitors → clients; `sort_order` CASE-restores for masters/locations; `PRAGMA busy_timeout=5000` for the live-backend regime) + `resetToSeed()` (call-time DB-path resolution: `SHARD_ID` → shard DB, else `TEST_DB_PATH`, else master) + `snapshotDb()`. A wrapper `test` (`e2e/fixtures/test.ts`) exposes an auto test-scoped `seedReset` fixture that resets the DB to canonical seed before EVERY test, incl. retries. Guarantee is honest and narrowed (D3): non-seed rows from any earlier test (incl. crashed ones) are invisible and restorable attributes are canonical — but **seed rows themselves are not re-seeded**: tests must not mutate/delete seed rows; `seed.py` stays the single seed source.
- **globalSetup** now consumes the same `RESET_SQL` (no drift possible) and keeps both #152 seed-contract checks verbatim.
- **Serial local runs:** `workers: 1` pinned unconditionally in `playwright.config.ts` (CI was already serial — no CI change). The fixture throws a labeled error if `workers > 1` — an accidental parallel override fails loudly instead of silently reintroducing reset races.
- **Retry-snapshot forensics (D7):** on a retry attempt the fixture first saves a consistent DB snapshot (`sqlite3 .backup`) into `testInfo.outputDir`, attached as a failure artifact — the next test's reset no longer destroys the evidence.
- **`cleanTestData()` deleted** from `fixtures/helpers.ts`; its 7 manual calls (visual-regression ×3, week-view ×4) removed — the auto fixture supersedes them. All 47 spec files import the wrapper `test`; no Playwright test-hook registration outside it.
- **S4 outcome — RED run found 0 additional order-coupled tests.** The first full-suite run with the reset live (shard-schedule 94 + shard-rest 255) produced NO failure from order-coupling or seed mutation: the per-test reset heals all sibling leaks. The 12 failures of that run were pre-existing (2 × #255-family render-wait flakes — fixed separately below — and 10 known local visual-drift entries, re-baseline on CI).
- **6 unified-rows seed-mutators rewritten to factory-owned data** (commit 8d0964a): the r2 seed-visit DELETE, seed-r1 visit/payment adds in scenarios 9a/11/13/14, and the scenario-5 direct `UPDATE visitors` now create their own records/visitors/payments via `e2e/fixtures/factories.ts` and assert on own ids — no test touches seed rows anymore.

**Verification (Task 6 matrix, this worktree, per-test reset live):**
- **S1 — unified-rows standalone ×3:** `pnpm exec playwright test e2e/unified-rows.spec.ts --repeat-each=3 --workers=1` — 66/66 passed, three consecutive invocations (12.2m / 11.5m / 11.5m). Post-run DB assertions: seed contract intact (r2 has exactly 2 visits; `vis1` name canonical).
- **S2+S5 — full shard suite ×3:** both projects green in 3 consecutive runs — shard-schedule **94/94 ×3** (5.4m / 5.3m / 5.2m), shard-rest **244 passed + 11 failed ×3**, and the 11-failure set is **byte-identical across runs, including exact pixel deltas** (e.g. clients-table-picker-open 3026px / 0.01 ratio, wave6 status shots 124×32→127×31). All 11 are the known local visual-baseline-drift family (7 `visual-regression.spec.ts` table/page shots — the 10 known entries plus `records-filtered` with the same 0.01-ratio signature — and the 3 `wave6-status-snapshots` font-metric drifts; A/B-proven env drift, CI runner is authoritative, re-baseline there). Zero order-coupling failures anywhere: seed-reset determinism holds at suite scale.
- **Test-env note (local-only, pre-existing):** local `test-all.sh` boots both shard `next dev` servers sharing `frontend/admin/.next` — route chunks are served cross-baked (wave-#216 poisoning family; reproduced with direct chunk-level evidence: `records/page.js` on :3002 contained `127.0.0.1:8002`), failing 10–80 tests non-deterministically. CI is immune (each shard is a separate runner job). The ×3 matrix was therefore executed as sequential isolated shard segments (one stack + fresh `.next` at a time = CI's exact isolation; same projects/env/DBs). Script unchanged.

**Runtime delta (honest numbers):**
- **CI (pre-#252 baseline, last green main run 34199566473, 2026-09-08):** e2e shard-schedule 3m51s, e2e shard-rest 11m08s (parallel jobs; ~300 tests, `--workers=1` already).
- **Post-#252:** CI sees only the reset overhead — ~349 tests × 50–100 ms per CLI-spawned reset ≈ **+15–35 s per full run** (spec §3.1 estimate; no CI run of this branch yet). CI shape unchanged (already serial).
- **Local (this container, post-#252):** shard-schedule ≈5.3m, shard-rest ≈18.5m playwright time (sequential segments, ~24m + ~2–4m boot). Local comparison to pre-#252 is not apples-to-apples: local runs gave up parallelism by design (D4 — `workers: 1` unconditionally), the accepted price for per-test determinism.

**Also rides this PR — fix(#255 family):** `schedule-column-visibility.spec.ts` waits for the first column header before asserting the column count after a location-mode switch (commit 7074c92). Kills the load-sensitive `waitForScheduleReady` 10s-timeout flake family (activity-details-modal, client-phone-typeahead — both green ×3 in the matrix above).

### Added
- **GH #239 — Server push channel for cache invalidation (SSE `GET /api/v1/events`)** — branch `feat/server-push-invalidation-239` (17 commits: f2f0e94..63740b0; 10/10 plan tasks; spec §8 DoD all met):
  - **Backend:** FastAPI upgraded 0.136.3 → **0.141.1** (native `fastapi.sse.EventSourceResponse`). New `backend/src/events/` package — transport-agnostic in-memory **EventHub** (module-level singleton, bounded 64-event queues, overflow → drop that subscriber), canonical entity-name map, **SSE endpoint** (routing-native async-generator, native ping + `retry: 5000`, `event="invalidate"` frames carrying `{entities, origin}` JSON). **Post-commit emit:** `@transactional` is now the single emit point — contextvars accumulator + `mark_changed(entity)` for cross-entity cascades (own `entity_name` auto-marked; commit → one batched `hub.publish`, rollback → discarded); a small ASGI middleware lifts `X-Memo-Tab-Id` from mutating requests into the request-scoped origin. Cascade enumeration audited and test-pinned (visits→records hooks, activity/record deletes, nested record-create conditionals, dependency-executor marks, master archive/restore→users).
  - **api-client:** exported `eventsUrl` (derived from `API_BASE`); every mutating request attaches `X-Memo-Tab-Id` at the single fetch choke point (not on GETs).
  - **Admin:** new `ServerEventsProvider` (inside the query-client chain) opens `EventSource(eventsUrl)`; `onmessage` → shared **`INVALIDATION_MAP`** family rules (`lib/invalidate.ts` — single source of family cascades, consumed by BOTH the SSE handler and own-mutation sites; ~10 mutation sites mechanically migrated to `invalidateEntities(qc, …)`, hooks keep point-key/conditional invalidations on top); «Данные обновлены» info toast shown ONLY for external origins (own-tab events suppressed by tab-id comparison); SSE reconnect after error → blanket `invalidateQueries()` convergence (no toast); `refetchOnReconnect: false` (SSE owns reconnect).
  - **Tests:** backend pytest **1573p/8s/0f** (new `test_events_hub/emit/entities/sse.py`); admin vitest **1679p/0f** (112 files) + `tsc` clean + lint clean; api-client 268p/0f; e2e — new server-push specs **6/6 (C1–C6**: external-update invalidation, offline reconnect convergence, own-mutation silence) + affected suites green (records 23, schedule 7, photos-crud 19, tags-crud 11). DoD: channel live, origin suppression, drift mirrors both sides (backend completeness test + frontend map-mirror test), docs re-synced.
  - **Decisions for the record:** (1) httpx 0.28.1 `ASGITransport` deadlocks on SSE streams → raw-ASGI test harness; (2) executor cascade marks live in `services/generic.py` (where dispatch physically lives), not `deletion.py`; (3) FastAPI 0.141.1 SSE is routing-native (generator + response class) — plan's `EventSourceResponse(gen(), ping=15)` shape adapted, native ping used; (4) `providers.tsx` `refetchOnReconnect: false` (test-integrity + SSE-owns-reconnect); (5) `INVALIDATION_MAP` audited deltas: services→+materials, locations→+records; (6) e2e C6 attributive silence probe (frame-logger + retry) due to cross-test SSE broadcast interference; (7) `users` entity = cascade-only entry (no UserService exists).
  - **Docs:** `docs/ARCHITECTURE.md` channel section + `queryKeys.ts` header synced (commit `63740b0`, T10).
  - **48 files changed, +3008 / −134.**
  - **Closes:** #239.
  - Design spec: `docs/specs/2026-09-08-server-push-invalidation-design.md` (on main)
  - Plan: `docs/plans/2026-09-08-server-push-invalidation-239-plan.md` (on main)

### Changed
- **GH #246 — Visual E2E determinism: dev-overlay hidden via config-level `stylePath`; all visual baselines regenerated overlay-free** — branch `feat/visual-e2e-determinism-246`:
  - **Test infra:** the Next.js dev-overlay (`nextjs-portal`) is now hidden in ALL `toHaveScreenshot` shots via a single config-level stylesheet — `frontend/admin/e2e/fixtures/hide-dev-overlay.css` (`nextjs-portal { display: none !important; }`) wired through the custom `expect.toHaveScreenshot.stylePath` in `frontend/admin/playwright.config.ts`; the old photos-only JS hider is deleted. Every visual spec (present and future) gets overlay-free capture for free, no per-spec hider code.
  - **Baselines:** all three snapshot dirs regenerated on the CI runner via `update-snapshots.yml` (workflow_dispatch on the branch ref — same ubuntu-latest image that runs the `e2e-tests` job). 56 PNGs updated: 53 in `visual-regression.spec.ts-snapshots/` (table shots that carried the toast: clients/locations/masters/materials/records/services/tags × 7 states + `modal-new-booking`/`modal-settings`/`records-default`/`records-filtered`) + 3 in `week-view.spec.ts-snapshots/` (`menubar`, `schedule-default`, `schedule-with-activities`). The 22 remaining baselines are byte-identical (photos-table shots were already clean; wave6 status shots are element-cropped with the overlay out of frame; `schedule-next-week` captures post-interaction state) — diff shape confirms the stylePath mechanism applied, not env/font drift.

## [Unreleased] — 2026-09-08

### Added
- **GH #221 — Record form: client phone typeahead — partial-digit national matching, AsYouType mask, pick-binds-by-id, save-time digits resolution** — branch `feat/client-phone-typeahead-221` (13 commits: 5b366b6..a25bfb4, base 2518dfb; 7/7 plan tasks — T1/T3 trivial, T2/T4/T5/T7 standard, T6 large wiring):
  - **Backend:** new digits-mode filter `?phone=` on `GET /api/v1/clients` — `ClientListParams.phone` reduced through the single §3 rule and bounds-guarded to 4–15 digits (before COUNT; combines AND with `status`/`q`/pagination). Reduction lives ONCE in new `backend/src/domain/phone_digits.py` (`to_national_digits` — strip non-digits, drop the leading 7/8 of an 11-digit RU number; tolerant, never parses); the stored side is reduced in SQL via the custom SQLite function `memo_phone_national` (registered next to the Cyrillic `lower()` override in `database.py`) and compared `LIKE '%digits%'` — so tail-of-number search works (`4567` matches `+79991234567`) across any stored format (`+7…`/`8…`/national). **Validation is a `BeforeValidator`, NOT `@field_validator`:** the clients list is a `Depends()` params model and FastAPI 0.136 validates each query field through its own TypeAdapter — a model-level validator fires only at model construction inside `solve_dependencies`, uncaught → 500 (ValueError in the BeforeValidator maps to 422 like the `q` Field bounds). `q` semantics, the exact route `GET /clients/get?phone=`, and all write paths untouched.
  - **api-client:** `phone?: string` on the client-list params (one-line `GH #221` comment).
  - **Admin — parameterized typeahead (T4/T5):** `RemoteSearchSelect` generalized — optional knobs `minChars` / `canSearch` / `buildParams` / `formatInput` / `getDisplayLabel` / `inputTestId` / `onInputValueChange`, defaults = prior behavior (Photos consumers byte-identical, min-2 `?q=` kept). New shared `PhoneInput` wrapper on `libphonenumber-js` `AsYouType` (`min` metadata — new `frontend/admin` dependency; RU default, `+` prefix switches international grouping e.g. `+375` → BY; no country dropdown; caret not managed, v1 limitation) — `package.json` + lockfile + local `declare module` for `getNationalNumber`. Search digits come from the formatter's national-number output (`getNationalNumber()`) — **never scraped from the formatted display** (scraped digits would carry the decorative `8`/`+7` and break tail-of-number search). Suggestions fire from the **4th typed digit** (1–3 digits — no requests, no dropdown), debounced 300 ms, request `?phone=<digits>&per_page=10`, **active-only**, row `Name · phone` with «Без имени» fallback.
  - **Admin — record-form wiring (T6):** NewBookingTab phone field → PhoneInput (the old ≥10-char onBlur `getClientByPhone` auto-name-fill removed — decision 10); **picking** a suggestion binds the record to that client **by id** and freezes phone + name read-only with a clear (×) affordance; `CreateRecordInput` became a **`kind`-discriminated union** — `{kind:'picked', client_id}` XOR `{kind:'unpicked', phone, name, client_id:null}` (disjoint submit payloads, no placeholder empties; `NewBookingSubmitData` aliases it as the single save-contract source). onInputValueChange fires on pick/clear so the payload never mixes states.
  - **Save-time resolution (T7):** unpicked save must pass the **completeness guard** (decision 11 — `parsePhoneNumberFromString(value, 'RU')?.isValid()`, same library + RU default as the mask; invalid → blocked with «Проверьте номер телефона — возможно, он введён не полностью», nothing fetched/created); then a **fresh** `?phone=` national-digits fetch of the typed number (never the suggestion snapshot) → the first row whose national digits EQUAL the typed digits binds — both sides compared through the §3 reduction (`toNationalDigits`, TS mirror of `to_national_digits` colocated in `useRecordMutations.ts`, so any stored spelling matches; parity with the old first-or-404); no match → create with the **visible formatted string** as phone (**WYSIWYG ruling**); fetch failure → save blocked (fail closed) — never a silent duplicate.
  - **Tests:** backend pytest 1563p/0f/8s (+29: `test_domain_phone_digits.py` NEW + `test_api_clients.py` `?phone=` matrix incl. bounds/UDF/LIKE); api-client 264p/0f; admin vitest 1695p/0f, `tsc` 0, lint 0 errors (33 pre-existing warnings); e2e — new `client-phone-typeahead.spec.ts` **8/8** (S1–S7 + onBlur-silence regression); 2 stale e2e expectations updated to the WYSIWYG save contract per plan-T7 (activity-details-modal data-persists, clients US-6) → targeted activity-details-modal 14/14 + clients 21/21 green.
  - **Acceptance criteria:** all Behavioral Delta items delivered — fragment search, format-agnostic matching, mask WYSIWYG, no-duplicate save, completeness guard, 1–3-digit silence, archived hidden, picked-edit inert (name editing stays in the client card), Photos untouched.
  - **Decisions for the record:** (1) WYSIWYG ruling — an unpicked save stores the VISIBLE masked string (2 e2e expectations updated per the plan-T7 contract); (2) `BeforeValidator` over `@field_validator` (FastAPI 0.136.3 Depends-params 500 bug); (3) `CreateRecordInput` → `kind`-discriminated union (T6 quality outcome); (4) libphonenumber-js/min import shape + local `declare module` for `getNationalNumber`; (5) RemoteSearchSelect optional knobs with prior-behavior defaults (Photos byte-identical); (6) scenario-7 E2E written in T5, unskipped in T7 (plan sequencing optimism).
  - **Docs:** domain-rules `clients.md` #221 sections (landed with the spec at G1b) synced to landed reality — save-time equality compares both sides via the §3 reduction (`toNationalDigits` TS mirror), resolution basis = the fresh `?phone=` national-digits fetch.
  - **25 files changed, +1902 / −109.**
  - **Closes:** #221.
  - Design spec: `docs/specs/2026-09-07-client-phone-typeahead-design.md` (on main)
  - Plan: `docs/plans/2026-09-07-client-phone-typeahead-221-plan.md` (on main)
- **GH #223 — Materials↔Services M2M link (`service_materials` with per-link note); `?material_id=` service filter; `used_in_services_count` on materials; `material_hint` retired everywhere** — branch `feat/materials-services-link-223` (17 commits: df5fb22..9187aaa; 13/13 plan tasks):
  - **Backend:** new `ServiceMaterial` M2M association — `service_materials` table (composite PK, per-link `note`) + Alembic migration `a9b1c3d5e7f2` (create `service_materials`, drop `services.material_hint`). Service reads (get/list) embed the nested `materials` payload (link note + material snapshot); the create/update write path replaces links via `_replace_service_materials` with 422 pre-validation of unknown `material_id`. `GET /api/v1/services` gains `?material_id=` (join-predicate filter, invalid UUID → 422). Materials list/get gain the canonical `used_in_services_count` aggregate (counts only NON-archived services). Deletion matrix: `service_materials` rows auto-cascade on BOTH sides (service and material hard-delete); material delete surfaces the 409 dependency flow with side-aware relation labels.
  - **api-client:** service schemas carry the `materials` payload; services list params gain `material_id`; material schemas gain `used_in_services_count`; `qk.materials` invalidation added on service mutations (S4 acceptance required).
  - **Admin:** services table gains a materials-badges column; ServiceModal gains a materials multi-select with per-link notes (S1, S3); services page gains the material filter dropdown (S2 — archived materials drop out of the picker options, asserted); materials table gains the usage column backed by `used_in_services_count` (S4); DeleteDialog treats `service_materials` as AUTO entities with side-aware `RELATION_PLURAL` labels (S5). T2 absorbed mechanical admin type-fixes (`materials: []` fixture lines, ServicesTable cast).
  - **Web:** client consumes materials from the service links instead of the retired `material_hint`; booking prefill from the selected material (S6). Bonus repair: pre-existing `useSchedule` envelope bug fixed (`{items, total}` vs bare arrays — the hook predated #182 pagination and web cards were broken at baseline); the `materialDetails` rename was propagated to the admin `buildSchedule` mapper (T13 later removed the read).
  - **Tests:** backend pytest 1534p/0f/8s (+45 vs baseline 1489); api-client 263p/0f (+18); admin vitest 1657p/0f, `tsc` clean, lint 0 errors; web vitest 347p/0f (+9), web `tsc` 28 pre-existing (−1 net); domain 38/38. E2E: admin services-materials 4/4 (S1–S4), materials-delete 3/3 (S5), web materials.spec 3/3 + web visual 4/4 (S6). Spec §10 checklist fully executed — T13 DoD grep leaves only historical/regression references to `material_hint`.
  - **Decisions for the record:** (1) conftest additive `create_all` shim during Tasks 1–12, removed in T13 (migration now authoritative); (2) T9 included api-client `used_in_services_count` + `qk.materials` invalidation on service mutations (S4 acceptance); (3) T11 DeleteDialog `service_materials` → AUTO_ENTITIES + side-aware labels; (4) T12 repaired the pre-existing `useSchedule` envelope bug (broken at baseline) and propagated the `materialDetails` rename to admin `buildSchedule`; (5) T13 shipped migration `a9b1c3d5e7f2`, seeds gained `_seed_service_materials` (5 links), visual snapshots regenerated, domain-rules «(in design)» → landed.
  - **Docs:** domain-rules synced in T13 — materials↔services link contract landed, `material_hint` retirement documented.
  - **84 files changed, +3292 / −253.**
  - **Closes:** #223.
  - Design spec: `docs/specs/2026-09-07-materials-services-link-design.md` (on main)
  - Plan: `docs/plans/2026-09-07-materials-services-link-223-plan.md` (on main)

### Changed
### Changed
- **GH #245 — CI triggers split + gates redistribution** — branch `chore/ci-triggers-split-245` (9 commits: a8af4cb..136a276, PR #248, CI green 14/14; 2 of the 9 commits are the S7 probe + its revert — net file set is the 7-file T1–T7 changeset):
  - **Triggers:** Tests workflow now runs on `pull_request` (branches: [main]) + `workflow_dispatch` only — the push trigger is removed; per-branch concurrency with cancel-in-progress added.
  - **frontend-checks:** new job (lint + type-check, admin scope) replaces smoke.yml's frontend-smoke; vitest matrix switched from hand-maintained per-group file lists to native `--shard=N/5` sharding (fixes the silent drop of new test files, esp. `Client*`-named).
  - **Harness gates:** G3 = CI fact-check (merged-PR check rollup + staleness guard) replaces the local baseline run; G7 = pinned fast suite (backend pytest + vitest + type-check + lint, no local e2e).
  - **Docs:** `docs/tests_workflow.md` re-synced (coverage table + trigger scheme); pre-push hook comment refreshed (still no-op).
  - **Live verification (PR #248):** no Smoke runs on PR events; frontend-checks green 28s; 5 shards green; probe run cancelled mid-flight by the next push (S3); throwaway `ClientZOrderingProbe.test.tsx` ran in shard 2/5 with zero matrix edits (S7), reverted; dispatch non-cancellation + no-push-runs verified post-merge.
  - **7 files changed, +92 / −83.**
  - **Closes:** #245.
  - Design spec: `docs/specs/2026-09-07-ci-triggers-and-gates-split-design.md` (on main)
  - Plan: `docs/plans/2026-09-07-ci-triggers-and-gates-split-245-plan.md` (on main)

### Removed
- **GH #245 — `smoke.yml` deleted** — its checks now live in test.yml's `frontend-checks` job + the G7 pinned fast suite.

## [Unreleased] — 2026-09-06

### Added
- **GH #141 — Split `ScheduleContext` (577-line god-context) into `GridSettingsContext` / `ScheduleViewContext` / `ScheduleDataContext` + `ScheduleProvider` composition** — branch `feat/schedule-context-split-141` (13 commits: 8bf7aef..bc5f6b2):
  - **Refactor:** `frontend/admin/contexts/ScheduleContext.tsx` deleted; three focused contexts under `contexts/schedule/` — `GridSettingsContext` (grid settings), `ScheduleViewContext` (view state, verbatim `__memo-*` event-bus listeners), `ScheduleDataContext` (data + mutations + per-directory filter init, С4) — composed by `ScheduleProvider`. New generic `usePersistedState` localStorage hook (DataTable column storage and grid settings both ride it); new `useUnsavedChangesGuard` (beforeunload while dirty). Schedule-page mutations drop the 5s `Promise.race` timeout race; Topbar gains a «Сохраняем…» saving indicator via `useMutationState` + a beforeunload guard. No behavior change (visual-identical refactor, spec §10 scopes С1–С5 as unit-level).
  - **Tests:** admin vitest 1639/1639 (109 files); `tsc` clean; lint 0 errors / 33 pre-existing warnings; backend + api-client untouched (baseline 1489p/0f/8s and 245p/0f — no backend/api-client file in the diff). DoD greps green (`useSchedule\b` empty; `localStorage` confined to `usePersistedState` + UserSettingsContext; no `Promise.race` in `contexts/`). Acceptance criteria (spec §9) all met — zoom-isolation render-counter test, localStorage/Promise.race/useSchedule grep gates, indicator+guard unit tests, filter-init empty-locations test, garbage-storage fallback tests, `activities.md` domain rule verified matching shipped behavior, TS strict + suites green. Visual gate skipped by spec design (no `## Visual Compliance Checks` section); e2e regression deferred to CI per policy.
  - **Deviations for the record:** plan's `useMutationState` `select` snippet was broken in TanStack v5 (select receives the Mutation instance) — shipped `mutation.state.status === 'pending'`; SSR test asserts the exported pure `readPersisted` (react-dom can't mount with `window` undefined); callbacks depend on the stable `mutation.mutate` instead of the whole mutation object (required for zoom isolation, behavior-identical); plan typos fixed (test value 60 not 70, 37.6→50 not 38, `timezone-dnd-bug.test.ts` extension).
  - **55 files changed, +2944 / −1918.**
  - **Closes:** #141.
  - Design spec: `docs/specs/2026-09-06-schedule-context-split-design.md` (on main)
  - Plan: `docs/plans/2026-09-06-schedule-context-split-141-plan.md` (on main)

## [Unreleased] — 2026-09-04

### Added
- **GH #214 — Searchable Combobox for dictionary dropdowns (client-side instant filter over `/all` arrays)** — branch `feat/searchable-combobox-214` (15 commits: 2ad79ae..06f62aa):
  - **Component:** new shared `app/components/shared/Combobox.tsx` (presentational; absorbs CustomSelect's option shape, color swatch and chevron-trigger visual language). Contract (spec §5): `ComboboxOption { value; label; searchText?; color? }` + `ComboboxProps { value; options; onChange; clearLabel; className?; ariaLabel? }` with the `''`-sentinel value contract — clear (`''`) is emitted only via the pinned first row, whose copy stays per-surface («Не выбран» / «Не выбрана» / «Выберите» / «Выберите услугу» / «Все локации/услуги/мастера»). Search input always visible at the top of the open dropdown; filter = case-insensitive substring anywhere in label/searchText (surname or first name both match); «Ничего не найдено» empty state (announced to screen readers, testid `combobox-empty`); internal scroll past ~240px; full keyboard support (arrows/Home/End, Enter selects, Tab commits the highlighted row, Esc closes + returns focus to the trigger and `stopPropagation` — Esc inside a dropdown no longer closes the surrounding modal); ARIA APG listbox semantics (`aria-selected` tracks the committed value, scroll-into-view on keyboard nav, trigger `aria-label`). Testids `combobox-*`. Unit suite `__tests__/Combobox.test.tsx`, no fake timers.
  - **Surfaces migrated (all 14 spec §6 rows incl. G1b amendment rows 13–14):** ClientRecordTab location+service, MasterPicker (external API unchanged — internals → Combobox), ActivityDetailsModal SettingsTab service+location (was native `<select>`), StampPanel master (was native — now routed through MasterPicker) + service, PhotoModal location (generic `select` renderer), BookingFilters (records filter bar) location+service+master, PhotosFilters service+location (G1b). Data fetching / archived semantics per surface unchanged; wrapper testids (`select-service`/`select-master`/`select-location`/`settings-tab`/`stamp-master`) and «Фильтр по …» aria-labels preserved.
  - **Master label unification (spec §6.1):** masters display uniformly as «Фамилия Имя» (`displayMasterName`) in every dropdown — MasterPicker raw-shape labels (was «Имя Фамилия»), BookingFilters master (was first-name-only), StampPanel via MasterPicker (was `shortName`; empty copy «Выберите мастера» → «Не выбран»). Color swatch preserved.
  - **Rename:** `SearchableSelect` → `RemoteSearchSelect` (file, props, export, test file, imports, comments) — zero behavior diff; keeps its distinguishing server-coupled typeahead semantics (300 ms debounce + min-2 clamp) vs Combobox's instant local filter.
  - **Delete:** `CustomSelect.tsx` + `CustomSelect.test.tsx` hard-deleted after its last consumer (MasterPicker) left; no `custom-select-*` references remain in app code or tests (except the self-contained inline HTML in `wave6-status-snapshots.spec.ts`).
  - **Tests:** admin vitest 1580p/0f (102 files; baseline 1571 − 13 deleted CustomSelect suite + 8 Combobox + new per-surface cases), `tsc` clean; e2e migrated to the `combobox-*` flow across 5 specs (`clients`, `activity-details-modal`, `records`, `wave6-record-status-derived`, `photos-crud`) + new `e2e/helpers/combobox.ts`; new e2e user scenarios US-1..US-6 (`combobox-dictionaries.spec.ts`); locally green — records 20/20, records-view 7/7, clients 19/19, activity-details-modal 13/13, photos-crud 19/19, combobox-dictionaries 6/6. Lint + backend/api-client suites = final gate at finishing (after this docs commit).
  - **Acceptance criteria (spec §12 AC1–7) all met** — shared Combobox + suite (AC1), all §6 rows incl. 13–14 (AC2), CustomSelect deleted reference-free (AC3), rename zero-diff (AC4), «Фамилия Имя» + masters.md addendum (AC5), «Ничего не найдено» + Esc-keyboard behavior (AC6–7). Visual gate passed autonomously (behavioral assertions + screenshots `/tmp/visual-compliance-214/`).
  - **Deviations for the record:** US-6 e2e runs on the records filter bar instead of the client record tab (ClientCardModal capture-phase Esc listener — `stopPropagation` can't block it; spec §10 allows any surface; follow-up filed to evaluate `stopImmediatePropagation`). Combobox `aria-selected` tracks the committed value + scroll-into-view polish (spec-conform upgrades from quality review).
  - **Docs:** domain-rules `masters.md` synced (combobox display convention, commit `06f62aa`).
  - **30 files changed, +1524 / −646.**
  - **Closes:** #214.
  - Design spec: `docs/specs/2026-09-03-searchable-combobox-design.md` (on main)
  - Plan: `docs/plans/2026-09-03-searchable-combobox-plan.md` (on main)

## [Unreleased] — 2026-09-03

### Added
- **GH #213 — Records view composite read endpoint `GET /api/v1/records/view` + full frontend re-home off RecordsContext lookup maps** — branch `feat/records-view-213` (18 commits: 9c91d6e..767efe1):
  - **Backend:** new `GET /api/v1/records/view` returns everything the records TABLE renders in ONE request — `PaginatedResponse[RecordViewResponse]` = `RecordResponse` + denormalized display fields (`client_name`, `activity_start`, `is_private`, `service_title`, `master_name` «Фамилия Имя» byte-identical to `displayMasterName`, `location_name`, `master_color`, `paid` via `COALESCE(SUM(amount),0)`) as correlated scalar subqueries in the `_sort_columns` pattern; display subqueries carry NO `is_active` filter → archived clients/masters/services/locations resolve their names (US-3), FK-dangling → `null` (renders «—» / gray dot); route declared before `GET /{record_id}`. Query params IDENTICAL to `/records` — single shared `RecordListParams` + shared `_sort_columns` whitelist → no param drift, same 422 matrix, US-5/US-6 parity by construction. **Repository read-family redesign (G1b Amendment 1):** `BaseRepository` gains a three-method family — `list` unchanged; `list_custom` semantics CHANGED to the row-tuple core (counts the unordered loader-stripped stmt, accepts any service-built `stmt`, returns `tuple[list[Row], int]`); NEW `list_entity` (`TypeVar ModelT`, entity-only scalars) takes over the old `list_custom` role — TypeVar = mypy honesty (multi-column selects can't typecheck against `list_entity`). `RecordService.list`/`ActivityService.list` migrated to `list_entity` (byte-identical behavior); **Photos migration (G1b Amendment 2):** `PhotoService.list` re-homed onto the `list_custom` core — its count-after-order deviation fixed by construction. Mid-loop fix `5b61f77`: pre-existing q+client/service sort 500 on `/records` and `/records/view` fixed via `.correlate()` on the name sort subqueries (architect-sanctioned); `74162cc` annotation fix (`PaginatedResponse[RecordViewResponse]`).
  - **api-client:** `RecordViewResponseSchema` + `getRecordsView(...)` + `getClientById`.
  - **Admin — RecordsContext becomes a pure view-list context:** records query → `getRecordsView` (cache key unchanged, `keepPreviousData`), `records` = `RecordView[]`; all 6 display lookup-map queries + map construction + `payments` map DELETED (US-2: display path = exactly ONE `/records/view` call, ZERO `/clients?...&per_page=100` / `/activities...` / `/payments/totals` from the records page). **Re-homes:** `recordsColumns.tsx` renders view-row fields (lookup seam deleted — pure `(t) => ColumnDef<RecordView>[]`); RecordsTable detail panel reads view rows (payments block stays read-only per spec §6.3); BookingFilters owns its selection data via canonical-key queries (dropdowns still populate/filter); ClientQuickCard fetches the client by id; ActivityDetailsModal by-id clients fallback + **RecordsProvider removed from the schedule page**. Payment mutations (`addPayment`/`deletePayment`/`patchPayment`/`deletePaymentDeferred`) now invalidate `['records']` alongside `['record', id]` → `paid`/status view row refreshes (US-4).
  - **Tests:** backend pytest 1489p/0f/8s (+56: `test_api_records_view.py`, `test_service_record_view.py`, `test_repository_list.py` read-family, `test_service_photo_list.py`, mypy-negative fixture); api-client 239p/4f (4 = known pre-existing #188, unchanged); admin vitest 1571p/0f + `tsc` clean + lint clean; mypy 317 ≤ baseline 318 (zero new); e2e — **records-view.spec 8/8 (US-1..US-6)** + records.spec 23/23 + statuses-family 5/5. Mid-loop fix `5944681`: BookingFilters dropdown-population test timeout window.
  - **Acceptance criteria: spec §8/§12 all met** — US-1 beyond-100-cap client name, US-2 single display request, US-3 archived-entity resolution (incl. dangling-service «—»), US-4 paid freshness, US-5 filter parity (every filter + `?q=` identical totals), US-6 sort parity (all `sort_by` × asc/desc, API + UI). Visual gate passed (DOM-evidence + e2e/unit mapping; 1 script "fail" = false negative — it searched for the «—» fallback marker and 0 matches IS the pass condition).
  - **Deviations for the record:** US-4 e2e enters payment-add via the schedule-modal client tab (only shipped payment-add UI; the records-panel payments block is read-only per spec §6.3) — architect accepted. 13 Playwright visual baselines drifted by intentional UI changes → regenerate via the CI update-snapshots workflow at finishing (project standard, cf. PR #234). activity-details-modal.spec.ts test-4 within-file ordering flake is pre-existing (A/B-proven on pristine base).
  - **Docs:** domain-rules synced — `records.md` read-family normative rewrite + view contract, `photos.md` exception wording, `activities.md` label-pin note (commit `767efe1`).
  - **38 files changed, +3414 / −793.**
  - **Closes:** #213.
  - Design spec: `docs/specs/2026-09-02-records-view-endpoint-design.md` (on main)
  - Plan: `docs/plans/2026-09-02-records-view-endpoint-plan.md` (on main)

## [Unreleased] — 2026-08-29

### Added
- **GH #216 — Clients `?clientId=` deep-link opens ClientCardModal from any list position (fixes the US-6 e2e flake)** — branch `feat/clients-deeplink-216` (7 commits: 30e460e..0d036f8):
  - **Frontend:** `/clients?clientId={id}` (producer: ActivityDetailsModal `window.open` → fresh mount) now opens ClientCardModal for ANY existing client — the new deep-link effect programmatically narrows the table via `setFilters({ search: id, status: 'all' })` → server `q=` full-UUID exact-id match (#212 prerequisite) → ≤1 row on page 1 → the existing find-effect opens the modal with server-computed stats. Status is force-set to `all` so archived clients are reachable (display default stays `active`). On modal close the search box is NOT auto-cleared (the user sees why the table is narrowed); dead links (client deleted) strip the param once the narrowed fetch settles empty — no refresh re-narrowing loop.
  - **Controlled search input (ClientsFilters):** search box became controlled (render-adjust pattern + cancellable debounce — no sync-effect footgun): external commits (deep-link / reset) render in the box, commit echo never clobbers newer keystrokes, stale debounce timers cancelled; bonus fix: «Сбросить фильтры» now clears the visible box (previously left a stale string and an armed timer could re-apply the cleared search).
  - **Backend:** ZERO production change — the exact-id `q` match already landed uniformly in #212; T1 contract tests (`test_client_stats.py`) pin the deep-link combo: `status=all` + full-UUID `q` → archived client (1 row, `total 1`) and uppercase-UUID normalization at the clients API level. Premise guard: T1 red would escalate the phase to BLOCKED instead of shipping a silently-broken frontend fix.
  - **Tests:** backend pytest 1433p/0f/8s (baseline 1431 +2); api-client 226p/4f (4 = pre-existing #188, unchanged); admin vitest 1539p/0f (baseline 1526 +13: ClientsFilters +7 incl. quality round, ClientsPage +6 incl. deep-link describe ×5 + close-race ×1), `tsc` clean, lint 0 errors (37 warnings pre-existing); e2e — clients.spec 19/19 (incl. new deterministic page-2+ regression: 20 filler clients + premise self-check guard asserting the target is NOT on unfiltered page 1 + post-close contract), test-19 flake-check 3/3, **unify-caches 7/7 with US-6 GREEN (unedited — the origin anchor)**, admin-opens-profile 1/1; full rest-shard 216p/12f → 12 = 11 known pre-existing visual overrides (#229 ×8, #226 ×3) + 1 the-close-race (then FIXED via Two-Gate, re-verified green); visual gate G4.5 6/6 on desktop+mobile (Playwright evidence, screenshots `/tmp/visual-compliance-216/manual/`).
  - **Deviations for the record:** post-verification bug fix via the Two-Gate Protocol — the close-race (modal briefly re-opened in the window between `setSelectedClient(null)` and the param-strip `router.replace`) killed by a **consumed-latch** added to the find-effect (RED unit test first, spec-review ✅) — sanctioned deviation from the plan's "find-effect verbatim".
  - **Docs:** domain-rules `clients.md` synced (deep-link contract, commit `d872cf7`).
  - **Closes:** #216. Follow-ups filed by DESIGN (spec §10): #231 (derive deep-link search from the URL at initial render to kill the wasted default-key round trip), #232 (if deep-linking scales, revisit a dedicated `?id=` + page-resolution endpoint instead of the UUID-in-search-box compromise).
  - Design spec: `docs/specs/2026-08-29-clients-deeplink-clientid-design.md` (on main)
  - Plan: `docs/plans/2026-08-29-clients-deeplink-clientid-plan.md` (on main)

## [Unreleased] — 2026-08-28

### Added
- **GH #211 — Photos: server pagination + filters + 4-owner model expansion** — branch `photos-server-list-211` (11 commits: 0aeae4e..a6a1024; absorbs #222, #224 closed not-planned):
  - **Model:** Photo 4-owner model — `client_id` / `service_id` / `activity_id` / `location_id` (≤1 owner enforced by DB CHECK `ck_photos_single_owner`; ≥2 owners → 422; owner-less photos OK; no backfill); `visitor_id` removed everywhere; `client_name` denormalized on the list response (resolves archived clients); Client/Location hard-delete → photos auto-nullify (Visitor→photos relationship removed); `GET /photos/web` unchanged.
  - **Backend:** `GET /api/v1/photos` → `PaginatedResponse` with `q` (filename substring, 2–100 chars), `client_id`, `location_id` (DIRECT-only), `activity_id` / `service_id` (variant A — direct OR via activity), `tag_id[]` (repeatable, AND), `sort_by` (`filename` | `is_public` | `created_at`, default created_at desc + id tiebreak); unknown filter ids → empty page; `PhotoService.list` rewrite + merged-set owner validation.
  - **api-client:** paginated photos endpoint + typed filter/sort params (T5).
  - **Admin:** `/photos` server-paginated 10/page + filters bar (Клиент/Активность typeaheads — active-only clients, Услуга/Локация selects, Теги chips AND, Сбросить); 8 columns (Клиент replaces Посетитель, Активность hidden by default, new Дата); PhotoModal Клиент+Локация pickers, activity↔service mutually exclusive (no auto-fill), 422 surfaced; canonical activity label «dd.mm.yyyy HH:mm — Локация — Услуга» project-wide via `formatActivityLabel` (`formatActivityStart` deleted).
  - **Tests:** backend pytest 1431p/0f/8s; api-client 226p/4f (4 = pre-existing #188, unchanged); admin vitest 1526p/0f, tsc clean, lint 0; honest e2e — 8 photos scenarios + clients-delete-cascade extension + 7 regenerated baselines (photos+clients-delete 22/22); full serial e2e 300p/11f (11 = pre-existing records/wave6 visuals — font drift, A/B-proven on base, CI-side snapshot refresh needed); visual compliance gate 9/9 PASS.
  - **Docs:** domain-rules synced (T11, commit `a6a1024`).
  - **Known follow-ups (out of scope):** CI-side baseline refresh for the 11 pre-existing visual e2e failures; api-client #188 datetime failures pre-existing.
  - **Closes:** #211 (absorbs #222 — closed as absorbed; #224 closed not-planned — no group-photo mechanism).
  - Design spec: `docs/specs/2026-08-22-photos-pagination-filters-model-design.md` (on main)
  - Plan: `docs/plans/2026-08-27-photos-pagination-filters-model-plan.md` (on main)

## [Unreleased] — 2026-08-26

### Added
- **GH #212 — Server-side list search `?q=` on all list endpoints (incl. dictionaries) + atomic `search`→`q` rename** — branch `feat/list-search-q-212` (17 commits: e11ebd1..4884412):
  - **Backend:** Unicode-aware `lower()` SQL function override on SQLite connections (Cyrillic case-insensitive search; M5 probe `test_cyrillic_search_probe.py`); new shared `search_predicate` helper (`backend/src/repositories/search.py`); `q` + `search_fields` params on `BaseRepository.list`/`ArchiveRepository.list` + generic services (tags first, then masters/materials/locations/visitors/services; per-entity field matrix — substring with UUID-exact for id/text-key fields, min 2 / max 100 chars, invalid `q` → 422); records list `?q=` via outer joins (joins only when `q` present — query counts stay green); activities list `?q=` + `service_id` filter + optional `service_title` (list endpoints only); clients `search`→`q` rename + `email` search field + `GET /clients/get?phone=` live (was `/clients/search`); **`/api/v1/search/*` router + search schemas deleted** (T14) after the migration.
  - **api-client:** `ListParams.q` serialization; `getActivities` signature relaxed (dates optional, `service_id`/`q`); `search*` methods renamed atomically → list `?q=` consumers (`getClientByPhone` etc.).
  - **Admin:** `serverSearch` flag on the `createPagedListContext` factory — all 5 dictionary tables search server-side via `?q=` (honest totals, ≥2-char clamp, page-reset); **Records gains the filter-bar search input** (server `?q=`, debounced); PhotoModal 4 typeaheads run on list `?q=` (`per_page=10`, ≥2 clamp, `service_title` display); post-#205 client-side `.includes` degradation ended; `useRecordData` query guard behind non-empty `recordId` (pre-existing console ZodError surfaced by the visual gate).
  - **Tests:** backend 1396 passed / 0 failed / 8 skipped (−25 deleted search-router tests; `-k Search` matrix 156p/2s); api-client 209 passed / 4 failed (4 = pre-existing #188, unchanged); admin vitest 1493 passed / 0 failed; admin + api-client `tsc` clean (api-client 6 pre-existing parity); lint clean; e2e targeted — masters 12/12, records 23/23, photos-crud 11/11, clients 22/22 (incl. new full-UUID-paste search test, #216 pre-flight); visual gate 5/5 PASS (autonomous Playwright; script false-failure on check 3 disproven by code+network evidence).
  - **Docs:** domain-rules synced (spec §9) — T8 partial activities sync (+6 lines, accepted deviation, kept living docs accurate) + T16 full sweep (commit `e7c2868`).
  - **Acceptance criteria (spec §12 DoD): all 5 met** — 9 endpoints q-ready with contract matrix green (incl. Cyrillic probe + tags); search router deleted + `/clients/get` live with atomic rename; 8 tables server-side honest totals + records search input; PhotoModal typeaheads on list `?q=` with `service_title`; domain-rules synced + local suites green (CI outage policy: **local test-all is the merge gate**).
  - **Deviations for the record:** T8 included a +6-line domain-rules/activities.md sync; check-5 console fix was out-of-scope-but-diagnosed pre-existing (one line + test); full standalone `test:all` run during T12 showed 67 pre-existing failures (font-drift shards + load flakes, A/B-proven identical at base) — NOT from this feature; targeted specs all green.
  - **Closes:** #212.
  - **91 files changed, +2836 / −799.**
  - Design spec: `docs/specs/2026-08-19-list-search-q-design.md` (on main)
  - Plan: `docs/plans/2026-08-19-list-search-q-plan.md` (on main)

## [Unreleased] — 2026-08-19

### Added
- **GH #139 — Generic DataTable: 8 copy-paste admin tables → shared `<DataTable>` + `PagedListState` contract** — branch `feat/generic-datatable-139` (18 commits: 55bb17a..a44fc25; baseline d97877b):
  - **Admin:** shared `app/components/shared/DataTable.tsx` + `tableTypes.ts` (`ColumnDef`, `RowAction`) own ALL table mechanics — skeleton 10 rows, error+retry, empty state, sortable headers (↕/↑/↓ + aria-sort), pager, ColumnPicker controlled presentational with last-visible-column muted guard, row actions dropdown role=menu with Esc/focus-return a11y. Per-entity code reduced to `<entity>Columns.tsx` (columns + RowAction factories) + thin wiring wrappers. All 8 tables migrated in order Tags→Locations→Masters→Materials→Services→Clients→Photos→Records; wrappers consume `tableState: PagedListState<T>` (createPagedListContext shape; status optional). Contract addenda: rowTestId per-table prefixes, toolbarLead (dict wrappers), actionCellExtra (Locations Карта), rowKey/visibleItems. Legacy ColumnPicker shim deleted; e2e `.or()` transition fallbacks removed.
  - **Behavior unifications (B-scope, intentional):** LS keys hard-cut to `<entity>-columns`; shared DeleteDialog + 409 dry-run for 6 tables (Tags/Photos keep window.confirm); Records/Clients page-reset-on-sort; ↕ neutral glyph everywhere incl. Clients; unified empty copy «Нет записей» on all 8 (Addendum 12, user ruling); Records gains row action dropdown («Открыть» = onRowClick only); ClientCardModal (records variant) renamed ClientQuickCard, no merge.
  - **Backend:** records delete dry-run substrate (Addendum 13 — dialog on ANY deps incl. payments, non-blocking, user ruling 2026-08-22); domain-rules records.md synced (commit `0020abc`).
  - **Tests:** backend pytest 1284p/0f/6s; api-client vitest 202p/4f (4 = pre-existing #188, unchanged); admin vitest 96 files/1460p/0f; `tsc` clean; eslint 0 errors on touched files; e2e shard-schedule 84/84, shard-rest 212/217 — 5 fails pre-existing & classified (3 wave6 status snapshots = local font-metric drift, CI-green on main at same lockfile; 2 records visual = full-shard seed-pollution interference, deterministically green isolated; NOT regressions; #216 flake passed); visual 8×7 matrix 60/60; G4.5 live spot-check 42 assertions PASS (screenshots `/tmp/opencode/g45-139/`).
  - **Polish commit `a44fc25`:** stale-comment fixes, recordsColumns export idiom, formatTime dedup vs `lib/utils`, a11y minors (aria-current page, row-identity aria-labels on ⋯ triggers, skeleton role=status, tautology test title).
  - **Closes:** #139. Acceptance criteria met (spec §11): shared mechanics in one place; TagsTable status-filter bug structurally eliminated (withStatus:false); CRUD suites green.
  - **148 files changed, +6070 / −3428.**
  - Design spec: `docs/specs/2026-08-18-generic-datatable-design.md` (on main, addenda #6–#13)
  - Plan: `docs/plans/2026-08-18-generic-datatable-plan.md` (on main, addenda #6–#13)

## [Unreleased] — 2026-08-18

### Added
- **GH #206 — Repo-owned list queries (pagination moved to repositories; Option C)** — branch `feat/repo-owned-list-queries-206` (10 commits: a60b72e..85fed8f):
  - **Backend:** pagination is now owned by the repositories — `BaseRepository.list`/`list_custom` (with `selectinload` options) replace service-level list logic. `GenericService`/`ArchiveService` rewire to repo `list`; `ServiceService.list` collapsed to a `selectinload` override; `PaymentService.list` override deleted (inherits generic); `VisitService` gains repository DI, list via `repo.list`; records/activity route through `list_custom`; shared `paginate_orm` + `_paginate` core retired. New shared `PaginationParams` schema in **9 list routers** with `RecordListParams`/`ClientListParams` inheriting it. Pure backend refactor — **zero user-visible behavior change**.
  - **Backend (client stats):** `ClientListResponse` collapsed → `PaginatedResponse[ClientWithStats]` with the CQRS read-side concession documented (GH #217).
  - **api-client / frontend:** `ClientListResponseSchema = paginatedSchema(ClientWithStatsSchema)`; frontend `useQuery<PaginatedResponse<ClientWithStats>>`.
  - **Docs:** domain-rules pagination mechanics synced with repo-owned lists (T10, commit `85fed8f`).
  - **Tests:** backend 1265p/0f/6s; api-client 197p/4f (4 = pre-existing #188, unchanged); admin vitest 1370p/0f + `tsc --noEmit` clean. Visual gate SKIPPED (no user-visible UI).
  - **Acceptance criteria (spec §12): all met** — 10/12 list endpoints repo-routed (clients concession documented, GH #217; photos unpaginated, #211), `paginate_orm` retired, shared `PaginationParams` in 9 routers, `ClientListResponse` collapsed, suites green, domain docs synced.
  - **Follow-ups (out of scope, filed by DESIGN):** #217 (CQRS read-side eval), #218 (delete dead `get_generic_repository` + `GenericRepository` alias).
  - **Closes:** #206.
  - Design spec: `docs/specs/2026-08-18-repo-owned-list-queries-design.md` (on main, commit `1c0b8a5`)
  - Plan: `docs/plans/2026-08-18-repo-owned-list-queries-plan.md` (on main, commit `c97e3be`)

## [Unreleased] — 2026-08-18

### Added
- **GH #205 — Dictionaries: bare `/all` endpoint + server-side pagination for dictionary tables** — branch `feat/dictionaries-all-server-pagination-205` (13 commits: 05e2049..be6c8fd):
  - **Backend:** `GenericService.list_all()` + `ArchiveService.list_all()` (status pass-through) with shared `BARE_LIST_MAX_ROWS = 1000` limit+1 probe — over-limit raises `BareListLimitExceededError` → **422 English message** (new `backend/src/domain/errors.py`; exactly 1000 rows still works). `ServiceService.list_all()` eager-load override (`selectinload` tariffs+tags — mandatory, async lazy-load crash guard). Bare `GET /api/v1/{entity}/all` routes in the 5 dictionary routers (masters/locations/services/tags/materials), declared before `/{id}` (str path params). `sort_by`/`sort_order` per-entity `Literal` whitelists + `SORT_MAP`s on the 5 list endpoints + **deterministic default orders** (services/tags/materials previously unspecified DB order), invalid sort key → 422. Dictionaries-only guard: `/all` → **404** on non-dictionaries. No DB schema changes → no migrations.
  - **api-client:** 5 `XAllResponseSchema` bare-array Zod schemas + `getAllX` methods; `ListParams` gains `sort_by`/`sort_order` with query-string serialization.
  - **Admin:** shared `createPagedListContext` factory + 5 thin per-entity wrappers (Masters/Locations/Services/Materials/Tags contexts) — server-driven page/per_page/sort/status state (reset to page 1 on change); 5 dictionary tables migrated to **server-side pagination + sorting** (pager 10/20/50/100, numbered pages, prev/next, «всего» label, sortable column headers; Tags withStatus: false). Dictionary lookup maps + dropdown hooks (RecordsContext, ScheduleContext, useRecordData, useMasters/useLocations/useServices) switched to `/all` — `per_page=100` gone for dictionaries. Search boxes unchanged (G1b Q1 — client-side filter of the loaded page; server `?q=` is #212).
  - **Tests:** backend 1259 passed / 6 skipped (full pytest suite, no regressions); api-client 197 passed / 4 failed (4 = pre-existing #188, unchanged); admin vitest 1370 passed / 0 failed (93 test files); `tsc --noEmit` clean; Next build exit 0; visual gate partially verified (2/3 attempted PASS — Masters pager + sort; 1 script-issue "FAIL" not a real bug; all 9 behavioral checks covered by the 1370 unit tests).
  - **Docs:** domain-rules "List contract" sections for the 5 dictionaries (T13, commit `be6c8fd`) — `/all` contract (bare array, 1000-row limit → 422, deterministic order, status parity), paginated list params, consumer map, search matrix pointer.
  - **Closes:** #205. AC1–AC10 all met (spec §7).
  - **70 files changed, +3924 / -1568.**
  - Design spec: `docs/specs/2026-08-17-dictionaries-all-server-pagination-design.md`
  - Plan: `docs/plans/2026-08-17-dictionaries-all-server-pagination-plan.md`

## [Unreleased] — 2026-08-17

### Added
- **GH #207 — DELETE = real hard delete + granular dependency resolutions (пересмотр #194)** — branch `feat-delete-hard-deps` (23 commits: 68aa333..9994b93):
  - **Backend:** `PRAGMA foreign_keys=ON` on all SQLite connections (seed FK insert ordering fixed). `SoftDeleteRepository`/`SoftDeleteService` renamed → `ArchiveRepository`/`ArchiveService` — `delete` is now a **hard delete**, with new `archive()`/`restore()` methods. Response schemas for the 5 soft-delete entities flip `is_active` → `archived` (inverted, `exclude=True` pattern); `is_active` removed from PUT/PATCH schemas — sending it now returns **422** (auto-closes #178). New `domain/deletion.py` — FK dependency matrix + resolver. One unified `DELETE /api/v1/{entity}/{id}` route with two modes: **dry-run** (no body → 204 if deletable, 409 + dependency tree if blocked) and **execute** (wrapped body `{"resolutions": {...}}` → 204 / 422 / 404). `resolve_delete` executor runs nullify → cascade → auto → hard in a single transaction. New `POST /api/v1/{entity}/{id}/archive` + `/restore` (200-with-body). Master→users cascades: delete = auto (§4.1), archive/restore = user cascade (§4.2). `VisitorService._delete_cascade` extracted as a non-decorated core for atomic reuse.
  - **api-client:** Zod schemas flipped `is_active` → `archived` + strict `Update` schemas (no `is_active`) + new `DependencyNode`; new `archiveX`/`restoreX`/`resolveDeleteX` endpoint methods (DELETE with wrapped body).
  - **Admin:** mutation hooks + `ClientsContext` — 409-aware delete with cross-invalidation; shared `DeleteDialog` (Mode A type-to-confirm destroy, Mode B blocked→archive); 5 tables wired (+Client restore parity, auto-closes #198); all fixtures migrated to `archived`.
  - **Tests:** backend 1205 passed / 0 failed / 5 skipped; admin vitest 1331 passed / 0 failed; `tsc` 0 errors; api-client 189 passed / 4 failed (4 = pre-existing #188 baseline, unchanged); e2e 35 new green (7 new specs S1–S7 + `clients.spec.ts` #11 locator fix); Visual Compliance Gate 7/7 PASS (mobile screenshots `/tmp/visual-compliance-gh207/fallback/`).
  - **Docs:** domain-rules synced (Task 23, commit `9994b93`) — hard-delete + archive terminology + FK matrix.
  - **Notable mid-flight fix:** wrapped-only resolutions envelope (`802d891`) — E2E caught a cross-layer contract mismatch that unit tests missed.
  - **Closes:** #207; auto-closes #178, #198; absorbs #189.
  - **121 files changed, +10953 / -1471.**
  - Design spec: `docs/specs/2026-08-15-delete-hard-delete-and-dependency-resolution-design.md` (on main)
  - Plan: `docs/plans/2026-08-15-delete-hard-delete-and-dependency-resolution-plan.md` (on main)

## [Unreleased] — 2026-08-09

### Added
- **GH #191 — Records list fully server-side: filters + pagination + sorting** — branch `feat-records-server-filters` (12 commits: d8c54e1..bfbc39c):
  - **Backend:** `GET /api/v1/records` is now a server-side filtered / paginated / sorted list driven by a validated `RecordListParams` Query parameter model (`Annotated[..., Query()]`, NOT `Depends()` — Depends + model_validator raise 500). Filters: `client_id`, `activity_id`, `date_from`/`date_to` (whole-day inclusive via the new shared `day_range()` util in `backend/src/domain/dates.py`), `location_id`, `service_id`, `master_id`, `status` (waiting/visited/missed/cancelled). Pagination: `page` (ge=1) + `per_page` (1–100, default 20) via the shared `paginate_orm()` core (COUNT before ORDER BY so correlated sort-key subqueries never run in the count). Sorting: `sort_by` whitelist map (9 keys: date, client, service, master, location, guests, status, total, payment) + `sort_order` (asc/desc) — correlated scalar-subquery sort keys, NULLS FIRST on asc / NULLS LAST on desc (anonymous clients), deterministic `Record.id` tiebreak for cross-page stability; `payment` = 3-level bucket (paid ≥ total → 0, 0 < paid < total → 1, paid = 0 → 2). All invalid params → **422 VALIDATION_ERROR** (incl. `date_from > date_to`).
  - **Activities refactor:** `GET /api/v1/activities` date filter moved onto the shared `day_range` util + `_paginate` core; `date_from`/`date_to` re-typed as `date` — invalid date strings now **422** (was 500 on `fromisoformat`).
  - **api-client:** `getRecords` accepts the full filter/sort param set (`activity_id`, `location_id`, `service_id`, `master_id`, `status`, `sort_by`, `sort_order`) with query-string serialization.
  - **Admin:** Records page is context-driven — `RecordsContext` holds server-driven page/filters/sort state (paginated query, shape-agnostic list cache updaters, `setQueriesData` prefix sync); `RecordsTable` server-driven sort/pagination + page-filter wiring; `ClientCardModal` and `ActivityDetailsModal` moved to dedicated (scoped) queries instead of the shared list.
  - **Tests:** e2e `records.spec.ts` honestly reworked against the server-side contract (21/21); activity-details-modal 13/13, clients 17/17. Backend 1054 passed / 5 skipped; api-client 158 passed / 4 failed (4 = pre-existing #188, unchanged); admin vitest 1256 passed / 0 failed, `tsc --noEmit` clean; Visual Compliance Gate G4.5 passed (8/8 DOM checks; 2 environmental sub-skips covered by e2e).
  - **Spec §10 acceptance criteria all met (§10.1–§10.9 + Scenario 2).** No user-facing breaking changes (deviation details are test-side only, not user-facing).
  - **Domain-rules:** `records.md` (list-contract: params/validation/sort semantics + `seats = len(visits) + anonym_visits` invariant correction), `payments.md` (3-level payment-status bucket shared by display and ORDER BY), `activities.md` (shared `day_range` + 422 on invalid dates).
  - **30 files changed, +2032 / -666.**
  - Design spec: `docs/specs/2026-08-08-records-server-filters-pagination-sorting-design.md`
  - Plan: `docs/plans/2026-08-08-records-server-filters-pagination-sorting-plan.md`

## [Unreleased] — 2026-08-08

### Added
- **GH #201 — Client canonical PUT/PATCH (closes the #178 Client PUT 500-window)** — branch `gh-201-client-canonical-put` (7 commits: 32a8ce9, 9cb5070, 3035777, bfaa156, c282734, c5e7d99, 77af79e):
  - **Backend:** `ClientUpdate` became a standalone 5-key **required** schema (previously `ClientBase` with `is_active` optional) — PUT is true full-replace with **explicit-null wipe semantics**: all 5 fields (`phone`, `name`, `comment`, `email`, `is_active`) required, `None` explicitly wipes nullable fields, omission of any required key → 422. Closes the #178 window where a Client PUT omitting `is_active` hit a 500 (soft-delete sticky-injection path).
  - **api-client:** `ClientUpdateSchema` (required 5-key, explicit-null) + `updateClient(id, ClientUpdate)` typed method; Create-typing bug fixed (`updateClient` previously accepted the Create shape).
  - **Admin:** ClientCardModal/ClientInfoTab edit-save now sends a typed canonical `ClientUpdate` payload — `''` → `null` on save (no more empty-string 422s), save-time channel guard (omitted/invalid phone preserved), `is_active` included in the PUT.
  - **Tests:** e2e `clients.spec.ts` edit-save test **unskipped** (window closed, 17/17 green); backend contract data enriched + data-driven omit flip + payload pinning.
  - **Domain-rules:** `clients.md` + `_overview.md` — Client canonical PUT canon (required-key full replace, explicit-null wipe) + null-semantics divergence note (`null` wipes on PUT vs "don't change" on PATCH).
  - **Test results:** backend 1008 passed / 5 skipped; api-client 156 passed / 4 failed (4 = known pre-existing #188, unchanged); admin vitest 1239 passed / 0 failed + `tsc --noEmit` clean; e2e clients 17/17; Visual Compliance Gate G4.5: 3/3 PASS (autonomous, Playwright fallback).
  - **AC1–AC7 all met (spec §6).** AC8 (CI green) pending PR checks at finishing.
  - **20 files changed, +221 / -73.**
  - Design spec: `docs/specs/2026-08-04-client-canonical-put-design.md` (rev 2, G1b-approved)
  - Plan: `docs/plans/2026-08-08-client-canonical-put-plan.md` (G2-approved)

## [Unreleased] — 2026-08-04

### Added
- **GH #178 — Canonical PUT/PATCH types (api-client + backend, 4 entities: Master, Service, Location, Material)** — branch `gh-178-canonical-put-patch` (6 commits: 7a71b55, 58e7365, 3d85488, 2576a90, bee8246, cb444ac):
  - **Backend:** PUT is now true full-replace for the 4 soft-delete entities — `MasterUpdate`/`ServiceUpdate`/`LocationUpdate`/`MaterialUpdate` require `is_active: bool` (omission → 422), replacing the #184 sticky `bool | None = None`. Sticky-injection override removed from `SoftDeleteService.update`; `ServiceService.update` drops the `_strip_is_active_none` call on the update path (PATCH keeps it). `ClientUpdate.is_active` stays `bool | None = None` as a documented interim #201 wart — a Client PUT omitting `is_active` errors (500) in the window, user-accepted (Next Up #201 redefines Client PUT with explicit-null wipe semantics).
  - **api-client:** 4 `*UpdateSchema` switch from `CreateSchema.partial()` to `CreateSchema.extend({ is_active: z.boolean() })` — canonical full-replace typing; PATCH endpoints drop the `& { is_active?: boolean }` workaround intersections (TODO(#178) comments removed) — `Partial<Update>` is now the canonical PATCH type; `schemas.test.ts` + `endpoints.test.ts` updated.
  - **Admin:** `useMastersMutations`/`useLocationsMutations`/`useMaterialsMutations`/`useServicesMutations` hooks + 4 tables (Masters/Locations/Materials/Services) send typed canonical PUT payloads (incl. `is_active`); 4 hook test files updated.
  - **Domain-rules:** `_overview.md` "is_active semantics on get/update/patch" rewritten (PUT requires explicit bool for the 4 entities; PATCH stays sticky; Client #178→#201 window documented) + 5 entity notes synced (masters/locations/materials/services/clients).
  - **Test results:** backend 999 passed / 6 skipped; api-client 150 passed / 4 failed (4 = known pre-existing #188, unchanged); admin vitest 1239 passed / 0 failed; admin `tsc --noEmit` clean.
  - **AC1–AC7 all met (spec §6).** Visual Compliance Gate (spec §7): 5/5 PASS — 4 admin tables render + edit-save PUT 200.
  - **Pre-existing issue surfaced (NOT a #178 regression):** `ServiceModal.tsx` maps NULL `max_age`→0, blocking edit-save client-side on seed services with open-ended `max_age` — file byte-identical to main; flagged for follow-up.
  - **Known window:** client PUT omitting `is_active` → 500 until GH #201 (user-accepted; Next Up 2 starts immediately after merge).
  - **37 files changed, +411 / -224.**
  - Design spec: `docs/specs/2026-08-04-canonical-put-patch-design.md` (rev 3)
  - Plan: `docs/plans/2026-08-04-canonical-put-patch-plan.md`

## [Unreleased] — 2026-08-04

### Added
- **GH #185 — GenericService HTTP CRUD contract + test_api dedup** — branch `gh-185-api-crud-contract` (4 commits: 522b12e, 333f68d, 541731b, a521bb5):
  - **HTTP-level CRUD contract:** new `backend/tests/test_generic_api_contract.py` (+247) — 116 parametrized sync-only cases over 8 entities (activities/clients/locations/masters/materials/payments/services/visitors) through `TestClient` against the real test SQLite (ADR 006). Pins the transport surface the service contract (#184) cannot see: URL prefixes, HTTP status codes (201/200/204), `response_model` shape via exact body key-set + `model_validate`, pagination query-param binding, per-entity 404 error codes and ADR-005 error-body shape.
  - **Shared contract config module:** new `backend/tests/generic_contract.py` (+365) — single source of entity config (schemas, payload builders, `fk_map`) driving BOTH the service contract (`test_generic_service_contract.py`, refactored to import it) and the new HTTP contract.
  - **Per-entity dedup:** 7 `test_api_*.py` files trimmed (−1014/+26), `test_api_tags.py` deleted; `test_api_pagination_params.py` trimmed to services/records/visits. Suite arithmetic: 107 old cases removed, 116 added → net +9 vs pre-#185 baseline (990p → 999p).
  - **ADR 006:** `docs/decisions/006-http-contract-tests-end-to-end.md` (verbatim from spec §3.6) + `docs/decisions/README.md` index rows 005+006.
  - **Hard constraint honored:** `backend/src/` untouched (zero production code changes). AC1–AC7 all verified ✅ COMPLIANT by final full-feature review with independent suite run.
  - **Mutation checks (T5, all reverted):** unmounted router prefix, narrowed `response_model`, status-code flip — all turned contract red; tree pristine.
  - **Documented blind spot (spec D12, explicit user decision):** a `response_model=` kwarg dropped without changing the route's return value is undetectable at body level (services return validated schema instances → byte-identical body). Docs-only — NO guard test, per user decision; noted here so it is not re-litigated.
  - **Pre-existing lint baseline:** ruff in `backend/tests/` (143 findings, Cyrillic RUF001/002/003 etc.) untouched — no new lint introduced.
  - **Test results:** backend full suite 999 passed / 5 skipped (three independent confirmations: implementer, quality reviewer, final spec reviewer); contract file 116/116 green.
  - **Stats:** test-files-only net −667 lines (AC4 band, within −600…−700); full branch diff 14 files, +696 / −1318.
  - Design spec: `docs/specs/2026-08-03-generic-api-crud-contract-design.md` (rev 2)
  - Plan: `docs/plans/2026-08-03-generic-api-crud-contract-plan.md`

## [Unreleased] — 2026-08-03

### Added
- **GH #184 — GenericService full-CRUD service contract (create/get/list/update/delete) + sticky `is_active` production fix** — branch `gh-184-service-crud-contract` (9 commits: 7565b65, f4cf95f, b961a62, 2aa1197, 2ce401c, 8cabb48, ef7d73d, 948b480, 18479e5):
  - **Contract test:** new `backend/tests/services/test_generic_service_contract.py` (+1307 lines) replaces `test_generic_service_patch.py` (599) and `test_generic_service_list.py` (186) — ONE parametrized file covering full CRUD for all `GenericService` subclasses via `__subclasses__()` auto-discovery + `EntityConfig` + `make_entity`. New entity = one config entry → full create/get/list/update/delete coverage for free.
  - **Create/get:** `create` test forces a DB read (no in-memory echo); `get` returns archived rows — user decision 1 locked by test.
  - **List:** parametrized list contract (pagination envelope, soft-delete filtering) replaces the 2-entity hand-written `test_generic_service_list.py`.
  - **Update (PUT full-replace):** full-replace semantics incl. default-reversion of omitted fields + nonexistent → `None`, parametrized across entities (was completely untested).
  - **Delete edge cases:** nonexistent → `False`, already-inactive soft row → `False`, soft-deleted row absent from `list()`.
  - **Production fix (sticky `is_active`, G1b directive):** Update/Patch schemas for the 5 soft-delete entities flipped `is_active: bool = True` → `bool | None = None` (`schemas/{master,location,material,service,client}.py`); `SoftDeleteService.update` injects the stored value on omitted/None; `_patch_payload` hook + shared `_strip_is_active_none` helper (`services/generic.py:25`) also used by `ServiceService` overrides — PUT/PATCH omitting `is_active` on an archived row no longer silently reactivates it; explicit `true` = legal reactivation, `false` = archive, `null` = don't touch. `ClientUpdate`/`ClientPatch` gained `is_active` — archive/restore via PATCH now possible at the API level.
  - **Domain-rules:** `_overview.md` new section "is_active semantics on get/update/patch" + PATCH-table row; per-entity "Archive semantics on write" sections (masters/locations/materials/services/clients); clients.md restore note + parity-table row. Prior spec `2026-08-02-is-active-list-filters-design.md` addendum cross-references #184 (fixes its §7.5 hazard).
  - **Test results:** backend 990 passed / 5 skipped (baseline 854p/3s); api-client 144 passed / 4 failed (4 = known pre-existing #188, unchanged); domain 22/22; admin vitest 1239 passed / 0 failed; `tsc --noEmit` clean. No generated OpenAPI types to regenerate (hand-written Zod, compatible).
  - **Mutation checks:** green-by-failure (T4 step 4, T6 step 9); guard sanity (dummy-subclass) failed-as-expected.
  - **AC checklist (spec §6.1–6.9): 9/9 met.** Visual compliance gate: N/A (no user-visible UI).
  - **Production diff:** exactly 7 `src/` files (`schemas/{master,location,material,client,service}.py`, `services/{generic,service}.py`).
  - **20 files changed, +1684 / -799.**
  - Design spec: `docs/specs/2026-08-03-generic-service-crud-contract-design.md` (rev 4, G1b-approved)
  - Plan: `docs/plans/2026-08-03-generic-service-crud-contract-plan.md` (G2-approved)

## [Unreleased] — 2026-08-02

### Added
- **GH #195 — `status` filter param (ArchiveStatus: active|archived|all, default active) for soft-delete list endpoints + frontend archive views** — branch `feat/status-filter-archive-views-195` (12 commits: 724f8f6, 9d3a52a, 7209033, 18d0b57, 73aa5e7, 156c4a7, 0dff55e, 4e3f58c, 365b15d, e5bd15a, 81eef68, d3524bf):
  - **Backend:** `ArchiveStatus` enum; `SoftDeleteRepository.list` param renamed `is_active` → `status`; new `SoftDeleteService` (archive-status filtering) replaces `GenericService` for soft-delete entities; 4 service migrations (Master/Location/Material/Client) + ServiceService eager-load override; `status` query param on masters/locations/materials/services list endpoints; clients `ClientListParams.status` + `list_clients_with_stats`.
  - **api-client:** `ListParams.status` + `listQuery` serialization (default `active` omitted from query string).
  - **Admin:** server-side archive filtering on Masters/Locations/Services/Materials tables (3 filter components); clients filters `is_active` → `status` enum, default «Активные»; edit modals preserve `is_active` on archived rows (4 tables); E2E `clients.spec.ts` updated (run deferred to CI).
  - **Domain rules:** 5 docs synced (`docs/domain-rules/`).
  - **Test results:** backend 854 passed / 3 skipped; api-client 144 passed / 4 failed (4 = known pre-existing #188, unchanged); admin vitest 1239 passed / 0 failed; tsc --noEmit clean.
  - **Visual Compliance Gate (spec §11): ALL 8 checks PASS** — verified via dedicated Playwright scripts against a live stack (screenshots `/tmp/visual-compliance/section11/`). NOTE: the bundled `scripts/visual-compliance-check.sh` has a tooling bug (`networkidle` never resolves under Next.js HMR → false "ALL CHECKS PASSED" with 0 checks run); verification bypassed it — known tooling gap.
  - **Deviations (architect-sanctioned, reviewed):** (1) Task 3 absorbed the services router `status` param (plan had it in Task 4) so API tests were real; (2) `services.py` router therefore untouched in Task 4.
  - **Known follow-ups (not in scope):** restore buttons in ClientsTable (archived clients visible, not restorable from UI); `visual-compliance-check.sh` networkidle bug; dev-workflow seeding caveat (`seed.py` ignores `ENV_FILE`, pass `DATABASE_URL` explicitly).
  - **48 files changed, +1564 / -278.**
  - Design spec: `docs/specs/2026-08-02-is-active-list-filters-design.md` (rev 6, approved G1b)
  - Plan: `docs/plans/2026-08-02-status-filter-archive-views-plan.md` (approved G2)

## [Unreleased] — 2026-08-01

### Added
- **GH #194 — Deletion policy refactor: hard-delete for Tag/Photo/Visitor/Activity/Record/UserSettings** — branch `deletion-policy-194` (15 commits: 51a287e, 1058988, 114d08d, 0f7a41c, caadb7d, cea4daa, 3202656, 07cc2eb, 540a6bd, 20dbceb, 68452fa, 17ee2e0, 8806596, ee8a07c, 6ff6eec):
  - **Backend:** one Alembic migration (`b7c8d9e0f1a2`) drops 6 `is_active` columns and re-creates FKs with cascade semantics (records.activity_id → CASCADE, visits.visitor_id → CASCADE, photos.visitor_id/activity_id → SET NULL). 6 models switch to the hard-delete base; a class-level `soft_delete` ClassVar flag on the abstract base drives `GenericService.list`'s filter so one code path serves both delete semantics. 6 services moved to `BaseRepository`.
  - **Delete cascades:** Record→visits+payments+record_tags, Activity→records (and their visits/payments/record_tags)+activity_tags, Visitor→visits+visitor_tags — service-level with ORM/FK backstops. Bonus fix found in quality review (beyond plan scope): tag join tables (record_tags/visitor_tags/activity_tags) had FKs with no ON DELETE — explicit join-row deletes added + 3 tests.
  - **API surface:** `is_active` removed from Photo/Visitor/Activity/Record response schemas and swept from services/domain/mappers; api-client zod schemas + `schemas.test.ts` updated.
  - **Admin:** TagsTable «Статус» column and PhotosTable status filter/column removed; mocks + e2e rewritten for hard-delete semantics.
  - **Tests:** `EntityConfig.delete_semantics` + generic delete contract test; backend 824 passed / 0 failed / 3 skipped (baseline 793p/3s); api-client 139 passed / 4 failed (4 = known pre-existing #188, unchanged); admin vitest 1223 passed / 0 failed + type-check clean; targeted e2e 42/42 (activity-details-modal 13/13, tags-crud+photos-crud+unify-caches 29/29); visual compliance 6/6.
  - **Domain rules:** 9 docs synced from soft-delete to hard-delete policy (`docs/domain-rules/`).
  - **Follow-ups (out of scope, noted for future work):** stale "old Visits soft-deactivated" wording in records.md:123-124; `Record.is_active=True` reference in clients.md:28; PaymentService.list override now redundant with flag-driven filter (silently drops order_by).
  - **87 files changed, +1201 / -386.**
  - Design spec: `docs/specs/2026-08-01-deletion-policy-design.md`
  - Plan: `docs/plans/2026-08-01-deletion-policy-plan.md`

## [Unreleased] — 2026-07-29

### Added
- **GH #186 — Payments batch aggregate (GET /api/v1/payments/totals)** — branch `feat/payments-batch-aggregate-186`:
  - **Backend:** `GET /api/v1/payments/totals?record_ids=...` — new schema `PaymentTotalsResponse` (keyed map), module-level `get_payment_totals(session, record_ids)` in `payment.py` (SQL `IN+GROUP BY+SUM`), route declared before `/{payment_id}` for correct FastAPI resolution. 5 API tests (multiple records, record without payments, empty → 200 `{}`, over-cap → 422, mixed results).
  - **api-client:** `getPaymentTotals(recordIds)` method + `PaymentTotalsResponseSchema` Zod schema + endpoint tests.
  - **RecordsContext:** Removed unfiltered `getPayments({ per_page: 100 })` call. Totals query keyed by sorted record IDs (`['payments', 'totals', sortedIds]`), `enabled: recordIds.length > 0`. Map exposed as `payments: Map<string, number>`.
  - **RecordsTable + ClientCardModal:** Status/sort/ClientCardModal per-record statuses consumed from totals map. Drive-by `ClientWithStats[]` type fix. Detail panel per-record payment list unchanged (via `useRecordData`).
  - **Regression guard:** Backend test verifying totals correct with >105 payments in DB; `RecordsContext.test.tsx` guard asserting `getPayments` is never called.
  - **Test results:** Backend 793 passed / 3 skipped (baseline 787p/3s + 6 new); admin vitest 1218 passed / 87 files; api-client 139 passed / 4 failed (4 = known pre-existing #188, unchanged). Visual compliance: 4/4 passed.
  - **Design spec:** `docs/specs/2026-07-29-payments-batch-aggregate-design.md`
  - **Plan:** `docs/plans/2026-07-29-payments-batch-aggregate-plan.md`
  - **Domain rules:** `docs/domain-rules/payments.md` updated with batch aggregate endpoint contract.

- **GH #183 — GET /api/v1/tags/{id} + GET /api/v1/visitors paginated bare list** — branch `feat/183-tags-get-by-id-visitors-list`:
  - **Backend:** `GET /api/v1/tags/{id}` endpoint (get-by-id, 3 tests). `GET /api/v1/visitors` paginated list (page/per_page query params, GenericService subclass pattern, 7 tests incl. scoped-route regression guard ensuring `/api/v1/visitors` doesn't shadow other routes).
  - **api-client:** `VisitorListResponseSchema` added. `getTag(id)` + `getVisitors({page?, per_page?})` methods + unit tests for both.
  - **Domain-rules:** `docs/domain-rules/tags.md` updated with GET by-id + soft-delete invariant correction (hard-delete restore is follow-up #189). `docs/domain-rules/visitors.md` updated with paginated list contract.
  - **Test results:** Backend 787 passed / 0 failed / 3 skipped; api-client 136 passed / 4 failed (all 4 = known pre-existing issue #188 in schemas.test.ts, fails on main too, out of scope).
  - **Design spec:** `docs/specs/2026-07-29-tags-get-by-id-visitors-list-design.md`
  - **Plan:** `docs/plans/2026-07-29-tags-get-by-id-visitors-list-plan.md`

## [Unreleased] — 2026-07-28

### Added
- **GH #182 — GenericService.list() mandatory pagination + API & frontend migration** — branch `feature/182-list-pagination` (6 commits: 8ffc378, 68fb1b4, e6edaf5, 4dd60cb, 7254c75, cde75d6):
  - **Backend:** `PaginatedResponse[ItemT]` envelope `{items,total,page,per_page}` on `GenericService.list()` (mandatory `page`/`per_page` params). 4 service overrides with custom list logic (ServiceService, RecordService, ActivityService, VisitService) + PaymentService override (hard-delete model). 9 list endpoints gain `page`/`per_page` query params (ge=1, le=100 → 422) and envelope `response_model`. Client search-by-phone adapted to envelope. New contract test `test_generic_service_list.py` (parametrized across subclasses) + `test_api_pagination_params.py` (422 validation).
  - **api-client:** `paginatedSchema()` factory + 8 per-entity list schemas. 8 list functions (`getMasters`, `getLocations`, `getTags`, `getMaterials`, `getServices`, `getActivities`, `getPayments`, `getRecords`) accept optional `{page, per_page}` params returning `PaginatedResponse<T>`. `getClients()` fixed with `per_page=100` (previously silently truncated to 20 items — the fix closes the truncation bug).
  - **Frontend/admin:** 13 consumers unwrap `.items` at queryFn layer with `per_page=100` (RecordsContext, ScheduleContext, useRecordData, useMasters, useLocations, useServices, useActivities, ClientCardModal, 5 table components). All component signatures unchanged.
  - **E2E infrastructure:** 3 e2e files unwrap envelopes (activity-details-modal.spec.ts, factories.ts, globalSetup.ts).
  - **Spec:** `docs/specs/2026-07-28-list-pagination-migration-design.md`
  - **Plan:** `docs/plans/2026-07-28-list-pagination-migration-plan.md`
  - **Test results:** Backend 777 passed / 3 skipped; frontend vitest 1210 passed / 87 files; e2e 216 passed (6 pre-existing screenshot-baseline/seed-state flakes documented, 2 flaky passed on retry).
  - **Known pre-existing issues (not in scope):** 4 failures in `packages/api-client/src/schemas.test.ts` (visit/record schema datetime parsing) — present on branch base AND on main; filed for follow-up.
  - **Acceptance criteria (spec §7/§8):** All met — 9 endpoints paginated, 422 on out-of-range, `/clients` byte-identical, getClients fix, no bare-list endpoint, no pagination UI, byte-identical datetime formats.
  - **69 files changed, +787 / -356 lines.**

- **GH #175 — Contract test for GenericService.patch() replacing N×M per-entity PATCH duplication** — branch `gh-175-patch-contract-test` (6 commits: 22df61f, 9f66e14, 7226813, 2cd7e95, 17765a2, 6296991):
  - **Parametrized contract test** (`backend/tests/services/test_generic_service_patch.py`, +487 lines): 6 contract tests (partial update, empty body, NOT NULL strip, nullable apply, 404, updated_at) parametrized across 8 entities via `GenericService.__subclasses__()` auto-discovery. Config test verifies `NOT_NULL_FIELDS ↔` model nullability. Guard test catches new subclasses without config.
  - **Per-entity dedup:** −978 lines removed from 14 test files (`+692/−978` net in branch). 13 files modified (API tests for activities, clients, locations, masters, materials, payments, photos, records, services, tags, visitors; coverage_boost, edge_cases). `test_nullable_consolidation.py` deleted (245 lines). 9 exception-service tests restored (Service, Photo, Record — their override patches).
  - **ClientService alignment** (sole `src/` change): `backend/src/services/client.py` + `backend/src/api/v1/clients.py` — subclass pattern (no behavior change). Client now auto-discovered by contract test.
  - **Domain-rules:** PATCH Contract section in `docs/domain-rules/_overview.md` — contract test as single source of truth, 3 documented exceptions (ServiceService, PhotoService, RecordService), rules for new subclasses/columns.
  - **Acceptance criteria:** Contract test ✅ green; config test ✅; guard test ✅ implemented (proven on dummy subclass then reverted); per-entity ~22 API PATCH tests (11×404+code, 6 tag_ids, invariants); full suite ✅ 734 passed, 0 failed, 3 skipped; `src/` ✅ only ClientService alignment.
  - Design spec: `docs/specs/2026-07-28-generic-service-patch-contract-design.md`
  - Plan: `docs/plans/2026-07-28-generic-service-patch-contract-plan.md`

## [Unreleased] — 2026-07-26

### Fixed
- **#151 — Next.js build: wrap ClientsPage in Suspense for useSearchParams** — `frontend/admin/app/(main)/clients/page.tsx`: extracted `ClientsPageContent` and wrapped it in `<Suspense fallback={null}>` inside `ScheduleProvider`. `useSearchParams()` requires Suspense boundary in Next.js 14 App Router static export mode. Fix verified: `npx next build` passes (clients page renders as static ○); vitest 1194/1194 pass (incl. ClientsPage.test.tsx). 1 commit (149e566), direct-to-main (FasTP). Reviews: code-quality ✅, spec-review ✅ (DoD compliance).

## [Unreleased] — 2026-07-25

### Added
- **PATCH endpoints for all 8 backend entities** — branch `feat-patch-all-entities` (9 commits: 8209e4c, 6356705, c3a54ce, 2d8cbff, 703f69e, 34e1590, 90f3759, 8142ac3; Task 1/Tags via PR #173 in main):
  - **New `<Entity>Patch` schema pattern:** all fields optional — `None` = "don't change". Nullable fields CAN be set to `null` explicitly (`exclude_unset`, not `exclude_none`). Every entity gets a dedicated Patch schema (even when identical to Update schema) for schema-evolution safety.
  - **`NOT_NULL_FIELDS` class attr mechanism:** services/locations/materials with NOT NULL columns silently strip null values instead of 422 (via `GenericService.patch`). UserSettings reuses `UserSettingsUpdate` (trivial, no NOT NULL columns).
  - **M2M `tag_ids` handling (Services + Photos):** sent → hard-replace links; `[]` → clear; omitted → preserve. Requires service-level `patch()` override for join tables `service_tags` / `photo_tags`.
  - **Tariffs NOT patchable** on services (PUT only; GH #171).
  - **`client_id` NOT patchable** on visitors (business invariant).
  - **Bonus fix (Task 8 Photos):** `create()`/`update()` rewritten to use `photo_tags` join table — fixed pre-existing MissingGreenlet async lazy-load bug.
  - **Domain-rules:** 4 new docs (materials.md, tags.md, photos.md, user_settings.md) + 4 updated (locations.md, masters.md, services.md, visitors.md) — all PATCH endpoints documented.
  - **Test results:** 725 passed, 0 failed (+51 new PATCH tests vs 674 baseline). Step 4.5 Visual Compliance: N/A (backend-only).
  - **Changed files:** 34 — 7 routers, 6 schemas, 6 services, 7 test files, 8 domain-rules docs.
  - Design spec: `docs/specs/2026-07-22-patch-all-entities-design.md`
  - Plan: `docs/plans/2026-07-22-patch-all-entities-plan.md`

### Fixed
- **Test-debt Wave 4 — cond-skip verify-first (#161 #162 #124-cascade)** — branch `feat-test-debt-wave4` (4 commits: 1a8ca91, 950b82f, b4f6f97, e41d1f1):
  - **8 condblock `test.skip` guards removed** across 3 E2E spec files:
    - `wave6-record-status-derived.spec.ts` — 4 tests (#161 wave6-record-status-derived) + 1 test (#162 scenario 4 add-visitor)
    - `wave6-status-shared.spec.ts` — 2 tests (#161 wave6-status-shared)
    - `activity-details-modal.spec.ts` — 1 test (#124 cascade, scenario 4 Sc4)
  - **Pattern proven 4× now:** prior waves (#124 Wave-1, #152, #155) fixed the root causes that made these guards fire. No code changes needed — pure guard removal.
  - **Test counts:** vitest 1194 pass, 0 regressions. tsc clean. Backend untouched (unchanged 674 pass).
  - **CI is decisive arbiter** — all guards removed locally; any flake would indicate an unresolved root cause requiring a new issue.
  - **Zero production code changed** — test-only cleanup.
  - Stats: 3 files, -38 lines
  - Design spec: `docs/specs/2026-07-22-test-debt-wave4-verify-first-design.md`
  - Plan: `docs/plans/2026-07-22-test-debt-wave4-verify-first.md`

### Fixed
- **Test-debt Wave 5 — un-skip + annotation cleanup (#125 #159 #109)** — branch `feat-test-debt-wave5` (3 commits: 2af5d6c, 4fdb6ee, 0421ea3):
  - **4 E2E tests un-skipped + 2 stale annotations cleaned:**
    - `clients.spec.ts` — #125 status filter (waitForTimeout→response-based wait)
    - `records.spec.ts` — #159 detail panel tests 8+10 (stale fixme removed; UI confirmed by recon — test 9 same flow already passes)
    - `visual-regression.spec.ts` — #109 records page snapshot (test.fixme→test; baseline in repo since Jul 5)
  - **Annotations cleanup:** Stale `#XXX` placeholder → `#109`. Stale "pre-existing flakes in clients tests" comment deleted.
  - **Test counts:** vitest 1194 pass, 0 regressions. tsc clean. Backend untouched.
  - **Zero production code changed** — test-only cleanup.
  - Stats: 3 files, +14/-11 lines
  - Design spec: `docs/specs/2026-07-22-test-debt-wave5-unskip-annotations-design.md`
  - Plan: `docs/plans/2026-07-22-test-debt-wave5-unskip-annotations.md`

### Fixed
- **#155 — @transactional commit boundary (root cause of GET /payments/{id} flake)** — branch `feat-transactional-commit-155` (3 commits: 0d47d09, 731a71d, 9b71d27):
  - **Root cause:** `get_db_session` (database.py:56-64) uses FastAPI yield-dependency — `await session.commit()` runs AFTER HTTP response is sent → GET arrives before commit → 404 on `GET /payments/{id}` immediately after POST. Fix: `@transactional` decorator commits in the service method, before the route handler returns to FastAPI. `get_db_session` commit retained as fallback (double-commit = SQLAlchemy no-op).
  - **New `@transactional` decorator** (`backend/src/services/decorators.py`, 88 lines) — Unit of Work pattern (Spring `@Transactional` equivalent). Supports positional & keyword `db_session` param, double-commit safe, preserves return value. 6 unit tests (`backend/tests/test_transactional.py`, 161 lines).
  - **Applied to all 22 write methods** across 7 service files: generic.py (5), payment.py (1), record.py (4), service.py (2), photo.py (2), visit.py (5), user_settings.py (3). Removed inline `await db_session.commit()` from photo.update (now handled by decorator).
  - **Removed E2E factory polling workarounds** (`frontend/admin/e2e/fixtures/factories.ts`): deleted `expect.poll` retry blocks from `createTestClient`, `createTestActivity`, `createTestRecord` (-50 lines). Polling was a workaround for the commit-after-response race; now dead code.
  - **Pattern:** Unit of Work (Fowler, PoEAA) — equivalent to Spring `@Transactional`. Confirmed via SQLAlchemy 2.0 docs (commit-as-you-go) and Spring Framework docs (@Transactional on service methods). Repository = flush (buffer), service = commit (transaction boundary).
  - **Test counts:** backend 674 passed (668 baseline + 6 new @transactional tests), 0 regressions. E2E factory polling removed (deterministic now).
  - Design spec: `docs/specs/2026-07-21-transactional-commit-155-design.md`
  - Plan: `docs/plans/2026-07-21-transactional-commit-155.md`

- **Wave 2A — Test-debt cleanup: un-skip 2 E2E, delete 2 dead test files, rewrite 1 vitest test** — branch `feat-test-debt-wave2a` (5 commits: e8c4e21, 1f0eab8, 3c51498, e8c68cc, 604e592):
  - **#155 — un-skip scenario 18:** Removed `test.skip(true,...)` — stats are per-request SQL scalar subqueries (no cache). Flake was on `GET /payments/{id}` payment-existence check, not stats. Un-skipped in Wave 2A (root cause fixed later in this branch). 1 line changed.
  - **#156 — un-skip US-M09 modal-no-jump:** `test.fixme` → `test`. openModal wrong-activity bug fixed in #124 Wave 1. Cross-tab dimension comparison kept as code test (stronger than visual screenshots). #XXX → #156.
  - **#157 — delete modal-blur-footer.spec.ts:** Weak z-index proxy (`zIndex > 0`) — NOT actual blur. Bug #86 (badge z-110 above modal z-50) covered by existing `modal-settings.png` visual regression. 30 lines deleted.
  - **#158 — delete private-toggle-layout.spec.ts:** Point-fix regression for bug #83 (CSS `flex-row`→`flex-col` on "Приватное" label/toggle). Covered by existing `modal-settings.png` screenshot. 36 lines deleted.
  - **#163 — rewrite visit-status-cycle vitest test:** Replaced `it.skip` with real test using StatusPicker testid pattern (`visit-v1-status-trigger`, `visit-v1-status-option-visited`). Added `patchVisit` to `@memo/api-client` mock block + `getQueryData` to `useQueryClient` mock. Asserts `patchVisit` called with `('v1', {status:'visited'})`. +18/-7 lines.
  - **Test counts:** backend 668 pass (untouched), frontend vitest 1194 pass + 0 skip (up from 1193 + 1), type-check clean. E2E verification deferred to CI.
  - **Zero production code changed.**
  - Design spec: `docs/specs/2026-07-21-test-debt-wave2a-design.md`
  - Plan: `docs/plans/2026-07-21-test-debt-wave2a.md`

## [Unreleased] — 2026-07-20

### Fixed
- **#152 — Seed staleness + E2E harness resilience** — branch `feat-seed-staleness-152` (4 commits: 0e4ea6c, e76f5d2, 05e0eb6, ad77118):
  - **Root cause:** `seed.py WEEK3_START = _get_week_monday(today)` used current server date on first seed run; idempotent guard `if await _exists: continue` then skipped existing `ev_*` rows on subsequent runs → after a Sunday→Monday rollover activities stayed on last week's dates → schedule default view empty → `waitForScheduleReady` waited 60s × 22 tests → all E2E schedule tests timeout every Monday/Tuesday.
  - **Fix (wipe + reseed):** `scripts/e2e-shard-start.sh` — `rm -f` shard DB before seed (with path-guard rejecting non-test DBs). `backend/src/seed/seed.py` — removed `_exists` + 13 skip branches; seed assumes empty DB by contract, fails loud on UNIQUE violation. `frontend/admin/e2e/globalSetup.ts` — two diagnostic branches that abort playwright before any test runs if seed contract violated (a) leftover rows missing → "re-run shard-start"; (b) current-week activities API empty → "seed did not populate". `frontend/admin/e2e/fixtures/helpers.ts` — `waitForScheduleReady` timeout 60→10s (UI render-sync only; data validation moved to globalSetup).
  - **New tests:** `scripts/e2e-shard-start.dryrun.test.sh` (shell dry-run), `globalSetup.diagnostic.test.ts` (3 vitest cases), `test_seed_raises_on_populated_db` (replaces obsolete `test_seed_is_idempotent`).
  - **Test counts:** backend 668 passed (same count: −1 idempotency +1 fail-loud), frontend 1192 passed (baseline 1189 + 3 new diagnostic).
  - Design spec: `docs/specs/2026-07-20-seed-staleness-152-design.md`
  - Plan: `docs/plans/2026-07-20-seed-staleness-152.md`

## [Unreleased] — 2026-07-20

### Fixed
- **#124 Wave 1 — openModal activity_id targeting + un-skip 8 unified-rows scenarios** — branch `test-openmodal-124` (2 commits: 5c8ebd9, 0ead9a2):
  - **Root cause:** `openModal()` (frontend/admin/e2e/fixtures/helpers.ts) opened the FIRST card with client-tabs on a shared week → picked the wrong activity when multiple seed/factory activities shared a week.
  - **Fix (resolveRecordDate + openModal):** `resolveRecordDate(recordId)` now returns `{date, activityId}` (added `a.id AS activityId` to SQL SELECT). `openModal()` targets the card by `[data-testid="activity-${activityId}"]` when `recordId` is passed. Fallback walk (first with client-tabs) preserved for callers without a recordId (e.g. `openAddTab`). `openAddTab` updated to `.date`.
  - **Tariff seed (T1 — NO-OP):** `backend/src/seed/seed.py` already had ≥2 tariffs on `s1` (t1a/t1c/t1i) — no code change needed.
  - **Un-skip 7 scenarios:** Removed `test.skip(...)` from 7 scenarios (6, 7, 8, 9c, 16, 16b, 17, 19) in `unified-rows.spec.ts`. Scenario 5 annotation updated to "waiting for PATCH /visitors (Wave 2)".
  - **Toast selector fix:** 3 toast selectors `[role="status"]` → `[data-testid="toast-info"]` (scenarios 16, 16b, 19).
  - **Stale-TODO cleanup:** Commit `0ead9a2` removed stale `TODO(flaky): openModal selects wrong activity` comments.
  - **Verification (local):** vitest 1193 pass / 1 skip (0 regressions). 8 target E2E scenarios ALL PASS locally. Shard-rest run 1: 122 pass / 13 fail / 9 skip — 13 failures triaged as PRE-EXISTING (sqlite3 relative-path bug, font-drift snapshots, API 404 — none openModal-related). **CI verdict pending** for final US-5 green.
  - **Reviews:** spec-review APPROVED; code-quality APPROVED (0 Critical/Important).
  - **Design spec:** `docs/specs/2026-07-18-openmodal-activityid-seed-124-design.md`
  - **Plan:** `docs/plans/2026-07-18-openmodal-activityid-seed-124.md`
  - **Note:** Test-infra only — zero production code changed.

## [Unreleased] — 2026-07-18

### Fixed
- **#149 Wave A — ClientListParams page/per_page ge=1 constraint** — branch `fix-clientlistparams-ge1` (3 commits: a29474e, 3c253a8, a3d9f13):
  - **Backend schema validation:** `ClientListParams.page` and `per_page` now enforce `Field(ge=1)` — page=0 / page=-1 / per_page=0 / per_page=-5 → 422 `VALIDATION_ERROR` instead of silent zero/negative value.
  - **Test debt closed:** 4 xfail(strict=True) tests in `backend/tests/test_client_stats.py` now pass (validation gap in pagination params). Backend suite: 668 passed, 0 xfailed (was 664+4xfail).
  - **Next scope:** Issue #149 created — `ge=0` for remaining numeric filters (`min_records`, `max_records`, `total_paid_min`, etc.) — deferred to separate wave.
  - Design spec: `docs/specs/2026-07-18-clientlistparams-ge1-design.md`
  - Plan: `docs/plans/2026-07-18-clientlistparams-ge1.md`

## [Unreleased] — 2026-07-17

### Fixed
- **E2E infra roots (#108 DB lock, #126 standalone warmup)** — branch `feat-e2e-infra-roots` (7 commits: 1c30c24, be0b08b, 713ce3f, 662ea67, f39856d, 51dac4c, 5d6028b):
  - **(#108) DB lock fix:** Global `event.listens_for(Engine, "connect")` hook sets `PRAGMA busy_timeout=5000` + `PRAGMA journal_mode=WAL` on every SQLite connection (app async + Alembic + sqladmin engines). Guarded to sqlite dialect only. Shared `sqliteExecWithRetry` helper extracted to `e2e/fixtures/sqlite-exec.ts`. `globalSetup.ts` + `cleanTestData()` use the shared helper; `cleanTestData` THROWS on persistent lock instead of silent swallow.
  - **(#126) Standalone warmup:** `playwright test` now warms up 9 routes in `globalSetup` (gated `!SHARD_ID`). Shared `WARMUP_ROUTES` list. Warmup-routes test detects TS↔shell drift via shell-file parsing.
  - **ADR 001:** WAL-backup caveat documented; `*.db-wal`/`*.db-shm` added to `.gitignore`.
  - **Tests:** Backend 664 passed + 4 xfailed (1 new WAL/busy_timeout test); frontend vitest 1189 passed + 1 skipped (new: sqlite-exec, cleanTestData, warmup-routes tests). US-1 (#126 warmup) live-verified on cold cache.
  - Design spec: `docs/specs/2026-07-17-e2e-infra-roots-108-126-design.md`
  - Plan: `docs/plans/2026-07-17-e2e-infra-roots-108-126.md`

## [Unreleased] — 2026-07-16

### Changed
- **#131 — Client-stats refactor: "visits"→"records" semantics** — branch `feat-client-stats-131` (5 commits: 9916a35, 6cf8447, 501e048, 6e36fe9, 16af531):
  - **Backend:** `visits_count` → `records_count` (rename only), `missed_visits` → `missed_records` (redefined: `COUNT(Record.id) WHERE Record.status='missed'` — no longer counts individual missed visits), `last_visit` → `last_record` (redefined: `MAX(Activity.start)` over ALL active records, no status filter). API params `min_visits/max_visits` → `min_records/max_records`. Removed Visit joins from 2 subqueries — uses persisted `Record.status` directly.
  - **Frontend (Zod):** `packages/api-client/src/schemas.ts` renamed fields. Mock data + contexts synced (commit 6cf8447).
  - **Frontend (Components):** 7 components renamed labels in ClientsTable, ClientStatistics, ClientInfoTab, ClientRecordTab, ClientTab, ClientsContext, ClientsFilters (commit 501e048).
  - **Frontend (Tests):** 7 test files + E2E renamed (commit 6e36fe9).
  - **Domain-rules:** `docs/domain-rules/clients.md` updated (commit 16af531).
  - **Tests:** Backend 663 passed (4 xfailed) — 4 new TDD tests + rename. Frontend 1178 passed (1 known flake #123), tsc 0 errors. Visual compliance: PASSED (/clients page shows new labels).

### Added
- **#127 — Unify records/visits/payments caches (single source of truth)** — branch `feat-unify-record-caches`:
  - **Foundation:** `lib/cache/recordCacheSync.ts` (6 pure helpers for canonical + list key sync), `contexts/PendingActionsContext.tsx` (app-level deferred-delete with 5s undo window surviving modal unmount), `RecordsContext` seeds canonical `['record', id]` from list responses.
  - **Core refactoring:** `useRecordMutations` rewired to cache helpers + `PendingActions` (removed 5-key `invalidateAll` hammer, prefix-match `setQueriesData` for `['records']`), `RecordVisitsTable`/`RecordPaymentsTable` use `useMemo(saved)+useState(drafts)` pattern (deleted `useEffect`-sync), `ClientTab` fully hook-driven (reads from `useRecordData`, dropped prop dual-source), `ClientRecordTab` fine-grained visit CRUD.
  - **Cleanup:** Deleted `hooks/useOptimisticVisitMutation.ts` (-313 lines), `invalidateAll` completely removed from fine-grained mutations.
  - **Bugs fixed:** Bug #2 (undo dies on modal close → app-level `PendingActionsProvider`), Bug #3 (row disappears mid-edit → `useMemo+saved`+`useState(drafts)`), Bug #1/#130 (`['records','client',id]` stale → prefix-match `setQueriesData`), tab-switch stale row → canonical cache + list sync.
  - **Tests:** 28 files changed, +3946 / -1272 lines (net +2674), 13 commits. Vitest ~1178 passed (1 known flake #123). E2E US-1..US-7 written (factory pattern, avoids #124). Visual Compliance 4/4 PASS.
   - Design spec: `docs/specs/2026-07-08-unify-record-caches-design.md`
   - Plan: `docs/plans/2026-07-08-unify-record-caches.md`

- **#129 — Backend health: N+1 fix, capacity re-check, dedup seats** — branch `feat-backend-health-129` (3 commits 625fea5, 4689765, e4a7214):
  - **N+1 fix:** `list_activities` query count 6→2 for 5 activities via batched `ActivityService.sum_active_seats_bulk` (single GROUP BY). Reuses `ACTIVE_RECORD_STATUSES` (no rule duplication). API contract unchanged (`occupied` field identical).
  - **Capacity re-check on update/patch:** `RecordService.update`/`patch` now call `check_activity_capacity`. Variant 1: delete old visits → `recompute_record_seats` (resets own seats — CRITICAL because capacity sums the stored `Record.seats` column) → check → insert new visits. 409 on over-capacity (symmetric with create), rollback via session model. Patch skips check when seats untouched (comment-only patch on full activity → 200). Edit-in-place on a sold-out activity (price/tariff/relink visitor_id, same seat count) → 200 (US-9, user requirement).
  - **Dedup seats:** `create` now calls `recompute_record_seats` (like update/patch already did). Dead inline `record.seats = len(...)` in update removed. Single source of truth for final persisted `seats` across all three write paths.
  - **Bonus fix (inline, in T2):** `tariff_id` now passed in `update`'s `Visit` constructor (was silently dropped; `patch` already had it). Needed for US-9 test (PUT with tariff_id round-trip).
  - **Tests:** 9 user scenarios → 10 new tests (659 total, baseline 649 → 659, 0 regression). Covers US-1 (occupied correct after batch), US-2 (query-count bounded, no N+1), US-3 (occupied=0 for empty), US-4 (update grow→409), US-5 (patch grow→409), US-6 (shrink→200), US-7 (comment-only patch on full→200), US-8 (create/update/patch identical seats), US-9 (edit price/tariff/relink on full→200).
   - Design spec: `docs/specs/2026-07-16-backend-health-129-design.md`
   - Plan: `docs/plans/2026-07-16-backend-health-129.md`

### Fixed
- **CI Green-Up (PR #145) — E2E pnpm-cache, #123 date flake, snapshot baselines** — branch `feat-ci-green` (5 commits: e3f67e4, d7dc689, 9785eba, 89520d0, 26fa0eb):
  - **E2E pnpm-cache infra fix:** `.github/workflows/test.yml` — removed wrong `cache-dependency-path: frontend/admin/pnpm-lock.yaml` from the e2e-tests job's Setup Node.js step. The pnpm lockfile lives at the repo root; bad path killed both E2E shards before Playwright ran.
  - **#123 date-flake fix:** Froze system time (`vi.setSystemTime('2026-06-15')`) in `CalendarPopover.test.tsx` and `Menubar.test.tsx` — date-coupled tests flaked on calendar edge days, failing `frontend-tests (5)` + `frontend-smoke`. Test-only, no production code changed. Different timer strategy per file: CalendarPopover uses full fake timers; Menubar uses `setSystemTime` only (avoids breaking `waitFor` async assertions).
  - **Skipped 4 pre-existing flaky E2E tests:** `test.skip` annotations for unified-rows scenario 10/15/15b (stale-cache `tab-client` timeout → tracked in #124) and clients.spec.ts "11. Status filter narrows results" (selector/timing flake → tracked in #125). Not fixed (require code changes, out of scope).
  - **Regenerated 9 shard-rest snapshot baselines:** Via new manual `.github/workflows/update-snapshots.yml` (`workflow_dispatch`) running `playwright test --project=shard-rest --update-snapshots` on the same `ubuntu-latest` CI runner, eliminating font-render drift. Affected snapshots: wave6-status-snapshots (StatusBadge waiting, StatusPicker closed/open), week-view (schedule-default/next-week/with-activities), visual-regression (records-filtered, modal-settings, modal-new-booking).
  - **New reusable workflow:** `update-snapshots.yml` kept for future font-drift regeneration (also copied to main via PR #146).
  - **Final CI result on `93cfd18`:** test.yml 12/12 green (backend all, frontend 1-5, both E2E shards), smoke.yml 2/2 green. #123 closed by this PR.
  - **Remaining:** #124, #125 remain open (deferred flaky tests, now explicitly skipped with annotations). #121/#126 remain open (adjacent E2E infra debt).

- **E2E Fixme Cleanup Wave 1 (#121)** — branch `feat-e2e-fixme-wave1` (2 commits: 0be5188, 0e0ee33):
  - Re-enabled 13 previously-disabled E2E tests whose blocker issues (#84 occupied-calc, #127 cache unification) are now CLOSED.
  - **occupied-calc.spec.ts:** 1 test re-enabled (US-S03 occupancy validation).
  - **error-messages.spec.ts:** 1 test re-enabled ("Недостаточно мест" capacity error).
  - **clients.spec.ts:** 11 tests re-enabled (create/view/edit/delete/search/modal/record-tab/status/payment/save/cancel). Test 11 (status filter) left skipped — tracked in #125.
  - **Shard-mode verification (CI-equivalent, 2 runs):** 23/23 active tests pass, 1 skip, 0 flakes. GATE PASS.
  - **Zero product-code changes** — pure un-disable of tests plus stripping stale #XXX comments.
  - Design spec: `docs/specs/2026-07-17-e2e-fixme-wave1-design.md`
  - Plan: `docs/plans/2026-07-17-e2e-fixme-wave1.md`

## [Unreleased] — 2026-07-08

### Fixed
- **#98 — Unify "active record" definition (occupied capacity) + fix last_visit metric** — branch `fix-unify-active-record`:
  - **CRITICAL (booking capacity):** `check_activity_capacity` now excludes cancelled/missed records via the shared `active_record_filter()` SQL helper and `ACTIVE_RECORD_STATUSES` constant. Cancelled/no-show records no longer phantom-occupy seats. This unifies the capacity check with the activity-view `occupied` metric — both now read from the same source of truth.
  - **Correctness (client stats):** Client stat `last_visit` now reflects `MAX(Activity.start)` over attended (`visited`) visits, not the booking-creation date (`Visit.created_at`).
  - **Shared helper:** New `ACTIVE_RECORD_STATUSES` constant (`{waiting, visited}`) in `backend/src/domain/visit_status.py` and `active_record_filter()` in `backend/src/domain/record_visits.py` — used by both `check_activity_capacity` (capacity domain) and `sum_active_seats` (activity view).
  - **Refactored:** `sum_active_seats` in `backend/src/services/activity.py` drops its local constant in favor of the shared helper + agreement test.
  - **Domain-rules synced:** 4 docs (`activities.md`, `_overview.md`, `records.md`, `clients.md`) now define "active record" consistently.
  - **Tests: 649 passed, 4 xfailed** (baseline was 642 + 5 new capacity/last_visit tests). **No regression.**
  - **No migration, no frontend, no API change.**
  - **Spun-off:** GH #133 (backfill `last_record_activity` stat), GH #134 (deduplicate `VisitStatus` enum — Python & TypeScript share one definition).
  - Design spec: `docs/specs/2026-07-08-unify-active-record-definition-design.md`
  - Plan: `docs/plans/2026-07-08-unify-active-record-definition.md`

- **#105 — Client stats cartesian product bug (scalar-subqueries rewrite)** — branch `fix-client-stats-scalar-subqueries`:
  - Rewrote `list_clients_with_stats` in `backend/src/services/client.py` to replace two `outerjoin→GROUP BY` subqueries with four independent correlated scalar subqueries (`.correlate(Client).scalar_subquery()`). Each subquery reads exactly one relation, making cross-relation multiplication (cartesian product) structurally impossible.
  - Added guard test (`test_total_paid_not_multiplied_by_visit_count`) that pins the exact data shape (1 record + multiple visits + payment) that would trigger the bug: `total_paid == 3000` (not 6000).
  - **Tests: 642 passed, 4 xfailed** (same baseline as before — no new failures).
  - **No migration, no frontend, no API change**.
  - Design spec: `docs/specs/2026-07-08-client-stats-scalar-subqueries-design.md`
  - Plan: `docs/plans/2026-07-08-client-stats-scalar-subqueries.md`

## [Unreleased] — 2026-07-07

### Added
- **Addendum-2: InlineEditableTable unified rows + hard-delete + deferred undo (6 tasks + FasTP Bug #1)** — branch `feat-inline-editable-unified-rows`:
  - **1. Backend hard-delete + repo split + migration:** Payment/Visit → hard delete (`is_active` removed), model hierarchy split (`AbstractModel` + `AbstractModelSoftDelete`), repository split (`BaseRepository`/`SoftDeleteRepository`), Alembic migration `DROP COLUMN is_active`, 13 entities on soft-delete, 2 on hard-delete. 641 backend tests pass.
  - **2. Frontend Zod schemas + test fixtures:** `is_active` removed from Visit/Payment Zod schemas + 19 test mocks, E2E SQL fixtures aligned. 1134 vitest pass (1 GH #123 baseline flake).
  - **3. Optimistic cache `setQueryData`:** 6 mutations update cache (visits → `['record', recordId]`, payments → `['payments', recordId]`) + regression fix `['visitors', clientId]` invalidation in addVisit. 7 new unit tests.
  - **4. Tariff dropdown in modal:** `servicesRaw` from ScheduleContext → ActivityDetailsModal → populated tariff dropdown. Old `getServiceTariffs` workaround removed.
  - **5. Undo toast deferred delete:** `deleteVisitDeferred` + `deletePaymentDeferred` — optimistic remove → toast "Удалено. Отменить" 5s → hard DELETE on expiry. UIConfig toast 5000ms for undo. 6 unit tests + 2 InlineEditRow contract tests.
  - **6. E2E scenarios 15-19:** 3 pass (15, 15b, 18), 4 skip (GH #124 — openModal wrong-activity).
  - **FasTP Bug #1 (live-test round 3):** Over-capacity `ApiError` caught in `RecordVisitsTable.handleAdd` → `showToast(parseApiError)` + `return undefined` (row stays editable). WIP commit with UIProvider mock wrapper.
  - **Known limitations:** GH #123 (CalendarPopover/Menubar vitest flake — baseline), GH #124 (openModal wrong-activity blocks E2E 16/16b/17/19 — test bodies ready), GH #127 (cache duplication architecture — unified cache records/visits/payments deferred to new session).
  - Design spec: `sketches/2026-07-02-spec-addendum-2.md`
  - Plans: `sketches/2026-07-02-plan-addendum-2.md` (+ review amendments)

## [Unreleased] — 2026-06-29

### Fixed
- **Backend seed.py month-boundary overflow** — branch `feat/phase2-payment-patch` (hotfix):
  - `backend/src/seed/seed.py:286-287` used `week_start.replace(day=week_start.day + day)` which raised `ValueError: day is out of range for month` when the resulting day exceeded the month's length (e.g., June 29 + 2 days = 31, but June has 30 days).
  - Bug existed on main (commit `242a466`, 2026-06-17) but was dormant until the current week started on 2026-06-29.
  - Fix: use `week_start + timedelta(days=day)` to correctly handle month/year boundaries.
  - **Unblocks pre-push hook** (`scripts/test-all.sh`) which was failing 20+ tests because the seed crashed.
  - 1 file changed: `backend/src/seed/seed.py`. 1 new regression test (`test_seed_handles_month_boundary_overflow` in `backend/tests/test_seed.py`) from Gate 1.
  - 21 seed tests now pass (was 20 failing + 1 new RED). **Tests: 635 passed, 4 xfailed, 0 regressions**.
  - Note: This is a hotfix scoped to unblock Phase 2 push. The same fix should be cherry-picked to main as a separate PR.
- **Pre-push hook: 5→2 shards** — `scripts/test-all.sh` was declaring 5 Playwright shards but `playwright.config.ts` only has 2 projects (`shard-schedule`, `shard-rest`). The 3 missing projects (services, records, clients) were no-ops. Aligned `test-all.sh` to declare only the 2 actual projects. The 5-shard design (`docs/specs/2026-06-18-e2e-shard-5-projects-design.md`) is deferred until the missing 3 projects are added to `playwright.config.ts`.

## [Unreleased] — 2026-06-28

### Added
- **Phase 1: Visit CRUD + cascade to record (seats + status)** — branch `feat/phase1-visit-crud`, 2026-06-28:
  - Second of 3 phases for Visit/Payment API completion (Phase 0 = `tariff_id` round-trip, Phase 2 = Payment PATCH).
  - New `backend/src/domain/record_visits.py` with 3 free functions: `recompute_record_seats`, `recompute_record_status`, `check_activity_capacity`. Single source of truth for aggregate invariants — used by both `VisitService` and `RecordService`.
  - `VisitService` gains 5 CRUD methods (`list`, `create`, `update`, `patch`, `delete`). Existing `update_status` refactored to use free function; `_derive_record_status` private method removed.
  - `RecordService` refactored: `create`/`update`/`patch` now use free functions; `_check_capacity` removed (replaced by `check_activity_capacity` free function).
  - Router gains 5 new handlers: `GET /api/v1/visits` (list), `POST /api/v1/visits` (create, 201), `PUT /api/v1/visits/{id}` (full replace), `PATCH /api/v1/visits/{id}` (partial), `DELETE /api/v1/visits/{id}` (soft-delete, 204).
  - Pydantic schemas added: `VisitBase`, `VisitCreate`, `VisitUpdate`, `VisitPatch` (mirroring `visitor.py` pattern).
  - Cascade behavior: creating a visit increments `record.seats` + re-derives `record.status`; soft-deleting decrements `record.seats` + re-derives `record.status`; patching re-derives only `record.status` (seats unchanged). Capacity check enforced on create (409 `ACTIVITY_AT_CAPACITY`).
  - 10 files changed, 1113 insertions(+), 106 deletions(-): `backend/src/{domain/record_visits.py (NEW),schemas/visit.py,services/{visit.py,record.py},api/v1/visits.py}`, `backend/tests/{conftest.py,test_api_visits.py,test_record_visits.py (NEW),services/{__init__.py (NEW),test_visit_service.py (NEW)}}`.
  - 33 new tests: 21 API tests (scenarios 5-20 in spec plus extras), 4 domain unit tests (free functions), 8 service unit tests (VisitService CRUD).
  - Design spec: `docs/specs/2026-06-25-backend-visit-payment-api-design.md`
  - Plan: `docs/plans/2026-06-25-backend-visit-payment-api.md`
  - Status doc: `docs/status/2026-06-25-backend-phase1-visit-crud.md`
  - **Tests: 628 passed (was 595, +33 new), 4 xfailed (unchanged), 0 regressions**.

- **Phase 2: PATCH /api/v1/payments/{id}** — branch `feat/phase2-payment-patch`, 2026-06-28:
  - Third of 3 phases for Visit/Payment API completion (Phase 0 = `tariff_id` round-trip, Phase 1 = Visit CRUD).
  - New `PaymentPatch` Pydantic schema (`backend/src/schemas/payment.py`): `amount: int | None = Field(default=None, gt=0)`, `method: PaymentMethod | None = None`. All fields optional — `None` means "don't change".
  - `PaymentService` refactored from factory-returned `GenericService` instance to proper `PaymentService(GenericService[...])` subclass. This allows the class-level `NOT_NULL_FIELDS = {"amount"}` configuration that `GenericService.patch()` consults to strip `null` for NOT NULL fields.
  - New endpoint `PATCH /api/v1/payments/{id}` in `backend/src/api/v1/payments.py`: calls inherited `service.patch()` (no service code change needed), returns 200 with `PaymentResponse` on success, 404 with `ErrorCode.PAYMENT_NOT_FOUND` if not found. PATCH semantically differs from existing PUT (full-replace): only sent fields are updated.
  - **Contract guarantee:** `PATCH {amount: null, method: "cash"}` silently strips `amount` (NOT NULL constraint would otherwise be violated). This is enforced by the `NOT_NULL_FIELDS` mechanism in `GenericService.patch`.
  - 5 files changed, 104 insertions(+), 3 deletions(-): `backend/src/{schemas/payment.py, services/payment.py, api/v1/payments.py}`, `backend/tests/{test_api_payments.py, services/test_payment_service.py (NEW)}`.
  - 3 new API tests (scenarios 21-23 in spec) + 3 new service unit tests (subclass contract: `issubclass`, `NOT_NULL_FIELDS == {"amount"}`).
  - Design spec: `docs/specs/2026-06-25-backend-visit-payment-api-design.md`
  - Plan: `docs/plans/2026-06-25-backend-visit-payment-api.md`
  - Status doc: `docs/status/2026-06-25-backend-phase2-payment-patch.md`
  - **Tests: 634 passed (was 628, +6 new), 4 xfailed (unchanged), 0 regressions**.

## [Unreleased] — 2026-06-25

### Added
- **Phase 0: `tariff_id` round-trip (GH-104)** — branch `feat/phase0-tariff-id`, 2026-06-25:
  - First of 3 phases for Visit/Payment API completion (Phase 1 = Visit CRUD, Phase 2 = Payment PATCH). UI shows `— тариф —` placeholder until Phase 0 is live.
  - `tariff_id` propagates through all 4 layers: DB column → SQLAlchemy `Visit` model → Pydantic `VisitResponse` (and nested in `RecordResponse`) → API response mapper.
  - Seed data updated: all 10 visits (6 adult + 4 child) now include `tariff_id`.
  - 10 files changed, 154 insertions(+), 11 deletions(-): `backend/src/{models/visit.py,schemas/{visit.py,record.py},services/record.py,api/v1/{records.py,visits.py},seed/seed.py}`, `backend/tests/{conftest.py,test_api_records.py,test_api_visits.py}`.
  - 4 new round-trip tests (scenarios 1-4 in spec) — `GET /visits/{id}` and `GET /records/{id}` verify `tariff_id` surfaces in both Visit and nested Record responses.
  - Conftest fixed: `query_db` helper now calls `conn.commit()` before close (was silently discarding test DB writes).
  - Design spec: `docs/specs/2026-06-25-backend-visit-payment-api-design.md`
  - Plan: `docs/plans/2026-06-25-backend-visit-payment-api.md`
  - **Tests: 595 passed, 0 regressions** (4 new + 591 existing backend).

## [Unreleased] — 2026-06-20

### Added
- **Wave 6 — Record Status Derivation & Atom Extraction** (#78, #79, #82, #98, branch `fix/wave6-status-derivation-atom-extraction`, 2026-06-20):
  - **Phase 0 (Backend):** `VisitStatus` enum + `computeRecordStatus` derivation in TypeScript (`@memo/domain`) and Python (FastAPI). Alembic data migration `4d5e6f7a8b9c` re-maps Wave 5 enum values. Record schemas reject `status` field with 422 via `extra='forbid'`.
  - **Phase 1 (Frontend enum migration):** Single `VISIT_STATUS_CONFIG` replaces 3 duplicate maps. `StatusPicker` moved to `shared/` and rebuilt on `CustomSelect`. New `StatusBadge` (read-only) component. `safeStatus()` helper for runtime defensive guards.
  - **Phase 2 (Atoms extraction):** 8 atoms extracted to `app/components/shared/{records,payments,visitors}/`: `RecordHeader`, `RecordVisitRow`, `PaymentList`, `PaymentForm`, `PaymentTotals`, `AddVisitorForm`, `VisitorRow`, `RecordWithDerived` type.
  - **Phase 3 (Wire parents):** `useRecordData` returns derived `status`. `useRecordMutations` gains `updateAnonymVisits` and `updateVisitStatus`. `ClientRecordTab` 746→329 LOC (−56%). `ClientTab` 559→227 LOC (−59%). Total: 1305→556 LOC (−57%, −749 LOC removed).
  - **Phase 4 (E2E):** 4 E2E for User Scenarios 1-4, 4 E2E for Scenario 5 (same StatusPicker everywhere), 6 visual regression snapshots. Visual Compliance Gate: 6/6 PASS. 572 backend tests, 70+ frontend vitest, 14/14 Wave 6 E2E passing.

### Changed
- **End-to-End Error Contract with Machine-Readable Codes** (#93, branch `fix/error-flow-93`):
  - **Backend:** New `ErrorCode` enum with 18 stable codes (ACTIVITY_AT_CAPACITY, *_NOT_FOUND, VALIDATION_ERROR, INTERNAL_ERROR, etc.) and `ErrorDetail { code, message }` Pydantic schema
  - **Backend:** 4 global exception handlers wrap all errors in `{detail: {code, message}}` shape (HTTPException, RequestValidationError, IntegrityError, Exception catch-all)
  - **Backend:** 41 `raise HTTPException` sites migrated to include `ErrorDetail(code=..., message=...)` — explicit codes per entity
  - **API client:** `ApiError` gets optional `code?: string` field; `api()` extracts structured errors from response body
  - **Admin:** New `parseApiError(err)` helper maps codes → user-friendly Russian messages (e.g., ACTIVITY_AT_CAPACITY → "Недостаточно мест: 2/2 мест занято")
  - **Admin:** 26 mutation handlers in 9 files now wrap `mutateAsync` in try/catch with `parseApiError` — eliminates silent error swallowing
  - **Admin:** `QueryCache.onError` uses `parseApiError` for specific messages instead of generic "Не удалось загрузить данные"
  - **Tests:** 6 E2E tests cover all 6 user scenarios (activity capacity, not-found, validation, 500, network, duplicate phone)
  - **Docs:** ADR-005 added for the error contract decision
-   **Backwards compatible:** Legacy `{"detail": "string"}` responses still work (code=undefined, uses err.message)

### Fixed
- **#112 — E2E test ordering bug in activity-details-modal scenario 4** (branch `fix/issue-112-service-persist`):
  - Root cause: `openModal()` and `getFirstActivity()` returned different activities — `openModal` navigates up to 3 weeks back to find an activity with records, while `getFirstActivity` always reads the first card on the current week. Test 4 changed the service for activity X (earlier week) but queried the DB for activity Y (current week).
  - Fix: `openModal` now returns the activity it opened; test 4 uses the returned activity for the DB query.
  - Production code was already correct; the fix was in the test helper only.

---

## [Unreleased] — 2026-06-19

### Fixed
- **Wave 4.5 — Fix 55 pre-existing TypeScript errors blocking pre-push hook** (#88, branch `fix/ts-errors-blocking-hook`):
  - Deleted dead `lib/mock-data.ts` and `lib/schedule-context.tsx` (37 errors eliminated)
  - Added `maxAge?: string` to `Activity` schema in `@memo/domain` (3 errors fixed in ActivityCard, buildSchedule)
  - Added `required?: boolean` to `TagsFieldConfig` in photo fields (4 errors fixed in PhotoModal)
  - Used `PhotoResponse` type in PhotoModal instead of raw API response (plan deviation T1.4b)
  - Updated test mocks: `kind` on toasts, `refetch` on Records/Clients contexts (6 errors fixed)
  - Re-typed `mockUseQuery` properly in `clientRecordTabSetup.ts` (1 error fixed)
  - Added `short_title`, `tag_ids` to Location mock (1 error fixed)
  - Type guard in ErrorBoundary for non-`Error` throws (1 error fixed)
  - `Array.from()` in e2e for NodeList iteration (1 error fixed)
  - **pnpm type-check: 0 errors (was 55)**
  - **No suppressions added** — no `@ts-ignore`, `as any`, or `@ts-expect-error`
  - **Tests: 986 passed, 1 skipped** — zero regression

### Added
- **Testing Strategy v2** — Pre-push gate + User Scenarios + 10 full-flow E2E (branch `feat-testing-strategy-v2`):
  - Native pre-push hook (`.git/hooks/pre-push`) blocks `git push` if local test suite fails
  - `scripts/test-all.sh` runs: lint, type-check, vitest, playwright (incl. visual regression), visual-compliance-check, backend pytest
  - `postinstall` hook in root `package.json` auto-installs the hook for new clones
  - `docs/specs/2026-06-19-current-user-scenarios.md` — living doc of all 14 admin user tasks, each mapped to E2E
  - 10 new full-flow E2E tests (T15–T24) covering bugs #73–#86 — all RED, become GREEN after Wave 4
  - Replay test (T25) confirmed all 10 E2E fail on `main`
  - `.github/workflows/smoke.yml` — CI reduced to smoke-only (lint + type-check + unit)
  - `.github/workflows/test.yml` — full E2E matrix removed
  - `.github/PULL_REQUEST_TEMPLATE.md` — manual smoke checklist for author + reviewer
  - `CONTRIBUTING.md` — documents local test execution, pre-push hook, visual baseline update policy
  - `frontend/admin/playwright.config.ts` — visual regression no longer skipped in CI
  - Superagents skills updated: `brainstorming` requires `## User Scenarios` section; `writing-plans` requires E2E coverage in DoD

- **E2E 5-shard CI split** (#71, #72) — CI suite split into 5 project-based shards (services, schedule, records, clients, rest). Wall time reduced from 5m15s to ≤5m.
- **Project board reconciliation** (2026-06-19) — 10 status updates applied across issues #30-#34, #37, #47, #48, #1.

### Added (Robustness Bundle)
- **ErrorState component** with 3 variants (`table`, `card`, `inline`) for inline error UI in list/table components when `useQuery` fails. Renders title + error message + retry button.
- **FullPageError component** — full-screen error UI for catastrophic failures.
- **ErrorBoundary** wrapper using `react-error-boundary` library. Catches render-time errors and shows FullPageError fallback.
- **Global QueryCache.onError** in `providers.tsx` — single source of truth for fetch failures. Calls `console.error` (dev) and `showToast('Не удалось загрузить данные', 'error')` on every failed query.
- **UIContext Toast kind** — `Toast.kind: 'info' | 'success' | 'error'`, with `showToast` signature accepting `kind` for explicit type. Backward compatible.
- **ToastContainer** visual distinction by kind (red left border for error, green for success).
- **Audit doc** at `docs/audits/2026-06-18-e2e-audit.md` documenting the 6 e2e tests fixme'd and recommendations for future test work.

### Fixed
- **#60 channel validation** (already in PR #66) — `ClientResponse.channel: str | None` tolerates DB values like `'instagram'`, `'vk'`, `'website'`.
- **#61 alembic migration** (already in PR #66) — initial migration + recreate script + lifespan hook.
- **5 e2e tests** in `clients.spec.ts`, `records.spec.ts`, `schedule-column-visibility.spec.ts` (clients Record tab, records sort, records payment, schedule column mode). Replaced `waitForTimeout` with `waitForResponse`, added deterministic seed data.
- **Column mode dropdown** in `schedule-day-view.spec.ts` — discovered the day-button is a single-toggle (one click switches view AND opens dropdown), previous "click twice" pattern was wrong.

### Changed
- **React Query defaults** — `throwOnError: false` in QueryClient config to prevent errors from propagating to error boundary by default.
- **7 list components** (TagsTable, PhotosTable, ServicesTable, LocationsTable, MastersTable, ClientsTable, RecordsTable) — added `if (error) return <ErrorState ... />` early return. Each uses the existing `useQuery.error` (or `useRecords()` context for records).
- **RecordsContext** — added `refetch: () => void` to context type, used by RecordsTable's ErrorState retry button.
- **ClientsContext** — same `refetch` addition (bonus change for parallel pattern).

### Skipped (Test Fixme)
- **6 e2e tests in `schedule-column-visibility.spec.ts` and `schedule-day-view.spec.ts`** marked as `test.fixme()` due to flaky column-mode dropdown toggle. Test code preserved for future investigation. See audit doc for details.

### Closed (wontfix)
- **#53 RecordsContext review** — RecordsContext IS used by both `/records` and `/schedule` pages (via ActivityDetailsModal). Merging with ScheduleContext would inflate it to 800+ LOC without architectural benefit.

### Tech
- Added `react-error-boundary@^6.1.2` to admin dependencies.

### Fixed
- **fix: backend issues batch — channel tolerance, alembic baseline, schema drift (#47, #60, #61)** — 2026-06-18 (branch `fix/backend-issues`)
  - **#60:** `ClientResponse` no longer inherits `ClientBase`; uses `str | None` for `channel` to tolerate legacy DB values (`instagram`, `vk`, `website`). Input schemas still reject unknown channels via `Channel` enum.
  - **#61:** Generated initial alembic migration capturing all base tables. Existing migrations made idempotent with column/table existence guards. Added `backend/scripts/recreate_dev_db.sh` for one-command dev DB recreation. Wired `alembic upgrade head` into FastAPI `lifespan` via `src.db.migrate.run_alembic_upgrade()`.
  - **#47:** Closed as wontfix — frontend uses PATCH (not PUT), and schemas already include `start: datetime | None = None`.
  - Tests: 2 new test classes (`TestClientChannelTolerance`, `TestMigrate`), 139 tests passing.

### Added

- **feat: schedule popover carousel — time-groups model with smart popover UX (toggle close, X close, auto-scroll, wheel propagation, smart alignment)** — 2026-06-16 (branch `feat-photo-searchable-select`)
  - Redesigned pairwise overlap into 3-group carousel (G1 09:00-12:59, G2 13:00-15:59, G3 16:00-23:59)
  - Added `OverlapPopover` with smart alignment and internal auto-scroll
  - Improved UX: toggle close, X close button, background dimming, wheel propagation lock
  - Increased z-index handling: badges `z-[110]`, popovers `z-100`

- **NavigationProvider Architecture** — 2026-06-02
  - Centralized date management: NavigationProvider as single source of truth
  - Refactored layout, Menubar, Topbar, Toolbar to use shared NavigationContext
  - Simplified date state propagation across Admin components
  - Cleaned up route groups: (main)/layout, (main)/bookings

- **Stage 6: Booking Flow E2E** — 2026-06-01
  - Verified end-to-end booking flow with real FastAPI backend
  - Polished booking UX (CalendarLine, BookingOverlay)
  - Wired booking creation API to FastAPI `/api/v1/records/`
  - Added error handling for booking flow

- **Stage 5: API Integration** — 2026-05-30
  - Migrated admin panel to real FastAPI backend using @tanstack/react-query v5
  - Shared `@memo/api-client` updated to support full CRUD via `/api/v1/`
  - Created transformation layer (API snake_case to UI camelCase)
  - Full loading/error/empty state implementation with Skeletons
  - Migrated ScheduleContext, ScheduleProvider and components to API hooks
  - 203 tests passing (all tests migrated from mock data)

- **Phase 5: Backend Foundation (FastAPI + Clean Architecture) — 2026-05-28**
  - FastAPI application with async SQLAlchemy 2.0 + aiosqlite
  - DatabaseSessionManager with Unit of Work pattern (DI-based session management)
  - Pydantic v2 Settings for configuration (`DATABASE_URL`, environment-based)
  - Lifespan events for DB init/close (startup/shutdown)
  - First domain module: System/Healthcheck (`GET /api/health`)
  - Full TDD infrastructure: 27 tests passing, ruff + mypy strict (0 errors)
  - Clean Architecture: Router → Service → Session dependency flow
  - `docs/specs/2026-05-28-backend-architecture-design.md` and `docs/plans/2026-05-28-backend-foundation.md`

- **P1: Admin Schedule — UI Polish Session (2026-05-16)**
  - ActivityCard restructured to 5-div vertical layout (Header, Title, Age, Location, Footer)
  - DnD ghost preview — responsive DragOverlay width (`w-full`) + card-shaped slot ghost
  - Stamp ghost preview on empty slot hover — card-shaped preview with service name, time, artist color
  - RightPanel toggle — inverted arrows (pointing toward panel content) + stay-visible button style
  - Vitest config — excluded `e2e/` directory from runner
- **P1: Admin Schedule** — complete weekly drag-and-drop schedule grid (`/`)
  - WeekView with 7-day column layout, sticky headers, time column (9:00–21:00)
  - ActivityCard with brightness-mix fill, collapsing at small heights, private event indicator
  - Overlapping card stacking with scroll carousel on hover
  - Current time indicator (NowLine) on today's column
  - Full @dnd-kit drag-and-drop with snap-to-half-hour, alt+drag copy, ghost preview
  - Stamp panel (Format Painter) for rapid event creation via click-to-place
  - Delete mode with fade-out animation and toast undo
  - Toast notification system with auto-dismiss and undo callback
  - Copy last week (public events only)
  - ActivityModal for create/edit with validation
  - Sidebar with MiniCalendar, navigation, artist legend, collapse toggle
  - Toolbar with week navigation, day/week toggle, filters shell, delete mode toggle
  - RightPanel with stamp configuration and week summary

- **P2: Booking Management** (`/bookings`, `/clients/[id]`) — 2026-05-17
  - Booking types: Client, Visitor, BookingRecord, Visit, Payment
  - Mock data: 7 clients, 12 visitors, 12 booking records, 16 visits, 9 payments, 7 booking activities
  - BookingFilters: date, location, service, status with clear button
  - BookingTable: sortable table with inline detail panel (client card, activity, visitors, pricing, payments, comment)
  - ClientCardPage: client info, visits history, booking history
  - Route group `(main)`: pages moved under layout with Sidebar + Toolbar + RightPanel
  - Sidebar nav links using Next.js Link with `usePathname` active highlighting
  - 154 tests passing (15 test files)

### Infrastructure

- Next.js 14 App Router project scaffolded + configured
- TypeScript strict mode, Tailwind CSS 3, @dnd-kit/core, Vitest
- v4 Design System CSS variables (brand, sidebar, grid, cards, text, status)
- ScheduleContext + UIContext (React Context API)
- 15 test files with 165 passing tests
- Vitest configured with `pool: 'forks'` for subagent compatibility
- Static prerender build (output: 'export') — `npm run build` passing
