"""Shared domain errors raised by services (non-deletion; deletion errors live in deletion.py)."""

from __future__ import annotations

from typing import ClassVar

from src.errors import ErrorCode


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


class CashboxDomainError(Exception):
    """Base for the #850 cashbox / operation-ledger domain situations.

    Every subclass is ONE domain situation and carries its own
    machine-readable ``code`` (``ErrorCode``) plus the contract HTTP
    ``status_code``. The global handler in ``src/main.py`` (the
    ``UnknownSortKeyError`` precedent) converts any of them to the
    common ``ErrorDetail`` envelope with the canonical Russian message
    from ``ERROR_MESSAGES`` — so a domain failure never surfaces as a
    500 and leaves the state unchanged (spec «API и безопасность»).
    Routers may still catch a specific subclass for a tailored answer.

    ``DB_BUSY`` (#850) has no exception class on purpose: it is raised
    by the global ``OperationalError`` handler as a plain HTTP 503, not
    by a service.
    """

    code: ClassVar[ErrorCode]
    status_code: ClassVar[int]


class CashboxNameTakenError(CashboxDomainError):
    """Another ACTIVE cashbox already holds this name (case- and
    edge-space-insensitive; archived rows do not block) (#850 spec
    «API и безопасность»).

    Raised by the UX-fast precheck AND by the authoritative
    ``IntegrityError`` catch around the write (TOCTOU defense), the
    ``SpecialtyTitleTakenError`` idiom; a restore collides the same
    way. → 409 ``CASHBOX_NAME_CONFLICT``, state unchanged.
    """

    code = ErrorCode.CASHBOX_NAME_CONFLICT
    status_code = 409

    def __init__(self, name: str) -> None:
        super().__init__(f"Cashbox name {name!r} is already taken")
        self.name = name


class CashboxRateLockedError(CashboxDomainError):
    """Commission rule change after the cashbox's first ``payment``
    operation (#850 spec «API и безопасность»).

    Even a later-cancelled payment locks the rule (the postings already
    used it); manual ``withdrawal``/``adjustment`` do NOT lock. Renaming
    stays allowed. → 409 ``CASHBOX_RATE_LOCKED``.
    """

    code = ErrorCode.CASHBOX_RATE_LOCKED
    status_code = 409

    def __init__(self, cashbox_id: str) -> None:
        super().__init__(f"Cashbox {cashbox_id!r} already has payment operations")
        self.cashbox_id = cashbox_id


class CashboxStaleError(CashboxDomainError):
    """The cashbox balance moved since the manual-operation form was
    opened (#850 spec «API и безопасность» — the ``expected_balance_kopecks``
    guard on ``adjustment``).

    → 409 ``CASHBOX_STALE`` with no operation written; the UI offers a
    refresh-and-retry.
    """

    code = ErrorCode.CASHBOX_STALE
    status_code = 409

    def __init__(self, cashbox_id: str, expected_balance_kopecks: int) -> None:
        super().__init__(
            f"Cashbox {cashbox_id!r} balance is no longer "
            f"{expected_balance_kopecks} kopecks"
        )
        self.cashbox_id = cashbox_id
        self.expected_balance_kopecks = expected_balance_kopecks


class CashboxOperationConflictError(CashboxDomainError):
    """A manual operation replay with the same client ``operation_id``
    but a different payload/author (#850 spec «Сбои и восстановление»).

    The idempotency key is the operation's primary key: same UUID + same
    body returns the original operation, a divergent body → this error.
    → 409 ``CASHBOX_OPERATION_CONFLICT``.
    """

    code = ErrorCode.CASHBOX_OPERATION_CONFLICT
    status_code = 409

    def __init__(self, operation_id: str) -> None:
        super().__init__(f"Operation {operation_id!r} already posted with another payload")
        self.operation_id = operation_id


class PaymentServiceUnavailableError(CashboxDomainError):
    """The payment's record lost its service link, so no cashbox
    operation can be built for it (#850 spec: assigning a cashbox to a
    legacy payment requires the record → service chain).

    → 409 ``PAYMENT_SERVICE_UNAVAILABLE``; the fix is editing the
    record, not retrying the payment write.
    """

    code = ErrorCode.PAYMENT_SERVICE_UNAVAILABLE
    status_code = 409

    def __init__(self, record_id: str) -> None:
        super().__init__(f"Record {record_id!r} has no service link for a cashbox posting")
        self.record_id = record_id


class CashboxNotFoundError(CashboxDomainError):
    """A request referenced a cashbox id that does not exist (#850).

    → 404 ``CASHBOX_NOT_FOUND``; the UI keeps the previous selection.
    """

    code = ErrorCode.CASHBOX_NOT_FOUND
    status_code = 404

    def __init__(self, cashbox_id: str) -> None:
        super().__init__(f"Cashbox {cashbox_id!r} not found")
        self.cashbox_id = cashbox_id


class CashboxUnavailableError(CashboxDomainError):
    """An ARCHIVED cashbox was chosen for a NEW payment (#850 spec
    «API и безопасность»).

    Withdrawals/adjustments on an archived cashbox stay legal — this
    error is only for new inflows. → 422 ``CASHBOX_UNAVAILABLE``.
    """

    code = ErrorCode.CASHBOX_UNAVAILABLE
    status_code = 422

    def __init__(self, cashbox_id: str) -> None:
        super().__init__(f"Cashbox {cashbox_id!r} is archived and takes no new payments")
        self.cashbox_id = cashbox_id


class CashboxRequiredError(CashboxDomainError):
    """A new payment carries neither ``cashbox_id`` nor ``method``
    (#850 spec: exactly one of the two is required on POST).

    → 422 ``CASHBOX_REQUIRED``.
    """

    code = ErrorCode.CASHBOX_REQUIRED
    status_code = 422


class CashboxBalanceNegativeError(CashboxDomainError):
    """A manual withdrawal/negative adjustment would take the balance
    below zero (or it is already negative and the op is not a positive
    adjustment) (#850 spec «API и безопасность»).

    Payment cancellations MAY push the balance negative on purpose (to
    expose the discrepancy) — this guard is only for MANUAL operations.
    → 422 ``CASHBOX_BALANCE_NEGATIVE``.
    """

    code = ErrorCode.CASHBOX_BALANCE_NEGATIVE
    status_code = 422

    def __init__(self, cashbox_id: str, balance_kopecks: int) -> None:
        super().__init__(
            f"Cashbox {cashbox_id!r} balance {balance_kopecks} kopecks "
            f"cannot go below zero"
        )
        self.cashbox_id = cashbox_id
        self.balance_kopecks = balance_kopecks


class CashboxNoChangeError(CashboxDomainError):
    """An ``adjustment`` whose ``target_balance_kopecks`` equals the
    current balance — the server posts non-zero differences only
    (#850 spec «API и безопасность»).

    → 422 ``CASHBOX_NO_CHANGE``, no operation written.
    """

    code = ErrorCode.CASHBOX_NO_CHANGE
    status_code = 422

    def __init__(self, target_balance_kopecks: int) -> None:
        super().__init__(f"Target balance {target_balance_kopecks} kopecks matches — no change")
        self.target_balance_kopecks = target_balance_kopecks
