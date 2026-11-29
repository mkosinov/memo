"""611 persona backfill

Revision ID: b7e4d2a8c6f1
Revises: b5d62c8260ba
Create Date: 2026-11-29 21:00:00.000000

#611 «one account, two personas» — revision 3, the data half between the
expand and contract revisions: the identity links move from the account
side onto the cards, and every session is classified by its owner's
persona.

* ``staff.user_id`` / ``clients.user_id`` (added nullable by the expand
  revision) are backfilled from the reverse links ``users.staff_id`` /
  ``users.client_id``; cards without an owner stay NULL. The #611
  preflight has already proved the mapping is 1:1 (no duplicate links),
  so the scalar subquery can match at most one row per card.
* ``sessions.audience`` gets ``'client'`` where the owning user's role
  is ``'client'`` and ``'staff'`` for every other known role
  (admin/master) — the preflight guarantees role ∈ {admin, master,
  client}, so no session is left NULL afterwards (a session whose user
  is missing is impossible — ``sessions.user_id`` is a NOT NULL FK).

Pure data backfill on columns that already exist: nothing here changes
the schema, and the data is copied, not moved (the users-side link
columns are only dropped by the following contract revision), so
``downgrade`` is a no-op.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b7e4d2a8c6f1'
down_revision: str | Sequence[str] | None = 'b5d62c8260ba'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BACKFILL_STAFF_SQL = (
    "UPDATE staff SET user_id ="
    " (SELECT id FROM users WHERE users.staff_id = staff.id)"
)

_BACKFILL_CLIENTS_SQL = (
    "UPDATE clients SET user_id ="
    " (SELECT id FROM users WHERE users.client_id = clients.id)"
)

_SESSIONS_CLIENT_SQL = (
    "UPDATE sessions SET audience = 'client'"
    " WHERE (SELECT role FROM users WHERE users.id = sessions.user_id)"
    " = 'client'"
)

_SESSIONS_STAFF_SQL = (
    "UPDATE sessions SET audience = 'staff'"
    " WHERE (SELECT role FROM users WHERE users.id = sessions.user_id)"
    " IN ('admin', 'master')"
)


def upgrade() -> None:
    """Backfill the data: links onto the cards, sessions classified."""
    bind = op.get_bind()
    bind.execute(sa.text(_BACKFILL_STAFF_SQL))
    bind.execute(sa.text(_BACKFILL_CLIENTS_SQL))
    bind.execute(sa.text(_SESSIONS_CLIENT_SQL))
    bind.execute(sa.text(_SESSIONS_STAFF_SQL))


def downgrade() -> None:
    """Downgrade schema — nothing to undo: the data was copied, not
    moved (the users-side link columns still exist and the expand
    downgrade drops the card-side copies together with their columns)."""
    pass
