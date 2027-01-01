"""GH #247 §3.5/§3.7: permission matrix, AuthedUser, fetch-metadata guard, PUBLIC_ROUTES.

Pure unit tests — no DB, no app. Covers:
- ROLE_PERMISSIONS: admin holds only ``*``; master holds exactly the spec §3.5
  token set; keys are UserRole values; an unknown role yields no permissions;
- has_permission: the ``"*"`` wildcard and concrete tokens (nothing else);
- AuthedUser: the authenticated-principal dataclass carried by guards;
- verify_fetch_metadata: ``Sec-Fetch-Site: cross-site`` → 403 AUTH_FORBIDDEN,
  absent/same-site/same-origin/none headers pass;
- PUBLIC_ROUTES: exactly the spec §2.7 allowlist — no more, no less.

Spec: docs/specs/2026-09-08-auth-design.md (§2.4–2.7, §2.14–2.15, §3.5, §3.7)
Domain rules: docs/domain-rules/auth.md (Roles & Permissions, Public Access,
CSRF Posture)
"""

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from src.auth.permissions import (
    ROLE_PERMISSIONS,
    AuthedUser,
    has_permission,
    verify_fetch_metadata,
)
from src.auth.public import PUBLIC_ROUTES
from src.errors import ErrorCode
from src.models.enums import UserRole

pytestmark = pytest.mark.pure_unit

# The canonical master token list — GH #263 T1 (base: spec §3.5 #247 + the
# #263 delta: payments:write / photos:write / clients:write; scope D5/D6/D7
# cuts the writes down to «own», clients:write = create-only).
SPEC_MASTER_PERMISSIONS = {
    "records:read", "records:write",
    "visits:read", "visits:write",
    "visitors:read", "visitors:write",
    "masters:read", "locations:read", "services:read", "tags:read",
    "activities:read", "photos:read", "photos:write",
    "clients:read", "clients:write",
    "payments:read", "payments:write",
}


class TestRolePermissions:
    """ROLE_PERMISSIONS matrix — spec §3.5 (canonical token list)."""

    def test_keys_are_userrole_values(self) -> None:
        assert set(ROLE_PERMISSIONS) == {UserRole.ADMIN.value, UserRole.MASTER.value}

    def test_admin_holds_only_wildcard(self) -> None:
        assert ROLE_PERMISSIONS[UserRole.ADMIN.value] == {"*"}

    def test_master_set_matches_spec_exactly(self) -> None:
        """No more, no less than §3.5 — the matrix is the single source of truth."""
        assert ROLE_PERMISSIONS[UserRole.MASTER.value] == SPEC_MASTER_PERMISSIONS

    def test_admin_matches_every_concrete_permission(self) -> None:
        perms = ROLE_PERMISSIONS[UserRole.ADMIN.value]
        every_concrete = set(SPEC_MASTER_PERMISSIONS)
        every_concrete.update(
            {"payments:write", "materials:read", "materials:write",
             "clients:write", "masters:write", "user-settings:read"}
        )
        for perm in every_concrete:
            assert has_permission(perms, perm), perm

    def test_master_matches_records_write(self) -> None:
        perms = ROLE_PERMISSIONS[UserRole.MASTER.value]
        assert has_permission(perms, "records:write") is True

    def test_master_matches_payments_read(self) -> None:
        """User-approved: «мастеру надо видеть какие записи уже оплачены»."""
        perms = ROLE_PERMISSIONS[UserRole.MASTER.value]
        assert has_permission(perms, "payments:read") is True

    def test_master_delta_three_new_write_tokens(self) -> None:
        """GH #263 T1: payments:write + photos:write + clients:write granted.

        Scope (D5/D6/D7) — not the matrix — cuts these down to «own»/
        create-only; that arrives with the router tasks.
        """
        perms = ROLE_PERMISSIONS[UserRole.MASTER.value]
        for token in ("payments:write", "photos:write", "clients:write"):
            assert has_permission(perms, token) is True, token

    def test_master_still_lacks_materials_and_user_writes(self) -> None:
        """The delta must NOT leak into admin-only surfaces."""
        perms = ROLE_PERMISSIONS[UserRole.MASTER.value]
        assert has_permission(perms, "materials:read") is False
        assert has_permission(perms, "materials:write") is False
        assert has_permission(perms, "masters:write") is False
        assert has_permission(perms, "staff:write") is False
        assert has_permission(perms, "records:delete") is False

    def test_master_lacks_materials_read(self) -> None:
        perms = ROLE_PERMISSIONS[UserRole.MASTER.value]
        assert has_permission(perms, "materials:read") is False

    def test_unknown_role_has_no_permissions(self) -> None:
        """Defensive lookup pattern: a role missing from the matrix gets nothing."""
        assert "client" not in ROLE_PERMISSIONS
        assert ROLE_PERMISSIONS.get("client", set()) == set()
        assert has_permission(set(), "records:read") is False

    def test_client_role_removed_from_enum(self) -> None:
        """#611 (spec §3.1): the ``client`` VALUE is deleted from
        ``UserRole`` — a client account is a User WITHOUT a staff role
        (``role is NULL``), identified by its session audience, never by
        ``User.role``. The word stays in the /my ``roles`` list (an
        audience persona, not a role); the matrix keeps exactly
        admin + master."""
        assert not hasattr(UserRole, "CLIENT"), "UserRole.CLIENT must be deleted"
        assert {member.value for member in UserRole} == {"admin", "master"}
        assert "client" not in ROLE_PERMISSIONS
        assert ROLE_PERMISSIONS.get("client", frozenset()) == frozenset()


class TestHasPermission:
    """The matcher is exactly ``"*" in perms or perm in perms`` — no other wildcards."""

    def test_wildcard_grants_any_permission(self) -> None:
        assert has_permission({"*"}, "anything:write") is True

    def test_exact_token_grants(self) -> None:
        assert has_permission({"records:read"}, "records:read") is True

    def test_other_token_denied(self) -> None:
        assert has_permission({"records:read"}, "records:write") is False

    def test_empty_denies(self) -> None:
        assert has_permission(set(), "records:read") is False

    def test_no_entity_wildcard_tier(self) -> None:
        """``records:*`` is NOT a wildcard — only the literal ``*`` is (G1b)."""
        assert has_permission({"records:*"}, "records:read") is False


class TestAuthedUser:
    """The authenticated principal injected by session guards (T5 wires them)."""

    def test_fields_round_trip(self) -> None:
        user = AuthedUser(
            id="user-1",
            phone="+79990000001",
            role=UserRole.ADMIN.value,
            staff_id=None,
            permissions=frozenset({"*"}),
        )
        assert user.id == "user-1"
        assert user.phone == "+79990000001"
        assert user.role == "admin"
        assert user.staff_id is None
        assert user.permissions == frozenset({"*"})
        # D10: no master_id attr remains on the principal — the wire key
        # survives only in the login response builder (_build_me_response).
        assert not hasattr(user, "master_id")

    def test_master_user_with_linked_profile(self) -> None:
        user = AuthedUser(
            id="user-2",
            phone="+79990000002",
            role=UserRole.MASTER.value,
            staff_id="staff-9",
            permissions=frozenset(SPEC_MASTER_PERMISSIONS),
        )
        assert user.staff_id == "staff-9"
        assert has_permission(user.permissions, "visits:write") is True


def _make_request(headers: dict[str, str]) -> Request:
    """Build a minimal Starlette Request with the given headers."""
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/records",
        "headers": [
            (name.lower().encode(), value.encode())
            for name, value in headers.items()
        ],
        "query_string": b"",
    }
    return Request(scope)


class TestVerifyFetchMetadata:
    """CSRF secondary line (spec §2.14): reject cross-site fetches only."""

    async def test_cross_site_rejected_with_403_forbidden(self) -> None:
        with pytest.raises(HTTPException) as exc:
            await verify_fetch_metadata(_make_request({"sec-fetch-site": "cross-site"}))
        assert exc.value.status_code == 403
        detail = exc.value.detail
        assert detail["code"] == ErrorCode.AUTH_FORBIDDEN.value
        assert detail["message"]

    @pytest.mark.parametrize(
        "value",
        ["same-site", "same-origin", "none"],
    )
    async def test_non_cross_site_values_pass(self, value: str) -> None:
        await verify_fetch_metadata(_make_request({"sec-fetch-site": value}))  # no raise

    async def test_absent_header_passes(self) -> None:
        """Legacy clients/tools/tests send no Sec-Fetch-Site — they pass."""
        await verify_fetch_metadata(_make_request({}))  # no raise


class TestPublicRoutes:
    """PUBLIC_ROUTES — the whole anonymous allowlist (spec §2.7), exactly."""

    def test_equals_spec_allowlist_exactly(self) -> None:
        # #348 addition: the public password-setup pair (spec §5/§7) —
        # the authority is the one-time token itself.
        # #499 addition: the client OTP pair (spec §4.2) — the authority
        # is the rate-limited one-time code; verify issues the client
        # session cookie.
        # GH #479 (Изменение 4): ``GET /api/v1/photos/web`` was removed.
        # GH #493: bare photo GETs left the allowlist too — both carry
        # the photos:read guard now; the showcase is /public/photos.
        # GH #600: bare activity GETs left the allowlist too — both
        # carry the activities:read guard now; the schedule showcase
        # is /public/activities.
        # GH #601: bare location GETs left the allowlist too — both
        # carry the locations:read guard now; the anonymous dictionary
        # is /public/locations.
        # GH #606: the anonymous masters + services dictionaries joined
        # the list — minimal 5-field / 10-field showcase schemas, only
        # acting / active+public rows; the bare GET /masters, /services
        # entries left with the #606 Task 3 cleanup (masters:read /
        # services:read guards). Task 3.2: the bare tags GETs left too
        # (tags:read guards) — tags have no showcase of their own (the
        # services showcase carries tag titles as sorted strings).
        assert frozenset({
            ("GET", "/api/v1/health"),
            # GH #606 Task 3 (#601 / #600 / #493 precedents): bare
            # ("GET", "/api/v1/masters"), ("GET", "/api/v1/services")
            # and ("GET", "/api/v1/services/{id}") left the allowlist —
            # all three routes carry the masters:read / services:read
            # guards now; the anonymous dictionaries are /public/masters
            # and /public/services below.
            # GH #606 Task 3.2: bare ("GET", "/api/v1/tags") and ("GET",
            # "/api/v1/tags/{id}") left the allowlist — both routes
            # carry the tags:read guard now; tags have NO showcase of
            # their own (the services showcase below carries tag
            # titles as sorted title strings).
            ("GET", "/api/v1/public/photos"),
            ("GET", "/api/v1/public/photos/{id}/file/{id}"),
            ("GET", "/api/v1/public/shop/offers"),
            ("GET", "/api/v1/public/shop/paintings"),
            ("GET", "/api/v1/public/shop/paintings/{id}/photos/{id}/file/{id}"),
            ("POST", "/api/v1/public/shop/orders"),
            ("POST", "/api/v1/public/shop/orders/{id}/pay"),
            ("POST", "/api/v1/public/shop/orders/{id}/payment-status"),
            ("POST", "/api/v1/public/shop/modulbank/callback"),
            # GH #600: the anonymous schedule list — minimal audience
            # schema, private rows excluded server-side.
            ("GET", "/api/v1/public/activities"),
            # GH #601: the anonymous location dictionary — minimal
            # audience schema, archived + non-public rows excluded
            # server-side.
            ("GET", "/api/v1/public/locations"),
            ("GET", "/api/v1/public/pay"),
            ("HEAD", "/api/v1/public/pay"),
            # GH #606: the anonymous masters dictionary — minimal
            # audience schema, only acting masters (masters.is_active)
            # leave the server; the bare GET /masters entry left the
            # allowlist with the #606 Task 3 cleanup (masters:read
            # guard).
            ("GET", "/api/v1/public/masters"),
            # GH #606: the anonymous services dictionary — minimal
            # audience schema, only active + is_public services leave
            # the server; the bare GET /services entries left the
            # allowlist with the #606 Task 3 cleanup (services:read
            # guard).
            ("GET", "/api/v1/public/services"),
            # GH #761: the anonymous individual-booking options
            # dictionary — eligible services + the schedule rules the
            # web form needs; the public services dictionary above is
            # NOT widened (ADR-015 allowlist).
            ("GET", "/api/v1/public/individual-booking-options"),
            # GH #479 (Изменение 5): ("POST", "/api/v1/records") removed
            # from the allowlist — the route carries records:write now;
            # guest booking is #499.
            ("POST", "/api/v1/auth/login"),
            ("POST", "/api/v1/auth/logout"),
            # ADR-015 (#584, spec §4.5): ("GET", "/api/v1/auth/me") left
            # the allowlist together with the route — the session probe is
            # the guarded whoami ``GET /api/v1/my`` now.
            ("POST", "/api/v1/auth/password-setup/validate"),
            ("POST", "/api/v1/auth/password-setup"),
            ("POST", "/api/v1/auth/otp/request"),
            ("POST", "/api/v1/auth/otp/verify"),
            # #593 Task 1: the client-auth method registry (spec
            # §Реестр) — the allowlist-equality set missed it then.
            ("GET", "/api/v1/auth/methods"),
            # #593 Task 3: the callcheck initiate (spec §Эндпоинты) —
            # public with the Origin-vs-CORS line, like the OTP pair.
            ("POST", "/api/v1/auth/call/initiate"),
            # #593 Task 4: the status poll + the dev imitation (spec
            # §Эндпоинты) — the one-time handle is the authority;
            # dev-done is resolver-gated per request (404 unless the
            # dev transport) but allowlisted in every configuration so
            # the default-deny walk stays exact.
            ("POST", "/api/v1/auth/call/status"),
            ("POST", "/api/v1/auth/call/dev-done"),
        }) == PUBLIC_ROUTES

    def test_events_sse_route_is_not_public(self) -> None:
        """GET /api/v1/events (GH #239) gets its own guard in T7 — not allowlisted."""
        assert ("GET", "/api/v1/events") not in PUBLIC_ROUTES
