#!/usr/bin/env bash
# =============================================================================
# deploy/deploy.sh — production rollout on the VPS (GH #616, spec §4.2–4.3).
# =============================================================================
#
# Invoked by the release workflow (.github/workflows/deploy.yml, job
# `deploy`), which scp's deploy.sh + render-env.sh + docker-compose.prod.yml
# to /opt/memo/deploy/, renders the env file (see the note below) and runs
# `./deploy.sh <release-tag>`. May also be run manually on the VPS — that
# is the rollback path (spec §4.3): a CONSCIOUS re-run with the PREVIOUS
# release tag; there is no auto-rollback by design.
#
# Usage (cwd does not matter — the script cds next to itself, where the
# compose file lives):
#   ./deploy.sh <release-tag>
#
# The tag comes from $1; when $1 is omitted the MEMO_IMAGE_TAG env var is
# used (the workflow passes both, equal). A mismatch warns and prefers $1.
#
# Environment:
#   REGISTRY_TOKEN         optional read:packages PAT; non-empty → docker
#                          login (username = registry namespace: mkosinov
#                          for ghcr.io/mkosinov/memo) to pull PRIVATE
#                          images; empty → no login (public images).
#                          Never echoed (login reads it via --password-stdin).
#   MEMO_REGISTRY_PREFIX   compose image namespace, default
#                          ghcr.io/mkosinov/memo — must stay byte-equal to
#                          the compose/workflow defaults.
#   HEALTH_TIMEOUT_SECONDS health-wait budget (backend AND notification
#                          subsystem), default 120.
#
# Env file note: /opt/memo/env/production.env is rendered by render-env.sh
# (scp'ed into the same dir by the workflow) BEFORE this script runs —
# values arrive on render-env.sh's STDIN and never appear in argv. This
# script never writes the env file; the preflight below only verifies the
# file exists.
#
# .env note: every run ALSO refreshes .env in this script's own directory
# (right after the exports below) with the two compose interpolation
# variables — MEMO_IMAGE_TAG + MEMO_REGISTRY_PREFIX, no secrets. It serves
# MANUAL compose commands on the host: compose reads .env from the project
# dir automatically, and export > .env precedence means a stale .env never
# affects the deploy itself.
#
# Operator pre-reqs (deploy/Dockerfile.backend header, runbook #619):
#   /opt/memo/env/production.env, /opt/memo/data, /opt/memo/media exist;
#   the edge bind sources /opt/memo/{media/public,acme,certs} (+ the TLS
#   pair in certs/, issued by #617) exist; the two volume dirs chowned
#   1001:1001 (SQLite WAL in data/; avatar writes at the media volume
#   ROOT — root-owned mount points die as EACCES).
#
# Exit codes (single canon — a health failure is NOT a migration failure):
#   0  success — stack up + /api/v1/health answered 2xx + notification
#      subsystem (redis, relay, dispatcher, worker) healthy
#   1  usage / preflight — bad tag, compose CLI missing, python3 missing,
#      operator pre-req paths absent (env file, volume dirs, edge bind
#      sources / TLS pair, redis.conf / redis.env), cannot write .env in
#      the deploy dir
#   2  migration failure (alembic upgrade head) — stack NOT started; the
#      previous release keeps running untouched
#   3  health timeout — stack is UP but never answered 2xx in time;
#      inspect with `docker compose logs backend` (see §4.3 for rollback)
#   4  registry failure — docker login or docker pull failed (DB untouched)
#   5  compose up -d failed
#   6  subsystem health timeout — stack is UP, backend answered 2xx, but
#      the notification subsystem (GH #818: redis + relay/dispatcher/worker
#      compose healthchecks) never turned healthy in time; inspect with
#      `docker compose ps` and `docker compose logs <service>`
#   7  edge conf gate — the freshly pulled edge image carries an invalid
#      nginx.conf (nginx -t failed inside it); migrations NOT run, the
#      previous release keeps running untouched (GH #716)
#
# Compose CLI: `docker compose` (v2 plugin) when available, else standalone
# `docker-compose` — the VPS docker vintage is unknown, both must work.
# =============================================================================

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
# The compose file is scp'ed next to this script by the workflow.
cd "$SCRIPT_DIR"
COMPOSE_FILE=docker-compose.prod.yml

die() { # die <exit-code> <message...>
  local code=$1
  shift
  printf 'deploy.sh: ERROR: %s\n' "$*" >&2
  exit "$code"
}
log() { printf 'deploy.sh: %s\n' "$1"; }

# ── compose CLI shim (orchestrator decision: plugin or standalone) ────────
if docker compose version >/dev/null 2>&1; then
  compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose -f "$COMPOSE_FILE" "$@"; }
else
  die 1 "neither 'docker compose' (plugin) nor 'docker-compose' (standalone) is available"
fi

# ── release tag & registry prefix ──────────────────────────────────────────
tag=${1:-${MEMO_IMAGE_TAG:-}}
case "$tag" in
  '') die 1 "usage: ./deploy.sh <release-tag> (or export MEMO_IMAGE_TAG)" ;;
  *[!A-Za-z0-9_.-]*) die 1 "invalid release tag: '$tag'" ;;
esac
if [ "$#" -ge 1 ] && [ -n "${MEMO_IMAGE_TAG:-}" ] && [ "$1" != "$MEMO_IMAGE_TAG" ]; then
  printf 'deploy.sh: WARNING: arg tag %s differs from MEMO_IMAGE_TAG %s — using the argument\n' \
    "$1" "$MEMO_IMAGE_TAG" >&2
fi

REGISTRY_PREFIX=${MEMO_REGISTRY_PREFIX:-ghcr.io/mkosinov/memo}
case "$REGISTRY_PREFIX" in
  */*) ;;
  *) die 1 "MEMO_REGISTRY_PREFIX must be <host>/<namespace>, got: '$REGISTRY_PREFIX'" ;;
esac

# Compose interpolates both (same defaults baked into the compose file).
export MEMO_IMAGE_TAG="$tag"
export MEMO_REGISTRY_PREFIX="$REGISTRY_PREFIX"

# Refresh .env in the deploy dir (same values as the exports above) for
# MANUAL compose commands on the host (`docker compose exec/config/logs/
# ps` without MEMO_IMAGE_TAG in the environment): compose picks .env up
# from the project dir automatically. Precedence is export > .env — the
# deploy itself runs with the exported values, so a stale .env can never
# affect it. The file holds NO secrets (release tag + public registry
# prefix only), unlike /opt/memo/env/production.env (rendered by
# render-env.sh, mode 0600, consumed through compose env_file). The write
# is atomic — temp file in the SAME directory (mktemp template; /tmp on a
# different filesystem would make mv non-atomic) + mv rename, so compose
# never sees a partial file. Mode 0644 is umask-independent and matches
# the other scp'ed deploy files; owner stays the invoking user (no chown,
# no sudo). Any failure is LOUD: temp removed, exit 1, stack untouched.
env_tmp=$(mktemp -- "$SCRIPT_DIR/.env.XXXXXX") ||
  die 1 "cannot write $SCRIPT_DIR/.env — mktemp failed; manual compose commands would miss MEMO_IMAGE_TAG"
if ! { printf 'MEMO_IMAGE_TAG=%s\nMEMO_REGISTRY_PREFIX=%s\n' \
         "$tag" "$REGISTRY_PREFIX" > "$env_tmp" \
       && chmod 0644 -- "$env_tmp" \
       && mv -f -- "$env_tmp" "$SCRIPT_DIR/.env"; }; then
  rm -f -- "$env_tmp" 2>/dev/null || :
  die 1 "cannot write $SCRIPT_DIR/.env — temp write/chmod/mv failed; manual compose commands would miss MEMO_IMAGE_TAG"
fi

# Through edge — the only service publishing host ports (80): the wait
# then covers the whole nginx → backend → DB chain. Port 80 serves this
# exact path via a PUBLIC exact-match location (deploy/nginx.conf): no
# source-IP restriction — behind docker's userland proxy every client
# arrives as the compose-gateway IP, so a guard would gate nothing (and
# 403 the deploy probe itself); the endpoint is unauthenticated by design
# with the same exposure as via 443.
HEALTH_URL=http://127.0.0.1/api/v1/health
HEALTH_TIMEOUT_SECONDS=${HEALTH_TIMEOUT_SECONDS:-120}

# ── preflight: operator pre-reqs ───────────────────────────────────────────
command -v python3 >/dev/null 2>&1 \
  || die 1 "python3 not found on the host — the health probe needs it (no curl in the images)"
for path in /opt/memo/env/production.env /opt/memo/data /opt/memo/media \
            /opt/memo/media/public /opt/memo/acme /opt/memo/certs; do
  [ -e "$path" ] || die 1 "missing $path — operator pre-req (deploy/Dockerfile.backend header, runbook #619)"
done
# Edge bind sources (compose mounts, spec §3.2): compose would silently
# create_host_path a missing dir as ROOT-owned → an opaque exit-3 health
# timeout later (nginx without certs refuses to start). Fail clean HERE.
for cert in /opt/memo/certs/fullchain.pem /opt/memo/certs/privkey.pem; do
  [ -f "$cert" ] || die 1 "missing $cert — TLS cert pair (compose/nginx mount contract; issued by #617)"
done
# Redis config/env pair (GH #818, spec §3.2): single-FILE bind mount +
# env_file of the redis service, rendered by the workflow next to
# production.env (redis.conf owner 999:999 — the in-container redis user).
# `-f`, not `-e`: for a missing bind source compose silently creates a
# root-owned DIRECTORY at the host path — the exact failure this preflight
# exists for (edge binds above), so a stale directory must fail too.
# Without this check the only symptom would be the subsystem health
# timeout (exit 6), long after the stack has been touched.
for file in /opt/memo/env/redis.conf /opt/memo/env/redis.env; do
  [ -f "$file" ] \
    || die 1 "missing $file — Redis config/env pair (the workflow renders both BEFORE this script)"
done
# uid-1001 ownership is a WARNING, not an error: a remapped-uid setup
# (Dockerfile.backend header) is legitimate; a forgotten chown on a stock
# setup would otherwise surface as a cryptic health timeout (exit 3).
# media included: the backend writes avatars/ at the media volume ROOT
# (single media volume, spec §3.2 rev.6) — same uid-1001 failure mode.
for dir in /opt/memo/data /opt/memo/media; do
  if [ "$(stat -c %u "$dir")" != 1001 ]; then
    printf 'deploy.sh: WARNING: %s is not owned by uid 1001 — unless this is a remapped-uid setup, run: chown 1001:1001 %s\n' \
      "$dir" "$dir" >&2
  fi
done

# ── registry login (only when a token is provided — private images) ────────
registry_host=${REGISTRY_PREFIX%%/*}
if [ -n "${REGISTRY_TOKEN:-}" ]; then
  registry_user=${REGISTRY_PREFIX#*/}
  registry_user=${registry_user%%/*}
  log "docker login $registry_host (user $registry_user, read:packages PAT)"
  # --password-stdin: the token never appears in argv (ps) or script output.
  if ! printf '%s' "$REGISTRY_TOKEN" | docker login "$registry_host" \
      --username "$registry_user" --password-stdin >/dev/null; then
    die 4 "docker login to $registry_host failed — check REGISTRY_TOKEN (needs read:packages)"
  fi
fi

# ── pull the 3 tagged images + redis BEFORE touching the DB (exit 4) ────────
# redis (GH #818, spec §3.2) is the ONLY image NOT from GHCR: Docker Hub,
# anonymous pulls are rate-limited (~10/h/IP) — pulling it here catches a
# limit/registry failure with the SAME registry error code BEFORE the stack
# is touched (at compose-up time it would be exit 5 with the stack already
# recreated). Digest ref must stay byte-equal to the redis `image:` line in
# docker-compose.prod.yml.
for image in \
  "${REGISTRY_PREFIX}/backend:${tag}" \
  "${REGISTRY_PREFIX}/admin:${tag}" \
  "${REGISTRY_PREFIX}/edge:${tag}" \
  'redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'; do
  log "docker pull $image"
  docker pull "$image" || die 4 "docker pull $image failed"
done

# Drop the read PAT from the host's docker config as soon as pulls are done.
if [ -n "${REGISTRY_TOKEN:-}" ]; then
  docker logout "$registry_host" >/dev/null 2>&1 || true
fi

# ── edge conf gate BEFORE migrations (GH #716, spec 2026-12-25 §3) ──────────
# The edge image is already pulled; validate its baked nginx.conf before
# migrations touch the DB. Without this, a broken conf surfaces at
# `compose up` (exit 5) AFTER migrations have run. Same mechanism as the
# deploy.yml conf gate: nginx -t with a throwaway self-signed pair at the
# contract paths (the 443 servers refuse to parse without certs).
log "edge conf gate: nginx -t inside ${REGISTRY_PREFIX}/edge:${tag}"
CERTDIR="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout "$CERTDIR/privkey.pem" -out "$CERTDIR/fullchain.pem" \
  -subj "/CN=edge-conf-gate.local" >/dev/null 2>&1
CONF_GATE_CID="memo-edge-conf-gate-deploy"
docker rm -f "$CONF_GATE_CID" >/dev/null 2>&1 || true
docker create --name "$CONF_GATE_CID" "${REGISTRY_PREFIX}/edge:${tag}" nginx -t >/dev/null
docker cp "$CERTDIR" "$CONF_GATE_CID:/etc/nginx/certs"
conf_gate_ok=1
if ! docker start -a "$CONF_GATE_CID"; then
  conf_gate_ok=0
fi
docker rm -f "$CONF_GATE_CID" >/dev/null 2>&1 || true
rm -rf "$CERTDIR"
[ "$conf_gate_ok" = 1 ] || die 7 "edge image conf invalid — migrations NOT run, the previous release keeps running; fix the conf and re-deploy"

# ── migrations BEFORE up -d (spec §3.2/§4.2) ───────────────────────────────
log "migrations: compose run --rm backend alembic upgrade head"
# -T (no TTY) is mandatory over ssh without a client tty — docker-compose v1
# hard-fails with "the input device is not a TTY"; v2 tolerates both.
if ! compose run --rm -T backend alembic upgrade head; then
  die 2 "migrations failed — stack NOT started, the previous release keeps running; fix and re-deploy, or roll back (spec §4.3)"
fi

# ── up ─────────────────────────────────────────────────────────────────────
# Full stack, UNCONDITIONALLY (GH #818, spec §3.2): redis + relay/dispatcher/
# worker start on every deploy — no env flag removes the notification
# infrastructure. Whether anything is SENT is gated by the admin-console
# pause flag (notification_settings.sending_paused), not by container
# presence — the processes must be up even while sending is paused.
log "compose up -d"
if ! compose up -d; then
  die 5 "docker compose up -d failed"
fi

# ── health wait: python loop through edge's host-published port 80 ──────────
log "waiting for $HEALTH_URL (up to ${HEALTH_TIMEOUT_SECONDS}s)"
# The images ship python but no curl (spec §3.2); urlopen raises on non-2xx
# and on timeout → non-zero exit → retry until the deadline.
probe="import urllib.request; urllib.request.urlopen('$HEALTH_URL', timeout=3)"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
while (( SECONDS < deadline )); do
  if python3 -c "$probe" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
(( SECONDS < deadline )) \
  || die 3 "health timeout: $HEALTH_URL did not answer 2xx within ${HEALTH_TIMEOUT_SECONDS}s — stack is UP; inspect: compose logs backend; rollback = previous tag (spec §4.3)"
log "backend healthy"

# ── subsystem health wait (GH #818, spec §3.6): redis + relay/dispatcher/worker
# Same polling mechanics as the backend wait above; the source of truth is
# the compose health status (`docker compose ps`): the redis healthcheck
# proves liveness + enforced AUTH (by output), the trio's checks run
# `python -m src.util.healthcheck <name>` (heartbeat freshness) in-container.
# The timeout is its OWN exit code (6): a dead subsystem must not be
# confused with a dead backend (exit 3).
#
# svc_healthy uses `compose ps -q` + `docker inspect` (health status) rather
# than parsing `compose ps` tables/JSON — both calls are stable across the
# v2 plugin AND standalone docker-compose v1, which the compose shim above
# must both support.
svc_healthy() { # svc_healthy <service> — container exists and is healthy
  local id
  id=$(compose ps -q "$1" 2>/dev/null) || return 1
  [ -n "$id" ] || return 1
  [ "$(docker inspect --format '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy ]
}
log "waiting for notification subsystem health (redis, relay, dispatcher, worker; up to ${HEALTH_TIMEOUT_SECONDS}s)"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
while (( SECONDS < deadline )); do
  if svc_healthy redis && svc_healthy relay && svc_healthy dispatcher && svc_healthy worker; then
    break
  fi
  sleep 2
done
(( SECONDS < deadline )) \
  || die 6 "subsystem health timeout: notification subsystem not healthy within ${HEALTH_TIMEOUT_SECONDS}s — stack is UP; inspect: compose ps + compose logs redis|relay|dispatcher|worker (runbook: docs/ops/notifications-runbook.md)"
log "healthy — deploy of tag '$tag' complete"
exit 0
