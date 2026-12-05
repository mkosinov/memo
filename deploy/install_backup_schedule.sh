#!/bin/bash
# =============================================================================
# deploy/install_backup_schedule.sh — install/refresh the nightly backup
# schedule on the iMac (GH #618, spec rev.4 §Дизайн п.3).
#
# Run from the repo:  bash deploy/install_backup_schedule.sh
# Re-run after every update of backup_pull.sh / backup_make.py — the launchd
# job runs the INSTALLED copies in ~/dev/memo-backup/, never the repo working
# copy (the shared tree switches branches; backups must not follow it).
#
# Does: copy backup_pull.sh + backup_make.py into ~/dev/memo-backup (warning
# when a previous copy differed), render the plist (@HOME@ → $HOME) into
# ~/Library/LaunchAgents, reload the job.
# =============================================================================

set -euo pipefail
PATH=/usr/bin:/bin:/usr/sbin:/sbin

REPO_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
DEST="$HOME/dev/memo-backup"
PLIST_SRC="$REPO_DIR/com.memo.backup.plist"
PLIST_DST="$HOME/Library/LaunchAgents/com.memo.backup.plist"

mkdir -m 700 -p "$DEST"

for f in backup_pull.sh backup_make.py; do
  if [ -f "$DEST/$f" ] && ! cmp -s "$REPO_DIR/$f" "$DEST/$f"; then
    echo "обновление: установленная копия $f отличалась от репозитория — заменяю"
  fi
  cp "$REPO_DIR/$f" "$DEST/$f"
  chmod 700 "$DEST/$f"
done

sed "s|@HOME@|$HOME|g" "$PLIST_SRC" > "$PLIST_DST"
chmod 600 "$PLIST_DST"

launchctl unload "$PLIST_DST" 2>/dev/null || true
launchctl load "$PLIST_DST"

echo "установлено:"
launchctl list | grep memo.backup || true
echo "лог: $DEST/backup.log"
