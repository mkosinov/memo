"""Stop-crane settings of the notification subsystem (#818, spec §3.5).

The settings vertical (repo/service) of the ``notification_settings``
singleton — the same module-level-function layering as the other
notification verticals (``deliveries.py``, ``scenarios.py``): functions
take the ``AsyncSession`` and never commit — the transaction owner (API
route / worker loop) commits.

- The worker gate reads :func:`get_sending_paused` LIVE before every
  batch claim; on pause it does not claim (spec §3.5).
- The admin settings API reads/writes through the same accessors
  (endpoint wiring is a separate dispatch).
- Defensive re-seed: a missing row (fresh create_all DB, or a wiped
  table in tests) falls back to the migration-seeded default
  ``sending_paused = true`` — the subsystem never silently flips to
  sending. The re-seed lands on the fixed singleton key, so the table
  stays single-row by the primary key.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from src.notification.models import NotificationSettings

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

#: The fixed singleton primary key of the settings row.
SINGLETON_ID = 1


async def get_settings(session: AsyncSession) -> NotificationSettings:
    """Read the single settings row, re-seeding it if missing.

    The migration seeds row ``1`` with ``sending_paused = true``; this
    fallback covers DBs built without the seed (create_all test DBs) —
    the DEFAULT is always «paused», never «sending».
    """
    row = await session.get(NotificationSettings, SINGLETON_ID)
    if row is None:
        row = NotificationSettings(id=SINGLETON_ID, sending_paused=True)
        session.add(row)
        await session.flush()
    return row


async def get_sending_paused(session: AsyncSession) -> bool:
    """The stop-crane state: True — the worker must not claim batches."""
    return (await get_settings(session)).sending_paused


async def set_sending_paused(session: AsyncSession, paused: bool) -> bool:
    """Flip the stop-crane and return the new state (the value the API
    answers with). Flushes so a same-transaction read sees the write;
    the caller owns the commit."""
    row = await get_settings(session)
    row.sending_paused = paused
    await session.flush()
    return row.sending_paused
