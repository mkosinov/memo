"""GH #263 T7 — scope-coverage contract: every master-readable ``/api/v1``
route either passes through the scope layer or is explicitly allowlisted.

Above the per-entity suites (T2–T5) this contract closes the LOOPHOLE the
point tests cannot: a NEW route added to a master-readable router without
scope wiring must fail here. Mirrors the #247 default-deny contract
(``test_auth_contract.py`` walks the same route tree for auth guards).

Two allowlists, both staleness-checked against the live route table:

* ``SCOPE_WIRED_ROUTERS`` — routers whose master-readable read paths are
  narrowed server-side by ``get_scope`` / ``get_optional_scope`` through
  the service scope layer (activities, records, clients, visitors, visits,
  payments, photos);
* ``ALLOWED_UNSCOPED`` — exact ``(METHOD, normalized path)`` entries that a
  master may reach WITHOUT scope, each with a one-line justification:
  dictionary reads (masters/locations/services/tags — reference data, not
  master-owned), the auth surface, own-data endpoints (``/my``,
  ``/user-settings``), public surfaces (health) and the
  SSE transport (``/events`` — a transport, not an entity).

A route in a scope-wired router that is NOT a read path (mutations carry
their own gates: permission, admin role, or scope-in-service owner checks)
is covered by ``UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS`` — the mutation
entries are either permission-gated (master 403) or scope-checked in the
service layer by T2–T5; the CONTRACT only demands an explicit decision for
every route, not that the decision is always «scope».

Path normalization follows the ``src/auth/public.py`` convention: every
``{...}`` segment becomes ``{id}``.

404-fast-path (spec D1: «чужое ≈ не существует»): the second contract pins
that for every master-readable point-get the FOREIGN id and a MISSING id
return the SAME status code (404) — an owner probe must not leak 403 or a
200. Status-equality only, per plan wording (query-count pinning lives in
``test_list_activities_query_count.py``).

Spec: docs/specs/2026-09-10-master-role-design.md (Scope-слой, D1)
Domain rules: docs/domain-rules/auth.md (Per-master data scoping #263)
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

import pytest
from fastapi.routing import APIRoute

if TYPE_CHECKING:
    from collections.abc import Iterator

pytestmark = pytest.mark.misc

#: Routers whose reads go through the scope layer (``get_scope`` /
#: ``get_optional_scope`` → service ``master_key`` filters). Module names
#: relative to ``src/api/v1``.
SCOPE_WIRED_ROUTERS: frozenset[str] = frozenset({
    "activities",  # T2: list kwargs + get_scoped (optional scope — staff-only since #600)
    "records",     # T2: list/view stmt-builder + get_scoped (+ create gate)
    "clients",     # T3: EXISTS-scope list + get_scoped + mask + /get
    "visitors",    # T2: visibility predicate + get_scoped gates
    "visits",      # T2: visit → record → activity predicates + gates
    "payments",    # T4: stmt-builder + get_scoped + totals filter
    # #850: the cashbox directory — every route sits behind
    # ``require_permission`` (admin for the directory/operations, the
    # payments:read shared guard shape), so there is no per-master
    # narrowing to wire: the router is scope-CLASSIFIED, its reads are
    # permission-guarded (factual classification, not a new permission
    # decision).
    "cashboxes",
    "photo_library",
    "photos",      # T5: EXISTS-scope + get_scoped
    # GH #809: the master DATA contract (/my/master/activities, /records)
    # — narrowed by the router's own master-data scope dependency (ONE
    # session resolve with the guard; see _route_has_scope_dependency).
    "my_master_data",
    "certificate_payments",
})

#: The exact scope-narrowed routes per wired router — pinned BOTH ways
#: (a route loses its ``get_scope``/``get_optional_scope`` wiring → the
#: staleness test fails; a route disappears → the staleness test fails).
#: The scope dependency sits in the endpoint SIGNATURE (not in
#: ``route.dependencies``), so the only honest contract is enumeration:
#: these are the routes whose behavior T2–T5 pin per entity.
SCOPE_WIRED_ROUTES: dict[str, dict[tuple[str, str], str]] = {
    "locations": {
        ("PUT", "/api/v1/locations/{id}/print-logo-from-library/{id}"): "locations:write and scoped media selection",
        ("PUT", "/api/v1/locations/{id}/print-template"): "locations:write and scoped media selection",
        ("POST", "/api/v1/locations/{id}/print-template/preview"): "locations:write and scoped media selection",
    },
    "certificate_payments": {
        ("GET", "/api/v1/records/{id}/certificate-payments"): "record ownership and payment read permission",
    },
    "activities": {
        ("GET", "/api/v1/activities"): (
            "staff-only list since #600 Task 2 (activities:read); "
            "get_optional_scope → master narrowing (T2)"
        ),
        ("GET", "/api/v1/activities/{id}"): (
            "staff-only get since #600 Task 2 (activities:read); "
            "get_optional_scope + get_scoped (T2)"
        ),
    },
    "records": {
        ("GET", "/api/v1/records"): "get_scope → scoped stmt (T2)",
        ("GET", "/api/v1/records/view"): "get_scope → scoped view stmt (T2)",
        ("GET", "/api/v1/records/{id}"): "get_scope + get_scoped (T2)",
        ("POST", "/api/v1/records"): "public booking, get_optional_scope parent gate (T2)",
        ("POST", "/api/v1/records/quick"): "get_scope + activity owner gate",
    },
    "clients": {
        ("GET", "/api/v1/clients"): "get_scope → EXISTS-scope (T3)",
        ("GET", "/api/v1/clients/get"): "get_scope → scope-free search + MASK (T3/D3/D4)",
        ("GET", "/api/v1/clients/{id}"): "get_scope + get_scoped + mask (T3)",
        ("GET", "/api/v1/clients/{id}/visitors"): "get_scope + get_scoped gate (T3-fix)",
    },
    "visitors": {
        ("GET", "/api/v1/visitors"): "get_scope → visibility predicate (T2)",
        ("GET", "/api/v1/visitors/{id}"): "get_scope + get_scoped (T2)",
    },
    "visits": {
        ("GET", "/api/v1/visits"): "get_scope → visit→record→activity predicate (T2)",
        ("GET", "/api/v1/visits/{id}"): "get_scope + get_scoped (T2)",
    },
    "payments": {
        ("GET", "/api/v1/payments"): "get_scope → scoped stmt (T4)",
        ("GET", "/api/v1/payments/totals"): "get_scope → totals filter (T4)",
        ("GET", "/api/v1/payments/{id}"): "get_scope + get_scoped (T4)",
    },
    "photos": {
        ("GET", "/api/v1/photos"): "get_optional_scope → EXISTS-scope (T5)",
        ("GET", "/api/v1/photos/{id}"): "get_scope + get_scoped (T5)",
        ("GET", "/api/v1/photos/{id}/file/{id}"): "Photo ownership scope before file delivery",
    },
    "photo_library": {
        ("GET", "/api/v1/photo-library"): "purpose and master visibility before pagination",
        ("POST", "/api/v1/photo-library/upload"): "purpose, staff author and current scope",
        ("GET", "/api/v1/photo-library/files/{id}/preview"): "same scope as directory listing",
        ("GET", "/api/v1/photo-library/legacy/{id}/preview"): "legacy Photo ownership scope",
    },
    # GH #809 — the master data contract: scope rides the router's
    # ``_master_data_key`` dependency (``resolve_scope`` on the guard's
    # already-resolved principal — deliberately NOT a second
    # ``require_session`` resolve via ``get_scope``).
    "my_master_data": {
        ("GET", "/api/v1/my/master/activities"): (
            "#809: role-master-only guard + master-data scope key → "
            "master_id equality filter (the schedule source switch)"
        ),
        ("GET", "/api/v1/my/master/records"): (
            "#809: role-master-only guard + master-data scope key → "
            "scoped stmt (REQUIRED date range, own records only)"
        ),
        ("GET", "/api/v1/my/master/records/{id}"): (
            "#809: role-master-only guard + owner probe — the 403/404 "
            "split (foreign → 403, missing → 404; the temporary "
            "exception in docs/domain-rules/auth.md)"
        ),
    },
}

#: ``(METHOD, normalized path)`` a master may reach WITHOUT scope.
#: Every entry carries a one-line justification; staleness is checked
#: against the live route table (a removed endpoint must not linger).
ALLOWED_UNSCOPED: dict[tuple[str, str], str] = {
    # Payroll ownership follows the account-to-staff link and approved snapshots.
    # This is enforced by payroll_runs.scope, independently of schedule scope.
    ("GET", "/api/v1/payroll/runs"): "Admin sees all; staff sees only approved runs with their own snapshot",
    ("GET", "/api/v1/payroll/runs/{id}"): "Admin sees all; staff sees only their own approved timesheet",
    ("POST", "/api/v1/payroll/runs"): "Admin-only payroll period calculation",
    ("POST", "/api/v1/payroll/runs/{id}/recalculate"): "Admin-only payroll recalculation",
    ("POST", "/api/v1/payroll/runs/{id}/approve"): "Admin-only payroll approval",
    ("DELETE", "/api/v1/payroll/runs/{id}"): "Admin-only revision-checked draft deletion",
    ("GET", "/api/v1/payroll/assignments/{id}"): "Admin-only staff payroll assignment history",
    ("GET", "/api/v1/payroll/assignments/{id}/effective"): "Admin-only effective staff payroll assignment",
    ("POST", "/api/v1/payroll/assignments/{id}"): "Admin-only staff payroll assignment creation",
    ("GET", "/api/v1/payroll/rules"): "Admin-only payroll rules",
    ("GET", "/api/v1/payroll/rules/{id}/versions"): "Admin-only version history",
    ("POST", "/api/v1/payroll/rules"): "Admin-only rule creation",
    ("POST", "/api/v1/payroll/rules/{id}/draft"): "Admin-only draft creation",
    ("PUT", "/api/v1/payroll/rules/{id}/draft"): "Admin-only draft update",
    ("DELETE", "/api/v1/payroll/rules/{id}/draft"): "Admin-only revision-checked draft deletion",
    ("POST", "/api/v1/payroll/rules/{id}/publish"): "Admin-only publication",
    ("POST", "/api/v1/records/{id}/certificate-payments"): "administrator-only certificate route (#924)",
    ("POST", "/api/v1/records/{id}/certificate-payments/{id}/reverse"): "administrator-only certificate route (#924)",
    ("GET", "/api/v1/certificates"): "administrator-only certificate route (#924)",
    ("POST", "/api/v1/certificates/generate-number"): "administrator-only certificate route (#924)",
    ("POST", "/api/v1/certificates"): "administrator-only certificate route (#924)",
    ("GET", "/api/v1/certificates/shop-payment-reconciliation"): "administrator-only bank reconciliation (#922)",
    ("POST", "/api/v1/certificates/shop-payment-reconciliation/{id}"): "administrator-only bank reconciliation mutation (#922)",
    ("GET", "/api/v1/certificates/settings"): "administrator-only certificate route (#924)",
    ("PATCH", "/api/v1/certificates/settings"): "administrator-only certificate route (#924)",
    ("PATCH", "/api/v1/certificates/settings/offers/{id}"): "administrator-only certificate route (#924)",
    ("GET", "/api/v1/certificates/{id}"): "administrator-only certificate route (#924)",
    ("GET", "/api/v1/certificates/{id}/operations"): "administrator-only certificate route (#924)",
    # GH #825: staff account attach endpoints are administrator-only writes;
    # the staff module has no master-owned read paths and these routes use the
    # standard write permission guard.
    ("POST", "/api/v1/staff/{id}/account/preview"): "administrator-only account preview (#825)",
    ("POST", "/api/v1/staff/{id}/account"): "administrator-only account attach (#825)",
    # GH #486: all three notification routes require admin; master scope does not apply.
    ("GET", "/api/v1/notifications/deliveries"): "administrator-only delivery journal (#486)",
    ("GET", "/api/v1/notifications/deliveries/{id}"): "administrator-only delivery detail (#486)",
    ("POST", "/api/v1/notifications/send"): "administrator-only manual send (#486)",
    ("GET", "/api/v1/notifications/templates"): "administrator-only template list (#592)",
    ("POST", "/api/v1/notifications/templates/preview"): "administrator-only template preview (#592)",
    ("POST", "/api/v1/notifications/templates"): "administrator-only template create (#592)",
    ("PUT", "/api/v1/notifications/templates/{id}"): "administrator-only template update (#592)",
    ("DELETE", "/api/v1/notifications/templates/{id}"): "administrator-only template delete (#592)",
    # GH #818: stop-crane settings and queue clear — same notifications
    # router-level require_admin as the #486/#592 routes above.
    ("GET", "/api/v1/notifications/settings"): "administrator-only stop-crane settings (#818)",
    ("PATCH", "/api/v1/notifications/settings"): "administrator-only stop-crane pause toggle (#818)",
    ("POST", "/api/v1/notifications/queue/clear"): "administrator-only queue clear (#818)",
    # ── Dictionary reads: reference data, no master-owned rows ──
    ("GET", "/api/v1/masters"): "dictionary read (acting masters, masters:read)",
    ("GET", "/api/v1/masters/all"): "dictionary read (masters:read)",
    # GH #601 staleness cleanup (#606 Task 3.2): the bare location
    # rationales lost the word "public" — the routes are NOT anonymous
    # since #601 (locations:read guards); the public vitrine is the
    # /public/locations entry below, with its own justification.
    ("GET", "/api/v1/locations"): "dictionary read (locations:read)",
    ("GET", "/api/v1/locations/{id}"): "dictionary read (locations:read)",
    ("GET", "/api/v1/locations/all"): "dictionary read (locations:read)",
    ("GET", "/api/v1/locations/{id}/print-logos/{id}"): "location branding read (locations:read)",
    ("GET", "/api/v1/locations/print-schedule"): "admin-only print export (#919)",
    ("GET", "/api/v1/locations/print-schedule/labels"): "admin-only shared print labels (#951)",
    ("GET", "/api/v1/locations/print-schedule/labels/defaults"): "admin-only print label defaults (#951)",
    ("PUT", "/api/v1/locations/print-schedule/labels"): "admin-only shared print label editing (#951)",
    ("GET", "/api/v1/services"): "dictionary read (services:read)",
    ("GET", "/api/v1/services/{id}"): "dictionary read (services:read)",
    ("GET", "/api/v1/services/all"): "dictionary read (services:read)",
    # GH #606 Task 3.2: the tags rationales lost the word "public" —
    # the bare GETs are NOT anonymous anymore (tags:read guards, like
    # masters/services above since Task 3.1); tags have no showcase of
    # their own.
    ("GET", "/api/v1/tags"): "dictionary read (tags:read)",
    ("GET", "/api/v1/tags/{id}"): "dictionary read (tags:read)",
    ("GET", "/api/v1/tags/all"): "dictionary read (tags:read)",
    # ── ADR-015 public showcase: anonymous by design ──
    ("GET", "/api/v1/shop/offers"): "administrator-only catalog (#917)",
    ("POST", "/api/v1/shop/offers"): "administrator-only catalog creation (#917)",
    ("PATCH", "/api/v1/shop/offers/{id}"): "administrator-only catalog editing (#917)",
    ("GET", "/api/v1/public/shop/paintings"): "anonymous published painting catalog (#917)",
    ("GET", "/api/v1/public/shop/paintings/{id}/photos/{id}/file/{id}"): "checks public painting and media linkage (#917)",
    ("GET", "/api/v1/public/shop/offers"): "public catalog of published offers (#921)",
    ("POST", "/api/v1/public/shop/orders"): "anonymous checkout with server-validated offers and Origin check (#921)",
    ("POST", "/api/v1/public/shop/orders/{id}/pay"): "shop payment route with checkout-key or gateway signature verification (#922)",
    ("POST", "/api/v1/public/shop/orders/{id}/payment-status"): "shop payment route with checkout-key or gateway signature verification (#922)",
    ("POST", "/api/v1/public/shop/modulbank/callback"): "shop payment route with checkout-key or gateway signature verification (#922)",
    ("GET", "/api/v1/public/photos/{id}/file/{id}"): "public gallery publication predicate",
    ("GET", "/api/v1/my/client/photos/{id}/file/{id}"): "client session and Photo ownership",
    ("GET", "/api/v1/public/photos"): "public showcase (ADR-015): forced is_public=True, minimal schema, unscoped by design",
    ("GET", "/api/v1/public/activities"): "public schedule showcase (ADR-015/#600): is_private IS NOT TRUE, minimal schema, unscoped by design",
    ("GET", "/api/v1/public/locations"): "public dictionary (ADR-015/#601): active + is_public rows only, minimal schema, unscoped by design",
    ("GET", "/api/v1/public/masters"): "public dictionary (ADR-015/#606): acting masters only (masters.is_active), minimal schema, unscoped by design",
    ("GET", "/api/v1/public/services"): "public dictionary (ADR-015/#606): active + is_public services only, minimal schema, unscoped by design",
    ("GET", "/api/v1/public/individual-booking-options"): "public dictionary (ADR-015/#761): services eligible for the site individual booking + schedule rules, minimal schema, unscoped by design",
    ("GET", "/api/v1/public/pay"): "anonymous redirect to the configured location payment page",
    ("HEAD", "/api/v1/public/pay"): "headers of the anonymous location payment redirect",
    # ── System / transport ──
    ("GET", "/api/v1/health"): "system probe, anonymous",
    ("GET", "/api/v1/events"): "SSE transport, require_session — not entity data",
    # ── Auth surface: resolves the session itself, no scope needed ──
    ("POST", "/api/v1/auth/login"): "auth surface (anonymous by design)",
    ("POST", "/api/v1/auth/logout"): "auth surface (own session teardown)",
    # ADR-015 (#584, spec §4.5): ("GET", "/api/v1/auth/me") was removed
    # with the route — the own-principal surface is the /my entries above.
    ("POST", "/api/v1/auth/change-password"): "auth surface (own password, require_session)",
    # ── Public password setup (#348 §5/§7): anonymous by design — the
    #    authority is the one-time token; no session, no master scope. ──
    ("POST", "/api/v1/auth/password-setup/validate"): "public token probe (#348 §7) — token authority",
    ("POST", "/api/v1/auth/password-setup"): "public one-time consume (#348 §7) — token authority",
    # ── Public OTP pair (#499 §4.2): anonymous by design — the authority
    #    is the rate-limited one-time code; verify issues the CLIENT
    #    session cookie (own-cabinet surface, no master scope). ──
    ("POST", "/api/v1/auth/otp/request"): "public OTP request (#499 §4.2) — code authority, anonymous by design",
    ("POST", "/api/v1/auth/otp/verify"): "public OTP verify (#499 §4.2) — code authority; issues the client session",
    # ── Client-auth callcheck (#593 spec §Реестр/§Эндпоинты): anonymous
    #    by design — the method registry is a read-only availability
    #    list; initiate's authority is the rate-limited one-time check
    #    handle. No session, no master scope. ──
    ("GET", "/api/v1/auth/methods"): "client-auth method registry (#593 §Реестр) — read-only availability, anonymous",
    ("POST", "/api/v1/auth/call/initiate"): "public callcheck initiate (#593 §Эндпоинты) — check authority, anonymous by design",
    ("POST", "/api/v1/auth/call/status"): "public callcheck poll (#593 §Эндпоинты) — one-time handle authority; confirmed issues the client session",
    ("POST", "/api/v1/auth/call/dev-done"): "public dev imitation (#593 §Эндпоинты) — resolver-gated (404 unless dev transport), handle authority",
    # ── Own-data endpoints: per-user rows keyed by the session user ──
    ("GET", "/api/v1/my"): "whoami (#584 §4.1) — either session, account data + role list",
    # Staff branches (#584 §4.3; the GH #262 profile re-homed): the branch
    # guards admit by role/section composition, rows are keyed by the
    # session user — per-user, not master-scoped.
    ("GET", "/api/v1/my/master"): "own profile, master branch (#584 §4.3) — per-user",
    ("PUT", "/api/v1/my/master"): "own profile write, master branch (#584 §4.3)",
    ("POST", "/api/v1/my/master/avatar"): "own avatar upload, master branch (#262/#584 §4.3)",
    ("GET", "/api/v1/my/admin"): "own profile, admin branch (#584 §4.3) — per-user",
    ("PUT", "/api/v1/my/admin"): "own profile write, admin branch (#584 §4.3)",
    ("POST", "/api/v1/my/admin/avatar"): "own avatar upload, admin branch (#262/#584 §4.3)",
    # Client cabinet (#499 §4.3/§5, #513 reads; ADR-015 #584 moved the
    # surface under the /my/client/* branch): the router binds
    # require_client_session (memo_client_session, role=client) —
    # own-card data/booking/reads, per-user, not master-scoped.
    ("GET", "/api/v1/my/client"): "client cabinet (#499 §4.3) — client session, own card",
    ("PUT", "/api/v1/my/client"): "client self-rename (#759) — client session, own card rename",
    ("POST", "/api/v1/my/client/records"): "client booking (#499 §5) — client session, own-card booking",
    ("POST", "/api/v1/my/client/individual-bookings"): "client individual booking (#761 §3) — client session, own-card booking",
    ("GET", "/api/v1/my/client/records"): "client cabinet read (#513) — client session, own records",
    ("GET", "/api/v1/my/client/photos"): "client cabinet read (#513) — client session, own photos",
    ("GET", "/api/v1/my/client/payments"): "client cabinet read (#513) — client session, payments of own records",
    # ── Own settings under the «my» branches (#584 §4.4; the former
    #    /api/v1/user-settings island re-homed): rows are keyed by the
    #    session user — per-user, not master-scoped. The master branch
    #    is the master's own surface; the admin branch guard 403s a
    #    non-admin master; the client branch is the client session's
    #    own surface (a staff cookie is 401 there). ──
    ("GET", "/api/v1/my/master/settings"): "own settings, master branch (#584 §4.4) — per-user",
    ("POST", "/api/v1/my/master/settings"): "own settings, master branch (#584 §4.4) — per-user",
    ("PUT", "/api/v1/my/master/settings"): "own settings, master branch (#584 §4.4) — per-user",
    ("PATCH", "/api/v1/my/master/settings"): "own settings, master branch (#584 §4.4) — per-user",
    ("DELETE", "/api/v1/my/master/settings/{id}"): "own settings, master branch (#584 §4.4) — per-user",
    ("GET", "/api/v1/my/admin/settings"): "own settings, admin branch (#584 §4.4) — branch guard 403 for a non-admin master",
    ("POST", "/api/v1/my/admin/settings"): "own settings, admin branch (#584 §4.4) — branch guard 403",
    ("PUT", "/api/v1/my/admin/settings"): "own settings, admin branch (#584 §4.4) — branch guard 403",
    ("PATCH", "/api/v1/my/admin/settings"): "own settings, admin branch (#584 §4.4) — branch guard 403",
    ("DELETE", "/api/v1/my/admin/settings/{id}"): "own settings, admin branch (#584 §4.4) — branch guard 403",
    ("GET", "/api/v1/my/client/settings"): "own settings, client branch (#584 §4.4) — client session only, 401 for staff",
    ("POST", "/api/v1/my/client/settings"): "own settings, client branch (#584 §4.4) — client session only, 401 for staff",
    ("PUT", "/api/v1/my/client/settings"): "own settings, client branch (#584 §4.4) — client session only, 401 for staff",
    ("PATCH", "/api/v1/my/client/settings"): "own settings, client branch (#584 §4.4) — client session only, 401 for staff",
    ("DELETE", "/api/v1/my/client/settings/{id}"): "own settings, client branch (#584 §4.4) — client session only, 401 for staff",
    # ── Admin-only surfaces: master holds NO permission token for these
    #    (ROLE_PERMISSIONS has no staff/positions/materials/:write entries)
    #    → the permission gate answers 403 before scope would ever run.
    ("GET", "/api/v1/staff"): "staff:read — master has no token → 403",
    ("GET", "/api/v1/staff/{id}"): "staff:read → 403",
    ("GET", "/api/v1/staff/all"): "staff:read → 403",
    ("POST", "/api/v1/staff"): "staff:write → 403",
    ("PUT", "/api/v1/staff/{id}"): "staff:write → 403",
    ("PATCH", "/api/v1/staff/{id}"): "staff:write → 403",
    ("DELETE", "/api/v1/staff/{id}"): "staff:write → 403",
    ("POST", "/api/v1/staff/{id}/archive"): "staff:write → 403",
    ("POST", "/api/v1/staff/{id}/restore"): "staff:write → 403",
    ("GET", "/api/v1/positions"): "positions:read — master has no token → 403",
    ("GET", "/api/v1/positions/{id}"): "positions:read → 403",
    ("GET", "/api/v1/positions/all"): "positions:read → 403",
    ("POST", "/api/v1/positions"): "positions:write → 403",
    ("PUT", "/api/v1/positions/{id}"): "positions:write → 403",
    ("PATCH", "/api/v1/positions/{id}"): "positions:write → 403",
    ("DELETE", "/api/v1/positions/{id}"): "positions:write → 403",
    # GH #599: the specialties dictionary — admin-only, the positions/
    # materials pattern (ROLE_PERMISSIONS carries no specialties:* for
    # master → the permission gate answers 403 before scope would run).
    ("GET", "/api/v1/specialties"): "specialties:read — master has no token → 403",
    ("GET", "/api/v1/specialties/all"): "specialties:read → 403",
    ("POST", "/api/v1/specialties"): "specialties:write → 403",
    ("PATCH", "/api/v1/specialties/{id}"): "specialties:write → 403",
    ("DELETE", "/api/v1/specialties/{id}"): "specialties:write → 403",
    ("GET", "/api/v1/materials"): "materials:read — master has no token → 403",
    ("GET", "/api/v1/materials/{id}"): "materials:read → 403",
    ("GET", "/api/v1/materials/all"): "materials:read → 403",
    ("POST", "/api/v1/materials"): "materials:write → 403",
    ("PUT", "/api/v1/materials/{id}"): "materials:write → 403",
    ("PATCH", "/api/v1/materials/{id}"): "materials:write → 403",
    ("DELETE", "/api/v1/materials/{id}"): "materials:write → 403",
    ("POST", "/api/v1/materials/{id}/archive"): "materials:write → 403",
    ("POST", "/api/v1/materials/{id}/restore"): "materials:write → 403",
    # ── Audit journal (#344 §6): require_admin role gate — masters 403
    #    at the guard itself; no master-scope layer exists or is needed. ──
    ("GET", "/api/v1/audit-logs"): "admin-only journal (#344 §6) — require_admin → 403",
    ("GET", "/api/v1/audit-logs/authors"): "admin-only journal (#344 §6) — require_admin → 403",
    # ── Users vertical (#348 §7): require_admin role gate — masters 403
    #    at the guard itself; accounts are admin-managed, no master scope. ──
    ("PATCH", "/api/v1/users/{id}"): "admin-only phone edit (#348 §7) — require_admin → 403",
    ("POST", "/api/v1/users/{id}/password-link"): "admin-only link issue (#348 §7) — require_admin → 403",
    # ── Dictionary mutations: :write tokens master lacks → 403 ──
    # (masters.py is read-only since #266 D8 — no write routes exist there)
    ("POST", "/api/v1/locations"): "locations:write → 403",
    ("PUT", "/api/v1/locations/reorder"): "locations:write → 403",
    ("PUT", "/api/v1/locations/{id}"): "locations:write → 403",
    ("PATCH", "/api/v1/locations/{id}"): "locations:write → 403",
    ("DELETE", "/api/v1/locations/{id}"): "locations:write → 403",
    ("POST", "/api/v1/locations/{id}/archive"): "locations:write → 403",
    ("POST", "/api/v1/locations/{id}/restore"): "locations:write → 403",
    ("PUT", "/api/v1/locations/{id}/print-logos/{id}"): "locations:write → 403",
    ("DELETE", "/api/v1/locations/{id}/print-logos/{id}"): "locations:write → 403",
    ("DELETE", "/api/v1/locations/{id}/print-template"): "locations:write → 403",
    ("POST", "/api/v1/services"): "services:write → 403",
    ("PUT", "/api/v1/services/{id}"): "services:write → 403",
    ("PATCH", "/api/v1/services/{id}"): "services:write → 403",
    ("DELETE", "/api/v1/services/{id}"): "services:write → 403",
    ("POST", "/api/v1/services/{id}/archive"): "services:write → 403",
    ("POST", "/api/v1/services/{id}/restore"): "services:write → 403",
    ("POST", "/api/v1/tags"): "tags:write → 403",
    ("PUT", "/api/v1/tags/{id}"): "tags:write → 403",
    ("PATCH", "/api/v1/tags/{id}"): "tags:write → 403",
    ("DELETE", "/api/v1/tags/{id}"): "tags:write → 403",
}

#: Within a scope-wired router, routes that are not scope reads: mutations
#: gated by permission/admin/owner-checks (T2–T5 pin their behavior).
#: Keys are module names; values map (METHOD, path) → justification.
UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS: dict[str, dict[tuple[str, str], str]] = {
    "activities": {
        ("POST", "/api/v1/activities"): "activities:write — master has no token → 403",
        ("POST", "/api/v1/activities/copy-week"): "activities:write — master has no token → 403",
        ("PUT", "/api/v1/activities/{id}"): "activities:write → 403",
        ("PATCH", "/api/v1/activities/{id}"): "activities:write → 403",
        ("DELETE", "/api/v1/activities/{id}"): "activities:write → 403",
    },
    "records": {
        ("PUT", "/api/v1/records/{id}"): "records:write + scope owner gate (T2)",
        ("PATCH", "/api/v1/records/{id}"): "records:write + scope owner gate (T2)",
        ("DELETE", "/api/v1/records/{id}"): "records:write + scope owner gate (T2)",
    },
    "clients": {
        ("POST", "/api/v1/clients"): "clients:write (create allowed, D7)",
        ("PUT", "/api/v1/clients/{id}"): "clients:write + require_admin → 403",
        ("PATCH", "/api/v1/clients/{id}"): "clients:write + require_admin → 403",
        ("DELETE", "/api/v1/clients/{id}"): "clients:write + require_admin → 403",
        ("POST", "/api/v1/clients/{id}/archive"): "clients:write + require_admin → 403",
        ("POST", "/api/v1/clients/{id}/restore"): "clients:write + require_admin → 403",
    },
    "visitors": {
        ("POST", "/api/v1/visitors"): "visitors:write + scope gates (T2)",
        ("PUT", "/api/v1/visitors/{id}"): "visitors:write + scope gates (T2)",
        ("PATCH", "/api/v1/visitors/{id}"): "visitors:write + scope gates (T2)",
        ("DELETE", "/api/v1/visitors/{id}"): "visitors:write + scope gates (T2)",
    },
    "visits": {
        ("POST", "/api/v1/visits"): "visits:write + scope gates (T2)",
        ("PUT", "/api/v1/visits/{id}"): "visits:write + scope gates (T2)",
        ("PATCH", "/api/v1/visits/{id}"): "visits:write + scope gates (T2)",
        ("DELETE", "/api/v1/visits/{id}"): "visits:write + scope gates (T2)",
        ("PUT", "/api/v1/visits/{id}/status"): "visits:write + scope gates (T2)",
    },
    "payments": {
        ("POST", "/api/v1/payments"): "payments:write + scope gates (T4)",
        ("PUT", "/api/v1/payments/{id}"): "payments:write + scope gates (T4)",
        ("PATCH", "/api/v1/payments/{id}"): "payments:write + scope gates (T4)",
        ("DELETE", "/api/v1/payments/{id}"): "payments:write + scope gates (T4)",
    },
    # #850: the cashbox directory — reference data with NO master-owned
    # rows, every route sits behind ``require_permission`` (the master
    # sees only the /active selector list). Permission-guarded, not
    # scope-narrowed — the factual classification.
    "cashboxes": {
        ("GET", "/api/v1/cashboxes"): "cashboxes:read admin list — master has no token → 403",
        ("GET", "/api/v1/cashboxes/active"): "cashboxes:read selector list (admin + master)",
        ("GET", "/api/v1/cashboxes/{id}/operations"): "cashboxes:read admin journal — master has no token → 403",
        ("POST", "/api/v1/cashboxes"): "cashboxes:write admin-only create",
        ("PATCH", "/api/v1/cashboxes/{id}"): "cashboxes:write admin-only patch",
        ("POST", "/api/v1/cashboxes/{id}/archive"): "cashboxes:write admin-only archive",
        ("POST", "/api/v1/cashboxes/{id}/restore"): "cashboxes:write admin-only restore",
        ("POST", "/api/v1/cashboxes/{id}/operations"): "cashboxes:write admin-only manual operation",
    },
    "photo_library": {
        ("POST", "/api/v1/photo-library/folders"): "administrator only, purpose validated",
        ("GET", "/api/v1/shop/painting-photos/{id}/file/{id}"): "administrator-only painting media",
    },
    "photos": {
        ("POST", "/api/v1/photos"): "photos:write + scope gates (T5)",
        ("PUT", "/api/v1/photos/{id}"): "photos:write + scope gates (T5)",
        ("PATCH", "/api/v1/photos/{id}"): "photos:write + scope gates (T5)",
        ("DELETE", "/api/v1/photos/{id}"): "photos:write + scope gates (T5)",
    },
}

#: Any ``{param}`` path segment → the allowlist's literal ``{id}``.
_PATH_PARAM = re.compile(r"\{[^{}]+\}")

#: Point-get endpoints a master can reach — the 404-fast-path matrix:
#: (entity, foreign-fixture key, URL builder). Populated per-entity below.
_MISSING_ID = "00000000-0000-0000-0000-000000000000"


def _normalize(path: str) -> str:
    return _PATH_PARAM.sub("{id}", path)


def _route_methods(route: Any) -> set[str]:
    """Declared methods minus HEAD (Starlette adds HEAD for GET routes)."""
    methods = set(route.methods)
    if "GET" in methods:
        methods.discard("HEAD")
    return methods


def _api_v1_routes(app: Any) -> Iterator[Any]:
    """Yield every /api/v1 path operation (same walk as test_auth_contract).

    FastAPI ≥0.141: ``_IncludedRouter.effective_candidates()`` materializes
    included routers with full prefixes and merged dependencies; the
    ``original_route`` keeps the declaring endpoint (→ its module).
    Older FastAPI: plain ``APIRoute`` objects on ``app.routes``.
    """
    for route in app.routes:
        candidates = getattr(route, "effective_candidates", None)
        if candidates is not None:
            for candidate in candidates():
                if getattr(candidate, "path", None) and candidate.path.startswith("/api/v1"):
                    yield candidate
        elif isinstance(route, APIRoute) and route.path.startswith("/api/v1"):
            yield route


def _route_module(route: Any) -> str:
    """Module name of the declaring endpoint, relative to ``src/api/v1``."""
    endpoint = getattr(route, "endpoint", None)
    module: str = getattr(endpoint, "__module__", "") if endpoint is not None else ""
    prefix = "src.api.v1."
    return module[len(prefix):] if module.startswith(prefix) else module


def _is_test_probe(route: Any) -> bool:
    """True for routes declared by TEST modules — not contract material.

    Some suites (test_auth_scope ``/api/v1/_scope_probe``, test_auth_api
    ``/api/v1/_guard_smoke``) mount probe routers onto the session-scoped
    ``app`` fixture; the mount persists for the whole session, so the full
    suite ordering leaks those routes into this contract's walk. The
    contract governs PRODUCTION routers (``src.*``): test-declared
    endpoints are outside its subject (and their own suites pin them).
    """
    endpoint = getattr(route, "endpoint", None)
    module: str = getattr(endpoint, "__module__", "") if endpoint is not None else ""
    return module.startswith("tests.")


def _route_has_scope_dependency(route: Any) -> bool:
    """True if a scope dependency is in the dep tree.

    Identity checks on the module-level callables (no fresh closures
    involved, unlike ``require_permission``). Walks decorator/router-level
    ``dependencies`` AND the signature dependant recursively — the scope
    param may sit anywhere in the tree.

    GH #809: the master DATA contract narrows through its OWN module
    dependency ``_master_data_key`` (``resolve_scope`` riding the guard's
    resolved principal — ONE session resolve per request, the #600 canon)
    instead of ``get_scope``/``get_optional_scope`` (which would pull a
    SECOND cookie resolve behind ``require_session``). The callable is
    imported LAZILY inside the walk to keep the module import graph flat.
    """
    from src.api.v1.my_master_data import _master_data_key
    from src.auth.scope import get_optional_scope, get_scope

    wanted = (get_scope, get_optional_scope, _master_data_key)
    for dep in route.dependencies:
        call = getattr(dep, "dependency", None) or getattr(dep, "call", None)
        if call is not None and any(call is w for w in wanted):
            return True
    stack: list[Any] = [getattr(route, "dependant", None)]
    while stack:
        dependant = stack.pop()
        if dependant is None:
            continue
        if any(dependant.call is w for w in wanted):
            return True
        stack.extend(getattr(dependant, "dependencies", []) or [])
    return False


class TestMasterScopeCoverageContract:
    """Every /api/v1 route: scope-wired router (with explicit mutation
    decisions) or the unscoped allowlist — nothing undocumented."""

    @pytest.fixture(scope="module")
    def contract_app(self) -> Iterator[Any]:
        """FRESH ``create_app()`` — the contract walks its OWN app instance.

        The session-scoped ``app`` fixture (conftest) is MUTATED by other
        suites: ``test_auth_scope`` / ``test_auth_api`` mount probe routers
        (``/api/v1/_scope_probe``, ``/api/v1/_guard_smoke``) that persist
        for the whole session, so full-suite ordering leaks them into any
        walk of the shared app. A fresh instance makes the contract immune
        to session-order pollution; production routers are byte-identical
        (same ``create_app()`` — cf. ``test_main.py``). One boot per module
        (~0.5s), not per test. ``_is_test_probe`` stays as a second line of
        defense.
        """
        from src.main import create_app

        yield create_app()

    def test_scope_wired_routers_exist_as_modules(self, contract_app) -> None:
        """The contract names real router modules (guards renames)."""
        from src.api import v1 as v1_package

        for name in SCOPE_WIRED_ROUTERS:
            assert hasattr(v1_package, name), (
                f"SCOPE_WIRED_ROUTERS entry '{name}' is not a src.api.v1 module"
            )
        for name in SCOPE_WIRED_ROUTES:
            assert hasattr(v1_package, name), (
                f"SCOPE_WIRED_ROUTES entry '{name}' is not a src.api.v1 module"
            )

    def test_every_api_v1_route_is_scope_wired_or_allowlisted(
        self, contract_app,
    ) -> None:
        """A new route without a scope decision fails with an actionable message."""
        violations: list[str] = []
        for route in _api_v1_routes(contract_app):
            if _is_test_probe(route):
                continue
            module = _route_module(route)
            for method in sorted(_route_methods(route)):
                key = (method, _normalize(route.path))
                if key in ALLOWED_UNSCOPED:
                    continue
                wired = SCOPE_WIRED_ROUTES.get(module, {})
                if key in wired:
                    continue
                if module in SCOPE_WIRED_ROUTERS and key in (
                    UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS.get(module, {})
                ):
                    continue
                if module in SCOPE_WIRED_ROUTERS:
                    violations.append(
                        f"{method} {route.path} (src/api/v1/{module}.py — scope-wired "
                        "router: route is neither in SCOPE_WIRED_ROUTES (add + wire "
                        "get_scope/get_optional_scope + a T2–T5 style test) nor in "
                        "UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS (mutations))"
                    )
                else:
                    violations.append(
                        f"{method} {route.path} (src/api/v1/{module or '?'}.py — not in "
                        "SCOPE_WIRED_ROUTERS: wire the scope layer or add an "
                        "ALLOWED_UNSCOPED entry with a justification)"
                    )
        assert not violations, (
            "Routes without a master-scope decision (GH #263 contract): "
            f"{violations}"
        )

    def test_allowlists_have_no_stale_entries(self, contract_app) -> None:
        """Every allowlist entry must match a real route (all three maps)."""
        real = {
            (method, _normalize(route.path))
            for route in _api_v1_routes(contract_app)
            if not _is_test_probe(route)
            for method in _route_methods(route)
        }
        stale: list[tuple[str, str]] = []
        for entry in ALLOWED_UNSCOPED:
            if entry not in real:
                stale.append(entry)
        for per_module in UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS.values():
            for entry in per_module:
                if entry not in real:
                    stale.append(entry)
        for per_module in SCOPE_WIRED_ROUTES.values():
            for entry in per_module:
                if entry not in real:
                    stale.append(entry)
        assert not stale, (
            f"Stale scope-contract allowlist entries (no matching route): {stale}"
        )

    def test_scope_wired_router_routes_are_fully_classified(self, contract_app) -> None:
        """Reverse staleness for SCOPE_WIRED_ROUTES: every route of a wired
        router must be pinned there (or in the within-router mutation map)
        — a DEMOTED read (scope wiring removed from the endpoint) fails
        here even though it still exists."""
        for route in _api_v1_routes(contract_app):
            if _is_test_probe(route):
                continue
            module = _route_module(route)
            if module not in SCOPE_WIRED_ROUTERS:
                continue
            for method in sorted(_route_methods(route)):
                key = (method, _normalize(route.path))
                assert (
                    key in SCOPE_WIRED_ROUTES.get(module, {})
                    or key in UNSCOPED_ALLOWED_WITHIN_WIRED_ROUTERS.get(module, {})
                    or key in ALLOWED_UNSCOPED
                ), (
                    f"{method} {route.path} (src/api/v1/{module}.py) is not pinned "
                    "in SCOPE_WIRED_ROUTES — scope wiring lost or route added "
                    "without a scope decision (GH #263)"
                )

    def test_scope_wired_routes_carry_real_scope_dependency(self, contract_app) -> None:
        """The pin must reflect REALITY: every route in SCOPE_WIRED_ROUTES
        actually carries ``get_scope``/``get_optional_scope`` in its
        dependency tree. Catches a demoted endpoint that kept its
        contract entry (mutated endpoint verified: pin without wiring →
        this test fails)."""
        demoted: list[str] = []
        for route in _api_v1_routes(contract_app):
            if _is_test_probe(route):
                continue
            module = _route_module(route)
            for method in sorted(_route_methods(route)):
                key = (method, _normalize(route.path))
                if key in SCOPE_WIRED_ROUTES.get(module, {}) and not (
                    _route_has_scope_dependency(route)
                ):
                    demoted.append(f"{method} {route.path}")
        assert not demoted, (
            "SCOPE_WIRED_ROUTES pins a route without actual scope wiring "
            f"(get_scope/get_optional_scope missing): {demoted}"
        )

    def test_allowlisted_unscoped_entries_are_justified(self) -> None:
        """No empty justifications in either allowlist."""
        unjustified = [
            entry for entry, why in ALLOWED_UNSCOPED.items() if not why.strip()
        ]
        assert not unjustified, f"ALLOWED_UNSCOPED entries without justification: {unjustified}"

    def test_api_v1_surface_is_nonempty(self, contract_app) -> None:
        """Sanity: the walk sees routes (guards against app changes)."""
        assert sum(1 for _ in _api_v1_routes(contract_app)) > 10


class Test404FastPath:
    """«Чужое ≈ не существует»: foreign id and missing id return the SAME
    404 — no 403, no 200 leak — on every master-readable point-get."""

    @pytest.fixture(autouse=True)
    def _builtin_cashboxes(self, create_builtin_cashboxes):
        """#850: the payments fast-path probe POSTs with ``method=`` —
        the legacy bridge needs the built-in cashboxes seeded."""
        return create_builtin_cashboxes()

    @pytest.mark.parametrize(
        ("url_foreign", "url_missing"),
        [
            ("/api/v1/activities/{foreign}", f"/api/v1/activities/{_MISSING_ID}"),
            ("/api/v1/records/{foreign}", f"/api/v1/records/{_MISSING_ID}"),
            ("/api/v1/clients/{foreign}", f"/api/v1/clients/{_MISSING_ID}"),
            ("/api/v1/visits/{foreign}", f"/api/v1/visits/{_MISSING_ID}"),
            ("/api/v1/visitors/{foreign}", f"/api/v1/visitors/{_MISSING_ID}"),
            ("/api/v1/payments/{foreign}", f"/api/v1/payments/{_MISSING_ID}"),
            ("/api/v1/photos/{foreign}", f"/api/v1/photos/{_MISSING_ID}"),
        ],
        ids=["activities", "records", "clients", "visits", "visitors", "payments", "photos"],
    )
    def test_foreign_equals_missing(
        self,
        api_client,
        create_service,
        create_location,
        make_master,
        url_foreign: str,
        url_missing: str,
    ) -> None:
        from src.auth.passwords import hash_password
        from tests.conftest import insert_master_user

        master = make_master()
        svc, loc = create_service(), create_location()
        foreign_staff = insert_master_user(
            f"+7999{_uuid_hex()}", hash_password("x")
        )["staff_id"]

        # Build ONE foreign row per entity via the admin API (admin is
        # unscoped): an activity for a foreign master — the minimal
        # foreign object for every entity family (records/visits/
        # visitors/payments/photos all hang off the activity, clients
        # off the record).
        act = api_client.post("/api/v1/activities", json={
            "master_id": foreign_staff,
            "service_id": svc["id"], "location_id": loc["id"],
            "start": _tomorrow(), "duration": 90, "capacity": 10,
            "is_private": False,
        })
        assert act.status_code == 201, act.text
        act = act.json()
        client = api_client.post("/api/v1/clients", json={
            "name": "Чужой fast-path",
            "phone": f"+7999{_uuid_hex()}",
            "channel": "telegram",
        }).json()
        rec = api_client.post("/api/v1/records", json={
            "activity_id": act["id"],
            "client_id": client["id"],
            "visits": [{"name": "Гость", "price": 100, "status": "waiting"}],
        }).json()
        url_foreign = url_foreign.format(
            foreign=_foreign_id_for(url_foreign, act, rec, client, api_client)
        )

        mc = master["client"]
        foreign_resp = mc.get(url_foreign)
        missing_resp = mc.get(url_missing)
        assert foreign_resp.status_code == missing_resp.status_code == 404, (
            f"404-fast-path violated for {url_foreign}: foreign="
            f"{foreign_resp.status_code} ({foreign_resp.text[:200]}), missing="
            f"{missing_resp.status_code} ({missing_resp.text[:200]})"
        )


class TestMasterData403Contract:
    """#809 — the NEW contract's refusal matrix (owner decision 6).

    The classes are SIBLINGS, not a contradiction: ``Test404FastPath``
    pins «чужое = 404» on the OLD admin surfaces (unchanged); the master
    DATA contract (``/api/v1/my/master/records/{id}``) deliberately
    SPLITS the cases — a foreign EXISTING record → 403 ``AUTH_FORBIDDEN``,
    a missing id → 404 (the temporary exception in
    ``docs/domain-rules/auth.md``, to be revisited by the canon
    migration). The pair rides ONE case: same probe, two ids, two codes.
    """

    def test_foreign_403_missing_404_on_master_data_route(
        self, api_client, create_service, create_location, make_master,
    ) -> None:
        svc, loc = create_service(), create_location()
        master = make_master()
        foreign_staff = make_master()["staff_id"]
        act = api_client.post("/api/v1/activities", json={
            "master_id": foreign_staff,
            "service_id": svc["id"], "location_id": loc["id"],
            "start": _tomorrow(), "duration": 90, "capacity": 10,
            "is_private": False,
        })
        assert act.status_code == 201, act.text
        rec = api_client.post("/api/v1/records", json={
            "activity_id": act.json()["id"],
            "phone": f"+7999{_uuid_hex()}",
            "visits": [{"name": "Чужой гость", "price": 100, "status": "waiting"}],
        })
        assert rec.status_code == 201, rec.text

        mc = master["client"]
        foreign = mc.get(f"/api/v1/my/master/records/{rec.json()['id']}")
        missing = mc.get(f"/api/v1/my/master/records/{_MISSING_ID}")
        assert foreign.status_code == 403, foreign.text
        assert foreign.json()["detail"]["code"] == "AUTH_FORBIDDEN"
        assert missing.status_code == 404, missing.text
        assert missing.json()["detail"]["code"] == "RECORD_NOT_FOUND"


def _uuid_hex() -> str:
    import uuid as _uuid
    return _uuid.uuid4().hex[:7]


def _tomorrow() -> str:
    from datetime import UTC, datetime, timedelta

    return (datetime.now(UTC) + timedelta(days=1)).isoformat()


def _foreign_id_for(
    url: str,
    act: dict[str, Any],
    rec: dict[str, Any],
    client: dict[str, Any],
    api_client: Any,
) -> str:
    """Pick the foreign id matching the entity of the parametrized URL."""
    foreign_id: str
    if "/activities/" in url:
        foreign_id = act["id"]
    elif "/records/" in url:
        foreign_id = rec["id"]
    elif "/clients/" in url:
        foreign_id = client["id"]
    elif "/visits/" in url or "/visitors/" in url:
        visits = api_client.get(
            "/api/v1/visits", params={"record_id": rec["id"]}
        ).json()["items"]
        assert visits, "foreign record must carry a visit for the fast-path probe"
        if "/visits/" in url:
            foreign_id = visits[0]["id"]
        else:
            visitors = api_client.get(
                f"/api/v1/clients/{client['id']}/visitors"
            ).json()
            assert visitors, "foreign client must carry a visitor for the fast-path probe"
            foreign_id = visitors[0]["id"]
    elif "/payments/" in url:
        pay = api_client.post("/api/v1/payments", json={
            "record_id": rec["id"], "amount": 100, "method": "card",
        })
        assert pay.status_code == 201, pay.text
        foreign_id = pay.json()["id"]
    elif "/photos/" in url:
        photo = api_client.post("/api/v1/photos", json={
            "filename": f"fast-path-{_uuid_hex()}.jpg",
            "activity_id": act["id"],
        })
        assert photo.status_code == 201, photo.text
        foreign_id = photo.json()["id"]
    else:
        raise AssertionError(f"Unhandled fast-path URL: {url}")
    return str(foreign_id)
