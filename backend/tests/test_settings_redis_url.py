"""Settings.REDIS_URL (GH #483 spec §3.3; #818 spec §3.4 — the internal-
Redis opt-in).

Empty by default (transport not configured). The production gate
(ENV=production + NOTIFICATION_ENABLED=true) demands an authenticated
transport — unencrypted and unauthenticated are rejected alike. The
single flag ``NOTIFICATION_REDIS_INTERNAL`` («Redis — собственный
контейнер этого стека в закрытой сети compose») additionally admits
``redis://``; the invariant «схема расслабляется, учётные данные — нет»:
credentials stay mandatory in every branch. The URL is an application
secret: the field is SecretStr, so the value never shows up in
``repr()`` or in validation-error texts.
"""

import pytest
from pydantic import ValidationError

from src.core.config import Settings

pytestmark = pytest.mark.pure_unit

_SECRET = "s3cret-redis-pass"  # probe value for non-disclosure checks


def _redis_url(scheme: str, *, with_creds: bool) -> str:
    """A probe URL of the given scheme, with or without credentials."""
    if with_creds:
        return f"{scheme}://default:{_SECRET}@localhost:6379/0"
    return f"{scheme}://localhost:6379/0"


class TestRedisUrlDefault:
    def test_default_is_empty(self) -> None:
        s = Settings(_env_file=None)
        assert s.REDIS_URL.get_secret_value() == ""


class TestProductionGate:
    """Spec §3.3: enabled production runs require authenticated TLS."""

    def test_empty_url_fails(self) -> None:
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENV="production",
                SECRET_KEY="test-secret-key",
                OTP_PEPPER="test-otp-pepper",
                NOTIFICATION_ENABLED=True,
                REDIS_URL="",
            )

    def test_unencrypted_url_with_credentials_fails(self) -> None:
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENV="production",
                SECRET_KEY="test-secret-key",
                OTP_PEPPER="test-otp-pepper",
                NOTIFICATION_ENABLED=True,
                REDIS_URL=f"redis://default:{_SECRET}@localhost:6379/0",
            )

    def test_tls_url_without_credentials_fails(self) -> None:
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENV="production",
                SECRET_KEY="test-secret-key",
                OTP_PEPPER="test-otp-pepper",
                NOTIFICATION_ENABLED=True,
                REDIS_URL="rediss://localhost:6379/0",
            )

    def test_tls_url_with_credentials_passes(self) -> None:
        url = f"rediss://default:{_SECRET}@localhost:6379/0"
        s = Settings(
            _env_file=None,
            ENV="production",
            SECRET_KEY="test-secret-key",
            OTP_PEPPER="test-otp-pepper",
            NOTIFICATION_ENABLED=True,
            REDIS_URL=url,
        )
        assert s.REDIS_URL.get_secret_value() == url

    def test_gate_applies_only_when_notification_enabled(self) -> None:
        s = Settings(
            _env_file=None,
            ENV="production",
            SECRET_KEY="test-secret-key",
            OTP_PEPPER="test-otp-pepper",
            NOTIFICATION_ENABLED=False,
            REDIS_URL="",
        )
        assert s.REDIS_URL.get_secret_value() == ""


class TestInternalRedisFlagMatrix:
    """#818 spec §3.4 — the FULL 2×2×2 matrix (flag off/on × scheme
    ``redis://``/``rediss://`` × credentials present/absent) in BOTH envs.

    Production: ``rediss://`` always demands credentials; the flag admits
    ``redis://`` but credentials are mandatory in every branch («схема
    расслабляется, учётные данные — нет»). The ``rediss://``-with-creds
    cases are parametrized over BOTH flag values — the flag's
    independence from the TLS path is proven, not postulated. Testing:
    the gate is inactive — every combo constructs (unchanged behavior;
    the testing profile also forces ``NOTIFICATION_ENABLED`` off)."""

    @pytest.mark.parametrize(
        "env", ["testing", "production"], ids=["testing-env", "production-env"]
    )
    @pytest.mark.parametrize("flag", [False, True], ids=["internal-off", "internal-on"])
    @pytest.mark.parametrize("scheme", ["redis", "rediss"])
    @pytest.mark.parametrize("with_creds", [True, False], ids=["with-creds", "no-creds"])
    def test_matrix(self, env: str, flag: bool, scheme: str, with_creds: bool) -> None:
        url = _redis_url(scheme, with_creds=with_creds)
        kwargs: dict[str, object] = {
            "_env_file": None,
            "ENV": env,
            "SECRET_KEY": "test-secret-key",
            "OTP_PEPPER": "test-otp-pepper",
            "NOTIFICATION_ENABLED": True,
            "NOTIFICATION_REDIS_INTERNAL": flag,
            "REDIS_URL": url,
        }
        valid = env != "production" or (with_creds and (scheme == "rediss" or flag))
        if valid:
            s = Settings(**kwargs)
            assert s.REDIS_URL.get_secret_value() == url
        else:
            with pytest.raises(ValidationError):
                Settings(**kwargs)


class TestInternalRedisFlagDefaults:
    """#818 spec §3.4: the default is OFF — a production env that simply
    does not render the flag keeps the #483 ``rediss://`` contract."""

    def test_internal_flag_defaults_false(self) -> None:
        s = Settings(_env_file=None)
        assert s.NOTIFICATION_REDIS_INTERNAL is False


class TestSecretNotDisclosed:
    """Spec §3.3/#818 §3.4: the URL never leaks through repr or
    validation errors — in EVERY validator branch."""

    def test_repr_does_not_contain_url_value(self) -> None:
        s = Settings(
            _env_file=None,
            REDIS_URL=f"rediss://default:{_SECRET}@localhost:6379/0",
        )
        assert _SECRET not in repr(s)

    def test_repr_does_not_contain_url_value_internal_redis(self) -> None:
        # The flag-on branch's NEW valid combo (redis:// with credentials
        # in production) — the SecretStr discipline holds there too.
        s = Settings(
            _env_file=None,
            ENV="production",
            SECRET_KEY="test-secret-key",
            OTP_PEPPER="test-otp-pepper",
            NOTIFICATION_ENABLED=True,
            NOTIFICATION_REDIS_INTERNAL=True,
            REDIS_URL=f"redis://default:{_SECRET}@localhost:6379/0",
        )
        assert _SECRET not in repr(s)

    def test_validation_error_does_not_reveal_input(self) -> None:
        with pytest.raises(ValidationError) as excinfo:
            Settings(
                _env_file=None,
                ENV="production",
                SECRET_KEY="test-secret-key",
                OTP_PEPPER="test-otp-pepper",
                NOTIFICATION_ENABLED=True,
                REDIS_URL=f"redis://default:{_SECRET}@localhost:6379/0",
            )
        assert _SECRET not in str(excinfo.value)

    def test_validation_error_does_not_reveal_input_internal_branch(self) -> None:
        # The flag-on branch's rejection path (a non-Redis scheme with
        # credentials pasted into REDIS_URL) states the requirement only.
        with pytest.raises(ValidationError) as excinfo:
            Settings(
                _env_file=None,
                ENV="production",
                SECRET_KEY="test-secret-key",
                OTP_PEPPER="test-otp-pepper",
                NOTIFICATION_ENABLED=True,
                NOTIFICATION_REDIS_INTERNAL=True,
                REDIS_URL=f"https://default:{_SECRET}@localhost:6379/0",
            )
        assert _SECRET not in str(excinfo.value)
        assert "redis://" in str(excinfo.value)
