"""Fail when a pytest JUnit report contains no executed tests."""

import sys
import xml.etree.ElementTree as ET

try:
    root = ET.parse(sys.argv[1]).getroot()
except FileNotFoundError:
    print("GUARD FAILED: JUnit report not found — the pytest run produced no results.")
    sys.exit(1)

ts = root if root.tag == "testsuite" else root.find("testsuite")
if ts is None:
    print("GUARD FAILED: no <testsuite> element in test-results.xml.")
    sys.exit(1)

total = int(ts.get("tests", "0"))
skipped = int(ts.get("skipped", "0"))
failures = int(ts.get("failures", "0"))
errors = int(ts.get("errors", "0"))
executed = total - skipped

print(f"Marked run: total={total} executed={executed} skipped={skipped} failures={failures} errors={errors}")

if total == 0:
    print("GUARD FAILED: 0 tests collected.")
    sys.exit(1)
if executed < 1:
    print("GUARD FAILED: every marked test was SKIPPED — the job is green but proves nothing. Likely cause: REDIS_URL missing/unreachable (service container did not start, wrong URL/port) or the skipif guard tripped.")
    sys.exit(1)
print("Guard OK: at least one marked test EXECUTED against real Redis.")
