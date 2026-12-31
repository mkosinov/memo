"""Application settings loaded from environment variables."""

import logging
import os
from datetime import time
from typing import Annotated, Literal
from urllib.parse import urlparse

from pydantic import SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic_settings.sources import NoDecode

from src.domain.site_booking import SITE_BOOKING_SLOT_MINUTES

logger = logging.getLogger("memo.core.config")


class Settings(BaseSettings):
    """Runtime configuration sourced from environment variables and .env files."""

    model_config = SettingsConfigDict(extra="ignore")

    DATABASE_URL: str = "sqlite+aiosqlite:///./memo.db"
    # GH #616 §3.3 — closed set: an unknown value (a ``prod`` typo, a stray
    # space) must refuse STARTUP, not silently skip every production guard
    # that compares ENV == "production". Staging deploys set ENV=production.
    ENV: Literal["development", "testing", "production"] = "development"
    PROJECT_NAME: str = "Memo Backend"
    SHOP_PAYMENTS_ENABLED: bool = False
    SHOP_PAYMENT_ORIGIN: str = ""
    SHOP_PAYMENT_CASHBOX_ID: str = ""
    MODULBANK_MERCHANT: str = ""
    MODULBANK_SECRET: SecretStr = SecretStr("")
    MODULBANK_TEST_SECRET: SecretStr = SecretStr("")
    MODULBANK_TESTING: bool = True
    MODULBANK_CALLBACK_URL: str = ""
    MODULBANK_TIMEZONE: str = ""
    MODULBANK_RECEIPTS: bool = False
    MODULBANK_RECEIPT_SNO: str = ""
    MODULBANK_RECEIPT_OBJECT: str = ""
    MODULBANK_RECEIPT_METHOD: str = ""
    MODULBANK_RECEIPT_VAT: str = ""

    CORS_ORIGINS: Annotated[list[str], NoDecode] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "http://localhost:3002",
        "http://127.0.0.1:3002",
    ]
    LOG_LEVEL: str = "INFO"
    # GH #262 §3.4 — root of the ONLY file storage (avatars). Cwd-relative
    # like DATABASE_URL; public static serving roots at FILES_DIR/avatars.
    FILES_DIR: str = "./files"
    PHOTO_LIBRARY_UPLOADS_ENABLED: bool = True
    PUBLIC_WEB_BASE_URL: str = ""
    # Signs the sqladmin session cookie (GH #247 §2.8). API sessions are
    # random opaque tokens — no SECRET_KEY involved there.
    SECRET_KEY: str = ""
    # Keys the HMAC-SHA-256 of otp_codes.code_hash (#499 §4.1) — a
    # deployment secret outside the DB, so a leaked dump cannot brute
    # the 6-digit code space.
    OTP_PEPPER: str = ""
    # #499 §4.2 — the OTP code transport selector. Fail-closed: empty
    # (the default) → NO transport → ``POST /auth/otp/request`` answers
    # 503 in every environment. ``dev`` → the dev transport, active
    # only under the exact ``ENV == "development"`` (staging/preview
    # stay 503). The production transport arrives with #476/#485.
    OTP_TRANSPORT: str = ""
    # #593 — the callcheck (вход по звонку) transport selector, the
    # OTP_TRANSPORT mirror. Fail-closed: empty (the default) → NO
    # provider → the ``call`` method is honestly unavailable in the
    # /auth/methods registry and initiate answers 503. ``dev`` → the
    # dev provider, only under the exact ``ENV == "development"``;
    # ``smsru`` → the real provider (demands the key below — the
    # fail-fast validator enforces the pairing at startup).
    CALLCHECK_TRANSPORT: str = ""
    # The sms.ru ``api_id`` (#593). SecretStr — never surfaces in
    # repr/logs/errors; required when CALLCHECK_TRANSPORT=smsru.
    SMSRU_CALLCHECK_API_KEY: SecretStr = SecretStr("")
    # ── Notification subsystem (#482 part 1, spec §3.9; family #476 §4.5) ─
    # Disabled by default: nothing boots until the stack opts in (the
    # dispatcher process arrives in part 2).
    NOTIFICATION_ENABLED: bool = False
    NOTIFICATION_READ_POLL_ENABLED: bool = True
    # Seconds; dispatcher journal-polling interval (spec §3.8).
    NOTIFICATION_POLL_INTERVAL: int = 1
    # CSV without spaces, case-insensitive; order = channel priority.
    NOTIFICATION_CHANNEL_PRIORITY: str = "telegram"
    # Canonical +7 numbers, CSV. Empty blocks all real sends on stage.
    NOTIFICATION_REAL_SEND_ALLOWLIST: str | None = None
    GREEN_API_URL: str = ""
    GREEN_API_ID_INSTANCE: str = ""
    GREEN_API_TOKEN_INSTANCE: SecretStr = SecretStr("")
    # Seconds; a queued task older than this is re-enqueued (spec §3.8).
    NOTIFICATION_REENQUEUE_AFTER: int = 120
    #: Max send attempts per channel in the delivery worker — transport
    #: failures only (family #476 §4.5; part 3, GH #484).
    NOTIFICATION_SEND_RETRIES: int = 3
    # #818 spec §3.4 — the ONE internal-Redis opt-in (no second flag: the
    # exception cannot drift away from the build mode it belongs to).
    # Semantics: «Redis — собственный контейнер этого стека в закрытой
    # сети compose» — no TLS inside the closed network (segmentation
    # instead), but the AUTH password stays mandatory. Default False: a
    # production env that simply does not render the flag keeps the #483
    # contract (``rediss://`` with credentials only).
    NOTIFICATION_REDIS_INTERNAL: bool = False
    # #818 spec §3.4 — the explicit mock-registration opt-in for stage-env
    # and the prod-smoke env: mock registers when ENV != production OR
    # this flag is true. Default False — the «no mock in production» gate
    # holds for any env file that does not render the flag; the fail-fast
    # validator below additionally rejects a production priority naming
    # mock without the opt-in.
    NOTIFICATION_MOCK_ALLOWED: bool = False
    # #818 spec §3.3 — the worker's self-watchdog bound: an iteration
    # longer than this (default 900 s — 4x headroom over the worst legal
    # iteration) makes the process exit itself; the watchdog module
    # (src/util) consumes it via settings.
    NOTIFICATION_WATCHDOG_ITERATION_SECONDS: int = 900
    # Transport endpoint for the notification queue — Redis Streams (part 2,
    # spec §3.3). Empty = transport not configured. SecretStr: the URL
    # carries credentials and must never surface in repr/logs/errors.
    REDIS_URL: SecretStr = SecretStr("")
    # ── The domain-events relay (#580, spec §4.4) ─────────────────────────
    # Gate of the relay process ``python -m src.domain_events.relay`` —
    # a deliberate mirror of ``NOTIFICATION_ENABLED``: off by default, the
    # contour opts in (dev.sh --notification exports it).
    DOMAIN_EVENTS_ENABLED: bool = False
    # Seconds; the relay tick (spec §3.3) — the depth of the unpublished
    # tail is drained in POLL_BATCH_SIZE batches every interval.
    DOMAIN_EVENTS_POLL_INTERVAL: float = 1.0
    # ── The Telegram channel (#485 part 4, spec §7 — Telethon/MTProto) ───
    # The settings triple (API_ID + API_HASH + SESSION) IS the channel's
    # availability (spec §6.1): unset → the channel honestly reports
    # «канал не настроен» (unavailable), the worker startup never fails.
    # The hash/session are secrets — SecretStr like REDIS_URL; the
    # session string especially is a durable currency: settings access
    # IS account access (spec §14), rotation is manual via
    # scripts/generate_telegram_session.py.
    TELEGRAM_API_ID: int | None = None
    TELEGRAM_API_HASH: SecretStr | None = None
    TELEGRAM_SESSION: SecretStr | None = None
    # Where the one-per-window cap-exhaustion service message goes
    # (spec §6.3); unset → no service message, the reason stays in the
    # attempt journal.
    TELEGRAM_ADMIN_PHONE: str | None = None
    # Seconds; the async pause between sequential sends of the channel
    # (spec §6.3/§7).
    TELEGRAM_SEND_PAUSE: int = 30
    # The per-UTC-day send ceiling protecting the studio account
    # (spec §6.3/§7).
    TELEGRAM_DAILY_CAP: int = 200
    # Wall-clock zone of the business — the single time interpretation
    # for the future/past predicate and message text (spec §3.2).
    # Explicit zone, never the server TZ (panel finding).
    BUSINESS_TIMEZONE: str = "Europe/Moscow"
    # GH #761 — the site individual booking: the studio working hours and
    # the lead time. The env carries the hours as "HH:MM" of the studio wall
    # clock (pydantic parses them into time values); ONE value for every
    # studio until #764 moves them onto the location.
    SITE_BOOKING_WORK_START: time = time(10, 30)
    SITE_BOOKING_WORK_END: time = time(21, 0)
    SITE_BOOKING_LEAD_MINUTES: int = 120
    # GH #616 §3.4 — sqladmin mounts ONLY behind this explicit opt-in
    # flag (deny-by-default). Retires the ``ENV != "testing"`` inversion
    # where an unset variable silently ENABLED the admin console. The
    # prod env contract (§3.3) never sets it — sqladmin is unavailable
    # on prod; enabling anywhere is a separate decision.
    SQLADMIN_ENABLED: bool = False
    # ── Error tracking (GH #650, spec §5.2) ──────────────────────────────
    # The Hawk DSN (Sentry-compatible tracker). Optional by design:
    # unset → tracking stays off and startup is untouched — NO fail-fast
    # validator (the deliberate contrast with the mandatory callcheck
    # transport pairing above). SecretStr: never surfaces in
    # repr/logs/errors.
    HAWK_DSN: SecretStr | None = None

    @model_validator(mode="after")
    def _force_notification_off_in_testing(self) -> "Settings":
        """The testing profile never runs the enabled notification subsystem
        (family #476 §3.3, US-7): a standard pytest pass must not require
        Redis. An accidental ``NOTIFICATION_ENABLED=true`` is forced off — and
        so is ``DOMAIN_EVENTS_ENABLED`` (the #580 relay mirror of the
        same gate)."""
        if self.ENV == "testing":
            if self.NOTIFICATION_ENABLED:
                self.NOTIFICATION_ENABLED = False
            if self.DOMAIN_EVENTS_ENABLED:
                self.DOMAIN_EVENTS_ENABLED = False
        return self

    @model_validator(mode="after")
    def _resolve_secret_key(self) -> "Settings":
        """Production fails fast on an empty SECRET_KEY; otherwise an empty
        value resolves to the fixed dev constant (stable across dev
        restarts — random-per-boot was rejected as a footgun, §2.8)."""
        if self.ENV == "production" and not self.SECRET_KEY:
            raise ValueError(
                "SECRET_KEY must be set when ENV=production "
                "(it signs the sqladmin session cookie)"
            )
        if not self.SECRET_KEY:
            self.SECRET_KEY = "dev-sqladmin-secret"
        return self

    @model_validator(mode="after")
    def _resolve_otp_pepper(self) -> "Settings":
        """Production fails fast on an empty OTP pepper; otherwise an empty
        value resolves to the fixed dev constant (the SECRET_KEY pattern —
        stable across dev restarts, #499 §4.1)."""
        if self.ENV == "production" and not self.OTP_PEPPER:
            raise ValueError(
                "OTP_PEPPER must be set when ENV=production "
                "(it keys the otp_codes.code_hash HMAC)"
            )
        if not self.OTP_PEPPER:
            self.OTP_PEPPER = "dev-otp-pepper"
        return self

    @model_validator(mode="after")
    def _require_redis_url_in_production(self) -> "Settings":
        """An enabled production notification subsystem demands an authenticated
        transport (GH #483 spec §3.3 — unencrypted and unauthenticated are
        rejected alike). #818 spec §3.4 adds ONE opt-in:
        ``NOTIFICATION_REDIS_INTERNAL`` declares «Redis — собственный
        контейнер этого стека в закрытой сети compose» (no TLS inside the
        closed compose network — network segmentation instead, §3.1).
        Flag off (default) keeps the #483 contract: ``rediss://`` with
        credentials only; flag on additionally admits ``redis://``. The
        invariant «схема расслабляется, учётные данные — нет»: credentials
        are mandatory in EVERY branch. Error messages state the
        requirement only — never the URL value."""
        if self.ENV != "production" or not self.NOTIFICATION_ENABLED:
            return self
        url = self.REDIS_URL.get_secret_value()
        if not url:
            raise ValueError(
                "REDIS_URL must be set when ENV=production and "
                "NOTIFICATION_ENABLED=true (notification transport not configured)"
            )
        parsed = urlparse(url)
        # The schema relaxes with the flag; the credentials check below
        # never does («the schema relaxes, credentials never do»).
        allowed_schemes = (
            ("redis", "rediss") if self.NOTIFICATION_REDIS_INTERNAL else ("rediss",)
        )
        if parsed.scheme not in allowed_schemes:
            if self.NOTIFICATION_REDIS_INTERNAL:
                raise ValueError(
                    "REDIS_URL must use redis:// (internal Redis) or "
                    "rediss:// (TLS) when ENV=production and "
                    "NOTIFICATION_ENABLED=true"
                )
            raise ValueError(
                "REDIS_URL must use rediss:// (TLS) when ENV=production "
                "and NOTIFICATION_ENABLED=true"
            )
        if not (parsed.username or parsed.password):
            raise ValueError(
                "REDIS_URL must include credentials when ENV=production "
                "and NOTIFICATION_ENABLED=true"
            )
        return self

    @model_validator(mode="after")
    def _reject_mock_priority_in_production_without_optin(self) -> "Settings":
        """#818 spec §3.4 — fail-fast at settings load: a production priority
        naming ``mock`` without ``NOTIFICATION_MOCK_ALLOWED=true`` would
        otherwise surface only as the worker's «not registered» exit on
        its first start. The registry gate (``is_mock_allowed``) stays;
        this validator only moves the misconfiguration failure to
        startup. The priority vocabulary (case-insensitive CSV) is parsed
        INLINE: importing ``parse_channel_priority`` here would close an
        import cycle — every channel module imports this config module."""
        if self.ENV != "production" or self.NOTIFICATION_MOCK_ALLOWED:
            return self
        priority_names = [
            part.strip().lower()
            for part in self.NOTIFICATION_CHANNEL_PRIORITY.split(",")
        ]
        if "mock" in priority_names:
            raise ValueError(
                "NOTIFICATION_MOCK_ALLOWED=true is required when ENV=production "
                "and NOTIFICATION_CHANNEL_PRIORITY names the mock channel "
                "(mock does not register in production without the opt-in)"
            )
        return self

    @model_validator(mode="after")
    def _validate_callcheck_transport(self) -> "Settings":
        """#593 fail-fast wiring validation (spec §Конфигурация): a
        misconfigured callcheck transport refuses to boot instead of
        failing per-request. ``smsru`` demands the api key; ``dev`` must
        never run in production (the demo-seed principle — default-deny
        by environment). Messages name the requirement only — never the
        key value."""
        if self.CALLCHECK_TRANSPORT == "smsru" and not (
            self.SMSRU_CALLCHECK_API_KEY.get_secret_value()
        ):
            raise ValueError(
                "SMSRU_CALLCHECK_API_KEY must be set when "
                "CALLCHECK_TRANSPORT=smsru (callcheck provider not configured)"
            )
        if self.CALLCHECK_TRANSPORT == "dev" and self.ENV == "production":
            raise ValueError(
                "CALLCHECK_TRANSPORT=dev is not allowed when ENV=production"
            )
        return self

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: object) -> object:
        """Parse CORS_ORIGINS from a comma-separated string or ``"*"``."""
        if isinstance(v, str):
            if v == "*":
                return ["*"]
            return [origin.strip() for origin in v.split(",")]
        return v

    @model_validator(mode="after")
    def _reject_wildcard_cors(self) -> "Settings":
        """#499 §5: exact origins only — ``*`` is banned at the config level.

        The app ALWAYS mounts CORSMiddleware with ``allow_credentials=True``
        (cookie sessions), and a wildcard there degrades the credentials
        posture (Starlette would answer ``Access-Control-Allow-Origin: *``,
        which browsers reject for credentialed requests — and any relaxed
        fallback would reflect-any-origin). A deployment must list its
        exact origins; the dev/test env files carry the localhost list.
        """
        if "*" in self.CORS_ORIGINS:
            raise ValueError(
                "CORS_ORIGINS must list exact origins — '*' is forbidden "
                "with credentials (the app always enables allow_credentials)"
            )
        return self

    @model_validator(mode="after")
    def _validate_site_booking(self) -> "Settings":
        """GH #761: the site booking window must be usable. Start before
        end (the spec's rule); a non-negative lead; and the day starts on
        the slot grid — ``is_on_grid`` counts minutes from the hour, so a
        start like 10:15 would make every offered start invalid."""
        if self.SITE_BOOKING_WORK_START >= self.SITE_BOOKING_WORK_END:
            raise ValueError(
                "SITE_BOOKING_WORK_START must be earlier than SITE_BOOKING_WORK_END"
            )
        if self.SITE_BOOKING_LEAD_MINUTES < 0:
            raise ValueError("SITE_BOOKING_LEAD_MINUTES must not be negative")
        if self.SITE_BOOKING_LEAD_MINUTES == 0:
            # GH #765: a lead of 0 is an honest off-switch for the group
            # booking window — valid, but easy to set unintentionally, so
            # the startup says so: empty sessions stay visible and
            # bookable right up to their start.
            logger.warning(
                "SITE_BOOKING_LEAD_MINUTES is 0 — the booking lead window "
                "is disabled: empty group sessions stay visible and "
                "bookable right up to their start"
            )
        if self.SITE_BOOKING_WORK_START.minute % SITE_BOOKING_SLOT_MINUTES != 0:
            raise ValueError(
                "SITE_BOOKING_WORK_START minutes must be a multiple of the slot step"
            )
        return self


_env_file = os.environ.get("ENV_FILE")
# ``_env_file`` is a real pydantic-settings constructor parameter (it picks
# the dotenv source at instantiation time; the class-level ``env_file`` in
# SettingsConfigDict would hard-code it), but mypy does not see it — the
# BaseSettings __init__ signature is invisible to the checker. Known
# upstream limitation; the runtime kwarg is documented by pydantic-settings.
settings = Settings(_env_file=_env_file)  # type: ignore[call-arg]
