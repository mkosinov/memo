"""PaymentMethod ORM model (#913).

A payment method («метод оплаты») is HOW the client pays: a name, the
ONE account the money posts to, the list of locations it is available
in (src/models/payment_method_location.py; an EMPTY list = available in
every location), the commission periods by date
(src/models/payment_method_commission.py), client visibility and the
client-facing description.

Exactly three BUILT-IN methods («Наличные», «Карта», «Перевод») carry a
permanent ``legacy_code`` equal to the old ``payments.method`` value —
the API v1 ``method`` adapter reads it; user-created methods keep
``legacy_code = NULL``. The code and the adapter MOVED here from the
#850 cashbox (which became the account).

Soft-delete (``is_active``): archiving hides a method from new-payment
choice while its history stays; a method whose account is archived is
also unavailable for new payments (service-level checks, #913). A
method with operations is never hard-deleted, so the active-name
uniqueness is a PARTIAL functional index — an archived method does not
block a new one with the same name.
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModelSoftDelete
from src.models.account import Account as AccountModel  # noqa: TC001 — runtime mapper target


class PaymentMethod(AbstractModelSoftDelete):
    """A payment method (метод оплаты) — how the client pays, tied to
    one account (#913)."""

    __tablename__ = "payment_methods"
    __table_args__ = (
        # Active-name uniqueness (#913 spec «Данные и инварианты», the
        # account pattern): case-insensitive after trim, among is_active
        # rows only, so an archived method frees its name (global — not
        # per-account). trim/lowercase equality itself is a service-level
        # rule; the index is the DB backstop. Mirrored by the migration
        # so create_all DBs (seed.py dev/E2E path) carry the same
        # contract (the ux_specialties_lower_title precedent —
        # autogenerate skips expression indexes).
        Index(
            "ux_payment_methods_active_lower_name",
            text("lower(trim(name))"),
            unique=True,
            sqlite_where=text("is_active = 1"),
        ),
    )

    # The ONE account money posts to — required (#913): a method always
    # belongs to exactly one account; moving the method to another
    # account changes where NEW payments post (history stays put).
    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"))
    # ``selectin`` eager loading: every method SELECT fetches its account
    # in one extra query, so the payment response validation (which reads
    # ``Payment.account_name`` through this chain) never lazy-loads
    # outside a greenlet.
    account: Mapped[AccountModel] = relationship(lazy="selectin")
    name: Mapped[str] = mapped_column(String(100))
    # Permanent code of the three built-in methods (cash | card |
    # transfer) — the API v1 ``method`` adapter source; NULL elsewhere.
    # MOVED here from the #850 cashbox (the same stable UUIDs keep the
    # codes across the #913 migration).
    legacy_code: Mapped[str | None] = mapped_column(String(20), nullable=True, unique=True)
    # Client visibility (#913): true (default) = the method appears in
    # client-facing messages (the ``location.payment_methods`` template
    # variable) together with ``client_description``. No effect on
    # commissions, balance, or staff availability.
    show_to_client: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa.true(),
    )
    # Optional client-facing text («Наличные в студии», «Оплата по
    # QR-коду на кассе»); rendered next to the name in messages.
    client_description: Mapped[str | None] = mapped_column(Text, nullable=True)
