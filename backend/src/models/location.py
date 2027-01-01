"""Location ORM model."""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy import Boolean, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModelSoftDelete

if TYPE_CHECKING:
    from src.models.tag import Tag


class Location(AbstractModelSoftDelete):
    __tablename__ = "locations"
    __table_args__ = (
        # GH #708: the site link key is unique case- and edge-space-insensitively
        # across the whole table, archived rows included; «not set» (NULL) never
        # collides. Handwritten in the migration too (autogenerate skips
        # expression indexes); ``lower`` is the deterministic SQLite UDF the
        # connect listener registers (src/db/database.py) — the specialty index
        # keys on the same one.
        Index(
            "ux_locations_lower_short_title",
            text("lower(trim(short_title))"),
            unique=True,
            sqlite_where=text("short_title IS NOT NULL AND trim(short_title) <> ''"),
        ),
    )

    title: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="studio", server_default="studio")
    short_title: Mapped[str | None] = mapped_column(String(50), nullable=True)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # GH #854: payment-terms text for notification templates; never shown
    # on the public site.
    payment: Mapped[str | None] = mapped_column(Text, nullable=True)
    payment_redirect_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # #913 replaces the quick-record cashbox list (#850
    # ``quick_record_cashbox_ids``) with ONE default payment method for
    # quick records. Plain column, NO DB-level FK — a reference by
    # convention (a later archive/unlink of the method must not break
    # the row); the save-time availability check and the UI fallback to
    # the first alphabetical available method are service-level (#913).
    default_payment_method_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    capacity: Mapped[int] = mapped_column(Integer)
    yandex_map_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    record_info: Mapped[str | None] = mapped_column(Text, nullable=True)
    image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    print_hotel_logo_key: Mapped[str | None] = mapped_column(String(100), nullable=True)
    print_studio_logo_key: Mapped[str | None] = mapped_column(String(100), nullable=True)
    location_hint: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # GH #601: web-visibility flag — true = shown on the client site
    # (default), false = hidden from the site only, fully working in
    # admin. Distinct from the archive (is_active).
    is_public: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa.true(),
    )

    tags: Mapped[list[Tag]] = relationship(
        "Tag", secondary="location_tags", back_populates="locations"
    )
