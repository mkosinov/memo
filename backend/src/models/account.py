"""Account ORM model (#913) — the rename of the #850 cashbox.

An account («счёт») is a business account money arrives to and leaves
from: a name, an active/archived status, a balance and an immutable
operation ledger (src/models/account_operation.py). Unlike a payment
method, an account is NOT linked to locations. The commission rule and
``legacy_code`` MOVED from the #850 cashbox to the payment method
(src/models/payment_method.py) — an account carries none of them.

Soft-delete (``is_active``): archiving hides an account from new
payment methods while its history and balance stay (a method on an
archived account is unavailable for new payments until moved to another
account — service-level checks, #913). An account with operations is
never hard-deleted, so the active-name uniqueness is a PARTIAL
functional index — an archived account does not block a new one with
the same name.
"""

from __future__ import annotations

from sqlalchemy import Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModelSoftDelete


class Account(AbstractModelSoftDelete):
    """An account (счёт) — business account with a balance and a ledger
    (#913)."""

    __tablename__ = "accounts"
    __table_args__ = (
        # Active-name uniqueness (#913 spec «Данные и инварианты», the
        # #850 cashbox pattern): case-insensitive after trim, among
        # is_active rows only, so an archived account frees its name.
        # trim/lowercase equality itself is a service-level rule (#850
        # pattern); the index is the DB backstop. Mirrored by the
        # migration so create_all DBs (seed.py dev/E2E path) carry the
        # same contract (the ux_specialties_lower_title precedent —
        # autogenerate skips expression indexes).
        Index(
            "ux_accounts_active_lower_name",
            text("lower(trim(name))"),
            unique=True,
            sqlite_where=text("is_active = 1"),
        ),
    )

    name: Mapped[str] = mapped_column(String(100))
