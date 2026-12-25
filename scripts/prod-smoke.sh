#!/usr/bin/env bash
# =============================================================================
# scripts/prod-smoke.sh — local production smoke (GH #616, spec §5 + §7).
# =============================================================================
#
# Raises the FULL prod topology (deploy/docker-compose.prod.yml: edge →
# backend/admin, spec §3.2) on the local docker daemon against a throwaway
# temp dir — the canonical E2E stand-in for the infra feature until the VPS
# exists (#574). Round 2 (rev.6 topology):
#
#   - env: the DUMMY smoke env is rendered by deploy/render-env.sh (--output
#     the stand's env target — the isolation note below) and the override
#     redirects every base env_file at that ONE file with `env_file:
#     !override` (round-3; the round-1 union-merge bug was an override
#     env_file WITHOUT the tag — compose UNIONed the lists; the tag, gated
#     at preflight with the rest of the ≥ 2.24 mechanics, replaces the list
#     wholesale). Same renderer as deploy.sh and the CI PR-smoke job —
#     render-env.sh is the single render path, spec §3.3.
#   - override: replaces round-1's sed-generated port-adapted base copy.
#     The base compose is used VERBATIM; the generated override redirects
#     the volume binds into SMOKE_DIR and collapses edge to ONE published
#     port via the `!override` YAML tag (compose ≥ 2.24, version-gated at
#     preflight) — which also drops the certs/acme binds wholesale (no
#     certs on a dev machine, no stray /opt/memo dirs created by docker's
#     bind-mkdir). nginx.smoke.conf (the TLS-off routing mirror) rides in
#     a NAMED volume, populated daemon-side from stdin (see below).
#
#   - daemon-sharing agnosticism (round-1 lesson, made structural): on
#     docker-in-VM daemons NOTHING on the smoke shell's filesystem is
#     shared — /root-style paths are refused, /tmp-style binds silently
#     land in daemon-local directories (a file bind even fails outright:
#     docker auto-creates a DIRECTORY at the unseen source and dies on
#     the file/dir type mismatch). Therefore:
#       * the smoke conf is piped through stdin into a named volume
#         (`docker run --rm -i -v <vol>:/c … 'cat > /c/default.conf'
#         < deploy/nginx.smoke.conf`) and mounted ro at
#         /etc/nginx/conf.d — identical mechanics on native, Docker
#         Desktop and VM daemons, no file-sharing assumption at all;
#       * the media sentinels are planted host-side FIRST (the natural
#         path on shared daemons — the imac, CI runners, the future VPS)
#         and, if the backend container cannot see them after up, re-
#         planted via `docker exec` (idempotent ensure) — the same
#         host-primary / in-container-fallback pattern the HTTP probes
#         and volume asserts have used since round 1.
#   - volumes: temp SMOKE_DIR/{data,media} replace /opt/memo/{data,media}
#     (backend mounts the media ROOT rw; edge mounts ONLY media/public ro —
#     the rev.6 privacy boundary is the MOUNT level, exercised below).
#   - static contract (GH #818, spec §3.1 — scenario 1 §4): BEFORE any
#     docker/host work, the RENDERED compose configs of BOTH stacks are
#     validated mechanically (`docker compose config --format json`, the
#     same merge the stack would raise): prod edge/admin must be ABSENT
#     from notify-net; prod redis/relay/dispatcher/worker absent from the
#     default network; stage redis/relay/dispatcher/worker absent from
#     memo-stage-net (the stage default network's resolved name); stage
#     stage-admin absent from stage-notify-net; redis publishes NO ports
#     on either stack. Each rule is its own check with its own failure
#     message; ANY violation fails the run (exit 1) — a careless compose
#     edit reddens the smoke instead of silently collapsing the
#     segmentation. The render strips service env_file through a
#     throwaway `!override []` merge file (compose refuses to render when
#     the /opt env files are missing; env_file content cannot affect the
#     network/port contract), so the validation is fully local and also
#     stands alone: `--config-check` runs ONLY it — no images, no env, no
#     stack. Server-path preflights for redis.conf/redis.env stay in
#     deploy.sh (GH #818): the smoke never touches server paths.
#   - checks: ALL through edge, plain http (nginx.smoke.conf has no TLS):
#     /api/v1/health proves the nginx→backend→DB chain, / the static SPA,
#     /admin the admin shell (incl. the GH #808 PWA manifest link with the
#     /admin prefix), anonymous /api/v1/my must be 401, and the
#     /images/public/ alias must serve the media volume byte-exact while
#     a sentinel planted OUTSIDE the public subtree stays unreachable.
#   - notification stand (GH #818, spec §4 scenarios 1+2+4, default mode
#     only): the FULL stack is raised — redis + relay/dispatcher/worker
#     ride the same override (redis: env_file stripped to `!override []`
#     and REPLACED by a rendered requirepass conf piped daemon-side into
#     a named volume + a named AOF volume, REDIS_PASSWORD passed via
#     environment: for the healthcheck; relay/dispatcher get the smoke
#     data bind merged by target path; the worker needs nothing — DB-less,
#     ADR 009). The dummy env carries the §3.6 stack flags
#     (NOTIFICATION_ENABLED/DOMAIN_EVENTS_ENABLED/NOTIFICATION_REDIS_
#     INTERNAL + REDIS_URL with the same password) and the §3.4/§3.7 MOCK
#     opt-in (NOTIFICATION_MOCK_ALLOWED=true +
#     NOTIFICATION_CHANNEL_PRIORITY=mock) — mock flags live ONLY in the
#     stand env and the stage env, NEVER in prod env payloads: the prod
#     compose file is grepped for them (and for TELEGRAM_*) as its own
#     preflight check. Scenario 1 (§4.1): subsystem health (deploy.sh's
#     `compose ps -q` + `docker inspect` pattern), crane PAUSED by
#     default (GET /api/v1/notifications/settings), journal silence
#     (GET /api/v1/notifications/deliveries → total 0). Scenario 2
#     (§4.2): a stand admin account is seeded via docker exec (the seed
#     skips staff users in production ENV), the API login issues the
#     memo_staff_session cookie, PATCH {sending_paused:false} → a real
#     record is created through the API (notify=true → the new_record
#     domain event, the SAME producer seam as production) → relay →
#     dispatcher → worker → a state=sent delivery in the journal
#     (mock channel, no TELEGRAM_* anywhere); PATCH true → a second
#     event accumulates (queue_length ≥ 1) with the sent-total frozen;
#     PATCH false → the tail delivers (the §3.5 burst, light version);
#     the crane returns to paused (the safe first-deploy state). The
#     worker reads the pause state live — implicitly proven by the
#     PATCH cycles (no restart in between). Scenario 4 (§4.4): the
#     stop-crane WITHOUT silent loss — the 409 guard is proven first
#     (open crane → POST queue/clear → 409 «сначала поставьте паузу»;
#     safe because delivered records stay in the stream only as ACKED
#     history that XREADGROUP `>` never re-serves), then two fresh
#     events accumulate on the pause (queue_length grows, journal
#     terminal-silent) and the clear deletes the whole snapshot:
#     {cleared: N}, queue_length 0, every cleared QUEUED chain visible
#     in the journal as state=not_sent with the reason «очищено
#     оператором» (the delivered history stays sent — first-sent-
#     wins). Un-pausing delivers ONLY a new event (the cleared tail
#     stays closed); the crane returns to paused.
#
# Env isolation (user decision 2026-12-22): the stand's env dir lives
# INSIDE the throwaway smoke root by default — zero writes outside the
# stand, no root-owned dirs on the operator's machine, docker-only
# footprint. The CANONICAL server path /opt/memo/env/production.env
# (spec §3.3 — the compose env_file) is opt-in via PROD_SMOKE_ENV_DIR
# for the deployment host (imac): there the render targets the real
# canonical path and the backup guard below protects a pre-existing
# production.env as before. The env-file CONTENT contract (spec §3.3:
# DATABASE_URL etc. consumed through the base compose env_file) is
# exercised identically in both modes — compose reads env_file and
# injects the values at container-create; the path matters only to the
# compose CLI. Privilege handling for the knob mode (spec §5: the imac
# needs a one-time `sudo mkdir -p /opt/memo/env`): if the target dir is
# writable by the current user, render-env.sh runs plainly; otherwise
# the script tries `sudo -n` (passwordless); if that is unavailable
# too, it dies with the exact command to run once.
#
# SAFETY GUARD — pre-existing canonical env file: prod-smoke must NEVER
# clobber a real /opt/memo/env/production.env silently. If the target
# exists before the run it is moved away to
# /opt/memo/env/production.env.pre-smoke.bak — BESIDE the target, never
# inside the disposable SMOKE_DIR: a crash between the backup and the
# teardown restore must not orphan the real env in a temp dir (the NEXT
# run would then find no target, render dummies and silently leave the
# machine without its production env). Same directory = same filesystem,
# mv preserves mode and content (e.g. the 0600 root:root contract);
# teardown restores it byte-exact. A failed backup aborts the run BEFORE
# anything is rendered, and a STALE .bak found at startup (a previous run
# crashed before restoring it) aborts too — the operator restores by
# hand; data we cannot account for is never overwritten. When NO file
# pre-existed, teardown REMOVES the canonical dummy (best effort, sudo
# fallback) — the machine is left as found either way.
#
# Usage:
#   scripts/prod-smoke.sh                # default: spec §7 scenario 3 —
#                                        # clean dir → env render →
#                                        # migrations → up → checks through
#                                        # edge → WAL → teardown; + GH #818
#                                        # spec §4 scenarios 1, 2 and 4 on
#                                        # the stand (subsystem health, crane
#                                        # paused + journal silence, PATCH
#                                        # cycles → mock delivery end-to-end,
#                                        # queue clear: 409 guard, not_sent
#                                        # closes, only-new-events delivery)
#   scripts/prod-smoke.sh --rollback     # + spec §7 scenario 2 — a SECOND
#                                        # deploy with the PREVIOUS tag on
#                                        # the SAME volumes (no down in
#                                        # between): health green again via
#                                        # edge, memo.db NOT recreated
#                                        # (inode).
#   scripts/prod-smoke.sh --no-secrets   # spec §7 scenario 4 — canonical
#                                        # env rendered WITHOUT
#                                        # SECRET_KEY/OTP_PEPPER lines
#                                        # (same render-env.sh, fewer
#                                        # lines): the backend container
#                                        # must refuse to start
#                                        # (image-level fail-fast,
#                                        # exit != 0 + message in logs).
#   scripts/prod-smoke.sh --config-check # NO stack — only the spec §3.1
#                                        # network/port contract on BOTH
#                                        # rendered compose configs (prod +
#                                        # stage); exit 1 on any violation.
#   scripts/prod-smoke.sh -h | --help    # usage summary
#
# Knobs (environment):
#   PROD_SMOKE_TAG             current image tag, default "test" — expects
#                              locally built memo-{backend,admin,edge}:<tag>
#                              (contexts: backend/ for the backend image,
#                              repo root for admin/edge — see the Dockerfile
#                              headers).
#   PROD_SMOKE_PREV_TAG        rollback tag, default = PROD_SMOKE_TAG (with
#                              only one local tag the rollback mechanics —
#                              same volumes, redeploy, DB untouched — are
#                              still exercised; set a real previous tag
#                              when one exists).
#   PROD_SMOKE_HEALTH_TIMEOUT  health-wait budget, seconds, default 120.
#   PROD_SMOKE_DIR             smoke root (volumes + override + env backup);
#                              default: fresh mktemp dir, removed on exit.
#   SMOKE_EDGE_PORT            the ONE published host port — edge :80,
#                              default 8080. Round-1's three per-service
#                              knobs are GONE: in this topology backend and
#                              admin publish nothing, edge is the only
#                              entry point.
#
# Compose merge notes: edge volumes/ports use `!override` to REPLACE the
# base lists wholesale (single published port; certs/acme binds dropped);
# backend volumes MERGE by target path — the temp binds replace
# /opt/memo/{data,media} 1:1. The override carries NO env_file key
# anywhere: the canonical file rendered above IS the base env_file —
# substituting it is exactly the union-merge bug round 1 survived.
#
# HTTP probing: HOST curl against the published edge port is the primary
# path (that is how it works on the imac). On docker-in-VM hosts
# published-port loopback can be unreachable from the host shell, so every
# probe FALLS BACK automatically to running the request from INSIDE the
# backend container over the compose network (docker exec + python3, URL
# http://edge:80). NOT from the edge container: nginx:alpine ships busybox
# wget without -S (HTTP errors collapse to rc 1 — no status codes) and no
# python, while the backend image has python3 — exact 200/401/not-200
# asserts keep working in the fallback. Mode is auto-detected per probe;
# once the in-network path answers it is locked in for the run.
#
# Volume asserts (WAL files, the rollback inode) likewise docker-exec
# INSIDE the running backend container (storage-agnostic, no host-file-
# sharing assumption). memo.db lives at the env-contract path
# /opt/memo/data/memo.db by construction.
#
# Teardown ALWAYS runs (EXIT trap): canonical env restored/removed, compose
# down -v --remove-orphans, the conf volume removed by name, temp dir
# removed, then a leftover sweep — any surviving container/volume/network
# of this compose project fails the run (exit 8). Failed runs dump the
# last 100 log lines of every service BEFORE the teardown.
#
# Exit codes:
#   0  success — every scenario assert green, teardown left nothing
#   1  usage / preflight — bad flags, docker/compose missing or < 2.24,
#      python3 missing (the §3.1 validator needs it), local images for the
#      requested tags absent, bad port number, env path unwritable (and no
#      passwordless sudo), env backup failed, network/port contract
#      violated in either rendered compose config (spec §3.1 — every mode)
#   2  migrations failed (compose run alembic upgrade head)
#   3  compose up -d failed (incl. host port already allocated)
#   4  HTTP/media/WAL contract broken — health timeout (stack OR the
#      notification subsystem), anonymous API not 401, SPA/admin not
#      served, PWA manifest route/link broken (#808), /images/public
#      alias wrong bytes, non-public media leaked, WAL files absent,
#      memo.db recreated during rollback; #818 scenario contract broken:
#      crane not paused by default, journal not silent, admin login/
#      seeding failed, PATCH cycle or end-to-end mock delivery failed,
#      queue-clear contract broken (no 409 without pause, cleared N,
#      not_sent «очищено оператором» closes, only-new-events delivery)
#      (spec §4 scenarios 1+2+4)
#   5  --no-secrets assertion failed — backend did NOT refuse to start
#   8  teardown leftovers — containers/volumes/networks survived down -v,
#      or the pre-existing canonical env could not be restored
#
# Compose CLI: `docker compose` (v2 plugin) when available, else standalone
# `docker-compose` (same shim as deploy/deploy.sh) — either way ≥ 2.24
# (the `!override` tag; version-gated at preflight, parsed numerically —
# BSD sort has no -V). One smoke at a time: the stack pins the
# 172.16.0.0/24 subnet (edge's static IP 172.16.0.10 is the backend trust
# boundary).
# =============================================================================

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
PROD_COMPOSE=$SCRIPT_DIR/../deploy/docker-compose.prod.yml
STAGE_COMPOSE=$SCRIPT_DIR/../deploy/docker-compose.stage.yml
RENDER_ENV=$SCRIPT_DIR/../deploy/render-env.sh
SMOKE_CONF_SRC=$SCRIPT_DIR/../deploy/nginx.smoke.conf

PROJECT=memo-prod-smoke
BACKEND_CONTAINER=memo-prod-smoke-backend
# Fixed name → deterministic teardown (TEARDOWN checks/removes it by name;
# compose down -v only removes project-LABELLED volumes, this one is created
# by a plain `docker run` first).
NGINX_CONF_VOL=memo-prod-smoke-nginxconf
# The redis conf volume: same stdin-population mechanics as NGINX_CONF_VOL
# (daemon-agnostic — the conf is piped in, never bind-mounted from the host);
# the AOF volume is a plain named volume (declared in the override with a
# fixed `name:` so `down -v` sees it — see write_override).
REDIS_CONF_VOL=memo-prod-smoke-redisconf
REDIS_DATA_VOL=memo-prod-smoke-redisdata

# Stand credentials — DUMMY values, the seed.py dev-admin convention
# (+79990000001/admin12345); no real secret ever appears on the stand.
# TELEGRAM_* stay ABSENT from the stand env by construction (render_env).
SMOKE_ADMIN_PHONE='+79990000001'
SMOKE_ADMIN_PASSWORD='admin12345'
SMOKE_CLIENT_PHONE='+79990000007' # the fixture record's client (also dummy)

die() { # die <exit-code> <message...>
  local code=$1
  shift
  printf 'prod-smoke: ERROR: %s\n' "$*" >&2
  exit "$code"
}
log() { printf 'prod-smoke: %s\n' "$1"; }

usage() {
  cat <<'EOF'
scripts/prod-smoke.sh — local production smoke (GH #616, spec §5 + §7)

Usage:
  scripts/prod-smoke.sh                scenario 3: clean temp dir → env
                                       rendered by render-env.sh to the
                                       canonical /opt/memo/env/production.env
                                       → migrations → up -d → checks THROUGH
                                       EDGE (health, /, /admin + PWA
                                       manifest, 401 anonymous, /images/
                                       public alias) → WAL on the volume →
                                       teardown; + GH #818 spec §4 scenarios
                                       1+2+4: full notification stack healthy,
                                       crane paused by default, journal
                                       silent, PATCH cycles on the mock
                                       channel → delivery end-to-end, then
                                       the stop-crane queue clear (409
                                       without pause; the cleared tail
                                       closed not_sent «очищено
                                       оператором»; only new events deliver)
  scripts/prod-smoke.sh --rollback     + scenario 2: second deploy with the
                                       previous tag on the SAME volumes;
                                       health green via edge, memo.db not
                                       recreated
  scripts/prod-smoke.sh --no-secrets   scenario 4: canonical env WITHOUT
                                       SECRET_KEY/OTP_PEPPER → backend
                                       refuses to start
  scripts/prod-smoke.sh --config-check no stack: spec §3.1 network/port
                                       contract on BOTH rendered compose
                                       configs (prod + stage) — any
                                       violation exits 1
  scripts/prod-smoke.sh --help         this text

Knobs (environment):
  PROD_SMOKE_TAG             image tag (default "test"; expects locally
                             built memo-backend/admin/edge:<tag>)
  PROD_SMOKE_PREV_TAG        rollback tag (default = PROD_SMOKE_TAG)
  PROD_SMOKE_HEALTH_TIMEOUT  health budget seconds (default 120)
  PROD_SMOKE_DIR             smoke root dir (default: fresh mktemp, removed)
  PROD_SMOKE_ENV_DIR         env dir for the stand render — default
                             $SMOKE_DIR/env (isolated, no host writes
                             outside the stand); set /opt/memo/env on the
                             deployment host to render to the CANONICAL
                             compose env_file path (backup guard active)
  SMOKE_EDGE_PORT            the ONE published host port — edge :80
                             (default 8080)
EOF
}

# ── args ────────────────────────────────────────────────────────────────────
MODE=default
case "${1:-}" in
  '') ;;
  --rollback) MODE=rollback ;;
  --no-secrets) MODE=no_secrets ;;
  --config-check) MODE=config_check ;;
  -h | --help) usage; exit 0 ;;
  *) die 1 "unknown option: ${1} (see --help)" ;;
esac
[ "$#" -le 1 ] || die 1 "at most one mode flag expected, got: $* (see --help)"

TAG=${PROD_SMOKE_TAG:-test}
PREV_TAG=${PROD_SMOKE_PREV_TAG:-$TAG}
HEALTH_TIMEOUT=${PROD_SMOKE_HEALTH_TIMEOUT:-120}
case "$TAG$PREV_TAG" in
  *[!A-Za-z0-9_.-]*) die 1 "invalid image tag: '$TAG' / '$PREV_TAG'" ;;
esac
case "$HEALTH_TIMEOUT" in
  '' | *[!0-9]*) die 1 "PROD_SMOKE_HEALTH_TIMEOUT must be a number, got: '$HEALTH_TIMEOUT'" ;;
esac

# The ONE published port: host half of the edge :80 mapping.
EDGE_HOST_PORT=${SMOKE_EDGE_PORT:-8080}
case $EDGE_HOST_PORT in
  '' | *[!0-9]*) die 1 "SMOKE_EDGE_PORT must be a number, got: '$EDGE_HOST_PORT'" ;;
esac
if [ "$EDGE_HOST_PORT" -lt 1 ] || [ "$EDGE_HOST_PORT" -gt 65535 ]; then
  die 1 "SMOKE_EDGE_PORT out of range 1-65535: '$EDGE_HOST_PORT'"
fi

# ── compose CLI shim (deploy.sh precedent: plugin or standalone) ────────────
command -v docker >/dev/null 2>&1 || die 1 "docker not found"
if docker compose version >/dev/null 2>&1; then
  COMPOSE_CMD=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE_CMD=(docker-compose)
else
  die 1 "neither 'docker compose' (plugin) nor 'docker-compose' (standalone) is available"
fi

# The override uses the `!override` YAML tag (compose ≥ 2.24): gate the
# version at preflight instead of dying mid-run. Parsed numerically —
# BSD/macOS sort has no -V, and this script must run on the imac.
compose_version=$("${COMPOSE_CMD[@]}" version --short 2>/dev/null || true)
compose_version=${compose_version%%[+-]*} # strip build suffixes like +desktop
compose_version=${compose_version#v}
case $compose_version in
  *[!0-9.]*) die 1 "cannot parse compose version '${compose_version:-<empty>}' — !override needs compose >= 2.24" ;;
esac
compose_maj=${compose_version%%.*}
compose_min=${compose_version#*.}
compose_min=${compose_min%%.*}
if [ "$compose_maj" -lt 2 ] || { [ "$compose_maj" -eq 2 ] && [ "$compose_min" -lt 24 ]; }; then
  die 1 "compose $compose_version is too old for the !override tag (needs >= 2.24)"
fi

# The §3.1 contract validator parses the rendered configs with python3's
# stdlib json (deploy.sh precedent: host python3 for mechanical checks).
command -v python3 >/dev/null 2>&1 \
  || die 1 "python3 not found — needed to validate the §3.1 network/port contract on the rendered configs"

# The base file interpolates ${MEMO_IMAGE_TAG:?} BEFORE the override replaces
# image: — any non-empty value works; the real names come from the override
# (test.yml prod-build precedent).
export MEMO_IMAGE_TAG=smoke

# compose() is defined after $OVERRIDE_FILE exists (SMOKE_DIR prep below);
# bash functions resolve their variables at CALL time, and no compose
# command runs before then.
compose() { "${COMPOSE_CMD[@]}" -p "$PROJECT" -f "$PROD_COMPOSE" -f "$OVERRIDE_FILE" "$@"; }

# ── preflight: local images ─────────────────────────────────────────────────
# Skipped for --config-check: the §3.1 render parses compose files only, no
# images are referenced (image: is never resolved by `compose config`).
if [ "$MODE" != config_check ]; then
  image_tags=$TAG
  if [ "$MODE" = rollback ] && [ "$PREV_TAG" != "$TAG" ]; then
    image_tags="$TAG $PREV_TAG"
  fi
  # shellcheck disable=SC2086  # word-split of the tag list is intended
  for tag in $image_tags; do
    for svc in backend admin edge; do
      if [ "$MODE" = no_secrets ] && [ "$svc" != backend ]; then continue; fi
      docker image inspect "memo-$svc:$tag" >/dev/null 2>&1 \
        || die 1 "image memo-$svc:$tag not found locally — build it first, e.g.
  docker build -f deploy/Dockerfile.backend -t memo-backend:test backend/
  docker build -f deploy/Dockerfile.admin  -t memo-admin:test  .
  docker build -f deploy/Dockerfile.edge   -t memo-edge:test   ."
    done
  done
fi

rand_hex() { # 32 random bytes as hex — openssl (imac/linux), od fallback
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
  else od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; fi
}

# The internal-Redis password (GH #818, spec §3.2): hex (URL-safe and
# redis.conf-safe), one per run — REDIS_URL, requirepass and the redis
# healthcheck env all carry the SAME value. Generated unconditionally after
# rand_hex is defined (cheap; --config-check never uses it).
REDIS_PASSWORD=$(rand_hex)

# ── smoke root: fresh temp dir with the volume mounts ───────────────────────
# Bind mounts replace /opt/memo/{data,media}; chmod 0777 because the backend
# writes as uid 1001 (Dockerfile.backend ownership contract) while the smoke
# host user is arbitrary (imac uid 501, CI runner, root container) — the
# test.yml prod-build job uses the same trick.
if [ -n "${PROD_SMOKE_DIR:-}" ]; then
  SMOKE_DIR=$PROD_SMOKE_DIR
  SMOKE_DIR_CREATED=0
else
  SMOKE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/memo-prod-smoke.XXXXXX")
  SMOKE_DIR_CREATED=1
fi
OVERRIDE_FILE=$SMOKE_DIR/override.yml
# Throwaway merge files for the §3.1 contract render ONLY (never passed to
# `compose up`): they strip every service's env_file so `compose config`
# renders without the /opt server env files (which do not exist on the
# smoke host). Written by write_env_strip_overrides on first use.
CHECK_OVERRIDE_PROD=$SMOKE_DIR/check-override.prod.yml
CHECK_OVERRIDE_STAGE=$SMOKE_DIR/check-override.stage.yml
mkdir -p "$SMOKE_DIR/data" "$SMOKE_DIR/media/public/services" "$SMOKE_DIR/media/private"
chmod 0777 "$SMOKE_DIR/data" "$SMOKE_DIR/media" "$SMOKE_DIR/media/public"

# Media alias fixtures (rev.6 contract), planted BEFORE up:
#   - the POSITIVE sentinel inside the public subtree → must come back
#     byte-exact through /images/public/;
#   - the NEGATIVE sentinel on the media ROOT (backend-writable, NOT
#     mounted into edge) → must NEVER be served. Both are random per run
#     so a stale file from an earlier smoke can never satisfy the assert.
# No trailing newline: the byte-exact compare below survives $() capture.
# On unshared VM daemons these host-side files are invisible to containers
# — ensure_media_fixtures re-plants them daemon-side after up (header).
MEDIA_SENTINEL="smoke-media-$(rand_hex)"
NEG_SENTINEL="smoke-private-$(rand_hex)"
printf '%s' "$MEDIA_SENTINEL" > "$SMOKE_DIR/media/public/services/smoke-media-check.txt"
printf '%s' "$NEG_SENTINEL" > "$SMOKE_DIR/media/private/x.txt"

# ── stand env dir: isolated by default, canonical path opt-in ───────────────
# PROD_SMOKE_ENV_DIR (optional): point the render at the CANONICAL server
# path (/opt/memo/env on the imac — the real compose env_file, spec §3.3/§5)
# to exercise the canonical path + the pre-existing-env backup guard there.
# Default: $SMOKE_DIR/env — inside the throwaway stand (user decision
# 2026-12-22: no root dirs on working hosts; see the header).
if [ -n "${PROD_SMOKE_ENV_DIR:-}" ]; then
  ENV_DIR=$PROD_SMOKE_ENV_DIR
else
  ENV_DIR=$SMOKE_DIR/env
fi
ENV_TARGET=$ENV_DIR/production.env
ENV_BACKUP=$ENV_DIR/production.env.pre-smoke.bak # BESIDE the target (SAFETY GUARD in the header)
ENV_MOVED=0    # 1 once THIS run moved the real env into the backup slot
ENV_RENDERED=0 # 1 once THIS run rendered the canonical dummy
ENV_PRIV=''    # '' = current user writes; 'sudo -n' = privileged writes

env_do() { # env_do <cmd...> — run cmd with the resolved env privilege
  if [ -n "$ENV_PRIV" ]; then sudo -n "$@"; else "$@"; fi
}

resolve_env_privilege() {
  mkdir -p "$ENV_DIR" >/dev/null 2>&1 || true # plain attempt (root / writable /opt)
  if [ -d "$ENV_DIR" ] && [ -w "$ENV_DIR" ]; then
    ENV_PRIV=''
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    ENV_PRIV='sudo -n' # imac case (spec §5: one-time sudo mkdir -p /opt/memo/env)
  else
    die 1 "cannot write $ENV_DIR as $(id -un) and passwordless sudo is unavailable — run ONCE:
  sudo mkdir -p $ENV_DIR
then either hand it over (sudo chown \$(id -un) $ENV_DIR) or keep sudo -n passwordless"
  fi
}

env_backup_if_present() { # SAFETY GUARD: never clobber a real canonical file
  # A stale backup BESIDE the target means an earlier run died between its
  # own backup and restore — the real env is sitting in the .bak while the
  # canonical path is missing (or holds leftovers). That state cannot be
  # reconciled automatically: ABORT and let the operator restore by hand.
  # Never overwrite data we cannot account for.
  if [ -f "$ENV_BACKUP" ]; then
    die 1 "env guard: stale backup $ENV_BACKUP — a previous run crashed before restoring it.
Restore it manually (drop the leading sudo when /opt/memo/env is yours):
  sudo mv -f $ENV_BACKUP $ENV_TARGET
then re-run the smoke."
  fi
  if [ -f "$ENV_TARGET" ]; then
    log "env guard: pre-existing $ENV_TARGET — backing up to $ENV_BACKUP (restored at teardown)"
    env_do mv -f -- "$ENV_TARGET" "$ENV_BACKUP" \
      || die 1 "env guard: backing up the pre-existing $ENV_TARGET failed — aborting BEFORE touching it"
    ENV_MOVED=1
    [ -f "$ENV_BACKUP" ] \
      || die 1 "env guard: backup verification failed ($ENV_BACKUP missing after mv)"
  fi
}

render_env() { # render_env <with-secrets:1|0> — dummy env → canonical path
  # Container-internal paths stay verbatim (spec §3.3) so the DATABASE_URL
  # contract is exercised for real: alembic env.py and uvicorn consume the
  # CANONICAL file through the base compose env_file.
  #
  # GH #818: the full run also renders the notification stack config
  # (spec §3.6 payload shape, stand rendering): the two stack flags +
  # the internal-Redis validator flag + REDIS_URL (plaintext redis:// is
  # legal ONLY with NOTIFICATION_REDIS_INTERNAL and credentials — the
  # stand exercises exactly that contract) and the MOCK opt-in
  # (NOTIFICATION_MOCK_ALLOWED + CHANNEL_PRIORITY=mock) — the mock flags
  # are a STAND/STAGE-env-only mechanism (spec §3.4: «флаг рендерится
  # ТОЛЬКО в stage-env и в env смоука»); assert_no_mock_flags_in_prod_
  # compose guards the real prod compose against carrying them. NO
  # TELEGRAM_* lines anywhere — the mock priority + absent transport is
  # the double «no real messages» layer of §3.7. The --no-secrets leg
  # (with_secrets=0) keeps the MINIMAL env on purpose: it tests the
  # SECRET_KEY fail-fast alone on a backend-only stack.
  local with_secrets=$1
  {
    echo 'ENV=production'
    if [ "$with_secrets" = 1 ]; then
      echo "SECRET_KEY=$(rand_hex)"
      echo "OTP_PEPPER=$(rand_hex)"
      echo 'NOTIFICATION_ENABLED=true'
      echo 'DOMAIN_EVENTS_ENABLED=true'
      echo 'NOTIFICATION_REDIS_INTERNAL=true'
      echo "REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379/0"
      echo 'NOTIFICATION_MOCK_ALLOWED=true'
      echo 'NOTIFICATION_CHANNEL_PRIORITY=mock'
    fi
    echo 'DATABASE_URL=sqlite+aiosqlite:////opt/memo/data/memo.db'
    echo 'FILES_DIR=/opt/memo/media'
  } | env_do bash "$RENDER_ENV" --output "$ENV_TARGET" \
    || die 1 "render-env.sh failed for $ENV_TARGET (see its stderr above)"
  ENV_RENDERED=1
  log "env: dummy env rendered (secrets=$with_secrets, notification stack flags + mock opt-in) → $ENV_TARGET"
}

# ── teardown: ALWAYS (trap), zero leftovers (DoD) ───────────────────────────
STACK_UP=0
COMPOSE_TOUCHED=0
# shellcheck disable=SC2317,SC2329  # TEARDOWN runs only via the EXIT trap;
# ^ SC2317 (shellcheck <0.11) / SC2329 (>=0.11: "not invoked") — same nit.
TEARDOWN() {
  local rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ] && [ "$STACK_UP" = 1 ]; then
    compose logs --no-color --tail 100 2>/dev/null || true
  fi
  if [ "$COMPOSE_TOUCHED" = 1 ]; then
    # down even when up never succeeded: `compose run` alone already creates
    # the project network — the leftover sweep below would flag it.
    log 'teardown: compose down -v --remove-orphans'
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  # The conf volumes are created by a plain `docker run` (no compose project
  # label) — `down -v` and the label-filtered sweep below cannot see them;
  # remove explicitly and fail the run if one survives. (REDIS_DATA_VOL is
  # different: it is DECLARED in the override with a fixed name, so down -v
  # removes it with the project-labelled sweep as the safety net.)
  local conf_vol
  for conf_vol in "$NGINX_CONF_VOL" "$REDIS_CONF_VOL"; do
    if docker volume inspect "$conf_vol" >/dev/null 2>&1; then
      if docker volume rm "$conf_vol" >/dev/null 2>&1; then
        log "teardown: conf volume $conf_vol removed"
      else
        printf 'prod-smoke: ERROR: conf volume %s survived teardown\n' "$conf_vol" >&2
        if [ "$rc" -eq 0 ]; then rc=8; fi
      fi
    fi
  done
  # Canonical env: restore the pre-existing file (SAFETY GUARD above) or
  # remove the dummy this run rendered (machine left as found; best effort
  # by design). The backup lives BESIDE the target
  # (/opt/memo/env/production.env.pre-smoke.bak), never in the temp dir.
  if [ "$ENV_MOVED" = 1 ] && [ -f "$ENV_BACKUP" ]; then
    if env_do mv -f -- "$ENV_BACKUP" "$ENV_TARGET"; then
      log "env guard: pre-existing $ENV_TARGET restored (mv — byte-exact, mode preserved)"
    else
      printf 'prod-smoke: ERROR: could not restore the pre-existing %s from %s\n' \
        "$ENV_TARGET" "$ENV_BACKUP" >&2
      if [ "$rc" -eq 0 ]; then rc=8; fi
    fi
  elif [ "$ENV_RENDERED" = 1 ] && [ -f "$ENV_TARGET" ]; then
    if env_do rm -f -- "$ENV_TARGET"; then
      log "env: canonical dummy $ENV_TARGET removed — machine left as found"
    else
      printf 'prod-smoke: WARNING: could not remove the canonical dummy %s — remove it manually\n' \
        "$ENV_TARGET" >&2
    fi
  fi
  if [ "$SMOKE_DIR_CREATED" = 1 ]; then rm -rf "$SMOKE_DIR"; fi
  # Leftover sweep — the DoD is "teardown leaves no containers/volumes".
  local left='' kind
  for kind in 'ps -aq' 'volume ls -q' 'network ls -q'; do
    # shellcheck disable=SC2086  # intentional: docker subcommand + flags
    left=$(docker $kind --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null || true)
    if [ -n "$left" ]; then
      printf 'prod-smoke: ERROR: teardown left artifacts (%s): %s\n' "$kind" "$left" >&2
      if [ "$rc" -eq 0 ]; then rc=8; fi
    fi
  done
  exit "$rc"
}
trap TEARDOWN EXIT

if [ "$MODE" != config_check ]; then
  resolve_env_privilege
fi

# Smoke conf target: a named volume mounted ro at /etc/nginx/conf.d,
# populated daemon-side from stdin (header: no file-sharing assumption);
# NGINX_CONF_VOL is pinned in the constants block at the top (teardown
# determinism).

populate_nginx_conf() { # pipe deploy/nginx.smoke.conf into the conf volume
  log "nginx smoke conf: populating volume $NGINX_CONF_VOL (stdin → /default.conf)"
  docker run --rm -i -v "$NGINX_CONF_VOL":/c "memo-edge:${TAG}" \
    sh -c 'cat > /c/default.conf' < "$SMOKE_CONF_SRC" \
    || die 3 "populating $NGINX_CONF_VOL with $SMOKE_CONF_SRC failed"
}

# The stand redis.conf (GH #818, spec §3.2 shape): requirepass (the SAME
# REDIS_PASSWORD as REDIS_URL — hex, safe unquoted in redis.conf) +
# appendonly everysec (AOF on the named REDIS_DATA_VOL) + dir /data. Piped
# daemon-side into the volume (the nginx-conf mechanics: identical behavior
# on native, Docker Desktop and VM daemons). The file never exists on the
# host — nothing host-side to leak or clean.
populate_redis_conf() {
  log "redis smoke conf: populating volume $REDIS_CONF_VOL (stdin → /redis.conf)"
  docker run --rm -i -v "$REDIS_CONF_VOL":/c "memo-edge:${TAG}" \
    sh -c 'cat > /c/redis.conf' <<CONF \
    || die 3 "populating $REDIS_CONF_VOL with the rendered redis.conf failed"
requirepass ${REDIS_PASSWORD}
appendonly yes
appendfsync everysec
dir /data
CONF
}

# write_override <tag> [restart-no:1] — local image names (not GHCR), temp
# volume binds, the conf volume and the SINGLE published edge port.
# `!override` REPLACES the base edge lists wholesale (drops certs/acme,
# collapses ports — see the header); backend volumes merge by target path.
# `restart: "no"` only in --no-secrets mode so the fail-fast exit is
# observable as a plain exited(≠0) state instead of a restart-policy loop.
# container_name pins the backend for the docker exec fallback probe.
#
# env_file redirection (round-3, user isolation decision 2026-12-22): every
# base env_file path (the canonical /opt/memo/env/production.env for
# backend/relay/dispatcher/worker) is REPLACED wholesale with
# `env_file: !override [<stand target>]` — the rendered stand dummy. The
# round-1 union-merge bug was an override env_file WITHOUT the tag (compose
# UNIONS the lists — both files merged); with the tag (compose ≥ 2.24,
# preflight-gated like the edge ports) the base list is dropped and exactly
# one file survives: the stand's render. PROD_SMOKE_ENV_DIR=/opt/memo/env
# points the render back at the canonical path (imac knob mode).
#
# GH #818 — the notification services on the stand:
#   trio  : relay/dispatcher/worker get `image: memo-backend:<tag>` — the
#           base image line points at GHCR:<MEMO_IMAGE_TAG>, and a local
#           stand must use the locally built image, never pull (the same
#           override mechanics backend/admin/edge already use).
#   redis : the base env_file (/opt/memo/env/redis.env) and conf bind
#           (/opt/memo/env/redis.conf) are SERVER paths — stripped with
#           `env_file: !override []` and REPLACED by `volumes: !override`:
#           the rendered requirepass conf rides the named REDIS_CONF_VOL
#           (piped daemon-side, populate_redis_conf) and the AOF lives on
#           the named REDIS_DATA_VOL. REDIS_PASSWORD arrives via
#           environment: (compose union of env_file was bypassed — no
#           leak path); the base command stays (path-only argv, §3.2).
#   relay/dispatcher: their /opt/memo/data bind is redirected to the smoke
#           data dir by TARGET-PATH merge (same mechanics as backend) —
#           otherwise the trio would open a daemon-local, backend-invisible
#           SQLite file (silent split-brain). The worker is DB-less (ADR
#           009): nothing but the env_file to override.
write_override() {
  local tag=$1 restart_line=''
  if [ "${2:-}" = 1 ]; then
    restart_line='    restart: "no"
'
  fi
  cat > "$OVERRIDE_FILE" <<YAML
services:
  backend:
    image: memo-backend:${tag}
    container_name: ${BACKEND_CONTAINER}
${restart_line}    env_file: !override
      - ${ENV_TARGET}
    volumes:
      - ${SMOKE_DIR}/data:/opt/memo/data
      - ${SMOKE_DIR}/media:/opt/memo/media
  admin:
    image: memo-admin:${tag}
  edge:
    image: memo-edge:${tag}
    volumes: !override
      - ${SMOKE_DIR}/media/public:/var/www/media-public:ro
      - ${NGINX_CONF_VOL}:/etc/nginx/conf.d:ro
    ports: !override
      - "${EDGE_HOST_PORT}:80"
  redis:
    env_file: !override []
    environment:
      REDIS_PASSWORD: ${REDIS_PASSWORD}
    volumes: !override
      - ${REDIS_CONF_VOL}:/etc/redis:ro
      - ${REDIS_DATA_VOL}:/data
  relay:
    image: memo-backend:${tag}
    env_file: !override
      - ${ENV_TARGET}
    volumes:
      - ${SMOKE_DIR}/data:/opt/memo/data
  dispatcher:
    image: memo-backend:${tag}
    env_file: !override
      - ${ENV_TARGET}
    volumes:
      - ${SMOKE_DIR}/data:/opt/memo/data
  worker:
    image: memo-backend:${tag}
    env_file: !override
      - ${ENV_TARGET}
volumes:
  memo-prod-smoke-nginxconf:
    name: ${NGINX_CONF_VOL}
  memo-prod-smoke-redisconf:
    name: ${REDIS_CONF_VOL}
  memo-prod-smoke-redisdata:
    name: ${REDIS_DATA_VOL}
YAML
}

# ── §3.1 network/port contract — mechanical, BOTH rendered configs ──────────
# Segmentation is the load-bearing compensation for dropping TLS (spec
# §3.1), so it is validated on the RENDERED compose configs (the same merge
# `compose up` would raise), not on raw file text and not by a comment:
#   prod : edge, admin ∉ notify-net; redis/relay/dispatcher/worker ∉ default
#   stage: redis/relay/dispatcher/worker ∉ memo-stage-net (the stage default
#          network's resolved name — prod edge sits there!); stage-admin ∉
#          stage-notify-net
#   both : redis publishes no ports
# Each rule is its own check with its own failure message; every violation
# is reported, then the run exits 1 (preflight-class: the topology itself
# is wrong). The render is made server-path-free by stripping env_file
# (`!override []` — same tag mechanics as the stack override): compose
# refuses to render when /opt/memo/env/* are missing, and env_file content
# cannot affect networks/ports. Server-path preflights for redis.conf /
# redis.env deliberately stay in deploy.sh — the smoke runs locally.

write_env_strip_override() { # write_env_strip_override <file> <svc...>
  local f=$1; shift
  local s
  {
    echo 'services:'
    for s in "$@"; do
      printf '  %s:\n    env_file: !override []\n' "$s"
    done
  } > "$f"
}

write_env_strip_overrides() { # one per stack — services must match that stack
  write_env_strip_override "$CHECK_OVERRIDE_PROD" \
    backend redis relay dispatcher worker
  write_env_strip_override "$CHECK_OVERRIDE_STAGE" \
    stage-backend redis relay dispatcher worker
}

net_contract_render() { # net_contract_render <prod|stage> <out.json>
  local stack=$1 out=$2
  local -a files=()
  case $stack in
    prod)
      files=(-f "$PROD_COMPOSE")
      # Full runs validate the exact config that will be raised (base +
      # smoke override); --config-check runs before any override exists.
      [ -f "$OVERRIDE_FILE" ] && files+=(-f "$OVERRIDE_FILE")
      files+=(-f "$CHECK_OVERRIDE_PROD") ;;
    stage) files=(-f "$STAGE_COMPOSE" -f "$CHECK_OVERRIDE_STAGE") ;;
    *) die 1 "internal: unknown stack '$stack'" ;;
  esac
  "${COMPOSE_CMD[@]}" -p "$PROJECT" "${files[@]}" config --format json > "$out" \
    || die 1 "net contract: cannot render the $stack compose config (compose stderr above)"
}

net_contract_violations() { # net_contract_violations <prod|stage> <rendered.json>
  local stack=$1 json=$2
  local closed_key closed_guard open_key open_guard
  case $stack in
    prod)
      closed_key=notify-net closed_guard='edge admin'
      open_key=default open_guard='redis relay dispatcher worker' ;;
    stage)
      closed_key=stage-notify-net closed_guard='stage-admin'
      open_key=default open_guard='redis relay dispatcher worker' ;;
    *) die 1 "internal: unknown stack '$stack'" ;;
  esac
  python3 - "$stack" "$closed_key" "$closed_guard" "$open_key" "$open_guard" "$json" <<'PY'
import json
import sys

stack, closed_key, closed_guard, open_key, open_guard, path = sys.argv[1:]
closed_guard = closed_guard.split()
open_guard = open_guard.split()
with open(path, encoding="utf-8") as fh:
    cfg = json.load(fh)
services = cfg.get("services") or {}
networks = cfg.get("networks") or {}


def resolved(key):
    # logical compose key -> real network name (top-level `name`):
    # stage `default` resolves to memo-stage-net, the others get the
    # project-prefixed compose name
    return (networks.get(key) or {}).get("name") or key


def member_nets(svc):
    return {resolved(k) for k in (services.get(svc, {}).get("networks") or {})}


closed = resolved(closed_key)
default_net = resolved(open_key)

bad = []
for svc in closed_guard + open_guard + ["redis"]:
    if svc not in services:
        bad.append(f"{stack}: service '{svc}' missing from the rendered compose config")
for svc in closed_guard:
    if closed in member_nets(svc):
        bad.append(
            f"{stack}: service '{svc}' is a member of '{closed}' ({closed_key}) — "
            f"spec §3.1: it must be absent from the closed notification segment"
        )
for svc in open_guard:
    if default_net in member_nets(svc):
        bad.append(
            f"{stack}: service '{svc}' is a member of the default network "
            f"'{default_net}' — spec §3.1: redis/relay/dispatcher/worker live in "
            f"'{closed}' only"
        )
ports = services.get("redis", {}).get("ports") or []
if ports:
    bad.append(
        f"{stack}: redis publishes {len(ports)} host port(s) — spec §3.1: redis "
        f"must not publish any port"
    )
print("\n".join(bad))
PY
}

assert_network_contract() {
  write_env_strip_overrides
  local json_prod=$SMOKE_DIR/rendered-prod.json
  local json_stage=$SMOKE_DIR/rendered-stage.json
  net_contract_render prod "$json_prod"
  net_contract_render stage "$json_stage"
  local violations
  violations=$(
    net_contract_violations prod "$json_prod"
    net_contract_violations stage "$json_stage"
  ) || die 1 "net contract: rendered-config validation failed (python3/json error — see output above)"
  if [ -n "$violations" ]; then
    local line
    while IFS= read -r line; do
      printf 'prod-smoke: ERROR: %s\n' "$line" >&2
    done <<< "$violations"
    die 1 "network/port contract violated (spec §3.1) — fix the compose topology; do not weaken these checks"
  fi
  log 'net contract GREEN on both rendered configs (spec §3.1): prod edge/admin ∉ notify-net; prod redis/trio ∉ default; stage redis/trio ∉ memo-stage-net; stage-admin ∉ stage-notify-net; redis publishes no ports'
}

# ── mode: --config-check (§3.1 contract only — no env, no images, no stack) ─
if [ "$MODE" = config_check ]; then
  assert_network_contract
  log 'config-check GREEN'
  exit 0
fi

# ── HTTP probes: host curl primary, in-network fallback ────────────────────
# HTTP_MODE: auto (try host first) → host | net once decided. All probes go
# THROUGH EDGE (the only published service): host-side URL is the published
# edge port; the in-network fallback execs python3 INSIDE the backend
# container and asks http://edge:80 by compose DNS (edge itself ships only
# busybox wget — no status codes, no python; header comment).
#
# Results land in the PROBE_CODE / PROBE_BODY globals — the callers must NOT
# run these under `$( )`: command substitution is a subshell and would lose
# the HTTP_MODE lock-in (2026-11-22 smoke-debugging lesson).
HTTP_MODE=auto
PROBE_CODE=000
PROBE_BODY=''

net_probe() { # net_probe <code|body> <path>
  local what=$1 path=$2
  docker exec -i "$BACKEND_CONTAINER" python3 - "$what" "http://edge:80${path}" <<'PY' 2>/dev/null || true
import sys
what, url = sys.argv[1], sys.argv[2]
import urllib.error
import urllib.request
try:
    r = urllib.request.urlopen(url, timeout=5)
    body = r.read().decode("utf-8", "replace")
    if what == "code":
        print(r.status)
    else:
        sys.stdout.write(body)
except urllib.error.HTTPError as e:  # 401 etc. still carry a status/body
    body = e.read().decode("utf-8", "replace")
    if what == "code":
        print(e.code)
    else:
        sys.stdout.write(body)
except Exception:
    if what == "code":
        print(000)
PY
}

http_code() { # http_code <path> → sets PROBE_CODE (3-digit | 000)
  local path=$1
  PROBE_CODE=000
  if [ "$HTTP_MODE" != net ] && command -v curl >/dev/null 2>&1; then
    local code
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
      "http://127.0.0.1:${EDGE_HOST_PORT}${path}" 2>/dev/null) || code=000
    if [ -n "$code" ] && [ "$code" != 000 ]; then
      HTTP_MODE=host
      PROBE_CODE=$code
      return 0
    fi
    # Host gave nothing. If host curl EVER answered, stay honest with 000
    # (service booting); otherwise this may be the loopback-unreachable VM
    # case — try the in-network probe below.
    if [ "$HTTP_MODE" = host ]; then return 0; fi
  fi
  local probed
  probed=$(net_probe code "$path")
  if [ -n "$probed" ] && [ "$probed" != 000 ]; then HTTP_MODE=net; fi
  PROBE_CODE=${probed:-000}
}

http_body() { # http_body <path> → sets PROBE_BODY
  local path=$1
  PROBE_BODY=''
  if [ "$HTTP_MODE" != net ] && command -v curl >/dev/null 2>&1; then
    local body
    body=$(curl -s --max-time 5 "http://127.0.0.1:${EDGE_HOST_PORT}${path}" 2>/dev/null) || body=''
    if [ -n "$body" ]; then
      HTTP_MODE=host
      PROBE_BODY=$body
      return 0
    fi
    if [ "$HTTP_MODE" = host ]; then return 0; fi
  fi
  PROBE_BODY=$(net_probe body "$path")
}

wait_http() { # wait_http <path> <label> — 0 on 2xx in time
  local path=$1 label=$2 code=000
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  while (( SECONDS < deadline )); do
    http_code "$path"
    code=$PROBE_CODE
    case $code in
      2*) log "$label ready (HTTP $code via ${HTTP_MODE} path)"; return 0 ;;
    esac
    sleep 2
  done
  printf 'prod-smoke: ERROR: %s never answered 2xx at %s within %ss (last %s)\n' \
    "$label" "$path" "$HEALTH_TIMEOUT" "$code" >&2
  return 1
}

# ── deploy legs (deploy.sh ordering: migrations BEFORE up -d) ───────────────
run_migrations() {
  log 'migrations: compose run --rm -T backend alembic upgrade head'
  COMPOSE_TOUCHED=1
  compose run --rm -T backend alembic upgrade head \
    || die 2 'migrations failed (alembic upgrade head)'
}

stack_up() {
  # Stage-network stand-in (GH #769; CI prod-build precedent): the base
  # compose declares memo-stage-net EXTERNAL — the VPS stage project creates
  # it BEFORE the first prod release that attaches to it (spec §5 runbook
  # order 2→3); a local stand creates the stand-in itself, SAME pinned
  # subnet as docker-compose.stage.yml (prod edge carries the static
  # 172.20.0.10 on it — user-specified IPs need a user-configured subnet).
  # Best-effort: a REAL stage stack's network is reused as-is; if neither
  # existed and the create failed, `compose up` below fails loudly.
  docker network create memo-stage-net --subnet 172.20.0.0/24 --gateway 172.20.0.1 \
    >/dev/null 2>&1 || true
  log 'compose up -d'
  compose up -d || die 3 'compose up -d failed (host port taken? — see SMOKE_EDGE_PORT)'
  STACK_UP=1
}

# Full scenario-3 contract against the running stack, ALL through edge.
assert_http_contract() {
  wait_http /api/v1/health 'edge /api/v1/health (nginx→backend→DB chain)' \
    || die 4 'health wait failed'

  local code body
  http_code /api/v1/my
  code=$PROBE_CODE
  [ "$code" = 401 ] \
    || die 4 "anonymous GET /api/v1/my through edge: want 401, got $code (auth must refuse anonymous API reads)"
  log 'anonymous API read refused through edge: GET /api/v1/my → 401'

  wait_http / 'edge / (static SPA)' || die 4 'static SPA wait failed'

  wait_http /admin 'edge /admin (admin shell)' || die 4 'admin shell wait failed'
  http_body /admin
  body=$PROBE_BODY
  printf '%s' "$body" | grep -qiE '<!doctype html|<html' \
    || die 4 '/admin answered 2xx but the body has no HTML shell marker'
  log 'admin shell served through edge (HTML shell; data stays behind the 401)'

  # GH #808 PWA: the manifest route must answer through edge, and the admin
  # shell must LINK it with the baked basePath prefix (metadata.manifest =
  # "${NEXT_PUBLIC_BASE_PATH ?? ''}/manifest.webmanifest"; Next 14 does not
  # prefix the auto-link, hence the explicit metadata — vercel/next.js#56687).
  http_code /admin/manifest.webmanifest
  code=$PROBE_CODE
  [ "$code" = 200 ] \
    || die 4 "GET /admin/manifest.webmanifest: want 200, got $code (PWA manifest route broken)"
  printf '%s' "$body" | grep -qF '<link rel="manifest" href="/admin/manifest.webmanifest"' \
    || die 4 '/admin HTML does not link the manifest with the /admin prefix (<link rel="manifest" href="/admin/manifest.webmanifest") — PWA install would 404'
  log 'PWA manifest through edge: /admin/manifest.webmanifest → 200, admin shell links it with the /admin prefix'

  # /images/public/ alias (rev.6): the public subtree of the single media
  # volume, byte-exact through the edge ro-mount.
  http_code /images/public/services/smoke-media-check.txt
  code=$PROBE_CODE
  [ "$code" = 200 ] \
    || die 4 "GET /images/public/services/smoke-media-check.txt: want 200, got $code (edge media alias broken)"
  http_body /images/public/services/smoke-media-check.txt
  body=$PROBE_BODY
  [ "$body" = "$MEDIA_SENTINEL" ] \
    || die 4 "media alias served wrong bytes (want the planted sentinel, got ${#body} chars) — volume/mount mismatch"
  log 'media alias byte-exact: /images/public/services/smoke-media-check.txt → sentinel served'

  # Negative (rev.6 privacy boundary): the sentinel planted on the media
  # ROOT — backend-writable, NOT inside the edge ro-mount — must never come
  # back. A 404 is fine, and so is the SPA fallback (try_files serves the
  # shell with 200): the assert is on the BYTES, not the status — edge
  # physically cannot reach non-public media.
  http_code /images/private/x.txt
  code=$PROBE_CODE
  http_body /images/private/x.txt
  body=$PROBE_BODY
  if [ "$code" = 200 ] && [ "$body" = "$NEG_SENTINEL" ]; then
    die 4 'PRIVACY BOUNDARY BROKEN: /images/private/x.txt served the sentinel planted OUTSIDE the public subtree (edge mount must be public-only)'
  fi
  log "negative media check: /images/private/x.txt → HTTP $code, non-public sentinel NOT served (404/SPA fallback — bytes cannot leak)"
}

# Volume asserts exec INSIDE the running backend (header: storage-agnostic —
# no host-file-sharing assumption). memo.db lives at the env-contract path
# /opt/memo/data/memo.db by construction.
backend_ls_data() { # prints the data-volume listing
  docker exec "$BACKEND_CONTAINER" ls /opt/memo/data 2>/dev/null || true
}

ensure_media_fixtures() { # sentinels reachable on the media volume in-container
  # Host-primary / in-container-fallback (round-1 probe pattern, header):
  # on shared daemons the host-planted files are already there; on unshared
  # VM daemons the backend container sees empty daemon-local dirs — plant
  # the same bytes through docker exec (uid 0: docker-created dirs are
  # root-owned; the app itself never writes these fixture paths).
  local visible
  visible=$(docker exec "$BACKEND_CONTAINER" cat /opt/memo/media/public/services/smoke-media-check.txt 2>/dev/null || true)
  if [ "$visible" = "$MEDIA_SENTINEL" ]; then
    log 'media fixtures: host-planted sentinel visible in-container (shared daemon)'
    return 0
  fi
  log 'media fixtures: host-planted sentinel NOT visible (unshared daemon) — planting via docker exec'
  docker exec -u 0 "$BACKEND_CONTAINER" sh -c \
    "mkdir -p /opt/memo/media/public/services /opt/memo/media/private \
 && printf '%s' '$MEDIA_SENTINEL' > /opt/memo/media/public/services/smoke-media-check.txt \
 && printf '%s' '$NEG_SENTINEL' > /opt/memo/media/private/x.txt" \
    || die 4 'planting media fixtures inside the backend container failed'
}

assert_wal() { # Task-1 criterion: WAL pragmas live → -wal/-shm exist on the volume
  local listing f
  listing=$(backend_ls_data)
  for f in memo.db-wal memo.db-shm; do
    printf '%s\n' "$listing" | grep -qx "$f" \
      || die 4 "WAL file missing on the data volume: /opt/memo/data/$f (Task 1 WAL pragmas not in effect; volume has: $(printf '%s' "$listing" | tr '\n' ' '))"
  done
  log "WAL present on the data volume (memo.db-wal + memo.db-shm): $(printf '%s' "$listing" | tr '\n' ' ')"
}

memo_db_inode() { # prints memo.db's inode (GNU stat inside the container)
  docker exec "$BACKEND_CONTAINER" stat -c '%i' /opt/memo/data/memo.db 2>/dev/null || true
}

# ── GH #818: notification scenarios 1+2+4 on the stand (spec §4.1–4.4) ───────
# Scenario 1 — «первый деплой не меняет поведение прода»: the FULL stack
# (edge, backend, admin, redis, relay/dispatcher/worker) healthy, the crane
# PAUSED by default, the journal silent. Scenario 2 — «включение тумблером»:
# admin API PATCH cycles drive the worker LIVE; an event created through the
# REAL producer path (authenticated POST /records) flows relay → dispatcher →
# worker → the mock channel → a state=sent delivery in the journal; on pause
# events accumulate (queue_length) without a single delivery; un-pausing
# fires the accumulated tail (the §3.5 burst, light version). Scenario 4 —
# «стоп-кран глушит отправку без потери событий»: the queue-clear endpoint
# refuses without the pause (409 «сначала поставьте паузу»), on pause it
# closes every accumulated chain with outcome not_sent + the reason
# «очищено оператором» in the journal, and un-pausing delivers ONLY new
# events — the cleared tail never comes back. The mock opt-in
# is a stand-env mechanism (§3.4) — TELEGRAM_* never exist here.
#
# Admin auth: the script has no prior admin mechanic; the backend's admin-API
# convention is POST /api/v1/auth/login (phone+password) issuing the
# memo_staff_session HttpOnly cookie (auth router) — the stand plants the
# account via docker exec (seed.py SKIPS staff users in production ENV, and
# the smoke DB is fresh) and replays the cookie verbatim on every admin call.

json_get() { # json_get <json-string> <dotted.path> — prints the value ('' on any miss)
  python3 - "$1" "$2" <<'PY'
import json
import sys

try:
    value = json.loads(sys.argv[1])
    for part in sys.argv[2].split("."):
        value = value[part]
    print(str(value).lower() if isinstance(value, bool) else value)
except Exception:
    print("")
PY
}

_parse_probe_out() { # _parse_probe_out <raw> — PROBE_CODE/PROBE_HEADERS/PROBE_BODY
  # Splits the `curl -i`-shaped response (status line + headers + blank
  # line + body). Empty raw → the 000/nothing shape (probe never answered).
  local raw=$1 line blank=0
  PROBE_HEADERS=''
  PROBE_BODY=''
  PROBE_CODE=000
  while IFS= read -r line || [ -n "$line" ]; do
    if [ "$blank" = 0 ]; then
      if [ -z "$line" ] || [ "$line" = $'\r' ]; then
        blank=1
      elif [ -z "$PROBE_HEADERS" ]; then
        PROBE_HEADERS=$line
      else
        PROBE_HEADERS=$PROBE_HEADERS$'\n'$line
      fi
    elif [ -z "$PROBE_BODY" ]; then
      PROBE_BODY=$line
    else
      PROBE_BODY=$PROBE_BODY$'\n'$line
    fi
  # process substitution, not an unquoted heredoc: the response body must
  # never be re-expanded (no `$( )`/backtick execution from API bytes).
  done < <(printf '%s\n' "$raw")
  PROBE_CODE=$(printf '%s' "$PROBE_HEADERS" | head -n 1 \
    | sed -n 's|^HTTP/[^ ]* \([0-9][0-9][0-9]\).*|\1|p')
  : "${PROBE_CODE:=000}"
}

# api_request METHOD PATH [JSON-BODY] [COOKIE-VALUE] — PROBE_CODE/PROBE_BODY/
# PROBE_HEADERS. The host-primary / in-network-fallback and HTTP_MODE lock-in
# of http_code/http_body above (callers must NOT wrap it in $( ): command
# substitution is a subshell and would lose the lock-in). The net leg execs
# python3 INSIDE the backend container (net_probe precedent) and emits the
# SAME status-line + headers + blank + body shape `curl -i` produces, so one
# parser serves both paths.
api_request() {
  local method=$1 path=$2 body=${3:-} cookie=${4:-} out
  if [ "$HTTP_MODE" != net ] && command -v curl >/dev/null 2>&1; then
    local -a curl_args=(-s -i -X "$method" --max-time 10 -H 'Content-Type: application/json')
    [ -n "$cookie" ] && curl_args+=(-H "Cookie: $cookie")
    [ -n "$body" ] && curl_args+=(--data "$body")
    out=$(curl "${curl_args[@]}" "http://127.0.0.1:${EDGE_HOST_PORT}${path}" 2>/dev/null) || out=''
    if [ -n "$out" ]; then
      HTTP_MODE=host
      _parse_probe_out "$out"
      return 0
    fi
    if [ "$HTTP_MODE" = host ]; then
      _parse_probe_out ''
      return 0
    fi
  fi
  out=$(docker exec -i "$BACKEND_CONTAINER" python3 - "$method" "http://edge:80${path}" "$body" "$cookie" <<'PY' 2>/dev/null || true
import sys
import urllib.error
import urllib.request

method, url, body, cookie = sys.argv[1:5]
request = urllib.request.Request(
    url, method=method, data=body.encode() if body else None
)
request.add_header("Content-Type", "application/json")
if cookie:
    request.add_header("Cookie", cookie)
try:
    resp = urllib.request.urlopen(request, timeout=10)
except urllib.error.HTTPError as exc:  # 4xx/5xx still carry status + body
    resp = exc
print(f"HTTP/1.1 {resp.status} (in-network)")
for key, value in resp.headers.items():
    print(f"{key}: {value}")
print()
sys.stdout.write(resp.read().decode("utf-8", "replace"))
PY
)
  [ -n "$out" ] && HTTP_MODE=net
  _parse_probe_out "$out"
}

assert_no_mock_flags_in_prod_compose() {
  # The mock opt-in is a STAND/STAGE-env mechanism (spec §3.4/§3.7): the
  # real prod compose must never carry it (nor any Telegram wiring) — the
  # stand env never leaks into the deploy payload. Raw-text grep on the
  # compose file: the contract is «these strings do not appear here»,
  # render-independent. The stage compose legitimately carries them (§3.7)
  # and is deliberately NOT checked.
  local hits
  hits=$(grep -n 'NOTIFICATION_MOCK_ALLOWED\|NOTIFICATION_CHANNEL_PRIORITY\|TELEGRAM_' \
    "$PROD_COMPOSE" 2>/dev/null || true)
  [ -z "$hits" ] \
    || die 1 "prod compose carries mock/Telegram flags — NOTIFICATION_MOCK_ALLOWED /
NOTIFICATION_CHANNEL_PRIORITY=mock / TELEGRAM_* are stand-env and stage-env ONLY (spec §3.4/§3.6/§3.7); hits:
$hits"
  log 'prod compose carries no mock/Telegram flags (stand-env-only contract, spec §3.4)'
}

svc_healthy() { # svc_healthy <service> — container exists, compose health green
  # deploy.sh's wait mechanics (compose ps -q + docker inspect — no
  # `compose ps` table/JSON parsing, stable across CLI variants).
  local id
  id=$(compose ps -q "$1" 2>/dev/null) || return 1
  [ -n "$id" ] || return 1
  [ "$(docker inspect --format '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy ]
}

assert_subsystem_health() {
  # Scenario 1's «все сервисы здоровы» for the notification half: the redis
  # healthcheck proves liveness + enforced AUTH (by output), the trio's run
  # `python -m src.util.healthcheck <name>` (heartbeat freshness) in-
  # container. Edge/backend/admin health is the existing edge chain asserts.
  log 'waiting for notification subsystem health (redis, relay, dispatcher, worker)'
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) svc
  while (( SECONDS < deadline )); do
    if svc_healthy redis && svc_healthy relay && svc_healthy dispatcher && svc_healthy worker; then
      log 'notification subsystem healthy: redis, relay, dispatcher, worker (compose healthchecks green)'
      return 0
    fi
    sleep 2
  done
  for svc in redis relay dispatcher worker; do
    svc_healthy "$svc" \
      || printf 'prod-smoke: ERROR: subsystem service not healthy: %s\n' "$svc" >&2
  done
  die 4 'subsystem health timeout: redis/relay/dispatcher/worker never turned healthy in time — inspect: compose ps + compose logs redis|relay|dispatcher|worker (runbook: docs/ops/notifications-runbook.md)'
}

seed_admin_user() {
  log 'stand admin: planting via docker exec (seed.py skips staff users in production ENV; dummy credentials — the seed.py dev-admin convention)'
  docker exec -i "$BACKEND_CONTAINER" python3 - >/dev/null <<'PY' \
    || die 4 'stand admin planting failed (docker exec python3)'
import asyncio

from sqlalchemy import select

from src.auth.passwords import hash_password
from src.db import db_manager
from src.models.user import User

PHONE = "+79990000001"
PASSWORD = "admin12345"


async def main() -> None:
    async with db_manager.async_session() as session:
        row = (
            (await session.execute(select(User).where(User.phone == PHONE)))
            .scalar_one_or_none()
        )
        if row is None:
            row = User(
                phone=PHONE,
                password_hash=hash_password(PASSWORD),
                role="admin",
                phone_is_confirmed=True,
                email_is_confirmed=True,
            )
            session.add(row)
        else:
            row.role = "admin"
            row.password_hash = hash_password(PASSWORD)
            row.is_active = True
        await session.commit()


asyncio.run(main())
PY
}

ADMIN_TOKEN=''
admin_login() {
  api_request POST /api/v1/auth/login \
    "{\"phone\":\"${SMOKE_ADMIN_PHONE}\",\"password\":\"${SMOKE_ADMIN_PASSWORD}\"}" ''
  [ "$PROBE_CODE" = 200 ] \
    || die 4 "admin login through edge failed: want 200, got $PROBE_CODE (POST /api/v1/auth/login with the seeded account)"
  ADMIN_TOKEN=$(printf '%s' "$PROBE_HEADERS" \
    | sed -n 's/^[Ss]et-[Cc]ookie: memo_staff_session=\([^;]*\).*/\1/p' | head -n 1)
  [ -n "$ADMIN_TOKEN" ] \
    || die 4 'admin login answered 200 without a memo_staff_session Set-Cookie header'
  log 'admin session opened through edge (POST /api/v1/auth/login → memo_staff_session cookie)'
}

settings_value() { # settings_value <field> — GET settings through edge → field value
  api_request GET /api/v1/notifications/settings '' "memo_staff_session=${ADMIN_TOKEN}"
  [ "$PROBE_CODE" = 200 ] \
    || die 4 "GET /api/v1/notifications/settings through edge: want 200, got $PROBE_CODE"
  json_get "$PROBE_BODY" "$1"
}

deliveries_total() { # deliveries_total <state-or-''> — journal root count (dies on non-200)
  local state=${1:-}
  if [ -n "$state" ]; then
    api_request GET "/api/v1/notifications/deliveries?state=${state}&per_page=1" '' "memo_staff_session=${ADMIN_TOKEN}"
  else
    api_request GET /api/v1/notifications/deliveries '' "memo_staff_session=${ADMIN_TOKEN}"
  fi
  [ "$PROBE_CODE" = 200 ] \
    || die 4 "GET /api/v1/notifications/deliveries through edge: want 200, got $PROBE_CODE"
  json_get "$PROBE_BODY" total
}

notifications_set_paused() { # notifications_set_paused <true|false> — the stop-crane PATCH
  local want=$1 got
  api_request PATCH /api/v1/notifications/settings \
    "{\"sending_paused\":${want}}" "memo_staff_session=${ADMIN_TOKEN}"
  [ "$PROBE_CODE" = 200 ] \
    || die 4 "PATCH /api/v1/notifications/settings {sending_paused:${want}}: want 200, got $PROBE_CODE"
  got=$(json_get "$PROBE_BODY" sending_paused)
  [ "$got" = "$want" ] \
    || die 4 "PATCH /api/v1/notifications/settings answered sending_paused='${got}', want '${want}' (the answer must carry the WRITE RESULT, spec §3.5)"
  log "stop-crane: PATCH sending_paused=${want} accepted (queue_length=$(json_get "$PROBE_BODY" queue_length))"
}

wait_until() { # wait_until <label> <probe-fn...> — retry until the probe succeeds (60s)
  local label=$1
  shift
  local deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  printf 'prod-smoke: ERROR: %s — condition never met within 60s\n' "$label" >&2
  return 1
}

sent_total_at_least() { [ "$(deliveries_total sent)" -ge "$1" ]; }
queue_length_at_least() { [ "$(settings_value queue_length)" -ge "$1" ]; }

notifications_clear_queue() { # notifications_clear_queue <want-code> — POST queue/clear
  # The §3.5 operator endpoint (admin-only): on pause it answers
  # {cleared: N}, without the pause the API maps the domain error to
  # 409 «сначала поставьте паузу». The caller asserts the body shape.
  api_request POST /api/v1/notifications/queue/clear '' \
    "memo_staff_session=${ADMIN_TOKEN}"
  [ "$PROBE_CODE" = "$1" ] \
    || die 4 "POST /api/v1/notifications/queue/clear: want $1, got $PROBE_CODE"
}

assert_cleared_journal_visible() { # every not_sent root carries the operator reason
  api_request GET '/api/v1/notifications/deliveries?state=not_sent&per_page=50' '' \
    "memo_staff_session=${ADMIN_TOKEN}"
  [ "$PROBE_CODE" = 200 ] \
    || die 4 "GET /api/v1/notifications/deliveries?state=not_sent: want 200, got $PROBE_CODE"
  python3 - "$PROBE_BODY" <<'PY' \
    || die 4 'scenario 4: cleared chains not visible in the journal as not_sent «очищено оператором»'
import json
import sys

try:
    payload = json.loads(sys.argv[1])
    total = payload["total"]
    items = payload["items"]
except Exception:
    sys.exit("unparseable deliveries payload")
if total < 2:
    sys.exit(f"journal shows {total} not_sent root(s), want >= 2")
for item in items:
    if item.get("last_error") != "очищено оператором":
        sys.exit(
            f"not_sent root {item.get('id')} carries last_error="
            f"{item.get('last_error')!r}, want 'очищено оператором'"
        )
PY
}

FIXTURE_ACTIVITY_ID=''
seed_notification_fixture() {
  # Reference data of one booking (specialty → service, location, staff card
  # + master extension, a FUTURE activity — the fan-out's past_event
  # predicate reads the snapshot's start). docker exec = the storage-
  # agnostic seam; a fresh smoke volume starts empty, no idempotency needed.
  # The staff card has NO linked user account → the fan-out's master task
  # skips (no_recipient) — the CLIENT task is the delivery under test.
  log 'notification fixture: planting specialty/location/service/staff/master + a future activity via docker exec'
  FIXTURE_ACTIVITY_ID=$(docker exec -i "$BACKEND_CONTAINER" python3 - <<'PY'
import asyncio
import uuid
from datetime import timedelta

from src.db import db_manager
from src.models.activity import Activity
from src.models.location import Location
from src.models.master import Master
from src.models.service import Service
from src.models.specialty import Specialty
from src.models.staff import Staff
from src.util.business_time import business_now

# Explicit ids: the ORM PK default fires at INSERT time, but the FK
# references below are built from .id BEFORE any flush — construction-time
# ids keep every FK non-NULL in one add_all.
NEW_ID = lambda: str(uuid.uuid4())  # noqa: E731


async def main() -> str:
    async with db_manager.async_session() as session:
        specialty = Specialty(id=NEW_ID(), title="smoke-specialty")
        location = Location(id=NEW_ID(), title="smoke-location", capacity=5)
        service = Service(
            id=NEW_ID(),
            title="smoke-service",
            description="smoke",
            image_url="",
            specialty_id=specialty.id,
            min_age=0,
            duration=60,
            record_info="",
        )
        staff = Staff(
            id=NEW_ID(), first_name="Smoke", last_name="Master", sort_order=0
        )
        master = Master(staff_id=staff.id, color="#000000", is_active=True)
        # future start in BUSINESS time (the past_event predicate's scale)
        start = business_now() + timedelta(hours=2)
        activity = Activity(
            master_id=staff.id,
            service_id=service.id,
            location_id=location.id,
            start=start,
            duration=60,
            capacity=5,
        )
        # Flush the parents BEFORE the activity insert: the objects carry no
        # relationships, so the unit of work's mapper ordering is not
        # guaranteed — an immediate SQLite FK check needs the parent rows
        # physically present in the transaction first.
        session.add_all([specialty, location, service, staff, master])
        await session.flush()
        session.add(activity)
        await session.commit()
        return activity.id


print(asyncio.run(main()))
PY
) || die 4 'notification fixture planting failed (docker exec python3)'
  case $FIXTURE_ACTIVITY_ID in
    '' | *[!0-9a-fA-F-]*) \
      die 4 "notification fixture returned no activity id: '${FIXTURE_ACTIVITY_ID}'" ;;
  esac
}

seed_record_event() { # seed_record_event — POST /records as admin → the new_record event
  # The REAL producer path: an authenticated create (require_session stages
  # the audit actor → records.notify=true is honored) marks the new_record
  # domain event in the SAME commit (usecases/records.py) — exactly what a
  # production booking produces; no journal-row handcrafting.
  api_request POST /api/v1/records \
    "{\"activity_id\":\"${FIXTURE_ACTIVITY_ID}\",\"phone\":\"${SMOKE_CLIENT_PHONE}\",\"notify\":true,\"visits\":[{\"price\":1000}]}" \
    "memo_staff_session=${ADMIN_TOKEN}"
  [ "$PROBE_CODE" = 201 ] \
    || die 4 "POST /api/v1/records through edge: want 201, got $PROBE_CODE (the stand seeds events through the REAL producer path)"
  log 'record created through the API as admin (notify=true) — new_record domain event committed'
}

assert_crane_default_paused() { # scenario 1 §4.1: paused crane + journal silence
  local paused queue total
  paused=$(settings_value sending_paused)
  queue=$(settings_value queue_length)
  total=$(deliveries_total '')
  [ "$paused" = true ] \
    || die 4 "scenario 1: the crane is NOT paused by default — settings.sending_paused='${paused}' (the migration must seed the singleton true, spec §3.5)"
  [ "$queue" = 0 ] \
    || die 4 "scenario 1: queue not empty on a fresh stand — settings.queue_length='${queue}'"
  [ "$total" = 0 ] \
    || die 4 "scenario 1: journal NOT silent — ${total} delivery root(s) recorded on a fresh stack (want 0)"
  log 'scenario 1 GREEN: full stack healthy (edge→backend→DB chain, admin shell, redis+trio healthchecks), crane PAUSED by default (sending_paused=true, queue 0), journal silent (0 deliveries)'
}

run_notification_scenarios() { # default mode only — scenarios 1+2+4 in one stand pass
  seed_admin_user
  admin_login
  assert_crane_default_paused

  # ── scenario 2 (§4.2): enable the crane on the mock channel ──────────────
  seed_notification_fixture
  notifications_set_paused false
  seed_record_event
  wait_until 'delivery of record #1 (relay→dispatcher→worker→mock)' \
    sent_total_at_least 1 \
    || die 4 'scenario 2: the record event never produced a state=sent delivery (relay→dispatcher→worker→mock chain broken)'
  log 'scenario 2: un-paused event delivered end-to-end (journal state=sent, mock channel — no Telegram transport on the stand)'

  # The worker reads the pause state LIVE (the Redis mirror, written by the
  # dispatcher every cycle from DB truth): the PATCH cycles below need no
  # restart — that IS the §3.5 contract under test here.
  notifications_set_paused true
  seed_record_event
  wait_until 'queue accumulation while paused' queue_length_at_least 1 \
    || die 4 'scenario 2: the paused-phase event never accumulated (settings.queue_length stayed 0)'
  sleep 10 # ≫ 2–3 poll cycles (1 s): a delivery would have landed by now
  [ "$(deliveries_total sent)" = 1 ] \
    || die 4 "scenario 2: the worker DELIVERED while paused (state=sent total: $(deliveries_total sent), want 1) — the pause gate/mirror is broken"
  log 'scenario 2: paused phase silent — event accumulated (queue_length ≥ 1), no new deliveries'

  notifications_set_paused false
  wait_until 'burst tail delivery' sent_total_at_least 2 \
    || die 4 'scenario 2: un-pausing did NOT drain the accumulated tail (state=sent never reached 2) — the §3.5 burst is broken'
  log 'scenario 2 GREEN: PATCH cycles drive the worker live — pause accumulates, un-pause fires the tail'
  notifications_set_paused true # leave the stand in the safe first-deploy state

  # ── scenario 4 (§4.4): stop-crane clear — no silent loss ─────────────────
  # Inherits scenario 2's end state: crane paused, journal = 2 sent
  # deliveries, and the stream still holds their 2 records as ACKED
  # history — a delivery XACKs but does NOT XDEL, and queue_length is
  # the stream XLEN (§3.5: the operator button's N counts the same
  # unit). Acked records are never re-delivered (XREADGROUP `>` serves
  # only new entries; the reclaim touches claimed-but-unacked ones),
  # so the temporary open-crane window of the 409 probe below cannot
  # deliver anything — proving the guard before the accumulation risks
  # no tail (un-pausing with QUEUED records would race the worker).
  xlen_base=$(settings_value queue_length)
  notifications_set_paused true # scenario-4 baseline: the crane closed
  notifications_set_paused false
  notifications_clear_queue 409
  printf '%s' "$PROBE_BODY" | grep -qF 'сначала поставьте паузу' \
    || die 4 "scenario 4: queue/clear without pause answered 409 without the guard message «сначала поставьте паузу» (body: ${PROBE_BODY})"
  log 'scenario 4: the clear is refused while the crane is open (409 «сначала поставьте паузу»)'
  notifications_set_paused true

  # Accumulate two fresh events on the pause: the queue grows, the journal
  # stays terminal-silent (no new sent, no not_sent closes).
  accumulate=2
  seed_record_event
  seed_record_event
  wait_until 'scenario 4: two events accumulate on the pause' \
    queue_length_at_least $((xlen_base + accumulate)) \
    || die 4 "scenario 4: the paused-phase events never accumulated (settings.queue_length stayed < $((xlen_base + accumulate)))"
  not_sent_before=$(deliveries_total not_sent)
  sent_frozen=$(deliveries_total sent)
  sleep 10 # ≫ 2–3 poll cycles (1 s): terminal closes would have landed by now
  [ "$(deliveries_total not_sent)" = "$not_sent_before" ] \
    || die 4 "scenario 4: chains CLOSED during the pause (not_sent went ${not_sent_before} → $(deliveries_total not_sent))"
  [ "$(deliveries_total sent)" = "$sent_frozen" ] \
    || die 4 "scenario 4: the worker DELIVERED during the pause (sent went ${sent_frozen} → $(deliveries_total sent))"
  log "scenario 4: accumulated on pause — queue_length ≥ $((xlen_base + accumulate)), journal terminal-silent (sent ${sent_frozen}, not_sent ${not_sent_before})"

  # Clear on pause (§3.5): the snapshot spans the WHOLE stream — the queued
  # records close their chains with outcome not_sent + the reason
  # «очищено оператором», the acked history records delete WITHOUT closing
  # (first-sent-wins keeps their sent outcome). Nothing disappears silently.
  xlen_before_clear=$(settings_value queue_length)
  notifications_clear_queue 200
  cleared=$(json_get "$PROBE_BODY" cleared)
  case $cleared in
    '' | *[!0-9]*) \
      die 4 "scenario 4: queue/clear answered without a numeric 'cleared': '${cleared}'" ;;
  esac
  [ "$cleared" -ge "$accumulate" ] \
    || die 4 "scenario 4: queue/clear cleared ${cleared} record(s), want ≥ ${accumulate} (the accumulated tail)"
  [ "$cleared" = "$xlen_before_clear" ] \
    || die 4 "scenario 4: cleared ${cleared} record(s) but the stream held ${xlen_before_clear} — the clear must delete its whole snapshot"
  [ "$(settings_value queue_length)" = 0 ] \
    || die 4 "scenario 4: queue_length did not drop to 0 after the clear ($(settings_value queue_length))"
  not_sent_after=$(deliveries_total not_sent)
  [ "$not_sent_after" = "$((not_sent_before + accumulate))" ] \
    || die 4 "scenario 4: journal not_sent went ${not_sent_before} → ${not_sent_after}, want +${accumulate} — every cleared QUEUED chain must close with outcome not_sent (the delivered history stays sent)"
  assert_cleared_journal_visible
  log "scenario 4: cleared ${cleared} stream record(s) on pause — queued ones closed not_sent «очищено оператором», queue_length 0"

  # Un-pause: the cleared tail must stay closed; ONLY new events deliver.
  notifications_set_paused false
  sleep 10 # ≫ 2–3 poll cycles (1 s): a cleared-tail delivery would have landed by now
  [ "$(deliveries_total sent)" = "$sent_frozen" ] \
    || die 4 "scenario 4: the cleared tail DELIVERED on un-pause (sent went ${sent_frozen} → $(deliveries_total sent)) — cleared records must never come back"
  [ "$(deliveries_total not_sent)" = "$not_sent_after" ] \
    || die 4 "scenario 4: the not_sent count changed on un-pause (${not_sent_after} → $(deliveries_total not_sent))"
  seed_record_event
  wait_until 'scenario 4: the post-clear new event delivers' \
    sent_total_at_least $((sent_frozen + 1)) \
    || die 4 'scenario 4: the post-clear new event never delivered (sent never grew past the frozen count)'
  [ "$(deliveries_total not_sent)" = "$not_sent_after" ] \
    || die 4 "scenario 4: the new delivery disturbed the cleared closes (not_sent → $(deliveries_total not_sent))"
  log "scenario 4: un-pause delivered ONLY the new event (sent ${sent_frozen} → $((sent_frozen + 1)), the cleared tail stayed closed)"
  notifications_set_paused true # leave the stand in the safe first-deploy state
  log 'scenario 4 GREEN: pause accumulates → 409 without pause → clear closes not_sent «очищено оператором» → only new events deliver'
}


# ── mode: default (spec §7 scenario 3) + rollback leg (scenario 2) ─────────
log "mode=$MODE tag=$TAG prev=$PREV_TAG edge-port=$EDGE_HOST_PORT root=$SMOKE_DIR env=$ENV_TARGET"
env_backup_if_present

if [ "$MODE" != no_secrets ]; then
  # Contract check FIRST (fail fast on a broken topology before any
  # privileged/host work): needs only the override file + compose render.
  write_override "$TAG"
  assert_network_contract
  assert_no_mock_flags_in_prod_compose
  render_env 1
  populate_nginx_conf
  populate_redis_conf
  run_migrations
  stack_up
  ensure_media_fixtures
  assert_subsystem_health
  assert_http_contract
  assert_wal
  if [ "$MODE" = default ]; then
    # GH #818 spec §4 scenarios 1+2+4 on the stand — default mode only:
    # the rollback leg re-runs the stack asserts on a DELIVERED journal,
    # so the crane/journal asserts below must not re-fire there.
    run_notification_scenarios
  fi
  log 'scenario 3 GREEN: clean dir → canonical env → migrations → health → 401 anonymous → SPA + /admin shell → media alias → WAL → subsystem health'
fi

if [ "$MODE" = rollback ]; then
  db_inode_before=$(memo_db_inode)
  [ -n "$db_inode_before" ] \
    || die 4 'memo.db not found on the volume after the first deploy'
  log "rollback leg: redeploy previous tag '$PREV_TAG' on the SAME volumes (memo.db inode $db_inode_before)"
  # deploy.sh semantics: NO down in between — migrations + up -d recreate the
  # containers against the persisted volume. The §3.1 contract was asserted
  # on the first leg; the second write_override changes image tags only —
  # networks/ports are tag-independent, no re-check.
  write_override "$PREV_TAG"
  run_migrations
  stack_up
  ensure_media_fixtures
  assert_http_contract
  assert_wal
  db_inode_after=$(memo_db_inode)
  [ -n "$db_inode_after" ] \
    || die 4 'memo.db disappeared from the volume during rollback'
  [ "$db_inode_before" = "$db_inode_after" ] \
    || die 4 "rollback recreated memo.db (inode $db_inode_before → $db_inode_after) — DB must stay untouched"
  log "scenario 2 GREEN: previous-tag redeploy healthy through edge, memo.db untouched (inode $db_inode_after)"
fi

# ── mode: --no-secrets (spec §7 scenario 4, image-level fail-fast) ─────────
if [ "$MODE" = no_secrets ]; then
  # Same fail-fast ordering as the default mode: contract before env render.
  write_override "$TAG" 1 # restart: "no" → observable exited(≠0), no restart loop
  assert_network_contract
  render_env 0
  log 'no-secrets: up backend only (canonical env WITHOUT SECRET_KEY/OTP_PEPPER lines)'
  COMPOSE_TOUCHED=1
  compose up -d backend || die 3 'compose up -d backend failed'
  STACK_UP=1
  deadline=$((SECONDS + 30))
  status=''
  while (( SECONDS < deadline )); do
    status=$(docker inspect -f '{{.State.Status}}' "$BACKEND_CONTAINER" 2>/dev/null || true)
    if [ "$status" = exited ]; then
      container_rc=$(docker inspect -f '{{.State.ExitCode}}' "$BACKEND_CONTAINER")
      [ "$container_rc" != 0 ] \
        || die 5 'backend exited with code 0 without secrets — the fail-fast did NOT fire'
      docker logs "$BACKEND_CONTAINER" 2>&1 \
        | grep -q 'SECRET_KEY must be set when ENV=production' \
        || die 5 'backend exited non-zero but the SECRET_KEY fail-fast message is absent from logs'
      log "scenario 4 GREEN: backend refused to start without secrets (exit $container_rc, fail-fast message in logs)"
      exit 0
    fi
    sleep 2
  done
  die 5 "backend container never refused to start (status '$status' after 30s) — the secrets fail-fast did not fire"
fi

exit 0
