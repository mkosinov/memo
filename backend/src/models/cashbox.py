"""Cashbox ORM model (#850).

A cashbox («касса») is a selectable income source with a name and a
commission rule. Exactly three BUILT-IN cashboxes («Наличные», «Карта»,
«Перевод») carry a permanent ``legacy_code`` equal to the old
``payments.method`` value — the API v1 ``method`` adapter reads it;
user-created cashboxes keep ``legacy_code = NULL``.

The commission rule is either a percent (``commission_basis_points``,
0..10000 — two decimal digits of the percent, 250 = 2.50%) or a fixed
kopeck amount (``commission_fixed_kopecks``). Zero basis points means
no commission. The rule freezes after the first ``payment`` operation
(another rate = a new cashbox) — enforced by the service layer, not
here.

Soft-delete (``is_active``): archiving hides a cashbox from new-payment
choice while its history and balance stay. A cashbox with operations is
never hard-deleted, so the active-name uniqueness is a PARTIAL
functional index — an archived cashbox does not block a new one with
the same name.
"""

from __future__ import annotations

from sqlalchemy import Index, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModelSoftDelete


class Cashbox(AbstractModelSoftDelete):
    """A cashbox (касса) — income source with a commission rule (#850)."""

    __tablename__ = "cashboxes"
    __table_args__ = (
        # Active-name uniqueness (#850 spec «Данные и инварианты»):
        # case-insensitive after trim, among is_active rows only, so an
        # archived cashbox frees its name. Mirrored by the migration so
        # create_all DBs (seed.py dev/E2E path) carry the same contract
        # (the ux_specialties_lower_title precedent — autogenerate skips
        # expression indexes).
        Index(
            "ux_cashboxes_active_lower_name",
            text("lower(trim(name))"),
            unique=True,
            sqlite_where=text("is_active = 1"),
        ),
    )

    name: Mapped[str] = mapped_column(String(100))
    # Permanent code of the three built-in cashboxes (cash | card |
    # transfer) — the API v1 ``method`` adapter source; NULL elsewhere.
    legacy_code: Mapped[str | None] = mapped_column(String(20), nullable=True, unique=True)
    # percent | fixed (CashboxCommissionKind) — stored as a plain string
    # (repo convention: status / channel / recipient_type).
    commission_kind: Mapped[str] = mapped_column(String(10))
    # Percent rate in basis points, 0..10000 (250 = 2.50%); meaningful
    # only when commission_kind == "percent". 0 = no commission.
    commission_basis_points: Mapped[int] = mapped_column(Integer)
    # Fixed commission in kopecks; meaningful only when
    # commission_kind == "fixed".
    commission_fixed_kopecks: Mapped[int | None] = mapped_column(Integer, nullable=True)
