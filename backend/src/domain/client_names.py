"""Client self-reported name — the #759 single home of the stub + the read rule.

Spec: docs/specs/2026-12-07-client-name-self-rename-759-design.md §2
(precedent: ``domain/phones.py``). Two jobs:

* ``CLIENT_STUB_NAME`` — the «Гость» stub stamped at the client's FIRST
  login: the find-or-create helpers in ``services/client.py`` and the
  fallback card branch of ``usecases/client_login.py``. The three former
  inline literals import THIS constant — behavior unchanged, the word
  has ONE home.
* ``self_reported_name`` — the READ rule applied to every response where
  the server hands a client its OWN name (the ``MyClientResponse``
  producers: ``GET /api/v1/my/client``, ``PUT /api/v1/my/client``,
  ``POST /api/v1/auth/otp/verify``): a stub (or empty) name reads as
  ``None`` — the client sees «you have not named yourself yet», never
  the system word; the site needs no knowledge of the literal. The
  admin surface keeps the raw value. The WRITE side overwrites
  unconditionally — no stub comparison here (the site helper skips
  empty input, the schema rejects blank names).
"""

from __future__ import annotations

# The stub stamped into a freshly created client card at first login
# (``clients.name`` NOT NULL default fill — «Гость» since the original
# visitor naming). Single source: rename the word here or nowhere.
CLIENT_STUB_NAME = "Гость"


def self_reported_name(name: str | None) -> str | None:
    """The client's own name as the client surface may see it.

    ``None`` (or empty — not a real DB state, tolerated for parity with
    the nameless-card read) and the stub word both mean «has not named
    themselves yet» → ``None``. Any other value passes as-is. Applied by
    every ``MyClientResponse`` producer; never on the admin surface.
    """
    if not name or name == CLIENT_STUB_NAME:
        return None
    return name
