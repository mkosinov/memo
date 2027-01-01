"""Shared domain errors raised by services (non-deletion; deletion errors live in deletion.py)."""

from __future__ import annotations

from typing import TYPE_CHECKING, ClassVar

from src.errors import ErrorCode

if TYPE_CHECKING:
    from datetime import date


class BareListLimitExceededError(Exception):
    """Raised when a bare /all dictionary list exceeds the protective row limit.

    Message assumption: the API router prefix equals the model tablename
    (true for all 5 dictionaries: masters/locations/services/tags/materials).
    The router catches this and converts it to a 422 standard envelope, the
    same idiom as #207's ``ResolutionError`` family.
    """

    def __init__(self, table_name: str, limit: int) -> None:
        super().__init__(
            f"Dictionary '{table_name}' exceeded the /all limit of {limit} rows — "
            f"use the paginated GET /api/v1/{table_name} endpoint"
        )


class PositionIsSystemError(Exception):
    """Deleting a built-in position (``is_system``) is forbidden (GH #266 D4).

    The router catches this and maps it to 422 with the
    ``POSITION_IS_SYSTEM`` error code.
    """

    def __init__(self, position_id: str) -> None:
        super().__init__(
            f"Position {position_id!r} is a built-in (is_system) position "
            f"and cannot be deleted"
        )
        self.position_id = position_id


class PositionNotFoundError(Exception):
    """A request referenced a position id that does not exist (GH #266).

    Raised by composite staff-card writes when ``position_ids`` contains an
    unknown dictionary row. The router maps it to 422 with the
    ``POSITION_NOT_FOUND`` error code.
    """

    def __init__(self, position_id: str) -> None:
        super().__init__(f"Position {position_id!r} not found")
        self.position_id = position_id


class SpecialtyRequiredError(Exception):
    """Master section without a specialty set (GH #266 D5 / GH #599 §4.4).

    A LIVE master section must carry ≥1 specialty (``specialty_ids`` —
    the M2M replaced the CSV column, the invariant is NOT weakened). The
    router maps this to 422 ``SPECIALTY_REQUIRED``.
    """


class SpecialtyNotFoundError(Exception):
    """A master-section write referenced a specialty id that does not
    exist (GH #599 §4.4).

    Raised by the staff card composite writes when ``specialty_ids``
    carries an unknown dictionary row — the exact ``PositionNotFoundError``
    mirror (same composite-card flow). The router maps it to 422 with
    the ``SPECIALTY_NOT_FOUND`` error code.
    """

    def __init__(self, specialty_id: str) -> None:
        super().__init__(f"Specialty {specialty_id!r} not found")
        self.specialty_id = specialty_id


class SpecialtySetTooLongError(Exception):
    """More than 50 distinct specialty ids in one master-section write
    (GH #599 §4.4 — write-amplification guard, checked AFTER dedup).

    The router maps this to 422 ``VALIDATION_ERROR``.
    """

    def __init__(self, limit: int) -> None:
        super().__init__(
            f"Не более {limit} направлений в секции мастера"  # noqa: RUF001
        )
        self.limit = limit


class SpecialtyTitleTakenError(Exception):
    """Another specialty already holds this title case-insensitively (GH #599).

    The collision is defined by the functional unique index on
    ``lower(title)``; this error is raised BOTH by the UX-fast SELECT
    precheck and by the authoritative ``IntegrityError`` catch around
    the write (TOCTOU defense). The router maps it to 409
    ``SPECIALTY_TITLE_TAKEN``.
    """

    def __init__(self, title: str) -> None:
        super().__init__(f"Specialty title {title!r} is already taken")
        self.title = title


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


class ColorRequiredError(Exception):
    """Master section without a color (GH #266 D5 — обязателен).

    The router maps this to 422 ``COLOR_REQUIRED``.
    """


class ProfileOwnerNotFoundError(Exception):
    """The /my owner user row no longer resolves (GH #262).

    A session can outlive its user (row deleted server-side); the
    ProfileService raises this instead of a runtime ``assert`` (stripped
    under ``python -O``). The /my router maps it to 401
    ``AUTH_UNAUTHORIZED`` — the same envelope the session guard emits for
    a dead session, so the frontend's 401 → /login redirect covers it.
    """


class ProfileNoStaffCardError(Exception):
    """Portrait upload without a staff card (GH #262 Task 2).

    The portrait is card-bound (it becomes ``Staff.avatar_url``); a user
    without a live card has nothing to attach it to. The /my portrait
    router maps this to 422 — the modal hides the upload row for
    cardless users, so this is a contract guard, not a user-facing flow.
    """


class FileTooLargeError(Exception):
    """Upload exceeds the 5 MB avatar limit (GH #262 Task 2, spec §3.4).

    Raised by the Content-Length precheck (before reading the body) or by
    the streaming byte cap; the router maps it to 413 ``FILE_TOO_LARGE``.
    """


class PhoneInvalidError(Exception):
    """Account phone fails the shared length rule (GH #348, spec §4).

    Blank or over 20 characters after trimming edge whitespace
    (``User.phone`` is ``String(20)``). The router maps this to 422
    ``PHONE_INVALID``.
    """

    def __init__(self, value: str) -> None:
        super().__init__("Телефон учётки: от 1 до 20 символов")
        self.value = value


class PhoneTakenError(Exception):
    """Another account already holds this exact phone string (GH #348,
    spec §4).

    Uniqueness is EXACT-STRING (no normalization — that would break
    existing accounts' logins); the probe covers archived rows too (the
    DB unique constraint has no active-filter). The router maps this to
    422 ``PHONE_TAKEN``.
    """

    def __init__(self, value: str) -> None:
        super().__init__("Этот телефон уже занят")
        self.value = value


class FileInvalidTypeError(Exception):
    """Upload magic bytes are not JPEG/PNG/WebP (GH #262 Task 2, §3.4).

    Renamed/foreign files are rejected regardless of filename; the router
    maps this to 415 ``FILE_INVALID_TYPE``.
    """


class UnknownSortKeyError(Exception):
    """A sort key missing from an entity's sort map (GH #367 spec §4.2).

    Safety net behind the per-entity ``sort_by`` Literal validation: the
    main line rejects unknown keys with a FastAPI 422 before the resolver
    is ever reached, and a CI guard (spec §6) keeps the Literal and the
    map in sync. This exception catches only a second entry path that
    bypassed both (direct service call, future code drift). The global
    exception handler maps it to 422 ``VALIDATION_ERROR`` — never a 500.
    """

    def __init__(self, sort_key: str) -> None:
        super().__init__(f"Unknown sort key {sort_key!r}")
        self.sort_key = sort_key


class AccountDomainError(Exception):
    """Base for the #850 → #913 account / operation-ledger domain
    situations.

    Every subclass is ONE domain situation and carries its own
    machine-readable ``code`` (``ErrorCode``) plus the contract HTTP
    ``status_code``. The global handler in ``src/main.py`` (the
    ``UnknownSortKeyError`` precedent) converts any of them to the
    common ``ErrorDetail`` envelope with the canonical Russian message
    from ``ERROR_MESSAGES`` — so a domain failure never surfaces as a
    500 and leaves the state unchanged (spec «API и безопасность»).
    Routers may still catch a specific subclass for a tailored answer.

    The payment-side classes (``CashboxRequiredError`` — the #913
    payment task renames it to the ``PAYMENT_METHOD_*`` family — and
    ``PaymentServiceUnavailableError``) still ride this base until that
    task splits the family.

    ``DB_BUSY`` (#850) has no exception class on purpose: it is raised
    by the global ``OperationalError`` handler as a plain HTTP 503, not
    by a service.
    """

    code: ClassVar[ErrorCode]
    status_code: ClassVar[int]


class AccountNameTakenError(AccountDomainError):
    """Another ACTIVE account already holds this name (case- and
    edge-space-insensitive; archived rows do not block) (#850 spec
    «API и безопасность», carried into #913).

    Raised by the UX-fast precheck AND by the authoritative
    ``IntegrityError`` catch around the write (TOCTOU defense), the
    ``SpecialtyTitleTakenError`` idiom; a restore collides the same
    way. → 409 ``ACCOUNT_NAME_CONFLICT``, state unchanged.
    """

    code = ErrorCode.ACCOUNT_NAME_CONFLICT
    status_code = 409

    def __init__(self, name: str) -> None:
        super().__init__(f"Account name {name!r} is already taken")
        self.name = name


class AccountStaleError(AccountDomainError):
    """The account balance moved since the manual-operation form was
    opened (#850 spec «API и безопасность» — the ``expected_balance_kopecks``
    guard on ``adjustment``).

    → 409 ``ACCOUNT_STALE`` with no operation written; the UI offers a
    refresh-and-retry.
    """

    code = ErrorCode.ACCOUNT_STALE
    status_code = 409

    def __init__(self, account_id: str, expected_balance_kopecks: int) -> None:
        super().__init__(
            f"Account {account_id!r} balance is no longer "
            f"{expected_balance_kopecks} kopecks"
        )
        self.account_id = account_id
        self.expected_balance_kopecks = expected_balance_kopecks


class AccountOperationConflictError(AccountDomainError):
    """A manual operation replay with the same client ``operation_id``
    but a different payload/author (#850 spec «Сбои и восстановление»).

    The idempotency key is the operation's primary key: same UUID + same
    body returns the original operation, a divergent body → this error.
    → 409 ``ACCOUNT_OPERATION_CONFLICT``.
    """

    code = ErrorCode.ACCOUNT_OPERATION_CONFLICT
    status_code = 409

    def __init__(self, operation_id: str) -> None:
        super().__init__(f"Operation {operation_id!r} already posted with another payload")
        self.operation_id = operation_id


class PaymentServiceUnavailableError(AccountDomainError):
    """The payment's record lost its service link, so no account
    operation can be built for it (#850 spec: assigning an account to a
    legacy payment requires the record → service chain).

    → 409 ``PAYMENT_SERVICE_UNAVAILABLE``; the fix is editing the
    record, not retrying the payment write.
    """

    code = ErrorCode.PAYMENT_SERVICE_UNAVAILABLE
    status_code = 409

    def __init__(self, record_id: str) -> None:
        super().__init__(f"Record {record_id!r} has no service link for an account posting")
        self.record_id = record_id


class AccountNotFoundError(AccountDomainError):
    """A request referenced an account id that does not exist (#850,
    carried into #913).

    → 404 ``ACCOUNT_NOT_FOUND``; the UI keeps the previous selection.
    """

    code = ErrorCode.ACCOUNT_NOT_FOUND
    status_code = 404

    def __init__(self, account_id: str) -> None:
        super().__init__(f"Account {account_id!r} not found")
        self.account_id = account_id


class AccountUnavailableError(AccountDomainError):
    """An ARCHIVED account was chosen for a NEW payment (#850 spec
    «API и безопасность»; in #913 the same code guards a payment method
    bound to an archived account).

    Withdrawals/adjustments on an archived account stay legal — this
    error is only for new inflows. → 422 ``ACCOUNT_UNAVAILABLE``.
    """

    code = ErrorCode.ACCOUNT_UNAVAILABLE
    status_code = 422

    def __init__(self, account_id: str) -> None:
        super().__init__(f"Account {account_id!r} is archived and takes no new payments")
        self.account_id = account_id


class AccountBalanceNegativeError(AccountDomainError):
    """A manual withdrawal/negative adjustment would take the balance
    below zero (or it is already negative and the op is not a positive
    adjustment) (#850 spec «API и безопасность»).

    Payment cancellations MAY push the balance negative on purpose (to
    expose the discrepancy) — this guard is only for MANUAL operations.
    → 422 ``ACCOUNT_BALANCE_NEGATIVE``.
    """

    code = ErrorCode.ACCOUNT_BALANCE_NEGATIVE
    status_code = 422

    def __init__(self, account_id: str, balance_kopecks: int) -> None:
        super().__init__(
            f"Account {account_id!r} balance {balance_kopecks} kopecks "
            f"cannot go below zero"
        )
        self.account_id = account_id
        self.balance_kopecks = balance_kopecks


class AccountNoChangeError(AccountDomainError):
    """An ``adjustment`` whose ``target_balance_kopecks`` equals the
    current balance — the server posts non-zero differences only
    (#850 spec «API и безопасность»).

    → 422 ``ACCOUNT_NO_CHANGE``, no operation written.
    """

    code = ErrorCode.ACCOUNT_NO_CHANGE
    status_code = 422

    def __init__(self, target_balance_kopecks: int) -> None:
        super().__init__(f"Target balance {target_balance_kopecks} kopecks matches — no change")
        self.target_balance_kopecks = target_balance_kopecks


# ─── #913 Task 3 — the payment-method directory family ────────────────────────


class PaymentMethodDomainError(Exception):
    """Base for the #913 payment-method directory domain situations.

    Same shape as :class:`AccountDomainError`: every subclass is ONE
    domain situation with its own machine-readable ``code`` plus the
    contract HTTP ``status_code``; the global handler in ``src/main.py``
    converts any of them to the common ``ErrorDetail`` envelope with the
    canonical Russian message from ``ERROR_MESSAGES`` — never a 500,
    state unchanged (spec «API и безопасности»). Deliberately a SEPARATE
    base (not an ``AccountDomainError`` heir): the account family is the
    accounts vertical's contract surface, the method directory grows its
    own (the payment-side ``PAYMENT_METHOD_*`` codes join here in their
    own dispatches, replacing the ``CashboxRequiredError`` bridge).
    """

    code: ClassVar[ErrorCode]
    status_code: ClassVar[int]


class PaymentMethodNameTakenError(PaymentMethodDomainError):
    """Another ACTIVE payment method already holds this name (case- and
    edge-space-insensitive; archived rows do not block) — the account
    rule carried over (#913 spec «Данные и инварианты»).

    Raised by the UX-fast precheck AND by the authoritative
    ``IntegrityError`` catch around the write (TOCTOU defense, the
    specialty idiom); a restore collides the same way. → 409
    ``PAYMENT_METHOD_NAME_CONFLICT``, state unchanged.
    """

    code = ErrorCode.PAYMENT_METHOD_NAME_CONFLICT
    status_code = 409

    def __init__(self, name: str) -> None:
        super().__init__(f"Payment method name {name!r} is already taken")
        self.name = name


class PaymentMethodNotFoundError(PaymentMethodDomainError):
    """A request referenced a payment-method id that does not exist
    (#913 spec «API и безопасность»).

    Raised when a write payload names an unknown method (the
    payment-side contract); a directory GET/PATCH on an unknown id
    returns ``None`` up the service and the ROUTER maps it to the same
    404 (the accounts idiom). → 404 ``PAYMENT_METHOD_NOT_FOUND``; the
    UI keeps the previous selection.
    """

    code = ErrorCode.PAYMENT_METHOD_NOT_FOUND
    status_code = 404

    def __init__(self, method_id: str) -> None:
        super().__init__(f"Payment method {method_id!r} not found")
        self.method_id = method_id


class CommissionPeriodLockedError(PaymentMethodDomainError):
    """A commission period with at least one payment posted under it was
    edited or deleted, or the LAST remaining period was deleted (#913
    spec «Данные и инварианты»: lock = used, not past — the approved
    decision; the last period keeps the method commission-complete).

    → 409 ``COMMISSION_PERIOD_LOCKED``, state unchanged.
    """

    code = ErrorCode.COMMISSION_PERIOD_LOCKED
    status_code = 409

    def __init__(self, commission_id: str, *, reason: str) -> None:
        super().__init__(
            f"Commission period {commission_id!r} is locked: {reason}"
        )
        self.commission_id = commission_id
        self.reason = reason


class CommissionPeriodDatePastError(PaymentMethodDomainError):
    """A commission period was created or moved to a start date earlier
    than the business-timezone today (#913 spec «API и безопасность»).

    History is written by posting payments, not by backdating periods:
    a correction of an already-posted payment recalculates through the
    payment's own business date, so a period can only start today or
    later. → 422 ``COMMISSION_PERIOD_DATE_PAST``, state unchanged.
    """

    code = ErrorCode.COMMISSION_PERIOD_DATE_PAST
    status_code = 422

    def __init__(self, effective_from: date) -> None:
        super().__init__(
            f"Commission period start {effective_from.isoformat()} is earlier "
            f"than the business today"
        )
        self.effective_from = effective_from


class CommissionPeriodConflictError(PaymentMethodDomainError):
    """Another period of the same method already starts on this date
    (#913 spec «Данные и инварианты»: dates of the periods are distinct;
    the unique index ``uq_payment_method_commissions_method_from`` is the
    DB backstop).

    Raised by the UX-fast SELECT precheck AND by the authoritative
    ``IntegrityError`` catch (TOCTOU defense, the family idiom).
    → 409 ``COMMISSION_PERIOD_CONFLICT``, state unchanged.
    """

    code = ErrorCode.COMMISSION_PERIOD_CONFLICT
    status_code = 409

    def __init__(self, payment_method_id: str, effective_from: date) -> None:
        super().__init__(
            f"Method {payment_method_id!r} already has a period starting "
            f"{effective_from.isoformat()}"
        )
        self.payment_method_id = payment_method_id
        self.effective_from = effective_from


class PaymentMethodInUseError(PaymentMethodDomainError):
    """The method selected for online shop orders
    (``certificate_settings.online_payment_method_id``) was archived
    (#913 spec «API и безопасность»: «Архивировать метод, выбранный для
    онлайн-оплаты, нельзя — сначала выбирают другой»).

    The singleton settings row keeps its selection (state unchanged);
    the admin clears or replaces the setting first, then archives.
    → 409 ``PAYMENT_METHOD_IN_USE``.
    """

    code = ErrorCode.PAYMENT_METHOD_IN_USE
    status_code = 409

    def __init__(self, payment_method_id: str) -> None:
        super().__init__(
            f"Payment method {payment_method_id!r} is selected for online "
            f"shop orders — clear or replace the setting first"
        )
        self.payment_method_id = payment_method_id


class DefaultMethodUnavailableError(PaymentMethodDomainError):
    """A location was saved with a ``default_payment_method_id`` that is
    not available in THAT location (#913 spec «Данные и инварианты»:
    «сохранить методом по умолчанию можно только метод, доступный в
    этой локации»; available = method active + its account active + no
    location links (all locations) or THIS location among them).

    ONE code for the whole rule — an unknown id and a malformed string
    fail the same way (#913 plan Task 3 step 3); later drift (the method
    archived or unlinked AFTER the save) never re-validates: the stored
    value survives, the UI shows «Недоступен» and offers a replacement.
    → 422 ``DEFAULT_METHOD_UNAVAILABLE``, state unchanged.
    """

    code = ErrorCode.DEFAULT_METHOD_UNAVAILABLE
    status_code = 422

    def __init__(self, payment_method_id: str) -> None:
        super().__init__(
            f"Payment method {payment_method_id!r} is not available in "
            f"this location"
        )
        self.payment_method_id = payment_method_id


class PaymentMethodUnavailableError(PaymentMethodDomainError):
    """A payment was assigned an ARCHIVED method, or a method whose
    account is archived (#913 spec «Данные и инварианты»: archiving an
    account with active methods is allowed — its methods stay active but
    are unavailable for NEW payments until moved to another account).

    Fixing/deleting an OLD payment that already carries such a method
    stays allowed: unavailability blocks only new assignments (spec
    «Локации»). → 422 ``PAYMENT_METHOD_UNAVAILABLE``, state unchanged.
    """

    code = ErrorCode.PAYMENT_METHOD_UNAVAILABLE
    status_code = 422

    def __init__(self, method_id: str) -> None:
        super().__init__(
            f"Payment method {method_id!r} is not available for new payments"
        )
        self.method_id = method_id


class PaymentMethodRequiredError(PaymentMethodDomainError):
    """A new payment carries neither ``payment_method_id`` nor the
    legacy ``method`` adapter (#913 spec «API и безопасность»: exactly
    one of the two is required on POST). Renames the #850
    ``CashboxRequiredError``/``CASHBOX_REQUIRED`` pair — the account
    family no longer carries payment-side codes.

    → 422 ``PAYMENT_METHOD_REQUIRED``, state unchanged.
    """

    code = ErrorCode.PAYMENT_METHOD_REQUIRED
    status_code = 422


class PaymentMethodNotInLocationError(PaymentMethodDomainError):
    """The assigned payment method is not available in the record's
    location (record → activity → location; an empty method location
    list = all locations) (#913 spec «Локации», «API и безопасность»).

    → 422 ``PAYMENT_METHOD_NOT_IN_LOCATION``, no payment change, no
    postings.
    """

    code = ErrorCode.PAYMENT_METHOD_NOT_IN_LOCATION
    status_code = 422

    def __init__(self, method_id: str, location_id: str) -> None:
        super().__init__(
            f"Payment method {method_id!r} is not available in "
            f"location {location_id!r}"
        )
        self.method_id = method_id
        self.location_id = location_id
