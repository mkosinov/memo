"""ORM models package — re-exports all entities and join tables."""

# Session and PasswordSetupToken live in src/auth/ (spec §3.1 / #348 §4)
# but must register with Base.metadata:
# seed.py builds dev/E2E schema via Base.metadata.create_all on a wiped DB,
# where run_alembic_upgrade only stamps head (src/db/migrate.py:57-62).
from src.auth.callcheck import (  # bare registration import — re-exported via __all__ (#593 §Хранение)
    AuthCall,
    AuthCallAttempt,
)
from src.auth.otp import OtpCode  # bare registration import — re-exported via __all__ (#499 §4.1)
from src.auth.password_setup import PasswordSetupToken  # noqa: F401 — bare registration import
from src.auth.session import Session  # noqa: F401 — bare registration import
from src.domain_events.models import (  # noqa: F401 — bare registration import (#580 §3.1)
    DomainEvent,
)
from src.models.abstract import AbstractModel, AbstractModelSoftDelete
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.activity import Activity
from src.models.audit_log import AuditLog
from src.models.certificate import Certificate, CertificateOperation
from src.models.client import Client
from src.models.enums import (
    AccountOperationSlot,
    AccountOperationType,
    ArchiveStatus,
    Channel,
    CommissionKind,
    RecordStatus,
    UserRole,
)
from src.models.location import Location
from src.models.master import Master
from src.models.material import Material
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.payment_method_location import payment_method_locations
from src.models.photo import Photo, photo_tags
from src.models.photo_library import MediaFolder, MediaImage
from src.models.position import Position, staff_positions
from src.models.record import Record
from src.models.service import Service
from src.models.service_material import ServiceMaterial
from src.models.shop import (
    CertificateSettings,
    ShopOffer,
    ShopOrder,
    ShopOrderItem,
    ShopPaymentAttempt,
    ShopPaymentNotice,
)
from src.models.specialty import Specialty, staff_specialties
from src.models.staff import Staff
from src.models.tag import (
    Tag,
    activity_tags,
    client_tags,
    location_tags,
    master_tags,
    record_tags,
    service_tags,
    visitor_tags,
)
from src.models.tariff import Tariff
from src.models.user import User
from src.models.user_profile import UserProfile
from src.models.user_settings import UserSettings
from src.models.visit import Visit
from src.models.visitor import Visitor
from src.notification.models import (  # noqa: F401 — bare registration import (#482)
    NotificationTask,
    NotificationTaskAttempt,
    NotificationTemplate,
)

__all__ = [
    "AbstractModel",
    "AbstractModelSoftDelete",
    "Account",
    "AccountOperation",
    "AccountOperationSlot",
    "AccountOperationType",
    "Activity",
    "ArchiveStatus",
    "AuditLog",
    "AuthCall",
    "AuthCallAttempt",
    "Certificate",
    "CertificateOperation",
    "CertificateSettings",
    "Channel",
    "Client",
    "CommissionKind",
    "Location",
    "Master",
    "Material",
    "MediaFolder",
    "MediaImage",
    "OtpCode",
    "Payment",
    "PaymentMethod",
    "PaymentMethodCommission",
    "Photo",
    "Position",
    "Record",
    "RecordStatus",
    "Service",
    "ServiceMaterial",
    "ShopOffer",
    "ShopOrder",
    "ShopOrderItem",
    "ShopPaymentAttempt",
    "ShopPaymentNotice",
    "Specialty",
    "Staff",
    "Tag",
    "Tariff",
    "User",
    "UserProfile",
    "UserRole",
    "UserSettings",
    "Visit",
    "Visitor",
    "activity_tags",
    "client_tags",
    "location_tags",
    "master_tags",
    "payment_method_locations",
    "photo_tags",
    "record_tags",
    "service_tags",
    "staff_positions",
    "staff_specialties",
    "visitor_tags",
]
