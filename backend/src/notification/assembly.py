r"""Notification text assembly — the WORKER-side, database-free half of the
render seam (#485 part 4, ADR 014; grows out of the part-1 render
module of #482 §3.5).

Deliberately NO database imports here: the worker process has no DB
(ADR 009) yet assembles the task text itself (rev.5, ADR 014) from the
FROZEN ``template_body`` + ``payload`` that ride the task payload
(§4.2). The dispatcher-side half — template LOOKUP from
``notification_templates`` — stays in :mod:`src.notification.render`.

Decisions pinned by the spec (§5.2/§5.3):

- ``SandboxedEnvironment`` — template authors cannot escape into Python
  (dunder access raises ``SecurityError``); ``undefined=StrictUndefined``
  — a missing payload key is an ASSEMBLY ERROR, not a silent blank. Both
  hold in EVERY environment variant.
- The environment VARIANT is keyed by the TASK'S CHANNEL escape mode
  (``EscapeMode``), never by the template's origin (§5.3: a telegram
  task escapes values in HTML even from a UNIVERSAL template):
  ``html`` — ``autoescape=True``, payload VALUES are HTML-escaped at
  substitution while the channel template's own markup stays active
  (markup belongs to the template, data stays data); ``none`` — plain
  text, ``autoescape=False`` (the mock, the universal preview).
- Markup control chars (``*``, ``_``, `` ` ``, ``[``, ``]`` and the
  backslash itself) are neutralized in payload STRING VALUES before
  substitution — never in the template's own markup: the author writes
  markup, data stays data. The backslash is in the set so a
  client-supplied ``\[`` cannot re-activate what escaping neutralized
  (``\\[`` would render as a literal ``\`` + ACTIVE link start).
  Client names arrive from a public form; unescaped they could break
  the message layout or inject links on behalf of the studio (panel
  finding). Preserved in BOTH variants (§5.2: «нейтрализация
  контрольных символов — сохраняются»).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Literal

import jinja2
from jinja2 import StrictUndefined, nodes
from jinja2.sandbox import ImmutableSandboxedEnvironment

from src.util.business_time import business_now

#: The escape mode a CHANNEL declares (spec §6.1) and the worker keys
#: the assembly environment by: ``html`` — payload values are
#: HTML-escaped at substitution (telegram); ``none`` — plain text (the
#: mock, universal templates sent without a channel parse mode, §5.3).
EscapeMode = Literal["none", "html"]


class RenderError(Exception):
    """Assembly/lookup failed — no template found, or template/sandbox
    failure.

    The single error type of the render boundary: the dispatcher (Task 9)
    routes it into the «render error → 3 attempts → processing_error»
    policy, the worker closes the channel attempt as an ``app_error``
    (spec §5.4) instead of inspecting Jinja internals.
    """


# Neutral-markup control chars neutralized in payload string values
# (spec §3.5). Deterministic scheme: backslash prefix — readable, and a
# plain-text channel just shows the bare character. The backslash IS in
# the set: str.translate replaces single chars, so ``\[`` becomes
# ``\\\[`` — both chars prefixed, no active escape/link sequence left.
_MARKUP_CONTROL_CHARS = "*_`\\[]"
_ESCAPE_TABLE = str.maketrans({char: "\\" + char for char in _MARKUP_CONTROL_CHARS})


def _neutralize_markup(value: Any) -> Any:
    """Walk the payload and escape markup control chars in STRING VALUES.

    Returns a NEW structure — the caller's payload dict (already stored
    in ``notification_tasks.payload``) is never mutated. Keys are left alone:
    they are the fixed §4.1 contract, not user data.
    """
    if isinstance(value, str):
        return value.translate(_ESCAPE_TABLE)
    if isinstance(value, dict):
        return {key: _neutralize_markup(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_neutralize_markup(item) for item in value]
    return value


def fmt_dt(value: str | datetime) -> str:
    """``fmt_dt`` filter — stored naive local time → ``%d.%m.%Y %H:%M``.

    Renders the stored value AS IS (spec §3.2: the same interpretation
    as the past/future predicate — no timezone conversion). Accepts the
    ISO string the snapshot carries, or a ``datetime`` for convenience.
    """
    dt = value if isinstance(value, datetime) else datetime.fromisoformat(value)
    return dt.strftime("%d.%m.%Y %H:%M")


def money(value: int | float) -> str:
    """``money`` filter — ``1000`` → ``1 000 ₽``.

    Thousands split by a NON-BREAKING space so channels never rewrap a
    number; a regular space separates the currency sign (spec §3.5).
    """
    return f"{value:,}".replace(",", "\u00a0") + " ₽"


def fmt_time(value: str | datetime) -> str:
    """``fmt_time`` filter — stored naive local time → ``%H:%M`` only
    (#854 решение 3: «17:00» out of ``activity.start``).

    Same value rules as ``fmt_dt``: an ISO string or a ``datetime``, no
    filter arguments; ``None`` or an unparseable string raises below and
    the assembly boundary turns it into a ``RenderError``.
    """
    dt = value if isinstance(value, datetime) else datetime.fromisoformat(value)
    return dt.strftime("%H:%M")


def _build_environment(*, autoescape: bool) -> ImmutableSandboxedEnvironment:
    """One sandbox environment variant: the SAME strict undefineds and
    filters everywhere; ``autoescape`` is the ONLY axis (spec §5.2 — a
    per-FORMAT variant, not a new sandbox)."""
    env = ImmutableSandboxedEnvironment(undefined=StrictUndefined, autoescape=autoescape)
    env.filters["fmt_dt"] = fmt_dt
    env.filters["money"] = money
    env.filters["fmt_time"] = fmt_time
    return env


# Module-level singletons: environments are stateless for from_string(),
# and the filter registration happens exactly once per variant.
_ENV_PLAIN = _build_environment(autoescape=False)
_ENV_HTML = _build_environment(autoescape=True)

# The #854 whitelist (spec §Белый список): ``service.tariffs`` is the
# service's price list (the For-iterator form below), ``location.payment``
# the payment text, ``activity.date_line`` the human date, ``seats`` the
# guests count.
_PATHS = {
    "event": {"type", "occurred_at", "record_id"},
    "client": {"id", "name", "phone"},
    "activity": {"start", "duration", "date_line"},
    "service": {"title", "tariffs"},
    "location": {"title", "address", "map_url", "payment"},
    "master": {"name"},
}
_SCALARS = {"total_price", "tariffs", "seats"}


def validate_template_body(body: str) -> None:
    """Accept only the small, fixed new_record template grammar."""
    try:
        tree = _ENV_PLAIN.parse(body)
    except jinja2.TemplateError as exc:
        raise RenderError("invalid notification template") from exc

    loop_count = 0

    def expression(node: nodes.Node, local: str | None) -> None:
        if isinstance(node, nodes.Name):
            if node.name not in _SCALARS:
                raise RenderError("invalid notification template")
            return
        if isinstance(node, nodes.Getattr):
            if node.attr.startswith("_"):
                raise RenderError("invalid notification template")
            root = node.node
            if not isinstance(root, nodes.Name):
                raise RenderError("invalid notification template")
            # Loop locals: both tariff lists share ONE element shape
            # (``{title, price, description}``) — ``description`` joined
            # beside ``title``/``price`` (the #889 session, owner request).
            if root.name == local and node.attr in {"title", "price", "description"}:
                return
            if node.attr in _PATHS.get(root.name, set()):
                return
            raise RenderError("invalid notification template")
        if isinstance(node, nodes.Filter):
            if (
                node.name not in {"fmt_dt", "money", "fmt_time"}
                or node.args
                or node.kwargs
                or node.dyn_args
                or node.dyn_kwargs
                or node.node is None
            ):
                raise RenderError("invalid notification template")
            expression(node.node, local)
            return
        raise RenderError("invalid notification template")

    def statements(items: list[nodes.Node], local: str | None) -> None:
        nonlocal loop_count
        for node in items:
            if isinstance(node, nodes.Output):
                for child in node.nodes:
                    if not isinstance(child, nodes.TemplateData):
                        expression(child, local)
            elif isinstance(node, nodes.If):
                test = node.test.node if isinstance(node.test, nodes.Not) else node.test
                if not isinstance(test, (nodes.Name, nodes.Getattr)):
                    raise RenderError("invalid notification template")
                expression(test, local)
                if node.elif_:
                    raise RenderError("invalid notification template")
                statements(node.body, local)
                statements(node.else_, local)
            elif isinstance(node, nodes.For):
                loop_count += 1
                # Iterator (spec #854 решение 4): the bare visit-tariffs
                # name ``tariffs`` OR the service price list path
                # ``service.tariffs`` — nothing else.
                iterator_ok = isinstance(node.iter, nodes.Name) and node.iter.name == "tariffs"
                if not iterator_ok and isinstance(node.iter, nodes.Getattr):
                    iterator_ok = (
                        not node.iter.attr.startswith("_")
                        and isinstance(node.iter.node, nodes.Name)
                        and node.iter.node.name == "service"
                        and node.iter.attr == "tariffs"
                    )
                if (
                    loop_count > 1
                    or local is not None
                    or not isinstance(node.target, nodes.Name)
                    or not iterator_ok
                    or node.test is not None
                    or node.recursive
                    or node.else_
                ):
                    raise RenderError("invalid notification template")
                if (
                    node.target.name in _PATHS
                    or node.target.name in _SCALARS
                    or node.target.name.startswith("_")
                ):
                    raise RenderError("invalid notification template")
                statements(node.body, node.target.name)
            else:
                raise RenderError("invalid notification template")

    statements(tree.body, None)


def preview_snapshot() -> dict[str, Any]:
    """Fresh preview sample, rebuilt on EVERY preview (#854 решение 9).

    The activity is «tomorrow 15:00» in business time and ``date_line``
    comes from the SAME ``_human_date_line`` helper the live snapshot
    uses — the preview always demonstrates the human-date mechanics
    (the «ЗАВТРА» prefix) instead of contradicting its own activity
    date, as the frozen constant did. New-sample fields per решение 9: ``seats``,
    ``service.tariffs``, ``location.payment``; the other fields carry the
    long-standing preview values. Both tariff samples carry ``description``
    (the #889 session's loop-local addition) so a preview shows the note text.

    The snapshot-side helpers are imported lazily: this module keeps its
    «NO database imports» seam for the worker, and only the dispatcher
    side (the admin preview endpoint) ever calls this function.
    """  # noqa: RUF002 -- the tomorrow-prefix sample is the spec'd Russian domain output
    # Local import: record_snapshots pulls the ORM models (producer side).
    from src.usecases.record_snapshots import _human_date_line, _utc_now_iso_z

    now = business_now()
    start = (now + timedelta(days=1)).replace(hour=15, minute=0, second=0, microsecond=0)
    return {
        "event": {"type": "new_record", "occurred_at": _utc_now_iso_z(), "record_id": "sample"},
        "client": {"id": "sample", "name": "Анна <тест>", "phone": "+79990000000"},
        "activity": {
            "start": start.isoformat(),
            "duration": 60,
            "date_line": _human_date_line(start, now),
        },
        "service": {
            "title": "Занятие",
            "tariffs": [
                {"title": "дети от 6 до 12 лет", "price": 1900, "description": "материалы включены"},
                {
                    "title": "взрослые и дети от 12 лет",
                    "price": 2300,
                    "description": "материалы не включены",
                },
            ],
        },
        "tariffs": [{"title": "Разовое", "price": 1500, "description": "одно занятие"}],
        "total_price": 1500,
        "seats": 1,
        "location": {
            "title": "Студия",
            "address": "Центр",
            "payment": "Оплата производится в студии наличными или картой.",
            "map_url": "https://example.test",
        },
        "master": {"name": "Иванова Мария"},
    }


def preview_template(body: str, channel: str | None) -> list[dict[str, str]]:
    """Render a FRESH sample snapshot in the modes used by live tasks."""
    validate_template_body(body)
    modes: list[EscapeMode] = ["html"] if channel == "telegram" else ["none", "html"]
    snapshot = preview_snapshot()
    samples = []
    for mode in modes:
        result = assemble_text(body, snapshot, escape_mode=mode)
        if len(result) > 16_384:
            raise RenderError("notification preview is too long")
        samples.append({"render_mode": mode, "rendered_text": result})
    return samples


def assemble_text(
    template_body: str,
    payload: dict[str, Any],
    *,
    escape_mode: EscapeMode = "none",
) -> str:
    """Assemble the task text from the FROZEN template body + render
    payload (rev.5, ADR 014) — the worker-side seam.

    The environment variant is keyed by the TASK'S CHANNEL escape mode
    (spec §5.3), regardless of the template's origin: ``html`` — every
    payload value is HTML-escaped at substitution while the template's
    own markup stays active; ``none`` (the default) — plain text.
    Strict undefineds and control-char neutralization hold in both.
    Any failure raises ``RenderError`` — the worker closes the channel
    attempt as an application error (no transport retries,
    deterministic failure).
    """
    if escape_mode == "html":
        env = _ENV_HTML
    elif escape_mode == "none":
        env = _ENV_PLAIN
    else:
        # A mode outside the §6.1 vocabulary is a CHANNEL programming
        # error — loud and immediate, never a silent plain-text
        # fallback (the Literal type makes it near-impossible to spell).
        raise ValueError(f"escape_mode must be 'none' or 'html', got {escape_mode!r}")
    data = _neutralize_markup(payload)
    try:
        return env.from_string(template_body).render(**data)
    except (jinja2.TemplateError, ValueError, TypeError) as exc:
        # UndefinedError (missing key), SecurityError (sandbox),
        # TemplateSyntaxError (broken authored body), plus ValueError /
        # TypeError — a filter blowing up on a bad VALUE (e.g. fmt_dt on
        # a non-ISO string, money on None). One boundary type.
        raise RenderError(f"notification text assembly failed: {exc}") from exc
