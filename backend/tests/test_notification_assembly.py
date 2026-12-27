"""#485 Task 2 (part 4 of the notify family #476; spec §5.2/§5.3, ADR
014) — worker-side text ASSEMBLY: the per-channel escape variant of the
part-1 sandbox.

``assemble_text`` gains the escape-mode dimension keyed by the TASK'S
CHANNEL (spec §5.3), never by the template's origin:

- ``escape_mode="html"`` (telegram): every payload VALUE is HTML-escaped
  at substitution (Jinja ``autoescape``) — a universal template
  (``channel IS NULL``, plain text) on a telegram task still escapes
  values (the §13 CROSS CASE), while the channel template's OWN markup
  (``<b>`` etc.) stays active: markup belongs to the template, data
  stays data;
- ``escape_mode="none"`` (the mock, the default): plain text — values
  go out verbatim;
- preserved from part 1 in BOTH variants: ``StrictUndefined`` (a
  missing payload key is an assembly error) and the neutralization of
  markup control chars in payload string values (spec §5.2: «строгие
  неопределённые, нейтрализация контрольных символов — сохраняются»).

GH #854 extends this file with the template-whitelist grammar tests
(validator + new paths), the ``fmt_time`` filter and the DYNAMIC
preview sample (the former ``PREVIEW_SNAPSHOT`` constant, now
``preview_snapshot()`` — the preview-parity checks moved here from
``tests/usecases/test_record_snapshots.py``).
"""

from datetime import datetime

import pytest

from src.notification import assembly
from src.notification.assembly import (
    RenderError,
    assemble_text,
    preview_snapshot,
    preview_template,
    validate_template_body,
)

pytestmark = pytest.mark.pure_unit

#: A §4.1-shaped payload slice — only the keys the test templates use.
_PAYLOAD = {
    "client": {"id": "c-1", "name": "Анна", "phone": "+79990000000"},
    "service": {"title": "Гончарный мастер-класс"},
    "total_price": 2500,
}

#: The #854 service price-list payload — the loop tests' shared shape.
#: ``description`` rides beside ``title``/``price`` (the #889 session's
#: loop-local addition; both tariff lists share ONE element shape).
_PRICE_LIST = {
    "service": {
        "title": "Гончарный мастер-класс",
        "tariffs": [
            {"title": "дети от 6 до 12 лет", "price": 1900, "description": "материалы включены"},
            {
                "title": "взрослые и дети от 12 лет",
                "price": 2300,
                "description": "материалы не включены",
            },
        ],
    },
}


# ── escape_mode="html" (a telegram task) ─────────────────────────────────────


class TestHtmlEscapeMode:
    def test_cross_case_universal_template_x_telegram_task(self) -> None:
        """Spec §13: a UNIVERSAL template (plain text, no channel
        markup) on a telegram task — the VALUE's ``<`` and ``&`` go out
        HTML-escaped: escaping is keyed by the task's channel, not by
        the template's origin (spec §5.3)."""
        body = "{{ client.name }}, вы записаны на «{{ service.title }}»"
        payload = {
            "client": {"id": "c-1", "name": "Анна", "phone": "+7999"},
            "service": {"title": "Керамика <начальный> & гончарное дело"},
        }

        text = assemble_text(body, payload, escape_mode="html")

        assert text == "Анна, вы записаны на «Керамика &lt;начальный&gt; &amp; гончарное дело»"

    def test_channel_template_markup_stays_active_values_escaped(self) -> None:
        """A CHANNEL template on its channel: the template's own HTML
        markup stays ACTIVE, the substituted values are escaped — «раз-
        метка принадлежит только шаблону канала, данные остаются
        данными» (spec §5.3)."""
        body = "<b>{{ service.title }}</b> — итог {{ total_price | money }}"

        text = assemble_text(body, _PAYLOAD, escape_mode="html")

        assert text == "<b>Гончарный мастер-класс</b> — итог 2\u00a0500 ₽"

    def test_channel_template_value_with_markup_chars_is_escaped(self) -> None:
        """The hostile-value case inside a channel template: a client
        name carrying ``<b>`` cannot inject markup on behalf of the
        studio."""
        body = "<b>{{ client.name }}</b>, здравствуйте!"

        text = assemble_text(body, {"client": {"name": "<b>Анна</b> & Co"}}, escape_mode="html")

        assert text == "<b>&lt;b&gt;Анна&lt;/b&gt; &amp; Co</b>, здравствуйте!"

    def test_template_literal_markup_is_not_double_escaped(self) -> None:
        """The template's OWN ``&`` (e.g. inside a literal entity or a
        URL) is author-controlled markup — the environment must not
        escape the TEMPLATE, only substituted values."""
        body = "Студия «Горы» — карта &amp; маршрут"

        text = assemble_text(body, _PAYLOAD, escape_mode="html")

        assert text == "Студия «Горы» — карта &amp; маршрут"


# ── escape_mode="none" (the mock; the default) ───────────────────────────────


class TestNoneEscapeMode:
    def test_plain_mode_passes_values_verbatim(self) -> None:
        """Plain text (the mock, universal previews): ``<``/``&`` are
        just characters — nothing to escape without a channel parse
        mode (spec §5.3: «универсальный шаблон — простой текст …
        отправляется без канального parse-режима»)."""
        body = "{{ client.name }} — {{ service.title }}"

        text = assemble_text(
            body, {"client": {"name": "А&B"}, "service": {"title": "<класс>"}}, escape_mode="none"
        )

        assert text == "А&B — <класс>"

    def test_default_mode_is_none(self) -> None:
        """The default keeps the part-1 call sites (render_event preview
        etc.) plain without spelling the keyword."""
        text = assemble_text("{{ service.title }}", _PAYLOAD)

        assert text == "Гончарный мастер-класс"


# ── part-1 behaviors preserved in BOTH variants (spec §5.2) ─────────────────


class TestPreservedSandboxBehaviors:
    def test_control_chars_neutralized_in_plain_mode(self) -> None:
        """Part-1 neutralization: ``*_[`` etc. are backslash-prefixed in
        payload STRING VALUES, the template's own ``*`` stays active."""
        body = "*{{ client.name }}*"

        text = assemble_text(body, {"client": {"name": "Анна*[x]"}}, escape_mode="none")

        assert text == "*Анна" + r"\*\[x\]" + "*"

    def test_control_chars_neutralized_in_html_mode(self) -> None:
        """Spec §5.2: the neutralization survives in the HTML variant —
        on top of it, not instead of it."""
        body = "*{{ client.name }}*"

        text = assemble_text(body, {"client": {"name": "Анна*[x]"}}, escape_mode="html")

        assert text == "*Анна" + r"\*\[x\]" + "*"

    def test_strict_undefined_in_plain_mode_is_render_error(self) -> None:
        with pytest.raises(RenderError):
            assemble_text("{{ missing.key }}", _PAYLOAD, escape_mode="none")

    def test_strict_undefined_in_html_mode_is_render_error(self) -> None:
        with pytest.raises(RenderError):
            assemble_text("{{ missing.key }}", _PAYLOAD, escape_mode="html")

    def test_payload_is_never_mutated_in_html_mode(self) -> None:
        """Escaping/neutralization work on a copy — the frozen task
        payload (already the source of retries) stays untouched."""
        payload = {"client": {"name": "Анна*[x]<b>"}}

        assemble_text("{{ client.name }}", payload, escape_mode="html")

        assert payload == {"client": {"name": "Анна*[x]<b>"}}


# ── the mode vocabulary is closed ────────────────────────────────────────────


class TestEscapeModeVocabulary:
    def test_unknown_mode_is_a_loud_value_error(self) -> None:
        """A channel declaring a mode outside ``none | html`` (spec
        §6.1) is a programming error — loud and immediate, never a
        silent fallback to plain text."""
        with pytest.raises(ValueError, match="escape_mode"):
            assemble_text("текст", _PAYLOAD, escape_mode="banana")


# ── #854: the extended template whitelist (spec решение 4) ───────────────────


class TestWhitelist854:
    """The grammar accepts EXACTLY the new paths — ``service.tariffs``
    (loop or path), ``location.payment``, ``activity.date_line``, the
    ``seats`` scalar, the ``fmt_time`` filter — and every old rejection
    still holds."""

    @pytest.mark.parametrize(
        "body",
        [
            "{{ activity.date_line }}",
            "{{ location.payment }}",
            "{{ seats }}",
            "{% if seats %}Гостей: {{ seats }}{% endif %}",
            "{% if service.tariffs %}Прайс-лист{% endif %}",
            "{% for t in tariffs %}{{ t.title }}{% endfor %}",
            "{% for t in service.tariffs %}{{ t.title }} = {{ t.price }}{% endfor %}",
            "{% for t in service.tariffs %}{{ t.title }} {{ t.description }}{% endfor %}",
            "{{ activity.start | fmt_time }}",
        ],
    )
    def test_new_paths_accepted(self, body: str) -> None:
        validate_template_body(body)

    @pytest.mark.parametrize(
        "body",
        [
            # filter arguments — still rejected, also for the new filter
            "{{ total_price | money(2) }}",
            "{{ activity.start | fmt_time('%H') }}",
            # elif — still rejected
            "{% if seats %}a{% elif total_price %}b{% endif %}",
            # a second loop / a nested loop — still rejected
            "{% for t in tariffs %}x{% endfor %}{% for t in service.tariffs %}y{% endfor %}",
            "{% for t in service.tariffs %}{% for x in tariffs %}y{% endfor %}{% endfor %}",
            # foreign roots and attributes
            "{{ studio.title }}",
            "{{ client.email }}",
            "{{ service.payments }}",
            "{{ seats.foo }}",
            # a loop-local outside the shared element shape
            "{% for t in tariffs %}{{ t.footage }}{% endfor %}",
            # loop iterator outside the two allowed forms
            "{% for t in location.tariffs %}x{% endfor %}",
            "{% for t in client.tariffs %}x{% endfor %}",
            "{% for t in service.payment %}x{% endfor %}",
            # loop target colliding with whitelist names
            "{% for seats in tariffs %}x{% endfor %}",
            "{% for service in tariffs %}x{% endfor %}",
            "{% for _t in tariffs %}x{% endfor %}",
        ],
    )
    def test_rejections_still_hold(self, body: str) -> None:
        with pytest.raises(RenderError):
            validate_template_body(body)


class TestServiceTariffsLoop854:
    """Spec §Белый список: the price-list loop over ``service.tariffs``
    and its falsy empty form."""

    def test_loop_renders_price_list_line_per_tariff(self) -> None:
        body = "{% for t in service.tariffs %}{{ t.title }} = {{ t.price }} руб/чел\n{% endfor %}"

        text = assemble_text(body, _PRICE_LIST)

        assert text == (
            "дети от 6 до 12 лет = 1900 руб/чел\nвзрослые и дети от 12 лет = 2300 руб/чел\n"
        )

    def test_empty_tariffs_render_no_lines(self) -> None:
        """Spec §Снапшот: no active tariffs → an empty list, the loop
        prints nothing."""
        body = "{% for t in service.tariffs %}{{ t.title }} = {{ t.price }}\n{% endfor %}"

        text = assemble_text(body, {"service": {"title": "МК", "tariffs": []}})

        assert text == ""

    def test_empty_tariffs_list_is_falsy_in_if(self) -> None:
        """Spec §Снапшот: the author may guard the price section with
        ``{% if service.tariffs %}`` — an empty list is falsy, the
        grammar allows the guard."""
        body = "{% if service.tariffs %}есть прайс{% else %}прайса нет{% endif %}"

        assert assemble_text(body, {"service": {"title": "МК", "tariffs": []}}) == "прайса нет"
        assert (
            assemble_text(
                body, {"service": {"title": "МК", "tariffs": [{"title": "T", "price": 1}]}}
            )
            == "есть прайс"
        )

    def test_loop_on_telegram_task_escapes_values_keeps_markup(self) -> None:
        body = "<ul>{% for t in service.tariffs %}<li>{{ t.title }} — {{ t.price }}</li>{% endfor %}</ul>"
        payload = {
            "service": {"title": "МК", "tariffs": [{"title": "<взрослые>", "price": 2300}]},
        }

        text = assemble_text(body, payload, escape_mode="html")

        assert text == "<ul><li>&lt;взрослые&gt; — 2300</li></ul>"


class TestTariffDescriptionLoop:
    """``t.description`` joined the loop locals (the #889 session, owner
    request): the per-tariff note renders from BOTH list forms — the
    service price list and the per-guest visit ``tariffs`` (one shared
    element shape)."""

    def test_price_list_loop_renders_description(self) -> None:
        body = "{% for t in service.tariffs %}{{ t.title }} — {{ t.description }}\n{% endfor %}"

        text = assemble_text(body, _PRICE_LIST)

        assert text == (
            "дети от 6 до 12 лет — материалы включены\n"
            "взрослые и дети от 12 лет — материалы не включены\n"
        )

    def test_visit_tariffs_loop_renders_description(self) -> None:
        body = "{% for t in tariffs %}{{ t.title }} — {{ t.description }}\n{% endfor %}"
        payload = {
            "tariffs": [{"title": "Разовое", "price": 1500, "description": "одно занятие"}],
        }

        assert assemble_text(body, payload) == "Разовое — одно занятие\n"


class TestFmtTime854:
    """Spec #854 решение 3: «17:00» out of ``activity.start`` — no
    arguments, the same value rules (and failure mode) as ``fmt_dt``."""

    def test_renders_clock_time_from_iso_string(self) -> None:
        payload = {"activity": {"start": "2026-12-26T15:00:00"}}

        assert assemble_text("{{ activity.start | fmt_time }}", payload) == "15:00"

    def test_renders_clock_time_from_datetime_value(self) -> None:
        payload = {"activity": {"start": datetime(2026, 12, 26, 9, 30)}}

        assert assemble_text("{{ activity.start | fmt_time }}", payload) == "09:30"

    @pytest.mark.parametrize("start", [None, "завтра в 15", "2026-12-99T99:00"])
    def test_bad_value_is_assembly_error(self, start: object) -> None:
        with pytest.raises(RenderError):
            assemble_text("{{ activity.start | fmt_time }}", {"activity": {"start": start}})


class TestMissingObjects854:
    """Spec §Снапшот: a None ROOT object makes the nested path an
    assembly error — the same policy as ``service.title`` today; an
    empty VALUE (``payment = None``) is a falsy, not an error, so the
    ``{% if %}``-guarded line prints nothing (and never the literal
    «None»)."""

    def test_location_none_payment_is_render_error(self) -> None:
        with pytest.raises(RenderError):
            assemble_text("{{ location.payment }}", {"location": None})

    def test_service_none_tariffs_loop_is_render_error(self) -> None:
        body = "{% for t in service.tariffs %}{{ t.title }}{% endfor %}"

        with pytest.raises(RenderError):
            assemble_text(body, {"service": None})

    def test_empty_payment_guarded_by_if_prints_nothing(self) -> None:
        payload = {"location": {"title": "Студия", "payment": None}}
        body = "{% if location.payment %}<b>Оплата:</b> {{ location.payment }}{% endif %}"

        assert assemble_text(body, payload) == ""


class TestPreviewSnapshot854:
    """Spec #854 решение 9: the preview sample is a FUNCTION — rebuilt on
    every preview, «завтра 15:00» in business time, ``date_line`` from
    the SAME ``_human_date_line`` helper as the live snapshot (so the
    preview shows «ЗАВТРА, …»), the new variables present. The
    preview-parity checks that used to live next to the snapshot are
    here now."""

    NOW = datetime(2026, 12, 25, 12, 0)  # Friday → tomorrow is Saturday the 26th

    def _fix_business_now(self, monkeypatch: pytest.MonkeyPatch, now: datetime) -> None:
        monkeypatch.setattr(assembly, "business_now", lambda: now)

    def test_start_is_tomorrow_15_and_date_line_says_zavtra(self, monkeypatch) -> None:
        self._fix_business_now(monkeypatch, self.NOW)

        snapshot = preview_snapshot()

        assert snapshot["activity"]["start"] == "2026-12-26T15:00:00"
        assert snapshot["activity"]["date_line"] == "ЗАВТРА, Суббота, 26 декабря"

    def test_built_fresh_on_every_call(self, monkeypatch) -> None:
        """Each preview gets its own sample: a moved business clock moves
        the date line, and mutating one sample never leaks into the
        next."""
        self._fix_business_now(monkeypatch, self.NOW)
        first = preview_snapshot()
        self._fix_business_now(monkeypatch, datetime(2026, 12, 26, 12, 0))

        second = preview_snapshot()

        assert first is not second
        assert first["activity"]["date_line"] == "ЗАВТРА, Суббота, 26 декабря"
        assert second["activity"]["date_line"] == "ЗАВТРА, Воскресенье, 27 декабря"

    def test_sample_carries_the_new_variables(self, monkeypatch) -> None:
        self._fix_business_now(monkeypatch, self.NOW)

        snapshot = preview_snapshot()

        assert snapshot["seats"] == 1
        assert snapshot["service"]["tariffs"] == [
            {"title": "дети от 6 до 12 лет", "price": 1900, "description": "материалы включены"},
            {
                "title": "взрослые и дети от 12 лет",
                "price": 2300,
                "description": "материалы не включены",
            },
        ]
        assert snapshot["tariffs"] == [
            {"title": "Разовое", "price": 1500, "description": "одно занятие"},
        ]
        assert snapshot["location"]["payment"] == (
            "Оплата производится в студии наличными или картой."
        )

    def test_full_spec_template_preview_parity(self, monkeypatch) -> None:
        """The SPEC's target template renders through ``preview_template``
        with every new variable: the «ЗАВТРА» date line, the clock-only
        time, the guests count, the price list line per tariff and the
        payment line — in the telegram (html) mode. Existing variables
        keep working in both modes (covered in
        test_notification_592_templates)."""
        self._fix_business_now(monkeypatch, self.NOW)
        body = (
            "{{ client.name }}, благодарим!\n"
            "<b>Дата:</b> {{ activity.date_line }}\n"
            "<b>Время:</b> {{ activity.start | fmt_time }}\n"
            "<b>Мастер-класс:</b> {{ service.title }}\n"
            "<b>Число гостей:</b> {{ seats }}\n"
            "{% for t in service.tariffs %}{{ t.title }} = {{ t.price }} руб/чел\n{% endfor %}"
            "{% if location.payment %}<b>Оплата:</b> {{ location.payment }}{% endif %}"
        )

        samples = preview_template(body, "telegram")

        assert [sample["render_mode"] for sample in samples] == ["html"]
        text = samples[0]["rendered_text"]
        assert "<b>Дата:</b> ЗАВТРА, Суббота, 26 декабря" in text
        assert "<b>Время:</b> 15:00" in text
        assert "<b>Число гостей:</b> 1" in text
        assert "дети от 6 до 12 лет = 1900 руб/чел" in text
        assert "взрослые и дети от 12 лет = 2300 руб/чел" in text
        assert "<b>Оплата:</b> Оплата производится в студии наличными или картой." in text
