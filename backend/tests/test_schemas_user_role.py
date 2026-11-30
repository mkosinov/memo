"""#611 (spec §3.1) — ``User.role`` schema narrowing: nullable, only the
staff roles admin/master or null.

The ``client`` VALUE is removed from ``UserRole``; request schemas accept
ONLY admin/master/null (a wire ``"client"`` → ``ValidationError`` → 422
through FastAPI); response schemas carry the field nullable, so a
client-only account's NULL role serializes instead of crashing the
response builder. The /my ``roles`` list is NOT touched here — the word
``client`` lives there as an audience persona (spec §3.1), and the /my
contract (#584) is frozen.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from src.schemas.auth import AuthUser
from src.schemas.staff import (
    CreateUserSection,
    StaffAccountView,
    StaffPatch,
    StaffUpdate,
)
from src.schemas.user import UserAccountResponse

pytestmark = pytest.mark.pure_unit

_ROLE_PAYLOADS = {
    CreateUserSection: lambda role: {"phone": "+79990000000", "role": role},
    StaffUpdate: lambda role: {
        "first_name": "А",
        "last_name": "Б",
        "role": role,
    },
    StaffPatch: lambda role: {"role": role},
}


class TestRequestRoleFields:
    """Wire ``role`` on staff-account requests: admin/master/null — never
    ``"client"`` (the enum member is gone; the schema narrowing IS the
    enum narrowing)."""

    @pytest.mark.parametrize("schema", list(_ROLE_PAYLOADS))
    def test_null_and_staff_roles_accepted(self, schema) -> None:
        for role, expected in ((None, None), ("admin", "admin"), ("master", "master")):
            validated = schema.model_validate(_ROLE_PAYLOADS[schema](role))
            assert validated.role == expected, (schema.__name__, role)

    @pytest.mark.parametrize("schema", list(_ROLE_PAYLOADS))
    def test_client_value_rejected(self, schema) -> None:
        with pytest.raises(ValidationError):
            schema.model_validate(_ROLE_PAYLOADS[schema]("client"))


class TestResponseRoleFields:
    """Response schemas carrying ``User.role``: nullable — a client-only
    account (role NULL) must serialize, not raise."""

    def test_auth_user_role_nullable(self) -> None:
        user = AuthUser(
            id="u1", phone="+79990000000", role=None, master_id=None, email=None
        )
        assert user.role is None

    def test_user_account_response_role_nullable(self) -> None:
        account = UserAccountResponse(
            id="u1",
            phone="+79990000000",
            role=None,
            staff_id=None,
            is_active=True,
            password_hash=None,
        )
        assert account.role is None
        assert account.password_is_set is False

    def test_staff_account_view_role_nullable(self) -> None:
        view = StaffAccountView(
            id="u1",
            phone="+79990000000",
            role=None,
            is_active=True,
            password_hash=None,
        )
        assert view.role is None
        assert view.password_is_set is False
