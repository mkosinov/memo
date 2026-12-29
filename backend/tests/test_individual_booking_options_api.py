"""GH #761 — ``GET /api/v1/public/individual-booking-options`` (spec §2).

Paired seeding with a positive control (the #600/#601 wording): every
exclusion half is asserted together with the visible twin that stays in
the list — the filter is never proven by an empty answer alone.
"""
from __future__ import annotations

import secrets
from datetime import time

import pytest
from fastapi.testclient import TestClient

from src.auth.public import PUBLIC_ROUTES
from src.core.config import settings
from tests.conftest import query_db_params

pytestmark = pytest.mark.api

URL = "/api/v1/public/individual-booking-options"


@pytest.fixture
def anon_client(app):
    """A FRESH TestClient with an empty cookie jar (the locations precedent).

    Not the shared ``api_client`` with a cleared jar: the tests need BOTH
    views — an authenticated client to seed rows and an anonymous one to
    probe the public route."""
    client = TestClient(app)
    yield client
    client.close()


def _tariff(service_id: str, price: int, *, title="Индивидуальный",
            tariff_type="individual", is_active=True) -> str:
    """Direct-SQL tariff row → id (no tariff API exists)."""
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, tariff_type,"
        " is_active, created_at, updated_at) VALUES"
        " (:id, :svc, :title, :price, :type, :active,"
        " datetime('now'), datetime('now'))",
        {"id": tariff_id, "svc": service_id, "title": title, "price": price,
         "type": tariff_type, "active": int(is_active)},
    )
    return tariff_id


def _service_ids(body: dict) -> list[str]:
    return [item["service_id"] for item in body["services"]]


class TestComposition:
    def test_only_public_active_services_with_an_active_individual_tariff(
        self, api_client, anon_client, create_service
    ) -> None:
        visible = create_service(title="А видна", duration=90)
        _tariff(visible["id"], 3000)
        hidden = create_service(title="Б скрыта", duration=90)
        _tariff(hidden["id"], 3000)
        archived = create_service(title="В архив", duration=90)
        _tariff(archived["id"], 3000)
        archived_tariff = create_service(title="Г тариф в архиве", duration=90)
        _tariff(archived_tariff["id"], 3000, is_active=False)
        group_only = create_service(title="Д только групповой", duration=90)
        _tariff(group_only["id"], 2500, title="Взрослый", tariff_type="group")
        too_long = create_service(title="Е длиннее дня", duration=660)
        _tariff(too_long["id"], 3000)
        query_db_params(
            "UPDATE services SET is_public = 0 WHERE id = :id", {"id": hidden["id"]}
        )
        query_db_params(
            "UPDATE services SET is_active = 0 WHERE id = :id", {"id": archived["id"]}
        )

        body = anon_client.get(URL).json()

        assert _service_ids(body) == [visible["id"]]
        assert body["services"][0]["duration_minutes"] == 90

    def test_order_by_title_then_id(self, api_client, anon_client, create_service) -> None:
        late = create_service(title="Я поздняя", duration=90)
        _tariff(late["id"], 3000)
        first_twin = create_service(title="А близнец", duration=90)
        _tariff(first_twin["id"], 3000)
        second_twin = create_service(title="А близнец", duration=90)
        _tariff(second_twin["id"], 3000)

        body = anon_client.get(URL).json()

        twins = sorted([first_twin["id"], second_twin["id"]])
        assert _service_ids(body) == [*twins, late["id"]]

    def test_cheapest_individual_tariff_supplies_id_with_fixed_booking_price(self, api_client, anon_client, create_service) -> None:
        service = create_service(title="А два тарифа", duration=90)
        dear = _tariff(service["id"], 5000, title="Индивидуальный премиум")
        cheap = _tariff(service["id"], 3000)

        body = anon_client.get(URL).json()

        assert body["services"][0]["tariff"] == {"id": cheap, "price": 8200}
        assert dear != cheap

    def test_hidden_individual_tariffs_do_not_qualify_for_online_booking(
        self, anon_client, create_service,
    ) -> None:
        mixed = create_service(title="Есть открытый тариф", duration=90)
        visible = _tariff(mixed["id"], 5000)
        hidden = _tariff(mixed["id"], 1000)
        staff_only = create_service(title="Только ручная запись", duration=90)
        staff_tariff = _tariff(staff_only["id"], 3000)
        query_db_params(
            "UPDATE tariffs SET show_in_web = 0 WHERE id IN (:hidden, :staff)",
            {"hidden": hidden, "staff": staff_tariff},
        )

        body = anon_client.get(URL).json()

        assert _service_ids(body) == [mixed["id"]]
        assert body["services"][0]["tariff"]["id"] == visible

    def test_equal_price_goes_to_the_smaller_id(self, api_client, anon_client, create_service) -> None:
        service = create_service(title="А равные", duration=90)
        first = _tariff(service["id"], 3000, title="Индивидуальный первый")
        second = _tariff(service["id"], 3000, title="Индивидуальный второй")

        body = anon_client.get(URL).json()

        assert body["services"][0]["tariff"]["id"] == min(first, second)

    def test_empty_list_is_200_not_an_error(self, anon_client) -> None:
        resp = anon_client.get(URL)

        assert resp.status_code == 200
        assert resp.json()["services"] == []


class TestShape:
    def test_field_sets(self, api_client, anon_client, create_service, create_location) -> None:
        create_location(title="Альпика", capacity=30)
        service = create_service(title="А форма", duration=120)
        _tariff(service["id"], 4500)

        body = anon_client.get(URL).json()

        assert set(body) == {"services", "locations", "schedule"}
        item = body["services"][0]
        assert set(item) == {
            "service_id", "title", "duration_minutes", "tariff",
            "adult_tariff", "kid_tariff",  # GH #832
        }
        assert set(item["tariff"]) == {"id", "price"}
        assert set(body["locations"][0]) == {"id", "capacity"}  # GH #832
        assert body["locations"][0]["capacity"] == 30
        assert set(body["schedule"]) == {
            "work_start", "work_end", "slot_minutes", "lead_minutes",
        }

    def test_schedule_mirrors_the_settings(
        self, api_client, anon_client, create_service, monkeypatch
    ) -> None:
        monkeypatch.setattr(settings, "SITE_BOOKING_WORK_START", time(9, 0))
        monkeypatch.setattr(settings, "SITE_BOOKING_WORK_END", time(20, 0))
        monkeypatch.setattr(settings, "SITE_BOOKING_LEAD_MINUTES", 60)

        body = anon_client.get(URL).json()

        assert body["schedule"] == {
            "work_start": "09:00", "work_end": "20:00",
            "slot_minutes": 30, "lead_minutes": 60,
        }

    def test_anonymous_access_without_any_cookie(self, anon_client) -> None:
        resp = anon_client.get(URL)
        assert resp.status_code == 200

    def test_route_is_in_the_public_allowlist(self) -> None:
        assert ("GET", URL) in PUBLIC_ROUTES
