"""records (activity_id, status) composite index — the #765 EXISTS probe (GH #765)

Revision ID: d1e3f5a7c9e1
Revises: a7b3c9d1e5f2
Create Date: 2026-12-09 00:00:00.000000

The public-activities list filters activities BEFORE pagination with a
correlated EXISTS over records (``activity_id = activities.id AND status
IN ('waiting', 'visited')``) — the pagination COUNT carries the same
subquery. EXPLAIN QUERY PLAN (SQLite, 3000 activities / 4200 records)
showed ``CORRELATED SCALAR SUBQUERY … SCAN records`` for both statements
(~1.6 s per statement); with the composite index the probe becomes
``SEARCH records USING INDEX … (activity_id=? AND status=?)`` (~12 ms).
The engine is SQLite (prod DATABASE_URL=sqlite+aiosqlite), so the plan's
``CREATE INDEX CONCURRENTLY`` wording does not apply — the repo's
batch_alter_table idiom is used instead (no DDL rewrite: CREATE INDEX is
a plain statement under SQLite's transactional DDL). The same index lives
in the Record model ``__table_args__`` so fresh create_all databases get
it too.
"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'd1e3f5a7c9e1'
down_revision: Union[str, Sequence[str], None] = 'a7b3c9d1e5f2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = 'ix_records_activity_id_status'


def _index_exists(table: str, index: str) -> bool:
    """Check if an index exists (idempotent upgrade, local-run guard)."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    return index in [ix["name"] for ix in inspector.get_indexes(table)]


def upgrade() -> None:
    """Upgrade schema."""
    if not _index_exists("records", INDEX_NAME):
        with op.batch_alter_table('records', schema=None) as batch_op:
            batch_op.create_index(
                INDEX_NAME, ['activity_id', 'status'], unique=False,
            )


def downgrade() -> None:
    """Downgrade schema."""
    if _index_exists("records", INDEX_NAME):
        with op.batch_alter_table('records', schema=None) as batch_op:
            batch_op.drop_index(INDEX_NAME)
