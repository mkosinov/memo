"""Settings.HAWK_DSN (GH #650, spec §5.2).

Optional by design: absent → None and Settings boots with no exception —
behaviour is exactly as before (error tracking off, alerts disabled). NO
fail-fast validator — the deliberate contrast with the mandatory
callcheck-transport pairing validator in config.py. The DSN is a secret:
the field is SecretStr, so the value never shows up in repr()/logs.
"""

import pytest
from pydantic import SecretStr

from src.core.config import Settings

pytestmark = pytest.mark.pure_unit

_DSN = "https://abc123@sentry.example.com/1"  # probe value


class TestHawkDsnOptional:
    def test_absent_dsn_boots_as_none(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.delenv("HAWK_DSN", raising=False)
        s = Settings(_env_file=None)  # must not raise
        assert s.HAWK_DSN is None

    def test_dsn_set_carries_value_as_secretstr(self) -> None:
        s = Settings(_env_file=None, HAWK_DSN=_DSN)
        assert isinstance(s.HAWK_DSN, SecretStr)
        assert s.HAWK_DSN.get_secret_value() == _DSN
