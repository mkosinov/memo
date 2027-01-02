"""GH #239 — canonical entity-name completeness + drift mirror (spec §3.4).

Two guards:

1. **Completeness** — every class carrying a ``@transactional`` method
   (discovered via the ``__memo_transactional__`` marker set by the
   decorator, OWN or inherited) resolves to a non-None entity name. A new
   transactional service without an entity name fails here loudly —
   including the standalone pair (``VisitService`` /
   ``UserSettingsService``), covered automatically by the marker.
2. **Drift mirror** — ``MODEL_ENTITY.values()`` equals the canonical set.
   Pairs with the frontend mirror (spec §4.1): adding/removing an entity
   anywhere breaks exactly one of the two mirrors in CI.
"""

import importlib
import pkgutil

import pytest

import src.services
from src.events.entities import MODEL_ENTITY, resolve_entity_name
from src.services.generic import ArchiveService, GenericService

pytestmark = pytest.mark.pure_unit

# Canonical entity names (backend side of the mirror; frontend pairs in
# frontend/admin — spec §4.1 drift guard). GH #266: `staff` (StaffService is
# transactional over the staff table) + `positions` (PositionService) join
# the canonical set; #326 Task 1: `users` gains a WRITING owner (UserService
# — scenario building blocks only, no @transactional methods); #326 Task 2:
# `masters` likewise (MasterService) — both map entries are explicit owner
# pairs, not cascade-only. GH #599: `specialties` (SpecialtyService).
# GH #850 → #913: `cashboxes`/`cashbox_operations` became
# `accounts`/`account_operations` (the walk picks the account service up);
# `payment_methods` rides the walk too, `payment_method_commissions` is an
# explicit pair (no service factory of its own).
# Join tables (staff_positions/master_tags) are deliberately NOT canonical —
# they are emitted as-is and skipped by consumers (see entities.py docstring).
CANONICAL_ENTITIES = {
    "accounts",
    # #913 (the #850 pattern): the immutable ledger row — explicit audit
    # marks from the account service; the signature lives in audit.py, the
    # model mapping in entities.py (no service factory of its own).
    "account_operations",
    "activities",
    "clients",
    "locations",
    "masters",
    "materials",
    "notification_tasks",
    "payment_method_commissions",
    "payment_methods",
    "payments",
    "photos",
    "positions",
    "records",
    "services",
    "specialties",
    "staff",
    "tags",
    "user_settings",
    "users",
    "visits",
    "visitors",
}


def _has_transactional_method(cls: type) -> bool:
    """True when ``cls`` carries any ``@transactional``-decorated method.

    ``dir(cls)`` includes inherited methods — a pure-inheriting subclass
    of ``GenericService`` counts too (its inherited wrappers resolve
    ``type(self)`` at call time, so IT must have an entity name).
    """
    return any(
        getattr(getattr(cls, name, None), "__memo_transactional__", False)
        for name in dir(cls)
    )


def _iter_transactional_service_classes():
    """Import every module in src/services/; yield classes with marked methods.

    The two framework bases (``GenericService``/``ArchiveService``) are
    skipped — they are abstract infrastructure, never instantiated as a
    service (their own resolution is intentionally undefined). Everything
    else with a ``@transactional`` method — GenericService subclass,
    ArchiveService subclass, or standalone service — is yielded, so a new
    transactional service is covered AUTOMATICALLY (no explicit list).
    """
    seen: set[type] = set()
    for mod_info in pkgutil.iter_modules(src.services.__path__):
        mod = importlib.import_module(f"src.services.{mod_info.name}")
        for obj in vars(mod).values():
            if not isinstance(obj, type) or obj in seen:
                continue
            if obj in (GenericService, ArchiveService):
                continue
            if _has_transactional_method(obj):
                seen.add(obj)
                yield obj


class TestEntityNameResolution:
    def test_resolve_entity_name_explicit_declaration_wins(self) -> None:
        """Standalone services declare entity_name explicitly (spec §1 trap)."""
        from src.services.user_settings import UserSettingsService
        from src.services.visit import VisitService

        assert getattr(VisitService, "entity_name", None) == "visits"
        assert getattr(UserSettingsService, "entity_name", None) == "user_settings"
        assert resolve_entity_name(VisitService) == "visits"
        assert resolve_entity_name(UserSettingsService) == "user_settings"

    def test_resolve_entity_name_from_model_map(self) -> None:
        """GenericService subclasses resolve via the model→name map."""
        from src.services.activity import ActivityService

        name = resolve_entity_name(ActivityService)
        assert name == "activities"

    def test_resolve_entity_name_unknown_class_returns_none(self) -> None:
        """A class with neither entity_name nor a mapped _model → None."""

        class Unrelated:
            pass

        assert resolve_entity_name(Unrelated) is None


class TestCompleteness:
    def test_every_transactional_service_resolves_an_entity_name(self) -> None:
        """Completeness: no transactional service silently never-emit."""
        missing = []
        count = 0
        for cls in _iter_transactional_service_classes():
            if resolve_entity_name(cls) is None:
                missing.append(cls.__qualname__)
            count += 1
        assert not missing, (
            f"Transactional services without an entity name: {missing}. "
            "Declare entity_name explicitly or add the model to MODEL_ENTITY."
        )
        assert count >= 12, f"Expected at least 12 transactional services, walked {count}"

    def test_standalone_services_are_covered_by_marker_walk(self) -> None:
        """The standalone pair (no GenericService base) is discovered by
        the marker walk — no explicit list to keep in sync."""
        walked = {
            cls.__name__
            for cls in _iter_transactional_service_classes()
        }
        assert {"VisitService", "UserSettingsService"} <= walked


class TestDriftMirror:
    def test_model_entity_values_match_canonical_set(self) -> None:
        """Backend-side drift mirror — pairs with the frontend mirror (§4.1)."""
        assert set(MODEL_ENTITY.values()) == CANONICAL_ENTITIES

    def test_master_is_owner_entry(self) -> None:
        """GH #326 Task 2: masters HAS a writing owner — MasterService (a
        standalone service whose methods are scenario building blocks, NO
        ``@transactional``) — so ``Master → "masters"`` moved from the
        cascade-only dict to an EXPLICIT pair like Visit/UserSettings.
        The completeness counter does NOT grow: MasterService has no
        ``@transactional`` methods, so the marker walk never yields it."""
        from src.models.master import Master
        from src.services.master import MasterService, get_master_service

        assert getattr(MasterService, "entity_name", None) == "masters"
        assert resolve_entity_name(MasterService) == "masters"
        assert MODEL_ENTITY[Master] == "masters"
        # The factory follows the standalone convention (cached singleton).
        assert get_master_service() is get_master_service()

    def test_user_is_explicit_owner_entry(self) -> None:
        """GH #326 Task 1: users HAS a writing owner — UserService (a
        standalone service whose methods are scenario building blocks, NO
        ``@transactional``) — so ``User → "users"`` is declared as an
        EXPLICIT pair like Visit/UserSettings, not a cascade-only entry.
        The completeness counter does NOT grow: UserService has no
        ``@transactional`` methods, so the marker walk never yields it."""
        from src.models.user import User
        from src.services.user import UserService, get_user_service

        assert getattr(UserService, "entity_name", None) == "users"
        assert resolve_entity_name(UserService) == "users"
        assert MODEL_ENTITY[User] == "users"
        # The factory follows the standalone convention (cached singleton).
        assert get_user_service() is get_user_service()

    def test_join_tables_are_not_canonical(self) -> None:
        """GH #266: staff_positions/master_tags are join tables — emitted
        as-is (mark_changed / FK_MATRIX dispatch), skipped by consumers;
        they must NOT appear in the canonical mirror (like client_tags)."""
        names = set(MODEL_ENTITY.values())
        assert "staff_positions" not in names
        assert "master_tags" not in names

    def test_activities_present_in_map(self) -> None:
        """DoD: activities is present in the entity map."""
        from src.models.activity import Activity

        assert MODEL_ENTITY[Activity] == "activities"
