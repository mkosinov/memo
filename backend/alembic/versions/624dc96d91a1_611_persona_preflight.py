"""611 persona preflight

Revision ID: 624dc96d91a1
Revises: d4f6a8b0c2e1
Create Date: 2026-11-29 20:30:29.121937

#611 «one account, two personas» — revision 1 of the persona migration
chain: a READ-ONLY safety gate. Before the chain touches anything it
verifies the current ``users`` data can be mapped onto the new shape
(identity links move onto the staff/client cards, client-only users
lose ``role``). Any of these states makes the migration
unrepresentable, so the upgrade stops loudly and names every offender:

* ``users.role`` IS NULL (the new model encodes «client persona» as
  NULL, so an existing NULL cannot be told apart from a migrated one);
* ``users.role`` outside {admin, master, client};
* two users pointing at the same staff card (``users.staff_id``) —
  the card would get two ``user_id`` back-links;
* two users pointing at the same client card (``users.client_id``);
* ``role='client'`` combined with a staff link — an unrepresentable
  hybrid (a client persona cannot own a staff card);
* a session whose ``user_id`` has no matching ``users.id`` (possible
  only in legacy DBs written with FK enforcement off) — the session
  cannot be classified, its ``sessions.audience`` would stay NULL and
  the contract step would fail with a bare IntegrityError.

Strictly read-only: if any violation is found a single RuntimeError is
raised AFTER all checks are collected, and no DDL/DML has run — the
database (including ``alembic_version``) is left untouched. Clean
databases pass through unchanged; ``downgrade`` is a no-op.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '624dc96d91a1'
down_revision: str | Sequence[str] | None = 'd4f6a8b0c2e1'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_KNOWN_ROLES = ('admin', 'master', 'client')

_NULL_ROLE_SQL = "SELECT id FROM users WHERE role IS NULL ORDER BY id"

_UNKNOWN_ROLE_SQL = (
    "SELECT id, role FROM users"
    " WHERE role IS NOT NULL AND role NOT IN ('admin', 'master', 'client')"
    " ORDER BY id"
)

_DUP_STAFF_SQL = (
    "SELECT staff_id, GROUP_CONCAT(id, ', ') AS user_ids FROM users"
    " WHERE staff_id IS NOT NULL"
    " GROUP BY staff_id HAVING COUNT(*) > 1 ORDER BY staff_id"
)

_DUP_CLIENT_SQL = (
    "SELECT client_id, GROUP_CONCAT(id, ', ') AS user_ids FROM users"
    " WHERE client_id IS NOT NULL"
    " GROUP BY client_id HAVING COUNT(*) > 1 ORDER BY client_id"
)

_CLIENT_WITH_STAFF_SQL = (
    "SELECT id FROM users WHERE role = 'client' AND staff_id IS NOT NULL"
    " ORDER BY id"
)

_ORPHAN_SESSION_SQL = (
    "SELECT s.token, s.user_id FROM sessions s"
    " LEFT JOIN users u ON u.id = s.user_id"
    " WHERE u.id IS NULL"
    " ORDER BY s.token"
)


def _collect_violations() -> list[str]:
    """Run every preflight check and return one human-readable line per
    violated category (empty list = the database is clean)."""
    bind = op.get_bind()
    violations: list[str] = []

    null_role = [row[0] for row in bind.execute(sa.text(_NULL_ROLE_SQL))]
    if null_role:
        violations.append(
            "NULL users.role (cannot be distinguished from a migrated"
            f" client persona) — user ids: {', '.join(null_role)}"
        )

    unknown_role = list(bind.execute(sa.text(_UNKNOWN_ROLE_SQL)))
    if unknown_role:
        pairs = ", ".join(f"{uid} (role='{role}')" for uid, role in unknown_role)
        violations.append(
            "unknown users.role (expected one of"
            f" {', '.join(_KNOWN_ROLES)}) — users: {pairs}"
        )

    dup_staff = list(bind.execute(sa.text(_DUP_STAFF_SQL)))
    if dup_staff:
        pairs = ", ".join(
            f"staff card {staff_id} <- users [{user_ids}]"
            for staff_id, user_ids in dup_staff
        )
        violations.append(
            f"duplicate users.staff_id (a staff card would get several"
            f" user_id back-links) — {pairs}"
        )

    dup_client = list(bind.execute(sa.text(_DUP_CLIENT_SQL)))
    if dup_client:
        pairs = ", ".join(
            f"client card {client_id} <- users [{user_ids}]"
            for client_id, user_ids in dup_client
        )
        violations.append(
            f"duplicate users.client_id (a client card would get several"
            f" user_id back-links) — {pairs}"
        )

    client_with_staff = [row[0] for row in bind.execute(sa.text(_CLIENT_WITH_STAFF_SQL))]
    if client_with_staff:
        violations.append(
            "users.role='client' combined with users.staff_id (an"
            f" unrepresentable hybrid) — user ids: {', '.join(client_with_staff)}"
        )

    orphan_sessions = list(bind.execute(sa.text(_ORPHAN_SESSION_SQL)))
    if orphan_sessions:
        pairs = ", ".join(f"'{token}' (user_id={uid})" for token, uid in orphan_sessions)
        violations.append(
            "orphan sessions (the owning users.id no longer exists — possible"
            " only in legacy DBs written with FK enforcement off; such a"
            " session cannot be classified) — sessions: "
            f"{pairs}"
        )

    return violations


def upgrade() -> None:
    """Upgrade schema — read-only preflight; raises before any change."""
    violations = _collect_violations()
    if violations:
        raise RuntimeError(
            "preflight failed: the database contains states the #611"
            " persona migration cannot represent (nothing was changed):"
            "\n- " + "\n- ".join(violations)
        )


def downgrade() -> None:
    """Downgrade schema — the preflight never changes anything."""
    pass
