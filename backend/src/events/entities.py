"""GH #239 — canonical entity names for the invalidation channel (spec §3.4).

One map ``MODEL_ENTITY: model class → entity name`` (snake-case plural =
``__tablename__``). Built by an import-walk over every module in
``src/services/``, calling each zero-arg ``get_*_service()`` factory and
reading the instance's ``_model`` (constructors are dependency-free: stateless
repos + model/schema classes). Most factories are ``@lru_cache`` singletons,
so the walk reuses live instances; ``get_user_settings_service`` is NOT
cached — the walk invokes it once per process and discards the instance,
which is harmless (constructor is dependency-free).

``_model`` is an INSTANCE attribute (set in ``GenericService.__init__``), so a
service CLASS cannot be resolved through it directly — the walk therefore also
records ``_SERVICE_ENTITY: service class → entity name`` as the class-level
fallback used by :func:`resolve_entity_name`.

Two deviations from a pure walk, spec-mandated (§3.3/§3.4):

* the standalone services (``VisitService``/``UserSettingsService``/
  ``UserService``/``MasterService``) declare ``entity_name`` explicitly
  (no ``_model`` — spec §1 trap); their models are still mapped here so
  the map stays uniformly model-keyed. GH #326 Task 1: ``users`` HAS a
  writing owner now — ``UserService`` (scenario building blocks only, no
  ``@transactional`` methods) — so ``User → "users"`` moved from the
  cascade-only dict to an EXPLICIT pair; the walk still cannot derive
  it (no ``@transactional`` methods → no marker, and no
  ``GenericService`` base → skipped by the ``isinstance`` filter), the
  explicit entry is the owner declaration. GH #326 Task 2: ``masters``
  followed — ``MasterService`` is its writing owner now (same
  scenario-blocks-only shape), ``Master → "masters"`` left the
  cascade-only dict the same way.

GH #266, former cascade-only note (superseded by #326 Tasks 1/2): the
old masters CRUD service had collapsed into the read-only view
functions (``list_masters_view`` / ``list_all_masters_view`` — free
functions since GH #217 Task 2); the extension table was written only
by ``StaffService`` cascades calling ``mark_changed("masters")``
explicitly. Both deviations are closed now — every canonical entity
has a writing owner again.

Join tables are DELIBERATELY non-canonical (GH #266 decision): the M2M
tables ``staff_positions`` and ``master_tags`` have no Table entry in
MODEL_ENTITY. They ARE emitted on the wire as-is — ``staff.py`` calls
``mark_changed("staff_positions")`` for position-link writes, and
``master_tags`` rides the FK_MATRIX dispatcher in ``generic.py`` — exactly
like the pre-existing ``client_tags``/``record_tags`` join tables: consumers
skip unknown entity names at runtime (frontend: ``distinctFamilies`` skip +
dev log; spec §5). Do NOT add Table objects here: no service owns a join
table, and canonicalizing them would force fake families into every mirror.

``tariffs`` etc. join automatically if a service for them ever appears — the
import-walk decides, not a hand-typed list.

Task 3 note: completeness discovery will move to ``@transactional``-marker
introspection; this map + resolver stay the source of truth.

.. WARNING:: IMPORT CYCLE HAZARD
    This module imports ``src.services.generic`` (and, via the walk at module
    import time, EVERY module under ``src/services/``) at top level. If
    ``src/services/decorators.py`` — or ANY module under ``src/services/`` —
    imports this module at ITS top level, a hard import cycle forms
    (``decorators → entities → src.services.generic`` partially initialized)
    and the app crashes with ``AttributeError``/``ImportError`` at boot.
    Consumers inside ``src/services/`` MUST import lazily — a function-level
    ``from src.events.entities import resolve_entity_name`` inside the
    wrapper, never at module top.
"""

from __future__ import annotations

import importlib
import inspect
import pkgutil
from typing import TYPE_CHECKING, Any, cast

import src.services
from src.models.account_operation import AccountOperation
from src.models.master import Master
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.user import User
from src.models.user_settings import UserSettings
from src.models.visit import Visit
from src.notification.models import NotificationTask
from src.services.generic import GenericService

# Standalone services (explicit entity_name) — not GenericService
# subclasses, no _model. VisitService/UserSettingsService carry
# @transactional methods; UserService (#326 T1) and MasterService
# (#326 T2) are scenario-blocks-only.
from src.services.master import MasterService
from src.services.user import UserService
from src.services.user_settings import UserSettingsService
from src.services.visit import VisitService

if TYPE_CHECKING:
    from collections.abc import Iterator

# No cascade-only entities remain (spec §3.3): ``User`` left in #326
# Task 1 and ``Master`` in Task 2 — both have writing owners now
# (UserService / MasterService, scenario-blocks-only). The dict stays
# as the extension point for any future cascade-only model.
_CASCADE_ONLY_MODEL_ENTITY: dict[type, str] = {}


def _iter_service_modules() -> Iterator[Any]:
    """Import and yield every module in ``src/services/`` (import-walk)."""
    for mod_info in pkgutil.iter_modules(src.services.__path__):
        yield importlib.import_module(f"src.services.{mod_info.name}")


def _factory_functions(module: Any) -> Iterator[Any]:
    """Yield zero-arg ``get_*_service()`` factories defined or re-exported in a module.

    Duplicate calls are harmless: most factories are ``@lru_cache``
    singletons (``get_user_settings_service`` is uncached), and either way
    the walk invokes each factory once per process; construction is
    dependency-free, so even duplicate instances would be harmless.
    """
    for name, obj in vars(module).items():
        if (
            name.startswith("get_")
            and name.endswith("_service")
            and callable(obj)
            and not inspect.signature(obj).parameters
        ):
            yield obj


def _build_maps() -> tuple[dict[type, str], dict[type, str]]:
    """Walk services; return ``(MODEL_ENTITY, _SERVICE_ENTITY)``.

    MODEL_ENTITY — model class → entity name (canonical form, spec §3.4).
    _SERVICE_ENTITY — service class → entity name (class-level resolver
    fallback; ``_model`` exists only on instances).
    """
    model_entity: dict[type, str] = {}
    service_entity: dict[type, str] = {}
    for module in _iter_service_modules():
        for factory in _factory_functions(module):
            instance = factory()
            if not isinstance(instance, GenericService):
                continue  # e.g. HealthService (read-only, not transactional)
            model = getattr(instance, "_model", None)
            if isinstance(model, type):
                name = str(cast("Any", model).__tablename__)
                model_entity[model] = name
                service_entity[type(instance)] = name
    # Standalone services: no _model — their models mapped explicitly so the
    # map stays uniformly model-keyed; the services themselves resolve via their
    # entity_name ClassVar. Names are DERIVED from the canonical sources
    # (service ``entity_name`` / model ``__tablename__``), not string literals
    # — the triplication cannot drift. GH #326 Task 1: UserService joins the
    # explicit-pair club (value "users" unchanged); Task 2: MasterService
    # follows (value "masters" unchanged). Neither has @transactional
    # methods, so the completeness marker walk does not grow.
    model_entity[Visit] = cast("Any", Visit).__tablename__
    model_entity[UserSettings] = cast("Any", UserSettings).__tablename__
    model_entity[User] = cast("Any", User).__tablename__
    model_entity[Master] = cast("Any", Master).__tablename__
    # #486: manual resend writes this model through the scenario service.
    # It has no zero-argument GenericService factory for the import walk.
    model_entity[NotificationTask] = cast("Any", NotificationTask).__tablename__
    # #913 (the #850 pattern): the immutable ledger row — written by the
    # account service through EXPLICIT audit marks (entity
    # "account_operations"), no GenericService factory of its own for
    # the import walk.
    model_entity[AccountOperation] = cast("Any", AccountOperation).__tablename__
    # #913: commission periods ride PaymentMethodService's repository
    # writes (the persist shape is passed explicitly — no factory of
    # their own); the mapping keeps the ``payment_method_commissions``
    # journal entity name resolvable for the signature/registry.
    model_entity[PaymentMethodCommission] = cast(
        "Any", PaymentMethodCommission
    ).__tablename__
    service_entity[VisitService] = VisitService.entity_name
    service_entity[UserSettingsService] = UserSettingsService.entity_name
    service_entity[UserService] = UserService.entity_name
    service_entity[MasterService] = MasterService.entity_name
    # Cascade-only entities (spec §3.3): written by other services'
    # cascades, no own service — merge last. EMPTY since #326 Tasks 1/2.
    model_entity.update(_CASCADE_ONLY_MODEL_ENTITY)
    return model_entity, service_entity


# CAUTION — import-cycle hazard: this walk imports every module in
# src/services/ at module import time. No module under src/services/ may
# import src.events.entities at top level (decorators → entities →
# src.services.generic partially-initialized = hard cycle). See the module
# docstring WARNING; src/services/ consumers must import lazily.
MODEL_ENTITY, _SERVICE_ENTITY = _build_maps()


def resolve_entity_name(service_cls: Any) -> str | None:
    """Resolve the canonical entity name for a service class (or instance).

    Declared explicitly (standalone services) wins; otherwise the model map
    decides — directly when ``_model`` is reachable (instance), else via the
    walk-recorded service-class map (class). ``None`` for unknown classes.
    """
    if name := getattr(service_cls, "entity_name", None):
        return str(name)
    model = getattr(service_cls, "_model", None)
    if isinstance(model, type):
        return MODEL_ENTITY.get(model)
    cls = service_cls if isinstance(service_cls, type) else type(service_cls)
    return _SERVICE_ENTITY.get(cls)
