"""GH #247 — default-deny contract: every ``/api/v1`` route is guarded or public.

Spec §2.6/§3.7: the API is default-deny. This contract walks ``app.routes``
and enforces, for every ``APIRoute`` under ``/api/v1``:

* the route carries an auth dependency (``require_session`` /
  ``require_permission`` anywhere in its dependency tree — decorator-level,
  router-level, or signature-level), **or** its ``(method, normalized path)``
  is in ``PUBLIC_ROUTES``;
* every ``PUBLIC_ROUTES`` entry matches a real route (staleness — a removed
  endpoint must not linger in the allowlist);
* a guarded route is NOT allowlisted (GH #600 Task 2): the walk above is
  blind to «guarded AND allowlisted» — both clauses pass it — so a second
  assert pins that a permission guard always ships with its allowlist
  pruning (no exceptions since #584 — the former /auth/me probe is gone).

Path normalization (the ``src/auth/public.py`` docstring convention): real
routers use entity-specific param names (``{master_id}``, ``{photo_id}``, …)
while ``PUBLIC_ROUTES`` uses the literal ``{id}`` — every ``{...}`` segment
is normalized to ``{id}`` before comparing.

Only ``APIRoute``-declared path operations are walked (spec §2.6): CORS
middleware answers OPTIONS preflights before routing, so they never appear
here (§3.5). ``HEAD`` is dropped from ``route.methods`` when ``GET`` is
present — same handler, same guard, added by Starlette for GET routes.

FastAPI ≥0.141 (the pinned uv.lock version) exposes included routers as
lazy ``_IncludedRouter`` mounts, not flat ``APIRoute`` entries; the walk
resolves them via ``effective_candidates()`` — each candidate is the
materialized path operation with the FULL prefix and the MERGED dependency
list (router-level ``include_context.dependencies`` + decorator-level
``route.dependencies`` — fastapi/routing.py ``from_api_route``). On older
FastAPI, where ``app.routes`` holds plain ``APIRoute`` objects, the same
walker uses them directly.

Domain rules: docs/domain-rules/auth.md (Public Access).
Spec: docs/specs/2026-09-08-auth-design.md §2.6, §2.7, §3.5, §3.7, §7
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

import pytest
from fastapi.routing import APIRoute

from src.auth.permissions import require_session
from src.auth.public import PUBLIC_ROUTES

if TYPE_CHECKING:
    from collections.abc import Iterator

pytestmark = pytest.mark.misc

#: Any ``{param}`` path segment → the allowlist's literal ``{id}``.
_PATH_PARAM = re.compile(r"\{[^{}]+\}")


def _normalize(path: str) -> str:
    """``/api/v1/masters/{master_id}`` → ``/api/v1/masters/{id}``."""
    return _PATH_PARAM.sub("{id}", path)


def _is_auth_depend(call: Any) -> bool:
    """True for the session-guard callables.

    * ``require_session`` — module-level function, identity check;
    * ``require_permission(perm)`` — returns a fresh ``_guard`` closure per
      call, so identity is useless; its qualname is
      ``require_permission.<locals>._guard`` and is stable;
    * ``require_admin`` (GH #263) — module-level async function, identity
      check; a role guard, still an authenticating dependency;
    * ``require_client_session`` (#499 spec §3) — the client-cookie twin
      of ``require_session`` (identity check; authenticates the client
      principal, the role barrier is part of the guard);
    * ``require_any_session`` (#584 spec §4.1/§6) — the combined whoami
      guard (either cookie audience; 401 on an empty role list);
    * ``require_admin_branch`` / ``require_master_branch`` (#584 spec
      §4.3) — the staff-branch admission guards (staff session + branch
      composition; authenticating dependencies of /my/master, /my/admin);
    * ``require_master_data`` (#809) — the master DATA admission guard
      (staff session + role master EXACTLY; authenticating dependency
      of /my/master/activities, /my/master/records).

    ``verify_fetch_metadata`` is deliberately NOT an auth dependency — it
    only rejects cross-site browser fetches and authenticates nobody.
    """
    from src.api.v1.certificate_payments import require_certificate_admin
    from src.auth.permissions import (
        require_admin,
        require_admin_branch,
        require_any_session,
        require_client_session,
        require_master_branch,
        require_master_data,
    )

    if (
        call is require_session
        or call is require_admin
        or call is require_certificate_admin
        or call is require_client_session
        or call is require_any_session
        or call is require_admin_branch
        or call is require_master_branch
        or call is require_master_data
    ):
        return True
    return getattr(call, "__qualname__", "").startswith("require_permission")


def _route_has_auth_dependency(route: Any) -> bool:
    """Search decorator/router-level and signature-level deps."""
    # Decorator + router level (merged by effective_candidates / APIRoute).
    # FastAPI ≥0.141 renamed ``Depends.call`` → ``Depends.dependency``.
    for dep in route.dependencies:
        call = getattr(dep, "dependency", None) or getattr(dep, "call", None)
        if call is not None and _is_auth_depend(call):
            return True
    # Signature level: Depends(...) params of the endpoint (recursive).
    stack: list[Any] = [route.dependant]
    while stack:
        dependant = stack.pop()
        if dependant is not None and _is_auth_depend(dependant.call):
            return True
        stack.extend(d for d in (getattr(dependant, "dependencies", []) or []) if d is not None)
    return False


def _api_v1_routes(app: Any) -> Iterator[Any]:
    """Yield every /api/v1 path operation (APIRoute-like) on the app.

    FastAPI ≥0.141: ``_IncludedRouter.effective_candidates()`` — the
    materialized routes with full prefixes and merged router+decorator
    dependencies. Older FastAPI: plain ``APIRoute`` objects already carry
    the same attributes (``path``, ``methods``, ``dependencies``,
    ``dependant``).

    Candidates without a ``path`` (e.g. a candidate wrapping a nested
    ``_IncludedRouter`` rather than a concrete path operation) are skipped
    — they are containers, not walkable endpoints; every real endpoint
    still surfaces here exactly once via its own mount.
    """
    for route in app.routes:
        candidates = getattr(route, "effective_candidates", None)
        if candidates is not None:
            for candidate in candidates():
                if getattr(candidate, "path", None) and candidate.path.startswith("/api/v1"):
                    yield candidate
        elif isinstance(route, APIRoute) and route.path.startswith("/api/v1"):
            yield route


def _route_methods(route: Any) -> set[str]:
    """Declared methods minus HEAD (Starlette adds HEAD for GET routes)."""
    methods = set(route.methods)
    if "GET" in methods:
        methods.discard("HEAD")
    return methods


class TestDefaultDenyContract:
    #: Guarded routes deliberately ALSO allowlisted: anonymous hits the
    #: guard's 401 — the entry documents the surface, it opens nothing.
    #: EMPTY since #584 (spec §4.5): the sole former exception — the
    #: /auth/me 401-by-design probe — died with the route itself.
    _GUARDED_AND_PUBLIC_OK: frozenset[tuple[str, str]] = frozenset()

    def test_every_api_v1_route_is_guarded_or_allowlisted(self, app) -> None:
        """No /api/v1 APIRoute may be both dependency-free and off-allowlist."""
        violations: list[str] = []
        for route in _api_v1_routes(app):
            if _route_has_auth_dependency(route):
                continue
            for method in sorted(_route_methods(route)):
                if (method, _normalize(route.path)) not in PUBLIC_ROUTES:
                    violations.append(f"{method} {route.path}")
        assert not violations, (
            "Unguarded /api/v1 routes (add an auth dependency or extend "
            f"PUBLIC_ROUTES — spec §2.6/§2.7): {violations}"
        )

    def test_guarded_routes_are_not_allowlisted(self, app) -> None:
        """«Guarded but still allowlisted» — the walk above is blind to the
        combo (a route that is BOTH passes it on either clause).

        GH #600 Task 2: a permission guard added to a formerly public
        route must come with the PUBLIC_ROUTES pruning in the same
        commit — a lingering entry is a stale promise of anonymous
        access. Exceptions only via ``_GUARDED_AND_PUBLIC_OK`` (401-by-
        design probes, documented)."""
        violations: list[str] = []
        for route in _api_v1_routes(app):
            if not _route_has_auth_dependency(route):
                continue
            for method in sorted(_route_methods(route)):
                key = (method, _normalize(route.path))
                if key in PUBLIC_ROUTES and key not in self._GUARDED_AND_PUBLIC_OK:
                    violations.append(f"{method} {route.path}")
        assert not violations, (
            "Guarded /api/v1 routes still present in PUBLIC_ROUTES (a guard "
            "must ship with its allowlist pruning — GH #600): "
            f"{violations}"
        )

    def test_guarded_and_public_exception_map_is_not_stale(self, app) -> None:
        """Every ``_GUARDED_AND_PUBLIC_OK`` entry is a real guarded route
        that is really allowlisted (a fixed route must not linger)."""
        real_guarded_public: set[tuple[str, str]] = set()
        for route in _api_v1_routes(app):
            if not _route_has_auth_dependency(route):
                continue
            for method in sorted(_route_methods(route)):
                key = (method, _normalize(route.path))
                if key in PUBLIC_ROUTES:
                    real_guarded_public.add(key)
        stale = sorted(self._GUARDED_AND_PUBLIC_OK - real_guarded_public)
        assert not stale, (
            f"Stale _GUARDED_AND_PUBLIC_OK entries (no guarded+allowlisted "
            f"route behind them): {stale}"
        )

    def test_public_routes_allowlist_has_no_stale_entries(self, app) -> None:
        """Every PUBLIC_ROUTES entry must match a real /api/v1 route."""
        real = {
            (method, _normalize(route.path))
            for route in _api_v1_routes(app)
            for method in _route_methods(route)
        }
        stale = sorted(set(PUBLIC_ROUTES) - real)
        assert not stale, (
            f"Stale PUBLIC_ROUTES entries (no matching route): {stale}"
        )

    def test_api_v1_surface_is_nonempty(self, app) -> None:
        """Sanity: the walk actually sees routes (guards against app changes)."""
        assert sum(1 for _ in _api_v1_routes(app)) > 10
