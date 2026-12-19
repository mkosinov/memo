"""The channel protocol and its failure taxonomy (GH #484 part 3, spec
§3.2; family #476 §3.5; ADR 011; rev.5 of #485 — spec §6.1, ADR 014).

A channel is the ASYNC seam between the worker and a messenger
transport: the worker process is asyncio-native and the pilot channel of
part 4 (Telethon/MTProto) is async-native — a sync seam would force an
async→sync bridge, rejected for the transport by ADR 013 for the same
reason.

Text assembly is WORKER ownership (ADR 014): the channel DECLARES its
escape mode (``EscapeMode`` — ``none | html``) and the worker assembles
the task text keyed by it BEFORE the send; ``send`` receives the
ASSEMBLED text and hands it to the transport verbatim. The old «the
channel converts the neutral markup» clause is retired with the neutral
markup itself — a channel's template is written directly in the
channel's format, values are escaped at substitution per channel format
(spec §5.3): markup belongs to the template, data stays data.

Failure taxonomy (spec §3.2): the worker counts retries, the channel
classifies the failure — it is the only one that knows the transport.
An unclassified exception escaping ``send``/``is_available`` (a channel
bug, NOT a ``ChannelError``) is handled by the worker as an application
error: loud trace + the channel closes without retries (spec §3.2).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, Protocol, runtime_checkable

if TYPE_CHECKING:
    from datetime import datetime

    from src.notification.assembly import EscapeMode


class ChannelError(Exception):
    """Base of channel-delivery failures (part 3 #484, spec §3.2)."""

    category: Literal["app", "transport"]
    certainty: Literal["definite_rejection", "ambiguous_after_send_started"]


class ChannelAppError(ChannelError):
    """Application-level failure (bad address, refused, blocked — the
    4xx analogue): NOT retried when definitely rejected."""

    category = "app"

    def __init__(
        self, message: str, *,
        certainty: Literal["definite_rejection", "ambiguous_after_send_started"] = "definite_rejection",
    ) -> None:
        super().__init__(message)
        self.certainty = certainty


class ChannelTransportError(ChannelError):
    """Transport failure (disconnect/timeout/5xx/429): retried up to
    NOTIFICATION_SEND_RETRIES. ``retry_after`` — seconds from Retry-After."""

    category = "transport"

    def __init__(
        self, message: str, retry_after: float | None = None, *,
        certainty: Literal["definite_rejection", "ambiguous_after_send_started"] = "ambiguous_after_send_started",
    ) -> None:
        super().__init__(message)
        self.retry_after = retry_after
        self.certainty = certainty


@dataclass(frozen=True)
class ProviderReference:
    """Opaque identity for a proved operation or external message."""

    account: str
    peer: str
    message_id: str | None = None
    operation_ref: str | None = None
    peer_access_hash: str | None = None


@dataclass(frozen=True)
class SendResult:
    stage: Literal["submitted", "sent"]
    observed_at: datetime
    provider_reference: ProviderReference
    accounting_deferred: bool = False

    def __post_init__(self) -> None:
        ref = self.provider_reference
        if self.stage == "sent" and not ref.message_id:
            raise ValueError("sent requires a provider message ID")
        if self.stage == "submitted" and not ref.operation_ref:
            raise ValueError("submitted requires a provider operation reference")


@dataclass(frozen=True)
class ChannelLimits:
    """The DECLARATIVE limit settings of a channel (spec §4.4/§6.3, rev.5
    of #485): «каналы в реестре декларируют свои параметры лимитов
    (потолок, пауза, адрес служебных сообщений)».

    Declaration only — the MECHANISM (Redis counter
    ``notification:{channel}:cap:<ГГГГММДД>`` with the 48 h EXPIRE, the send
    pause between sequential sends, the one-per-window admin message on
    first exhaustion) is Task 3's registry machinery reading these
    fields; nothing here counts, sleeps, or sends:

    - ``daily_cap`` — the per-day send ceiling; an exhausted window
      fails the attempt as an ``app_error`` («суточный лимит
      исчерпан»);
    - ``send_pause_seconds`` — the async hold between sequential sends
      of the channel in the worker process (Telegram: 30 s);
    - ``admin_address`` — where the one-per-window service message
      goes via the SAME channel; ``None`` — no service message (the
      reason stays in the journal);
    - ``display_name`` — the channel's HUMAN name for the §6.3
      service-message sentence («Суточный лимит Telegram исчерпан, …»
      — spec §6.3 fixes the sentence with the display name, never the
      raw registry key); ``None`` — the mechanism falls back to the
      capitalized key (``telegram`` → ``Telegram``), so every channel
      gets a human name by default (Telegram of part 4 Task 4
      declares «Telegram» explicitly).
    """

    daily_cap: int
    send_pause_seconds: float
    admin_address: str | None = None
    display_name: str | None = None


@runtime_checkable
class Channel(Protocol):
    """The delivery seam (family §3.5, ADR 011; rev.5 — spec §6.1, ADR
    014): ``name`` — the registry key and the payload channel record
    value; ``escape_mode`` — the DECLARED escape mode the worker keys
    the text assembly by (``none`` — plain text, ``html`` — payload
    values HTML-escaped at substitution); ``limits`` — the DECLARED
    limit settings of the channel (spec §4.4/§6.3: ceiling, send pause,
    service-message address) read by the limits mechanism
    (``channels/limits.py`` — #485 Task 3), never enforced by the
    channel itself; ``is_available`` — the cheap "setting filled AND
    transport answers" probe (no attempt is burned on an unavailable
    channel); ``send`` — deliver the text ASSEMBLED BY THE WORKER (no
    channel-side markup conversion — the neutral markup is retired);
    returning without an exception = delivered.

    ``send`` carries the frozen template ORIGIN (``template_channel``,
    #485 Task 4, spec §6.2/§5.3): the frozen template row's channel
    value — ``None`` = a UNIVERSAL template (plain text — the channel
    sends WITHOUT its transport parse mode), a channel name = a
    template written in that channel's format (the channel may apply
    its parse mode, e.g. Telegram HTML). The default ``None`` keeps
    every origin-agnostic send (the §6.3 admin service message, the
    mock) plain — markup belongs to the channel template alone.
    """

    name: str
    escape_mode: EscapeMode
    limits: ChannelLimits
    supported_receipts: frozenset[str]
    supports_idempotent_retry: bool

    async def is_available(self) -> bool: ...

    async def send(
        self, address: str, text: str, *, template_channel: str | None = None,
        operation_id: str,
    ) -> SendResult: ...
