"""611 audit role snapshot nullable

Revision ID: f2a4b6c8d0e2
Revises: d8a6f0c4e2b9
Create Date: 2026-11-30 10:00:01.000000

#611 «one account, two personas», subtask 5.3: ``audit_logs.user_role``
becomes NULLABLE. After the persona contract (``d8a6f0c4e2b9``) a
client-only account carries ``users.role IS NULL`` — its journal rows
have no staff role to snapshot, so the writer records NULL and the
column must accept it. Staff-authored rows keep their snapshots
byte-identical; the reading API renders a NULL snapshot as ``null``
(the author label rules are unchanged: staff card name, phone
fallback).

The single unnamed FK (``user_id`` → ``users.id`` ON DELETE SET NULL)
and the four indexes are carried through the batch recreation by
reflection (the table has no CHECK constraints — nothing can be lost,
per the spec §5 batch-recreate caveat).

``downgrade`` restores NOT NULL: NULL snapshots are filled with
``'admin'`` — a built-in role value every pre-5.3 reader accepts (the
column is a free String(20) snapshot, no FK/CHECK — nothing else
constrains the value). Re-runnable on a fresh DB: up → down → up, and
the full-chain round trip through this revision stays clean.

SQLite runs every migration step in its OWN transaction (the dialect's
``transactional_ddl=False``), so a chain downgrade is NOT atomic: this
revision is the FIRST downgrade step when the persona contract
(``d8a6f0c4e2b9``) is guarded below, and its step would otherwise be
committed even when the contract's downgrade preflight then stops the
chain — a partially applied downgrade. Therefore ``downgrade`` FIRST
re-runs the contract's two boundary checks (the exact SQL of
``d8a6f0c4e2b9._collect_downgrade_violations`` — the data model is
identical between the two revisions; only ``audit_logs`` differs) and
raises BEFORE any DDL: on violation the version stays at the starting
point, nothing partially applies. The contract's own preflight remains
as defense-in-depth for a direct ``downgrade d8a6f0c4e2b9`` step.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f2a4b6c8d0e2'
down_revision: str | Sequence[str] | None = 'd8a6f0c4e2b9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FILL_NULL_ROLES_SQL = (
    "UPDATE audit_logs SET user_role = 'admin' WHERE user_role IS NULL"
)

# The persona contract's downgrade-boundary checks, verbatim
# (d8a6f0c4e2b9 — see the module docstring for why they re-run HERE).
_NULL_ROLE_WITHOUT_CLIENT_SQL = (
    "SELECT u.id FROM users u"
    " WHERE u.role IS NULL"
    " AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.user_id = u.id)"
    " ORDER BY u.id"
)

_STAFF_LINK_TO_NULL_ROLE_SQL = (
    "SELECT s.id, s.user_id FROM staff s"
    " JOIN users u ON u.id = s.user_id"
    " WHERE u.role IS NULL"
    " ORDER BY s.id"
)


def _collect_contract_downgrade_violations() -> list[str]:
    """The contract revision's downgrade preflight, re-run early.

    Returns one human-readable line per violated category; non-empty
    means the chain CANNOT map the data back onto the pre-#611 shape —
    stop loudly before this revision's step touches anything.
    """
    bind = op.get_bind()
    violations: list[str] = []

    unmappable = [row[0] for row in bind.execute(sa.text(_NULL_ROLE_WITHOUT_CLIENT_SQL))]
    if unmappable:
        violations.append(
            "users with role IS NULL and no client card (their"
            " role='client' cannot be restored — shared-account data the"
            f" pre-#611 shape cannot represent) — user ids: {', '.join(unmappable)}"
        )

    bad_staff_links = list(bind.execute(sa.text(_STAFF_LINK_TO_NULL_ROLE_SQL)))
    if bad_staff_links:
        pairs = ", ".join(f"staff card {sid} (user {uid})" for sid, uid in bad_staff_links)
        violations.append(
            "staff cards pointing at users whose role is NULL (a staff"
            " link requires a staff role in the pre-#611 shape) —"
            f" {pairs}"
        )

    return violations


def upgrade() -> None:
    """Relax the snapshot: role-less actors journal with NULL."""
    with op.batch_alter_table('audit_logs', schema=None) as batch_op:
        batch_op.alter_column(
            'user_role', existing_type=sa.String(length=20), nullable=True,
        )


def downgrade() -> None:
    """Restore NOT NULL: guard FIRST (see the module docstring), then
    fill NULL snapshots with a safe existing role value — batch mode
    copies the rows into the new NOT NULL-role table at recreation."""
    violations = _collect_contract_downgrade_violations()
    if violations:
        raise RuntimeError(
            "downgrade preflight failed: the database contains #611"
            " persona data that cannot be mapped back onto the pre-#611"
            " shape (nothing was changed):"
            "\n- " + "\n- ".join(violations)
        )

    bind = op.get_bind()
    bind.execute(sa.text(_FILL_NULL_ROLES_SQL))
    with op.batch_alter_table('audit_logs', schema=None) as batch_op:
        batch_op.alter_column(
            'user_role', existing_type=sa.String(length=20), nullable=False,
        )
