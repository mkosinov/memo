"""Tests for LocationResponse schema — ``is_active`` → ``archived`` inversion (#207).

The DB column ``is_active`` stays; the API Response must serialize ``archived``
(``archived = not is_active``) and must NOT serialize ``is_active``.

GH #708: also covers the link-key format of the WRITE schemas
(``ShortTitle`` — latin letters, digits, hyphen; edge-trim; empty →
«not set»), while the READ schema (``LocationResponse``) stays
check-free so legacy cyrillic rows keep parsing.
"""

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from src.schemas.location import (
    LocationCreate,
    LocationPatch,
    LocationResponse,
    LocationUpdate,
)


def _location_orm(**overrides) -> SimpleNamespace:
    base = dict(
        id="loc-1",
        title="Studio A",
        short_title=None,
        address=None,
        description=None,
        capacity=10,
        yandex_map_url=None,
        review_url=None,
        record_info=None,
        image_url=None,
        location_hint=None,
        sort_order=0,
        created_at=datetime(2025, 1, 1, tzinfo=UTC),
        updated_at=datetime(2025, 1, 1, tzinfo=UTC),
        is_active=True,
    )
    base.update(overrides)
    return SimpleNamespace(**base)


def _location_kwargs(**overrides) -> dict:
    base = dict(
        id="loc-1",
        title="Studio A",
        capacity=10,
        created_at=datetime(2025, 1, 1, tzinfo=UTC),
        updated_at=datetime(2025, 1, 1, tzinfo=UTC),
        is_active=True,
    )
    base.update(overrides)
    return base


class TestLocationResponseArchivedInversion:
    """LocationResponse must expose ``archived`` (inverted) and hide ``is_active``."""

    @pytest.mark.pure_unit
    def test_active_location_serializes_archived_false(self) -> None:
        resp = LocationResponse(**_location_kwargs(is_active=True))
        dump = resp.model_dump()
        assert "archived" in dump
        assert dump["archived"] is False
        assert "is_active" not in dump

    @pytest.mark.pure_unit
    def test_archived_location_serializes_archived_true(self) -> None:
        resp = LocationResponse(**_location_kwargs(is_active=False))
        dump = resp.model_dump()
        assert dump["archived"] is True
        assert "is_active" not in dump

    @pytest.mark.pure_unit
    def test_archived_inverted_from_is_active_both_polarities(self) -> None:
        for is_active in (True, False):
            resp = LocationResponse(**_location_kwargs(is_active=is_active))
            assert resp.archived is (not is_active)

    @pytest.mark.pure_unit
    def test_json_dump_excludes_is_active(self) -> None:
        resp = LocationResponse(**_location_kwargs(is_active=True))
        json_str = resp.model_dump_json()
        assert '"archived"' in json_str
        assert '"is_active"' not in json_str

    @pytest.mark.pure_unit
    def test_from_attributes_parses_is_active_derives_archived(self) -> None:
        orm = _location_orm(is_active=False)
        resp = LocationResponse.model_validate(orm)
        assert resp.is_active is False
        assert resp.archived is True
        dump = resp.model_dump()
        assert dump["archived"] is True
        assert "is_active" not in dump


WRITE_SCHEMAS = [LocationCreate, LocationUpdate, LocationPatch]


class TestShortTitleWriteSchemas:
    """GH #708: the link key is validated ONLY on the write schemas.

    Contract: edge-trim (``'  grand  '`` → ``'grand'``); an empty or
    whitespace-only value becomes «not set» (``None``); ``None`` passes;
    anything outside ``^[A-Za-z0-9-]{1,50}$`` (cyrillic, internal space,
    51 chars) raises ``ValidationError``. The read schema
    (``LocationResponse``) carries NO checks — legacy rows with old
    cyrillic short titles keep parsing on every read.
    """

    @pytest.mark.pure_unit
    @pytest.mark.parametrize("schema", WRITE_SCHEMAS)
    def test_edge_whitespace_trimmed(self, schema) -> None:
        obj = schema(title="T", capacity=10, short_title="  grand  ")
        assert obj.short_title == "grand"

    @pytest.mark.pure_unit
    @pytest.mark.parametrize("schema", WRITE_SCHEMAS)
    @pytest.mark.parametrize("raw", ["", "   "])
    def test_empty_or_whitespace_becomes_none(self, schema, raw) -> None:
        obj = schema(title="T", capacity=10, short_title=raw)
        assert obj.short_title is None

    @pytest.mark.pure_unit
    @pytest.mark.parametrize("schema", WRITE_SCHEMAS)
    def test_none_passes(self, schema) -> None:
        obj = schema(title="T", capacity=10, short_title=None)
        assert obj.short_title is None

    @pytest.mark.pure_unit
    @pytest.mark.parametrize("schema", WRITE_SCHEMAS)
    @pytest.mark.parametrize("raw", ["Гранд", "grand hotel", "a" * 51])
    def test_invalid_format_raises(self, schema, raw) -> None:
        with pytest.raises(ValidationError):
            schema(title="T", capacity=10, short_title=raw)

    @pytest.mark.pure_unit
    def test_valid_key_formats_accepted(self) -> None:
        """Latin letters, digits, hyphen — the full legal alphabet."""
        obj = LocationCreate(title="T", capacity=10, short_title="Grand-1389")
        assert obj.short_title == "Grand-1389"

    @pytest.mark.pure_unit
    def test_response_schema_parses_legacy_cyrillic(self) -> None:
        """LocationResponse has NO format check — a legacy «Гранд» row
        (pre-#708 data) keeps parsing on reads."""
        resp = LocationResponse(**_location_kwargs(short_title="Гранд"))
        assert resp.short_title == "Гранд"
