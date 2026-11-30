"""Account phone validation — the #348 single source of the rule.

Spec §4 (docs/specs/2026-09-27-user-accounts-348-design.md): one shared
validator used by BOTH account-phone writers — the composite staff-card
«Учётка» creation block (``UserService.create_staff_account``) and the
phone-edit scenario (``usecases/user.py::update_user_phone``).

The rule is the pre-existing schema/DB constraint, now with a DOMAIN
error instead of a generic VALIDATION_ERROR: edge whitespace trimmed,
1-20 characters after trimming (``User.phone`` is ``String(20)``).
Uniqueness stays EXACT-STRING («по точной строке») — no `+7 999…` /
`+7999…` normalization is introduced here (changing that would break
existing accounts' logins); see :class:`PhoneTakenError` for the
duplicate side.

GH #649 extends the module with the client-auth canonical-phone gate
(:func:`validate_canonical_phone`): the STRICT canonical E.164 of any
of the 9 dictionary countries (mirror of ``countries.ts``).
"""

from __future__ import annotations

import phonenumbers

from src.domain.errors import PhoneInvalidError, PhoneTakenError

# The phone-domain facade: consumers import the rule AND its errors from
# one place (``create_staff_account`` / ``update_user_phone`` raise both).
__all__ = [
    "MAX_PHONE_LENGTH",
    "PHONE_COUNTRY_ISO_CODES",
    "PhoneInvalidError",
    "PhoneTakenError",
    "pretty_phone",
    "validate_canonical_phone",
    "validate_phone",
]

# ``User.phone`` is String(20); the account phone is a login key, not a
# parsed number — length only (the pre-#348 schema constraint).
MAX_PHONE_LENGTH = 20

#: GH #649 — the ISO 3166-1 alpha-2 dictionary of the countries whose
#: canonical E.164 the client-auth callcheck initiate accepts.
#:
#: MIRROR of ``packages/phone/src/countries.ts`` (``PhoneCountryIso`` /
#: ``PHONE_COUNTRIES``): RU first, the rest Russian-alphabetical. There
#: is no cross-language single source — the mirroring is pinned by this
#: comment and by the backend mirror test
#: (``tests/test_domain_phone_canonical.py::TestMirrorCountriesTs``,
#: the 9 codes are asserted literally there): a dictionary divergence
#: is a TWO-FILE edit (this constant + the frontend array).
#: RU and KZ share the ``+7`` calling code — the ISO code is the
#: dictionary key, the calling code never is.
PHONE_COUNTRY_ISO_CODES: tuple[str, ...] = (
    "RU",
    "BY",
    "DE",
    "KZ",
    "LV",
    "LT",
    "PL",
    "UA",
    "EE",
)


def validate_phone(value: str) -> str:
    """Validate an account phone; return the trimmed string.

    Raises :class:`PhoneInvalidError` (route → 422 ``PHONE_INVALID``)
    when the trimmed value is blank or longer than 20 characters.
    """
    trimmed = value.strip()
    if not trimmed or len(trimmed) > MAX_PHONE_LENGTH:
        raise PhoneInvalidError(value)
    return trimmed


def validate_canonical_phone(value: str) -> str:
    """Validate the STRICT canonical E.164 of a dictionary country.

    The client-auth callcheck wire format (#593 §Эндпоинты, generalized
    to 9 countries by #649): the input must be the canonical E.164 form
    of a valid number of one of :data:`PHONE_COUNTRY_ISO_CODES`, and the
    form is STRICT — re-canonicalizing the input with ``phonenumbers``
    must equal it character-for-character («+7 999 123-45-67»,
    «+7(999)…», the no-«+» trunk forms all reject). This is the
    one-key invariant: one phone string = one ``auth_calls`` row = one
    gate counter = one account at find-or-create — without it the
    formatting variants of the same number would fragment rows and
    budgets (anti-fragmentation, #649).

    In-country validity is by ``phonenumbers``; the parsed region must
    be in the dictionary — RU and KZ share the ``+7`` calling code, so
    the ISO region is derived from the number itself, never from the
    calling code. Edge whitespace is trimmed (the ``validate_phone``
    tolerance), everything else must match exactly. Raises
    :class:`PhoneInvalidError` (route → 422 ``PHONE_INVALID`` BEFORE
    gates and provider — a typo must not hide behind a 503).
    """
    trimmed = value.strip()
    try:
        parsed = phonenumbers.parse(trimmed, None)
    except phonenumbers.NumberParseException as exc:
        raise PhoneInvalidError(value) from exc
    region = phonenumbers.region_code_for_number(parsed)
    if region not in PHONE_COUNTRY_ISO_CODES:
        raise PhoneInvalidError(value)
    if not phonenumbers.is_valid_number(parsed):
        raise PhoneInvalidError(value)
    if phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164) != trimmed:
        raise PhoneInvalidError(value)
    return trimmed


def pretty_phone(phone: str) -> str:
    """``+79995552255`` → ``+7 999 555-22-55`` — the call-screen form.

    INVARIANT (#649): the SERVICE number the provider calls the client
    back on is ALWAYS «+7…» — this function is applied ONLY to that
    provider service number (the initiate response's ``call_phone``),
    NEVER to a client phone: since #649 the client phone may be any of
    the 9 dictionary countries, and this RU-shaped grouping would be
    wrong for them. Display-only; dialling always uses the canonical
    ``phone`` value with its ``tel:`` link.
    """
    return f"{phone[:2]} {phone[2:5]} {phone[5:8]}-{phone[8:10]}-{phone[10:12]}"
