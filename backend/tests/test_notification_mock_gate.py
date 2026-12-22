"""#818 spec §3.4 — the mock-channel registration gate.

Covered (pure unit — no Redis, no DB):

- the fail-fast settings validator: a production
  ``NOTIFICATION_CHANNEL_PRIORITY`` naming ``mock`` without
  ``NOTIFICATION_MOCK_ALLOWED=true`` refuses SETTINGS LOAD (fail-fast at
  startup, not the worker's first iteration); with the flag the same
  combo loads (the stage/prod-smoke contract); outside production the
  priority is free; the flag's default False keeps the «no mock in
  production» gate for env files that simply do not render it;
- ``is_mock_allowed`` — the import-time registration predicate (tested
  as a function: module re-creation for the import-time ``if`` would be
  a heavier, order-fragile seam — the canon of the mock suite): mock
  registers when ENV != production OR the flag is true (parametrized
  over the flag — non-production registration is flag-independent);
- the «double protection» scenario (spec §4 scenario 6 — «pytest на
  двойной защите (mock-приоритет при заданных TELEGRAM_* тоже не шлёт
  реальных)»): production-ENV with the opt-in AND every ``TELEGRAM_*``
  secret set — the priority still resolves to mock ONLY, the registry
  never builds the Telegram instance, and the delivery lands in the
  recorder, never in a real transport.
"""

import pytest
from pydantic import SecretStr, ValidationError

from src.core.config import Settings, settings
from src.notification.channels.mock import (
    InMemoryRecorder,
    MockChannel,
    is_mock_allowed,
)
from src.notification.channels.registry import (
    CHANNELS,
    build_instances,
    parse_channel_priority,
    validate_priority_channels,
)

pytestmark = pytest.mark.pure_unit


def _production_settings_kwargs(**extra: object) -> dict[str, object]:
    """Minimal production-ENV kwargs (the #616 closed ENV set makes the
    production validators demand SECRET_KEY/OTP_PEPPER); ``extra`` carries
    the settings under test."""
    base: dict[str, object] = {
        "_env_file": None,
        "ENV": "production",
        "SECRET_KEY": "test-secret-key",
        "OTP_PEPPER": "test-otp-pepper",
    }
    base.update(extra)
    return base


class TestSettingsDefaults:
    def test_mock_allowed_defaults_false(self) -> None:
        s = Settings(_env_file=None)
        assert s.NOTIFICATION_MOCK_ALLOWED is False

    def test_watchdog_iteration_seconds_defaults_900(self) -> None:
        # #818 spec §3.3 — the worker's self-watchdog bound (×4 headroom
        # over the worst legal iteration); a plain settings field.
        s = Settings(_env_file=None)
        assert s.NOTIFICATION_WATCHDOG_ITERATION_SECONDS == 900


class TestMockPriorityFailFast:
    """The settings-level gate (#818 spec §3.4): production + a priority
    naming mock without the opt-in refuses to boot."""

    def test_production_priority_mock_without_flag_fails(self) -> None:
        with pytest.raises(ValidationError) as excinfo:
            Settings(
                **_production_settings_kwargs(NOTIFICATION_CHANNEL_PRIORITY="mock")
            )
        # the error states the requirement, not the deployment's values
        assert "NOTIFICATION_MOCK_ALLOWED=true is required" in str(excinfo.value)

    def test_production_priority_naming_mock_fails(self) -> None:
        # mock anywhere in the chain — the worker would die on the
        # unregistered name either way; the settings load refuses first.
        with pytest.raises(ValidationError):
            Settings(
                **_production_settings_kwargs(
                    NOTIFICATION_CHANNEL_PRIORITY="telegram,mock"
                )
            )

    def test_production_priority_mock_case_insensitive(self) -> None:
        with pytest.raises(ValidationError):
            Settings(
                **_production_settings_kwargs(NOTIFICATION_CHANNEL_PRIORITY="MOCK")
            )

    def test_production_priority_mock_fails_even_when_disabled(self) -> None:
        # the #818 contract has no NOTIFICATION_ENABLED qualifier — a
        # latent misconfiguration refuses to boot regardless.
        with pytest.raises(ValidationError):
            Settings(
                **_production_settings_kwargs(
                    NOTIFICATION_ENABLED=False, NOTIFICATION_CHANNEL_PRIORITY="mock"
                )
            )

    def test_production_priority_mock_with_flag_loads(self) -> None:
        s = Settings(
            **_production_settings_kwargs(
                NOTIFICATION_MOCK_ALLOWED=True, NOTIFICATION_CHANNEL_PRIORITY="mock"
            )
        )
        assert s.NOTIFICATION_CHANNEL_PRIORITY == "mock"

    @pytest.mark.parametrize("env", ["development", "testing"])
    def test_non_production_priority_mock_loads(self, env: str) -> None:
        s = Settings(_env_file=None, ENV=env, NOTIFICATION_CHANNEL_PRIORITY="mock")
        assert s.NOTIFICATION_CHANNEL_PRIORITY == "mock"


class TestMockRegistrationPredicate:
    """``is_mock_allowed`` — the import-time gate predicate (spec §3.3;
    #818 spec §3.4)."""

    @pytest.mark.parametrize("flag", [False, True], ids=["flag-off", "flag-on"])
    def test_outside_production_registers_regardless_of_flag(
        self, monkeypatch: pytest.MonkeyPatch, flag: bool
    ) -> None:
        monkeypatch.setattr(settings, "NOTIFICATION_MOCK_ALLOWED", flag)
        for env in ("development", "testing"):
            monkeypatch.setattr(settings, "ENV", env)
            assert is_mock_allowed() is True

    def test_production_without_flag_keeps_mock_forbidden(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "ENV", "production")
        monkeypatch.setattr(settings, "NOTIFICATION_MOCK_ALLOWED", False)
        assert is_mock_allowed() is False

    def test_production_with_optin_allows_mock(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "ENV", "production")
        monkeypatch.setattr(settings, "NOTIFICATION_MOCK_ALLOWED", True)
        assert is_mock_allowed() is True


class TestDoubleProtection:
    """Spec §4 scenario 6 — «pytest на двойной защите (mock-приоритет при
    заданных TELEGRAM_* тоже не шлёт реальных)»: production-ENV with the
    opt-in AND all Telegram credentials present — the priority layer
    alone suffices."""

    async def test_mock_priority_with_telegram_secrets_resolves_to_mock_only(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Settings load passes for the flagged stage contract — in the
        # WORST case every Telegram secret is present (stage renders
        # none; the priority must not lean on that).
        s = Settings(
            **_production_settings_kwargs(
                NOTIFICATION_MOCK_ALLOWED=True,
                NOTIFICATION_CHANNEL_PRIORITY="mock",
                TELEGRAM_API_ID=12345,
                TELEGRAM_API_HASH=SecretStr("api-hash"),
                TELEGRAM_SESSION=SecretStr("session-string"),
                TELEGRAM_ADMIN_PHONE="+79990000000",
            )
        )
        names = parse_channel_priority(s.NOTIFICATION_CHANNEL_PRIORITY)
        assert names == ["mock"]

        built: list[str] = []
        recorder = InMemoryRecorder()

        def mock_factory() -> MockChannel:
            built.append("mock")
            return MockChannel(recorder)

        def telegram_factory() -> MockChannel:
            built.append("telegram")
            raise AssertionError("the Telegram channel must never be built")

        # Both channels exist in the registry (telegram registers with NO
        # env gate) — the priority is what keeps the Telegram path
        # unreachable. The global registry entries are intercepted for
        # the observability of «who got built».
        monkeypatch.setitem(CHANNELS, "mock", mock_factory)
        monkeypatch.setitem(CHANNELS, "telegram", telegram_factory)

        validate_priority_channels(names)  # silent: mock IS registered
        instances = build_instances(names)
        assert list(instances) == ["mock"]
        assert built == ["mock"]

        # the resolved send path goes to the recorder — a real transport
        # is never constructed, never invoked
        instance = instances["mock"]
        await instance.send("a@example.com", "привет")
        assert recorder.deliveries == [{"address": "a@example.com", "text": "привет"}]
