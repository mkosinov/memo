#!/usr/bin/env bash
# Dry-run test for deploy/deploy-stage.sh (GH #769 base, GH #818 additions).
#
# deploy-stage.sh targets the stage stand on the same VPS (sudo data
# refresh, registry login, docker pull, compose, statics mirror,
# in-container backend health); here every external command is stubbed on
# PATH and the control flow is asserted against an append-only journal:
#   - call ORDER: stop → sudo refresh → login → pull ×3 (backend/admin +
#     redis, GH #818) → logout → alembic run → statics mirror → up -d →
#     backend health → subsystem health (redis + trio)
#   - the exit-code canon: 0 ok / 1 usage+preflight / 2 refresh+migrations /
#     3 backend health timeout / 4 login+pull / 5 up -d / 6 statics /
#     7 subsystem health timeout (GH #818 — in THIS canon 4 is registry,
#     6 is statics)
#   - REGISTRY_TOKEN handling: login only when set, value never echoed
#   - compose CLI shim: v2 plugin → standalone docker-compose fallback
#   - compose project isolation: COMPOSE_PROJECT_NAME=memo-stage in .env
#
# Fixture note: ALL preflight fixtures live INSIDE the test's own tree —
# the stage script checks $SCRIPT_DIR/../env/{stage.env,redis.conf,redis.env}
# and deploy-dir files (statics.tar.gz, refresh_stage_data.py), so nothing
# under /opt is touched by this test.
#
# Run: bash deploy/deploy-stage.sh.dryrun.test.sh

set -euo pipefail

SRC_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
UNDER_TEST=$SRC_DIR/deploy-stage.sh
WORK=$(mktemp -d /tmp/memo-deploy-stage-dryrun.XXXXXX)
JOURNAL=$WORK/journal.log
OUT=$WORK/out.log
export JOURNAL

pass=0 fail=0
ok()  { printf '  ok  %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf 'FAIL  %s\n' "$1" >&2; fail=$((fail + 1)); }

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

# ── fixture tree: deploy dir + env dir (the script cds next to itself) ──────
mkdir -p "$WORK/bin" "$WORK/tree/deploy" "$WORK/tree/env"
cp "$UNDER_TEST" "$SRC_DIR/docker-compose.stage.yml" "$SRC_DIR/refresh_stage_data.py" \
  "$WORK/tree/deploy/"
chmod +x "$WORK/tree/deploy/deploy-stage.sh"
# Preflight only checks existence (-f), never parses the env files.
: > "$WORK/tree/env/stage.env"
: > "$WORK/tree/env/redis.conf"
: > "$WORK/tree/env/redis.env"
# statics fixture: `docker cp` archives the served tree under its basename
# (html/…); the script unpacks with --strip-components=1 and asserts
# index.html at the mirror root — so the archive root must BE the statics
# root wrapped in html/.
mkdir -p "$WORK/statics-src/html"
: > "$WORK/statics-src/html/index.html"
tar -czf "$WORK/tree/deploy/statics.tar.gz" -C "$WORK/statics-src" html

# ── stubs: docker / docker-compose / python3 / sudo ────────────────────────
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -u
J=${JOURNAL:?stub misconfigured}
if [ "${1:-}" = compose ] && [ "${2:-}" = version ]; then
  if [ "${STUB_NO_COMPOSE_PLUGIN:-0}" = 1 ]; then exit 1; fi
  exit 0
fi
if [ "${1:-}" = compose ]; then
  shift
  f='<no-f>'
  if [ "${1:-}" = -f ]; then f=$2; shift 2; fi
  printf 'COMPOSE f=%s tag=%s %s\n' "$f" "${MEMO_IMAGE_TAG:-<unset>}" "$*" >> "$J"
  case "$*" in
    'stop') exit 0 ;;
    'run --rm -T stage-backend alembic upgrade head') exit "${STUB_RUN_RC:-0}" ;;
    'up -d') exit "${STUB_UP_RC:-0}" ;;
    # svc_healthy (GH #818): container id per service, then health status.
    # (${*##* } would NOT strip on the positional star — bash quirk; go
    # through a plain variable.)
    'ps -q '*) svc=$*; printf 'stub-ctr-%s\n' "${svc##* }"; exit 0 ;;
    *urlopen*) exit "${STUB_HEALTH_RC:-0}" ;;
  esac
  exit 0
fi
if [ "${1:-}" = inspect ]; then
  shift
  printf 'INSPECT %s\n' "$*" >> "$J"
  printf '%s\n' "${STUB_HEALTH_STATUS:-healthy}"
  exit 0
fi
case "${1:-}" in
  login)
    token=$(cat)
    printf 'LOGIN host=%s user=%s token=%s\n' "$2" "$4" "$token" >> "$J"
    exit "${STUB_LOGIN_RC:-0}"
    ;;
  pull)
    printf 'PULL %s\n' "$2" >> "$J"
    exit "${STUB_PULL_RC:-0}"
    ;;
  logout)
    printf 'LOGOUT %s\n' "$2" >> "$J"
    exit 0
    ;;
esac
exit 0
STUB

cat > "$WORK/bin/docker-compose" <<'STUB'
#!/usr/bin/env bash
set -u
J=${JOURNAL:?stub misconfigured}
f='<no-f>'
if [ "${1:-}" = -f ]; then f=$2; shift 2; fi
printf 'COMPOSE f=%s tag=%s %s\n' "$f" "${MEMO_IMAGE_TAG:-<unset>}" "$*" >> "$J"
case "$*" in
  'stop') exit 0 ;;
  'run --rm -T stage-backend alembic upgrade head') exit "${STUB_RUN_RC:-0}" ;;
  'up -d') exit "${STUB_UP_RC:-0}" ;;
  'ps -q '*) svc=$*; printf 'stub-ctr-%s\n' "${svc##* }"; exit 0 ;;
  *urlopen*) exit "${STUB_HEALTH_RC:-0}" ;;
esac
exit 0
STUB

# python3 runs only the statics mirror here (backend health goes through
# compose exec; subsystem health through docker inspect).
cat > "$WORK/bin/python3" <<'STUB'
#!/usr/bin/env bash
set -u
J=${JOURNAL:?stub misconfigured}
printf 'PY %s\n' "$*" >> "$J"
exit "${STUB_MIRROR_RC:-0}"
STUB

cat > "$WORK/bin/sudo" <<'STUB'
#!/usr/bin/env bash
set -u
J=${JOURNAL:?stub misconfigured}
printf 'SUDO %s\n' "$*" >> "$J"
exit "${STUB_SUDO_RC:-0}"
STUB

# macOS BSD chmod has no GNU-style `--`; the script under test uses
# `chmod 0644 -- <file>` (correct GNU coreutils on the VPS). Shim: drop the
# separator wherever it sits, exec the real chmod. Not an assertion target.
cat > "$WORK/bin/chmod" <<'STUB'
#!/usr/bin/env bash
set -u
args=()
for a in "$@"; do
  [ "$a" = -- ] && continue
  args+=("$a")
done
exec /bin/chmod "${args[@]}"
STUB
chmod +x "$WORK/bin/"*

ORIG_PATH=$PATH

run_deploy() {
  # run_deploy <cwd> <tag-arg-or-empty> — always invokes by absolute path.
  : > "$JOURNAL"
  set +e
  (cd "$1" && PATH="$WORK/bin:$ORIG_PATH" "$WORK/tree/deploy/deploy-stage.sh" ${2:+"$2"}) > "$OUT" 2>&1
  rc=$?
  set -e
}

assert_rc() {
  if [ "$rc" = "$1" ]; then ok "exit $1"
  else bad "exit: want $1, got $rc — output: $(tr '\n' '|' < "$OUT")"; fi
}
j_has()   { if grep -q -- "$1" "$JOURNAL"; then ok "journal: $1"
            else bad "journal missing '$1' — have: $(tr '\n' '|' < "$JOURNAL")"; fi; }
j_lacks() { if grep -q -- "$1" "$JOURNAL"; then bad "journal must NOT contain '$1'"
            else ok "journal: no $1"; fi; }
out_has() { if grep -q -- "$1" "$OUT"; then ok "out: $1"
            else bad "output missing '$1' — have: $(tr '\n' '|' < "$OUT")"; fi; }
line_of() { grep -n -- "$1" "$JOURNAL" | head -1 | cut -d: -f1 || true; }
assert_before() { # assert_before <pattern-1> <pattern-2>
  local a b
  a=$(line_of "$1"); b=$(line_of "$2")
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "order: $1 < $2"
  else bad "order broken: '$1' (line ${a:-none}) before '$2' (line ${b:-none})"; fi
}
j_count_min() { # j_count_min <min> <pattern>
  local n; n=$(grep -c -- "$2" "$JOURNAL" || true)
  if [ "${n:-0}" -ge "$1" ]; then ok "journal ≥$1× $2"
  else bad "want ≥$1× '$2', got ${n:-0}"; fi
}
assert_file() { # assert_file <path> <line...> — byte-exact file content
  local path=$1; shift
  if printf '%s\n' "$@" | cmp -s - "$path"; then
    ok "file: $path content exact"
  else
    bad "file: $path content mismatch — want: $(printf '%s|' "$@"), got: $(tr '\n' '|' < "$path" 2>/dev/null || printf '<missing>')"
  fi
}

# ── case 1: happy path — token, compose plugin, ordered journal ────────────
echo '== case 1: happy path (token, compose plugin, ordered journal) =='
export REGISTRY_TOKEN='dryrun-token-xyz' STUB_HEALTH_RC=0
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 0
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 stop$'
j_has '^SUDO -n python3 .*refresh_stage_data.py --prod-db /opt/memo/data/memo.db'
j_has '^LOGIN host=ghcr.io user=mkosinov token=dryrun-token-xyz$'
j_has '^PULL ghcr.io/mkosinov/memo/backend:v9.9.9$'
j_has '^PULL ghcr.io/mkosinov/memo/admin:v9.9.9$'
j_has '^PULL redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe$'
j_has '^LOGOUT ghcr.io$'
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 run --rm -T stage-backend alembic upgrade head$'
j_has '^PY - .*statics.incoming /opt/memo-stage/statics$'
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 up -d$'
# Backend health probes INSIDE the stage container (never the host loopback:
# 127.0.0.1 on the VPS is the PROD edge).
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 exec -T stage-backend python3 -c .*urlopen.*'
# Subsystem wait (GH #818): compose health status via ps -q + docker inspect.
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 ps -q redis$'
j_has '^INSPECT --format {{.State.Health.Status}} stub-ctr-worker$'
if grep -q 'dryrun-token-xyz' "$OUT"; then bad 'REGISTRY_TOKEN leaked into script output'
else ok 'token never echoed'; fi
assert_before ' stop$' '^SUDO '
assert_before '^SUDO ' '^LOGIN '
assert_before '^LOGIN ' '^PULL '
assert_before '^PULL ' 'alembic upgrade head'
assert_before 'alembic upgrade head' '^PY - '
assert_before '^PY - ' 'up -d$'
assert_before 'up -d$' 'urlopen'
assert_before 'urlopen' 'ps -q redis'
assert_before 'ps -q redis' '^INSPECT '
# Project isolation contract: .env carries the explicit project name.
assert_file "$WORK/tree/deploy/.env" \
  'COMPOSE_PROJECT_NAME=memo-stage' 'MEMO_IMAGE_TAG=v9.9.9' 'MEMO_REGISTRY_PREFIX=ghcr.io/mkosinov/memo'
# The mirror produced statics.incoming with index.html at its root.
[ -f "$WORK/tree/deploy/statics.incoming/index.html" ] \
  && ok "statics.incoming/index.html unpacked" \
  || bad "statics.incoming/index.html missing after unpack"
unset REGISTRY_TOKEN STUB_HEALTH_RC

# ── case 2: no token + standalone docker-compose fallback ───────────────────
echo '== case 2: no token, standalone docker-compose (no v2 plugin) =='
export STUB_NO_COMPOSE_PLUGIN=1
run_deploy "$WORK" v9.9.9
assert_rc 0
j_lacks '^LOGIN'
j_lacks '^LOGOUT'
j_has '^COMPOSE f=docker-compose.stage.yml tag=v9.9.9 up -d$'
j_has 'ps -q redis'
unset STUB_NO_COMPOSE_PLUGIN

# ── case 3: no tag argument → exit 1 (usage) ────────────────────────────────
echo '== case 3: missing tag → exit 1, usage =='
run_deploy "$WORK/tree/deploy" ''
assert_rc 1
out_has 'usage: ./deploy-stage.sh'

# ── case 4: preflight — missing stage.env → exit 1, stack never stopped ─────
echo '== case 4: missing stage.env → exit 1 (preflight) =='
mv "$WORK/tree/env/stage.env" "$WORK/tree/env/stage.env.held"
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 1
out_has 'stage.env'
j_lacks ' stop$'
mv "$WORK/tree/env/stage.env.held" "$WORK/tree/env/stage.env"

# ── case 5: preflight — missing redis.conf → exit 1 (GH #818) ───────────────
# Single-FILE bind mount: compose would silently create a root-owned
# directory for a missing source — must fail HERE (exit 1), not as a
# subsystem health timeout (exit 7) after the deploy has run.
echo '== case 5: missing redis.conf → exit 1 (preflight) =='
mv "$WORK/tree/env/redis.conf" "$WORK/tree/env/redis.conf.held"
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 1
out_has 'redis.conf'
j_lacks ' stop$'
j_lacks '^PULL '
mv "$WORK/tree/env/redis.conf.held" "$WORK/tree/env/redis.conf"

# ── case 6: preflight — missing redis.env → exit 1 (GH #818) ────────────────
echo '== case 6: missing redis.env → exit 1 (preflight) =='
mv "$WORK/tree/env/redis.env" "$WORK/tree/env/redis.env.held"
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 1
out_has 'redis.env'
j_lacks '^PULL '
mv "$WORK/tree/env/redis.env.held" "$WORK/tree/env/redis.env"

# ── case 7: data refresh failure → exit 2, stack left STOPPED ───────────────
echo '== case 7: sudo refresh fails → exit 2, no up =='
export STUB_SUDO_RC=1
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 2
j_has ' stop$'
j_has '^SUDO '
j_lacks 'up -d$'
out_has 'data refresh failed'
unset STUB_SUDO_RC

# ── case 8: pull failure → exit 4, no migrations ────────────────────────────
echo '== case 8: docker pull fails → exit 4 =='
export STUB_PULL_RC=1
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 4
j_has '^PULL '
j_lacks 'run --rm'
j_lacks 'up -d$'
out_has 'docker pull'
unset STUB_PULL_RC

# ── case 9: login failure → exit 4, no pull ─────────────────────────────────
echo '== case 9: docker login fails → exit 4, no pull =='
export REGISTRY_TOKEN=tok STUB_LOGIN_RC=1
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 4
j_has '^LOGIN '
j_lacks '^PULL '
unset REGISTRY_TOKEN STUB_LOGIN_RC

# ── case 10: migration failure → exit 2, no up ──────────────────────────────
echo '== case 10: alembic fails → exit 2, no up =='
export STUB_RUN_RC=1
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 2
j_has 'run --rm -T'
j_lacks 'up -d$'
j_lacks 'urlopen'
out_has 'migrations failed'
unset STUB_RUN_RC

# ── case 11: corrupt statics archive → exit 6 ───────────────────────────────
echo '== case 11: statics.tar.gz corrupt → exit 6 =='
printf 'not a tar' > "$WORK/tree/deploy/statics.tar.gz"
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 6
j_has 'run --rm -T'
j_lacks 'up -d$'
out_has 'unpack failed'
tar -czf "$WORK/tree/deploy/statics.tar.gz" -C "$WORK/statics-src" html

# ── case 12: compose up -d failure → exit 5 ─────────────────────────────────
echo '== case 12: up -d fails → exit 5 =='
export STUB_UP_RC=1
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 5
j_has 'up -d$'
j_lacks 'urlopen'
out_has 'up -d failed'
unset STUB_UP_RC

# ── case 13: backend health timeout → exit 3 (subsystem wait NOT reached) ───
echo '== case 13: backend never 2xx → exit 3 =='
export STUB_HEALTH_RC=1 HEALTH_TIMEOUT_SECONDS=2
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 3
j_has 'up -d$'
j_lacks 'ps -q'
out_has 'health timeout'
unset STUB_HEALTH_RC HEALTH_TIMEOUT_SECONDS

# ── case 14: subsystem health timeout → exit 7 (GH #818) ────────────────────
# Backend answers (STUB_HEALTH_RC=0) but the compose healthchecks of the
# notification subsystem never report healthy → the NEW exit code 7 (in
# THIS canon 4 is registry, 6 is statics), distinct from the backend
# health timeout (3).
echo '== case 14: subsystem never healthy → exit 7 =='
export STUB_HEALTH_RC=0 STUB_HEALTH_STATUS=starting HEALTH_TIMEOUT_SECONDS=2
run_deploy "$WORK/tree/deploy" v9.9.9
assert_rc 7
j_has 'up -d$'
# The && chain short-circuits: redis (first in the chain) is polled every
# iteration, the trio is never reached while redis stays unhealthy.
j_count_min 1 'ps -q redis'
out_has 'subsystem health timeout'
unset STUB_HEALTH_RC STUB_HEALTH_STATUS HEALTH_TIMEOUT_SECONDS

# ── case 15: custom MEMO_REGISTRY_PREFIX → host/user/images follow it ───────
echo '== case 15: custom registry prefix (login user = namespace) =='
export REGISTRY_TOKEN=tok MEMO_REGISTRY_PREFIX=ghcr.io/acme/memo
run_deploy "$WORK/tree/deploy" v1.0.0
unset REGISTRY_TOKEN MEMO_REGISTRY_PREFIX
assert_rc 0
j_has '^LOGIN host=ghcr.io user=acme token=tok$'
j_has '^PULL ghcr.io/acme/memo/backend:v1.0.0$'

# ── summary ────────────────────────────────────────────────────────────────
printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
