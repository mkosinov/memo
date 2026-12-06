#!/bin/bash
# =============================================================================
# deploy/backup_pull.sh — nightly off-site backup puller on the iMac (GH #618,
# spec rev.4 §Дизайн п.2). Runs from the INSTALLED copy in ~/dev/memo-backup/
# (launchd job com.memo.backup: 04:00 local + RunAtLoad) or by hand:
#
#   backup_pull.sh [--force]     # --force rebuilds today's folder
#
# Pipeline: push the current backup_make.py to the server → run it there as
# root (consistent dump + verified archive) → scp backup.zip + SHA256SUMS into
# a staging dir → verify sha256 + zip integrity → unpack loose → atomically
# rename the staging dir to <date>/ (a date folder exists only complete) →
# rotation: keep the newest 14 date folders (2 weeks — owner decision 07.12). Log: backup.log (sizes, duration,
# age of the last success). Failure → non-zero exit + macOS notification
# (owner decision 06.12); yesterday's folder is never touched.
#
# Exit codes: 0 ok / skip · 1 local failure (ssh, scp, verification, unpack).
# Lock: native lockf (kernel flock); a busy lock exits 0 silently in the log —
# a missed-launch catch-up plus a manual run must not fight.
# =============================================================================

set -uo pipefail
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 077

HOST=hk-memo
BACKUP_ROOT="$HOME/dev/memo-backup"
REMOTE_DIR=/opt/memo/deploy
KEEP_DAYS=14
LOG="$BACKUP_ROOT/backup.log"

log() { printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG"; }
notify() { # macOS user notification — the v1 failure channel (spec «Свойства»)
  osascript -e "display notification \"$*\" with title \"memo — ночной бэкап\"" >/dev/null 2>&1 || true
}

rc=0
on_exit() {
  if [ "$rc" -ne 0 ]; then
    log "ПРОВАЛ: код=$rc — детали выше; вчерашние копии не тронуты"
    notify "Ночной бэкап не прошёл (код $rc). Детали: ~/dev/memo-backup/backup.log"
  fi
}
trap on_exit EXIT

if [ "${1:-}" != "--locked" ]; then
  mkdir -m 700 -p "$BACKUP_ROOT"
  if ! lockf -t 0 "$BACKUP_ROOT/.lock" /usr/bin/true 2>/dev/null; then
    log "замок занят — другой прогон выполняется, выход"
    exit 0
  fi
  exec lockf "$BACKUP_ROOT/.lock" /bin/bash "$0" --locked "${1:-}"
fi

DATE=$(date '+%F')
TGT="$BACKUP_ROOT/$DATE"
FORCE=0
[ "${2:-}" = "--force" ] && FORCE=1
HERE=$(cd -- "$(dirname -- "$0")" && pwd)

if [ -d "$TGT" ] && [ "$FORCE" -ne 1 ]; then
  log "копия за $DATE уже существует — пропуск (запуск при каждом входе не тянет копию заново)"
  exit 0
fi

if [ -f "$BACKUP_ROOT/.last-success" ]; then
  log "прошлый успех: $(cat "$BACKUP_ROOT/.last-success")"
fi
log "старт: дата=$DATE режим=$([ "$FORCE" -eq 1 ] && echo 'перезапись дня' || echo 'обычный')"
SECONDS=0

# 1. Push the CURRENT builder (server and iMac parts stay one version) and run it as root.
scp -q "$HERE/backup_make.py" "$HOST:$REMOTE_DIR/backup_make.py" || { rc=1; exit 1; }
ssh "$HOST" "chmod 700 $REMOTE_DIR/backup_make.py && sudo -n python3 $REMOTE_DIR/backup_make.py" \
  | while IFS= read -r line; do log "сервер: $line"; done || { rc=1; exit 1; }

# 2. Download into staging and verify before anything is published.
STAGE="$BACKUP_ROOT/.staging-$DATE"
rm -rf "$STAGE"
mkdir -m 700 "$STAGE"
scp -q "$HOST:/opt/memo/backups/$DATE/backup.zip" "$HOST:/opt/memo/backups/$DATE/SHA256SUMS" "$STAGE/" \
  || { rc=1; exit 1; }
EXPECTED=$(awk '{print $1}' "$STAGE/SHA256SUMS")
ACTUAL=$(shasum -a 256 "$STAGE/backup.zip" | awk '{print $1}')
if [ "$EXPECTED" != "$ACTUAL" ]; then
  log "sha256 не совпал: манифест=$EXPECTED фактический=$ACTUAL"
  rc=1; exit 1
fi
unzip -tq "$STAGE/backup.zip" >/dev/null || { log "архив повреждён (unzip -t)"; rc=1; exit 1; }

# 3. Publish: unpack loose, then one rename — the folder appears only complete.
if [ "$FORCE" -eq 1 ] && [ -d "$TGT" ]; then rm -rf "$TGT"; fi
unzip -oq "$STAGE/backup.zip" -d "$STAGE" || { rc=1; exit 1; }
chmod 700 "$STAGE/media" "$STAGE/certs" "$STAGE/env" 2>/dev/null
chmod 600 "$STAGE/memo.db" "$STAGE/env/production.env" "$STAGE/MANIFEST.json" 2>/dev/null
mv "$STAGE" "$TGT" || { rc=1; exit 1; }
touch "$BACKUP_ROOT/.last-success" 2>/dev/null; date '+%F %T' > "$BACKUP_ROOT/.last-success"

# 4. Rotation: keep the newest 14 date folders (2 weeks — owner decision 07.12).
cd "$BACKUP_ROOT" || exit 1
ls -1d 20[0-9][0-9]-[0-9][0-9]-[0-9][0-9] 2>/dev/null | sort -r | tail -n +$((KEEP_DAYS + 1)) | while IFS= read -r old; do
  rm -rf "$old"
  log "ротация: удалена $old"
done

MEDIA_KB=$(du -sk "$TGT/media" 2>/dev/null | cut -f1)
DB_BYTES=$(wc -c < "$TGT/memo.db" 2>/dev/null | tr -d ' ')
ZIP_BYTES=$(wc -c < "$TGT/backup.zip" 2>/dev/null | tr -d ' ')
log "УСПЕХ: дата=$DATE media=${MEDIA_KB}КБ база=${DB_BYTES}Б zip=${ZIP_BYTES}Б время=${SECONDS}с"
exit 0
