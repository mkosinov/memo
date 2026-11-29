#!/usr/bin/env bash
# Test for deploy/uptime-probe.sh (GH #574, spec decision 7a).
#
# Why: the hourly GitHub workflow probe (`curl -fsS URL`) is blind to 3xx —
# the domain currently answers HTTP 302 (Tilda landing) and `curl -f` fails
# only on HTTP >= 400, so every scheduled run is GREEN although no
# production server answers. Spec decision 7a («провал = красный run»)
# requires ANY non-200 answer to fail the probe. The logic moves into
# deploy/uptime-probe.sh; this suite drives the REAL script against local
# stub servers (127.0.0.1 only — fully hermetic: no root, no sudo, no
# external network).
#
# Contract encoded here:
#   - usage: bash deploy/uptime-probe.sh [URL]; with no argument the URL is
#     exactly https://colourmountains.ru/api/v1/health (single production
#     domain, hardcoded on purpose)
#   - curl invocation: NEVER -L/--location (the redirect target is Tilda);
#     always --max-time 30; -sS
#   - exit 0 ONLY for HTTP 200 whose body contains the marker
#     "status"\s*:\s*"ok" (optional whitespace around the colon; the real
#     payload is {"status":"ok","db":"connected"} or
#     {"status":"ok","db":"disconnected"} — liveness only: the probe
#     measures server liveness, db state is out of its scope)
#   - any other status (3xx/4xx/5xx), any transport error (DNS, TLS,
#     timeout, refused) or a 200 without the marker -> non-zero exit
#   - stdout always carries a line `HTTP <code>` (HTTP 000 when curl could
#     not connect); transport errors keep curl's stderr visible; a
#     200-without-marker prints a short reason
#   - distinct exit codes per failure kind are allowed but not asserted
#     here (zero vs non-zero only)
#
# The --max-time timeout path is not exercised against a real slow server
# (it would burn the full 30 s); the flag and its value are asserted via a
# fake curl on PATH in the contract case instead.
#
# Run: bash deploy/uptime-probe.sh.test.sh

set -euo pipefail

SRC_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
UNDER_TEST=$SRC_DIR/uptime-probe.sh
WORK=$(mktemp -d /tmp/memo-uptime-probe.XXXXXX)
OUT=$WORK/out.log # stdout of the probe under test
ERR=$WORK/err.log # stderr of the probe under test

pass=0 fail=0
ok()  { printf '  ok  %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf 'FAIL  %s\n' "$1" >&2; fail=$((fail + 1)); }

STUB_PID=
cleanup() {
  if [ -n "$STUB_PID" ]; then kill "$STUB_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

if [ ! -f "$UNDER_TEST" ]; then
  echo "FATAL: $UNDER_TEST not found." >&2
  exit 1
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "SKIP: real curl not on PATH — needed to exercise the real probe." >&2
  exit 0
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "SKIP: python3 not on PATH — needed for the local stub servers." >&2
  exit 0
fi

# ── local stub servers (127.0.0.1 only) ───────────────────────────────────
free_port() {
  python3 - <<'PY'
import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
print(s.getsockname()[1])
s.close()
PY
}

# HTTP stub: answers status/body by path; /redirect sends a 302 whose
# Location points back at this server's own 200 /health route.
cat > "$WORK/stub_health.py" <<'PY'
import http.server
import socketserver
import sys

PORT = int(sys.argv[1])
ROUTES = {
    '/health':       (200, '{"status":"ok","db":"connected"}'),
    '/disconnected': (200, '{"status":"ok","db":"disconnected"}'),
    '/ok-spaced':    (200, '{"status": "ok"}'),
    '/html':         (200, '<!DOCTYPE html><html><body>Tilda landing</body></html>'),
    '/redirect':     (302, ''),
    '/notfound':     (404, '{"detail":"Not Found"}'),
    '/crash':        (500, 'Internal Server Error'),
}

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split('?', 1)[0]
        code, body = ROUTES.get(path, (404, 'no such route'))
        self.send_response(code)
        if path == '/redirect':
            self.send_header('Location', 'http://127.0.0.1:%d/health' % PORT)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, fmt, *args):  # keep the suite output clean
        pass

socketserver.TCPServer.allow_reuse_address = True
socketserver.TCPServer(('127.0.0.1', PORT), Handler).serve_forever()
PY

STUB_PORT=$(free_port)
python3 "$WORK/stub_health.py" "$STUB_PORT" &
STUB_PID=$!

ready=0
for _ in $(seq 1 50); do
  if python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:$STUB_PORT/health', timeout=1)" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "FATAL: stub server on 127.0.0.1:$STUB_PORT never became ready." >&2
  exit 1
fi

BASE=http://127.0.0.1:$STUB_PORT

# ── runner + assertion helpers ────────────────────────────────────────────
run_probe() { # run_probe [url] [PATH-override] — rc -> $rc, out -> $OUT, err -> $ERR
  local url=${1:-} path=${2:-$PATH}
  set +e
  if [ -n "$url" ]; then
    env PATH="$path" bash "$UNDER_TEST" "$url" >"$OUT" 2>"$ERR"
  else
    env PATH="$path" bash "$UNDER_TEST" >"$OUT" 2>"$ERR"
  fi
  rc=$?
  set -e
}

assert_rc() {
  if [ "$rc" = "$1" ]; then ok "exit $1"
  else bad "exit: want $1, got $rc — out: $(tr '\n' '|' < "$OUT") err: $(tr '\n' '|' < "$ERR")"; fi
}
assert_nonzero() {
  if [ "$rc" -ne 0 ]; then ok "exit non-zero (rc=$rc)"
  else bad "exit: want non-zero, got 0 — out: $(tr '\n' '|' < "$OUT")"; fi
}
out_has()   { if grep -q -F -- "$1" "$OUT"; then ok "out: $1"
              else bad "output missing '$1' — have: $(tr '\n' '|' < "$OUT")"; fi; }
out_lacks() { if grep -q -F -- "$1" "$OUT"; then bad "output must NOT contain '$1' — have: $(tr '\n' '|' < "$OUT")"
              else ok "out: no '$1'"; fi; }
err_nonempty() { if [ -s "$ERR" ]; then ok "stderr visible (curl diagnostics)"
                 else bad "stderr empty — curl diagnostics swallowed"; fi; }

CURL_JOURNAL=$WORK/curl-journal.log # contract case only (fake curl)
j_has_re()   { if grep -Eq -- "$1" "$CURL_JOURNAL"; then ok "curl args: /$1/"
               else bad "curl invocation missing /$1/ — have: $(tr '\n' '|' < "$CURL_JOURNAL")"; fi; }
j_lacks_re() { if grep -Eq -- "$1" "$CURL_JOURNAL"; then bad "curl args must NOT match /$1/ — have: $(tr '\n' '|' < "$CURL_JOURNAL")"
               else ok "curl args: no /$1/"; fi; }

# ── cases (each runs the REAL probe) ──────────────────────────────────────

echo '== case 1: 200 + marker -> exit 0 =='
run_probe "$BASE/health"
assert_rc 0
out_has 'HTTP 200'

echo '== case 2: 302 with Location -> the 200 stub (must NOT be followed) =='
run_probe "$BASE/redirect"
assert_nonzero
out_has 'HTTP 302'
out_lacks 'HTTP 200'

echo '== case 3: 404 -> non-zero =='
run_probe "$BASE/notfound"
assert_nonzero
out_has 'HTTP 404'

echo '== case 4: 500 -> non-zero =='
run_probe "$BASE/crash"
assert_nonzero
out_has 'HTTP 500'

echo '== case 5: 200 WITHOUT marker (Tilda-style HTML) -> non-zero =='
run_probe "$BASE/html"
assert_nonzero
out_has 'HTTP 200'

echo '== case 6: 200 + {"status":"ok","db":"disconnected"} -> exit 0 (liveness only) =='
run_probe "$BASE/disconnected"
assert_rc 0
out_has 'HTTP 200'

echo '== case 6b: marker tolerates whitespace around the colon =='
run_probe "$BASE/ok-spaced"
assert_rc 0
out_has 'HTTP 200'

echo '== case 7: connection refused -> non-zero, curl stderr visible =='
REFUSED_PORT=$(free_port) # no listener on purpose
run_probe "http://127.0.0.1:$REFUSED_PORT/health"
assert_nonzero
err_nonempty

echo '== case 8: contract — default URL is the production endpoint, --max-time 30, NO -L/--location =='
mkdir -p "$WORK/bin"
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
# fake curl: journals its arguments, emulates a healthy endpoint
# (code 200 via -w, marker body via -o), never fails.
J=${CURL_JOURNAL:?contract fake curl misconfigured}
printf '%s\n' "curl $*" >> "$J"
w= o=
while [ $# -gt 0 ]; do
  case $1 in
    -o) o=$2; shift 2 ;;
    -w) w=1; shift 2 ;;
    *) shift ;;
  esac
done
if [ -n "$o" ]; then printf '{"status":"ok","db":"connected"}' > "$o"; fi
if [ -n "$w" ]; then printf '200\n'; fi
exit 0
STUB
chmod +x "$WORK/bin/curl"
: > "$CURL_JOURNAL"
export CURL_JOURNAL
run_probe '' "$WORK/bin:$PATH"
assert_rc 0
j_has_re   '(^|[[:space:]])https://colourmountains\.ru/api/v1/health([[:space:]]|$)'
j_has_re   '--max-time(=| )30([[:space:]]|$)'
j_lacks_re '(^|[[:space:]])-[^[:space:]]*L'
j_lacks_re '(^|[[:space:]])--location([[:space:]]|$)'

# ── summary ───────────────────────────────────────────────────────────────
printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
