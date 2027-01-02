"""SQLAdmin model views and setup — GH #247 §3.9.

``SqlAdminAuth`` wires the stock sqladmin login screen to ``AuthService``
(phone + password form fields ``username``/``password``; ``is_active``
filter and the §2.11 lockout ladder live inside the service) and admits
``role == "admin"`` only. The backend mounts its own SessionMiddleware
with ``settings.SECRET_KEY`` — the app does NOT add one manually.

``UserAdmin`` renders ``password_hash`` as a write-only ``PasswordField``
(never populated from the model, never rendered back) with the policy hint
as help text; ``on_model_change`` applies the semantics — create: required →
``validate_password`` → hash; edit: blank leaves ``password_hash``
unchanged (the key is dropped so sqladmin skips the column), filled →
validate + hash.
"""

from collections.abc import Callable, Sequence
from typing import Any, ClassVar

from fastapi import FastAPI, HTTPException
from sqladmin import Admin, ModelView
from sqladmin.authentication import AuthenticationBackend
from sqlalchemy import create_engine
from sqlalchemy.orm import InstrumentedAttribute
from starlette.requests import Request
from wtforms import PasswordField
from wtforms.validators import Optional

from src.auth.passwords import (
    PASSWORD_POLICY_HINT_RU,
    PasswordPolicyError,
    hash_password,
    validate_password,
)
from src.auth.service import get_auth_service
from src.core.config import settings
from src.db import db_manager
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.activity import Activity
from src.models.client import Client
from src.models.location import Location
from src.models.material import Material
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod
from src.models.photo import Photo
from src.models.position import Position
from src.models.record import Record
from src.models.service import Service
from src.models.staff import Staff
from src.models.tag import Tag
from src.models.tariff import Tariff
from src.models.user import User
from src.models.visit import Visit
from src.models.visitor import Visitor

# sqladmin 0.26 declares column_*_list as ``Sequence[MODEL_ATTR]`` where
# ``MODEL_ATTR = Union[str, InstrumentedAttribute]`` (sqladmin/models.py).
# Every list below holds mapped-class attributes only, so the honest narrow
# annotation is ``Sequence[_AdminAttr]`` — a covariant subtype of the
# MODEL_ATTR sequence (Sequence, not list, mirrors the sqladmin base).
type _AdminAttr = InstrumentedAttribute[Any]

# column_formatters is a dict — invariant in both parameters — so the
# annotation must restate sqladmin's exact declared shape
# (``Dict[MODEL_ATTR, Callable[[type, Column], Any]]``): the narrow
# ``_AdminAttr`` key would break the assignment. Formatter params are
# ``Any`` (contravariance-safe against the base's ``[type, Column]``).


def _staff_card_id(model: Any, _name: Any) -> str | None:
    """List-cell formatter for the #611 staff-card column: the linked
    card's id (the former ``users.staff_id`` value) or blank."""
    card = model.staff_card
    return card.id if card is not None else None


class StaffAdmin(ModelView, model=Staff):
    """Staff card view (GH #266): the employee directory row + the
    master schedule extension (color/is_active — viewable via the
    ``master`` relationship select; sqladmin 0.26 has NO ``inline_models``
    support, the former inline attr was dead config, removed GH #599
    Task 5).

    The master-section DIRECTION SET edits here on the id-набор: the
    M2M ``Staff.specialties`` renders as the automatic multi-select
    field (the positions mirror — GH #599 Task 4 added the
    relationship)."""

    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Staff.id,
        Staff.first_name,
        Staff.last_name,
        Staff.avatar_url,
        Staff.sort_order,
        Staff.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [
        Staff.first_name,
        Staff.last_name,
    ]
    column_sortable_list: ClassVar[Sequence[_AdminAttr]] = [
        Staff.first_name,
        Staff.last_name,
        Staff.sort_order,
        Staff.is_active,
    ]
    name = "Staff"
    name_plural = "Staff"
    icon = "fa-solid fa-user-tie"


class PositionAdmin(ModelView, model=Position):
    """Position dictionary view (GH #266): salary-side entries; built-ins
    (``is_system``) are not deletable — enforced at the API layer
    (``POSITION_IS_SYSTEM``), surfaced here via the flag column."""

    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Position.id,
        Position.title,
        Position.is_system,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Position.title]
    column_sortable_list: ClassVar[Sequence[_AdminAttr]] = [Position.title, Position.is_system]
    name = "Position"
    name_plural = "Positions"
    icon = "fa-solid fa-id-badge"


class SqlAdminAuth(AuthenticationBackend):
    """GH #247 §3.9 — sqladmin login via AuthService, role=admin only.

    The constructor takes ONLY ``secret_key`` (sqladmin 0.20+ API — there is
    no ``secret_url``; the login URL is the stock ``admin:login`` route) and
    mounts its own SessionMiddleware with that key. ``login`` reads the
    standard form (phone in the ``username`` field + password), verifies via
    ``AuthService`` (which enforces ``is_active`` and the §2.11 lockout
    ladder) and requires ``role == "admin"``; the sqladmin session stores
    only ``{"user_id": ...}``.
    """

    def __init__(self, secret_key: str) -> None:
        super().__init__(secret_key=secret_key)

    async def login(self, request: Request) -> bool:
        form = await request.form()
        phone = str(form.get("username", "")).strip()
        password = str(form.get("password", ""))
        client_ip = request.client.host if request.client else "unknown"
        try:
            async with db_manager.async_session() as session:
                user, _token = await get_auth_service().login(session, phone, password, client_ip)
        except HTTPException:
            # 401 invalid credentials / 429 locked out — either way the
            # stock login screen re-renders with its error message.
            return False
        if user.role != "admin":
            return False
        request.session.update({"user_id": user.id})
        return True

    async def logout(self, request: Request) -> bool:
        request.session.clear()
        return True

    async def authenticate(self, request: Request) -> bool:
        return bool(request.session.get("user_id"))


class UserAdmin(ModelView, model=User):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        User.id,
        User.phone,
        User.email,
        User.role,
        # #611: users.staff_id is gone — the staff card link lives on
        # Staff.user_id now (inverse link). The card column rides the
        # ``staff_card`` viewonly relationship; sqladmin auto-selectinloads
        # relationships found in column_list (no per-row lazy load), and
        # the formatter below renders the card id (the former column's
        # value) or blank.
        User.staff_card,
        User.is_active,
    ]
    column_formatters: ClassVar[
        dict[str | InstrumentedAttribute[Any], Callable[[Any, Any], Any]]
    ] = {User.staff_card: _staff_card_id}
    # The link is owned by the staff-card «Учётка» flow (spec #611 §3.1)
    # — never editable from the account side: excluded from the form,
    # hidden on the detail page (the default relationship rendering has
    # no useful __str__ to show there).
    form_excluded_columns: ClassVar[Sequence[_AdminAttr]] = [User.staff_card]
    column_details_exclude_list: ClassVar[Sequence[_AdminAttr]] = [User.staff_card]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [User.phone, User.email]
    # Write-only password field (never populated from the model, never
    # rendered back). NOTE: sqladmin looks form_overrides up by STRING prop
    # name — a Column-object key would silently no-op.
    form_overrides: ClassVar[dict[str, type]] = {"password_hash": PasswordField}
    # ``Optional()`` FIRST relaxes the InputRequired sqladmin auto-adds for
    # the non-nullable column (review blocker): wtforms runs validators in
    # order and ``Optional`` raises StopValidation on blank input, so a
    # blank EDIT submits instead of failing form validation with a 400 —
    # without it, "edit: blank = unchanged" (and the lockout-reset flow)
    # is unreachable. Required-ness on CREATE is enforced in
    # ``on_model_change`` (is_created and blank → PasswordPolicyError).
    form_args: ClassVar[dict[str, dict[str, Any]]] = {
        "password_hash": {
            "description": PASSWORD_POLICY_HINT_RU,
            "validators": [Optional()],
        },
    }
    name = "User"
    name_plural = "Users"
    icon = "fa-solid fa-user"

    async def on_model_change(
        self, data: dict[str, Any], model: Any, is_created: bool, request: Request
    ) -> None:
        """Password semantics (spec §3.9): create — required, validate, hash;
        edit — blank leaves ``password_hash`` unchanged (key dropped so the
        column is not written), filled — validate + hash.
        """
        password = data.get("password_hash")
        if is_created:
            if not password or not password.strip():
                raise PasswordPolicyError()
            data["password_hash"] = hash_password(validate_password(password))
            return
        if password is None or not password.strip():
            data.pop("password_hash", None)
            return
        data["password_hash"] = hash_password(validate_password(password))


class LocationAdmin(ModelView, model=Location):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Location.id,
        Location.title,
        Location.capacity,
        Location.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Location.title]
    name = "Location"
    name_plural = "Locations"
    icon = "fa-solid fa-location-dot"


class ServiceAdmin(ModelView, model=Service):
    # GH #599 R2: the free-text column is gone — the direction renders
    # through the ``specialty_ref`` relationship (sqladmin resolves
    # dotted attribute paths; the async lazy-load fallback is built in).
    # The one list that mixes a string path: typed accordingly.
    column_list: ClassVar[Sequence[_AdminAttr | str]] = [
        Service.id,
        Service.title,
        "specialty_ref.title",
        Service.duration,
        Service.min_age,
        Service.max_age,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Service.title]
    name = "Service"
    name_plural = "Services"
    icon = "fa-solid fa-palette"


class TariffAdmin(ModelView, model=Tariff):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Tariff.id,
        Tariff.service_id,
        Tariff.title,
        Tariff.price,
    ]
    name = "Tariff"
    name_plural = "Tariffs"
    icon = "fa-solid fa-tag"


class TagAdmin(ModelView, model=Tag):
    column_list: ClassVar[Sequence[_AdminAttr]] = [Tag.id, Tag.title]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Tag.title]
    name = "Tag"
    name_plural = "Tags"
    icon = "fa-solid fa-hashtag"


class ActivityAdmin(ModelView, model=Activity):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Activity.id,
        Activity.master_id,
        Activity.service_id,
        Activity.location_id,
        Activity.start,
        Activity.duration,
        Activity.capacity,
        Activity.is_private,
    ]
    name = "Activity"
    name_plural = "Activities"
    icon = "fa-solid fa-calendar-day"


class ClientAdmin(ModelView, model=Client):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Client.id,
        Client.name,
        Client.phone,
        Client.channel,
        Client.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Client.name, Client.phone]
    name = "Client"
    name_plural = "Clients"
    icon = "fa-solid fa-address-book"


class VisitorAdmin(ModelView, model=Visitor):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Visitor.id,
        Visitor.client_id,
        Visitor.name,
        Visitor.age,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Visitor.name]
    name = "Visitor"
    name_plural = "Visitors"
    icon = "fa-solid fa-users"


class PhotoAdmin(ModelView, model=Photo):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Photo.id,
        Photo.filename,
        Photo.client_id,
        Photo.service_id,
        Photo.activity_id,
        Photo.location_id,
    ]
    name = "Photo"
    name_plural = "Photos"
    icon = "fa-solid fa-image"


class RecordAdmin(ModelView, model=Record):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Record.id,
        Record.activity_id,
        Record.client_id,
        Record.status,
        Record.seats,
    ]
    name = "Record"
    name_plural = "Records"
    icon = "fa-solid fa-clipboard-list"


class VisitAdmin(ModelView, model=Visit):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Visit.id,
        Visit.record_id,
        Visit.visitor_id,
        Visit.price,
        Visit.status,
    ]
    name = "Visit"
    name_plural = "Visits"
    icon = "fa-solid fa-check"


class PaymentAdmin(ModelView, model=Payment):
    # read-only per spec "API и безопасность" (#850): the ledger is the only
    # writer; SQLAdmin must not bypass the financial flow
    can_create = False
    can_edit = False
    can_delete = False
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Payment.id,
        Payment.record_id,
        Payment.amount,
        # #913: the ONE payment-method link (the #850 ``cashbox_id``
        # renamed) — the account is reached THROUGH the method.
        Payment.payment_method_id,
    ]
    name = "Payment"
    name_plural = "Payments"
    icon = "fa-solid fa-credit-card"


class AccountAdmin(ModelView, model=Account):
    """Account directory view (#913 — the renamed #850 cashbox).

    Read-only per the #913 plan («SQLAdmin только чтение»): the
    /api/v1/accounts contract (name-uniqueness rule + journal) is the
    only writer; the raw admin surface must not bypass it. The balance
    is a ledger aggregate, not a column — operations ride their own
    view below."""

    can_create = False
    can_edit = False
    can_delete = False
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Account.id,
        Account.name,
        Account.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Account.name]
    name = "Счёт"
    name_plural = "Счета"
    icon = "fa-solid fa-wallet"


class PaymentMethodAdmin(ModelView, model=PaymentMethod):
    """Payment-method directory view (#913).

    Read-only per the #913 plan: the method's availability list
    (``payment_method_locations``), commission periods and the account
    link are edited through /api/v1/payment-methods only. The
    ``account`` relationship renders as its ``__str__``; commission
    periods live in their own table (no rate editing here — the #850
    per-cashbox rate fields are gone)."""

    can_create = False
    can_edit = False
    can_delete = False
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        PaymentMethod.id,
        PaymentMethod.name,
        PaymentMethod.account_id,
        PaymentMethod.legacy_code,
        PaymentMethod.show_to_client,
        PaymentMethod.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [PaymentMethod.name]
    name = "Метод оплаты"
    name_plural = "Методы оплаты"
    icon = "fa-solid fa-money-check-dollar"


class AccountOperationAdmin(ModelView, model=AccountOperation):
    """The account ledger view (#913 — the renamed #850
    ``cashbox_operations``): immutable rows, DB triggers forbid
    UPDATE/DELETE — exposure stays read-only accordingly. Snapshot
    columns (service/method/account names) ride the list."""

    can_create = False
    can_edit = False
    can_delete = False
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        AccountOperation.id,
        AccountOperation.account_id,
        AccountOperation.operation_type,
        AccountOperation.slot,
        AccountOperation.amount_kopecks,
        AccountOperation.account_name,
        AccountOperation.payment_method_name,
        AccountOperation.posted_at,
    ]
    name = "Операции счёта"
    name_plural = "Операции счетов"
    icon = "fa-solid fa-list"


class MaterialAdmin(ModelView, model=Material):
    column_list: ClassVar[Sequence[_AdminAttr]] = [
        Material.id,
        Material.title,
        Material.description,
        Material.is_active,
    ]
    column_searchable_list: ClassVar[Sequence[_AdminAttr]] = [Material.title]
    name = "Material"
    name_plural = "Materials"
    icon = "fa-solid fa-paint-brush"


ALL_ADMIN_VIEWS: list[type[ModelView]] = [
    StaffAdmin,
    PositionAdmin,
    MaterialAdmin,
    UserAdmin,
    LocationAdmin,
    ServiceAdmin,
    TariffAdmin,
    TagAdmin,
    ActivityAdmin,
    ClientAdmin,
    VisitorAdmin,
    PhotoAdmin,
    RecordAdmin,
    VisitAdmin,
    PaymentAdmin,
    AccountAdmin,
    PaymentMethodAdmin,
    AccountOperationAdmin,
]


def setup_admin(app: FastAPI) -> Admin:
    """Mount SQLAdmin at /admin with all model views.

    Creates a sync engine from the global db_manager's async engine URL
    for sqladmin to use. Schema is managed by alembic, not by this module.
    """
    sync_url = str(db_manager.engine.url).replace("sqlite+aiosqlite://", "sqlite://")
    sync_engine = create_engine(sync_url)
    admin = Admin(app, engine=sync_engine, authentication_backend=SqlAdminAuth(settings.SECRET_KEY))
    for view_cls in ALL_ADMIN_VIEWS:
        admin.add_view(view_cls)
    return admin
