#!/usr/bin/env bash
# =============================================================================
# deploy/deploy-stage.sh — stage stand rollout on the VPS (GH #769, spec §4.5).
# =============================================================================
#
# Invoked by the stage workflow (.github/workflows/deploy-stage.yml), which
# scp's deploy-stage.sh + refresh_stage_data.py + docker-compose.stage.yml +
# render-env.sh + statics.tar.gz to /opt/memo-stage/deploy/, renders the env
# file (BEFORE this script — same contract as prod) and runs
# `./deploy-stage.sh <stage-tag>`. May also be run manually on the VPS for a
# re-deploy of an existing stage tag.
#
# Usage (cwd does not matter — the script cds next to itself):
#   ./deploy-stage.sh <stage-tag>
#
# Sequence (spec §4.5 — the order is load-bearing):
#   preflight → STOP stack → refresh data (snapshot prod DB + rsync media)
#   → pull images → migrate (alembic on the stage copy) → statics in-place
#   → up -d → in-container backend health wait → subsystem health wait
#   (GH #818: redis + relay/dispatcher/worker).
#   - The stack stops BEFORE the data refresh: `up -d` does not recreate an
#     unchanged container, so a DB swapped under a live stage-backend would
#     be shadowed by the old file handle and new writes would land on an
#     orphaned inode.
#   - Migrations run on the stage COPY: a candidate whose migration chain
#     diverged from the prod head fails LOUDLY here, before prod (V-7 path).
#   - Statics update happens IN PLACE (rsync --delete into the mounted dir):
#     a rename-swap would replace the directory behind the prod edge's
#     bind mount (mounts pin the host directory inode) — the swap is
#     forbidden by design. The archive name is FIXED
#     (/opt/memo-stage/deploy/statics.tar.gz); unpacking is owned ONLY by
#     this script, the workflow merely delivers the archive.
#   - The health wait probes INSIDE the stage-backend container: on the
#     server 127.0.0.1 is the PROD edge (deploy.sh probes through its
#     published port 80) — that path says nothing about the stage stack.
#
# First-deploy provisioning: /opt/memo-stage/{data,media,media/public} and
# {deploy,env,statics} are created and ownership-corrected idempotently by
# refresh_stage_data.py under `sudo -n python3` (the backup_pull.sh
# precedent — passwordless sudo for the deploy user). No manual operator
# step.
#
# Exit codes (deploy.sh canon 0–5, plus 6 for the statics step and 7 for
# the notification subsystem — GH #818; the numbers are NOT the prod canon:
# 4 is registry here too, 6 is already taken by statics):
#   0  success — stack up + in-container /api/v1/health answered 2xx +
#      notification subsystem (redis, relay, dispatcher, worker) healthy
#   1  usage / preflight — bad tag, compose CLI missing, python3 missing,
#      env file, statics.tar.gz, redis.conf / redis.env or
#      refresh_stage_data.py absent, cannot write .env
#   2  data-refresh or migration failure — stack left STOPPED (deploy
#      input is bad: no point starting a stack on a broken snapshot or a
#      divergent migration chain)
#   3  health timeout — stack is UP but never answered 2xx in time;
#      inspect with `docker compose logs stage-backend`
#   4  registry failure — docker login or docker pull failed
#   5  compose up -d failed
#   6  statics failure — archive unreadable / unpack / rsync failed
#   7  subsystem health timeout — stack is UP, stage-backend answered 2xx,
#      but the notification subsystem (GH #818: redis + relay/dispatcher/
#      worker compose healthchecks) never turned healthy in time; inspect
#      with `docker compose ps` + `docker compose logs <service>`
#
# Environment: same contract as deploy.sh (REGISTRY_TOKEN, MEMO_REGISTRY_
# PREFIX, HEALTH_TIMEOUT_SECONDS, MEMO_IMAGE_TAG fallback for the tag).
# =============================================================================
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
cd "$SCRIPT_DIR"
COMPOSE_FILE=docker-compose.stage.yml

# Compose project name — EXPLICIT (GH #769 incident lesson, deploy #4): BOTH
# stacks' deploy directories are named `deploy` (/opt/memo/deploy,
# /opt/memo-stage/deploy), so the directory-derived project name would be
# `deploy` for both. compose scopes containers AND networks by project:
# with the derived name this script's calls saw PROD's containers as
# "orphans" of its own project and the migration `compose run` tried to
# remove/reconfigure PROD's default network (deploy_default, with prod's
# containers attached) → hard failure. `memo-stage` keeps the projects
# fully apart: every compose call here touches ONLY stage containers and
# the memo-stage-net network. Also written to .env below, so MANUAL compose
# commands on the host land in the same project.
COMPOSE_PROJECT_NAME=memo-stage
export COMPOSE_PROJECT_NAME

die() { # die <exit-code> <message...>
  local code=$1
  shift
  printf 'deploy-stage.sh: ERROR: %s\n' "$*" >&2
  exit "$code"
}
log() { printf 'deploy-stage.sh: %s\n' "$1"; }

# ── compose CLI shim (same as deploy.sh) ───────────────────────────────────
if docker compose version >/dev/null 2>&1; then
  compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose -f "$COMPOSE_FILE" "$@"; }
else
  die 1 "neither 'docker compose' (plugin) nor 'docker-compose' (standalone) is available"
fi

# ── stage tag & registry prefix ────────────────────────────────────────────
tag=${1:-${MEMO_IMAGE_TAG:-}}
case "$tag" in
  '') die 1 "usage: ./deploy-stage.sh <stage-tag> (or export MEMO_IMAGE_TAG)" ;;
  *[!A-Za-z0-9_.-]*) die 1 "invalid stage tag: '$tag'" ;;
esac
if [ "$#" -ge 1 ] && [ -n "${MEMO_IMAGE_TAG:-}" ] && [ "$1" != "$MEMO_IMAGE_TAG" ]; then
  printf 'deploy-stage.sh: WARNING: arg tag %s differs from MEMO_IMAGE_TAG %s — using the argument\n' \
    "$1" "$MEMO_IMAGE_TAG" >&2
fi

REGISTRY_PREFIX=${MEMO_REGISTRY_PREFIX:-ghcr.io/mkosinov/memo}
case "$REGISTRY_PREFIX" in
  */*) ;;
  *) die 1 "MEMO_REGISTRY_PREFIX must be <host>/<namespace>, got: '$REGISTRY_PREFIX'" ;;
esac

export MEMO_IMAGE_TAG="$tag"
export MEMO_REGISTRY_PREFIX="$REGISTRY_PREFIX"

# .env for MANUAL compose commands on the host (same rationale as deploy.sh:
# atomic temp+mv in the same dir, no secrets, loud failure).
env_tmp=$(mktemp -- "$SCRIPT_DIR/.env.XXXXXX") ||
  die 1 "cannot write $SCRIPT_DIR/.env — mktemp failed"
if ! { printf 'COMPOSE_PROJECT_NAME=%s\nMEMO_IMAGE_TAG=%s\nMEMO_REGISTRY_PREFIX=%s\n' \
       "$COMPOSE_PROJECT_NAME" "$tag" "$REGISTRY_PREFIX" > "$env_tmp" \
     && chmod 0644 -- "$env_tmp" \
     && mv -f -- "$env_tmp" "$SCRIPT_DIR/.env"; }; then
  rm -f -- "$env_tmp" 2>/dev/null || :
  die 1 "cannot write $SCRIPT_DIR/.env — temp write/chmod/mv failed"
fi

# ── preflight: deploy inputs (the data/media tree is provisioned later,
#    idempotently, by refresh_stage_data.py under sudo) ────────────────────
command -v python3 >/dev/null 2>&1 \
  || die 1 "python3 not found on the host — the health probe and the data refresh need it"
[ -f "$SCRIPT_DIR/../env/stage.env" ] \
  || die 1 "missing $SCRIPT_DIR/../env/stage.env — render it first: render-env.sh --output (the workflow renders it BEFORE this script)"
[ -f "$SCRIPT_DIR/statics.tar.gz" ] \
  || die 1 "missing $SCRIPT_DIR/statics.tar.gz — the workflow must deliver the statics archive (fixed name)"
[ -f "$SCRIPT_DIR/refresh_stage_data.py" ] \
  || die 1 "missing $SCRIPT_DIR/refresh_stage_data.py — scp'ed by the workflow together with this script"
# Redis config/env pair (GH #818, spec §3.7): rendered by the workflow next
# to stage.env, consumed by the redis service (single-FILE bind mount +
# env_file; redis.conf owner 999:999 — the in-container redis user). `-f`,
# not `-e`: for a missing bind source compose silently creates a root-owned
# DIRECTORY at the host path — the exact failure the prod preflight guards
# against — so a stale directory must fail too. Caught HERE as exit 1,
# not as a subsystem health timeout (exit 7) after the deploy has run.
[ -f "$SCRIPT_DIR/../env/redis.conf" ] \
  || die 1 "missing $SCRIPT_DIR/../env/redis.conf — render it with redis.env first (the workflow renders both BEFORE this script)"
[ -f "$SCRIPT_DIR/../env/redis.env" ] \
  || die 1 "missing $SCRIPT_DIR/../env/redis.env — render it with redis.conf first (the workflow renders both BEFORE this script)"

# ── STOP the stage stack BEFORE touching data (spec §4.5 order) ────────────
log "compose stop (data refresh must not race a live sqlite handle)"
compose stop

# ── refresh data: prod snapshot + media mirror (provisions the tree) ────────
log "refresh data: sudo -n python3 refresh_stage_data.py"
sudo -n python3 "$SCRIPT_DIR/refresh_stage_data.py" \
  --prod-db /opt/memo/data/memo.db \
  --stage-db /opt/memo-stage/data/memo.db \
  --prod-media /opt/memo/media \
  --stage-media /opt/memo-stage/media \
  || die 2 "data refresh failed — stack left STOPPED; a broken snapshot or unreadable prod data stops the deploy here"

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

# ── pull the 2 tagged images + redis (fail fast, exit 4) ────────────────────
# redis (GH #818, spec §3.7) is the ONLY image NOT from GHCR: Docker Hub,
# anonymous pulls are rate-limited (~10/h/IP) — pulling it here catches a
# limit/registry failure with the SAME registry error code BEFORE the stack
# is touched. Digest ref must stay byte-equal to the redis `image:` line in
# docker-compose.stage.yml.
for image in \
  "${REGISTRY_PREFIX}/backend:${tag}" \
  "${REGISTRY_PREFIX}/admin:${tag}" \
  'redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'; do
  log "docker pull $image"
  docker pull "$image" || die 4 "docker pull $image failed"
done
if [ -n "${REGISTRY_TOKEN:-}" ]; then
  registry_host=${REGISTRY_PREFIX%%/*}
  docker logout "$registry_host" >/dev/null 2>&1 || true
fi

# ── migrations on the stage COPY, BEFORE up -d ──────────────────────────────
log "migrations: compose run --rm stage-backend alembic upgrade head"
if ! compose run --rm -T stage-backend alembic upgrade head; then
  die 2 "migrations failed — stack left STOPPED; a candidate with a divergent migration chain fails HERE, not on prod"
fi

# ── statics: unpack archive → in-place mirror (rename-swap FORBIDDEN) ───────
# The mirror is python stdlib (copy new/changed, prune stage-only) — the VPS
# does not ship rsync and the deploy must not require it.
log "statics: unpack statics.tar.gz → mirror into the mounted dir"
rm -rf -- "$SCRIPT_DIR/statics.incoming"
mkdir -p -- "$SCRIPT_DIR/statics.incoming"
# --strip-components=1: `docker cp` archives the served tree under its
# basename (`html/…`) — the mirror contract expects the archive ROOT to BE
# the statics root. The assert below is the loud version of the deploy #5
# lesson (missing strip → statics/html/… → SPA fallback loop → 500).
if ! tar -xzf "$SCRIPT_DIR/statics.tar.gz" --strip-components=1 -C "$SCRIPT_DIR/statics.incoming"; then
  die 6 "statics.tar.gz unpack failed — archive corrupt or not a gzip tar"
fi
[ -f "$SCRIPT_DIR/statics.incoming/index.html" ] \
  || die 6 "statics.incoming has no index.html at its root — archive layout diverged from the docker cp contract"
if ! python3 - "$SCRIPT_DIR/statics.incoming" /opt/memo-stage/statics <<'PY'
import shutil, sys
from pathlib import Path

src, dst = Path(sys.argv[1]), Path(sys.argv[2])
dst.mkdir(parents=True, exist_ok=True)
for path in src.rglob("*"):
    target = dst / path.relative_to(src)
    if path.is_dir():
        target.mkdir(parents=True, exist_ok=True)
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
for path in sorted(dst.rglob("*"), reverse=True):
    if not (src / path.relative_to(dst)).exists():
        (path.unlink() if path.is_file() else path.rmdir())
PY
then
  die 6 "statics mirror failed — the prod edge keeps serving the previous statics (in-place update, no swap)"
fi

# ── up ─────────────────────────────────────────────────────────────────────
# Full stack, UNCONDITIONALLY (GH #818, spec §3.7): redis + relay/dispatcher/
# worker start on every deploy — no env flag removes the notification
# infrastructure. Whether anything is SENT is gated by the admin-console
# pause flag (and on stage nothing is real by construction: mock channel
# priority, no TELEGRAM_* secrets), not by container presence.
log "compose up -d"
if ! compose up -d; then
  die 5 "docker compose up -d failed"
fi

# ── health wait INSIDE the stage-backend container ───────────────────────────
# 127.0.0.1 on the VPS host is the PROD edge (it owns the published ports) —
# probing through it would validate prod, not the stand. The backend image
# ships python but no curl; urlopen raises on non-2xx/timeout.
HEALTH_TIMEOUT_SECONDS=${HEALTH_TIMEOUT_SECONDS:-120}
log "waiting for stage-backend /api/v1/health (in-container, up to ${HEALTH_TIMEOUT_SECONDS}s)"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
while (( SECONDS < deadline )); do
  if compose exec -T stage-backend python3 -c \
      "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=3)" \
      >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
(( SECONDS < deadline )) \
  || die 3 "health timeout: stage-backend did not answer 2xx within ${HEALTH_TIMEOUT_SECONDS}s — stack is UP; inspect: docker compose -f docker-compose.stage.yml logs stage-backend"
log "stage-backend healthy"

# ── subsystem health wait (GH #818, spec §3.7): redis + relay/dispatcher/worker
# Same polling mechanics as the backend wait above; the source of truth is
# the compose health status (`docker compose ps`): the redis healthcheck
# proves liveness + enforced AUTH (by output), the trio's checks run
# `python -m src.util.healthcheck <name>` (heartbeat freshness) in-container.
# The timeout is its OWN exit code (7 — in THIS canon 4 is registry, 6 is
# statics): a dead subsystem must not be confused with a dead backend (3).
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
  || die 7 "subsystem health timeout: notification subsystem not healthy within ${HEALTH_TIMEOUT_SECONDS}s — stack is UP; inspect: docker compose -f docker-compose.stage.yml ps + logs redis|relay|dispatcher|worker"
log "healthy — stage deploy of tag '$tag' complete"
exit 0
