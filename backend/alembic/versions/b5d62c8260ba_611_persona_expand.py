"""611 persona expand

Revision ID: b5d62c8260ba
Revises: 624dc96d91a1
Create Date: 2026-11-29 20:30:30.086674

#611 «one account, two personas» — revision 2, the EXPAND half of the
expand/contract migration: the new columns are added next to the old
ones (nothing dropped or rewritten yet, so the pre-#611 code keeps
working against the same tables):

* ``sessions.audience`` (``'staff'`` / ``'client'``) — nullable until
  the following backfill classifies existing sessions by their owner's
  persona; the NOT NULL + CHECK arrive in the contract revision;
* ``staff.user_id`` / ``clients.user_id`` — the identity back-links
  from the cards to the owning account (each unique: one account per
  card). Plain ``ALTER TABLE ADD COLUMN`` with the FK rendered inline
  (``inline_references=True`` — alembic otherwise splits the FK into a
  separate ``ALTER TABLE ADD CONSTRAINT``, which SQLite refuses). The
  inline renderer cannot carry an ``ON DELETE`` clause, so the FK is
  SQLite-default NO ACTION (equivalent to RESTRICT for immediate
  constraints); the contract revision names the FKs when it rebuilds
  the tables and can attach the desired action there. No batch
  recreation in this revision.

``downgrade`` reverses exactly this: unique indexes first (SQLite
refuses to drop an indexed column), then the three columns.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b5d62c8260ba'
down_revision: str | Sequence[str] | None = '624dc96d91a1'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema — additive only (expand half)."""
    op.add_column(
        "sessions",
        sa.Column("audience", sa.String(length=16), nullable=True),
    )
    op.add_column(
        "staff",
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id"),
            nullable=True,
        ),
        inline_references=True,
    )
    op.create_index("ix_staff_user_id", "staff", ["user_id"], unique=True)
    op.add_column(
        "clients",
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id"),
            nullable=True,
        ),
        inline_references=True,
    )
    op.create_index("ix_clients_user_id", "clients", ["user_id"], unique=True)


def downgrade() -> None:
    """Downgrade schema — drop the expand additions, newest first."""
    op.drop_index("ix_clients_user_id", table_name="clients")
    op.drop_column("clients", "user_id")
    op.drop_index("ix_staff_user_id", table_name="staff")
    op.drop_column("staff", "user_id")
    op.drop_column("sessions", "audience")
