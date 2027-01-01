"""Add painting catalog and shared offer revisions (#917)."""

import sqlalchemy as sa

from alembic import op

revision = "917ab785a0d1"
down_revision = "915ab785a0d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "shop_offers",
        sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    )
    op.create_table(
        "shop_paintings",
        sa.Column("offer_id", sa.String(), sa.ForeignKey("shop_offers.id"), primary_key=True),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("materials", sa.String(1000), nullable=False),
        sa.Column("width_cm", sa.String(), nullable=False),
        sa.Column("height_cm", sa.String(), nullable=False),
        sa.Column("studio_id", sa.String(), sa.ForeignKey("locations.id"), nullable=False),
        sa.Column("sold", sa.Boolean(), nullable=False, server_default=sa.text("0")),
    )
    op.create_index("ix_shop_paintings_studio_id", "shop_paintings", ["studio_id"])
    op.create_table(
        "shop_painting_photos",
        sa.Column("offer_id", sa.String(), sa.ForeignKey("shop_paintings.offer_id"), primary_key=True),
        sa.Column("image_id", sa.String(), sa.ForeignKey("media_images.id"), primary_key=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.UniqueConstraint("offer_id", "position"),
    )


def downgrade() -> None:
    op.drop_table("shop_painting_photos")
    op.drop_table("shop_paintings")
    op.drop_column("shop_offers", "revision")
