"""Generate backend-response fixtures for the api-client archived-inversion parity test.

Serializes via the real Pydantic response schemas (the exact objects FastAPI
emits). Each entity has an active pair (DB is_active=true -> archived=false)
and an archived pair (DB is_active=false -> archived=true). #207 Task 15;
#266: the staff card replaces the old master entity (the /masters list became
a read-only acting-masters VIEW — not archive-aware, so no pair for it).

GH #217 Task 5 rename: ``ClientWithStats`` → ``ClientViewResponse`` (internal
Python name; the emitted JSON keys — incl. "client_with_stats" — and the
archived-inversion shape are unchanged). Imported aliased to keep the diff
minimal.
"""

import json
from pathlib import Path

from src.schemas.client import ClientResponse
from src.schemas.client import ClientViewResponse as ClientWithStats
from src.schemas.cashbox import CashboxActiveItem
from src.schemas.cashbox import CashboxOperationPaymentLink
from src.schemas.cashbox import CashboxOperationView
from src.schemas.cashbox import CashboxView
from src.schemas.location import LocationResponse
from src.schemas.material import MaterialResponse
from src.schemas.payment import PaymentResponse
from src.schemas.service import ServiceResponse
from src.schemas.staff import StaffResponse

CREATED = "2024-01-15T10:00:00"
UPDATED = "2024-06-01T12:00:00"

# Master-section row of the card (D3): the section keeps its own is_active —
# archived pair mirrors the dismissal dialog defaults (both checkboxes on).
# GH #599: specialty_ids — the linked dictionary ids in the SAME order the
# display title joins them.
master_section_active = dict(
    specialty="живопись, керамика",
    specialty_ids=["c1a11ce5-0001-4000-8000-000000000001",
                   "c1a11ce5-0002-4000-8000-000000000002"],
    color="#5B8C7A", is_active=True,
    created_at=CREATED, updated_at=UPDATED,
)
master_section_archived = dict(master_section_active, is_active=False)

# #348 spec §5: the card's account block. The fixture card has an account
# with a LIVE setup link (link_expires_at set) — the archived pair keeps the
# same account (an archived account stays in the block, is_active=False).
# id = the account's users.id — the addressable key of the users vertical.
staff_account = dict(
    id="5f8a1c2d-9001-4000-8000-0000000000a1",
    phone="+79991234567", role="master", is_active=True,
    password_hash=None,  # passwordless (#348) → password_is_set=False
    link_expires_at=UPDATED,
)
staff_account_archived = dict(staff_account, is_active=False)

staff_active = dict(
    first_name="Анна", last_name="Иванова", avatar_url=None, sort_order=0,
    master=master_section_active, position_ids=["master"], has_user=True,
    account=staff_account,
    created_at=CREATED, updated_at=UPDATED,
)
staff_archived = dict(
    staff_active, master=master_section_archived, account=staff_account_archived,
)

location = dict(title="Студия на Невском", short_title=None, address="Невский пр. 28",
                description="Уютная студия", capacity=10, yandex_map_url=None, review_url=None,
                record_info="Запись по телефону", image_url=None, location_hint=None, sort_order=0,
                # GH #606: web-visibility flag — NOT NULL, always serialized.
                is_public=True,
                created_at=CREATED, updated_at=UPDATED)
service = dict(
    title="Мастер-класс по керамике", description="Лепим кружку", image_url="",
    # GH #599: the direction is a dictionary REFERENCE — the id rides on the
    # response next to the display title.
    specialty="керамика", specialty_id="c1a11ce5-0003-4000-8000-000000000003",
    min_age=6, max_age=None, duration=120, record_info="", is_public=True,
    created_at=CREATED, updated_at=UPDATED,
    tariffs=[{"id": "tariff-1", "service_id": "service-1", "title": "Взрослый",
              "description": "", "price": 2500,
              "audience": "all", "tariff_type": "group"}],
    tags=[{"id": "tag-1", "title": "керамика"}],
    # GH #223: nested ServiceMaterialItem — the linked material's description
    # travels with the link; note is per-link (NULL when unset).
    materials=[{"id": "5f8a1c2d-0004-4000-8000-000000000004", "title": "Глина",
                "description": "Шамотная глина", "note": "Принести фартук"}],
)
material = dict(title="Глина", description="Шамотная глина",
                created_at=CREATED, updated_at=UPDATED)
client = dict(name="Иван Петров", phone="+79991234567", email=None,
              channel="telegram", notification_enabled=True,
              created_at=CREATED, updated_at=UPDATED)


def pair(cls, base: dict, entity_id: str) -> dict:
    return {
        "active": cls(id=entity_id, **base, is_active=True).model_dump(mode="json"),
        "archived": cls(id=entity_id, **base, is_active=False).model_dump(mode="json"),
    }


fixtures = {
    "staff": pair(StaffResponse, staff_active, "5f8a1c2d-0001-4000-8000-000000000001"),
    # staff_archived needs the archived master section too — rebuild by hand
    # (pair() flips only the person flag; D3 keeps the section flag independent).
}
fixtures["staff"]["archived"] = StaffResponse(
    id="5f8a1c2d-0001-4000-8000-000000000001", **staff_archived, is_active=False
).model_dump(mode="json")
fixtures.update({
    "location": pair(LocationResponse, location, "5f8a1c2d-0002-4000-8000-000000000002"),
    "service": pair(ServiceResponse, service, "5f8a1c2d-0003-4000-8000-000000000003"),
    "material": pair(MaterialResponse, material, "5f8a1c2d-0004-4000-8000-000000000004"),
    "client": pair(ClientResponse, client, "5f8a1c2d-0005-4000-8000-000000000005"),
    "client_with_stats": {
        "active": ClientWithStats(id="5f8a1c2d-0006-4000-8000-000000000006", **client,
                                  is_active=True, records_count=3,
                                  last_record="2026-08-01", total_paid=7500,
                                  missed_records=1).model_dump(mode="json"),
        "archived": ClientWithStats(id="5f8a1c2d-0006-4000-8000-000000000006", **client,
                                    is_active=False, records_count=0,
                                    last_record=None, total_paid=0,
                                    missed_records=0).model_dump(mode="json"),
    },
})

# ─── #850 cashboxes & operation ledger ──────────────────────────────────────
# The directory row keeps `is_active` (NO archived-inversion adapter on this
# vertical) — pair() flips it for the active/archived rows. The commission
# rule here is percent (250 bp = 2.50%), so commission_fixed_kopecks is the
# null side; balance/operations_count are the ledger aggregates.
CASHBOX_ID = "5f8a1c2d-0007-4000-8000-000000000007"
cashbox = dict(
    name="Студийная касса",
    commission_kind="percent",
    commission_basis_points=250,
    commission_fixed_kopecks=None,
    balance_kopecks=1245000,
    operations_count=3,
    created_at=CREATED, updated_at=UPDATED,
)
fixtures["cashbox"] = pair(CashboxView, cashbox, CASHBOX_ID)

# GET /active row — id/name ONLY (masters must not see balances or rules).
fixtures["cashbox_active"] = CashboxActiveItem(
    id=CASHBOX_ID, name="Студийная касса",
).model_dump(mode="json")

# Ledger rows: a payment posting (the originating-payment link rides; the
# receipt is positive) and a manual withdrawal (the signed NEGATIVE row,
# reason set, payment link gone with the hard-deleted payment). Service and
# cashbox-name fields are POSTING-TIME snapshots.
fixtures["cashbox_operation_payment"] = CashboxOperationView(
    id="5f8a1c2d-0008-4000-8000-000000000008",
    posted_at="2024-05-01T15:30:00",
    operation_type="payment",
    amount_kopecks=1500000,
    balance_after_kopecks=1495000,
    service_id="5f8a1c2d-0003-4000-8000-000000000003",
    service_name="Мастер-класс по керамике",
    cashbox_name="Студийная касса",
    reason=None,
    actor_id="5f8a1c2d-0001-4000-8000-000000000001",
    payment=CashboxOperationPaymentLink(
        id="5f8a1c2d-0009-4000-8000-000000000009",
        record_id="rec-1",
    ),
).model_dump(mode="json")
fixtures["cashbox_operation_manual"] = CashboxOperationView(
    id="5f8a1c2d-000a-4000-8000-00000000000a",
    posted_at="2024-06-01T18:00:00",
    operation_type="withdrawal",
    amount_kopecks=-250000,
    balance_after_kopecks=1245000,
    service_id=None, service_name=None,
    cashbox_name="Студийная касса",
    reason="Инкассация",
    actor_id="5f8a1c2d-0001-4000-8000-000000000001",
    payment=None,
).model_dump(mode="json")

# #850 payment rows: the nullable cashbox pair on the response. The built-in
# row rides the method bridge: method="cash" is the built-in cashbox's
# legacy_code and the pair carries ITS id/name; a custom-cashbox payment
# loses `method` (None — the bridge is only for the built-ins); the seed's
# no-cashbox row keeps all three null.
fixtures["payment_builtin_method"] = PaymentResponse(
    id="5f8a1c2d-0009-4000-8000-000000000009",
    record_id="rec-1", amount=2500,
    cashbox_id="5f8a1c2d-000d-4000-8000-00000000000d", method="cash",
    cashbox_name="Касса (наличные)",
    created_at=CREATED, updated_at=UPDATED,
).model_dump(mode="json")
fixtures["payment_custom_cashbox"] = PaymentResponse(
    id="5f8a1c2d-000b-4000-8000-00000000000b",
    record_id="rec-2", amount=7500,
    cashbox_id=CASHBOX_ID, method=None,
    cashbox_name="Студийная касса",
    created_at=CREATED, updated_at=UPDATED,
).model_dump(mode="json")
fixtures["payment_no_cashbox"] = PaymentResponse(
    id="5f8a1c2d-000c-4000-8000-00000000000c",
    record_id="rec-3", amount=1000,
    cashbox_id=None, method=None,
    cashbox_name=None,
    created_at=CREATED, updated_at=UPDATED,
).model_dump(mode="json")

out = Path("packages/api-client/src/__fixtures__/backend-responses.json")
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(fixtures, ensure_ascii=False, indent=2) + "\n")
print("wrote", out)
