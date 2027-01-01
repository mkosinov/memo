"""Memo backend — FastAPI application factory."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from src.admin.setup import setup_admin
from src.api.v1.accounts import router as accounts_router
from src.api.v1.activities import router as activities_router
from src.api.v1.audit_logs import router as audit_logs_router
from src.api.v1.certificate_payments import router as certificate_payments_router
from src.api.v1.certificates import router as certificates_router
from src.api.v1.clients import router as clients_router
from src.api.v1.locations import router as locations_router
from src.api.v1.masters import router as masters_router
from src.api.v1.materials import router as materials_router
from src.api.v1.my import admin_router as my_admin_router
from src.api.v1.my import master_router as my_master_router
from src.api.v1.my_client import router as my_client_router
from src.api.v1.my_master_data import router as my_master_data_router
from src.api.v1.my_whoami import router as my_whoami_router
from src.api.v1.notifications import router as notifications_router
from src.api.v1.payment_methods import router as payment_methods_router
from src.api.v1.payments import router as payments_router
from src.api.v1.photo_library import painting_files_router
from src.api.v1.photo_library import router as photo_library_router
from src.api.v1.photos import router as photos_router
from src.api.v1.position import router as position_router
from src.api.v1.public import router as public_router
from src.api.v1.records import router as records_router
from src.api.v1.services import router as services_router
from src.api.v1.shop_payments import router as shop_payments_router
from src.api.v1.specialties import router as specialties_router
from src.api.v1.staff import router as staff_router
from src.api.v1.system import router as system_router
from src.api.v1.tags import router as tags_router
from src.api.v1.user_settings import (
    admin_settings_router,
    client_settings_router,
    master_settings_router,
)
from src.api.v1.users import router as users_router
from src.api.v1.visitors import router as visitors_router
from src.api.v1.visits import router as visits_router
from src.auth.router import router as auth_router
from src.core.config import settings
from src.db.migrate import run_alembic_upgrade
from src.domain.errors import (
    AccountDomainError,
    PaymentMethodDomainError,
    UnknownSortKeyError,
)
from src.error_tracking import init_from_env
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.events import emitter
from src.events.hub import hub
from src.events.router import router as events_router
from src.services.photo_library import photo_library_worker
from src.services.shop_payments import payment_worker


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # In test env: conftest handles table creation, skip alembic
    if settings.ENV != "testing":
        await run_alembic_upgrade(str(settings.DATABASE_URL))
    # GH #262 Task 2 — the avatar storage dir exists from the first boot
    # (StaticFiles 404s cleanly on a missing dir at import time, but the
    # upload path needs the dir anyway; mkdir once here, idempotent).
    (Path(settings.FILES_DIR) / "avatars").mkdir(parents=True, exist_ok=True)
    shop_worker = (
        asyncio.create_task(payment_worker())
        if settings.MODULBANK_MERCHANT and settings.ENV != "testing" else None
    )
    library_worker = asyncio.create_task(photo_library_worker()) if settings.ENV != "testing" else None
    try:
        yield
    finally:
        workers = [worker for worker in (shop_worker, library_worker) if worker is not None]
        for worker in workers:
            worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
        # GH #239 — drop any SSE queues still alive at shutdown so nothing
        # leaks across app instances (module-singleton hub; spec §3.1).
        hub.drain()


_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


class NoSniffStaticFiles(StaticFiles):
    """StaticFiles with ``X-Content-Type-Options: nosniff`` (GH #262 T2).

    Spec §3.4: avatar responses must carry the header so a mislabeled
    content type can never be sniffed into script execution. Injected at
    the ASGI ``http.response.start`` message — works for 200 file
    responses and Starlette-generated error responses alike.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await super().__call__(scope, receive, send)
            return

        async def send_with_nosniff(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append(
                    (b"x-content-type-options", b"nosniff")
                )
                message = {**message, "headers": headers}
            await send(message)

        await super().__call__(scope, receive, send_with_nosniff)


class EventOriginMiddleware:
    """GH #239 — extract ``X-Memo-Tab-Id`` into the request-scoped origin
    contextvar (spec §2.4/§3.3/§4.2).

    Pure-ASGI middleware (NOT ``BaseHTTPMiddleware``): the decorator-based
    ``@app.middleware("http")`` stack copies the context per task in a way
    that can drop contextvars set before ``call_next``; a raw ASGI wrapper
    sets the contextvar in the SAME context the endpoint runs in, so the
    ``@transactional`` emit path reliably reads it at publish time.

    Only mutating methods (POST/PUT/PATCH/DELETE) carry an origin — GETs
    never write, spec §4.2. Absent header → ``None`` (external writer).
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        no_store = (
            scope["type"] == "http" and scope.get("method") == "POST"
            and (
                (path.startswith("/api/v1/staff/") and path.endswith(("/account", "/account/preview")))
                or path.startswith("/api/v1/public/shop/")
            )
        )
        if scope["type"] == "http" and scope.get("method") in {"GET", "HEAD"}:
            no_store = (
                path.startswith("/api/v1/photo-library/")
                or (
                    "/file/" in path
                    and path.startswith((
                        "/api/v1/photos/", "/api/v1/my/client/photos/",
                        "/api/v1/public/photos/", "/api/v1/shop/painting-photos/",
                    ))
                )
            )
        if scope["type"] == "http" and scope.get("method") in _MUTATING_METHODS:
            headers = {
                k.decode("latin-1").lower(): v.decode("latin-1")
                for k, v in scope.get("headers", ())
            }
            tab_id = headers.get("x-memo-tab-id")
            emitter.set_origin({"type": "tab", "id": tab_id} if tab_id else None)

        async def send_with_account_headers(message: Message) -> None:
            if no_store and message.get("type") == "http.response.start":
                message["headers"] = [
                    *((key, value) for key, value in message.get("headers", []) if key.lower() != b"cache-control"),
                    (b"cache-control", b"no-store"),
                ]
            await send(message)

        await self.app(scope, receive, send_with_account_headers)


def create_app() -> FastAPI:
    app = FastAPI(title=settings.PROJECT_NAME, lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        expose_headers=["Content-Disposition"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    # Outermost user middleware — later add_middleware wraps earlier ones, so
    # this sees requests BEFORE CORS and the routes see its origin contextvar
    # (GH #239 emit path). It must stay the LAST add_middleware call.
    app.add_middleware(EventOriginMiddleware)

    # ── Global exception handlers ──────────────────────────────────────────
    # All handlers return {detail: {code, message}} via ErrorDetail.
    # Registered BEFORE include_router so they catch errors from all routes.

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(
        request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        """Convert FastAPI HTTPException → {detail: {code, message}}.

        Supports two detail shapes:
        - If raise site passed a string detail: look up code by status, fallback to INTERNAL_ERROR
        - If raise site passed an ErrorDetail dict (new style): preserve code + message

        Response headers set on the exception (e.g. ``Retry-After`` on the
        auth 429 lockout, GH #247 §5) are forwarded unchanged.
        """
        detail = exc.detail
        headers = exc.headers
        if request.url.path == "/api/v1/public/shop/orders":
            headers = {**(headers or {}), "Cache-Control": "no-store"}
        if isinstance(detail, dict) and "code" in detail and "message" in detail:
            # New style: already an ErrorDetail dict
            return JSONResponse(
                status_code=exc.status_code,
                content={"detail": detail},
                headers=headers,
            )
        # Legacy / string detail: map status → code
        code = _status_to_code(exc.status_code)
        message = str(detail) if detail else ErrorCode.INTERNAL_ERROR.value
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": ErrorDetail(code=code, message=message).model_dump()},
            headers=headers,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        """Convert Pydantic validation errors → {detail: {code, message}}.

        Takes the first error's msg as the message. Real fix is on the
        caller side; toast says "Проверьте правильность заполнения полей".
        """
        if request.url.path == "/api/v1/public/shop/orders":
            return JSONResponse(
                status_code=422,
                content={"detail": ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR.value,
                    message="Invalid checkout request",
                ).model_dump()},
                headers={"Cache-Control": "no-store"},
            )
        errors = exc.errors()
        first_msg = errors[0]["msg"] if errors else "Validation error"
        # Strip FastAPI's "Value error, " prefix for cleaner messages
        first_msg = first_msg.replace("Value error, ", "")
        return JSONResponse(
            status_code=422,
            content={"detail": ErrorDetail(
                code=ErrorCode.VALIDATION_ERROR.value,
                message=first_msg,
            ).model_dump()},
        )

    @app.exception_handler(IntegrityError)
    async def integrity_error_handler(
        request: Request, exc: IntegrityError
    ) -> JSONResponse:
        """Convert SQLAlchemy IntegrityError → {detail: {code, message}}."""
        return JSONResponse(
            status_code=422,
            content={"detail": ErrorDetail(
                code=ErrorCode.INTEGRITY_VIOLATION.value,
                message="Database integrity constraint violated",
            ).model_dump()},
        )

    @app.exception_handler(OperationalError)
    async def operational_error_handler(
        request: Request, exc: OperationalError
    ) -> JSONResponse:
        """SQLite busy/locked database (SQLITE_BUSY) → 503 ``DB_BUSY`` (#850).

        Spec «Данные и инварианты»: a mutation carries NO automatic
        retry — when SQLite reports a locked database, the whole
        ``@transactional`` Unit of Work is rolled back by
        ``get_db_session`` (dependency teardown unwinds BEFORE the
        exception middleware reaches this handler), so the 503 is
        issued only after a confirmed rollback and a client retry
        after it is safe. Any OTHER ``OperationalError`` (not
        lock-related) is re-raised — it keeps its current behavior
        (the catch-all 500), never a 503.
        """
        if "database is locked" not in str(exc):
            raise exc
        return JSONResponse(
            status_code=503,
            content={"detail": ErrorDetail(
                code=ErrorCode.DB_BUSY.value,
                message=ERROR_MESSAGES[ErrorCode.DB_BUSY],
            ).model_dump()},
        )

    @app.exception_handler(UnknownSortKeyError)
    async def unknown_sort_key_handler(
        request: Request, exc: UnknownSortKeyError
    ) -> JSONResponse:
        """Sort key missing from an entity's sort map → 422 VALIDATION_ERROR.

        GH #367 spec §4.2 safety net: the main line is the per-entity
        ``sort_by`` Literal (FastAPI 422 before the resolver runs); this
        handler catches only paths that bypassed it, so a contract drift
        surfaces as a validation error — never a 500.
        """
        return JSONResponse(
            status_code=422,
            content={"detail": ErrorDetail(
                code=ErrorCode.VALIDATION_ERROR.value,
                message=str(exc),
            ).model_dump()},
        )

    @app.exception_handler(AccountDomainError)
    async def account_domain_error_handler(
        request: Request, exc: AccountDomainError
    ) -> JSONResponse:
        """Account / operation-ledger domain situation → its contract
        status + ErrorDetail (#850, carried into #913; the payment-side
        classes still ride the same base until the #913 payment task).

        Each subclass carries its own ``status_code`` and ``code``; the
        message is the canonical Russian text from ``ERROR_MESSAGES``
        (the same string the admin's parseApiError falls back to), so a
        domain failure keeps the common envelope and never a 500.
        """
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": ErrorDetail(
                code=exc.code,
                message=ERROR_MESSAGES[exc.code],
            ).model_dump()},
        )

    @app.exception_handler(PaymentMethodDomainError)
    async def payment_method_domain_error_handler(
        request: Request, exc: PaymentMethodDomainError
    ) -> JSONResponse:
        """Payment-method directory domain situation → its contract
        status + ErrorDetail (#913 Task 3 — the mirror of the account
        handler over the method family's own base).

        Each subclass carries its own ``status_code`` and ``code``; the
        message is the canonical Russian text from ``ERROR_MESSAGES``
        (the same string the admin's parseApiError falls back to), so a
        domain failure keeps the common envelope and never a 500.
        """
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": ErrorDetail(
                code=exc.code,
                message=ERROR_MESSAGES[exc.code],
            ).model_dump()},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(
        request: Request, exc: Exception
    ) -> JSONResponse:
        """Catch-all for uncaught exceptions → 500 with INTERNAL_ERROR code.

        Logs the exception server-side. Hides internals from client.
        """
        return JSONResponse(
            status_code=500,
            content={"detail": ErrorDetail(
                code=ErrorCode.INTERNAL_ERROR.value,
                message="Internal Server Error",
            ).model_dump()},
        )

    def _status_to_code(status_code: int) -> str:
        """Map HTTP status code to a default ErrorCode (string value)."""
        mapping = {
            404: ErrorCode.ACTIVITY_NOT_FOUND.value,  # generic; raise sites override
            409: ErrorCode.CLIENT_DUPLICATE_PHONE.value,  # generic; raise sites override
            422: ErrorCode.VALIDATION_ERROR.value,
            500: ErrorCode.INTERNAL_ERROR.value,
        }
        return mapping.get(status_code, ErrorCode.INTERNAL_ERROR.value)

    # GH #616 §3.4 — explicit opt-in flag (deny-by-default), NOT the old
    # ``ENV != "testing"`` inversion: an unset variable must mean OFF.
    if settings.SQLADMIN_ENABLED:
        setup_admin(app)

    # API v1
    app.include_router(masters_router, prefix="/api/v1/masters")
    app.include_router(staff_router, prefix="/api/v1/staff")
    app.include_router(position_router, prefix="/api/v1/positions")
    app.include_router(locations_router, prefix="/api/v1/locations")
    app.include_router(services_router, prefix="/api/v1/services")
    app.include_router(specialties_router, prefix="/api/v1/specialties")
    app.include_router(tags_router, prefix="/api/v1/tags")
    app.include_router(activities_router, prefix="/api/v1/activities")
    app.include_router(clients_router, prefix="/api/v1/clients")
    app.include_router(visitors_router, prefix="/api/v1/visitors")
    app.include_router(records_router, prefix="/api/v1/records")
    app.include_router(certificate_payments_router, prefix="/api/v1/records")
    app.include_router(certificates_router, prefix="/api/v1/certificates")
    app.include_router(photos_router, prefix="/api/v1/photos")
    app.include_router(photo_library_router, prefix="/api/v1/photo-library")
    app.include_router(painting_files_router, prefix="/api/v1/shop")
    app.include_router(public_router, prefix="/api/v1/public")
    app.include_router(shop_payments_router, prefix="/api/v1/public")
    app.include_router(visits_router, prefix="/api/v1/visits")
    app.include_router(payments_router, prefix="/api/v1/payments")
    # GH #913 — accounts directory (the renamed #850 cashbox): admin
    # list + create/patch(name-only)/archive/restore + the operations
    # ledger; NO /active — payment-method selection moved to the
    # payment-methods vertical.
    app.include_router(accounts_router, prefix="/api/v1/accounts")
    # GH #913 Task 3 — payment-methods directory: admin CRUD +
    # archive/restore + the detail (edit-form) read; ``/active`` also
    # admits the master (the payment-form choice list, the old cashbox
    # idiom — the ``payments:read`` token both roles hold).
    app.include_router(payment_methods_router, prefix="/api/v1/payment-methods")
    app.include_router(materials_router, prefix="/api/v1/materials")
    # GH #584 (spec §4.4) — settings under the branches: the former
    # /api/v1/user-settings island re-homes as ONE settings router on
    # THREE STATIC prefixes (no root /my/settings): the staff instance
    # answers the SAME account/rows on both staff branches (the branch
    # is the audience address, not other data), the client instance is
    # a ready surface behind require_client_session (no consumer yet).
    # The old flat mount is retired (404).
    app.include_router(master_settings_router, prefix="/api/v1/my/master/settings")
    app.include_router(admin_settings_router, prefix="/api/v1/my/admin/settings")
    app.include_router(client_settings_router, prefix="/api/v1/my/client/settings")
    # GH #348 — users vertical: admin-side phone edit + password-link issue.
    app.include_router(users_router, prefix="/api/v1/users")
    # GH #344 — audit journal reading (admin-only, spec §6).
    app.include_router(audit_logs_router, prefix="/api/v1/audit-logs")
    app.include_router(notifications_router, prefix="/api/v1/notifications")
    # GH #584 (spec §4.1) — «кто я»: the combined whoami guard (either
    # session cookie). Its own router — the profile router's
    # require_session dependency must NOT apply here (it would 401 a
    # client-only request and double-stage the audit actor).
    app.include_router(my_whoami_router, prefix="/api/v1/my")
    # GH #584 (spec §4.3) — the staff branches /my/master + /my/admin: the
    # former flat /my profile router (GH #262) re-homed as ONE branch
    # router on TWO STATIC prefixes (a dynamic path parameter is banned —
    # it would shadow the sibling branches; static prefixes make the
    # mount order irrelevant and an unknown branch 404s naturally).
    # Branch admission == the whoami role composition: /my/admin ← role
    # admin; /my/master ← role master OR a master section.
    app.include_router(my_master_router, prefix="/api/v1/my/master")
    # GH #809 — the master DATA routes (own schedule/records read): a
    # SEPARATE router on the same static prefix (no path collisions with
    # the profile branch: "", "/avatar" vs "/activities", "/records*");
    # admission is role-master-ONLY (require_master_data — an admin with
    # a master section gets 403 here, its surface is the admin UI).
    app.include_router(my_master_data_router, prefix="/api/v1/my/master")
    app.include_router(my_admin_router, prefix="/api/v1/my/admin")
    # GH #584 (spec §4.2) — the client branch /my/client/*: the cabinet
    # bootstrap (#499 §4.3), booking (#499 §5) and the #513 reads, merged
    # into ONE branch router behind require_client_session (a SEPARATE
    # router: the staff /my binds require_session router-wide, which
    # would 401 every client session).
    app.include_router(my_client_router, prefix="/api/v1/my")
    app.include_router(system_router, prefix="/api/v1")
    app.include_router(events_router, prefix="/api/v1")  # GH #239 — GET /api/v1/events (SSE)
    # GH #247 — login / logout are PUBLIC_ROUTES by design (spec §3.6);
    # the router itself carries no blanket guards (the former /me probe
    # was removed — #584 ADR-015 §4.5).
    app.include_router(auth_router, prefix="/api/v1/auth")

    # GH #262 Task 2 — public avatar serving (spec §3.4): StaticFiles
    # rooted at FILES_DIR/avatars, confined to that one directory by
    # construction (a request can never resolve into another dir), with
    # X-Content-Type-Options: nosniff injected on every response.
    avatars_dir = Path(settings.FILES_DIR) / "avatars"
    avatars_dir.mkdir(parents=True, exist_ok=True)
    app.mount(
        "/api/v1/files/avatar",
        NoSniffStaticFiles(directory=str(avatars_dir)),
        name="avatar_files",
    )

    return app


# GH #650 — early Hawk init (spec §5.1 canon: before the app exists).
# No HAWK_DSN → silent no-op; a broken DSN → warning, startup never breaks.
init_from_env(settings)

app = create_app()
