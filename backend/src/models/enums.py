"""StrEnum definitions for model fields."""

import enum


class UserRole(str, enum.Enum):
    """Staff roles only (#611, spec §3.1): the ``client`` VALUE is gone —
    a client account is a User WITHOUT a staff role (``role is NULL``),
    identified by its session audience and the ``Client.user_id`` link,
    never by ``User.role``. Client is not in ROLE_PERMISSIONS — client
    endpoints authorize by the client-session fact, not permission
    tokens."""

    ADMIN = "admin"
    MASTER = "master"


class RecordStatus(str, enum.Enum):
    PENDING = "pending"
    CONFIRMED = "confirmed"
    CANCELLED = "cancelled"
    NO_SHOW = "no_show"


class RecordSource(enum.StrEnum):
    """Provenance of a record — set at creation only (GH #761)."""
    STAFF = "staff"
    SITE = "site"


class PaymentMethod(str, enum.Enum):
    """Legacy payment code (#850 → #913): the permanent ``legacy_code``
    of the three BUILT-IN payment methods («Наличные», «Карта»,
    «Перевод») — the API v1 ``method`` adapter source. The code moved
    from the #850 cashbox to the payment method (#913); the values are
    unchanged."""

    CASH = "cash"
    CARD = "card"
    TRANSFER = "transfer"


class CommissionKind(enum.StrEnum):
    """Commission rule kind (#850 → #913, one per commission period):
    a percent of the payment (``commission_basis_points``) or a fixed
    kopeck amount (``commission_fixed_kopecks``)."""

    PERCENT = "percent"
    FIXED = "fixed"


class AccountOperationType(enum.StrEnum):
    """Ledger row kind (#850 → #913): a payment's receipt/commission
    posting, a reversal row of any payment mutation, or a manual
    account movement."""

    PAYMENT = "payment"
    COMMISSION = "commission"
    REVERSAL = "reversal"
    WITHDRAWAL = "withdrawal"
    ADJUSTMENT = "adjustment"


class AccountOperationSlot(enum.StrEnum):
    """A row's place within one posting revision (#850 → #913): the
    receipt, its commission, the two reversal counterparts — or
    ``manual`` for rows outside any payment revision
    (``posting_revision`` NULL)."""

    RECEIPT = "receipt"
    COMMISSION = "commission"
    REVERSAL_RECEIPT = "reversal_receipt"
    REVERSAL_COMMISSION = "reversal_commission"
    MANUAL = "manual"


class Channel(str, enum.Enum):
    TELEGRAM = "telegram"
    MAX = "max"
    WHATSAPP = "whatsapp"


class TariffAudience(str, enum.Enum):
    KID = "kid"
    ADULT = "adult"
    ALL = "all"


# StrEnum, NOT the sibling (str, Enum) style: new code must not add lint
# budget warnings (UP042 ratchet, backend-lint CI gate).
class TariffType(enum.StrEnum):
    """Booking FORMAT the price belongs to (GH #676/#678): a GROUP price
    participates in the web schedule range and seat counters; any other
    value (today only ``individual``) stays in the price hint and the
    public payload but leaves the group contexts. Future types (e.g.
    corporate) extend the enum — consumers compare positively
    (``=== "group"``)."""

    GROUP = "group"
    INDIVIDUAL = "individual"


class ArchiveStatus(str, enum.Enum):
    """List filter for soft-delete entities: active (default), archived, or all."""

    ACTIVE = "active"
    ARCHIVED = "archived"
    ALL = "all"


class NotificationRecipient(enum.StrEnum):
    """WHO a notification task delivers to (GH #817): one new-record event
    fans out to up to three recipient kinds — the client of the record,
    the master who serves it, and the studio administrators. One task =
    one recipient kind; the task's ``recipient_type`` is frozen at
    creation and never re-resolved."""

    CLIENT = "client"
    MASTER = "master"
    ADMIN = "admin"
