r"""Notification templates: dispatcher-side lookup + render entry (sandboxed
Jinja2, templates from the DB — #482 §3.5; rev.5/ADR 014, #485 part 4).

Two seams of the template subsystem live in the notify family (#476):

- HERE (:func:`find_template`) — the §3.7 LOOKUP rule (#817: 4 tiers)
  with DB access: exact ``(event_type, channel)`` → ``(event_type,
  NULL)`` (universal) → ``(event_type, is_default)`` (scoped default) →
  global ``is_default`` with NO event condition (the final safety tier).
  The scenario freezes the found row (``template_id`` +
  ``template_body``) into the channel task (ADR 014): admin edits
  affect future tasks only.
- :mod:`src.notification.assembly` — the WORKER-side, database-free text
  assembly from the frozen body + payload (rev.5: assembly moved from
  task creation to the worker). That module deliberately imports no
  models — the worker process has no DB (ADR 009).

:func:`render_event` — the part-1 render-once entry kept for the
part-5 admin preview render (spec §3.7: a trial render on sample
variables when saving a template); complete template absence →
``RenderError`` (the general render-error path → 3 attempts →
``processing_error``, Task 9).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from src.notification.assembly import (
    RenderError,
    assemble_text,
    fmt_dt,
    money,
)
from src.notification.models import NotificationTemplate

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

#: Re-exported facade of the assembly half (``__all__`` makes the
#: re-export EXPLICIT — mypy strict has no implicit re-export; tests
#: and the scenario import these names from HERE, not from assembly).
__all__ = [
    "RenderError",
    "assemble_text",
    "find_template",
    "fmt_dt",
    "money",
    "render_event",
]


async def find_template(
    session: AsyncSession,
    event_type: str,
    channel: str | None,
) -> NotificationTemplate | None:
    """§3.7 lookup (rev.5, #485 Task 1; 4 tiers since #817): the template
    row to freeze into a channel task — exact ``(event_type, channel)``
    → ``(event_type, NULL)`` (universal) → ``(event_type, is_default)``
    (SCOPED default) → global ``is_default`` with NO event condition
    (the final safety tier). None when no tier matches — the scenario
    raises its ``RenderError`` (the 3-attempts / ``processing_error``
    path of part 1 owns it).

    Tier 3 must exist BECAUSE tier 4 does: without the scoped default
    the global ``new_record`` default row would capture every new
    recipient code (#817) as its tier-4 match. Tier 4 must exist too:
    the chain spawner (:mod:`src.notification.dispatcher`
    ``_chain_reaction``) re-resolves the template by the ROOT's scenario
    code — ``manual_send`` roots have no rows on any scoped tier and
    are saved exactly by the global default.

    ``channel=None`` asks for the universal task spelling: tier 1
    collapses into tier 2 (one lookup, same row set).

    ``created_at, id`` ordering keeps each tier's choice deterministic
    should a future CRUD (part 5) ever leave duplicate rows.
    """
    tiers: list[list[Any]] = []
    if channel is not None:
        tiers.append(
            [
                NotificationTemplate.event_type == event_type,
                NotificationTemplate.channel == channel,
            ]
        )
    tiers.append(
        [
            NotificationTemplate.event_type == event_type,
            NotificationTemplate.channel.is_(None),
        ]
    )
    tiers.append(
        [
            NotificationTemplate.event_type == event_type,
            NotificationTemplate.is_default.is_(True),
        ]
    )
    # Final safety tier: the GLOBAL default — no event condition at all
    # (#817). Rescues codes with no scoped rows at all (manual_send
    # chain continuations) after every specific tier missed.
    tiers.append([NotificationTemplate.is_default.is_(True)])
    for where in tiers:
        row = await session.execute(
            select(NotificationTemplate)
            .where(*where)
            .order_by(NotificationTemplate.created_at, NotificationTemplate.id)
            .limit(1)
        )
        template = row.scalar_one_or_none()
        if template is not None:
            return template
    return None


async def render_event(
    session: AsyncSession,
    event_type: str,
    snapshot: dict[str, Any],
) -> str:
    """Render the §4.1 ``snapshot`` through the looked-up template —
    the part-1 render entry (kept for the part-5 admin preview render).

    Any failure raises ``RenderError``.
    """
    template = await find_template(session, event_type, channel=None)
    if template is None:
        raise RenderError(
            f"no notification template for event_type={event_type!r} "
            "and no default template (spec §3.5)"
        )
    return assemble_text(template.body, snapshot)
