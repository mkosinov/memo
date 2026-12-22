"""The compose healthcheck of the heartbeat daemons (GH #818 spec §3.3).

``python -m src.util.healthcheck <name>`` — the ``test:`` command of the
relay/dispatcher/worker containers (interval 30 s, timeout 10 s, retries 3,
start_period 30 s). It reads the heartbeat key
``notification:heartbeat:<name>`` (naming and constants live in
:mod:`src.util.heartbeat` — the ticker of the checked process writes the
unix timestamp of the last beat with a 30 s TTL) and exits:

- ``0`` — the key exists and its value is fresh (the beat is within the
  TTL window) — the process is beating, the container stays healthy;
- ``1`` — unhealthy: key missing (the process never beat or the key
  expired), value stale (older than ``HEARTBEAT_TTL_SECONDS``), value
  malformed, ``REDIS_URL`` not configured, or Redis unreachable — a dead
  process stops beating and compose sees ``unhealthy``;
- ``2`` — bad invocation (not exactly one non-empty ``<name>`` argument).

The script runs on EVERY healthcheck probe of every daemon container —
it is deliberately dependency-light and quiet: one Redis ``GET`` through
:func:`src.util.heartbeat.heartbeat_client` (the streams construction
conventions: decoded responses, retries OFF — a quiet retry would delay
the honest verdict), nothing on stdout, and on failure exactly ONE
diagnostic line on stderr. The URL value and the raw exception text
never appear in the diagnostics (spec §3.3: the URL is an application
secret) — only the fact "not configured / unavailable".

The freshness verdict lives in :func:`check_heartbeat` as a plain
library function (client in, reason-or-None out): the dispatcher's
worker-health gate (spec §3.8) reads the SAME key and can reuse it
instead of re-deriving the freshness contract.
"""

from __future__ import annotations

import logging
import sys
import time
from typing import TYPE_CHECKING, Protocol

from src.core.config import settings
from src.util.heartbeat import HEARTBEAT_TTL_SECONDS, heartbeat_client, heartbeat_key

if TYPE_CHECKING:
    from collections.abc import Sequence

#: Module logger — the memo family convention; the CLI diagnostics below
#: go to stderr directly (a healthcheck probe has no log routing), the
#: logger only keeps a DEBUG trace for volumes that do configure logging.
logger = logging.getLogger("memo.util.healthcheck")

#: Exit code: the heartbeat key is alive and fresh — container healthy.
EXIT_HEALTHY = 0

#: Exit code: unhealthy — the key is missing/stale/malformed, the URL is
#: not configured, or Redis did not answer. Compose counts the retries
#: and flags the container ``unhealthy``; the deploy gate reads the flag.
EXIT_UNHEALTHY = 1

#: Exit code: bad invocation — the usage line went to stderr.
EXIT_USAGE = 2

#: The one-line usage printed on stderr for a bad invocation.
USAGE_LINE = "usage: python -m src.util.healthcheck <name>"


class HeartbeatReader(Protocol):
    """The ONE Redis operation the healthcheck needs — the structural
    seam of :func:`check_heartbeat`: the streams-convention
    :class:`redis.Redis` from :func:`src.util.heartbeat.heartbeat_client`
    satisfies it (the declared response type is the stub-surface
    ``str | bytes | None`` — ``decode_responses=True`` makes it a str at
    runtime), tests bring canned fakes (the ticker's
    ``HeartbeatClient`` pattern)."""

    def get(self, name: str) -> str | bytes | None: ...


def check_heartbeat(
    client: HeartbeatReader,
    name: str,
    *,
    now: float | None = None,
) -> str | None:
    """The freshness verdict over ONE heartbeat key — ``None`` when the
    process is healthy, otherwise a short human-readable reason:

    - the key is absent → the process never beat or its key already
      expired (the TTL erased it);
    - the value is not an int → the key was written by something other
      than the ticker — treat as unhealthy (fail-closed);
    - the value is older than ``HEARTBEAT_TTL_SECONDS`` → the last beat
      is outside the freshness window (a value slightly AHEAD of the
      local clock is still a live beat — same container, same clock;
      negative age stays fresh).

    Transport failures are never muted: the ``client.get`` call raises
    through — the caller distinguishes "Redis did not answer" (a
    distinct diagnostic and the SAME unhealthy verdict) from "the
    heartbeat says dead". ``now`` — the deterministic-time seam of the
    tests; production omits it."""
    raw = client.get(heartbeat_key(name))
    if raw is None:
        return "heartbeat key missing"
    try:
        beaten_at = int(raw)  # int() reads the decoded-str and raw-bytes shapes alike
    except ValueError:
        return "heartbeat value malformed"
    age = (time.time() if now is None else now) - beaten_at
    if age > HEARTBEAT_TTL_SECONDS:
        return f"heartbeat stale (age {age:.0f}s > ttl {HEARTBEAT_TTL_SECONDS}s)"
    return None


def _unhealthy(name: str, reason: str) -> int:
    """Report ONE unhealthy verdict: the single stderr diagnostic line
    (no URL, no exception text — only the fact) and the failure exit
    code."""
    logger.debug("healthcheck %s: unhealthy — %s", name, reason)
    print(f"healthcheck {name}: {reason}", file=sys.stderr)
    return EXIT_UNHEALTHY


def main(argv: Sequence[str] | None = None) -> int:
    """The healthcheck entry — ``python -m src.util.healthcheck <name>``.

    Exactly one non-empty positional ``<name>`` (``relay``/``dispatcher``/
    ``worker`` in compose) is accepted; anything else prints the usage
    line to stderr and exits ``EXIT_USAGE``. The URL comes from the
    settings singleton the way the daemon processes read it
    (``REDIS_URL.get_secret_value()``); an empty URL is the unhealthy
    "not configured" fact, not a crash. Any transport failure —
    including the client construction over a malformed URL — collapses
    into the single "redis unavailable" line: the healthcheck's whole
    output contract is the exit code plus one secret-free line."""
    args = sys.argv[1:] if argv is None else list(argv)
    if len(args) != 1 or not args[0].strip():
        print(USAGE_LINE, file=sys.stderr)
        return EXIT_USAGE
    name = args[0].strip()

    url = settings.REDIS_URL.get_secret_value()
    if not url:
        return _unhealthy(name, "redis url not configured")
    try:
        reason = check_heartbeat(heartbeat_client(url), name)
    except Exception:
        return _unhealthy(name, "redis unavailable")
    if reason is not None:
        return _unhealthy(name, reason)
    return EXIT_HEALTHY


if __name__ == "__main__":
    raise SystemExit(main())
