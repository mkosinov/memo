"""GH #247 T7 — per-router guard matrix: default-deny on the real routers.

Spec §3.7's access matrix exercised end-to-end through the real app:

* anonymous → 401 ``AUTH_UNAUTHORIZED`` on a representative guarded
  endpoint of EVERY router (incl. ``GET /api/v1/events`` — SSE transport,
  session-guarded by the architect ruling; and user-settings);
* admin → 2xx on the same endpoints (``api_client`` is the authenticated
  fixture admin, GH #247 T6);
* master → 2xx where the role matrix grants access; 403
  ``AUTH_FORBIDDEN`` on ``payments:write`` / ``materials:*`` /
  ``clients:write`` (spec §2.5: read-only payments + clients, no
  materials);
* public surface intact (User Scenario 5): anonymous dictionary GETs →
  200; the photo showcase rides ``GET /api/v1/public/photos`` and the
  schedule ``GET /api/v1/public/activities`` (ADR-015; bare photo GETs
  are staff-only since GH #493 — ``photos:read``; bare activity GETs
  since GH #600 — ``activities:read``);
  ``POST /api/v1/records`` is CLOSED since GH #479 — anonymous → 401,
  the full contract is staff-only (``records:write``);
* Sec-Fetch-Site (User Scenario 6): an authenticated mutation with
  ``Sec-Fetch-Site: cross-site`` → 403; without the header → passes.

The route-level walk (every route guarded or allowlisted) lives in
``test_auth_contract.py``; this file pins the RUNTIME behavior.

Spec: docs/specs/2026-09-08-auth-design.md §2.5-2.7, §2.14, §3.7, §7
Domain rules: docs/domain-rules/auth.md
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import delete_settings_row, insert_user
from tests.test_events_sse import SSEStream

pytestmark = pytest.mark.api


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_payment_methods):
    """#850: payments here ride the legacy ``method`` bridge (or a
    built-in ``cashbox_id``) — the per-test truncate wipes the migration
    seed, so this module seeds the three built-ins itself."""
    return create_builtin_payment_methods()


MASTER_PASSWORD = "master-pass-1"

# (label, method, path-template, minimal valid JSON body or None).
# One representative guarded endpoint per router (spec §3.7 matrix rows).
# GH #266: /masters is read-only — its write row moved to /staff (the
# composite card); positions dictionary rows are new.
_GUARDED_ENDPOINTS: list[tuple[str, str, str, dict | None]] = [
    ("staff-write", "POST", "/api/v1/staff", {
        "first_name": "Гвард", "last_name": "Сотрудников",
    }),
    ("staff-read", "GET", "/api/v1/staff", None),
    ("positions-write", "POST", "/api/v1/positions", {"title": "Гвард Должность"}),
    ("masters-all-read", "GET", "/api/v1/masters/all", None),
    ("locations-write", "POST", "/api/v1/locations", {
        "title": "Гвард Студия", "address": "Гвард Адрес", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": f"loc-guard-{uuid.uuid4().hex[:8]}",
    }),
    ("services-write", "POST", "/api/v1/services", {
        "title": "Гвард Сервис", "description": "test",
        "image_url": "https://example.com/g.jpg",
        "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }),
    ("tags-write", "POST", "/api/v1/tags", {"title": f"guard-{uuid.uuid4().hex[:8]}"}),
    ("activities-write", "POST", "/api/v1/activities", None),  # FK ids filled in-test
    ("photos-write", "POST", "/api/v1/photos", {"filename": f"g-{uuid.uuid4().hex[:8]}.jpg"}),
    ("records-read", "GET", "/api/v1/records", None),
    ("visits-read", "GET", "/api/v1/visits", None),
    ("visitors-read", "GET", "/api/v1/visitors", None),
    ("clients-read", "GET", "/api/v1/clients", None),
    ("payments-read", "GET", "/api/v1/payments", None),
    ("materials-read", "GET", "/api/v1/materials", None),
    ("user-settings-read", "GET", "/api/v1/my/admin/settings", None),
    # GH #809: the master DATA contract — admission is role master ONLY;
    # the admin column EXPECTS 403 here (special-cased in TestAdminPasses),
    # unlike every other row of this matrix.
    ("my-master-data-read", "GET", "/api/v1/my/master/activities", None),
    ("events-stream", "GET", "/api/v1/events", None),
]

#: Shared parametrize args for the anonymous/admin matrix classes (same
#: endpoint set, opposite expectations).
_ENDPOINT_PARAMS = pytest.mark.parametrize(
    "label,method,path,body",
    _GUARDED_ENDPOINTS,
    ids=[label for label, _, _, _ in _GUARDED_ENDPOINTS],
)

_PUBLIC_GETS = [
    # GH #493: the anonymous photo showcase lives at /public/photos —
    # bare ``GET /api/v1/photos`` is guarded now (photos:read).
    "/api/v1/public/photos",
    # GH #600: the anonymous schedule list (private rows excluded
    # server-side) — bare activity GETs are guarded now
    # (activities:read, #600 Task 2).
    "/api/v1/public/activities",
    # GH #601: the anonymous location dictionary (archived + non-public
    # rows excluded server-side) — bare location GETs are guarded now
    # (locations:read, #601 Task 2).
    "/api/v1/public/locations",
    # GH #606 Task 3: the anonymous masters/services dictionaries
    # (ADR-015 audience namespace) — the bare GETs are guarded now
    # (masters:read / services:read). Tags have NO showcase of their
    # own — the services showcase carries tag titles as sorted strings.
    "/api/v1/public/masters",
    "/api/v1/public/services",
    "/api/v1/health",
]


@pytest.fixture
def anon_client(app):
    """A FRESH TestClient with an empty cookie jar (anonymous view).

    Not the shared ``api_client`` with a cleared jar: guard-matrix tests
    need BOTH views in one test — an authenticated client to seed parent
    rows (masters/services/… writes) and an anonymous one to probe guards.
    """

    client = TestClient(app)
    yield client
    client.close()


@pytest.fixture(scope="module")
def _master_hash() -> str:
    """Hash the master password once per module (Argon2 is slow)."""
    return hash_password(MASTER_PASSWORD)


@pytest.fixture
def master_client(api_client, _master_hash, login_as):
    """A client logged in as a master-role user (fresh row per test).

    Phone is unique per test (users.phone UNIQUE; the conftest truncate
    wipes rows between tests but module-scoped sessions may outlive single
    rows — fresh rows keep it robust).
    """
    phone = f"+7999{uuid.uuid4().hex[:7]}"
    insert_user(phone, _master_hash, role="master")
    client = login_as(phone, MASTER_PASSWORD)
    yield client
    client.cookies.clear()


def _request(client, method: str, path: str, json_body=None):
    if method == "GET":
        return client.get(path)
    return client.request(method, path, json=json_body)


def _cookie_header(client) -> str | None:
    """``memo_staff_session=<token>`` from a TestClient's cookie jar, or None."""
    token = client.cookies.get("memo_staff_session")
    return f"memo_staff_session={token}" if token else None


def _guard_specialty_id(api_client) -> str:
    """Create/fetch the guard suite's direction row (GH #599) — the id
    source for service payloads."""
    resp = api_client.post("/api/v1/specialties", json={"title": "Живопись"})
    if resp.status_code == 409:  # already created within this test
        resp = api_client.get("/api/v1/specialties/all")
        # case-insensitive: the section adapter seeds the lowercase variant
        return next(
            r["id"] for r in resp.json() if r["title"].lower() == "живопись"
        )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _fill_activity_body(api_client, label: str, body: dict | None) -> dict | None:
    """Resolve the request body for ``label``; POST /activities needs real
    FK ids (its table entry carries ``None``) — create master/service/
    location via the authenticated client and build the payload."""
    if label == "services-write":
        # GH #599: the direction reference is filled at runtime (the
        # parametrize constant carries no id — the dictionary row is
        # per-test state).
        body["specialty_id"] = _guard_specialty_id(api_client)
        return body
    if label != "activities-write":
        return body
    master = api_client.post("/api/v1/staff", json={
        "first_name": "Гв", "last_name": "Masterov",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Гв Сервис", "description": "t",
        "image_url": "https://example.com/g.jpg",
        "specialty_id": _guard_specialty_id(api_client),
        "min_age": 6, "max_age": 99, "duration": 90, "record_info": "t",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Гв Студия", "address": "Гв Адрес", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": f"loc-guard-act-{uuid.uuid4().hex[:6]}",
    }).json()
    from datetime import UTC, datetime, timedelta
    return {
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    }


# ─── anonymous → 401 on every guarded router (User Scenario 5) ─────────────────


class TestAnonymousGetsUnauthorized:
    @_ENDPOINT_PARAMS
    async def test_guarded_endpoint_rejects_anonymous(
        self, app, anon_client, api_client, label, method, path, body,
    ) -> None:
        body = _fill_activity_body(api_client, label, body)
        if label == "events-stream":
            # SSEStream (shared with test_events_sse): raw-ASGI, bounded —
            # TestClient deadlocks on infinite SSE bodies.
            async with SSEStream(app) as stream:
                await stream.wait_frame("AUTH_UNAUTHORIZED")
                assert stream.status == 401
            return
        resp = _request(anon_client, method, path, body)
        assert resp.status_code == 401, f"{method} {path}: {resp.text}"
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── admin → 2xx on the same endpoints (matrix column «admin») ─────────────────


class TestAdminPasses:
    @_ENDPOINT_PARAMS
    async def test_guarded_endpoint_accepts_admin(
        self, app, api_client, label, method, path, body,
    ) -> None:
        body = _fill_activity_body(api_client, label, body)
        if label == "user-settings-read":
            # Own-only (spec §3.8): no ?user_id= param — create the
            # session user's row, then a plain GET must return 200.
            # §5.5 anomaly pattern: the User factory already created the
            # row — delete it explicitly so the POST scenario is real.
            me = api_client.get("/api/v1/my").json()["id"]
            delete_settings_row(me)
            created = api_client.post("/api/v1/my/admin/settings", json={"user_id": me})
            assert created.status_code == 201, created.text
            resp = api_client.get(path)
            assert resp.status_code == 200, resp.text
            return
        if label == "my-master-data-read":
            # GH #809: the data contract refuses the ADMIN — even the
            # fixture admin (role master ONLY passes; an admin holding a
            # master section is refused the same way, see
            # test_api_my_master_data.py::TestAdmission). The matrix's
            # only row where admin ≠ 2xx.
            resp = api_client.get(path)
            assert resp.status_code == 403, f"{method} {path}: {resp.text}"
            assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value
            return
        if label == "events-stream":
            async with SSEStream(app, _cookie_header(api_client)) as stream:
                await stream.wait_frame("event: ready")
                assert stream.status == 200
            return
        resp = _request(api_client, method, path, body)
        assert resp.status_code < 400, f"{method} {path}: {resp.text}"


# ─── master → allowed reads/writes 2xx, forbidden writes 403 (Scenario 6) ──────


class TestMasterMatrix:
    @pytest.mark.parametrize(
        "path",
        [
            "/api/v1/records",          # records:read + write (full)
            "/api/v1/visits",           # visits:read + write (full)
            "/api/v1/visitors",         # visitors:read + write (full)
            "/api/v1/clients",          # clients:read (read-only)
            "/api/v1/payments",         # payments:read (мастер видит, что оплачено)
            "/api/v1/masters/all",      # dictionaries:read
            # GH #809: the master DATA contract — a role master (even a
            # section-less one) reads his own pages; the empty scope
            # yields EMPTY pages, never a refusal (200, not 403).
            "/api/v1/my/master/activities",
            "/api/v1/my/master/records?date_from=2030-01-01&date_to=2030-01-07",
        ],
    )
    def test_master_reads_allowed(self, master_client, path) -> None:
        resp = master_client.get(path)
        assert resp.status_code == 200, f"GET {path}: {resp.text}"

    def test_master_records_write_allowed(
        self, api_client, create_service, create_location, login_as,
    ) -> None:
        """records:write — master books a record (booking UI flow).

        GH #263 T2-quality: the create gate seals POST /records to the
        master's scope — the booking flow works on HIS OWN activity, so
        this guard builds a scoped master (staff card + masters row) and
        books onto that activity (a random activity would now be 404,
        cf. test_master_scope_read.py::TestCreateGates).
        """
        from tests.conftest import insert_master_user

        staff_id = insert_master_user("+79995551301", hash_password(MASTER_PASSWORD))["staff_id"]
        client = login_as("+79995551301", MASTER_PASSWORD)
        svc = create_service()
        loc = create_location()
        start = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        activity = api_client.post("/api/v1/activities", json={
            "master_id": staff_id, "service_id": svc["id"], "location_id": loc["id"],
            "start": start, "duration": 90, "capacity": 10, "is_private": False,
        }).json()
        resp = client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "Гость", "price": 2000}],
        })
        assert resp.status_code == 201, resp.text
        client.cookies.clear()

    def test_master_payment_write_allowed(
        self, api_client, create_service, create_location, login_as,
    ) -> None:
        """GH #263 T1: master holds payments:write now (spec §2.5 superseded).

        GH #263 T4-quality: the scope seals payment writes to the master's
        OWN records (D5) — this guard builds a scoped master (staff card +
        masters row) and accepts a payment on a record of his own activity
        (a foreign record would now be 404, cf. test_master_scope_payments.py).
        """
        from tests.conftest import insert_master_user

        staff_id = insert_master_user("+79995551302", hash_password(MASTER_PASSWORD))["staff_id"]
        client = login_as("+79995551302", MASTER_PASSWORD)
        svc = create_service()
        loc = create_location()
        start = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        activity = api_client.post("/api/v1/activities", json={
            "master_id": staff_id, "service_id": svc["id"], "location_id": loc["id"],
            "start": start, "duration": 90, "capacity": 10, "is_private": False,
        }).json()
        record = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "Гость", "price": 2000}],
        }).json()
        resp = client.post("/api/v1/payments", json={
            "record_id": record["id"], "amount": 1000, "method": "cash",
        })
        assert resp.status_code == 201, resp.text
        client.cookies.clear()

    def test_master_photo_write_allowed(self, master_client) -> None:
        """GH #263 T1: photos:write granted (scoping to own activities — D6)."""
        resp = master_client.post("/api/v1/photos", json={
            "filename": f"m-{uuid.uuid4().hex[:8]}.jpg",
        })
        assert resp.status_code == 201, resp.text

    def test_master_client_create_allowed(self, master_client) -> None:
        """GH #263 T1: clients:write = create-only (booking flow #221)."""
        resp = master_client.post("/api/v1/clients", json={
            "name": "Мастер", "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "email": None, "channel": "telegram",
        })
        assert resp.status_code == 201, resp.text

    def test_master_materials_forbidden(self, master_client) -> None:
        """materials — master holds NO tokens at all: read 403, write 403."""
        resp = master_client.get("/api/v1/materials")
        assert resp.status_code == 403
        resp = master_client.post("/api/v1/materials", json={
            "title": "Гв Материал", "description": "запрещено",
        })
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_master_client_mutations_forbidden(
        self, master_client, create_client,
    ) -> None:
        """clients:write is CREATE-only for master (#263 D7): PUT/PATCH/
        DELETE/archive/restore stay admin-only → 403 AUTH_FORBIDDEN."""
        client = create_client()
        cid = client["id"]
        for method, path, json_body in (
            ("PUT", f"/api/v1/clients/{cid}", {"name": "Нет"}),
            ("PATCH", f"/api/v1/clients/{cid}", {"name": "Нет"}),
            ("DELETE", f"/api/v1/clients/{cid}", None),
            ("POST", f"/api/v1/clients/{cid}/archive", None),
            ("POST", f"/api/v1/clients/{cid}/restore", None),
        ):
            resp = master_client.request(method, path, json=json_body)
            assert resp.status_code == 403, f"{method} {cid}: {resp.text}"
            assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_master_dictionary_write_forbidden(self, master_client) -> None:
        """staff:write — the staff directory is admin-only."""
        resp = master_client.post("/api/v1/staff", json={
            "first_name": "Нет", "last_name": "Прав",
        })
        assert resp.status_code == 403


# ─── public site surface intact (User Scenario 5) ──────────────────────────────


class TestPublicSurface:
    @pytest.mark.parametrize("path", _PUBLIC_GETS)
    def test_anonymous_dictionary_gets_200(self, anon_client, path) -> None:
        resp = anon_client.get(path)
        assert resp.status_code == 200, f"GET {path}: {resp.text}"

    def test_anonymous_record_create_401(self, anon_client, create_activity) -> None:
        """GH #479 (Изменение 5): the full POST /records contract is
        staff-only — anonymous booking is closed (guest booking itself
        is #499; the former «until #8» public posture is obsolete)."""
        activity = create_activity()
        resp = anon_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "Гость", "price": 2000}],
        })
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_admin_record_create_explicit_visit_price_201(
        self, api_client, create_activity,
    ) -> None:
        """US-4 (#479): admin keeps the full contract after the closure —
        an explicit visit ``price`` overrides the service default."""
        activity = create_activity()
        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "Гость", "price": 1234}],
        })
        assert resp.status_code == 201, resp.text
        assert resp.json()["visits"][0]["price"] == 1234

    def test_admin_record_create_without_phone_201(
        self, api_client, create_activity, create_client,
    ) -> None:
        """US-4 (#479): admin booking by ``client_id`` — phone optional,
        unchanged by the anonymous-surface closure."""
        activity = create_activity()
        client = create_client()
        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "client_id": client["id"],
            "visits": [{"name": "Гость", "price": 2000}],
        })
        assert resp.status_code == 201, resp.text
        assert resp.json()["client_id"] == client["id"]


# ─── Sec-Fetch-Site: cross-site rejected, missing header passes (Scenario 6) ───


class TestSecFetchSite:
    def test_cross_site_authenticated_mutation_403(self, api_client) -> None:
        resp = api_client.post(
            "/api/v1/tags",
            json={"title": f"csrf-{uuid.uuid4().hex[:8]}"},
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_same_site_authenticated_mutation_passes(self, api_client) -> None:
        resp = api_client.post(
            "/api/v1/tags",
            json={"title": f"csrf-{uuid.uuid4().hex[:8]}"},
            headers={"Sec-Fetch-Site": "same-origin"},
        )
        assert resp.status_code == 201, resp.text

    def test_missing_header_authenticated_mutation_passes(self, api_client) -> None:
        """Legacy clients/tools (no Sec-Fetch-Site) pass — spec §2.14."""
        resp = api_client.post("/api/v1/tags", json={"title": f"csrf-{uuid.uuid4().hex[:8]}"})
        assert resp.status_code == 201, resp.text

    def test_cross_site_anonymous_public_route_exempt(self, anon_client) -> None:
        """Anonymous public routes are exempt from the CSRF line (§2.14).

        GH #479 closed anonymous ``POST /records`` — the exempt public
        mutation is now probed via ``POST /api/v1/auth/login``: a
        cross-site fetch reaches the login logic itself (401 invalid
        credentials on dummy creds), never the 403 CSRF rejection.
        """
        resp = anon_client.post(
            "/api/v1/auth/login",
            json={"phone": "+79990000000", "password": "wrong-password"},
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        assert resp.status_code == 401, resp.text
        assert (
            resp.json()["detail"]["code"] == ErrorCode.AUTH_INVALID_CREDENTIALS.value
        )
