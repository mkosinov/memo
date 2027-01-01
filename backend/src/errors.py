"""Error contract for the Memo backend.

Defines machine-readable error codes and the ErrorDetail Pydantic model
that flows through every error response from the API.

Spec: docs/specs/2026-06-20-error-flow-design.md (section 5 — Error Code Registry)
"""

from enum import Enum

from pydantic import BaseModel


class ErrorCode(str, Enum):
    """Stable machine-readable error codes returned in ``detail.code``."""

    # 409 — conflict
    ACTIVITY_AT_CAPACITY = "ACTIVITY_AT_CAPACITY"
    ART_POINT_SCHEDULE_INVALID = "ART_POINT_SCHEDULE_INVALID"
    ART_POINT_ONLINE_BOOKING_DISABLED = "ART_POINT_ONLINE_BOOKING_DISABLED"
    RECORD_LAST_VISIT = "RECORD_LAST_VISIT"
    CLIENT_DUPLICATE_PHONE = "CLIENT_DUPLICATE_PHONE"

    # 409 — the site individual booking conflicts (GH #761)
    BOOKING_DUPLICATE = "BOOKING_DUPLICATE"
    BOOKING_LOCATION_BUSY = "BOOKING_LOCATION_BUSY"

    # 404 — not found (one per entity)
    ACTIVITY_NOT_FOUND = "ACTIVITY_NOT_FOUND"
    RECORD_NOT_FOUND = "RECORD_NOT_FOUND"
    CLIENT_NOT_FOUND = "CLIENT_NOT_FOUND"
    LOCATION_NOT_FOUND = "LOCATION_NOT_FOUND"
    MASTER_NOT_FOUND = "MASTER_NOT_FOUND"
    SERVICE_NOT_FOUND = "SERVICE_NOT_FOUND"
    TAG_NOT_FOUND = "TAG_NOT_FOUND"
    PHOTO_NOT_FOUND = "PHOTO_NOT_FOUND"
    MATERIAL_NOT_FOUND = "MATERIAL_NOT_FOUND"
    VISITOR_NOT_FOUND = "VISITOR_NOT_FOUND"
    VISIT_NOT_FOUND = "VISIT_NOT_FOUND"
    PAYMENT_NOT_FOUND = "PAYMENT_NOT_FOUND"
    SETTINGS_NOT_FOUND = "SETTINGS_NOT_FOUND"
    USER_NOT_FOUND = "USER_NOT_FOUND"  # 404 — /users/{id} отсутствует (GH #348)

    # 403 — forbidden (GH #247 auth)
    AUTH_FORBIDDEN = "AUTH_FORBIDDEN"

    # 401 — authentication (GH #247 auth)
    AUTH_INVALID_CREDENTIALS = "AUTH_INVALID_CREDENTIALS"
    AUTH_UNAUTHORIZED = "AUTH_UNAUTHORIZED"

    # 429 — brute-force throttle (GH #247 auth)
    AUTH_LOCKED_OUT = "AUTH_LOCKED_OUT"

    # 503 — OTP code transport not configured (#499 §4.2, fail-closed;
    # the production transport arrives with the #476 notify family)
    NOTIFICATION_TRANSPORT_UNAVAILABLE = "NOTIFICATION_TRANSPORT_UNAVAILABLE"
    NOTIFICATION_TEMPLATE_NOT_FOUND = "NOTIFICATION_TEMPLATE_NOT_FOUND"
    NOTIFICATION_TEMPLATE_EXISTS = "NOTIFICATION_TEMPLATE_EXISTS"
    NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED = "NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED"
    NOTIFICATION_TEMPLATE_RENDER_ERROR = "NOTIFICATION_TEMPLATE_RENDER_ERROR"

    # 422 — password policy violation (GH #247 auth, spec §5)
    PASSWORD_POLICY = "PASSWORD_POLICY"

    # 422 — user accounts (GH #348, spec §5)
    ACCOUNT_DEACTIVATED = "ACCOUNT_DEACTIVATED"  # issue link for an archived account
    PASSWORD_LINK_INVALID = (
        "PASSWORD_LINK_INVALID"  # public setup: unknown/expired/used/inactive — one answer
    )
    PHONE_TAKEN = "PHONE_TAKEN"  # create/edit: another account holds the exact string
    PHONE_INVALID = "PHONE_INVALID"  # create/edit: blank or over 20 chars after trim

    # 404 / 422 — staff restructuring (GH #266 «Контракты ошибок»)
    STAFF_NOT_FOUND = "STAFF_NOT_FOUND"  # 404 — /staff/{id} отсутствует
    STAFF_ARCHIVED = "STAFF_ARCHIVED"
    STAFF_ACCOUNT_CONFLICT = "STAFF_ACCOUNT_CONFLICT"
    STAFF_ACCOUNT_STALE = "STAFF_ACCOUNT_STALE"
    STAFF_ACCOUNT_BUSY = "STAFF_ACCOUNT_BUSY"
    MASTER_NOT_ACTIVE = "MASTER_NOT_ACTIVE"  # 422 — занятие на неактивного мастера (TOCTOU-защита)
    POSITION_NOT_FOUND = "POSITION_NOT_FOUND"  # 404 — /positions/{id} отсутствует
    POSITION_IS_SYSTEM = (
        "POSITION_IS_SYSTEM"  # 422 — удаление/системное изменение встроенной должности
    )
    SPECIALTY_REQUIRED = "SPECIALTY_REQUIRED"  # 422 — мастер-секция без специальности
    COLOR_REQUIRED = "COLOR_REQUIRED"  # 422 — мастер-секция без цвета

    # 404 / 409 — specialty dictionary (GH #599)
    SPECIALTY_NOT_FOUND = "SPECIALTY_NOT_FOUND"  # 404 — /specialties/{id} отсутствует
    SPECIALTY_TITLE_TAKEN = (
        "SPECIALTY_TITLE_TAKEN"  # 409 — коллизия lower(title) уникального индекса
    )

    # 409 — location link key (GH #708)
    LOCATION_SHORT_TITLE_TAKEN = "LOCATION_SHORT_TITLE_TAKEN"  # 409 — ключ ссылки занят

    # 413 / 415 — avatar uploads (GH #262 Task 2, spec §3.4)
    PRINT_SCHEDULE_UNAVAILABLE = "PRINT_SCHEDULE_UNAVAILABLE"
    PRINT_STUDIO_LINK_MISSING = "PRINT_STUDIO_LINK_MISSING"
    PRINT_SCHEDULE_OVERFLOW = "PRINT_SCHEDULE_OVERFLOW"
    PRINT_LOGO_UNAVAILABLE = "PRINT_LOGO_UNAVAILABLE"
    PRINT_RENDER_FAILED = "PRINT_RENDER_FAILED"
    FILE_TOO_LARGE = "FILE_TOO_LARGE"  # 413 — over the 5 MB limit
    FILE_INVALID_TYPE = "FILE_INVALID_TYPE"  # 415 — not JPEG/PNG/WebP

    # 422 — schedule copy-week (GH #242, spec §4)
    COPY_WEEK_START_NOT_MONDAY = "COPY_WEEK_START_NOT_MONDAY"  # week_start is not a Monday
    COPY_WEEK_INVALID_LOCATION = "COPY_WEEK_INVALID_LOCATION"  # unknown location id in the request
    COPY_WEEK_SOURCE_TOO_LARGE = (
        "COPY_WEEK_SOURCE_TOO_LARGE"  # > 100 rows to insert — copy in passes
    )

    # 422 — client booking (#499 §5): server-side price from tariffs
    TARIFF_REQUIRED = "TARIFF_REQUIRED"  # paid service, visit without tariff_id
    TARIFF_NOT_FOUND = "TARIFF_NOT_FOUND"  # tariff_id foreign to the activity's service

    # 422 — the site individual booking is not possible (GH #761)
    SERVICE_NOT_BOOKABLE = "SERVICE_NOT_BOOKABLE"
    LOCATION_NOT_BOOKABLE = "LOCATION_NOT_BOOKABLE"
    BOOKING_TIME_INVALID = "BOOKING_TIME_INVALID"
    MASTER_UNAVAILABLE = "MASTER_UNAVAILABLE"
    BOOKING_TOO_MANY_GUESTS = "BOOKING_TOO_MANY_GUESTS"  # over the location capacity (GH #832)

    # 422 — the site group booking inside the lead window (GH #765)
    BOOKING_TOO_LATE = "BOOKING_TOO_LATE"

    # 409/404/422/503 — accounts directory + operation ledger (#850 → #913
    # rename; the #850 rate-lock path is GONE — the commission rule moved
    # to the payment-methods vertical). The payment-side CASHBOX_* codes
    # keep their #850 names until the #913 payment task.
    ACCOUNT_NAME_CONFLICT = "ACCOUNT_NAME_CONFLICT"  # 409 — active-name collision (create/rename/restore)
    ACCOUNT_STALE = "ACCOUNT_STALE"  # 409 — balance moved since the manual-op form was opened
    ACCOUNT_OPERATION_CONFLICT = "ACCOUNT_OPERATION_CONFLICT"  # 409 — operation_id replay with another payload
    PAYMENT_SERVICE_UNAVAILABLE = "PAYMENT_SERVICE_UNAVAILABLE"  # 409 — the payment's record lost its service link
    ACCOUNT_NOT_FOUND = "ACCOUNT_NOT_FOUND"  # 404 — unknown account id
    ACCOUNT_UNAVAILABLE = "ACCOUNT_UNAVAILABLE"  # 422 — archived account for a new payment
    ACCOUNT_BALANCE_NEGATIVE = "ACCOUNT_BALANCE_NEGATIVE"  # 422 — manual op would take the balance below zero
    ACCOUNT_NO_CHANGE = "ACCOUNT_NO_CHANGE"  # 422 — adjustment target equals the current balance
    DB_BUSY = "DB_BUSY"  # 503 — database is locked (the global OperationalError handler in src/main.py)

    # 409/404/422 — payment-methods directory + payment assignment (#913 Task 3)
    PAYMENT_METHOD_NAME_CONFLICT = "PAYMENT_METHOD_NAME_CONFLICT"  # 409 — active-name collision (create/rename/restore)
    PAYMENT_METHOD_NOT_FOUND = "PAYMENT_METHOD_NOT_FOUND"  # 404 — unknown payment-method id
    COMMISSION_PERIOD_LOCKED = "COMMISSION_PERIOD_LOCKED"  # 409 — period with a posted payment, or the last remaining one (step 2)
    COMMISSION_PERIOD_DATE_PAST = "COMMISSION_PERIOD_DATE_PAST"  # 422 — new/changed effective_from earlier than business today
    COMMISSION_PERIOD_CONFLICT = "COMMISSION_PERIOD_CONFLICT"  # 409 — a period with this start date already exists
    PAYMENT_METHOD_IN_USE = "PAYMENT_METHOD_IN_USE"  # 409 — archiving the method selected for online shop orders (step 3)
    DEFAULT_METHOD_UNAVAILABLE = "DEFAULT_METHOD_UNAVAILABLE"  # 422 — location default method not available in THIS location (step 3)
    PAYMENT_METHOD_UNAVAILABLE = "PAYMENT_METHOD_UNAVAILABLE"  # 422 — archived method, or method on an archived account, for a new/changed payment
    PAYMENT_METHOD_REQUIRED = "PAYMENT_METHOD_REQUIRED"  # 422 — a new payment without payment_method_id/method (renames #850 CASHBOX_REQUIRED)
    PAYMENT_METHOD_NOT_IN_LOCATION = "PAYMENT_METHOD_NOT_IN_LOCATION"  # 422 — method not available in the record's location

    # 422 — validation / integrity
    VALIDATION_ERROR = "VALIDATION_ERROR"
    INTEGRITY_VIOLATION = "INTEGRITY_VIOLATION"

    # 422 — unified deferred-delete contract (#285 rev7 / #286 D2)
    EXPECTED_STATE_REQUIRED = "EXPECTED_STATE_REQUIRED"  # bare DELETE without the flag
    INVALID_DELETE_REQUEST = "INVALID_DELETE_REQUEST"  # dry_run + body combo

    # 500 — internal
    INTERNAL_ERROR = "INTERNAL_ERROR"


class ErrorDetail(BaseModel):
    """Shape of every ``detail`` field in error responses.

    Backend fills these in handlers; api-client reads them; admin maps
    code → user-friendly Russian message via parseApiError.
    """

    code: str
    message: str


# Default Russian messages per code. Frontend uses these as fallback when
# err.message from backend is empty. The frontend parseApiError has its own
# copy; this is the source of truth for the API itself.
ERROR_MESSAGES: dict[ErrorCode, str] = {
    ErrorCode.RECORD_LAST_VISIT: "Нельзя удалить последнее место. Отмените запись целиком.",
    ErrorCode.ACTIVITY_AT_CAPACITY: "Недостаточно мест",
    ErrorCode.ART_POINT_SCHEDULE_INVALID: "Смена арт-поинта должна длиться больше 120 минут",
    ErrorCode.ART_POINT_ONLINE_BOOKING_DISABLED: "Запись на арт-поинт оформляет сотрудник",
    ErrorCode.ACTIVITY_NOT_FOUND: "Активность не найдена",
    ErrorCode.RECORD_NOT_FOUND: "Запись не найдена",
    ErrorCode.CLIENT_NOT_FOUND: "Клиент не найден",
    ErrorCode.CLIENT_DUPLICATE_PHONE: "Клиент с таким телефоном уже существует",
    ErrorCode.BOOKING_DUPLICATE: "Вы уже записаны на это время",
    ErrorCode.BOOKING_LOCATION_BUSY: "Студия занята в это время",
    ErrorCode.LOCATION_NOT_FOUND: "Локация не найдена",
    ErrorCode.MASTER_NOT_FOUND: "Мастер не найден",
    ErrorCode.SERVICE_NOT_FOUND: "Услуга не найдена",
    ErrorCode.TAG_NOT_FOUND: "Тег не найден",
    ErrorCode.PHOTO_NOT_FOUND: "Фото не найдено",
    ErrorCode.MATERIAL_NOT_FOUND: "Материал не найден",
    ErrorCode.VISITOR_NOT_FOUND: "Посетитель не найден",
    ErrorCode.VISIT_NOT_FOUND: "Визит не найден",
    ErrorCode.PAYMENT_NOT_FOUND: "Платёж не найден",
    ErrorCode.SETTINGS_NOT_FOUND: "Настройки не найдены",
    ErrorCode.USER_NOT_FOUND: "Учётка не найдена",
    ErrorCode.AUTH_FORBIDDEN: "Недостаточно прав",
    ErrorCode.AUTH_INVALID_CREDENTIALS: "Неверный телефон или пароль",
    ErrorCode.AUTH_UNAUTHORIZED: "Требуется вход в систему",
    ErrorCode.AUTH_LOCKED_OUT: "Слишком много неудачных попыток входа",
    ErrorCode.NOTIFICATION_TRANSPORT_UNAVAILABLE: "Вход временно недоступен",
    ErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND: "Шаблон не найден",
    ErrorCode.NOTIFICATION_TEMPLATE_EXISTS: "Шаблон для этой пары уже существует",
    ErrorCode.NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED: "Дефолтный шаблон защищён",
    ErrorCode.NOTIFICATION_TEMPLATE_RENDER_ERROR: "Не удалось проверить текст шаблона",  # noqa: RUF001
    ErrorCode.PASSWORD_POLICY: "Пароль: от 8 до 64 символов, пробелы по краям обрезаются",
    ErrorCode.ACCOUNT_DEACTIVATED: "Учётка деактивирована",
    ErrorCode.PASSWORD_LINK_INVALID: "Ссылка недействительна или истекла",
    ErrorCode.PHONE_TAKEN: "Этот телефон уже занят",
    ErrorCode.PHONE_INVALID: "Телефон учётки: от 1 до 20 символов",
    ErrorCode.STAFF_NOT_FOUND: "Сотрудник не найден",
    ErrorCode.STAFF_ARCHIVED: "Сначала восстановите сотрудника",
    ErrorCode.STAFF_ACCOUNT_CONFLICT: "Учётная запись уже связана \u0441 другим \u0441\u043e\u0442\u0440\u0443\u0434\u043d\u0438\u043a\u043e\u043c",
    ErrorCode.STAFF_ACCOUNT_STALE: "Данные изменились. Проверьте телефон ещё раз",
    ErrorCode.STAFF_ACCOUNT_BUSY: "\u041d\u0435 удалось сохранить связь. Повторите подключение",
    ErrorCode.MASTER_NOT_ACTIVE: "Мастер недоступен для расписания",
    ErrorCode.POSITION_NOT_FOUND: "Должность не найдена",
    ErrorCode.POSITION_IS_SYSTEM: "Встроенная должность не удаляется",
    ErrorCode.SPECIALTY_REQUIRED: "Укажите специальность мастера",
    ErrorCode.COLOR_REQUIRED: "Укажите цвет мастера",
    ErrorCode.SPECIALTY_NOT_FOUND: "Направление не найдено",
    ErrorCode.SPECIALTY_TITLE_TAKEN: "Направление с таким названием уже существует",  # noqa: RUF001
    ErrorCode.LOCATION_SHORT_TITLE_TAKEN: "Студия с таким коротким названием уже есть",  # noqa: RUF001
    ErrorCode.PRINT_SCHEDULE_UNAVAILABLE: "Печать расписания временно недоступна",
    ErrorCode.PRINT_STUDIO_LINK_MISSING: "Укажите короткое название студии",
    ErrorCode.PRINT_SCHEDULE_OVERFLOW: "Текст не помещается на афише",
    ErrorCode.PRINT_LOGO_UNAVAILABLE: "Логотип недоступен",
    ErrorCode.PRINT_RENDER_FAILED: "Ошибка формирования афиши",
    ErrorCode.FILE_TOO_LARGE: "Файл больше 5 МБ",
    ErrorCode.FILE_INVALID_TYPE: "Поддерживаются только JPEG, PNG и WebP",
    ErrorCode.COPY_WEEK_START_NOT_MONDAY: "Неделя должна начинаться с понедельника",  # noqa: RUF001
    ErrorCode.COPY_WEEK_INVALID_LOCATION: "В списке локаций есть неизвестные локации",  # noqa: RUF001
    ErrorCode.COPY_WEEK_SOURCE_TOO_LARGE: (
        "В выбранной области более 100 занятий — скопируйте в несколько заходов, "  # noqa: RUF001
        "сузив выбор локаций"
    ),
    ErrorCode.VALIDATION_ERROR: "Проверьте правильность заполнения полей",
    ErrorCode.TARIFF_REQUIRED: "Выберите тариф для каждого места",
    ErrorCode.TARIFF_NOT_FOUND: "Тариф не найден",
    ErrorCode.SERVICE_NOT_BOOKABLE: "Эта услуга недоступна для записи",
    ErrorCode.LOCATION_NOT_BOOKABLE: "Эта студия не принимает запись",
    ErrorCode.BOOKING_TIME_INVALID: "Это время недоступно для записи",
    ErrorCode.MASTER_UNAVAILABLE: "Запись временно недоступна",
    ErrorCode.BOOKING_TOO_MANY_GUESTS: "Слишком много гостей для выбранной студии",
    # GH #765 — non-authoritative stub with the default-lead text
    # (SITE_BOOKING_LEAD_MINUTES = 120); the refusal always substitutes
    # the dynamic phrase built by domain.site_booking.lead_window_phrase.
    ErrorCode.BOOKING_TOO_LATE: ("До начала занятия осталось менее 2 часов"),
    # #850 → #913 — accounts directory + operation ledger (texts follow the
    # renamed entity: «счёт»)
    ErrorCode.ACCOUNT_NAME_CONFLICT: "Счёт с таким названием уже существует",  # noqa: RUF001
    ErrorCode.ACCOUNT_STALE: "Данные изменились, обновите страницу и повторите",
    ErrorCode.ACCOUNT_OPERATION_CONFLICT: "Операция с таким идентификатором уже проведена с другим содержимым",  # noqa: RUF001
    ErrorCode.PAYMENT_SERVICE_UNAVAILABLE: "Услуга записи недоступна — исправьте запись",
    ErrorCode.ACCOUNT_NOT_FOUND: "Счёт не найден",
    ErrorCode.ACCOUNT_UNAVAILABLE: "Счёт недоступен для новых поступлений",
    ErrorCode.ACCOUNT_BALANCE_NEGATIVE: "Недостаточно средств на счёте",
    ErrorCode.ACCOUNT_NO_CHANGE: "Остаток совпадает с целевым — нет изменений",  # noqa: RUF001
    ErrorCode.DB_BUSY: "База данных занята, попробуйте позже",
    # #913 — payment-methods directory (texts follow the entity: «метод оплаты»)
    ErrorCode.PAYMENT_METHOD_NAME_CONFLICT: "Метод оплаты с таким названием уже существует",  # noqa: RUF001
    ErrorCode.PAYMENT_METHOD_NOT_FOUND: "Метод оплаты не найден",
    ErrorCode.COMMISSION_PERIOD_LOCKED: "Период комиссии используется в платежах либо это последний период",
    ErrorCode.COMMISSION_PERIOD_DATE_PAST: "Дата начала периода не может быть в прошлом",
    ErrorCode.COMMISSION_PERIOD_CONFLICT: "Период комиссии с этой датой уже существует",  # noqa: RUF001
    ErrorCode.PAYMENT_METHOD_IN_USE: "Сначала выберите другой метод онлайн-оплаты магазина",
    ErrorCode.DEFAULT_METHOD_UNAVAILABLE: "Этот метод оплаты недоступен в данной локации",
    ErrorCode.PAYMENT_METHOD_UNAVAILABLE: "Метод оплаты недоступен для новых платежей",
    ErrorCode.PAYMENT_METHOD_REQUIRED: "Не указан метод оплаты",
    ErrorCode.PAYMENT_METHOD_NOT_IN_LOCATION: "Выбранный метод оплаты недоступен в локации записи",
    ErrorCode.INTEGRITY_VIOLATION: "Нарушение целостности данных",
    ErrorCode.EXPECTED_STATE_REQUIRED: ("Не указано ожидаемое состояние зависимостей"),
    ErrorCode.INVALID_DELETE_REQUEST: ("Предпросмотр удаления не может нести тело запроса"),
    ErrorCode.INTERNAL_ERROR: "Ошибка сервера",
}
