"""Tests for the public activities schedule route (GH #600, ADR-015).

``GET /api/v1/public/activities`` — the anonymous web-schedule list:
minimal ``ActivityPublicResponse`` schema (exactly the 8 fields the web
schedule consumes), server-side private-row exclusion (NULL-safe
``is_private IS NOT TRUE``), deterministic ``start``+``id`` order, and
the default date window starting from today.

Paired seeding with a positive control (the #600 plan wording): every
private row is seeded as a PAIR — private + regular twin on the same
week — and each filtering test asserts BOTH halves: the regular twin
present (the filter is not just an empty table) and the private twin
absent.
"""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient

from src.core.config import settings
from tests.conftest import FROZEN_BUSINESS_NOW

pytestmark = pytest.mark.api

URL = "/api/v1/public/activities"

#: GH #600 domain rule: exactly the 8 fields the web schedule consumes.
PUBLIC_FIELDS = {
    "id",
    "service_id",
    "master_id",
    "location_id",
    "start",
    "duration",
    "capacity",
    "occupied",
}


@pytest.fixture
def anon_client(app):
    """A FRESH TestClient with an empty cookie jar (photos precedent).

    Not the shared ``api_client`` with a cleared jar: schedule tests
    need BOTH views in one test — an authenticated client to seed rows
    (POST /activities writes) and an anonymous one to probe the public
    route.
    """
    client = TestClient(app)
    yield client
    client.close()


@pytest.fixture
def schedule_fixture(create_activity):
    """Paired seeding: private + regular twins across one week (#600).

    - past pair (−2 days): outside the DEFAULT window (from today);
    - future regulars on +1/+2 at different hours (deterministic
      ``start`` order) plus a same-instant tie pair on +3 (``id``
      tie-break);
    - every private twin sits on the SAME day as a regular twin —
      filtering by date can never hide the pairing.
    """
    today = datetime.now(UTC).date()
    noon = datetime.combine(today, time(12, 0)).replace(tzinfo=UTC)

    def at(days: int, hour: int = 12) -> datetime:
        return noon.replace(hour=hour) + timedelta(days=days)

    return {
        "today": today,
        "past_regular": create_activity(start=at(-2, 12)),
        "past_private": create_activity(start=at(-2, 10), is_private=True),
        "d1_regular": create_activity(start=at(1, 10)),
        "d1_private": create_activity(start=at(1, 11), is_private=True),
        "d2_regular": create_activity(start=at(2, 9)),
        "d2_private": create_activity(start=at(2, 15), is_private=True),
        # same instant on +3: the ONLY ordering discriminator is id
        "tie_a": create_activity(start=at(3, 12)),
        "tie_b": create_activity(start=at(3, 12)),
    }


def _default_order(fx: dict) -> list[str]:
    """Expected public ids in the default window (start asc, id asc)."""
    return [
        fx["d1_regular"]["id"],
        fx["d2_regular"]["id"],
        *sorted([fx["tie_a"]["id"], fx["tie_b"]["id"]]),
    ]


class TestPublicActivitiesList:
    """GH #600: anonymous schedule list — private rows invisible."""

    def test_anonymous_200_private_absent_regular_present(
        self, anon_client, schedule_fixture
    ) -> None:
        """Парный посев + позитивный контроль: в окне, покрывающем всю
        неделю, обычные близнецы присутствуют, приватные — нет. GH #765:
        пара прошлого дня скрыта ЦЕЛИКОМ — начавшееся/прошедшее не
        возвращается никогда, даже с записями (приватный близнец дня −2
        и подавно)."""
        fx = schedule_fixture
        resp = anon_client.get(
            URL, params={"date_from": (fx["today"] - timedelta(days=3)).isoformat()}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        ids = [a["id"] for a in body["items"]]
        # positive control: every FUTURE regular twin is here
        for key in ("d1_regular", "d2_regular", "tie_a", "tie_b"):
            assert fx[key]["id"] in ids, f"{key} missing from the public list"
        # the private twins are not (same days, same week)
        for key in ("past_private", "d1_private", "d2_private"):
            assert fx[key]["id"] not in ids, f"{key} leaked into the public list"
        # GH #765: the past REGULAR twin is hidden too — started/past rows
        # are gone forever, records or not
        assert fx["past_regular"]["id"] not in ids, "started activity leaked (#765)"
        assert body["total"] == 4

    def test_default_window_starts_today(
        self, anon_client, schedule_fixture
    ) -> None:
        """Без ``date_from`` окно начинается с сегодняшнего дня: прошлая
        пара (вчера-2) не видна, будущие — видны."""
        fx = schedule_fixture
        resp = anon_client.get(URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        ids = [a["id"] for a in body["items"]]
        assert fx["past_regular"]["id"] not in ids
        assert ids == _default_order(fx)
        assert body["total"] == 4

    def test_date_from_date_to_window(
        self, anon_client, schedule_fixture
    ) -> None:
        """Явные границы: [+2..+2] оставляет только обычного близнеца
        дня +2; ``date_to`` без ``date_from`` ограничивает дальний край,
        нижняя граница по умолчанию (сегодня) остаётся в силе."""
        fx = schedule_fixture
        plus2 = (fx["today"] + timedelta(days=2)).isoformat()
        resp = anon_client.get(URL, params={"date_from": plus2, "date_to": plus2})
        assert resp.status_code == 200, resp.text
        assert [a["id"] for a in resp.json()["items"]] == [fx["d2_regular"]["id"]]
        assert resp.json()["total"] == 1

        resp2 = anon_client.get(
            URL, params={"date_to": (fx["today"] + timedelta(days=3)).isoformat()}
        )
        assert resp2.status_code == 200, resp2.text
        assert [a["id"] for a in resp2.json()["items"]] == _default_order(fx)

    def test_pagination_envelope(
        self, anon_client, schedule_fixture
    ) -> None:
        """Конверт пагинации: ``items``/``total``/``page``/``per_page``,
        срез страницы честный, за краем — пустой ``items``, ``total``
        от фильтров, не от страницы."""
        fx = schedule_fixture
        expected = _default_order(fx)
        resp = anon_client.get(URL, params={"per_page": 2, "page": 2})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert set(body.keys()) == {"items", "total", "page", "per_page"}
        assert body["total"] == 4
        assert body["page"] == 2
        assert body["per_page"] == 2
        assert [a["id"] for a in body["items"]] == expected[2:4]

        page3 = anon_client.get(URL, params={"per_page": 2, "page": 3}).json()
        assert page3["items"] == []
        assert page3["total"] == 4

    def test_order_start_then_id(
        self, anon_client, schedule_fixture
    ) -> None:
        """Порядок детерминированный: ``start ASC`` затем ``id ASC`` —
        тай-пара на одном мгновении упорядочена по id."""
        fx = schedule_fixture
        resp = anon_client.get(URL)
        assert resp.status_code == 200, resp.text
        ids = [a["id"] for a in resp.json()["items"]]
        assert ids == _default_order(fx)

    def test_response_fields_exactly_eight(
        self, anon_client, schedule_fixture
    ) -> None:
        """Схема аудитории: ровно 8 полей, никаких лишних (is_private,
        comment, record_info, timestamps, service_title не уходят)."""
        resp = anon_client.get(URL)
        assert resp.status_code == 200, resp.text
        items = resp.json()["items"]
        assert items, "fixture must seed visible rows for the field check"
        for item in items:
            assert set(item.keys()) == PUBLIC_FIELDS

    def test_occupied_bulk_computed(
        self, anon_client, create_activity, create_record
    ) -> None:
        """``occupied`` — тот же bulk-расчёт, что в общем списке:
        SUM(seats) активных записей занятия."""
        act = create_activity(capacity=5)
        create_record(
            activity_id=act["id"],
            visits=[
                {"name": "Аня", "price": 3500, "status": "waiting"},
                {"name": "Борис", "price": 3500, "status": "waiting"},
            ],
        )
        resp = anon_client.get(URL, params={"id": act["id"]})
        assert resp.status_code == 200, resp.text
        items = resp.json()["items"]
        assert [a["id"] for a in items] == [act["id"]]
        assert items[0]["occupied"] == 2
        assert items[0]["capacity"] == 5
        assert items[0]["duration"] == 90

    def test_private_id_via_narrowing_stays_invisible(
        self, anon_client, schedule_fixture
    ) -> None:
        """Guard: ``?id=`` сужает, но не расширяет видимость — приватный
        id через фильтр не достаётся (200 + пустой список)."""
        fx = schedule_fixture
        resp = anon_client.get(URL, params={"id": fx["d1_private"]["id"]})
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"] == []
        assert resp.json()["total"] == 0


# ─── GH #601: activities of hidden/archived locations stay server-side ────────


@pytest.fixture
def location_visibility_fixture(api_client, create_location, create_activity):
    """Paired seeding for #601 spec §2.5: hidden + archived + visible
    locations, each with an in-window activity.

    ``create_activity``'s default ``start`` (tomorrow) keeps every twin
    inside the default public window; archiving rides the staff client
    BEFORE any probing (the archive endpoint is staff-only).
    """
    visible_loc = create_location(title="Visible Control")
    hidden_loc = create_location(title="Hidden Twin", is_public=False)
    archived_loc = create_location(title="Archived Twin")
    resp = api_client.post(f"/api/v1/locations/{archived_loc['id']}/archive")
    assert resp.status_code == 200, resp.text
    return {
        "visible": create_activity(location_id=visible_loc["id"]),
        "hidden": create_activity(location_id=hidden_loc["id"]),
        "archived": create_activity(location_id=archived_loc["id"]),
    }


class TestLocationVisibilityExclusion:
    """GH #601 spec §2.5: activities whose location is archived OR hidden
    (``is_public = false``) are excluded server-side — one join filter
    beside the #600 private predicate (a hidden location's schedule is
    not a client-side concern)."""

    def test_hidden_and_archived_location_activities_absent_visible_present(
        self, anon_client, location_visibility_fixture
    ) -> None:
        """Парный посев + позитивный контроль: занятие видимой локации в
        выдаче, занятия скрытой и архивной локаций — нет."""
        fx = location_visibility_fixture
        resp = anon_client.get(URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        ids = [a["id"] for a in body["items"]]
        # positive control: the visible-location activity IS here
        assert fx["visible"]["id"] in ids, "visible control missing"
        # the hidden-location twin is not (is_public=false — same window)
        assert fx["hidden"]["id"] not in ids, "hidden-location activity leaked"
        # the archived-location twin is not (archived ≠ hidden — both excluded)
        assert fx["archived"]["id"] not in ids, "archived-location activity leaked"
        assert body["total"] == 1

    def test_hidden_location_activity_id_via_narrowing_stays_invisible(
        self, anon_client, location_visibility_fixture
    ) -> None:
        """Guard: ``?id=`` сужает, но не расширяет видимость — занятие
        скрытой локации через фильтр не достаётся (200 + пустой список)."""
        fx = location_visibility_fixture
        resp = anon_client.get(URL, params={"id": fx["hidden"]["id"]})
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"] == []
        assert resp.json()["total"] == 0


# ─── GH #606: activities of hidden/archived services stay server-side ─────────


@pytest.fixture
def service_visibility_fixture(api_client, create_service, create_activity):
    """Paired seeding for #606 spec §3.6: hidden + archived + visible
    services, each with an in-window activity.

    ``create_activity``'s default ``start`` (tomorrow) keeps every twin
    inside the default public window; activities are seeded BEFORE the
    archive flip (archiving is a plain ``is_active`` flip, but the
    seeding order keeps the fixture robust to any create-time guard).
    """
    visible_svc = create_service(title="Visible Service Control")
    hidden_svc = create_service(title="Hidden Service Twin", is_public=False)
    archived_svc = create_service(title="Archived Service Twin")
    twins = {
        "visible": create_activity(service_id=visible_svc["id"]),
        "hidden": create_activity(service_id=hidden_svc["id"]),
        "archived": create_activity(service_id=archived_svc["id"]),
    }
    resp = api_client.post(f"/api/v1/services/{archived_svc['id']}/archive")
    assert resp.status_code == 200, resp.text
    return twins


class TestServiceVisibilityExclusion:
    """GH #606 spec §3.6: activities whose service is archived OR hidden
    (``is_public = false``) are excluded server-side — the ``Service``
    join terms beside the #601 location terms (mirror of
    ``TestLocationVisibilityExclusion``; also fixes the pre-#606 leak of
    archived-service activities in the vitrine)."""

    def test_hidden_and_archived_service_activities_absent_visible_present(
        self, anon_client, service_visibility_fixture
    ) -> None:
        """Парный посев + позитивный контроль: занятие видимой услуги в
        выдаче, занятия скрытой и архивной услуг — нет."""
        fx = service_visibility_fixture
        resp = anon_client.get(URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        ids = [a["id"] for a in body["items"]]
        # positive control: the visible-service activity IS here
        assert fx["visible"]["id"] in ids, "visible control missing"
        # the hidden-service twin is not (is_public=false)
        assert fx["hidden"]["id"] not in ids, "hidden-service activity leaked"
        # the archived-service twin is not (archived ≠ hidden — both excluded)
        assert fx["archived"]["id"] not in ids, "archived-service activity leaked"
        assert body["total"] == 1

    def test_hidden_service_activity_id_via_narrowing_stays_invisible(
        self, anon_client, service_visibility_fixture
    ) -> None:
        """Guard: ``?id=`` сужает, но не расширяет видимость — занятие
        скрытой услуги через фильтр не достаётся (200 + пустой список)."""
        fx = service_visibility_fixture
        resp = anon_client.get(URL, params={"id": fx["hidden"]["id"]})
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"] == []
        assert resp.json()["total"] == 0


# ─── GH #765: lead-window / started hiding in the public list ──────────────────

#: Lead window of the default settings (``SITE_BOOKING_LEAD_MINUTES = 120``).
LEAD_MINUTES = 120

#: Explicit date window covering the frozen day — the public route's
#: default ``date_from`` (real «today») has nothing to do with the
#: frozen 2030 clock, so every request pins the window explicitly.
_WINDOW = {"date_from": "2030-06-15", "date_to": "2030-06-15"}


class TestLeadWindowVisibility:
    """GH #765: пустые групповые занятия ближе запаса записи скрыты из
    публичного расписания; начавшиеся/прошедшие скрыты навсегда; занятие
    с активной записью видно вплоть до начала. «Сейчас» сервиса
    заморожено (общая фикстура ``freeze_business_now``); все start'ы —
    наивные времена ТОГО ЖЕ циферблата, что и замороженное «сейчас»."""

    @pytest.fixture
    def frozen(self, freeze_business_now) -> datetime:
        """Замороженное «сейчас» сервиса — один вызов на запрос."""
        return freeze_business_now("src.services.activity", FROZEN_BUSINESS_NOW)

    @staticmethod
    def _at(minutes: int) -> datetime:
        """Наивный start через ``minutes`` от замороженного «сейчас»."""
        return FROZEN_BUSINESS_NOW + timedelta(minutes=minutes)

    def _list(self, anon_client: TestClient, **extra: object) -> dict:
        """GET расписания в замороженном окне (200, тело-конверт)."""
        resp = anon_client.get(URL, params={**_WINDOW, **extra})
        assert resp.status_code == 200, resp.text
        return resp.json()

    def test_started_hidden_with_and_without_record(
        self, anon_client, create_activity, create_record, frozen
    ) -> None:
        """Начавшееся (start < сейчас) скрыто — и без записей, и С
        активной записью («навсегда после начала»); позитивный контроль:
        далёкое будущее занятие в выдаче."""
        past_empty = create_activity(start=self._at(-5))
        past_booked = create_activity(start=self._at(-3))
        create_record(activity_id=past_booked["id"])
        control = create_activity(start=self._at(LEAD_MINUTES * 2))

        body = self._list(anon_client)
        ids = [a["id"] for a in body["items"]]
        assert control["id"] in ids, "future control missing from the list"
        assert past_empty["id"] not in ids, "past empty activity leaked"
        assert past_booked["id"] not in ids, "past activity with a record leaked"
        assert body["total"] == 1

    def test_empty_inside_lead_window_hidden(self, anon_client, create_activity, frozen) -> None:
        """Пустое занятие внутри окна запаса (start < сейчас + 120 мин,
        активных записей нет) скрыто; контроль за окном — в выдаче."""
        soon_empty = create_activity(start=self._at(60))
        control = create_activity(start=self._at(LEAD_MINUTES * 2))

        body = self._list(anon_client)
        ids = [a["id"] for a in body["items"]]
        assert soon_empty["id"] not in ids, "empty in-window activity leaked"
        assert control["id"] in ids
        assert body["total"] == 1

    def test_active_record_inside_window_visible(
        self, anon_client, create_activity, create_record, frozen
    ) -> None:
        """Занятие с активной записью внутри окна запаса видно («если
        есть записи, оно состоится»); occupied — та же запись."""
        soon = create_activity(start=self._at(60))
        create_record(activity_id=soon["id"])

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [soon["id"]]
        assert body["items"][0]["occupied"] == 1
        assert body["total"] == 1

    def test_boundary_start_exactly_now_plus_lead_visible(
        self, anon_client, create_activity, frozen
    ) -> None:
        """Граница окна: ``start == сейчас + запас`` у пустого занятия —
        ВИДНО (окно полуоткрытое: строго меньше запаса скрывается)."""
        boundary = create_activity(start=self._at(LEAD_MINUTES))
        create_activity(start=self._at(LEAD_MINUTES - 1))  # внутри окна — скрыто

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [boundary["id"]]
        assert body["total"] == 1

    def test_id_narrowing_hidden_activity_empty_page(
        self, anon_client, create_activity, frozen
    ) -> None:
        """``?id=`` по скрытому занятию — пустая страница (сужение
        наследует предикат); сужение по видимому — ряд на месте."""
        hidden = create_activity(start=self._at(60))
        visible = create_activity(start=self._at(LEAD_MINUTES * 2))

        body = self._list(anon_client, id=hidden["id"])
        assert body["items"] == []
        assert body["total"] == 0

        body = self._list(anon_client, id=visible["id"])
        assert [a["id"] for a in body["items"]] == [visible["id"]]

    def test_pagination_total_and_pages_exclude_hidden(
        self, anon_client, create_activity, frozen
    ) -> None:
        """Набор из скрытых и видимых: ``total`` и страницы считаются по
        отфильтрованному набору — скрытые не занимают слоты страниц."""
        visible = [create_activity(start=self._at(LEAD_MINUTES * 2 + m)) for m in (0, 1, 2)]
        create_activity(start=self._at(30))  # скрытое: пустое, внутри окна
        create_activity(start=self._at(90))  # скрытое: пустое, внутри окна

        page1 = self._list(anon_client, per_page=2, page=1)
        assert page1["total"] == 3
        assert [a["id"] for a in page1["items"]] == [v["id"] for v in visible[:2]]

        page2 = self._list(anon_client, per_page=2, page=2)
        assert page2["total"] == 3
        assert [a["id"] for a in page2["items"]] == [visible[2]["id"]]

    def test_record_without_visits_counts_as_not_empty(
        self, anon_client, create_activity, create_record, frozen
    ) -> None:
        """Запись БЕЗ посещений (0 мест) — всё равно запись: занятие внутри
        окна НЕ пустое и остаётся видимым (activities.md, #765)."""
        soon = create_activity(start=self._at(60))
        create_record(activity_id=soon["id"], visits=[])

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [soon["id"]]
        assert body["items"][0]["occupied"] == 0

    def test_us5_record_survives_clock_shift_beyond_lead_mark(
        self,
        anon_client,
        api_client,
        create_activity,
        create_record,
        freeze_business_now,
    ) -> None:
        """US-5 живучесть: запись создана при замороженном «сейчас»,
        часы сдвинуты за отметку запаса — запись на месте, занятие с ней
        видно, а пустой близнец того же start скрыт."""
        booked = create_activity(start=self._at(LEAD_MINUTES * 2))
        create_activity(start=self._at(LEAD_MINUTES * 2))  # пустой близнец
        record = create_record(activity_id=booked["id"])

        # часы сдвинуты за отметку запаса: «сейчас» + запас + 1 минута
        shifted = FROZEN_BUSINESS_NOW + timedelta(minutes=LEAD_MINUTES + 1)
        freeze_business_now("src.services.activity", shifted)

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [booked["id"]], (
            "booked activity must stay visible after the clock shift"
        )
        assert body["items"][0]["occupied"] == 1, "record must survive the shift"

        # и запись сама по себе на месте (admin view)
        got = api_client.get(f"/api/v1/records/{record['id']}")
        assert got.status_code == 200, got.text

    def test_us6_revival_cycle_record_cancel_rehides(
        self, anon_client, api_client, create_activity, create_record, frozen
    ) -> None:
        """US-6, сторона списка: скрытое пустое → запись админа → видно;
        все записи отменены → снова скрыто (замороженные часы не трогают)."""
        soon = create_activity(start=self._at(60))
        assert self._list(anon_client)["items"] == [], "empty must start hidden"

        record = create_record(activity_id=soon["id"])
        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [soon["id"]], "record must revive"
        assert body["total"] == 1

        # все записи отменены → активных не осталось → пустое → скрыто
        cancelled = api_client.patch(
            f"/api/v1/records/{record['id']}",
            json={"visits": [{"name": "Гость", "price": 3500, "status": "cancelled"}]},
        )
        assert cancelled.status_code == 200, cancelled.text

        body = self._list(anon_client)
        assert body["items"] == [], "all-cancelled activity must re-hide"
        assert body["total"] == 0


class TestLeadZeroOffSwitch:
    """GH #765: запас 0 — «выключатель» окна. Окно пусто, поэтому
    пустое ещё не начавшееся занятие ВИДНО (и через 30 минут, и в сам
    момент старта — «начавшееся» это строго ``start < now``), начавшееся
    скрыто как и прежде. Спец-обработка логики окна не требуется."""

    @pytest.fixture
    def lead_zero_frozen(self, freeze_business_now, monkeypatch) -> datetime:
        """Запас = 0 (патч синглтона ``settings`` — сервис читает его
        на каждый запрос) + замороженное «сейчас» списка."""
        monkeypatch.setattr(settings, "SITE_BOOKING_LEAD_MINUTES", 0)
        return freeze_business_now("src.services.activity", FROZEN_BUSINESS_NOW)

    @staticmethod
    def _at(minutes: int) -> datetime:
        """Наивный start через ``minutes`` от замороженного «сейчас»."""
        return FROZEN_BUSINESS_NOW + timedelta(minutes=minutes)

    def _list(self, anon_client: TestClient, **extra: object) -> dict:
        """GET расписания в замороженном окне (200, тело-конверт)."""
        resp = anon_client.get(URL, params={**_WINDOW, **extra})
        assert resp.status_code == 200, resp.text
        return resp.json()

    def test_empty_near_future_visible_at_lead_zero(
        self, anon_client, create_activity, lead_zero_frozen
    ) -> None:
        """Пустое занятие через 30 минут (при запасе 120 скрылось бы)
        при запасе 0 ВИДНО; начавшееся остаётся скрытым."""
        soon_empty = create_activity(start=self._at(30))
        create_activity(start=self._at(-5))  # начавшееся — скрыто

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [soon_empty["id"]], (
            "empty not-yet-started activity must be visible at lead 0"
        )
        assert body["total"] == 1

    def test_start_moment_empty_visible_at_lead_zero(
        self, anon_client, create_activity, lead_zero_frozen
    ) -> None:
        """Сам момент старта (start == сейчас) пустого занятия — ВИДНО:
        «начавшееся» — строго ``start < now`` (при запасе 120 скрылось бы)."""
        at_start = create_activity(start=self._at(0))

        body = self._list(anon_client)
        assert [a["id"] for a in body["items"]] == [at_start["id"]], (
            "the start instant is not 'started' — must stay visible at lead 0"
        )
        assert body["total"] == 1

    def test_started_with_record_still_hidden_at_lead_zero(
        self, anon_client, create_activity, create_record, lead_zero_frozen
    ) -> None:
        """Начавшееся скрыто и С активной записью («навсегда после
        начала») — правило не зависит от запаса."""
        create_activity(start=self._at(-3))
        past_booked = create_activity(start=self._at(-2))
        create_record(activity_id=past_booked["id"])

        body = self._list(anon_client)
        assert body["items"] == [], "started activities must stay hidden at lead 0"
        assert body["total"] == 0


class TestArtPointSchedule:
    def test_art_point_shift_overlaps_requested_day_and_hides_at_cutoff(
        self, anon_client, create_location, create_activity,
        freeze_business_now,
    ) -> None:
        """Night shifts appear on overlapping days through end−120m."""
        now = freeze_business_now("src.services.activity")
        art = create_location(kind="art_point")
        # Starts the previous night and ends at 15:00 on the queried day.
        visible = create_activity(
            location_id=art["id"],
            start=now.replace(hour=22) - timedelta(days=1),
            duration=1020,
        )
        # End is exactly now+120m: visibility uses a strict greater-than.
        cutoff = create_activity(
            location_id=art["id"],
            start=now.replace(hour=9),
            duration=300,
        )
        resp = anon_client.get(
            URL,
            params={"date_from": now.date().isoformat(), "date_to": now.date().isoformat()},
        )
        assert resp.status_code == 200, resp.text
        ids = [row["id"] for row in resp.json()["items"]]
        assert visible["id"] in ids
        assert cutoff["id"] not in ids
