"""Unit tests: the audit accumulator — actor contextvar, mark/serialize/mask, ownership token.

Pure unit tests (no DB): every function of ``src.events.audit`` except the
``@transactional`` insertion, which lives in the integration test module
(``test_audit_log_transactional.py``).
"""

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from src.events import audit


@pytest.fixture
def actor_ctx():
    """Open an actor contextvar; return the reset function."""
    token = audit.set_actor(user_id="u-1", roles=["admin"])
    yield
    audit.reset_actor(token)


@pytest.fixture
def audit_ctx():
    """Open a fresh accumulator owned by the test; return the reset function."""
    token = audit.open_audit()
    yield
    audit.reset_audit(token)


class TestActorContextvar:
    def test_actor_none_by_default(self) -> None:
        assert audit.current_actor() is None

    def test_set_and_reset(self) -> None:
        token = audit.set_actor(user_id="u-1", roles=["master"])
        assert audit.current_actor() == audit.AuditActor(user_id="u-1", roles=("master",))
        audit.reset_actor(token)
        assert audit.current_actor() is None


class TestMarkAudit:
    def test_mark_outside_accumulator_is_noop(self) -> None:
        """mark_audit with no open accumulator — silent no-op (debug log)."""
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="Иванов Иван", changes={"name": ["a", "b"]})
        assert audit.pending_rows() is None

    def test_mark_opens_pending_rows(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="Иванов Иван", changes={"name": ["a", "b"]})
        rows = audit.pending_rows()
        assert rows is not None and len(rows) == 1
        assert rows[0]["entity"] == "clients"
        assert rows[0]["action"] == "update"
        assert rows[0]["entity_id"] == "c-1"
        assert rows[0]["entity_label"] == "Иванов Иван"
        assert rows[0]["changes"] == {"name": ["a", "b"]}

    def test_nested_accumulator_open_discards_pending(self) -> None:
        """open_audit returns None when an accumulator is already open (nested wrapper)."""
        token = audit.open_audit()
        try:
            assert audit.open_audit() is None  # inner wrapper: NOT the owner
            assert audit.pending_rows() is not None
        finally:
            audit.reset_audit(token)
        assert audit.pending_rows() is None

    def test_reset_audit_with_none_token_is_noop(self) -> None:
        audit.reset_audit(None)


class TestSerialization:
    def test_date_to_iso(self, audit_ctx) -> None:
        audit.mark_audit(entity="activities", action="update", entity_id="a-1",
                         entity_label="L", changes={"start": [datetime(2026, 9, 20, 12, 0, tzinfo=UTC), "2026-09-20T15:00:00+03:00"]})
        row = audit.pending_rows()[0]
        assert row["changes"]["start"] == ["2026-09-20T12:00:00+00:00", "2026-09-20T15:00:00+03:00"]

    def test_decimal_to_str(self, audit_ctx) -> None:
        audit.mark_audit(entity="tariffs", action="update", entity_id="t-1",
                         entity_label="L", changes={"price": [Decimal("3500.00"), Decimal("4000.00")]})
        assert audit.pending_rows()[0]["changes"]["price"] == ["3500.00", "4000.00"]

    def test_enum_to_value(self, audit_ctx) -> None:
        from src.models.enums import UserRole
        audit.mark_audit(entity="users", action="update", entity_id="u-1",
                         entity_label="L", changes={"role": [UserRole.MASTER, UserRole.ADMIN]})
        assert audit.pending_rows()[0]["changes"]["role"] == ["master", "admin"]

    def test_none_passthrough(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="L", changes={"tariff_id": ["t-1", None]})
        assert audit.pending_rows()[0]["changes"]["tariff_id"] == ["t-1", None]

    def test_bool_and_int_passthrough(self, audit_ctx) -> None:
        audit.mark_audit(entity="tags", action="update", entity_id="t-1",
                         entity_label="L", changes={"is_active": [True, False], "sort_order": [1, 2]})
        assert audit.pending_rows()[0]["changes"] == {"is_active": [True, False], "sort_order": [1, 2]}


class TestMasking:
    def test_phone_masked(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="L", changes={"phone": ["+7 909 123-45-67", "+7 909 123-45-68"]})
        ch = audit.pending_rows()[0]["changes"]
        assert ch["phone"][0] == "+• ••• •••-45-67"
        assert ch["phone"][1] == "+• ••• •••-45-68"

    def test_phone_digits_masked(self, audit_ctx) -> None:
        audit.mark_audit(entity="visitors", action="update", entity_id="v-1",
                         entity_label="L", changes={"phone_digits": ["79091234567", "79091234568"]})
        assert audit.pending_rows()[0]["changes"]["phone_digits"] == ["•••••••4567", "•••••••4568"]

    def test_email_masked(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="L", changes={"email": ["ivan@example.com", None]})
        assert audit.pending_rows()[0]["changes"]["email"] == ["i***@e***.com", None]


class TestFreeTextExclusion:
    def test_free_text_fields_dropped(self, audit_ctx) -> None:
        audit.mark_audit(entity="records", action="update", entity_id="r-1",
                         entity_label="L",
                         changes={"comment": ["старый", "новый"], "note": ["a", "b"],
                                  "description": ["a", "b"], "record_info": ["a", "b"],
                                  "name": ["Анна", "Ольга"]})
        ch = audit.pending_rows()[0]["changes"]
        assert set(ch.keys()) == {"name"}

    def test_phone_like_suffix_still_masked(self, audit_ctx) -> None:
        """`phone` substring matching must not be fooled by non-phone keys — exact/suffix key match only."""
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="L", changes={"phone": ["+79990000001", "+79990000002"]})
        assert audit.pending_rows()[0]["changes"]["phone"] == ["+•••••••0001", "+•••••••0002"]


class TestCeilings:
    def test_label_truncated_to_255(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="x" * 300, changes=None)
        assert len(audit.pending_rows()[0]["entity_label"]) == 255

    def test_long_scalar_truncated_with_suffix(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="L", changes={"name": ["a" * 600, "b" * 600]})
        ch = audit.pending_rows()[0]["changes"]
        assert ch["name"][0] == "a" * 499 + "…"
        assert len(ch["name"][1]) == 500

    def test_list_of_ids_unchanged(self, audit_ctx) -> None:
        ids = [f"tag-{i}" for i in range(3)]
        audit.mark_audit(entity="visitors", action="update", entity_id="v-1",
                         entity_label="L", changes={"tag_ids": [None, ids]})
        assert audit.pending_rows()[0]["changes"]["tag_ids"] == [None, ids]


class TestEntitySignatures:
    """The per-entity signature dictionary (spec §5.1/§12): title + key fields."""

    def test_dictionary_covers_exactly_the_canonical_entities(self) -> None:
        """Every canonical #239 entity name has a signature — and nothing else."""
        from src.events.entities import MODEL_ENTITY

        assert set(audit.ENTITY_SIGNATURES) == set(MODEL_ENTITY.values())

    def test_every_signature_within_field_budget(self) -> None:
        """§5.1: title + carrying fields; no free-text in label/snapshot."""
        for entity, sig in audit.ENTITY_SIGNATURES.items():
            assert sig.title, f"{entity}: empty title"
            assert 0 < len(sig.title) <= 32, f"{entity}: title not String(32)-safe"
            assert len(sig.label_fields) <= 4, f"{entity}: label_fields budget"
            assert 1 <= len(sig.snapshot_fields) <= 4, f"{entity}: snapshot_fields budget"
            for field in (*sig.label_fields, *sig.snapshot_fields):
                assert field not in audit.FREE_TEXT_FIELDS, f"{entity}.{field}"

    def test_snapshot_fields_helper(self) -> None:
        # #850 Task 4 → #913: the snapshot carries the payment-method link
        # (method stays as the compatibility-bridge record); 4 of the
        # 4-field budget.
        assert audit.entity_snapshot_fields("payments") == \
            ("record_id", "amount", "method", "payment_method_id")
        assert audit.entity_snapshot_fields("nonexistent") == ()

    def test_payments_label_reads_payment_method_name(self) -> None:
        """#850 Task 5 → #913: the label reads the payment METHOD NAME —
        an adapter property the changes dict can never carry, so the
        signature opts into the live-row fallback."""
        sig = audit.ENTITY_SIGNATURES["payments"]
        assert sig.label_fields == ("amount", "payment_method_name")
        assert sig.label_from_row is True

    def test_masters_snapshot_carries_specialty_title_with_ids(self) -> None:
        """GH #599 Task 5 (spec §4.6): the masters snapshot carries the
        linked direction TITLES together with ``specialty_ids`` — the id
        rides NEXT to the string, so a dictionary rename never rewrites
        the historical meaning of a journaled row. The attrs are fed by
        the master-section writer (``MasterService.upsert_extension``);
        on rows it never touched the getattr walk stays inert (None →
        skipped, no dead-attribute reads, no lazy loads)."""
        sig = audit.ENTITY_SIGNATURES["masters"]
        assert sig.label_fields == ("specialty",)
        assert audit.entity_snapshot_fields("masters") == (
            "staff_id", "specialty", "specialty_ids", "color",
        )

    def test_titles_are_russian_headers(self) -> None:
        assert audit.ENTITY_SIGNATURES["clients"].title == "Клиент"
        assert audit.ENTITY_SIGNATURES["payments"].title == "Платёж"
        assert audit.ENTITY_SIGNATURES["activities"].title == "Занятие"


class TestDerivedLabels:
    """mark_audit without an explicit entity_label derives it from the dictionary."""

    def test_client_name_from_changes_after_value(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         changes={"name": ["Старое Имя", "Иванов Иван"]})
        assert audit.pending_rows()[0]["entity_label"] == "Иванов Иван"

    def test_staff_name_parts_joined_with_space(self, audit_ctx) -> None:
        audit.mark_audit(entity="staff", action="create", entity_id="s-1",
                         changes={"first_name": ["", "Иван"], "last_name": ["", "Иванов"]})
        assert audit.pending_rows()[0]["entity_label"] == "Иванов Иван"

    def test_thing_title_with_extra_field(self, audit_ctx) -> None:
        """GH #599 R2: the services label is the title alone — a
        ``specialty_id`` pair in the changes is journaled, not labeled
        (the display title lives in the dictionary)."""
        audit.mark_audit(entity="services", action="create", entity_id="s-1",
                         changes={"title": [None, "Стрижка мужская"],
                                  "specialty_id": [None, "3f2a..."]})
        assert audit.pending_rows()[0]["entity_label"] == "Стрижка мужская"

    def test_unnamed_entity_prefixes_title(self, audit_ctx) -> None:
        audit.mark_audit(entity="payments", action="create", entity_id="p-1",
                         changes={"amount": [None, 3500],
                                  "payment_method_name": [None, "Карта"]})
        assert audit.pending_rows()[0]["entity_label"] == "Платёж 3500, Карта"

    def test_payment_without_method_drops_suffix(self, audit_ctx) -> None:
        """A legacy payment (no payment method) shows the old text WITHOUT
        the method part — the None label field is skipped cleanly."""
        audit.mark_audit(entity="payments", action="create", entity_id="p-2",
                         changes={"amount": [None, 3500]})
        assert audit.pending_rows()[0]["entity_label"] == "Платёж 3500"

    def test_delete_pair_prefers_before_value(self, audit_ctx) -> None:
        audit.mark_audit(entity="payments", action="delete", entity_id="p-1",
                         changes={"amount": [3500, None],
                                  "payment_method_name": ["Карта", None]})
        assert audit.pending_rows()[0]["entity_label"] == "Платёж 3500, Карта"

    def test_phone_masked_in_derived_label(self, audit_ctx) -> None:
        audit.mark_audit(entity="users", action="update", entity_id="u-1",
                         changes={"phone": ["+7 909 123-45-67", "+7 909 123-45-68"]})
        assert audit.pending_rows()[0]["entity_label"] == \
            "Пользователь +• ••• •••-45-68"

    def test_known_entity_without_values_falls_back_to_title(self, audit_ctx) -> None:
        audit.mark_audit(entity="user_settings", action="update", entity_id="us-1",
                         changes={"theme": ["light", "dark"]})
        assert audit.pending_rows()[0]["entity_label"] == "Настройки"

    def test_unknown_entity_falls_back_to_raw_name(self, audit_ctx) -> None:
        audit.mark_audit(entity="strange_thing", action="update", entity_id="x-1",
                         changes={"foo": ["a", "b"]})
        assert audit.pending_rows()[0]["entity_label"] == "strange_thing"

    def test_derived_label_clipped_to_255(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         changes={"name": [None, "д" * 300]})
        assert len(audit.pending_rows()[0]["entity_label"]) == 255

    def test_explicit_label_wins_over_derivation(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="update", entity_id="c-1",
                         entity_label="Явная подпись",
                         changes={"name": [None, "Иванов Иван"]})
        assert audit.pending_rows()[0]["entity_label"] == "Явная подпись"

    def test_no_changes_no_label_uses_fallbacks(self, audit_ctx) -> None:
        audit.mark_audit(entity="tags", action="delete", entity_id="t-1", changes=None)
        assert audit.pending_rows()[0]["entity_label"] == "Тег"
        audit.mark_audit(entity="strange_thing", action="delete", entity_id="x-1",
                         changes=None)
        assert audit.pending_rows()[1]["entity_label"] == "strange_thing"

    def test_derive_entity_label_renders_dates_and_enums(self) -> None:
        from datetime import datetime
        from zoneinfo import ZoneInfo

        label = audit.derive_entity_label(
            "activities",
            {"start": datetime(2026, 9, 20, 12, 0, tzinfo=ZoneInfo("UTC")),
             "duration": 90},
        )
        assert label == "Занятие 2026-09-20T12:00:00+00:00, 90"

    def test_derive_entity_label_unknown_entity_is_none(self) -> None:
        assert audit.derive_entity_label("nope", {"a": 1}) is None

    def test_masters_label_from_specialty_display_string(self, audit_ctx) -> None:
        """GH #599 Task 5: the masters label is the section's direction
        display string (the pre-#599 ``specialty`` CSV shape restored
        over the M2M — titles joined «, » alphabetically)."""
        audit.mark_audit(entity="masters", action="update", entity_id="m-1",
                         changes={"specialty": [None, "Живопись, Керамика"]})
        assert audit.pending_rows()[0]["entity_label"] == "Мастер Живопись, Керамика"


class TestAutoRowLabelFallback:
    """stage_auto resolves ``label_from_row`` label fields off the ORM row.

    #850 Task 5 → #913: the payments label reads the
    ``payment_method_name`` adapter property — a value the snapshot/diff
    dicts can never carry (the snapshot keeps the legacy ``method``
    bridge). Other entities derive from the dict alone: the fallback
    never fires for them.
    """

    def test_builtin_method_label_is_russian_name(self) -> None:
        from types import SimpleNamespace

        token = audit.open_audit("payments")
        try:
            audit.stage_auto(
                entity="payments", action="create", entity_id="p-1",
                before=None,
                after={"record_id": "r-1", "amount": 3500,
                       "method": "card", "payment_method_id": "pm-1"},
                row=SimpleNamespace(amount=3500, payment_method_name="Карта"),
            )
            staged = audit.pending_rows()[0]
            assert staged["entity_label"] == "Платёж 3500, Карта"
        finally:
            audit.reset_audit(token)

    def test_custom_method_label_is_custom_name(self) -> None:
        from types import SimpleNamespace

        token = audit.open_audit("payments")
        try:
            audit.stage_auto(
                entity="payments", action="create", entity_id="p-2",
                before=None,
                after={"record_id": "r-1", "amount": 3500,
                       "method": None, "payment_method_id": "pm-9"},
                row=SimpleNamespace(amount=3500, payment_method_name="Свой метод"),
            )
            assert audit.pending_rows()[0]["entity_label"] == \
                "Платёж 3500, Свой метод"
        finally:
            audit.reset_audit(token)

    def test_legacy_payment_label_without_suffix(self) -> None:
        from types import SimpleNamespace

        token = audit.open_audit("payments")
        try:
            audit.stage_auto(
                entity="payments", action="create", entity_id="p-3",
                before=None,
                after={"record_id": "r-1", "amount": 3500,
                       "method": None, "payment_method_id": None},
                row=SimpleNamespace(amount=3500, payment_method_name=None),
            )
            assert audit.pending_rows()[0]["entity_label"] == "Платёж 3500"
        finally:
            audit.reset_audit(token)

    def test_amount_only_diff_label_reads_row_method(self) -> None:
        """An amount-only PATCH diffs no method keys — the label still
        names the payment's method off the live row."""
        from types import SimpleNamespace

        token = audit.open_audit("payments")
        try:
            audit.stage_auto(
                entity="payments", action="update", entity_id="p-1",
                before={"amount": 3500}, after={"amount": 4000},
                row=SimpleNamespace(amount=4000, payment_method_name="Карта"),
            )
            assert audit.pending_rows()[0]["entity_label"] == \
                "Платёж 4000, Карта"
        finally:
            audit.reset_audit(token)

    def test_row_ignored_for_dict_only_entities(self) -> None:
        """Entities without ``label_from_row`` keep the dict-only label —
        unchanged label fields on the row never leak into it."""
        from types import SimpleNamespace

        token = audit.open_audit("clients")
        try:
            audit.stage_auto(
                entity="clients", action="update", entity_id="c-1",
                before={"name": "Старое"}, after={"name": "Иванов Иван"},
                row=SimpleNamespace(name="Иванов Иван", phone="+7 909 123-45-68"),
            )
            assert audit.pending_rows()[0]["entity_label"] == "Иванов Иван"
        finally:
            audit.reset_audit(token)


class TestDrawRows:
    def test_draw_returns_and_clears(self, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="delete", entity_id="c-1",
                         entity_label="L", changes=None)
        rows = audit.draw_rows()
        assert len(rows) == 1
        assert audit.pending_rows() == []

    def test_draw_on_closed_accumulator_is_none(self) -> None:
        assert audit.draw_rows() is None

    def test_row_shape(self, actor_ctx, audit_ctx) -> None:
        audit.mark_audit(entity="clients", action="create", entity_id="c-1",
                         entity_label="L", changes=None)
        row = audit.pending_rows()[0]
        assert row["user_id"] == "u-1"
        assert row["user_role"] == "admin"
        assert "id" not in row  # model default supplies the UUID


class TestDiffPairs:
    """The shared ``diff_pairs`` builder — explicit-mark update diffs."""

    @staticmethod
    def _row(**fields: object) -> object:
        """A minimal attribute carrier standing in for an ORM row."""
        return type("Row", (), fields)()

    def test_changed_fields_only(self) -> None:
        row = self._row(filename="new.jpg", is_public=True)
        assert audit.diff_pairs(
            ("filename", "is_public"),
            {"filename": "old.jpg", "is_public": False},
            row,
        ) == {"filename": ["old.jpg", "new.jpg"], "is_public": [False, True]}

    def test_unchanged_fields_never_journal(self) -> None:
        row = self._row(a=1, b="same")
        assert audit.diff_pairs(("a", "b"), {"a": 1, "b": "same"}, row) == {}

    def test_missing_old_key_reads_as_none(self) -> None:
        """A field absent from ``old`` (never set) diffs ``None → value``."""
        row = self._row(theme="dark")
        assert audit.diff_pairs(("theme",), {}, row) == {
            "theme": [None, "dark"]
        }

    def test_row_without_attribute_reads_as_none(self) -> None:
        row = self._row()  # no attribute at all
        assert audit.diff_pairs(("theme",), {"theme": None}, row) == {}


class TestAuditEntityGuard:
    """``GenericService._audit_entity`` — narrowing, not ``assert``.

    The guard must survive ``python -O`` (assert stripping): an unmapped
    model raises ``RuntimeError`` instead of a vanishable ``AssertionError``
    (precedent: the ``_compose_pairs`` fix, c941d289).
    """

    def test_unmapped_model_raises_runtime_error(self) -> None:
        from src.services.generic import GenericService

        unmapped = type("Unmapped", (), {})
        service = GenericService(None, unmapped, unmapped)  # type: ignore[arg-type]
        with pytest.raises(RuntimeError, match="unmapped model"):
            service._audit_entity()

    def test_mapped_model_resolves(self) -> None:
        from src.models.photo import Photo
        from src.services.generic import GenericService

        service = GenericService(None, Photo, Photo)  # type: ignore[arg-type]
        assert service._audit_entity() == "photos"


