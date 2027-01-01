"""PaymentMethod ↔ Location join table (#913).

The availability list of a payment method: a method with NO rows here
is available in EVERY location; rows restrict it to the listed
locations only (#913 spec «Локации»). Pure association — no extra
attributes, UUID strings per the repo join-table convention (the
``location_tags`` idiom).
"""

from sqlalchemy import Column, ForeignKey, String, Table

from src.db.base import Base

payment_method_locations = Table(
    "payment_method_locations", Base.metadata,
    Column(
        "payment_method_id", String(36),
        ForeignKey("payment_methods.id"), primary_key=True,
    ),
    Column("location_id", String(36), ForeignKey("locations.id"), primary_key=True),
)
