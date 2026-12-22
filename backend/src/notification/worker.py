"""GH #484 (part 3 of the notify family #476; spec §3.1/§3.3/§3.7) —
the notification WORKER process: the delivery loop consuming ``notification:tasks``.

Standalone entry ``python -m src.notification.worker`` — the second process
entry of the family. The worker has NO database (ADR 009): the frozen
render data and the channel template arrive in the payload (rev.5,
ADR 014), the worker ASSEMBLES the text per task — once, in the
environment variant keyed by the task's channel escape mode (spec
§5.2/§5.3) — and sends it to the task's ONE channel; only §4.3 status
events go up (carrying the actually transmitted ``sent_text``).

Startup (spec §3.1/§3.3, strictly in order):

- ``NOTIFICATION_ENABLED=false`` (the default) — journal line, quiet exit 0;
- ``parse_channel_priority`` → ``validate_priority_channels`` — an
  unregistered priority name is a LOUD ``SystemExit(2)`` BEFORE the
  group is created or anything is consumed (§3.3);
- the transport gate — ``connect_or_exit(REDIS_URL)`` refuses the
  process loudly (``SystemExit(2)``, stable message, the URL value
  never disclosed) and carries ``reclaim_min_idle_ms =
  NOTIFICATION_REENQUEUE_AFTER x 1000`` (the setting is seconds, XAUTOCLAIM
  wants milliseconds);
- channel instances — injected (the test seam) or built from the
  priority names;
- ``ensure_worker_group`` (``id=0`` — the accumulated backlog stays
  deliverable; the point of part 3) → ``reclaim_hanging_tasks`` (both
  via ``to_thread`` — XAUTOCLAIM needs the group to exist) → signal
  handlers → ``run_loop("delivery", ...)``.

The loop (spec §3.1): each iteration first reads the STOP-CRANE gate
(#818 spec §3.5) — the dispatcher's Redis mirror of the DB flag
``sending_paused`` (the worker never reads the DB, ADR 009; a
missing/garbage mirror reads as paused, fail-safe toward silence) —
and claims a non-blocking batch ONLY when the crane is open: on pause
the backlog accumulates in the stream, the heartbeat keeps ticking and
the journal stays quiet (one debug line); the flag flip reaches the
worker within one dispatcher cycle (the API PATCH writes the DB only).
Then it validates every payload (brak → identifiers-only journal + ack,
no status — §3.1), delivers valid ones through the §3.4 core with
statuses published via ``to_thread(queue.publish_status)``, and acks
the task only AFTER the whole publication; then the PERIODIC
``reclaim_hanging_tasks`` returns entries abandoned mid-flight (a
crashed iteration, a transport outage) within minutes instead of at
the next restart. A ``NotificationTransportError`` propagates to the
``run_loop`` guard: the record keeps its delivery ticket, attempts
never continue status-less (monitoring beats haste, §3.1). Health
wiring (#818 spec §3.3): the process beats the
``notification:heartbeat:worker`` key through an independent ticker
task sharing the stop-event, and the delivery iteration rides under
the ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS`` self-watchdog — both
live in ``src/util/heartbeat``.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from src.core.config import settings
from src.notification.assembly import RenderError, assemble_text
from src.notification.channels.base import ChannelAppError, ChannelTransportError
from src.notification.channels.limits import ChannelLimiter, RedisCapStore
from src.notification.channels.registry import (
    build_instances,
    parse_channel_priority,
    validate_priority_channels,
)
from src.notification.channels.telegram import telegram_random_id
from src.notification.receipt_checks import run_receipt_check, validate_check
from src.notification.redis_queue import connect_or_exit
from src.util.heartbeat import heartbeat_client, heartbeat_ticker, watchdog_iteration
from src.util.process import install_signal_handlers, run_loop

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from redis import Redis

    from src.notification.channels.base import Channel
    from src.notification.queue import StatusEvent, TaskPayload, WorkerQueue

# The notification family logger convention (src/domain_events/journal.py):
# "memo.notification.<module>", independent of import paths.
logger = logging.getLogger("memo.notification.worker")

# ── module constants (spec §3.4 — deliberately NOT settings) ────────────────

#: Pause before a transport retry when the channel gave no
#: ``retry_after`` (spec §3.4 — a module constant, not a setting).
TRANSPORT_RETRY_PAUSE_SECONDS = 1.0

#: Ceiling of a channel-requested ``retry_after`` pause; anything over
#: it is capped with a journal line (spec §3.4).
RETRY_AFTER_CAP_SECONDS = 30.0


# ── delivery core: validator + channel sweep (spec §3.1/§3.4/§3.5) ──────────


def _utc_now_iso_z() -> str:
    """UTC now → ISO 8601 with the ``Z`` suffix (the ``occurred_at``
    serialization of every §4.3 event — same convention as the
    dispatcher/scenario/mock modules)."""
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _status_event(
    task_id: str,
    stage: str,
    channel: str,
    outcome: str,
    *,
    error: str | None = None,
    sent_text: str | None = None,
    result: Any | None = None,
    certainty: str | None = None,
    terminal: bool | None = None,
) -> StatusEvent:
    """One §4.3 rev.5 stage event with the full contract key set —
    ``sent_text`` carries the text actually handed to the transport
    (``sending``/``sent`` stages); failure stages keep it ``None``.
    No other client data rides the statuses (family §4.3)."""
    event = {
        "version": 2,
        "kind": "task_stage",
        "task_id": task_id,
        "stage": stage,
        "channel": channel,
        "outcome": outcome,
        "error": error,
        "sent_text": sent_text,
        "occurred_at": _utc_now_iso_z(),
    }
    if result is not None:
        ref = result.provider_reference
        event["provider_reference"] = {
            "account": ref.account, "peer": ref.peer,
            "message_id": ref.message_id, "operation_ref": ref.operation_ref,
            "peer_access_hash": ref.peer_access_hash,
        }
        event["occurred_at"] = result.observed_at.isoformat() + "Z"
        event["accounting_deferred"] = result.accounting_deferred
    if certainty is not None:
        event["certainty"] = certainty
    if terminal is not None:
        event["terminal"] = terminal
    return event


class InvalidTaskPayload(ValueError):  # noqa: N818 — the plan/spec fix
    # this exact name as the §4.2 brak contract; it names the PAYLOAD
    # state, not an error mode.
    """Task payload violating the family §4.2 shape — brak: log + ack,
    no status event (nothing to address)."""


#: Spec §5.4 (rev.5): the fixed russian phrase of an assembly failure —
#: a deterministic app error, never retried on the transport.
ASSEMBLY_ERROR_MESSAGE = "не удалось собрать текст уведомления: "


def parse_task_payload(raw: dict[str, Any]) -> TaskPayload:
    """Validate a ``notification:tasks`` payload (spec §3.1; §4.2 rev.5 — the
    task is ONE channel, ADR 014): ``task_id`` — a NON-EMPTY STRING (a
    UUID String(36): ``NotificationTask.id``, the AbstractModel PK — the shape
    scenarios and the re-enqueue cycle actually put on the seam; the
    original §4.2 int example was a sketch artifact, corrected by the
    #560 spec errata; ints/bools are brak), ``channel`` — a non-empty
    string (the ONE channel of this task), ``address`` — a non-empty
    string (frozen, never re-resolved), ``payload`` — a dict (the §4.1
    render data), ``template_body`` — a string (the frozen template the
    worker assembles the text from). ANY violation braks the whole task
    — the caller logs (identifiers and keys only, never the payload
    data) and acks the item away. Delivery-irrelevant ``template_id``/
    ``root_task_id``/``created_at`` are deliberately not
    checked; ``template_channel`` (the frozen template's ORIGIN, #485
    Task 4) is metadata too — a missing value means the universal
    spelling and never breaks. Returns the same dict untouched: the seam
    stays plain JSON (§4.2), no new schema objects (ADR 009).
    """
    task_id = raw.get("task_id")
    if not isinstance(task_id, str) or not task_id:
        raise InvalidTaskPayload(
            f"task_id must be a non-empty string (UUID String(36) NotificationTask.id),"
            f" got {type(task_id).__name__}"
        )
    channel = raw.get("channel")
    if not isinstance(channel, str) or not channel:
        raise InvalidTaskPayload(
            f"channel must be a non-empty string, got {type(channel).__name__}"
        )
    if not isinstance(raw.get("address"), str) or not raw.get("address"):
        raise InvalidTaskPayload(
            f"address must be a non-empty string, got {type(raw.get('address')).__name__}"
        )
    if not isinstance(raw.get("payload"), dict):
        raise InvalidTaskPayload(
            f"payload must be a dict, got {type(raw.get('payload')).__name__}"
        )
    if not isinstance(raw.get("template_body"), str):
        raise InvalidTaskPayload(
            "template_body must be a string,"
            f" got {type(raw.get('template_body')).__name__}"
        )
    if channel == "telegram":
        try:
            expected_random_id = telegram_random_id(task_id)
        except ValueError as exc:
            raise InvalidTaskPayload("telegram task_id must be a UUID") from exc
        if raw.get("telegram_random_id") != expected_random_id:
            raise InvalidTaskPayload("telegram random_id missing or mismatched")
    return raw


async def deliver_task(
    task: TaskPayload,
    channels: dict[str, Channel],
    queue: WorkerQueue,
    *,
    retries: int,
    sleep: Callable[[float], Awaitable[None]],
    stop: asyncio.Event,
    publish: Callable[[StatusEvent], Awaitable[None]],
) -> None:
    """The §3.4 delivery algorithm of one VALID task (brak payloads
    never get here — the delivery loop validates first).

    Rev.5 (ADR 014): the task is ONE channel, and the worker owns the
    text assembly (spec §5.2/§5.3):

    - the name missing from the priority instances → ``failed/
      unknown_channel`` (no assembly — the escape mode is the channel's
      to declare);
    - ``is_available()`` false → ``failed/unavailable`` — no attempt
      is burned (spec §3.5), no assembly either (nothing would
      transmit the text);
    - the text is assembled ONCE from the frozen ``payload`` +
      ``template_body``, the environment variant keyed by the channel's
      declared ``escape_mode`` — regardless of the template's origin
      (§5.3: a telegram task HTML-escapes values even from a universal
      template); assembly failure → ``RenderError`` → ONE ``failed/
      app_error`` («не удалось собрать текст уведомления: …», spec
      §5.4) and RETURN — a deterministic error, no transport retries;
      the dispatcher chain (part 4 Task 5) owns the next channel;

    then up to ``retries`` attempts of the single channel (every
    attempt sends the SAME assembled text, §5.2):

    - ``sending/attempt`` → ``send``; success → ``sent/delivered`` and
      RETURN;
    - ``ChannelAppError`` and ANY unclassified exception (a channel
      bug, §3.2: loud trace, the exception class in ``error``) close
      the channel as ``failed/app_error`` — never retried;
    - ``ChannelTransportError`` → ``failed/transport_error``; while the
      attempt budget lasts, sleep ``min(retry_after or 1s, 30s)`` and
      retry (the budget is checked BEFORE sleeping — the last failure
      buys no pause), otherwise the task ends ``failed/
      not_delivered``.

    ``sent_text`` rides the ``sending``/``sent`` stages (the §4.3 rev.5
    audit trail of the actually transmitted text); failure stages carry
    ``None``.

    Seams: ``publish`` — the §4.3 status seam (the production loop
    wraps ``queue.publish_status`` in ``to_thread``); a publication
    ``NotificationTransportError`` propagates — attempts do not continue
    status-less, the item keeps its delivery ticket (spec §3.1: ack
    happens in the loop only after the whole task succeeds).
    ``sleep`` — the clock seam (in production
    ``wait_for(stop.wait(), timeout=pause)`` so SIGTERM never waits
    out a pause's tail). ``queue`` — the caller's transport handle;
    the core itself never claims/acks — that is the delivery loop's
    ownership. Message bodies never reach the journal: identifiers and
    outcomes only.
    """
    task_id = task["task_id"]
    name = task["channel"]

    channel = channels.get(name)
    if channel is None:
        await publish(_status_event(
            task_id, "failed", name, "unknown_channel",
            certainty="definite_rejection", terminal=True,
        ))
        return

    try:
        available = await channel.is_available()
    except Exception as exc:
        # A channel bug in the probe — same rule as in send (§3.2):
        # loud trace, the exception class in ``error``, the channel
        # closes as an app error.
        logger.exception(
            "notification worker: is_available of channel %r raised — closing as app_error (task %s)",
            name,
            task_id,
        )
        await publish(
            _status_event(
                task_id, "failed", name, "app_error", error=type(exc).__name__,
                certainty="definite_rejection", terminal=True,
            )
        )
        return

    if not available:
        await publish(_status_event(
            task_id, "failed", name, "unavailable",
            certainty="definite_rejection", terminal=True,
        ))
        return

    # ONCE per task (spec §5.2): the environment variant is keyed by
    # the TASK'S channel escape mode (§5.3 — regardless of the
    # template's origin); the retries below send this same ``text``.
    try:
        text = assemble_text(
            task["template_body"], task["payload"], escape_mode=channel.escape_mode
        )
    except RenderError as exc:
        # Spec §5.4: deterministic assembly failure — one app_error,
        # no transport retries (retrying a bug is pointless).
        await publish(
            _status_event(
                task_id,
                "failed",
                name,
                "app_error",
                error=f"{ASSEMBLY_ERROR_MESSAGE}{exc}",
                certainty="definite_rejection",
                terminal=True,
            )
        )
        return

    for attempt in range(1, retries + 1):
        await publish(
            _status_event(task_id, "sending", name, "attempt", sent_text=text)
        )
        try:
            # The frozen template ORIGIN rides every send (spec §6.2 —
            # the channel keys its transport parse mode by it; §5.2 —
            # retries send the same text, hence the same origin). A
            # payload without the key (legacy in-flight) sends ``None``
            # — the plain/universal spelling, never a crash.
            result = await channel.send(
                task["address"], text, template_channel=task.get("template_channel"),
                operation_id=task_id,
            )
        except ChannelAppError as exc:
            await publish(
                _status_event(
                    task_id, "failed" if exc.certainty == "definite_rejection" else "uncertain",
                    name, "app_error", error=str(exc), certainty=exc.certainty,
                    terminal=True,
                )
            )
            return
        except ChannelTransportError as exc:
            await publish(
                _status_event(
                    task_id,
                    "uncertain" if exc.certainty == "ambiguous_after_send_started" else "failed",
                    name,
                    "transport_error",
                    error=str(exc),
                    certainty=exc.certainty,
                    terminal=attempt >= retries or not channel.supports_idempotent_retry,
                )
            )
            if attempt >= retries or (
                exc.certainty == "ambiguous_after_send_started"
                and not channel.supports_idempotent_retry
            ):
                return
            requested = exc.retry_after or TRANSPORT_RETRY_PAUSE_SECONDS
            pause = min(requested, RETRY_AFTER_CAP_SECONDS)
            if (
                exc.retry_after is not None
                and exc.retry_after > RETRY_AFTER_CAP_SECONDS
            ):
                logger.warning(
                    "notification worker: retry_after %.1fs capped to %.1fs (task %s, channel %s)",
                    exc.retry_after,
                    RETRY_AFTER_CAP_SECONDS,
                    task_id,
                    name,
                )
            await sleep(pause)
            continue
        except Exception as exc:
            # Unclassified = a channel bug, not a ChannelError
            # (§3.2): retrying a bug is pointless, losing the
            # observability is not — loud trace, app_error.
            logger.exception(
                "notification worker: unclassified exception from channel %r"
                " send — closing as app_error (task %s)",
                name,
                task_id,
            )
            await publish(
                _status_event(
                    task_id,
                    "uncertain",
                    name,
                    "app_error",
                    error=type(exc).__name__,
                    certainty="ambiguous_after_send_started",
                    terminal=True,
                )
            )
            return
        else:
            await publish(
                _status_event(
                    task_id, result.stage, name, result.stage,
                    sent_text=text, result=result, terminal=True,
                )
            )
            return


# ── the delivery loop (spec §3.1: periodic reclaim, ack after statuses) ─────


async def _sleep_through(stop: asyncio.Event, pause: float) -> None:
    """The production clock seam (§3.4): a retry pause is interrupted by
    the stop-event — SIGTERM never waits out a pause's tail."""
    with contextlib.suppress(asyncio.TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=pause)


async def _deliver_claimed_item(
    queue: WorkerQueue,
    channels: dict[str, Channel],
    stop: asyncio.Event,
    item: TaskPayload,
) -> None:
    """Validate → deliver → ack ONE claimed item — the shared body of
    the normal batch loop and the canary-pass targeted claim (#818
    spec §3.8). Brak: loud journal (task_id and keys, never the message
    text) + ack WITHOUT a status event. A valid task goes through the
    §3.4 core and is acked only AFTER the whole status publication
    (§3.1: a crash in between gives a rare delivery duplicate — both
    accepted, §4.4)."""
    try:
        task = parse_task_payload(item)
    except InvalidTaskPayload as exc:
        logger.error(
            "notification worker: brak task payload (task_id=%r, keys=%s): %s"
            " — acking without a status event",
            item.get("task_id"),
            sorted(str(key) for key in item),
            exc,
        )
        await asyncio.to_thread(queue.ack_task, item)
        return
    await deliver_task(
        task,
        channels,
        queue,
        retries=settings.NOTIFICATION_SEND_RETRIES,
        sleep=functools.partial(_sleep_through, stop),
        stop=stop,
        publish=lambda event: asyncio.to_thread(queue.publish_status, event),
    )
    await asyncio.to_thread(queue.ack_task, item)


async def _deliver_canary_pass(
    queue: WorkerQueue, channels: dict[str, Channel], stop: asyncio.Event
) -> None:
    """The canary pass through the PAUSED stop-crane (#818 spec §3.8).

    The canary (``python -m src.notification.canary``) must verify the
    delivery pipeline BEFORE the crane opens, so its ONE task goes
    through even on pause: the canary enqueues and points the control
    key ``notification:control:canary_pass`` at the new entry id (see
    ``redis_queue.CANARY_PASS_KEY`` for the whole seam). This helper —
    the worker half — reads the key and performs a TARGETED claim of
    EXACTLY that entry (``claim_canary_task``): the task delivers like
    any task, the gate keeps applying to everything else, and the
    ACCUMULATED BACKLOG IS NEVER RELEASED — no other record changes
    hands.

    A stale id (the entry already delivered before the pause, or
    garbage) claims nil and is harmless: the key is cleared. After a
    real targeted delivery the delivered record is disposed (``XDEL`` —
    one command = one task: the release-time claim never re-delivers
    it) and the key is cleared — the pass is single-shot, and the
    canary's own teardown clears it as well (an idempotent DEL). A
    transport failure propagates to the ``run_loop`` guard like any
    other queue call."""
    entry_id = await asyncio.to_thread(queue.read_canary_pass)
    if entry_id is None:
        return
    item = await asyncio.to_thread(queue.claim_canary_task, entry_id)
    if item is None:
        # A stale pointer — the entry already left delivery (claimed and
        # acked while the crane was open, or removed) or the key holds
        # garbage. Close the pass; nothing else is touched.
        await asyncio.to_thread(queue.clear_canary_pass)
        return
    await _deliver_claimed_item(queue, channels, stop, item)
    # The delivered record leaves the stream immediately (the ack above
    # already cleared any PEL membership) — the release never
    # re-delivers the canary task.
    await asyncio.to_thread(queue.dispose_canary_task, entry_id)
    # The pass has served its purpose — close it (the canary's own
    # teardown repeats the idempotent DEL).
    await asyncio.to_thread(queue.clear_canary_pass)


async def delivery_once(
    queue: WorkerQueue, channels: dict[str, Channel], stop: asyncio.Event
) -> None:
    """One delivery pass of the loop (spec §3.1): claim a non-blocking
    batch, deliver every task, then the PERIODIC hanging-task reclaim —
    an entry abandoned mid-flight (a crashed iteration, a transport
    outage) returns to delivery within minutes, not at the next restart.

    The STOP-CRANE gate (#818 spec §3.5) rides BEFORE the batch claim:
    the mirror read through the queue port says paused → the iteration
    claims NOTHING (the backlog accumulates in the stream), the journal
    stays quiet (one debug line — a pause may last days), and only the
    task claim is gated: the periodic reclaim and the read-only
    receipt-check phase keep running (the heartbeat is the independent
    ticker task, untouched). See ``redis_queue.SENDING_PAUSED_KEY`` for
    the whole seam.

    Per task: ``parse_task_payload`` — brak → loud journal (task_id and
    keys, never the message text) + ``ack_task`` WITHOUT a status event,
    the batch continues; a valid task goes through the §3.4 core and is
    acked only AFTER the whole status publication (§3.1: a crash in
    between gives a rare delivery duplicate — both accepted, §4.4).

    A ``NotificationTransportError`` anywhere here (gate read, claim,
    publish, ack, reclaim) propagates to the ``run_loop`` guard: the
    record keeps its delivery ticket — attempts never continue
    status-less (monitoring beats haste, §3.1); the periodic reclaim of
    a LATER iteration returns it.
    """
    if await asyncio.to_thread(queue.read_sending_paused):
        # Stop-crane (§3.5) via the dispatcher's Redis mirror of the DB
        # flag — the worker never reads the DB (ADR 009); a missing or
        # garbage mirror reads as PAUSED (fail-safe toward silence).
        # The API PATCH writes the DB only, so a freshly flipped flag
        # reaches THIS read within one dispatcher cycle (seconds — the
        # spec §3.5 «up to one iteration» window); meanwhile the mirror
        # honestly says paused. The gate is the task claim only — the
        # periodic reclaim below keeps the PEL hygiene even on pause.
        logger.debug(
            "notification worker: sending paused (stop-crane mirror)"
            " — batch claim skipped, backlog accumulates"
        )
        # The canary pass (#818 spec §3.8): the ONE through-going task
        # of the canary command — the targeted claim of exactly the
        # entry the pass key points at; the accumulated backlog is
        # never released, normal claiming stays skipped.
        await _deliver_canary_pass(queue, channels, stop)
    else:
        items = await asyncio.to_thread(queue.claim_tasks)
        for item in items:
            await _deliver_claimed_item(queue, channels, stop, item)
    await asyncio.to_thread(queue.reclaim_hanging_tasks)
    if settings.NOTIFICATION_READ_POLL_ENABLED:
        for item in await asyncio.to_thread(queue.claim_receipt_checks):
            try:
                validate_check(item)
                telegram = channels.get("telegram")
                if telegram is None:
                    raise ValueError("Telegram channel unavailable for receipt checks")
                await run_receipt_check(item, telegram, queue)
            except ValueError as exc:
                logger.warning("notification worker: invalid receipt check %r: %s", item.get("check_id"), exc)
            await asyncio.to_thread(queue.ack_receipt_check, item)
        await asyncio.to_thread(queue.reclaim_hanging_receipt_checks)


# ── process entry ───────────────────────────────────────────────────────────


async def main(
    queue: WorkerQueue | None = None, channels: dict[str, Channel] | None = None
) -> None:
    """``python -m src.notification.worker``. Disabled (``NOTIFICATION_ENABLED=false``,
    the default): log and return 0. Enabled: the startup checks of
    §3.1/§3.3 in order — parse and validate the channel priority (an
    unregistered name is a loud ``SystemExit(2)`` before the group is
    created), select the transport adapter (``connect_or_exit`` carries
    ``reclaim_min_idle_ms = NOTIFICATION_REENQUEUE_AFTER x 1000``), resolve
    the channel instances (injected — the test seam — or built from
    the priority THROUGH the send-limits mechanism: a ``ChannelLimiter``
    over the ``RedisCapStore`` wraps every registry-built channel,
    #485 Task 3 spec §4.4/§6.3), create the ``worker`` group and
    reclaim the hanging tasks, install the signal handlers, then run
    the delivery loop until SIGTERM/KeyboardInterrupt. An explicitly
    injected queue skips adapter selection entirely.
    """
    if not settings.NOTIFICATION_ENABLED:
        logger.info("notification worker: NOTIFICATION_ENABLED=false — exiting (the queue stays untouched)")
        return

    names = parse_channel_priority(settings.NOTIFICATION_CHANNEL_PRIORITY)
    validate_priority_channels(names)

    if queue is None:
        queue = connect_or_exit(
            settings.REDIS_URL.get_secret_value(),
            reclaim_min_idle_ms=settings.NOTIFICATION_REENQUEUE_AFTER * 1000,
        )

    stop = asyncio.Event()
    if channels is None:
        # Registry-built channels go through the send-limits mechanism
        # (#485 Task 3, spec §4.4/§6.3): the cap store rides the same
        # Redis the transport gate just validated; injected channels
        # (the test seam) are used as-is — a contour wraps its own.
        limiter = ChannelLimiter(
            RedisCapStore(settings.REDIS_URL.get_secret_value()),
            sleep=functools.partial(_sleep_through, stop),
        )
        channels = build_instances(names, limiter=limiter)

    await asyncio.to_thread(queue.ensure_worker_group)
    await asyncio.to_thread(queue.reclaim_hanging_tasks)
    if settings.NOTIFICATION_READ_POLL_ENABLED:
        await asyncio.to_thread(queue.reclaim_hanging_receipt_checks)
    install_signal_handlers(stop)
    logger.info("notification worker starting (channel priority: %s)", names)

    async def iteration() -> None:
        await delivery_once(queue, channels, stop)

    # Health wiring (#818 spec §3.3): the heartbeat ticker is an
    # INDEPENDENT background task — the worker's worst LEGAL iteration
    # (~4 min: the channel pause and retry pauses ride inside it) never
    # stale-dates the ``notification:heartbeat:worker`` key — sharing the
    # stop-event: a graceful SIGTERM ends it with the loop, a watchdog
    # breach ends it by the cancel below. The dedicated
    # ``heartbeat_client`` rides the streams-construction conventions; an
    # empty ``REDIS_URL`` (only the injected-queue test seam can produce
    # one — the enabled transport gate refuses an unconfigured URL)
    # leaves the process heartbeat-less the way the healthcheck treats
    # "not configured".
    beat_client: Redis | None = None
    beat_task: asyncio.Task[None] | None = None
    redis_url = settings.REDIS_URL.get_secret_value()
    if redis_url:
        beat_client = heartbeat_client(redis_url)
        beat_task = asyncio.create_task(
            heartbeat_ticker("worker", beat_client, stop=stop, log=logger),
            name="worker",
        )
    try:
        # the historical failure line keeps its «notification dispatcher»
        # family attribution (#580 Task 4 moved run_loop to
        # src/util/process.py with a parameterized prefix — behavior
        # identical for notification). One iteration is bounded by the
        # self-watchdog (#818 spec §3.3): an iteration still running after
        # ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS`` is cancelled and the
        # process terminates itself (the restart policy takes over) — the
        # breach raises ``SystemExit`` through ``run_loop``'s per-iteration
        # ``except Exception`` guard.
        await run_loop(
            "delivery",
            stop,
            settings.NOTIFICATION_POLL_INTERVAL,
            watchdog_iteration(
                iteration,
                watchdog_iteration_seconds=settings.NOTIFICATION_WATCHDOG_ITERATION_SECONDS,
                log=logger,
            ),
            log=logger,
            log_prefix="notification dispatcher",
        )
    finally:
        if beat_task is not None:
            beat_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await beat_task
        if beat_client is not None:
            # the caller owns the client's lifecycle (heartbeat_ticker
            # contract): close only AFTER the ticker has stopped.
            await asyncio.to_thread(beat_client.close)


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    # KeyboardInterrupt ONLY: the transport gate's SystemExit(2) (spec §3.1,
    # S5) must propagate — the process exit code IS the fail-fast contract.
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        logger.info("notification worker: interrupted — stopped")
