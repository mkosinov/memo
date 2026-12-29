"""Regression tests for skip-tracker warning locations."""
import io
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from check_skipped_tests import find_playwright_skips, find_pytest_skips, log_warning


class SkipWarningTest(unittest.TestCase):
    def test_warning_points_to_skip_line(self):
        cases = [
            (find_playwright_skips, "probe.spec.ts", "\n\n  test.skip(true, 'probe');\n"),
            (find_pytest_skips, "test_probe.py", "import pytest\n\n@pytest.mark.skip(reason='probe')\n"),
        ]
        for find_skips, name, source in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp_dir:
                path = Path(temp_dir) / name
                path.write_text(source, encoding="utf-8")
                hit, = find_skips(path)
                output = io.StringIO()
                with redirect_stdout(output):
                    log_warning(hit, "missing issue")
                self.assertEqual(output.getvalue(), f"::warning file={path},line=3::missing issue\n")


if __name__ == "__main__":
    unittest.main()
