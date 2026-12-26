"""HTTP-level CRUD contract for all GenericService-backed routers (GH #185).

Pins the TRANSPORT surface per entity: status codes (201/200/204/404/422),
exact response/envelope key sets, <ENTITY>_NOT_FOUND codes, pagination query
binding (ge=1 / le=100 / defaults echo), soft/hard delete visibility
(list hides, get returns). Business semantics (soft-delete rules, is_active
stickiness, pagination slicing) are pinned at service level —
tests/services/test_generic_service_contract.py. Do NOT re-assert them here.

Decision record: docs/decisions/006-http-contract-tests-end-to-end.md
(end-to-end TestClient + test SQLite, not mocked service).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest

from src.services.generic import ArchiveService
from tests.generic_contract import (
    CONTRACT_CONFIG,
    EntityConfig,
    LocationService,
    TagService,
    _all_params,
    _contract_params,
    _hard_params,
    _search_field_params,
    _search_params,
    _serialized_keys,
)

# ─── helpers ────────────────────────────────────────────────────────────────


def _resolve_fk_ids(request: pytest.FixtureRequest, cfg: EntityConfig) -> dict[str, Any]:
    """Resolve fk_map fixture names to created parent ids.

    conftest factories (create_master etc.) return a factory-callable; calling
    it POSTs the parent via the API and returns the response dict with "id".
    Mirrors make_entity in tests/services/test_generic_service_contract.py.
    """
    # Seed fixtures first (cfg.seed_fixtures) — rows the writers depend
    # on, never payload fields (see EntityConfig.seed_fixtures).
    for fixture_name in cfg.seed_fixtures:
        request.getfixturevalue(fixture_name)()
    fk_ids: dict[str, Any] = {}
    for field, fixture_name in cfg.fk_map.items():
        factory = request.getfixturevalue(fixture_name)
        fk_ids[field] = factory()["id"]
    return fk_ids


def _jsonable(payload: dict[str, Any]) -> dict[str, Any]:
    """Make a payload JSON-serializable (datetime → ISO 8601 string, spec D11)."""
    return {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in payload.items()}


def _create_payload(cfg: EntityConfig, fk_ids: dict[str, Any], data: dict[str, Any] | None = None) -> dict[str, Any]:
    """POST body: ``data`` (defaults to ``cfg.create_data``) + FK ids, JSON-serialized.

    The optional ``data`` override lets a test POST a row whose sort key
    differs from ``cfg.create_data`` (used by the ``/all`` default-order
    contract to seed a sentinel that sorts BEFORE the default row per
    spec §4.4).
    """
    base = data if data is not None else cfg.create_data
    return _jsonable({**base, **fk_ids})


def _update_payload(cfg: EntityConfig, fk_ids: dict[str, Any]) -> dict[str, Any]:
    """PUT body: create_data + FKs + update_data, filtered to update_schema fields.

    #207 §3.2 (#178 auto-close): ``is_active`` was removed from all Update
    schemas for the 5 archive-capable entities (MasterUpdate/LocationUpdate/
    ServiceUpdate/MaterialUpdate/ClientUpdate), so the ``model_fields`` filter
    below drops it for them and the ``setdefault`` injection below is a no-op.
    Hard-delete entities never had ``is_active`` in their Update schema, so the
    injection is also a no-op there. The 422-on-stray-``is_active`` contract is
    pinned by ``test_update_rejects_is_active.py`` (Task 5) +
    ``test_put_is_active.py`` (Task 13 acceptance).
    """
    merged = {**cfg.create_data, **fk_ids, **cfg.update_data}
    payload = _jsonable({k: v for k, v in merged.items() if k in cfg.update_schema.model_fields})
    if "is_active" in cfg.update_schema.model_fields:
        payload.setdefault("is_active", True)
    return payload


def _create_entity(
    api_client,
    cfg: EntityConfig,
    fk_ids: dict[str, Any],
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """POST a row and return the created body. Optional ``data`` overrides
    ``cfg.create_data`` (see ``_create_payload``)."""
    resp = api_client.post(cfg.router_prefix, json=_create_payload(cfg, fk_ids, data=data))
    assert resp.status_code == 201, f"POST {cfg.router_prefix} → {resp.status_code}: {resp.text}"
    return resp.json()


def _assert_exact_response_keys(body: dict[str, Any], cfg: EntityConfig) -> None:
    # #207 §3.1: Response schemas for the 5 archive-capable entities keep
    # ``is_active: bool = Field(..., exclude=True)`` (parsed, NOT serialized)
    # and expose ``archived`` via a ``@computed_field`` (serialized, absent from
    # ``model_fields``). Comparing against ``model_fields.keys()`` would assert
    # ``is_active`` is in the body (False — excluded) and miss ``archived``
    # (False — computed). Compute the SERIALIZED field set instead so the
    # contract pins what the API actually emits. Hard-delete entities have no
    # excluded or computed fields → the helper reduces to ``set(model_fields)``.
    expected = _serialized_keys(cfg.response_schema)
    actual = set(body.keys())
    assert actual == expected, (
        f"response keys must equal {cfg.response_schema.__name__} serialized "
        f"fields exactly; missing={sorted(expected - actual)}, "
        f"extra={sorted(actual - expected)}"
    )


def _assert_sent_fields_echoed(body: dict[str, Any], cfg: EntityConfig, sent: dict[str, Any]) -> None:
    """Typed comparison through the validated response model (datetimes round-trip, spec D11).

    Delegates the ``model_validate`` round-trip to ``_validate_response_body``
    (which handles the #207 §3.1 ``is_active: Field(exclude=True)`` injection for
    archive-capable entities — see that helper for details).
    """
    parsed = _validate_response_body(body, cfg)
    for key, value in sent.items():
        if key in cfg.response_schema.model_fields:
            assert getattr(parsed, key) == value, f"field {key!r} must echo the sent value"


def _validate_response_body(body: dict[str, Any], cfg: EntityConfig):
    """Run ``cfg.response_schema.model_validate`` on an API body with the #207
    §3.1 ``is_active`` injection for archive-capable entities.

    Archive-capable Response schemas (Master/Location/Service/Material/Client)
    keep ``is_active: bool = Field(..., exclude=True)`` — REQUIRED on input but
    NEVER serialized. ``model_validate(body)`` raises because the body lacks
    ``is_active``. Inject it from the inverted ``archived`` computed field
    (``is_active = not archived``) before validation so the type-coercion
    round-trip still works (datetimes, enums — spec D11). Hard-delete entities
    (Activity/Payment/Visitor/Tag) have no ``is_active`` field → the guard is a
    no-op, the original ``model_validate(body)`` path is preserved.
    """
    validate_dict = dict(body)
    is_active_field = cfg.response_schema.model_fields.get("is_active")
    if is_active_field is not None and is_active_field.exclude is True:
        validate_dict["is_active"] = not body.get("archived", False)
    return cfg.response_schema.model_validate(validate_dict)


def _assert_not_found(resp, cfg: EntityConfig) -> None:
    assert resp.status_code == 404, f"expected 404, got {resp.status_code}: {resp.text}"
    assert resp.json()["detail"]["code"] == cfg.not_found_code


# ─── contract classes ───────────────────────────────────────────────────────


class TestGenericApiCreateContract:
    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_create_returns_201_with_fields_matching_payload(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        resp = api_client.post(cfg.router_prefix, json=_create_payload(cfg, fk_ids))
        assert resp.status_code == 201, f"POST must return 201, got {resp.status_code}: {resp.text}"
        body = resp.json()
        _assert_exact_response_keys(body, cfg)
        _assert_sent_fields_echoed(body, cfg, {**cfg.create_data, **fk_ids})


class TestGenericApiGetContract:
    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_get_returns_created_entity(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        resp = api_client.get(f"{cfg.router_prefix}/{created['id']}")
        assert resp.status_code == 200, f"GET by id must return 200, got {resp.status_code}"
        body = resp.json()
        _assert_exact_response_keys(body, cfg)
        _assert_sent_fields_echoed(body, cfg, {**cfg.create_data, **fk_ids})

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_get_nonexistent_returns_404_with_entity_code(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        _assert_not_found(api_client.get(f"{cfg.router_prefix}/nonexistent-id"), cfg)


class TestGenericApiListContract:
    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_list_envelope_exact_keys_and_defaults(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        resp = api_client.get(cfg.router_prefix)
        assert resp.status_code == 200
        body = resp.json()
        assert set(body.keys()) == {"items", "total", "page", "per_page"}, (
            "list envelope must have exactly these keys"
        )
        assert body["page"] == 1, "default page must be 1 (default-drift lock)"
        assert body["per_page"] == 20, "default per_page must be 20 (default-drift lock)"

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_list_contains_created_and_counts_total(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        body = api_client.get(cfg.router_prefix).json()
        assert body["total"] == 1, "exactly the created row must be counted (reset_db guarantees empty start)"
        matches = [item for item in body["items"] if item["id"] == created["id"]]
        assert len(matches) == 1, "created entity must appear in items"
        # #207 §3.1: archive-capable Response schemas need is_active injected
        # from inverted `archived` before model_validate (see
        # _validate_response_body). Hard-delete entities → no-op.
        _validate_response_body(matches[0], cfg)  # item shape; extras ignored (ClientViewResponse)

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_list_explicit_pagination_echoed(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        resp = api_client.get(cfg.router_prefix, params={"page": 1, "per_page": 5})
        assert resp.status_code == 200
        body = resp.json()
        assert body["page"] == 1
        assert body["per_page"] == 5, "per_page query param must be bound and echoed"

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_list_invalid_params_returns_422(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        for params in ({"page": 0}, {"per_page": 0}, {"per_page": 101}):
            resp = api_client.get(cfg.router_prefix, params=params)
            assert resp.status_code == 422, f"{params} must be rejected (ge=1, le=100), got {resp.status_code}"

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_list_empty_state(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        body = api_client.get(cfg.router_prefix).json()
        assert body["items"] == []
        assert body["total"] == 0


class TestGenericApiUpdateContract:
    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_update_returns_200_and_changed_fields(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        resp = api_client.put(f"{cfg.router_prefix}/{created['id']}", json=_update_payload(cfg, fk_ids))
        assert resp.status_code == 200, f"PUT must return 200, got {resp.status_code}: {resp.text}"
        body = resp.json()
        _assert_exact_response_keys(body, cfg)
        # #207 §3.1: archive-capable Response schemas need is_active injected
        # from inverted `archived` before model_validate (see
        # _validate_response_body). Hard-delete entities → no-op.
        parsed = _validate_response_body(body, cfg)
        for key, value in cfg.update_data.items():
            assert getattr(parsed, key) == value, f"update_data field {key!r} must be applied"

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_update_nonexistent_returns_404_with_entity_code(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)  # valid FKs so the body passes validation → 404, not 422
        resp = api_client.put(f"{cfg.router_prefix}/nonexistent-id", json=_update_payload(cfg, fk_ids))
        _assert_not_found(resp, cfg)


class TestGenericApiDeleteContract:
    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_delete_returns_204(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        resp = _delete(api_client, f"{cfg.router_prefix}/{created['id']}", cfg.delete_body)
        assert resp.status_code == 204, f"DELETE must return 204, got {resp.status_code}"
        assert resp.content == b"", "204 must carry no body"

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_delete_nonexistent_returns_404_with_entity_code(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        _assert_not_found(
            _delete(api_client, f"{cfg.router_prefix}/nonexistent-id", cfg.delete_body), cfg,
        )

    @pytest.mark.parametrize("service_cls,cfg", _hard_params())
    def test_delete_hard_visibility(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        assert _delete(api_client, f"{cfg.router_prefix}/{created['id']}", cfg.delete_body).status_code == 204
        get_resp = api_client.get(f"{cfg.router_prefix}/{created['id']}")
        assert get_resp.status_code == 404, "hard-deleted row is gone"
        assert get_resp.json()["detail"]["code"] == cfg.not_found_code
        body = api_client.get(cfg.router_prefix).json()
        assert created["id"] not in [item["id"] for item in body["items"]]
        assert body["total"] == 0

    @pytest.mark.parametrize("service_cls,cfg", _hard_params())
    def test_delete_hard_second_delete_returns_404(self, service_cls, cfg, api_client, request):
        """Deleting an already-hard-deleted id → 404 (row gone, ``service.delete``
        returns False on missing instance).

        Replaces the deleted ``test_delete_soft_second_delete_returns_404``
        (#207 Task 13 Part B3): the soft-delete world's "second delete on
        an archived row returns False" guard is now redundant because there is no
        archived state — a hard-delete already 204s the first call, and the
        second call hits a missing row the same way
        ``test_delete_nonexistent_returns_404_with_entity_code`` does. Kept as a
        dedicated parity test for the second-call semantics.
        """
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        assert _delete(api_client, f"{cfg.router_prefix}/{created['id']}", cfg.delete_body).status_code == 204
        resp = _delete(api_client, f"{cfg.router_prefix}/{created['id']}", cfg.delete_body)
        assert resp.status_code == 404, "second DELETE on a hard-deleted row → 404"
        assert resp.json()["detail"]["code"] == cfg.not_found_code

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_bare_delete_returns_422_expected_state_required(
        self, service_cls, cfg, api_client, request,
    ):
        """GH #345 §4.1: every ``delete_body``-carrying entity rejects a
        BARE DELETE (no flag, no body) with 422 — the legacy
        execute-if-clean path is abolished family-wide. The form check
        precedes the probe (an unknown id gets the same 422) and no row
        is touched.

        Detail shape is family-specific and pinned per-entity: the
        #285/#318/#345 family (records/tags/locations/services/materials)
        answers the flat string ``{"detail": "expected_state_required"}``;
        the #286 activity family uses the ErrorDetail canon
        (``EXPECTED_STATE_REQUIRED`` code) — accepted here either way.
        Entities with ``delete_body=None`` keep the bare DELETE contract
        and are skipped (their transport differs by design).
        """
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        if cfg.delete_body is None:
            pytest.skip("entity keeps the bare-DELETE contract (delete_body unset)")
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)

        resp = api_client.delete(f"{cfg.router_prefix}/{created['id']}")

        assert resp.status_code == 422, (
            f"bare DELETE must be 422 on the deferred-delete contract, "
            f"got {resp.status_code}: {resp.text}"
        )
        detail = resp.json()["detail"]
        assert detail == "expected_state_required" or (
            isinstance(detail, dict) and detail["code"] == "EXPECTED_STATE_REQUIRED"
        ), f"unexpected bare-422 detail shape: {detail!r}"
        # The form check precedes the probe — an unknown id gets the same 422.
        unknown = api_client.delete(f"{cfg.router_prefix}/nonexistent-id")
        assert unknown.status_code == 422
        # Nothing was deleted by either call.
        assert api_client.get(f"{cfg.router_prefix}/{created['id']}").status_code == 200


class TestGenericApiPatchWiring:
    """Absorbs the 8 per-entity #175 PATCH-wiring remnants (spec §3.3, D6 — G1b-approved)."""

    @pytest.mark.parametrize("service_cls,cfg", _contract_params())
    def test_patch_nonexistent_returns_404_with_entity_code(self, service_cls, cfg, api_client):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        _assert_not_found(api_client.patch(f"{cfg.router_prefix}/nonexistent-id", json={}), cfg)


def _delete(api_client, url: str, body: dict | None):
    """DELETE helper honoring the deferred-delete contract config (#286 D2).

    ``body is None`` → bare DELETE (the no-body preview contract of the
    archive entities); otherwise the commit body is carried as JSON —
    a bare DELETE on a deferred-delete entity is 422 EXPECTED_STATE_REQUIRED.
    """
    if body is None:
        return api_client.delete(url)
    return api_client.request("DELETE", url, json=body)


# ─── /all contract (GH #205 Task 4) ─────────────────────────────────────────
# Spec §4.6: opt-in parametrizer (``_all_params`` in generic_contract.py)
# filtered to the 5 dictionary service classes. Covers: bare-array shape +
# item schema, deterministic default order (§4.4), status parity for archive
# entities (tags skipped), limit 422 + boundary (tags only — cheapest bulk
# insert; enforcement is the single shared ``list_all`` choke point), and a
# negative route-presence guard for non-dictionaries.


class TestGenericApiAllContract:
    """``GET {prefix}/all`` contract for the 5 dictionaries (spec §4.6, #205).

    Mirrors ``TestGenericApiListContract``'s style but asserts the bare-array
    second response shape approved at G1a: a top-level JSON array (NOT the
    ``PaginatedResponse`` envelope), items validating against
    ``cfg.response_schema``, §4.4 deterministic default order, and archive-
    status parity for the 4 archive-capable dictionaries (tags skipped —
    non-archive, hard-delete only).
    """

    @pytest.mark.parametrize("service_cls,cfg", _all_params())
    def test_all_returns_bare_array_with_valid_items(self, service_cls, cfg, api_client, request):
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        resp = api_client.get(cfg.router_prefix + "/all")
        assert resp.status_code == 200, f"GET {cfg.router_prefix}/all → {resp.status_code}: {resp.text}"
        body = resp.json()
        assert isinstance(body, list), "/all must be a bare array, not an envelope"
        # Negative assertion on envelope keys: a list has no ``items``/``total``
        # keys — ``isinstance(body, list)`` above IS that assertion.
        matches = [item for item in body if item["id"] == created["id"]]
        assert len(matches) == 1, "created entity must appear in /all exactly once"
        _validate_response_body(matches[0], cfg)

    @pytest.mark.parametrize("service_cls,cfg", _all_params())
    def test_all_deterministic_default_order(self, service_cls, cfg, api_client, request):
        """§4.4 default order: the ``earlier_create_data`` sentinel sorts
        BEFORE the default ``create_data`` row, so it must appear earlier in
        the ``/all`` array regardless of insertion order."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        assert cfg.earlier_create_data is not None, (
            f"{service_cls.__name__}: earlier_create_data must be set on the config "
            f"to exercise the §4.4 default-order contract"
        )
        fk_ids = _resolve_fk_ids(request, cfg)
        # Insert "later" FIRST, then "earlier" — order must come from §4.4
        # columns, not insertion/id order.
        later = _create_entity(api_client, cfg, fk_ids)
        earlier_data = {**cfg.create_data, **cfg.earlier_create_data}
        earlier = _create_entity(api_client, cfg, fk_ids, data=earlier_data)
        body = api_client.get(cfg.router_prefix + "/all").json()
        ids = [item["id"] for item in body]
        assert ids.index(earlier["id"]) < ids.index(later["id"]), (
            f"{service_cls.__name__} /all default order per spec §4.4: the "
            f"sentinel row must sort before the default-create_data row"
        )

    @pytest.mark.parametrize("service_cls,cfg", _all_params())
    def test_all_status_filter_parity(self, service_cls, cfg, api_client, request):
        """Archive entities: ``/all`` honors ``status`` the same way as the
        paginated list — active default hides archived, ``status=all`` and
        ``status=archived`` include them. Tags have no archive surface → skip."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        if service_cls is TagService:
            pytest.skip("tags have no archive status (non-archive, hard-delete only)")
        fk_ids = _resolve_fk_ids(request, cfg)
        created = _create_entity(api_client, cfg, fk_ids)
        archive = api_client.post(f"{cfg.router_prefix}/{created['id']}/archive")
        assert archive.status_code == 200, f"archive → {archive.status_code}: {archive.text}"
        # Default (active) hides the archived row.
        assert all(item["id"] != created["id"] for item in api_client.get(cfg.router_prefix + "/all").json()), (
            "archived row must NOT appear in /all with default (active) status"
        )
        # status=all includes it.
        assert any(
            item["id"] == created["id"]
            for item in api_client.get(cfg.router_prefix + "/all", params={"status": "all"}).json()
        ), "archived row MUST appear in /all?status=all"
        # status=archived includes it.
        assert any(
            item["id"] == created["id"]
            for item in api_client.get(cfg.router_prefix + "/all", params={"status": "archived"}).json()
        ), "archived row MUST appear in /all?status=archived"


# ─── /all limit + boundary (tags only — cheapest bulk insert) ───────────────
# Enforcement lives in the single shared ``GenericService.list_all`` choke
# point (LIMIT BARE_LIST_MAX_ROWS + 1 probe → BareListLimitExceededError).
# One entity suffices to cover all 5 (spec §4.6). Tags are the cheapest
# (single String column, no FKs, no nested relationships).


def _bulk_seed_tags(db_engine, n: int) -> None:
    """Bulk-insert ``n`` tag rows directly via SQLAlchemy (sync test → asyncio.run).

    Mirrors conftest's ``reset_db`` ``asyncio.run`` idiom (:145-156). Explicit
    uuid4 ids + created_at/updated_at are supplied because bulk ``insert()``
    with a list of dicts does not reliably invoke Python-side column defaults
    across SQLAlchemy versions — supplying them keeps the test deterministic.
    """
    import asyncio
    import uuid as _uuid

    async def _seed() -> None:
        from sqlalchemy import insert
        from sqlalchemy.ext.asyncio import async_sessionmaker

        from src.models.tag import Tag
        from src.util.utc import utc_now

        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        now = utc_now()
        rows = [
            {
                "id": str(_uuid.uuid4()),
                "title": f"bulk-{i:05d}",
                "created_at": now,
                "updated_at": now,
            }
            for i in range(n)
        ]
        async with factory() as session:
            await session.execute(insert(Tag), rows)
            await session.commit()

    asyncio.run(_seed())


def test_all_limit_exceeded_422(api_client, db_engine):
    """``BARE_LIST_MAX_ROWS + 1`` rows → 422 with the standard envelope
    (``code=VALIDATION_ERROR``, English message naming the entity + limit)."""
    from src.services.generic import BARE_LIST_MAX_ROWS

    _bulk_seed_tags(db_engine, BARE_LIST_MAX_ROWS + 1)
    resp = api_client.get("/api/v1/tags/all")
    assert resp.status_code == 422, f"limit exceeded → 422, got {resp.status_code}: {resp.text}"
    detail = resp.json()["detail"]
    assert detail["code"] == "VALIDATION_ERROR"
    assert "tags" in detail["message"], "message must name the entity ('tags')"
    assert str(BARE_LIST_MAX_ROWS) in detail["message"], "message must cite the limit value"


def test_all_limit_boundary_ok(api_client, db_engine):
    """Exactly ``BARE_LIST_MAX_ROWS`` rows → 200 with the full array (boundary)."""
    from src.services.generic import BARE_LIST_MAX_ROWS

    _bulk_seed_tags(db_engine, BARE_LIST_MAX_ROWS)
    resp = api_client.get("/api/v1/tags/all")
    assert resp.status_code == 200, f"boundary → 200, got {resp.status_code}: {resp.text}"
    body = resp.json()
    assert isinstance(body, list)
    assert len(body) == BARE_LIST_MAX_ROWS, "exactly BARE_LIST_MAX_ROWS rows must be returned"


# ─── /all route-presence negative guard (non-dictionaries → 404) ────────────
# Spec §4.6 + G1b: ``/all`` is dictionaries-only. The 6 non-dictionary
# prefixes must NOT have a ``/all`` route — a 404 keeps the opt-in semantics
# pinned (#205).


@pytest.mark.parametrize(
    "prefix",
    [
        "/api/v1/clients",
        "/api/v1/records",
        "/api/v1/activities",
        "/api/v1/visits",
        "/api/v1/payments",
        "/api/v1/visitors",
    ],
)
def test_all_absent_on_non_dictionaries(api_client, prefix):
    resp = api_client.get(prefix + "/all")
    assert resp.status_code == 404, (
        f"{prefix}/all must NOT exist — /all is dictionaries-only (#205)"
    )


# ─── ?q= search contract matrix (GH #212 Task 4, spec §5.1/§7) ──────────────
# Parametrized over ``_search_params`` (opt-in: entities whose config sets
# ``search_query``; Tasks 5-8 wire the remaining 8). The router-declared
# ``q: Query(None, min_length=2, max_length=100)`` IS the contract — 422s
# below come from FastAPI validation, reshaped by the app-level
# RequestValidationError handler into ``{detail: {code: VALIDATION_ERROR}}``.


def _search_probe_value(cfg: EntityConfig) -> str:
    """First ``search_override`` value — the Cyrillic probe every search row carries."""
    assert cfg.search_override is not None
    return next(iter(cfg.search_override.values()))


def _create_search_row(
    api_client,
    cfg: EntityConfig,
    fk_ids: dict[str, Any],
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """POST a row carrying ``cfg.search_override`` (the Cyrillic probe).

    ``overrides`` replace individual probe values (wildcard/variadic rows)
    while keeping the remaining search_override fields intact.
    """
    merged = {**cfg.create_data, **fk_ids, **cfg.search_override, **(overrides or {})}
    resp = api_client.post(cfg.router_prefix, json=_jsonable(merged))
    assert resp.status_code == 201, f"POST {cfg.router_prefix} → {resp.status_code}: {resp.text}"
    return resp.json()


def _assert_q_match(resp, expected_ids: list[str]) -> dict[str, Any]:
    """200 + envelope keys + exactly ``expected_ids`` in items + honest total."""
    assert resp.status_code == 200, f"?q= must return 200, got {resp.status_code}: {resp.text}"
    body = resp.json()
    assert set(body.keys()) == {"items", "total", "page", "per_page"}
    assert [item["id"] for item in body["items"]] == expected_ids, (
        f"items must be exactly {expected_ids}, got {[i['id'] for i in body['items']]}"
    )
    assert body["total"] == len(expected_ids), "total must reflect the q-filtered count"
    return body


class TestGenericApiSearchContract:
    """Server-side ``?q=`` search contract (GH #212), parametrized over ``_search_params``.

    Spec §7 matrix cases portable to the generic path: 1 (substring per
    declared field), 2 (Cyrillic M5 probe), 3 (full-UUID exact), 4 (partial
    id fragment), 5 (len bounds 422), 6 (q absent → unfiltered), 8
    (total-after-q pagination math), 9 (wildcard literals), 10 (no-match),
    14 (archived row hidden under default status). Non-generic paths
    (clients/records/activities custom lists) get dedicated blocks in
    later tasks. Config contract: ``search_query`` is a lowercase substring
    of EVERY ``search_override`` value EXCEPT latin-only fields, which
    declare their own matching query in ``search_field_queries`` (GH #708 —
    ``locations.short_title`` is latin/digits/hyphen); ``search_query``
    matches no default-``create_data`` row, and no partial-id fragment of a
    created row matches it.
    """

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_substring_match_case_insensitive(self, api_client, service_cls, cfg, request):
        """Spec §7 cases 1+2: lowercase Cyrillic q finds the UPPERCASE stored
        probe row (M5 pin) and nothing else."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _create_search_row(api_client, cfg, fk_ids)
        _create_entity(api_client, cfg, fk_ids)  # non-matching decoy (default create_data)
        resp = api_client.get(cfg.router_prefix, params={"q": cfg.search_query})
        _assert_q_match(resp, [probe["id"]])

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_full_uuid_q_returns_exact_row(self, api_client, service_cls, cfg, request):
        """Spec §7 case 3: full 36-char UUID q → exact id equality, single row."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _create_search_row(api_client, cfg, fk_ids)
        _create_entity(api_client, cfg, fk_ids)  # decoy must not surface
        resp = api_client.get(cfg.router_prefix, params={"q": probe["id"]})
        _assert_q_match(resp, [probe["id"]])

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_partial_id_fragment_no_match(self, api_client, service_cls, cfg, request):
        """Spec §7 case 4: partial id fragment never hits id equality (nor text fields)."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _create_search_row(api_client, cfg, fk_ids)
        resp = api_client.get(cfg.router_prefix, params={"q": probe["id"][:8]})
        _assert_q_match(resp, [])

    @pytest.mark.parametrize("q", ["x", "", "а" * 101])
    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_q_length_bounds_return_422(self, api_client, service_cls, cfg, q):
        """Spec §7 case 5: len<2 (incl. empty) and len>100 → 422 VALIDATION_ERROR
        (English detail) from the router-declared Query constraint."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        resp = api_client.get(cfg.router_prefix, params={"q": q})
        assert resp.status_code == 422, f"q={q[:20]!r} must 422, got {resp.status_code}: {resp.text}"
        assert resp.json()["detail"]["code"] == "VALIDATION_ERROR"

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_q_absent_returns_unfiltered(self, api_client, service_cls, cfg, request):
        """Spec §7 case 6: q absent → no filtering, baseline parity with pre-#212 lists."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _create_search_row(api_client, cfg, fk_ids)
        decoy = _create_entity(api_client, cfg, fk_ids)
        body = api_client.get(cfg.router_prefix).json()
        assert body["total"] == 2, "q absent must not filter anything"
        assert {item["id"] for item in body["items"]} == {probe["id"], decoy["id"]}

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_no_match_q_returns_empty(self, api_client, service_cls, cfg, request):
        """Spec §7 case 10: no-match q → 200, items [], total 0."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        _create_search_row(api_client, cfg, fk_ids)
        resp = api_client.get(cfg.router_prefix, params={"q": "zz-no-such-probe-qq"})
        _assert_q_match(resp, [])

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_wildcard_literals_matched_literally(self, api_client, service_cls, cfg, request):
        """Spec §7 case 9: ``%``/``_`` in q match LITERALLY (escaped, no crash).
        The plain probe decoy WOULD match an unescaped-% pattern — total pins the escaping."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _search_probe_value(cfg)
        wild_val = f"{probe[:3]}%{probe[3:5]}_{probe[5:]}"
        key = next(iter(cfg.search_override))
        # GH #708: the wild row's key must differ from the plain decoy's
        # (short_title carries a unique index); the q slices below come from
        # the title probe, so the key value never affects the match.
        wild_extra = (
            {"short_title": "loc-wild-card"}
            if "short_title" in cfg.search_override else {}
        )
        wild = _create_search_row(api_client, cfg, fk_ids, overrides={key: wild_val, **wild_extra})
        _create_search_row(api_client, cfg, fk_ids)  # plain probe decoy (no wildcards)
        q_percent = wild_val[1:6]  # carries the literal %
        q_underscore = wild_val[4:9]  # carries the literal _
        for q in (q_percent, q_underscore):
            assert len(q) >= 2, "probe slices must respect min_length=2"
            _assert_q_match(
                api_client.get(cfg.router_prefix, params={"q": q}), [wild["id"]]
            )

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_archived_row_hidden_from_q_under_default_status(self, api_client, service_cls, cfg, request):
        """Spec §7 case 14: archived row matching q is NOT returned under the
        default status; ``status=all`` + q finds it (typeahead parity)."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        if not issubclass(service_cls, ArchiveService):
            pytest.skip("non-archive entity — no status surface")
        fk_ids = _resolve_fk_ids(request, cfg)
        probe = _create_search_row(api_client, cfg, fk_ids)
        assert api_client.post(f"{cfg.router_prefix}/{probe['id']}/archive").status_code == 200
        _create_entity(api_client, cfg, fk_ids)  # active non-matching decoy
        resp = api_client.get(cfg.router_prefix, params={"q": cfg.search_query})
        _assert_q_match(resp, [])
        resp_all = api_client.get(
            cfg.router_prefix, params={"q": cfg.search_query, "status": "all"}
        )
        _assert_q_match(resp_all, [probe["id"]])

    @pytest.mark.parametrize("service_cls,cfg", _search_params())
    def test_total_after_q_with_pagination(self, api_client, service_cls, cfg, request):
        """Spec §7 case 8: 3 q-matching rows, per_page=2 → page 2 has 1 item,
        total == 3 (filtered count, not page size); decoy never surfaces."""
        assert cfg is not None, f"{service_cls.__name__}: missing CONTRACT_CONFIG entry"
        fk_ids = _resolve_fk_ids(request, cfg)
        variant_ids = []
        for suffix in ("А", "Б", "В"):  # vary the LAST char: search_query span untouched
            variant = {k: v[:-1] + suffix for k, v in cfg.search_override.items()}
            # GH #708: short_title only takes latin/digits/hyphen — keep the
            # variant valid (and unique); the row still matches q via the
            # Cyrillic probe fields.
            if "short_title" in variant:
                variant["short_title"] = f"loc-variant-{len(variant_ids)}"
            variant_ids.append(_create_search_row(api_client, cfg, fk_ids, overrides=variant)["id"])
        _create_entity(api_client, cfg, fk_ids)  # non-matching decoy
        page1 = api_client.get(
            cfg.router_prefix, params={"q": cfg.search_query, "per_page": 2, "page": 1}
        ).json()
        page2 = api_client.get(
            cfg.router_prefix, params={"q": cfg.search_query, "per_page": 2, "page": 2}
        ).json()
        assert page2["total"] == 3, "total must be the q-filtered count, not the page size"
        assert len(page2["items"]) == 1, "page 2 of a 3-row filtered set must carry exactly 1 item"
        assert len(page1["items"]) == 2
        got_ids = {item["id"] for item in page1["items"] + page2["items"]}
        assert got_ids == set(variant_ids), "pages 1+2 together must carry exactly the 3 matching rows"

    @pytest.mark.parametrize("cfg,field", _search_field_params())
    def test_each_substring_field_matches_independently(
        self, api_client, cfg, field, request
    ):
        """Spec §7 case 1, per-field (Task 5): a row where ONLY ``field``
        carries the probe (every OTHER searchable text field holds a
        non-matching decoy) must still be found by ``q`` — pins each
        declared substring field separately (e.g. masters first_name AND
        last_name), which the all-fields-probe matrix row cannot prove
        alone (it would pass if any single field were wired)."""
        fk_ids = _resolve_fk_ids(request, cfg)
        # GH #708: a short_title decoy must stay latin (the key format rejects
        # Cyrillic); "xx-decoy" matches no probe query.
        decoys = {
            k: ("xx-decoy" if k == "short_title" else "Хх-декой")
            for k in cfg.search_override if k != field
        }
        target = _create_search_row(api_client, cfg, fk_ids, overrides=decoys)
        _create_entity(api_client, cfg, fk_ids)  # default non-matching decoy
        # GH #708: latin-only probe fields (short_title) carry their own query
        # (cfg.search_field_queries) — the shared Cyrillic search_query cannot
        # match them.
        query = (cfg.search_field_queries or {}).get(field, cfg.search_query)
        _assert_q_match(
            api_client.get(cfg.router_prefix, params={"q": query}),
            [target["id"]],
        )

    def test_location_url_fields_exact_full_string_match(self, api_client):
        """Spec §5.2 (Task 5): a pasted FULL URL finds the location via the
        exact-kind URL fields (yandex_map_url/review_url/image_url); a
        PARTIAL URL never matches (URL columns are equality-only — no
        ilike — and the fragment hits no substring field)."""
        cfg = CONTRACT_CONFIG[LocationService]
        full_url = "https://yandex.ru/maps/org/fliigel-studia/12345"
        loc = _create_search_row(
            api_client,
            cfg,
            fk_ids={},
            overrides={
                "yandex_map_url": full_url,
                "review_url": "https://example.com/reviews/fliigel",
                "image_url": "https://example.com/img/fliigel.png",
            },
        )
        # Full URL → exact equality on yandex_map_url → single row.
        _assert_q_match(
            api_client.get(cfg.router_prefix, params={"q": full_url}),
            [loc["id"]],
        )
        # Partial URL → no equality on any URL column, no substring hit → empty.
        _assert_q_match(
            api_client.get(cfg.router_prefix, params={"q": full_url[:-6]}),
            [],
        )
