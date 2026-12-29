"""Tariff ORM model."""

from typing import TYPE_CHECKING

from sqlalchemy import ForeignKey, Integer, String, Text, true
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModelSoftDelete

if TYPE_CHECKING:
    from src.models.service import Service


class Tariff(AbstractModelSoftDelete):
    __tablename__ = "tariffs"

    service_id: Mapped[str] = mapped_column(String(36), ForeignKey("services.id"))
    title: Mapped[str] = mapped_column(String(100))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    price: Mapped[int] = mapped_column(Integer)
    audience: Mapped[str] = mapped_column(
        String(10), nullable=False, server_default="all"
    )
    tariff_type: Mapped[str] = mapped_column(
        String(10), nullable=False, server_default="group"
    )

    show_in_web: Mapped[bool] = mapped_column(nullable=False, server_default=true())

    service: Mapped["Service"] = relationship("Service", back_populates="tariffs")
