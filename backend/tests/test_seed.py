"""Tests for the seed data script."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from src.db.base import Base
from src.db.database import DBManager

pytestmark = pytest.mark.misc


@pytest.fixture
async def db_manager():
    """Create an in-memory test database manager with tables."""
    manager = DBManager("sqlite+aiosqlite:///:memory:")
    async with manager.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield manager
    await manager.engine.dispose()


async def test_seed_populates_masters(db_manager: DBManager) -> None:
    """Seed script creates exactly 6 masters."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM masters"))
        assert result.scalar() == 6


async def test_seed_populates_locations(db_manager: DBManager) -> None:
    """Seed script creates exactly 3 locations."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM locations"))
        assert result.scalar() == 3


async def test_seed_populates_services(db_manager: DBManager) -> None:
    """Seed script creates exactly 7 services."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM services"))
        assert result.scalar() == 7


async def test_seed_populates_tariffs(db_manager: DBManager) -> None:
    """Seed script creates 21 tariffs (3 per service x 7 services)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM tariffs"))
        assert result.scalar() == 21


async def test_seed_tariff_audiences_match_titles(db_manager: DBManager) -> None:
    """GH #284: seeded tariff audience agrees with the title.

    «Взрослый» → adult, «Детский» → kid, the neutral «Индивидуальный» → all
    (same rule as the migration backfill), so demo data exercises the
    age-autofill feature.
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT title, audience FROM tariffs"))
        expected = {"Взрослый": "adult", "Детский": "kid", "Индивидуальный": "all"}
        rows = result.all()
        assert len(rows) == 21
        for row in rows:
            assert row.audience == expected[row.title], (
                f"Tariff «{row.title}» has audience={row.audience!r}"
            )


async def test_seed_tariff_types_match_titles(db_manager: DBManager) -> None:
    """GH #676/#678: seeded tariff_type is EXPLICIT data, not a title
    convention — «Индивидуальный» rows carry ``individual``, every other
    row ``group``. Audience is untouched (the «Индивидуальный» rows stay
    ``all`` — demography is orthogonal to the booking format)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text("SELECT title, audience, tariff_type FROM tariffs")
        )
        rows = result.all()
        assert len(rows) == 21
        for row in rows:
            expected_type = (
                "individual" if row.title == "Индивидуальный" else "group"
            )
            assert row.tariff_type == expected_type, (
                f"Tariff «{row.title}» has tariff_type={row.tariff_type!r}"
            )
            # GH #676/#678 invariant: audience is NOT the format marker —
            # the individual rows keep their «все возрасты» audience.
            if expected_type == "individual":
                assert row.audience == "all", (
                    f"Tariff «{row.title}» audience must stay 'all'"
                )


async def test_seed_populates_tags(db_manager: DBManager) -> None:
    """Seed script creates exactly 7 tags (including 'гость')."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM tags"))
        assert result.scalar() == 7


async def test_seed_services_have_image_url(db_manager: DBManager) -> None:
    """Each seeded service has non-empty image_url."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT id, image_url FROM services"))
        rows = result.all()
        assert len(rows) == 7
        for row in rows:
            assert row.image_url, f"Service {row.id} missing image_url"


async def test_seed_services_have_no_material_hint_column(
    db_manager: DBManager,
) -> None:
    """GH #223 Task 13: services.material_hint is dropped from the schema."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        # pragma_table_info lists the live columns of `services`; the
        # assertion is that the dropped column no longer appears in them.
        result = await session.execute(text("SELECT name FROM pragma_table_info('services')"))
        columns = {row.name for row in result}
        assert "material_hint" not in columns


async def test_seed_service_materials_exist(db_manager: DBManager) -> None:
    """GH #223 Task 13: seed links services to materials (spec §10 seeds).

    At least 3 links exist; at least one carries a note (dev/demo data must
    exercise the per-link note); services read back with non-empty materials.
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM service_materials"))
        total = result.scalar()
        assert total >= 3, f"expected >=3 service_materials links, got {total}"

        # Services read back with non-empty materials (distinct linked services).
        result = await session.execute(
            text("SELECT COUNT(DISTINCT service_id) FROM service_materials")
        )
        linked_services = result.scalar()
        assert linked_services >= 3, (
            f"expected >=3 distinct services with non-empty materials, got {linked_services}"
        )

        result = await session.execute(
            text("SELECT COUNT(*) FROM service_materials WHERE note IS NOT NULL")
        )
        with_note = result.scalar()
        assert with_note >= 1, "expected at least one link with a note"

        # Every link resolves to existing seeded rows (no dangling FKs).
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM service_materials sm "
                "WHERE NOT EXISTS (SELECT 1 FROM services s WHERE s.id = sm.service_id) "
                "OR NOT EXISTS (SELECT 1 FROM materials m WHERE m.id = sm.material_id)"
            )
        )
        assert result.scalar() == 0


async def test_seed_locations_have_location_hint(db_manager: DBManager) -> None:
    """Each seeded location has non-empty location_hint."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT id, location_hint FROM locations"))
        rows = result.all()
        assert len(rows) == 3
        for row in rows:
            assert row.location_hint, f"Location {row.id} missing location_hint"


async def test_seed_service_tags_exist(db_manager: DBManager) -> None:
    """Seed creates service_tags join table entries."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM service_tags"))
        assert result.scalar() >= 7


async def test_seed_activity_tags_exist(db_manager: DBManager) -> None:
    """Seed creates activity_tags join table entries."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM activity_tags"))
        assert result.scalar() >= 2


async def test_seed_populates_photos(db_manager: DBManager) -> None:
    """Seed script creates 9 photos with mutually exclusive owners (GH #211).

    Layout: 3 client-owned by c1 (2 public + 1 private — the #513 cabinet
    delta), 1 client-owned by c2 (private — second-client isolation С2),
    1 service-owned, 2 activity-owned (guest photos, activities co-located
    at L1='alpika'), 1 location-owned (L1 interior shot), 1 owner-less
    tag-pair photo ([T1=tag1, T2=tag2]).
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM photos"))
        assert result.scalar() == 9

        # ≥1 location-owned photo (location gallery owner slot in use)
        result = await session.execute(
            text("SELECT COUNT(*) FROM photos WHERE location_id IS NOT NULL")
        )
        assert result.scalar() >= 1

        # no photo combines location_id with another owner (scenario 5 base)
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM photos WHERE location_id IS NOT NULL "
                "AND (client_id IS NOT NULL OR service_id IS NOT NULL "
                "OR activity_id IS NOT NULL)"
            )
        )
        assert result.scalar() == 0

        # no multi-owner row at all (mirrors CHECK ck_photos_single_owner)
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM photos WHERE (client_id IS NOT NULL) "
                "+ (service_id IS NOT NULL) + (activity_id IS NOT NULL) "
                "+ (location_id IS NOT NULL) > 1"
            )
        )
        assert result.scalar() == 0

        # the both-tags pair exists: a photo carrying T1 AND T2 (AND-demo) —
        # tags resolved by title; tag ids are UUIDs now (GH #491)
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM photo_tags pt1 "
                "JOIN photo_tags pt2 ON pt1.photo_id = pt2.photo_id "
                "JOIN tags t1 ON t1.id = pt1.tag_id "
                "JOIN tags t2 ON t2.id = pt2.tag_id "
                "WHERE t1.title = 'новинка' AND t2.title = 'хит'"
            )
        )
        assert result.scalar() >= 1


async def test_seed_photos_guest_tagged(db_manager: DBManager) -> None:
    """Guest photos (ph6, ph7) are tagged with 'гость'; tag rows total 5.

    photo_tags layout (GH #211): guest ×2 (both activity photos),
    T1+T2 pair (owner-less demo photo), T1 single (one activity photo).
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM photo_tags"))
        assert result.scalar() == 5

        # guest tag («гость») still marks exactly the 2 activity-owned photos
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM photo_tags pt "
                "JOIN tags t ON t.id = pt.tag_id "
                "WHERE t.title = 'гость'"
            )
        )
        assert result.scalar() == 2


async def test_seed_populates_materials(db_manager: DBManager) -> None:
    """Seed script creates at least 4 materials."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM materials"))
        count = result.scalar()
        assert count >= 4


async def test_seed_has_guest_tag(db_manager: DBManager) -> None:
    """The guest tag (title 'гость'; former alias tag7) exists exactly once."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM tags WHERE title = 'гость'"))
        assert result.scalar() == 1, "guest tag does not exist"


async def test_seed_populates_activities(db_manager: DBManager) -> None:
    """Seed script creates 64 activities (three-week + fixed reference + web stand)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM activities"))
        assert result.scalar() == 64


def _public_visibility_clause(now: datetime) -> str:
    """Raw-SQL text of the GH #765 clock predicates of
    ``GET /api/v1/public/activities`` (services/activity.py): started/past
    activities are hidden FOREVER (``start < now`` — regardless of
    records) and recordless activities inside the booking lead window
    (``start < now + SITE_BOOKING_LEAD_MINUTES`` with no record in
    ACTIVE_RECORD_STATUSES = waiting/visited, domain/visit_status.py)
    are hidden. ``now`` is the naive business wall clock — the same
    frame as the stored ``activity.start``. Shared by both mirror
    helpers so there is exactly ONE raw-SQL definition of the clause.
    """
    from src.core.config import settings
    from src.domain.visit_status import ACTIVE_RECORD_STATUSES

    lead_cutoff = now + timedelta(minutes=settings.SITE_BOOKING_LEAD_MINUTES)
    statuses = ", ".join(f"'{status}'" for status in ACTIVE_RECORD_STATUSES)
    return (
        f"a.start >= '{now.isoformat(sep=' ')}'"
        f" AND (a.start >= '{lead_cutoff.isoformat(sep=' ')}'"
        f"     OR EXISTS (SELECT 1 FROM records r"
        f"             WHERE r.activity_id = a.id AND r.status IN ({statuses})))"
    )


async def _public_locations_with_activities(
    db_manager: DBManager, where: str, *, now: datetime | None = None
) -> list:
    """Grouped (location title, activity count) behind the public-list WHERE.

    Mirrors the visibility filter of ``GET /api/v1/public/activities``
    (services/activity.py): non-private activity, active+public location,
    active+public service, the GH #765 clock predicates (see
    ``_public_visibility_clause``) — plus the caller's date predicate.
    ``now`` pins the business clock (defaults to the real
    ``business_now()``, read at call time like production).
    """
    from src.util.business_time import business_now

    if now is None:
        now = business_now()
    query = (
        "SELECT l.title, COUNT(*) AS n"
        " FROM activities a"
        " JOIN locations l ON a.location_id = l.id"
        " JOIN services s ON a.service_id = s.id"
        " WHERE a.is_private = 0"
        "   AND l.is_active = 1 AND l.is_public = 1"
        "   AND s.is_active = 1 AND s.is_public = 1"
        f"  AND {_public_visibility_clause(now)}"
        f"  AND {where}"
        " GROUP BY l.title ORDER BY l.title"
    )
    async with db_manager.async_session() as session:
        result = await session.execute(text(query))
        return list(result.all())


async def _public_activity_keys(
    db_manager: DBManager, where: str, *, now: datetime | None = None
) -> list:
    """Ungrouped variant of the mirror: (id, location title, start) of every
    publicly visible activity — the present/absent comparison basis for
    ``test_seed_public_list_mirror_matches_endpoint``.
    """
    from datetime import datetime as _dt

    from src.util.business_time import business_now

    if now is None:
        now = business_now()
    query = (
        "SELECT a.id, l.title, a.start"
        " FROM activities a"
        " JOIN locations l ON a.location_id = l.id"
        " JOIN services s ON a.service_id = s.id"
        " WHERE a.is_private = 0"
        "   AND l.is_active = 1 AND l.is_public = 1"
        "   AND s.is_active = 1 AND s.is_public = 1"
        f"  AND {_public_visibility_clause(now)}"
        f"  AND {where}"
    )
    async with db_manager.async_session() as session:
        result = await session.execute(text(query))
        rows = list(result.all())
    return [
        (
            row.id,
            row.title,
            _dt.fromisoformat(row.start) if isinstance(row.start, str) else row.start,
        )
        for row in rows
    ]


async def test_seed_web_stand_clears_days_zero_to_five(db_manager: DBManager) -> None:
    """GH #691 fix round: the stand block must not collide with web e2e factories.

    Existing web e2e specs create their factory activity on day offsets
    0..5 relative to today and expect it to be the ONLY card of its day
    (the home card stack mounts only cards[0..1]); «Сегодня» must stay
    EMPTY out of the box (individual-tariff-group S5). The stand therefore
    parks on days 6..11: nothing dated today..today+5, and every activity
    from today onward lies within [today+6, today+11].
    """
    from datetime import datetime, time, timedelta

    from src.seed.seed import seed_data

    await seed_data(db_manager)

    today = datetime.now(UTC).date()
    factory_zone_end = datetime.combine(today + timedelta(days=6), time.min)
    stand_lo = datetime.combine(today + timedelta(days=6), time.min)
    stand_hi = datetime.combine(today + timedelta(days=11), time.max)
    today_start = datetime.combine(today, time.min)
    async with db_manager.async_session() as session:
        factory_zone = await session.execute(
            text(
                "SELECT COUNT(*) FROM activities"
                f" WHERE start >= '{today_start.isoformat(sep=' ')}'"
                f"   AND start < '{factory_zone_end.isoformat(sep=' ')}'"
            )
        )
        outside_stand = await session.execute(
            text(
                "SELECT COUNT(*) FROM activities"
                f" WHERE start >= '{today_start.isoformat(sep=' ')}'"
                f"   AND (start < '{stand_lo.isoformat(sep=' ')}'"
                f"        OR start > '{stand_hi.isoformat(sep=' ')}')"
            )
        )
    assert factory_zone.scalar() == 0, (
        f"expected NO activities on days 0..5 (today {today}..+5d) — "
        "web e2e factories need each day sole; the seed stand collides"
    )
    assert outside_stand.scalar() == 0, (
        "expected every activity from today onward inside "
        f"[{stand_lo.date()}..{stand_hi.date()}] (stand days 6..11)"
    )


async def test_seed_web_stand_window_in_two_public_locations(db_manager: DBManager) -> None:
    """GH #691: activities of >=2 public locations inside the visible window.

    The web carousel fetches date_from=today .. date_to=today+14; the seed
    stand block must populate that whole window, not only the first day.
    """
    from datetime import datetime, time, timedelta

    from src.seed.seed import seed_data

    await seed_data(db_manager)

    today = datetime.now(UTC).date()
    window_start = datetime.combine(today, time.min)
    window_end = datetime.combine(today + timedelta(days=14), time.max)
    rows = await _public_locations_with_activities(
        db_manager,
        f"a.start >= '{window_start.isoformat(sep=' ')}' AND a.start <= '{window_end.isoformat(sep=' ')}'",
    )
    assert len(rows) >= 2, (
        f"expected activities of >=2 public locations in {today}..+14d, got: {rows}"
    )


async def test_seed_public_list_mirror_matches_endpoint(
    db_manager: DBManager,
    freeze_business_now,
) -> None:
    """GH #765: the raw-SQL mirror agrees with the public endpoint.

    On the same seeded data under the SAME frozen business clock, the
    mirror(s) and the view behind ``GET /api/v1/public/activities``
    answer identically in terms of «empty / non-empty»: the same
    locations come out non-empty (same per-location counts) and the same
    activities are present/absent.

    The clock is pinned INSIDE the stand block (stand day 0 at 11:00 —
    after the 10:00 session started, within the 120-minute booking lead
    of the recordless 12:00 session) so the #765 predicates discriminate:
    started sessions are hidden forever, recordless sessions inside the
    lead window are hidden. A mirror without the #765 clause still
    counts them — this test fails against such a stale mirror (RED
    proven before the clause was added).
    """
    from collections import Counter
    from datetime import datetime as _dt
    from datetime import time, timedelta

    from src.schemas.activity import PublicActivityListParams
    from src.seed.seed import (
        WEB_STAND_FIRST_DAY_OFFSET,
        WEB_STAND_WEEK_START,
        seed_data,
    )
    from src.services import activity as activity_service

    await seed_data(db_manager)

    stand_day = WEB_STAND_WEEK_START + timedelta(days=WEB_STAND_FIRST_DAY_OFFSET)
    frozen = stand_day + timedelta(hours=11)
    freeze_business_now("src.services.activity", frozen)

    window_from = stand_day.date()
    window_to = (stand_day + timedelta(days=2)).date()
    params = PublicActivityListParams(date_from=window_from, date_to=window_to)
    async with db_manager.async_session() as session:
        items, total = await activity_service.list_public_activities_view(session, params)

    async with db_manager.async_session() as session:
        loc_rows = (await session.execute(text("SELECT id, title FROM locations"))).all()
    titles = {row.id: row.title for row in loc_rows}

    lo = _dt.combine(window_from, time.min).isoformat(sep=" ")
    hi = _dt.combine(window_to, time.max).isoformat(sep=" ")
    where = f"a.start >= '{lo}' AND a.start <= '{hi}'"

    mirror_rows = await _public_locations_with_activities(db_manager, where, now=frozen)
    mirror_counts = {row.title: row.n for row in mirror_rows}
    mirror_keys = await _public_activity_keys(db_manager, where, now=frozen)

    endpoint_counts = dict(Counter(titles[item.location_id] for item in items))
    endpoint_keys = sorted((item.id, titles[item.location_id], item.start) for item in items)

    assert mirror_counts == endpoint_counts, (
        f"mirror disagrees with the public endpoint about non-empty locations "
        f"(frozen now={frozen}): mirror={mirror_counts} endpoint={endpoint_counts}"
    )
    assert total == sum(endpoint_counts.values())
    assert sorted(mirror_keys) == endpoint_keys


@pytest.mark.parametrize(("hour", "minute"), [(0, 30), (9, 0), (12, 0), (16, 30), (23, 30)])
async def test_seed_time_proof_at_any_day_zero_run_hour(
    db_manager: DBManager,
    freeze_business_now,
    hour: int,
    minute: int,
) -> None:
    """GH #765 audit pin: the seed is time-proof at ANY run hour of day 0.

    Lesson of GH #708 (the #765 public-list clock): a seed planting dated
    «today» at fixed hours is a time bomb — depending on the wall-clock
    hour of the run it is already started (hidden forever by #765) or
    recordless inside the booking lead window (hidden as well), so a
    freshly seeded DB would show a different public schedule in the
    morning, at 16:30 and in the evening. The seed therefore plants
    nothing inside the web-e2e factory zone (days 0..5 — the GH #691
    contract, ``WEB_STAND_FIRST_DAY_OFFSET = 6``). Pinned here at several
    simulated run hours:

    - the public schedule for «today» is EMPTY, and the mirror under the
      same frozen clock agrees (empty == empty);
    - no seeded activity is recordless inside the lead window
      (``[now, now + SITE_BOOKING_LEAD_MINUTES]``);
    - nothing planted in the forward zone (day 0 00:00 onward) is
      already started (``start < now``).
    """
    from datetime import time

    from src.core.config import settings
    from src.schemas.activity import PublicActivityListParams
    from src.seed.seed import WEB_STAND_WEEK_START, seed_data
    from src.services import activity as activity_service

    await seed_data(db_manager)

    day0 = WEB_STAND_WEEK_START
    frozen = datetime.combine(day0.date(), time(hour, minute))
    freeze_business_now("src.services.activity", frozen)
    lead_cutoff = frozen + timedelta(minutes=settings.SITE_BOOKING_LEAD_MINUTES)

    params = PublicActivityListParams(date_from=day0.date(), date_to=day0.date())
    async with db_manager.async_session() as session:
        items, total = await activity_service.list_public_activities_view(session, params)
    assert items == []
    assert total == 0

    lo = day0.isoformat(sep=" ")
    hi = (day0 + timedelta(days=1)).isoformat(sep=" ")
    rows = await _public_locations_with_activities(
        db_manager,
        f"a.start >= '{lo}' AND a.start < '{hi}'",
        now=frozen,
    )
    assert rows == [], f"mirror sees day-0 activities the endpoint must hide: {rows}"

    async with db_manager.async_session() as session:
        # Recordless sessions inside the lead window are hidden by #765 —
        # a seeded one would make the fresh-DB schedule hour-dependent.
        # Status literals ON PURPOSE (guard-test canon): a drift in
        # ACTIVE_RECORD_STATUSES must fail this pin loudly.
        in_lead = (
            await session.execute(
                text(
                    "SELECT COUNT(*) FROM activities a"
                    " WHERE a.start >= :now AND a.start < :cutoff"
                    "   AND NOT EXISTS (SELECT 1 FROM records r"
                    "           WHERE r.activity_id = a.id"
                    "             AND r.status IN ('waiting', 'visited'))"
                ),
                {
                    "now": frozen.isoformat(sep=" "),
                    "cutoff": lead_cutoff.isoformat(sep=" "),
                },
            )
        ).scalar()
        assert in_lead == 0, (
            f"at run hour {frozen.time()} a recordless seeded activity sits "
            f"inside the booking lead window ({frozen}..{lead_cutoff}) — a "
            "time bomb (GH #708)"
        )
        # Nothing planted in the forward zone may already be in the past —
        # started seed rows are hidden forever (#765).
        started_forward = (
            await session.execute(
                text("SELECT COUNT(*) FROM activities WHERE start >= :day0 AND start < :now"),
                {"day0": lo, "now": frozen.isoformat(sep=" ")},
            )
        ).scalar()
        assert started_forward == 0, (
            f"at run hour {frozen.time()} a seed activity planted in the "
            "forward zone (day 0 00:00 onward) is already started — hidden "
            "forever by #765"
        )


async def test_seed_populates_clients(db_manager: DBManager) -> None:
    """Seed script creates 5 clients."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM clients"))
        assert result.scalar() == 5


async def test_seed_populates_visitors(db_manager: DBManager) -> None:
    """Seed script creates at least 8 visitors."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM visitors"))
        count = result.scalar()
        assert count >= 8


async def test_seed_populates_records(db_manager: DBManager) -> None:
    """Seed script creates at least 5 records."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM records"))
        count = result.scalar()
        assert count >= 5


async def test_seed_populates_visits(db_manager: DBManager) -> None:
    """Seed script creates at least 8 visits."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM visits"))
        count = result.scalar()
        assert count >= 8


async def test_seed_populates_payments(db_manager: DBManager) -> None:
    """Seed script creates at least 5 payments."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT COUNT(*) FROM payments"))
        count = result.scalar()
        assert count >= 5


async def test_seed_raises_on_populated_db(db_manager: DBManager) -> None:
    """Seed is NOT idempotent: running twice on the same DB raises IntegrityError.

    Contract: seed assumes empty DB (see module docstring). E2E test stacks
    wipe the DB before re-seeding. UNIQUE violation is the diagnostic.

    Replaces the old test_seed_is_idempotent which asserted skip-on-exists
    (a contract abolished in #152).
    """
    from sqlalchemy.exc import IntegrityError

    from src.seed.seed import seed_data

    await seed_data(db_manager)  # first run: OK on empty DB

    with pytest.raises(IntegrityError):
        await seed_data(db_manager)  # second run: raises on duplicate PK


async def test_seed_creates_fixed_week_activities(db_manager: DBManager) -> None:
    """Seed creates 10 activities in the fixed reference week (2026-06-15..21)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text(
                "SELECT COUNT(*) FROM activities "
                "WHERE start >= '2026-06-15' AND start < '2026-06-22'"
            )
        )
        assert result.scalar() == 10


async def test_seed_fixed_week_dates_in_range(db_manager: DBManager) -> None:
    """All fixed-week activities fall within 2026-06-15 to 2026-06-21 (Mon-Sun)."""
    from datetime import datetime as _dt

    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text(
                "SELECT start FROM activities "
                "WHERE start >= '2026-06-15' AND start < '2026-06-22' "
                "ORDER BY start"
            )
        )
        rows = result.all()
        assert len(rows) == 10
        for row in rows:
            # SQLite stores datetime as ISO string; parse it.
            start = _dt.fromisoformat(row.start) if isinstance(row.start, str) else row.start
            assert start.year == 2026, f"{start}: expected year 2026"
            assert start.month == 6, f"{start}: expected month 6"
            assert 15 <= start.day <= 21, f"{start}: expected day 15-21"


async def test_seed_activities_pinned_to_functional_weeks(db_manager: DBManager) -> None:
    """GH #422: all fixed-week seed activities land exactly in their spans.

    Guard canon #341: expected spans and counts are LITERALS here —
    deliberately NOT imported from the seed's WEEK_*/FUNC_WEEK_START
    constants, so editing a seed week constant fails loudly in this test
    instead of silently following the constant (importing them would make
    the guard vacuous).

    ev_* spans (inclusive Mon…Sun), counts from the seed's week lists:
      week 1 (WEEK_START):  2026-05-18…24 — 28 activities
      week 2 (WEEK2_START): 2026-05-25…31 —  8 activities
      week 3 (WEEK3_START): 2026-06-01…07 —  9 activities
    Together with the 10 ev_fixed_* in 2026-06-15…21 (guarded above) these
    fixed spans account for 55 of the 64 seeded rows. The remaining 9 are
    the GH #691 guest web stand (ev_web_*): anchored to the seed-run
    midnight, deliberately OUTSIDE all four fixed spans — their placement
    (today / +14d window, ≥2 public locations) is guarded by the
    test_seed_web_stand_* tests; THIS test pins only their count (9).
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text(
                "SELECT CASE "
                "WHEN start >= '2026-05-18' AND start < '2026-05-25' THEN 'w1' "
                "WHEN start >= '2026-05-25' AND start < '2026-06-01' THEN 'w2' "
                "WHEN start >= '2026-06-01' AND start < '2026-06-08' THEN 'w3' "
                "WHEN start >= '2026-06-15' AND start < '2026-06-22' THEN 'fixed' "
                "ELSE 'web' END AS bucket, COUNT(*) AS n "
                "FROM activities GROUP BY bucket"
            )
        )
        buckets = {row.bucket: row.n for row in result}

    expected = {"w1": 28, "w2": 8, "w3": 9, "fixed": 10, "web": 9}
    assert buckets == expected, (
        f"Seed activity week distribution drifted from the fixed weeks "
        f"(+ 9-row GH #691 web stand) (expected {expected}, got {buckets})"
    )


async def test_seed_photos_fixed_dates(db_manager: DBManager) -> None:
    """Seed photos carry fixed rising created_at (2026-06-15..23, noon).

    Guard test: expectations are hardcoded literals ON PURPOSE (not imported
    from PHOTO_FIXED_DATES) so a later edit of the seed constant fails loudly
    here instead of silently passing. Rising dates are the determinism
    contract behind DESC ordering of the photos feed.
    """
    from datetime import datetime as _dt

    from src.seed.seed import seed_data

    await seed_data(db_manager)

    expected: list[_dt] = [
        _dt(2026, 6, 15, 12, 0, 0),
        _dt(2026, 6, 16, 12, 0, 0),
        _dt(2026, 6, 17, 12, 0, 0),
        _dt(2026, 6, 18, 12, 0, 0),
        _dt(2026, 6, 19, 12, 0, 0),
        _dt(2026, 6, 20, 12, 0, 0),
        _dt(2026, 6, 21, 12, 0, 0),
        _dt(2026, 6, 22, 12, 0, 0),
        _dt(2026, 6, 23, 12, 0, 0),
    ]

    async with db_manager.async_session() as session:
        result = await session.execute(text("SELECT created_at FROM photos ORDER BY created_at"))
        rows = result.all()
        assert len(rows) == 9

        dates: list[_dt] = []
        for row in rows:
            # SQLite stores datetime as ISO string; parse it.
            created_at = (
                _dt.fromisoformat(row.created_at)
                if isinstance(row.created_at, str)
                else row.created_at
            )
            dates.append(created_at)

        # Determinism contract: the exact date set, strictly rising order.
        assert dates == expected, f"Photo created_at set drifted, got {dates}"
        assert len(set(dates)) == 9, "Photo created_at values must be unique"


async def test_seed_cabinet_photos_delta(db_manager: DBManager) -> None:
    """#513 cabinet seed delta: c1 owns ONE non-public photo (С3 — the
    cabinet shows it with «Не опубликовано», the guest gallery must not
    show it), c2 owns ONE photo (С2 — second-client isolation on the
    photos screen; c2 already carries record+visit+payment).

    Everything else stays public — the public gallery feed is unchanged
    by this delta. No new tag links ride along (photo_tags stays at 5).
    Expectations are hardcoded literals ON PURPOSE (guard-test canon,
    same as the fixed-dates pin above).
    """
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        # c1 «Анна Иванова»: 3 photos total — 2 public (ph1, ph2) +
        # exactly 1 private with the pinned filename.
        result = await session.execute(
            text(
                "SELECT filename, is_public FROM photos "
                "WHERE client_id = (SELECT id FROM clients "
                "WHERE phone = '+79001234567') ORDER BY created_at"
            )
        )
        c1_rows = result.all()
        assert len(c1_rows) == 3
        assert [row.is_public for row in c1_rows] == [True, True, False]
        assert c1_rows[-1].filename == "/images/cabinet-draft.jpg"

        # c2 «Мария Петрова»: exactly 1 photo, non-public, pinned filename.
        result = await session.execute(
            text(
                "SELECT filename, is_public FROM photos "
                "WHERE client_id = (SELECT id FROM clients "
                "WHERE phone = '+79002345678')"
            )
        )
        c2_rows = result.all()
        assert len(c2_rows) == 1
        assert not c2_rows[0].is_public
        assert c2_rows[0].filename == "/images/maria-canvas.jpg"

        # Public gallery is untouched: exactly the 7 original photos.
        result = await session.execute(text("SELECT COUNT(*) FROM photos WHERE is_public = 1"))
        assert result.scalar() == 7

        # No tag links on the delta rows (photo_tags stays at 5).
        result = await session.execute(text("SELECT COUNT(*) FROM photo_tags"))
        assert result.scalar() == 5


async def test_seed_records_link_to_fixed_week(db_manager: DBManager) -> None:
    """All 6 seed records link to fixed-week activities (2026-06-15..21)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text("SELECT r.id, a.start FROM records r JOIN activities a ON r.activity_id = a.id")
        )
        rows = result.all()
        assert len(rows) == 6
        for row in rows:
            start = str(row.start)
            assert "2026-06-15" <= start[:10] <= "2026-06-21", (
                f"Record {row.id}: activity outside the fixed week, start={start}"
            )


async def test_seed_records_match_original_master_service(db_manager: DBManager) -> None:
    """Seed records link to fixed-week activities matching original (master, service) pairs.

    Original mapping (aliases → business keys; ids are UUIDs now, so the
    pairs are pinned by client name + service title + staff last name):
      r1 → Середа/Морской пейзаж Mon   (client Анна Иванова)
      r2 → Большакова/Ручная лепка Mon (client Мария Петрова)
      r3 → П./Картина акрилом Tue      (client Елена Сидорова)
      r4 → Середа/Мини-картина акрилом Tue (client Анна Иванова)
      r5 → Середа/Морской пейзаж Thu   (client Ольга Новикова)
      r6 → Середа/Морской пейзаж Sat   (client Дмитрий Козлов)
    """
    from datetime import datetime as _dt

    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        result = await session.execute(
            text(
                "SELECT c.name AS client_name, s.title AS service_title, "
                "st.last_name AS master_last_name, a.start AS start "
                "FROM records r "
                "JOIN activities a ON r.activity_id = a.id "
                "JOIN services s ON a.service_id = s.id "
                "JOIN staff st ON a.master_id = st.id "
                "JOIN clients c ON r.client_id = c.id"
            )
        )
        rows = result.all()

        def _parse_dt(val: object) -> _dt:
            """Parse ISO string from SQLite into datetime."""
            return _dt.fromisoformat(val) if isinstance(val, str) else val

        expected: set[tuple[str, str, str, int]] = {
            ("Анна Иванова", "Морской пейзаж", "Середа", 0),  # r1
            ("Мария Петрова", "Ручная лепка", "Большакова", 0),  # r2
            ("Елена Сидорова", "Картина акрилом", "П.", 1),  # r3
            ("Анна Иванова", "Мини-картина акрилом", "Середа", 1),  # r4
            ("Ольга Новикова", "Морской пейзаж", "Середа", 3),  # r5
            ("Дмитрий Козлов", "Морской пейзаж", "Середа", 5),  # r6
        }
        actual = {
            (r.client_name, r.service_title, r.master_last_name, _parse_dt(r.start).weekday())
            for r in rows
        }
        assert actual == expected


async def test_seed_handles_month_boundary_overflow(db_manager: DBManager) -> None:
    """Regression for seed.py:286 — day arithmetic must not overflow month boundary.

    Bug: week_start.replace(day=week_start.day + day) raises ValueError when
    the resulting day exceeds the month's length (e.g., June 29 + day=2 = 31,
    but June has only 30 days). The fix must use timedelta or equivalent.

    Triggered by: WEEK3_START computing to 2026-06-29 (a Monday), so day=2
    (Wednesday) gives day=31 which is invalid for June.
    """
    from datetime import datetime

    from src.seed import seed as seed_module
    from src.seed.seed import seed_data

    original_week3 = seed_module.WEEK3_START
    # June has 30 days; 29 + 2 = 31 → ValueError before fix
    seed_module.WEEK3_START = datetime(2026, 6, 29)
    try:
        await seed_data(db_manager)
        async with db_manager.async_session() as session:
            result = await session.execute(text("SELECT COUNT(*) FROM activities"))
            count = result.scalar()
            assert count > 0, "Expected activities to be created after seed"
    finally:
        seed_module.WEEK3_START = original_week3


# ---------------------------------------------------------------------------
# GH #599 Task 7 — specialty dictionary seed (spec §6)
# ---------------------------------------------------------------------------


async def test_seed_specialties_dictionary_enriched(db_manager: DBManager) -> None:
    """GH #599 §6: the dev seed ships ≥3 directions, including a FREE leaf
    (no services, no staff links) — the distinguishing data of e2e scenario
    5c (deleting a free direction)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        titles = set((await session.execute(text("SELECT title FROM specialties"))).scalars())
        assert len(titles) >= 3, (
            f"seed enrichment (§6): expected ≥3 specialties, got {sorted(titles)}"
        )
        assert {"Живопись", "Керамика", "Декор"} <= titles

        # «Декор» is the free leaf: nothing references it
        free = await session.execute(
            text(
                "SELECT COUNT(*) FROM specialties sp "
                "WHERE sp.title = 'Декор' "
                "AND NOT EXISTS (SELECT 1 FROM services s "
                "                WHERE s.specialty_id = sp.id) "
                "AND NOT EXISTS (SELECT 1 FROM staff_specialties ss "
                "                WHERE ss.specialty_id = sp.id)"
            )
        )
        assert free.scalar() == 1, "«Декор» must be a free direction (no links)"


async def test_seed_staff_multi_specialty_entered_not_alphabetical(
    db_manager: DBManager,
) -> None:
    """GH #599 §6: ≥1 staff member carries 2+ directions entered NOT in
    alphabetical order — the distinguishing data of spec scenario 2 and the
    sorting tests (the display string stays alphabetical: «Живопись,
    Керамика», never the input order)."""
    from src.seed.seed import seed_data

    await seed_data(db_manager)

    async with db_manager.async_session() as session:
        # Анастасия П. carries both directions
        linked = set(
            (
                await session.execute(
                    text(
                        "SELECT sp.title FROM staff_specialties ss "
                        "JOIN specialties sp ON sp.id = ss.specialty_id "
                        "JOIN staff st ON st.id = ss.staff_id "
                        "WHERE st.first_name = 'Анастасия' AND st.last_name = 'П.'"
                    )
                )
            ).scalars()
        )
        assert linked == {"Живопись", "Керамика"}

        # D5-shaped coherence: every master section carries ≥1 direction
        bare = await session.execute(
            text(
                "SELECT COUNT(*) FROM masters m WHERE NOT EXISTS ("
                "SELECT 1 FROM staff_specialties ss WHERE ss.staff_id = m.staff_id)"
            )
        )
        assert bare.scalar() == 0, "a seeded master section has no direction"


def test_seed_specialty_literals_non_alphabetical_guard() -> None:
    """Guard the DATA literals (not the DB): the multi-direction input is
    written NOT in alphabetical order and the dictionary holds ≥3 titles —
    requirements of §6 that the unordered link table cannot express."""
    from src.seed.seed import _MASTER_SPECIALTIES, _SPECIALTY_RAW

    assert len(_SPECIALTY_RAW) >= 3
    multi = [list(specs) for specs in _MASTER_SPECIALTIES.values() if len(specs) >= 2]
    assert multi, "seed enrichment (§6): no staff with 2+ specialties"
    assert any(specs != sorted(specs) for specs in multi), (
        "seed enrichment (§6): the multi-direction input order must NOT be alphabetical"
    )
    # every referenced alias is declared in the dictionary section
    declared = {alias for alias, _title in _SPECIALTY_RAW}
    for specs in _MASTER_SPECIALTIES.values():
        assert set(specs) <= declared, "master section references an undeclared specialty"
