#!/usr/bin/env bash
# Uptime probe for colourmountains.ru (GH #574, spec decision 7a:
# «провал = красный run»).
#
# Exit 0 ONLY for HTTP 200 whose body carries the health marker
# "status":"ok" (whitespace around the colon tolerated — FastAPI-style
# {"status":"ok","db":"connected"|"disconnected"}). Any other status
# (3xx/4xx/5xx), any transport error or a marker-less 200 -> non-zero exit.
# Redirects are NEVER followed: the current 302 target is a Tilda landing.
#
# Usage: bash deploy/uptime-probe.sh [URL]
#   URL defaults to the single production health endpoint — hardcoded on
#   purpose, no variable needed.
#
# Run: bash deploy/uptime-probe.sh [URL]

set -euo pipefail

url=${1:-https://colourmountains.ru/api/v1/health}

body=$(mktemp)
trap 'rm -f "$body"' EXIT

rc=0
code=$(curl -sS --max-time 30 -o "$body" -w '%{http_code}' "$url") || rc=$?
if [ "$rc" -ne 0 ]; then
  printf 'HTTP 000\n'
  printf 'probe failed: curl transport error (curl exit %s)\n' "$rc" >&2
  exit 1
fi

printf 'HTTP %s\n' "$code"

if [ "$code" != 200 ]; then
  printf 'probe failed: expected status 200, got %s — redirects are not followed\n' "$code" >&2
  exit 1
fi

if grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "$body"; then
  exit 0
fi

printf 'probe failed: status 200 but health marker "status":"ok" missing in the body\n' >&2
exit 1
