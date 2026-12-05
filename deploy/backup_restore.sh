#!/bin/bash
# =============================================================================
# deploy/backup_restore.sh — restore a memo backup archive on the VPS
# (GH #618, spec rev.4 §Дизайн п.4). One self-contained file: scp it to the
# server and run.
#
# Usage:
#   backup_restore.sh <backup.zip> [--root /opt/memo] [--project deploy]
#                     [--tag <release-tag>] [--health-url URL]
#                     [--files-only] [--yes]
#
#   --root         target tree (default /opt/memo; the drill uses /opt/memo-drill)
#   --project      compose project name (default deploy)
#   --tag          MEMO_IMAGE_TAG for the compose stage; default = value from
#                  <root>/deploy/.env (written by deploy.sh)
#   --health-url   health probe base (default https://127.0.0.1:443); the drill
#                  stand publishes 127.0.0.1:8443
#   --files-only   restore files only, do not touch the compose stack — the
#                  bootstrap path for a brand-new server (provision → this →
#                  deploy.sh brings migrations + up by itself)
#   --yes          non-interactive confirmation (required without a tty)
#
# Order mirrors deploy.sh: validate everything BEFORE stopping the backend
# (a bad archive leaves prod untouched), stop backend gracefully (SIGTERM,
# stop_grace_period 30s; refusal to stop = abort), move current files aside
# into <root>/pre-restore-<ts>/, place restored files (data/media owned by
# uid 1001, certs root, env atomic 0600), migrations BEFORE up (policy #616:
# forward-compatible only), compose up, health probe (HTTP 200 + "status":"ok").
#
# Exit codes:
#   0  success (or files-only completed / fresh-root guidance printed)
#   1  usage / preflight (no sudo, missing files, non-interactive without --yes)
#  10  archive failed validation — NOTHING was touched
#  11  backend container refused to stop — NOTHING was touched
#  12  file stage failed — new files removed, previous files moved back
#  13  migrations failed — previous files restored, stack brought back up
#  14  stack up but health never turned green (or compose up failed) —
#      manual recovery: previous files are in <root>/pre-restore-<ts>/
#
# sudo: file operations run under `sudo -n` (deploy has NOPASSWD); docker runs
# as the deploy user (docker group).
# =============================================================================

set -uo pipefail
PATH=/usr/bin:/bin:/usr/sbin:/sbin

usage() { sed -n '2,40p' "$0" | grep -E '^#' | sed 's/^# \{0,1\}//'; }
die() { local code=$1; shift; echo "backup_restore: $*" >&2; exit "$code"; }

ZIP=""; ROOT=/opt/memo; PROJECT=deploy; TAG=""; HEALTH_URL=""; FILES_ONLY=0; YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT=${2:?}; shift 2 ;;
    --project) PROJECT=${2:?}; shift 2 ;;
    --tag) TAG=${2:?}; shift 2 ;;
    --health-url) HEALTH_URL=${2:?}; shift 2 ;;
    --files-only) FILES_ONLY=1; shift ;;
    --yes) YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) if [ -z "$ZIP" ]; then ZIP=$1; shift; else die 1 "лишний аргумент: $1"; fi ;;
  esac
done
[ -n "$ZIP" ] || { usage; die 1 "укажите путь к backup.zip"; }
[ -f "$ZIP" ] || die 1 "архив не найден: $ZIP"
command -v sudo >/dev/null && command -v docker >/dev/null && command -v python3 >/dev/null \
  || die 1 "нужны sudo, docker и python3"
sudo -n true 2>/dev/null || die 1 "sudo -n недоступен (ожидается NOPASSWD для deploy)"

COMPOSE_DIR="$ROOT/deploy"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"
TMP=$(mktemp -d /tmp/memo-restore.XXXXXX) || die 1 "mktemp не удался"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

# ── 1. Validation — nothing on the target is touched yet (exit 10 on failure) ──
python3 - "$ZIP" "$TMP/unpacked" <<'PYEOF' || die 10 "архив не прошёл проверку (см. выше) — боевые файлы не тронуты"
import hashlib, json, sqlite3, sys, zipfile
from pathlib import Path

zip_path, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
def fail(msg):
    print(f"backup_restore: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)
def ok(msg):
    print(f"backup_restore: {msg}", flush=True)

sums = zip_path.parent / "SHA256SUMS"
if not sums.is_file():
    fail("рядом с архивом нет SHA256SUMS")
expected = sums.read_text().split()[0]
actual = hashlib.sha256(zip_path.read_bytes()).hexdigest()
if expected != actual:
    fail(f"sha256 архива не совпал: манифест={expected} фактический={actual}")
ok(f"sha256 архива: ок ({zip_path.stat().st_size} Б)")

zf = zipfile.ZipFile(zip_path)
bad = zf.testzip()
if bad:
    fail(f"архив повреждён внутри: {bad}")
allowed_exact = {"memo.db", "MANIFEST.json", "env/production.env",
                 "certs/fullchain.pem", "certs/privkey.pem"}
members = zf.namelist()
for name in members:
    p = Path(name)
    if p.is_absolute() or ".." in p.parts:
        fail(f"опасный путь в архиве: {name!r}")
    if not name.startswith("media/") and name not in allowed_exact:
        fail(f"член архива вне белого списка: {name!r}")

zf.extractall(out_dir)
manifest = json.loads((out_dir / "MANIFEST.json").read_text())
for name, sha in manifest["members"].items():
    f = out_dir / name
    if not f.is_file():
        fail(f"в манифесте заявлен, но в архиве отсутствует: {name}")
    if hashlib.sha256(f.read_bytes()).hexdigest() != sha:
        fail(f"sha256 члена не совпал: {name}")
extra = set(members) - set(manifest["members"]) - {"MANIFEST.json"}
if extra:
    fail(f"в архиве члены, которых нет в манифесте: {sorted(extra)}")
ok(f"состав и sha256 членов: ок ({len(members)} файлов, тег {manifest.get('release_tag', '?')}, "
   f"создан {manifest.get('created_utc', '?')})")

con = sqlite3.connect(f"file:{out_dir / 'memo.db'}?mode=ro", uri=True)
ic = con.execute("PRAGMA integrity_check").fetchall()
if any(r[0] != "ok" for r in ic):
    fail(f"integrity_check дампа: {ic[:3]}")
fk = con.execute("PRAGMA foreign_key_check").fetchall()
if fk:
    fail(f"foreign_key_check дампа: {len(fk)} нарушений")
counts = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in manifest["rows"]}
if counts != manifest["rows"]:
    fail(f"число строк разошлось с манифестом: {counts} != {manifest['rows']}")
con.close()
ok("база: integrity_check ок, foreign_key_check ок, строки: "
   + ", ".join(f"{t}={n}" for t, n in counts.items()))
PYEOF

# ── 2. Confirmation ──
echo "— восстановление: корень=$ROOT проект=$PROJECT архив=$ZIP режим=$([ "$FILES_ONLY" = 1 ] && echo 'только файлы' || echo 'файлы+стек')"
if [ "$YES" != 1 ]; then
  [ -t 0 ] || die 1 "неинтерактивная сессия — подтвердите флагом --yes"
  printf "Введите «да» для продолжения: "
  read -r ANSWER
  [ "$ANSWER" = "да" ] || die 1 "подтверждение не получено"
fi

# ── 2b. Resolve TAG early: compose interpolates the image tag on EVERY call,
# including ps/stop — an unset MEMO_IMAGE_TAG silently fails the stop step and
# files would be replaced under a live writer. ──
if [ -f "$COMPOSE_FILE" ]; then
  [ -n "$TAG" ] || TAG=$(awk -F= '$1=="MEMO_IMAGE_TAG"{print $2}' "$COMPOSE_DIR/.env" 2>/dev/null)
  [ -n "$TAG" ] || die 1 "тег не задан: укажите --tag или положите MEMO_IMAGE_TAG в $COMPOSE_DIR/.env (нужен compose даже для остановки backend)"
  export MEMO_IMAGE_TAG="$TAG"
fi

# ── 3. Stop the backend of the target project (graceful; refusal = abort) ──
if [ -f "$COMPOSE_FILE" ]; then
  IDS=$(cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" ps -q backend 2>/dev/null || true)
  if [ -n "$IDS" ]; then
    echo "— останавливаю backend проекта $PROJECT (до 30 с, сброс WAL)…"
    (cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" stop backend) || die 11 "docker compose stop не удался"
    for id in $IDS; do
      [ "$(docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null)" = "false" ] \
        || die 11 "backend не остановился за 30 с — замена файлов отменена"
    done
  else
    echo "— backend проекта $PROJECT не запущен (новый сервер или стек снят)"
  fi
else
  echo "— compose-файла в $COMPOSE_DIR нет (новый сервер): стековой фазы не будет"
fi

# ── 4. File stage under sudo: move current aside, place restored, fix owners ──
TS=$(date +%Y%m%d-%H%M%S)
ASIDE="$ROOT/pre-restore-$TS"
UNP="$TMP/unpacked"

discard_new() {
  sudo -n rm -rf "$ROOT/data/memo.db" "$ROOT/media" "$ROOT/certs" "$ROOT/env/production.env"
}
move_back() {
  for f in memo.db memo.db-wal memo.db-shm; do
    [ -e "$ASIDE/$f" ] && sudo -n mv "$ASIDE/$f" "$ROOT/data/$f"
  done
  [ -d "$ASIDE/media" ] && sudo -n mv "$ASIDE/media" "$ROOT/media"
  [ -d "$ASIDE/certs" ] && sudo -n mv "$ASIDE/certs" "$ROOT/certs"
  [ -f "$ASIDE/production.env" ] && sudo -n mv "$ASIDE/production.env" "$ROOT/env/production.env"
}

sudo -n mkdir -p "$ROOT/data" "$ROOT/media" "$ROOT/env" "$ASIDE" || die 12 "не создать каталоги корня $ROOT"

# aside: current files (also covers a partially-restored root being re-restored)
for f in memo.db memo.db-wal memo.db-shm; do
  [ -e "$ROOT/data/$f" ] && sudo -n mv "$ROOT/data/$f" "$ASIDE/$f"
done
[ -d "$ROOT/media" ] && sudo -n mv "$ROOT/media" "$ASIDE/media"
[ -d "$ROOT/certs" ] && sudo -n mv "$ROOT/certs" "$ASIDE/certs"
[ -f "$ROOT/env/production.env" ] && sudo -n mv "$ROOT/env/production.env" "$ASIDE/production.env"

if sudo -n cp -a "$UNP/memo.db" "$ROOT/data/memo.db" \
   && sudo -n cp -a "$UNP/media" "$ROOT/media" \
   && sudo -n cp -a "$UNP/certs" "$ROOT/certs" \
   && sudo -n install -m 600 -o 1000 -g 1000 "$UNP/env/production.env" "$ROOT/env/.production.env.new" \
   && sudo -n mv "$ROOT/env/.production.env.new" "$ROOT/env/production.env" \
   && sudo -n chown -R 1001:1001 "$ROOT/data" "$ROOT/media" \
   && sudo -n chown -R root:root "$ROOT/certs"; then
  echo "— файлы размещены: база, media, certs (root), env 0600 (deploy); прежние — в $ASIDE"
else
  discard_new
  move_back
  die 12 "файловый этап не удался — новые файлы убраны, прежние возвращены"
fi

# ── 5. Stack stage: migrations BEFORE up (deploy.sh order), then health ──
if [ "$FILES_ONLY" = 1 ]; then
  echo "— режим «только файлы»: стек не трогался."
fi

if [ "$FILES_ONLY" != 1 ]; then
  if [ ! -f "$COMPOSE_FILE" ]; then
    echo
    echo "Сервер готов к первому деплою (файлы на месте). Дальше штатно:"
    echo "  1) деплой релиза: тег на нужный коммит → workflow deploy (он сам делает"
    echo "     миграции до подъёма и health-check); сертификаты уже восстановлены."
    echo "  2) либо вручную: cd $COMPOSE_DIR && MEMO_IMAGE_TAG=<тег> docker compose -p $PROJECT up -d"
    exit 0
  fi
  export MEMO_IMAGE_TAG="$TAG"

  if ! (cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" run --rm -T backend alembic upgrade head); then
    discard_new
    move_back
    (cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" up -d) \
      || echo "backup_restore: и подъем прежнего стека не удался — вмешайтесь вручную" >&2
    die 13 "миграции не прошли — прежние файлы возвращены, стек поднят обратно"
  fi

  (cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" up -d) \
    || die 14 "docker compose up не удался; прежние файлы лежат в $ASIDE (возврат вручную)"

  [ -n "$HEALTH_URL" ] || HEALTH_URL="https://127.0.0.1:443"
  # The edge nginx 301s bare-IP Hosts to the canonical domain; take the domain
  # from the cert we have just restored. No cert/openssl → probe the backend
  # container directly (the compose healthcheck's own mechanism, no TLS).
  DOM=$(sudo -n openssl x509 -in "$ROOT/certs/fullchain.pem" -noout -subject -nameopt RFC2253 2>/dev/null | sed -n 's/.*CN=\([^,]*\).*/\1/p')
  HEALTHY=0
  if [ -n "$DOM" ]; then
    echo "— жду здоровья на $HEALTH_URL/api/v1/health (Host: $DOM, до 120 с)…"
    for _ in $(seq 1 40); do
      if curl -ksf --max-time 5 -H "Host: $DOM" "$HEALTH_URL/api/v1/health" 2>/dev/null | grep -q '"status":"ok"'; then
        HEALTHY=1; break
      fi
      sleep 3
    done
  else
    echo "— домен из сертификата не прочитан: пробую backend напрямую (до 120 с)…"
    for _ in $(seq 1 40); do
      if (cd "$COMPOSE_DIR" && docker compose -f docker-compose.prod.yml -p "$PROJECT" exec -T backend \
          python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=3)" >/dev/null 2>&1); then
        HEALTHY=1; break
      fi
      sleep 3
    done
  fi
  [ "$HEALTHY" = 1 ] || {
    echo "    sudo -n rm -rf $ROOT/data/memo.db $ROOT/media $ROOT/certs $ROOT/env/production.env"
    echo "    затем перенести содержимое $ASIDE обратно и поднять стек"
    die 14 "здоровье не достигнуто; прежние файлы лежат в $ASIDE — возврат вручную:"
  }
fi

echo
echo "ГОТОВО: корень=$ROOT проект=$PROJECT архив=$ZIP прежние файлы: $ASIDE"
echo "Откат вручную (если понадобится): убрать новые файлы, вернуть $ASIDE, поднять стек."
exit 0
