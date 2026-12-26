"""GH #850 Task 5 — SQLAdmin shows payments read-only.

Spec «API и безопасность»: SQLAdmin must not bypass the financial
flow — create/edit/delete are disabled on ``PaymentAdmin``; listing
and detail viewing stay enabled. sqladmin 0.26 consumes the flags as
hard 403 route gates (``BaseAdminView._create/_edit/_delete``) AND as
UI gates (the create/delete buttons in list.html, the edit/delete
links via ``check_can_edit``/``check_can_delete``, which just return
``self.can_edit``/``self.can_delete``).

An app-level SQLAdmin test is not part of this task (manual browser
smoke is plan Task 11) — the pin is the unit-level flag triple on the
view class exactly as ``setup_admin`` registers it.
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.misc


class TestPaymentAdminReadOnly:
    def test_payment_admin_disables_create_edit_delete(self) -> None:
        """The registered payment view carries the read-only flag triple."""
        from src.admin.setup import PaymentAdmin

        assert PaymentAdmin.can_create is False
        assert PaymentAdmin.can_edit is False
        assert PaymentAdmin.can_delete is False

    def test_payment_admin_keeps_viewing_enabled(self) -> None:
        """Read-only means read: list and detail viewing stay on."""
        from sqladmin import ModelView

        from src.admin.setup import PaymentAdmin

        assert isinstance(PaymentAdmin, type) and issubclass(PaymentAdmin, ModelView)
        assert PaymentAdmin.can_view_details is True
