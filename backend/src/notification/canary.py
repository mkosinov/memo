"""GH #818 (spec §3.8) — the canary command: ONE trial delivery through
the штатный pipeline, runnable while the stop-crane is PAUSED.

``python -m src.notification.canary`` — run as
``docker compose run --rm backend python -m src.notification.canary`` in
production (the one-shot pattern of the migrations). One command = one
task: no loops, no batches (the volume limit is the construction).

The checks, strictly in order — a failed check REFUSES with a clear
message and puts NOTHING into the queue:

1. **subsystem on** — the env flags the trio mains gate on
   (``NOTIFICATION_ENABLED`` for dispatcher+worker, ``DOMAIN_EVENTS_ENABLED``
   for the relay) must both be true; off — the pipeline would send into
   nowhere (the processes quietly exit), the canary refuses;
2. **recipient** — strictly ``TELEGRAM_ADMIN_PHONE`` (spec §3.8): empty
   or malformed → the refusal «получатель не настроен» — the NORMAL
   answer on stage, where the setting is not rendered (spec §3.7). The
   phone is MASKED in every output line (the last 4 digits visible);
3. **worker liveness** — :func:`src.util.healthcheck.check_heartbeat` on
   the ``worker`` heartbeat key (the same freshness contract the compose
   healthcheck reads): unhealthy → the refusal «worker не живой —
   проверь compose ps» — a dead worker would just strand the task in
   the queue;
4. **task row + enqueue** — the ``NotificationTask`` DB row (the SAME
   ORM construction the dispatcher uses: the delivery journal is bound
   to the task row — a status event without a row is rejected as
   «unknown task») commits BEFORE the enqueue (the §3.4 canon), the
   enqueue returns the stream entry id, and the id lands in the
   canary-pass control key ``notification:control:canary_pass`` — the
   ONE pass through the paused stop-crane (§3.8). The pass never
   releases the accumulated backlog: the paused worker performs a
   TARGETED claim of exactly this entry (``worker._deliver_canary_pass``),
   everything else stays backlog. With the crane OPEN the pass key is
   redundant — normal claiming picks the task like any task.

An inline canary template (no template row — ``template_id`` NULL)
rides the task; the worker assembles the text the usual way, so the
rendered message is short and identifiable and the delivery lands in
the admin journal like any delivery.

The outcome wait is bounded (``CANARY_WAIT_SECONDS``): the terminal
state is the chain root's ``send_outcome`` (NULL = still in flight —
the domain rule of docs/domain-rules/notification.md; the derived state
is written by the dispatcher's status cycle), the failure reason comes
from the append-only attempt journal. Verdicts:

- «доставлено» — exit 0;
- «не доставлено» / «исход не доказан» — exit 1, the reason in the line;
- budget exhausted → «время ожидания истекло» + the runbook hint — the
  task may STILL deliver later (it stays queued / in flight; spec §3.8
  describes this state), exit 1.

The pass key is cleared in the ``finally`` of the wait phase: an
aborted/timed-out canary cannot leave the pass open (a DEL is
idempotent — the worker clears it too, after its targeted-claim
attempt).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import sys
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal, Protocol

from sqlalchemy import select

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.core.config import settings
from src.db.database import DBManager
from src.domain_events.models import DomainEvent
from src.notification.channels.base import ChannelAppError
from src.notification.channels.telegram import normalize_phone
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.queue import build_task_payload
from src.notification.redis_queue import NotificationTransportError, connect_or_exit
from src.util.healthcheck import HeartbeatReader, check_heartbeat
from src.util.heartbeat import heartbeat_client
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from src.notification.queue import TaskPayload

# The notification family logger convention (src/domain_events/journal.py):
# "memo.notification.<module>".
logger = logging.getLogger("memo.notification.canary")

# ── module constants (spec §3.8 — deliberately NOT settings) ────────────────

#: Exit code: the canary task was DELIVERED (the provider confirmed it).
EXIT_SENT = 0

#: Exit code: a refusal (subsystem off / recipient unset / worker dead),
#: a not-delivered or unproven verdict, or budget exhaustion. The one
#: failure code of a one-shot CLI.
EXIT_FAILED = 1

#: Exit code: bad invocation — the usage line went to stderr.
EXIT_USAGE = 2

#: The one-line usage printed on stderr for a bad invocation.
USAGE_LINE = "usage: python -m src.notification.canary"

#: The heartbeat name of the checked process (the compose service).
WORKER_NAME = "worker"

#: The channel of the canary task — the admin phone is a Telegram phone
#: (spec §3.8: the recipient is strictly ``TELEGRAM_ADMIN_PHONE``).
CANARY_CHANNEL = "telegram"

#: The task ``scenario`` code of a canary delivery — the journal label
#: (not a scenario-registry key: no domain scenario handles it).
CANARY_SCENARIO = "canary"

#: The synthetic domain-event type of the canary's journal anchor. NOT a
#: registered domain type: the row never enters the relay pipeline (its
#: ``published_at`` is preset, so the relay batch predicate skips it) —
#: it exists only to satisfy the task row's FK and the journal screen's
#: event join.
CANARY_EVENT_TYPE = "notification_canary"

#: The inline canary template (no template row) — one variable, so the
#: text is assembled through the usual worker path and identifies both
#: itself and its journal row.
CANARY_TEMPLATE_BODY = (
    "Canary {{ stamp }}: тестовая доставка подсистемы оповещений, задача {{ task_id }}"
)

#: The bounded outcome budget (spec §3.8: «ожидание исхода ограниченное
#: время»): a worker iteration is up to ~4 min (channel pauses + retries
#: ride inside it), the dispatcher's status cycle adds one poll interval
#: — the budget covers the worst legal delivery plus headroom.
CANARY_WAIT_SECONDS = 180.0

#: The poll cadence of the outcome wait.
CANARY_POLL_SECONDS = 2.0

#: The terminal verdicts the wait phase reports.
Verdict = Literal["sent", "not_sent", "unknown", "timeout"]


class CanaryQueue(Protocol):
    """What the canary needs from the queue port — the structural seam
    (the ``HeartbeatReader`` idiom of ``src/util/healthcheck``): the
    production ``RedisQueue`` satisfies it, tests bring fakes."""

    def enqueue_task(self, payload: TaskPayload) -> str: ...

    def write_canary_pass(self, entry_id: str) -> None: ...

    def clear_canary_pass(self) -> None: ...

    def read_sending_paused(self) -> bool: ...


# ── output helpers ───────────────────────────────────────────────────────────


def _mask_phone(phone: str) -> str:
    """The masked phone for EVERY printed line (spec §3.8: the last 4
    digits visible) — a short value is masked entirely."""
    if len(phone) <= 4:
        return "*" * len(phone)
    return "*" * (len(phone) - 4) + phone[-4:]


def _utc_now_iso_z() -> str:
    """UTC now → ISO 8601 with the ``Z`` suffix (the payload stamp — the
    same serialization the dispatcher/scenario modules use)."""
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


# ── the checks (strictly in order; each refusal puts NOTHING anywhere) ──────


def _subsystem_enabled() -> bool:
    """The env flags of the trio's quiet-exit gates: the pipeline runs
    only when BOTH are on — the relay (``DOMAIN_EVENTS_ENABLED``) and
    the dispatcher+worker (``NOTIFICATION_ENABLED``)."""
    return settings.NOTIFICATION_ENABLED and settings.DOMAIN_EVENTS_ENABLED


def _admin_phone() -> str | None:
    """The validated recipient: strictly ``TELEGRAM_ADMIN_PHONE``, the
    E.164-like form the channel resolves (the SAME ``normalize_phone``
    the real send path applies). ``None`` — unset or malformed: the
    refusal «получатель не настроен»."""
    raw = settings.TELEGRAM_ADMIN_PHONE
    if raw is None or not raw.strip():
        return None
    try:
        return normalize_phone(raw.strip())
    except ChannelAppError:
        return None


def _worker_liveness(heartbeat: HeartbeatReader | None) -> str | None:
    """The worker's heartbeat verdict (spec §3.3/§3.8) — ``None`` when
    the process is alive, otherwise a short reason. The client is the
    injected seam or a streams-convention client over ``REDIS_URL``; a
    transport failure is the SAME unhealthy fact (never muted), only
    the fact is reported — never the URL value."""
    client = heartbeat
    if client is None:
        url = settings.REDIS_URL.get_secret_value()
        if not url:
            return "redis url not configured"
        client = heartbeat_client(url)
    try:
        return check_heartbeat(client, WORKER_NAME)
    except Exception:
        return "redis unavailable"


# ── the task row (the journal binding — spec §3.8) ──────────────────────────


async def _create_task_row(session: AsyncSession, address: str) -> TaskPayload:
    """Create the canary's journal anchor + ``NotificationTask`` row and
    return the §4.2 payload — the SAME ORM construction the dispatcher's
    chain spawner uses: frozen values verbatim (channel, address,
    payload, inline template), so the worker assembles and the §4.3
    status events bind to a real row. ONE anchor event is created next
    to the task: the task row's FK needs it, and the admin journal
    screen joins the event — a synthetic row that never enters the
    relay pipeline (``published_at`` preset) keeps both honest.

    The row is NOT committed here — the caller commits, and only after
    the commit does the enqueue go out (the §3.4 canon: an enqueue
    failure leaves the committed ``queued`` task to the re-enqueue
    cycle)."""
    stamp = _utc_now_iso_z()
    event = DomainEvent(
        type=CANARY_EVENT_TYPE,
        occurred_at=utc_now(),
        snapshot={"canary": True, "stamp": stamp},
        # Preset relay cursor: the synthetic row must NEVER be picked by
        # the relay (its batch predicate is ``published_at IS NULL``) —
        # the canary's task goes to the notification queue directly.
        published_at=utc_now(),
    )
    session.add(event)
    await session.flush()
    task = NotificationTask(
        event_id=event.id,
        scenario=CANARY_SCENARIO,
        client_id=None,
        staff_id=None,
        recipient_type="admin",
        status="queued",
        channel=CANARY_CHANNEL,
        address=address,
        template_id=None,
        template_body=CANARY_TEMPLATE_BODY,
        template_channel=None,
    )
    session.add(task)
    await session.flush()
    # The frozen render data — the inline template's variables; the
    # task id inside the text makes the Telegram message self-identifying
    # (the operator matches it to the journal row).
    task.payload = {"stamp": stamp, "task_id": task.id}
    return build_task_payload(task, stamp)


# ── the bounded outcome wait ────────────────────────────────────────────────


async def _await_verdict(
    session_factory: async_sessionmaker[AsyncSession], task_id: str
) -> tuple[Verdict, str | None]:
    """Poll the canary task's terminal state until the budget runs out.

    The terminal signal is the chain root's ``send_outcome`` (the
    dispatcher's derived state; NULL = the delivery is still in
    flight): ``sent`` — delivered; ``not_sent`` — every channel gave a
    definite rejection; ``unknown`` — an external call may have
    executed but is unproven. The FAILURE REASON comes from the
    append-only attempt journal (the same rule as the screens: the
    reason has no task column). Each poll opens its OWN session — a
    committed dispatcher state must be visible, never a stale
    identity-map copy."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CANARY_WAIT_SECONDS
    while True:
        async with session_factory() as session:
            outcome = await session.scalar(
                select(NotificationTask.send_outcome).where(NotificationTask.id == task_id)
            )
            if outcome == "sent":
                return "sent", None
            if outcome == "not_sent" or outcome == "unknown":
                reason = await session.scalar(
                    select(NotificationTaskAttempt.error)
                    .where(
                        NotificationTaskAttempt.task_id == task_id,
                        NotificationTaskAttempt.error.is_not(None),
                    )
                    .order_by(NotificationTaskAttempt.occurred_at.desc())
                    .limit(1)
                )
                verdict: Verdict = "not_sent" if outcome == "not_sent" else "unknown"
                return verdict, reason
        if loop.time() >= deadline:
            return "timeout", None
        await asyncio.sleep(CANARY_POLL_SECONDS)


def _verdict_line(verdict: Verdict, reason: str | None, task_id: str) -> str:
    """The operator verdict (spec §3.8: «вердикт печатается») — the
    timeout line carries the runbook hint: the task may STILL deliver
    later (it stays queued or in flight)."""
    if verdict == "sent":
        return f"canary: доставлено — тестовое сообщение ушло; задача {task_id} — журнал доставок"
    if verdict == "not_sent":
        return (
            f"canary: НЕ доставлено ({reason or 'причина — в журнале доставок'});"  # noqa: RUF001
            f" задача {task_id}"
        )
    if verdict == "unknown":
        return f"canary: исход не доказан (unknown) — сверьте журнал доставок; задача {task_id}"
    return (
        f"canary: время ожидания ({CANARY_WAIT_SECONDS:.0f} с) истекло — задача может"  # noqa: RUF001
        f" доставиться позже; задача {task_id};"
        " процедура: docs/ops/notifications-runbook.md (раздел «Canary»)"
    )


# ── the command ──────────────────────────────────────────────────────────────


async def run_canary(
    *,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    queue: CanaryQueue | None = None,
    heartbeat: HeartbeatReader | None = None,
) -> int:
    """The canary body behind :func:`main` — injected seams (the test
    contour) or the production wiring. Returns the process exit code;
    every refusal prints its line and returns :data:`EXIT_FAILED` with
    NOTHING enqueued."""
    if not _subsystem_enabled():
        print(
            "подсистема оповещений выключена"
            f" (NOTIFICATION_ENABLED={settings.NOTIFICATION_ENABLED},"
            f" DOMAIN_EVENTS_ENABLED={settings.DOMAIN_EVENTS_ENABLED})"
            " — canary отменён: отправлять в никуда нельзя",
            file=sys.stderr,
        )
        return EXIT_FAILED

    raw_phone = settings.TELEGRAM_ADMIN_PHONE
    if raw_phone is None or not raw_phone.strip():
        print(
            "получатель не настроен (TELEGRAM_ADMIN_PHONE не задан)"
            " — canary отменён (на stage это штатный ответ, spec §3.7)",
            file=sys.stderr,
        )
        return EXIT_FAILED
    phone = _admin_phone()
    if phone is None:
        print(
            "получатель не настроен"
            f" (TELEGRAM_ADMIN_PHONE некорректен: {_mask_phone(raw_phone.strip())})"
            " — canary отменён (на stage это штатный ответ, spec §3.7)",
            file=sys.stderr,
        )
        return EXIT_FAILED

    liveness = _worker_liveness(heartbeat)
    if liveness is not None:
        print(
            f"worker не живой — проверь compose ps ({liveness});"
            f" получатель {_mask_phone(phone)}"
            " — в очередь ничего не поставлено",
            file=sys.stderr,
        )
        return EXIT_FAILED

    # Production wiring: the standalone-entry engine (the dispatcher
    # pattern — repo pragmas inherited) and the fail-fast transport gate
    # (SystemExit(2) on a dead transport, the URL never disclosed).
    manager: DBManager | None = None
    if session_factory is None:
        database_url = os.environ.get("DATABASE_URL", "sqlite+aiosqlite:///./memo.db")
        manager = DBManager(database_url)
        session_factory = manager.async_session
    if queue is None:
        queue = connect_or_exit(settings.REDIS_URL.get_secret_value())
    try:
        async with session_factory() as session:
            payload = await _create_task_row(session, address=phone)
            await session.commit()
        task_id = str(payload["task_id"])
        # The §3.4 canon: the row committed, the queue message follows. The
        # pass key is set IMMEDIATELY after the enqueue — the paused worker
        # may claim this entry as early as its next iteration; nothing else
        # in the stream is touched (the backlog is never released).
        entry_id = queue.enqueue_task(payload)
        queue.write_canary_pass(entry_id)
        paused = queue.read_sending_paused()
        crane = (
            "пауза — доставка через canary-пропуск" if paused else "открыт — обычная доставка"
        )
        print(
            f"canary: задача {task_id} создана и в очереди"
            f" (канал {CANARY_CHANNEL}, получатель {_mask_phone(phone)},"
            f" стоп-кран: {crane})"
        )

        try:
            verdict, reason = await _await_verdict(session_factory, task_id)
        finally:
            # The pass lifecycle closes HERE (spec §3.8): an aborted or
            # timed-out canary must not leave the pass open — otherwise a
            # later pause would keep targeting this id. A transport failure
            # on the DEL is suppressed: the same dead transport blocks the
            # worker's targeted claim too, and a surviving key is harmless
            # (stale id → nil claim → the worker clears it when the
            # transport heals).
            with contextlib.suppress(NotificationTransportError):
                queue.clear_canary_pass()
        print(_verdict_line(verdict, reason, task_id))
        return EXIT_SENT if verdict == "sent" else EXIT_FAILED
    finally:
        if manager is not None:
            # The standalone engine is this command's own — dispose it
            # the way the dispatcher's shutdown does.
            await manager.engine.dispose()


async def main(
    argv: Sequence[str] | None = None,
    *,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    queue: CanaryQueue | None = None,
    heartbeat: HeartbeatReader | None = None,
) -> int:
    """``python -m src.notification.canary``. Exactly NO arguments —
    anything else prints the usage line to stderr and exits
    ``EXIT_USAGE`` (the healthcheck's invocation convention). The
    transport gate's ``SystemExit(2)`` (a dead transport) propagates —
    the process exit code IS the fail-fast contract."""
    args = sys.argv[1:] if argv is None else list(argv)
    if args:
        print(USAGE_LINE, file=sys.stderr)
        return EXIT_USAGE
    return await run_canary(
        session_factory=session_factory, queue=queue, heartbeat=heartbeat
    )


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    try:
        raise SystemExit(asyncio.run(main()))
    except KeyboardInterrupt:
        logger.info("notification canary: interrupted — stopped")
