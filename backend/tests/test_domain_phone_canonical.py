"""GH #649: ``validate_canonical_phone`` — 9 dictionary countries, strict
canonical E.164.

The callcheck initiate gate previously accepted RU-only ``+7XXXXXXXXXX``;
the dictionary now mirrors ``packages/phone/src/countries.ts`` (9 ISO
codes, RU first, the rest Russian-alphabetical). Two hard rules per the
#649 spec:

- STRICT canonical form: re-canonicalizing the input with ``phonenumbers``
  must equal the input character-for-character (one string = one
  ``auth_calls`` row = one gate counter = one account at find-or-create);
- in-country validity by ``phonenumbers`` and the parsed region MUST be
  in the dictionary (RU/KZ share ``+7`` — the region is derived from the
  number, the ISO code is the dictionary key, never the calling code).

The error contract is fixed by the router: every rejection raises
``PhoneInvalidError`` (→ 422 ``PHONE_INVALID`` BEFORE gates/provider).
"""

import pytest

pytestmark = pytest.mark.pure_unit

# Verified against phonenumbers metadata (example mobile numbers per
# region, formatted E164): realistic VALID numbers, not guesses.
CANONICAL_PER_COUNTRY: list[tuple[str, str]] = [
    ("RU", "+79123456789"),
    ("BY", "+375294911911"),
    ("DE", "+4915123456789"),
    ("KZ", "+77710009998"),
    ("LV", "+37121234567"),
    ("LT", "+37061234567"),
    ("PL", "+48512345678"),
    ("UA", "+380501234567"),
    ("EE", "+37251234567"),
]


class TestCanonicalPerCountryAccepted:
    """Each of the 9 dictionary countries in STRICT canonical E.164."""

    @pytest.mark.parametrize(("iso", "phone"), CANONICAL_PER_COUNTRY)
    def test_canonical_e164_accepted(self, iso: str, phone: str) -> None:
        from src.domain.phones import validate_canonical_phone

        assert validate_canonical_phone(phone) == phone


class TestSharedCallingCodeSeven:
    """RU and KZ share the ``+7`` calling code — both accepted; the
    dictionary key is the ISO code, derived from the number itself."""

    def test_ru_seven_accepted(self) -> None:
        from src.domain.phones import validate_canonical_phone

        assert validate_canonical_phone("+79123456789") == "+79123456789"

    def test_kz_seven_accepted(self) -> None:
        from src.domain.phones import validate_canonical_phone

        assert validate_canonical_phone("+77710009998") == "+77710009998"


class TestEdgeWhitespaceTolerance:
    """Pre-existing contract kept through the generalization (#593): edge
    whitespace is trimmed (the ``validate_phone`` tolerance), interior
    content must match exactly."""

    def test_edge_whitespace_trimmed(self) -> None:
        from src.domain.phones import validate_canonical_phone

        assert validate_canonical_phone("  +79123456789  ") == "+79123456789"


class TestNonCanonicalRejected:
    """Formatting variants of the SAME number must NOT pass: the canonical
    string is the identity key (one row / one counter / one account)."""

    @pytest.mark.parametrize(
        "phone",
        [
            "+7 912 345-67-89",  # pretty spaces/dashes
            "+7(912)345-67-89",  # parentheses
            "+7-912-345-67-89",  # dashes
            "79123456789",  # calling code without «+»
            "89123456789",  # RU trunk «8» form
            "8 912 345-67-89",  # trunk form, pretty
            "+375 29 491 19 11",  # BY, pretty spaces
            "+48 512 345 678",  # PL, spaces
        ],
    )
    def test_non_canonical_variant_rejected(self, phone: str) -> None:
        from src.domain.errors import PhoneInvalidError
        from src.domain.phones import validate_canonical_phone

        with pytest.raises(PhoneInvalidError):
            validate_canonical_phone(phone)


class TestOutOfDictionaryAndGarbageRejected:
    """A parseable but out-of-dictionary number and plain garbage raise
    ``PhoneInvalidError`` — the router maps it to 422 ``PHONE_INVALID``."""

    @pytest.mark.parametrize(
        "phone",
        [
            "+12451234567",  # NANP (+1) — the spec's «+124…» example
            "+447911123456",  # GB — not in the dictionary
            "",  # empty
            "   ",  # whitespace only
            "not-a-phone",  # garbage
            "12345",  # digits only, no country code
            "+7999123456789",  # RU prefix, overlong — invalid in-country
        ],
    )
    def test_rejected(self, phone: str) -> None:
        from src.domain.errors import PhoneInvalidError
        from src.domain.phones import validate_canonical_phone

        with pytest.raises(PhoneInvalidError):
            validate_canonical_phone(phone)


class TestMirrorCountriesTs:
    """The backend constant is the MIRROR of ``countries.ts``: exactly the
    9 ISO codes, RU first, the rest Russian-alphabetical. The literal is
    asserted here so a drift on EITHER side fails this test (a dictionary
    divergence is a two-file edit)."""

    def test_iso_codes_mirror_countries_ts(self) -> None:
        from src.domain.phones import PHONE_COUNTRY_ISO_CODES

        assert PHONE_COUNTRY_ISO_CODES == (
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
