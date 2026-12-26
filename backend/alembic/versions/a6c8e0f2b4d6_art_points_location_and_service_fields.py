"""art points location and service fields (#865)"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a6c8e0f2b4d6"
down_revision: Union[str, Sequence[str], None] = "d6f8a0c2e4b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("kind", sa.String(length=20), nullable=False, server_default="studio"),
    )
    op.add_column(
        "services",
        sa.Column("use_online_title", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("services", sa.Column("online_title", sa.String(length=200), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    if bind.execute(sa.text("SELECT 1 FROM locations WHERE kind = 'art_point' LIMIT 1")).first():
        raise RuntimeError(
            "Cannot downgrade #865 while art_point locations exist; convert them to studio and verify the schedule first."
        )
    with op.batch_alter_table("services") as batch_op:
        batch_op.drop_column("online_title")
        batch_op.drop_column("use_online_title")
    with op.batch_alter_table("locations") as batch_op:
        batch_op.drop_column("kind")
