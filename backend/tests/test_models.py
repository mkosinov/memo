"""Test all ORM models — import, table creation, CRUD round-trip."""

from datetime import datetime
from typing import ClassVar

import pytest
from sqlalchemy import create_engine, event, inspect
from sqlalchemy.orm import Session

from src.db.base import Base
from src.models import (
    Activity,
    Client,
    Location,
    Master,
    Material,
    Payment,
    Photo,
    Position,
    Record,
    Service,
    Staff,
    Tag,
    Tariff,
    User,
    UserSettings,
    Visit,
    Visitor,
)
from src.models.specialty import Specialty
from src.util.utc import utc_now


def _make_engine():
    """In-memory SQLite engine with string-based FK support."""
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


def _create_all_and_session(engine):
    """Create tables and return a Session."""
    # Import models so they register with Base.metadata
    from src.models import (  # noqa: F401
        Activity,
        Client,
        Location,
        Master,
        Material,
        Payment,
        Photo,
        Position,
        Record,
        Service,
        Staff,
        Tag,
        Tariff,
        User,
        Visit,
        Visitor,
        activity_tags,
        client_tags,
        location_tags,
        master_tags,
        photo_tags,
        record_tags,
        service_tags,
        visitor_tags,
    )
    Base.metadata.create_all(engine)
    return Session(engine)


def _mk_master(session: Session, *, first_name: str = "A", last_name: str = "B",
               color: str = "#000000") -> str:
    """GH #266: create Staff card + masters extension; return the shared id."""
    staff = Staff(first_name=first_name, last_name=last_name)
    session.add(staff)
    session.flush()
    session.add(Master(staff_id=staff.id, color=color))
    session.flush()
    return staff.id


def _mk_specialty(session: Session, title: str = "Живопись") -> Specialty:
    """GH #599: create a dictionary row for service FK links."""
    row = Specialty(title=title)
    session.add(row)
    session.flush()
    return row


@pytest.mark.pure_unit
class TestModelImports:
    """All models and join tables are importable from src.models."""

    def test_imports(self):
        from src.models import (
            Activity,
            Client,
            Location,
            Master,
            Material,
            Payment,
            Photo,
            Record,
            Service,
            Tag,
            Tariff,
            User,
            UserSettings,
            Visit,
            Visitor,
        )
        # Verify they are actual classes / Table objects
        for cls in [Master, User, Location, Service, Tariff, Tag,
                    Activity, Client, Visitor, Photo, Record, Visit, Payment,
                    Material, UserSettings]:
            assert hasattr(cls, "__tablename__")

    def test_all_exports(self):
        from src.models import __all__
        expected = [
            "AbstractModel", "AbstractModelSoftDelete",
            "Staff", "Master", "Position", "User", "UserProfile", "Location",
            "Service", "ServiceMaterial", "Tariff", "Tag",
            "Activity", "Client", "Visitor", "Photo", "Record", "Visit", "Payment",
            "Material", "UserSettings", "AuditLog", "MediaFolder", "MediaImage",
            "Specialty",  # GH #599 — the specialties dictionary
            "OtpCode",  # #499 §4.1 — re-exported from src.auth.otp
            "AuthCall", "AuthCallAttempt",  # #593 §Хранение — re-exported from src.auth.callcheck
            "ArchiveStatus", "Channel", "RecordStatus", "UserRole",
            # #850 → #913: the accounts directory + ledger, the payment
            # methods vertical and the commission periods.
            "Account", "AccountOperation",
            "AccountOperationSlot", "AccountOperationType",
            "CommissionKind",
            "PaymentMethod", "PaymentMethodCommission",
            "Certificate", "CertificateOperation", "CertificateSettings",
            "ShopOffer", "ShopOrder", "ShopOrderItem",
            "ShopPaymentAttempt", "ShopPaymentNotice",
            "service_tags", "activity_tags", "photo_tags",
            "master_tags", "location_tags", "client_tags", "visitor_tags", "record_tags",
            "staff_positions",
            "staff_specialties",  # GH #599 — the staff ↔ specialty M2M
            "payment_method_locations",  # #913 — the availability M2M
        ]
        assert sorted(__all__) == sorted(expected)


@pytest.mark.unit
class TestModelTables:
    """Each model maps to the correct table name and has expected columns."""

    @pytest.fixture
    def inspector(self):
        engine = _make_engine()
        _create_all_and_session(engine)
        return inspect(engine)

    @pytest.mark.parametrize("table_name", [
        "masters", "users", "locations", "services", "tariffs",
        "tags", "activities", "clients", "visitors",
        "photos", "records", "visits", "payments",
        "materials", "user_settings",
        "service_tags", "activity_tags", "photo_tags",
        "master_tags", "location_tags", "client_tags", "visitor_tags", "record_tags",
    ])
    def test_table_exists(self, inspector, table_name):
        tables = inspector.get_table_names()
        assert table_name in tables


@pytest.mark.unit
class TestModelCrud:
    """Each model can be created, saved, and read back with correct values."""

    @pytest.fixture
    def session(self):
        engine = _make_engine()
        s = _create_all_and_session(engine)
        yield s
        s.close()

    def _now(self) -> datetime:
        return utc_now()

    def test_master_crud(self, session: Session):
        """GH #266: the card (Staff) + the schedule extension (Master) —
        one id shared by both, names on the card, color on the
        extension (GH #599: the directions live in the staff_specialties
        M2M, not on the extension row)."""
        from src.models import Master
        staff = Staff(
            first_name="Anna",
            last_name="Ivanova",
            avatar_url="https://example.com/avatar.jpg",
        )
        session.add(staff)
        session.flush()
        session.add(Master(staff_id=staff.id, color="#FF5733"))
        session.flush()

        card = session.get(Staff, staff.id)
        assert card.first_name == "Anna"
        assert card.last_name == "Ivanova"
        assert card.avatar_url == "https://example.com/avatar.jpg"
        assert card.is_active is True
        ext = session.get(Master, staff.id)
        assert ext.staff_id == staff.id
        assert ext.color == "#FF5733"
        assert ext.is_active is True

    def test_user_crud(self, session: Session):
        from src.models import User
        u = User(
            phone="+79001234567",
            email="test@example.com",
            password_hash="hashed_pw",
            role="admin",
            email_is_confirmed=True,
            phone_is_confirmed=False,
        )
        session.add(u)
        session.flush()
        fetched = session.get(User, u.id)
        assert fetched.phone == "+79001234567"
        assert fetched.email == "test@example.com"
        assert fetched.role == "admin"

    def test_staff_user_fk_nullable(self, session: Session):
        """#611: the account↔card identity link is the card-side
        ``staff.user_id`` (nullable unique FK) — a linked card round-trips
        and an unlinked card stays legal (users.staff_id is GONE)."""
        from src.models import Staff, User
        u = User(
            phone="+79001111111",
            password_hash="h",
            role="master",
        )
        session.add(u)
        session.flush()
        linked = Staff(first_name="Ольга", last_name="Иванова", user_id=u.id)
        unlinked = Staff(first_name="Мария", last_name="Петрова")
        session.add_all([linked, unlinked])
        session.flush()
        assert session.get(Staff, linked.id).user_id == u.id
        assert session.get(Staff, unlinked.id).user_id is None
        assert not hasattr(User, "staff_id"), "users.staff_id is removed (#611)"

    def test_user_profile_all_columns_optional(self, session: Session):
        """GH #262 §3.1: every column is optional — a bare user_id row is
        valid (lazy creation starts from an empty profile)."""
        from datetime import date

        from src.models import User, UserProfile
        u = User(phone="+79002222222", password_hash="h", role="admin")
        session.add(u)
        session.flush()

        profile = UserProfile(user_id=u.id)
        session.add(profile)
        session.flush()
        fetched = session.get(UserProfile, profile.id)
        assert fetched.user_id == u.id
        assert fetched.patronymic is None
        assert fetched.birth_date is None
        assert fetched.passport_series_number is None

        # Round-trip a fully populated row.
        fetched.patronymic = "Петровна"
        fetched.birth_date = date(1990, 5, 1)
        fetched.passport_series_number = "4510 123456"
        session.flush()
        again = session.get(UserProfile, profile.id)
        assert again.patronymic == "Петровна"
        assert again.birth_date == date(1990, 5, 1)

    def test_location_crud(self, session: Session):
        from src.models import Location
        loc = Location(
            title="Studio 1",
            address="Moscow, street 1",
            description="Main hall",
            capacity=20,
            yandex_map_url="https://yandex.ru/map/1",
            review_url="https://example.com/review",
            record_info="Ring the bell",
            image_url="https://example.com/img.jpg",
        )
        session.add(loc)
        session.flush()
        fetched = session.get(Location, loc.id)
        assert fetched.title == "Studio 1"
        assert fetched.capacity == 20

    def test_service_crud(self, session: Session):
        from src.models import Service
        svc = Service(
            title="Portrait Painting",
            description="Learn to paint portraits",
            image_url="https://example.com/service.jpg",
            specialty_id=_mk_specialty(session).id,
            min_age=12,
            max_age=99,
            duration=120,
            record_info="Bring your own brushes",
        )
        session.add(svc)
        session.flush()
        fetched = session.get(Service, svc.id)
        assert fetched.title == "Portrait Painting"
        assert fetched.duration == 120

    def test_tariff_crud(self, session: Session):
        from src.models import Service, Tariff
        svc = Service(
            title="S1", description="d", image_url="http://x.com/i",
            specialty_id=_mk_specialty(session).id,
            min_age=1, max_age=99, duration=60, record_info="r",
        )
        session.add(svc)
        session.flush()
        t = Tariff(
            service_id=svc.id,
            title="Single Visit",
            description="One-time payment",
            price=1500,
        )
        session.add(t)
        session.flush()
        fetched = session.get(Tariff, t.id)
        assert fetched.title == "Single Visit"
        assert fetched.price == 1500
        assert fetched.service_id == svc.id

    def test_tag_crud(self, session: Session):
        from src.models import Tag
        t = Tag(title="beginner")
        session.add(t)
        session.flush()
        fetched = session.get(Tag, t.id)
        assert fetched.title == "beginner"

    def test_tag_unique_title(self, session: Session):
        """GH #172: Tag.title carries the UNIQUE constraint — a second Tag
        with the same title must fail at flush with IntegrityError."""
        from sqlalchemy.exc import IntegrityError

        from src.models import Tag
        session.add(Tag(title="dup"))
        session.flush()
        session.add(Tag(title="dup"))
        try:
            session.flush()
            assert False, "Expected IntegrityError for duplicate tag title"
        except IntegrityError:
            pass
        finally:
            session.rollback()

    def test_material_crud(self, session: Session):
        from src.models import Material
        m = Material(
            title="Масло",
            description="Масляные краски на основе льняного масла",
        )
        session.add(m)
        session.flush()
        fetched = session.get(Material, m.id)
        assert fetched.title == "Масло"
        assert fetched.description == "Масляные краски на основе льняного масла"
        assert fetched.is_active is True
        assert fetched.created_at is not None
        assert fetched.updated_at is not None

    def test_activity_crud(self, session: Session):
        from src.models import Activity, Location, Service
        now = self._now()
        m_id = _mk_master(session)
        _spec = _mk_specialty(session, "живопись")
        svc = Service(title="S", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=1, max_age=99, duration=60, record_info="r")
        loc = Location(title="L", capacity=10)
        session.add_all([svc, loc])
        session.flush()
        a = Activity(
            master_id=m_id,
            service_id=svc.id,
            location_id=loc.id,
            start=now,
            duration=90,
            capacity=15,
            is_private=True,
            comment="Private event",
            record_info="Arrive 10 min early",
        )
        session.add(a)
        session.flush()
        fetched = session.get(Activity, a.id)
        assert fetched.master_id == m_id
        assert fetched.is_private is True
        assert fetched.comment == "Private event"

    def test_client_crud(self, session: Session):
        from src.models import Client
        c = Client(
            name="Maria Petrova",
            phone="+79002223344",
            email="maria@example.com",
            channel="telegram",
        )
        session.add(c)
        session.flush()
        fetched = session.get(Client, c.id)
        assert fetched.name == "Maria Petrova"
        assert fetched.channel == "telegram"

    def test_client_nullable_fields(self, session: Session):
        """Client name, phone, and channel can be NULL (optional fields).

        A client may be created with incomplete info (e.g. walk-in without
        phone or name). The database must allow NULL for these columns.
        """
        from src.models import Client
        c = Client(
            name=None,
            phone=None,
            email=None,
            channel=None,
        )
        session.add(c)
        session.flush()
        fetched = session.get(Client, c.id)
        assert fetched.name is None
        assert fetched.phone is None
        assert fetched.email is None
        assert fetched.channel is None

    def test_client_nullable_via_inspector(self):
        """Verify the clients table DDL declares name, phone, channel as nullable."""
        engine = _make_engine()
        _create_all_and_session(engine)
        insp = inspect(engine)
        cols = {col["name"]: col for col in insp.get_columns("clients")}
        assert cols["name"]["nullable"] is True, "clients.name should be nullable"
        assert cols["phone"]["nullable"] is True, "clients.phone should be nullable"
        assert cols["channel"]["nullable"] is True, "clients.channel should be nullable"

    def test_visitor_crud(self, session: Session):
        from src.models import Client, Visitor
        c = Client(name="Parent", phone="+79001111111", channel="phone")
        session.add(c)
        session.flush()
        v = Visitor(
            client_id=c.id,
            name="Child Visitor",
            age=8,
        )
        session.add(v)
        session.flush()
        fetched = session.get(Visitor, v.id)
        assert fetched.name == "Child Visitor"
        assert fetched.age == 8

    def test_photo_crud(self, session: Session):
        from src.models import Photo
        p = Photo(filename="photo_001.jpg")
        session.add(p)
        session.flush()
        fetched = session.get(Photo, p.id)
        assert fetched.filename == "photo_001.jpg"
        assert fetched.client_id is None
        assert fetched.location_id is None
        assert fetched.is_public is False  # default

    def test_photo_is_public(self, session: Session):
        from src.models import Photo
        p = Photo(filename="photo_002.jpg", is_public=True)
        session.add(p)
        session.flush()
        fetched = session.get(Photo, p.id)
        assert fetched.is_public is True

    def test_record_crud(self, session: Session):
        from src.models import Activity, Client, Location, Record, Service
        now = self._now()
        m_id = _mk_master(session)
        _spec = _mk_specialty(session, "живопись")
        svc = Service(title="S", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=1, max_age=99, duration=60, record_info="r")
        loc = Location(title="L", capacity=10)
        client = Client(name="Client", phone="+79001234567", channel="phone")
        session.add_all([svc, loc, client])
        session.flush()
        act = Activity(master_id=m_id, service_id=svc.id, location_id=loc.id,
                        start=now, duration=60, capacity=10)
        session.add(act)
        session.flush()
        r = Record(
            activity_id=act.id,
            client_id=client.id,
            status="confirmed",
            seats=2,
            comment="Window seat please",
        )
        session.add(r)
        session.flush()
        fetched = session.get(Record, r.id)
        assert fetched.status == "confirmed"
        assert fetched.seats == 2

    def test_visit_crud(self, session: Session):
        from src.models import (
            Activity,
            Client,
            Location,
            Record,
            Service,
            Visit,
            Visitor,
        )
        now = self._now()
        m_id = _mk_master(session)
        _spec = _mk_specialty(session, "живопись")
        svc = Service(title="S", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=1, max_age=99, duration=60, record_info="r")
        loc = Location(title="L", capacity=10)
        client = Client(name="C", phone="+79001234567", channel="phone")
        session.add_all([svc, loc, client])
        session.flush()
        act = Activity(master_id=m_id, service_id=svc.id, location_id=loc.id,
                        start=now, duration=60, capacity=10)
        session.add(act)
        session.flush()
        rec = Record(activity_id=act.id, status="confirmed", seats=1)
        session.add(rec)
        session.flush()
        vis = Visitor(client_id=client.id, name="V")
        session.add(vis)
        session.flush()
        visit = Visit(
            record_id=rec.id,
            visitor_id=vis.id,
            price=1500,
            status="visited",
        )
        session.add(visit)
        session.flush()
        fetched = session.get(Visit, visit.id)
        assert fetched.price == 1500
        assert fetched.status == "visited"

    def test_payment_crud(self, session: Session):
        from src.models import (
            Account,
            Activity,
            Client,
            Location,
            Payment,
            PaymentMethod,
            Record,
            Service,
        )
        now = self._now()
        m_id = _mk_master(session)
        _spec = _mk_specialty(session, "живопись")
        svc = Service(title="S", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=1, max_age=99, duration=60, record_info="r")
        loc = Location(title="L", capacity=10)
        client = Client(name="C", phone="+79001234567", channel="phone")
        session.add_all([svc, loc, client])
        session.flush()
        act = Activity(master_id=m_id, service_id=svc.id, location_id=loc.id,
                        start=now, duration=60, capacity=10)
        session.add(act)
        session.flush()
        rec = Record(activity_id=act.id, status="confirmed", seats=1)
        session.add(rec)
        session.flush()
        # #913: the ONE payment-method link (the #850 ``cashbox_id``
        # renamed) — the account is reached THROUGH the method.
        acc = Account(
            id="fee1289b-d6b8-5e88-8761-68a098e0d315",  # built-in (migration canon)
            name="Карта",
        )
        session.add(acc)
        session.flush()
        pm = PaymentMethod(
            id="fee1289b-d6b8-5e88-8761-68a098e0d315",  # method uuid = account uuid (#913)
            account_id=acc.id,
            name="Карта",
            legacy_code="card",
        )
        session.add(pm)
        session.flush()
        p = Payment(
            record_id=rec.id,
            amount=3000,
            payment_method_id=pm.id,
        )
        session.add(p)
        session.flush()
        fetched = session.get(Payment, p.id)
        assert fetched.amount == 3000
        assert fetched.payment_method_id == pm.id
        # The API v1 adapter reads the method row: name + legacy code;
        # the account rides the method (id + name).
        assert fetched.payment_method_name == "Карта"
        assert fetched.account_id == acc.id
        assert fetched.account_name == "Карта"
        assert fetched.method == "card"

    def test_service_has_no_material_hint_column(self, session: Session):
        """GH #223 Task 13: material_hint is retired from the Service model."""
        from src.models import Service

        assert not hasattr(Service, "material_hint")

        svc = Service(
            title="Post-retirement Service",
            description="desc",
            image_url="https://example.com/img.jpg",
            specialty_id=_mk_specialty(session, "Керамика").id,
            min_age=5,
            max_age=50,
            duration=90,
            record_info="Just come",
        )
        session.add(svc)
        session.flush()
        fetched = session.get(Service, svc.id)
        assert fetched.title == "Post-retirement Service"
        assert not hasattr(fetched, "material_hint")

    def test_location_with_location_hint(self, session: Session):
        """Location can be created with an optional location_hint field."""
        from src.models import Location
        loc = Location(
            title="Main Studio",
            address="Moscow, Arbat 1",
            capacity=20,
            location_hint="1 этаж, светлая студия с панорамными окнами",
        )
        session.add(loc)
        session.flush()
        fetched = session.get(Location, loc.id)
        assert fetched.location_hint == "1 этаж, светлая студия с панорамными окнами"

    def test_location_location_hint_nullable(self, session: Session):
        """Location can be created without location_hint (nullable)."""
        from src.models import Location
        loc = Location(
            title="No Hint Location",
            capacity=10,
        )
        session.add(loc)
        session.flush()
        fetched = session.get(Location, loc.id)
        assert fetched.location_hint is None

    def test_service_tags_join(self, session: Session):
        from src.models import Service, Tag, service_tags
        _spec = _mk_specialty(session, "керамика")
        svc = Service(title="S2", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=5, max_age=50, duration=90, record_info="r")
        tag1 = Tag(title="for-kids")
        tag2 = Tag(title="weekend")
        session.add_all([svc, tag1, tag2])
        session.flush()
        session.execute(service_tags.insert().values(service_id=svc.id, tag_id=tag1.id))
        session.execute(service_tags.insert().values(service_id=svc.id, tag_id=tag2.id))
        session.flush()
        # Verify via raw select
        from sqlalchemy import select
        rows = session.execute(select(service_tags.c.tag_id).where(
            service_tags.c.service_id == svc.id
        )).all()
        assert len(rows) == 2
        tag_ids = {r[0] for r in rows}
        assert tag1.id in tag_ids
        assert tag2.id in tag_ids

    def test_activity_tags_join(self, session: Session):
        from sqlalchemy import select

        from src.models import Activity, Location, Service, Tag, activity_tags
        now = self._now()
        m_id = _mk_master(session)
        _spec = _mk_specialty(session, "живопись")
        svc = Service(title="S3", description="d", image_url="http://x.com/i", specialty_id=_spec.id,
                       min_age=1, max_age=99, duration=60, record_info="r")
        loc = Location(title="L3", capacity=10)
        tag = Tag(title="private-class")
        session.add_all([svc, loc, tag])
        session.flush()
        act = Activity(master_id=m_id, service_id=svc.id, location_id=loc.id,
                        start=now, duration=60, capacity=10)
        session.add(act)
        session.flush()
        session.execute(activity_tags.insert().values(activity_id=act.id, tag_id=tag.id))
        session.flush()
        rows = session.execute(select(activity_tags.c.activity_id).where(
            activity_tags.c.tag_id == tag.id
        )).all()
        assert len(rows) == 1
        assert rows[0][0] == act.id

    def test_photo_tags_join(self, session: Session):
        from sqlalchemy import select

        from src.models import Photo, Tag, photo_tags
        p = Photo(filename="pic.jpg")
        tag = Tag(title="portrait")
        session.add_all([p, tag])
        session.flush()
        session.execute(photo_tags.insert().values(photo_id=p.id, tag_id=tag.id))
        session.flush()
        rows = session.execute(select(photo_tags.c.photo_id).where(
            photo_tags.c.tag_id == tag.id
        )).all()
        assert len(rows) == 1
        assert rows[0][0] == p.id

    def test_master_tags_join(self, session: Session):
        from sqlalchemy import select

        from src.models import Tag, master_tags
        m_id = _mk_master(session, first_name="Elena", last_name="Sidorova",
                          color="#33FF57")
        tag = Tag(title="pottery-master")
        session.add(tag)
        session.flush()
        session.execute(master_tags.insert().values(master_id=m_id, tag_id=tag.id))
        session.flush()
        rows = session.execute(select(master_tags.c.master_id).where(
            master_tags.c.tag_id == tag.id
        )).all()
        assert len(rows) == 1
        assert rows[0][0] == m_id

    def test_user_settings_crud(self, session: Session):
        """UserSettings can be created, saved, and read back with correct values."""
        from src.models import User, UserSettings

        u = User(phone="+79009999999", password_hash="h", role="admin")
        session.add(u)
        session.flush()

        us = UserSettings(
            user_id=u.id,
            theme="dark",            language="ru",
            column_order_staff='["last_name","color"]',
            column_order_locations='["name","capacity"]',
        )
        session.add(us)
        session.flush()

        fetched = session.get(UserSettings, us.id)
        assert fetched.user_id == u.id
        assert fetched.theme == "dark"
        assert fetched.language == "ru"
        assert fetched.column_order_staff == '["last_name","color"]'
        assert fetched.column_order_locations == '["name","capacity"]'
        # UserSettings switched to hard-delete base (task #194): no is_active column.
        assert not hasattr(fetched, "is_active")

    def test_user_settings_defaults(self, session: Session):
        """UserSettings columns use sensible defaults."""
        from src.models import User, UserSettings

        u = User(phone="+79008888888", password_hash="h", role="admin")
        session.add(u)
        session.flush()

        us = UserSettings(user_id=u.id)
        session.add(us)
        session.flush()

        fetched = session.get(UserSettings, us.id)
        assert fetched.theme == "light"
        assert fetched.language == "ru"
        assert fetched.column_order_staff == "[]"
        assert fetched.column_order_locations == "[]"

    def test_user_settings_unique_user_id(self, session: Session):
        """Two UserSettings rows cannot share the same user_id."""
        from src.models import User, UserSettings

        u = User(phone="+79007777777", password_hash="h", role="admin")
        session.add(u)
        session.flush()

        us1 = UserSettings(user_id=u.id, theme="light")
        session.add(us1)
        session.flush()

        us2 = UserSettings(user_id=u.id, theme="dark")
        session.add(us2)
        try:
            session.flush()
            # If we get here, the unique constraint is missing — fail the test.
            assert False, "Expected IntegrityError for duplicate user_id"
        except Exception as exc:
            # SQLite wraps it in OperationalError or IntegrityError
            assert "UNIQUE" in str(exc) or "unique" in str(exc).lower()
        finally:
            session.rollback()


@pytest.mark.pure_unit
class TestSoftDeleteFlag:
    """Class-level ``soft_delete`` flag drives GenericService.list filtering (#194).

    Hard-delete models expose ``soft_delete is False`` and have NO ``is_active``
    column. Soft-delete models expose ``soft_delete is True`` and keep
    ``is_active``.

    Hard-delete: Tag, Photo, Visitor, Activity, Record, UserSettings, Visit,
    Payment, Position, Master (the GH #266 extension row keeps is_active as
    the distribution flag but hard-deletes with its card).
    Soft-delete: Staff, User, Location, Service, Tariff, Material, Client.
    """

    _HARD_DELETE: ClassVar[list[type]] = [
        Tag, Photo, Visitor, Activity, Record, UserSettings, Visit, Payment,
        Position,
    ]
    _SOFT_DELETE: ClassVar[list[type]] = [Staff, User, Location, Service, Tariff, Material, Client]

    @pytest.mark.parametrize("model", _HARD_DELETE, ids=lambda m: m.__name__)
    def test_hard_delete_flag(self, model):
        assert getattr(model, "soft_delete", None) is False, (
            f"{model.__name__} should declare soft_delete = False"
        )
        assert not hasattr(model, "is_active"), (
            f"{model.__name__} must not have an is_active column (hard-delete)"
        )

    @pytest.mark.parametrize("model", _SOFT_DELETE, ids=lambda m: m.__name__)
    def test_soft_delete_flag(self, model):
        assert getattr(model, "soft_delete", None) is True, (
            f"{model.__name__} should declare soft_delete = True"
        )
        assert hasattr(model, "is_active"), (
            f"{model.__name__} must keep an is_active column (soft-delete)"
        )
