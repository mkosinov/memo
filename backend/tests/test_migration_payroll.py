"""Payroll migration creates empty version tables and preserves visits."""
import sqlite3

from tests.test_migration_cashboxes import _upgrade


def test_payroll_migration(tmp_path):
    path = tmp_path / "payroll.db"
    _upgrade(path, "917ab785a0d1")
    with sqlite3.connect(path) as db:
        visits_before = db.execute("PRAGMA table_info(visits)").fetchall()
    _upgrade(path, "942ab785a0d2")
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA table_info(visits)").fetchall() == visits_before
        assert db.execute("SELECT count(*) FROM payroll_rules").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM payroll_versions").fetchone()[0] == 0
        indexes = db.execute("PRAGMA index_list(payroll_versions)").fetchall()
        assert {row[1] for row in indexes} >= {"ux_payroll_draft", "ux_payroll_date"}


def test_payroll_assignment_migration(tmp_path):
    path = tmp_path / "assignments.db"
    _upgrade(path, "942ab785a0d2")
    _upgrade(path, "943ab785a0d3")
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT count(*) FROM payroll_assignments").fetchone()[0] == 0
        assert tuple(
            row[2] for row in db.execute("PRAGMA index_info(ux_payroll_assignment_start)")
        ) == ("staff_id", "starts_on")
        assert any(
            row[2:4] == ("staff", "staff_id") and row[6] == "CASCADE"
            for row in db.execute("PRAGMA foreign_key_list(payroll_assignments)")
        )


def test_payroll_runs_migration(tmp_path):
    path = tmp_path / "runs.db"
    _upgrade(path, "943ab785a0d3")
    _upgrade(path, "944ab785a0d4")
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT count(*) FROM payroll_runs").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM payroll_claims").fetchone()[0] == 0
        fields = {row[1] for row in db.execute("PRAGMA table_info(shop_paintings)")}
        assert fields >= {"sale_author_id", "sale_base_kopecks", "sale_confirmed_at"}
