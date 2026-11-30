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


class PaymentMethod(str, enum.Enum):
    CASH = "cash"
    CARD = "card"
    TRANSFER = "transfer"


class Channel(str, enum.Enum):
    TELEGRAM = "telegram"
    MAX = "max"
    WHATSAPP = "whatsapp"


class TariffAudience(str, enum.Enum):
    KID = "kid"
    ADULT = "adult"
    ALL = "all"


class ArchiveStatus(str, enum.Enum):
    """List filter for soft-delete entities: active (default), archived, or all."""

    ACTIVE = "active"
    ARCHIVED = "archived"
    ALL = "all"
