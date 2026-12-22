#!/usr/bin/env bash
# Dry-run test for the §3.1 network/port contract checks in
# scripts/prod-smoke.sh (GH #818, spec §3.1, scenario 1 §4).
#
# Runs `prod-smoke.sh --config-check` against COPIES of the real compose
# files in a throwaway tree (deploy.sh.dryrun.test.sh pattern): the checks
# are pure-local (docker compose config parses + merges files only — no
# images pulled, no stack started, no /opt paths touched), so the harness
# needs only docker/compose + python3 on the host, same as the real smoke.
#
# Proven here:
#   - GREEN: pristine prod + stage copies pass (exit 0, summary line);
#   - RED: each planted violation (one per contract rule, prod and stage)
#     exits 1 with its own per-check ERROR line:
#       prod : edge/admin → notify-net; redis/worker → default network;
#              redis publishes a port
#       stage: relay → memo-stage-net (the stage default network);
#              stage-admin → stage-notify-net; redis publishes a port
#   - the validator hardening itself: a missing required service in the
#     render (renamed `worker`) is flagged, not silently skipped.
#
# Run: bash scripts/prod-smoke.dryrun.test.sh

set -euo pipefail

SRC_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
UNDER_TEST=$SRC_DIR/prod-smoke.sh
WORK=$(mktemp -d /tmp/memo-prod-smoke-dryrun.XXXXXX)
OUT=$WORK/out.log

TREE=$WORK/tree
PRISTINE=$WORK/pristine
mkdir -p "$TREE/scripts" "$TREE/deploy" "$PRISTINE"
cp "$UNDER_TEST" "$TREE/scripts/"
cp "$SRC_DIR/../deploy/docker-compose.prod.yml" "$PRISTINE/"
cp "$SRC_DIR/../deploy/docker-compose.stage.yml" "$PRISTINE/"
restore_pristine() { # fresh (unmodified) compose copies into the test tree
  cp "$PRISTINE/docker-compose.prod.yml" "$TREE/deploy/"
  cp "$PRISTINE/docker-compose.stage.yml" "$TREE/deploy/"
}
restore_pristine

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

pass=0 fail=0
ok()  { printf '  ok  %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf 'FAIL  %s\n' "$1" >&2; fail=$((fail + 1)); }

run_check() {
  : > "$OUT"
  set +e
  (cd "$TREE" && ./scripts/prod-smoke.sh --config-check) > "$OUT" 2>&1
  rc=$?
  set -e
}

assert_rc() {
  if [ "$rc" = "$1" ]; then ok "exit $1"
  else bad "exit: want $1, got $rc — output: $(tr '\n' '|' < "$OUT")"; fi
}
out_has() { if grep -qF -- "$1" "$OUT"; then ok "out: $1"
            else bad "output missing '$1' — have: $(tr '\n' '|' < "$OUT")"; fi; }
out_lacks() { if grep -qF -- "$1" "$OUT"; then bad "output must NOT contain '$1'"
              else ok "out: no '$1'"; fi; }

plant() { # plant <file> <start-marker> <anchor-line> <insertion>
  python3 - "$1" "$2" "$3" "$4" <<'PY'
import sys

path, start_marker, anchor, insertion = sys.argv[1:5]
with open(path, encoding="utf-8") as fh:
    lines = fh.read().splitlines(keepends=True)


def locate(pred, what):
    try:
        return next(i for i, l in enumerate(lines) if pred(l))
    except StopIteration:
        sys.exit(f"plant failed: {what} not found in {path}")


start = locate(lambda l: l.rstrip() == start_marker, f"start marker '{start_marker}'")
idx = next(
    (i for i in range(start + 1, len(lines)) if lines[i].rstrip() == anchor),
    None,
)
if idx is None:
    sys.exit(f"plant failed: anchor '{anchor}' not found after '{start_marker}' in {path}")
lines.insert(idx + 1, insertion + "\n")
with open(path, "w", encoding="utf-8") as fh:
    fh.writelines(lines)
PY
}

substitute_line() { # substitute_line <file> <exact-line> <replacement>
  python3 - "$1" "$2" "$3" <<'PY'
import sys

path, old, new = sys.argv[1:4]
with open(path, encoding="utf-8") as fh:
    lines = fh.read().splitlines(keepends=True)
i = next(i for i, l in enumerate(lines) if l.rstrip() == old)
lines[i] = new + "\n"
with open(path, "w", encoding="utf-8") as fh:
    fh.writelines(lines)
PY
}

# ── case 1: green — pristine worktree compose files ─────────────────────────
echo '== case 1: green — pristine prod + stage rendered configs =='
run_check
assert_rc 0
out_has 'net contract GREEN on both rendered configs (spec §3.1)'
out_has 'config-check GREEN'
# The green summary names every rule family explicitly.
for rule in \
  'prod edge/admin ∉ notify-net' \
  'prod redis/trio ∉ default' \
  'stage redis/trio ∉ memo-stage-net' \
  'stage-admin ∉ stage-notify-net' \
  'redis publishes no ports'; do
  out_has "$rule"
done

# ── case 2: planted — prod admin joins notify-net ───────────────────────────
echo '== case 2: planted — prod admin joins notify-net (§3.1 rule a) =='
restore_pristine
plant "$TREE/deploy/docker-compose.prod.yml" \
  '  admin:' '    restart: unless-stopped' \
  $'    networks:\n      - notify-net'
run_check
assert_rc 1
out_has "prod: service 'admin' is a member of"
out_lacks "service 'redis'"

# ── case 3: planted — prod edge joins notify-net ────────────────────────────
echo '== case 3: planted — prod edge joins notify-net (§3.1 rule a) =='
restore_pristine
plant "$TREE/deploy/docker-compose.prod.yml" \
  '  edge:' '        ipv4_address: 172.20.0.10' \
  '      notify-net: {}'
run_check
assert_rc 1
out_has "prod: service 'edge' is a member of"
out_lacks "service 'admin' is a member of"

# ── case 4: planted — prod redis joins the default network ──────────────────
echo '== case 4: planted — prod redis joins default (§3.1 rule b) =='
restore_pristine
plant "$TREE/deploy/docker-compose.prod.yml" \
  '  redis:' '      - notify-net' '      - default'
run_check
assert_rc 1
out_has "prod: service 'redis' is a member of the default network"

# ── case 5: planted — prod worker joins the default network ─────────────────
echo '== case 5: planted — prod worker joins default (§3.1 rule b) =='
restore_pristine
plant "$TREE/deploy/docker-compose.prod.yml" \
  '  worker:' '      - notify-net' '      - default'
run_check
assert_rc 1
out_has "prod: service 'worker' is a member of the default network"

# ── case 6: planted — prod redis publishes a port ───────────────────────────
echo '== case 6: planted — prod redis publishes 6379 (§3.1 rule c) =='
restore_pristine
plant "$TREE/deploy/docker-compose.prod.yml" \
  '  redis:' '    command: ["redis-server", "/etc/redis/redis.conf"]' \
  $'    ports:\n      - "6379:6379"'
run_check
assert_rc 1
out_has 'prod: redis publishes 1 host port(s)'

# ── case 7: planted — stage relay joins memo-stage-net ──────────────────────
echo '== case 7: planted — stage relay joins memo-stage-net (§3.1 stage rule) =='
restore_pristine
plant "$TREE/deploy/docker-compose.stage.yml" \
  '  relay:' '      - stage-notify-net' '      - default'
run_check
assert_rc 1
out_has "stage: service 'relay' is a member of the default network 'memo-stage-net'"

# ── case 8: planted — stage-admin joins stage-notify-net ────────────────────
echo '== case 8: planted — stage-admin joins stage-notify-net =='
restore_pristine
plant "$TREE/deploy/docker-compose.stage.yml" \
  '  stage-admin:' '    restart: unless-stopped' \
  $'    networks:\n      - stage-notify-net'
run_check
assert_rc 1
out_has "stage: service 'stage-admin' is a member of"

# ── case 9: planted — stage redis publishes a port ──────────────────────────
echo '== case 9: planted — stage redis publishes 6379 =='
restore_pristine
plant "$TREE/deploy/docker-compose.stage.yml" \
  '  redis:' '    command: ["redis-server", "/etc/redis/redis.conf"]' \
  $'    ports:\n      - "6379:6379"'
run_check
assert_rc 1
out_has 'stage: redis publishes 1 host port(s)'

# ── case 10: planted — required service renamed away (validator hardening) ──
# Renames a service OUTSIDE the env-strip override list (those would be
# re-created by the override as ghost services and fail earlier, in compose)
# — admin is not in it, so the render succeeds and the validator's own
# missing-service check must fire.
echo '== case 10: planted — prod admin renamed → missing-service flagged =='
restore_pristine
substitute_line "$TREE/deploy/docker-compose.prod.yml" '  admin:' '  admin-x:'
run_check
assert_rc 1
out_has "prod: service 'admin' missing from the rendered compose config"

# ── summary ─────────────────────────────────────────────────────────────────
printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
