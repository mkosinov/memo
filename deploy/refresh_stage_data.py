#!/usr/bin/env python3
"""Refresh the stage stand's data from prod (GH #769, spec §2 D1 / §4.5 step 2).

Invoked by deploy-stage.sh while the stage stack is STOPPED:
    sudo -n python3 /opt/memo-stage/deploy/refresh_stage_data.py \
        --prod-db /opt/memo/data/memo.db --stage-db /opt/memo-stage/data/memo.db \
        --prod-media /opt/memo/media --stage-media /opt/memo-stage/media

Runs as root via `sudo -n python3` (the backup_pull.sh precedent): the prod DB
and media are owned by the backend image user (1001), and the first stage
deploy needs the /opt/memo-stage tree created with correct owners anyway.

Steps:
  1. Provision (idempotent): mkdir -p the stage tree. data/ and media/ are
     chowned to the backend image user (1001) — the containers write there;
     deploy/, env/, statics/ are chowned to the deploy user (1000) — scp,
     render-env.sh and the statics rsync run as the deploy user.
  2. Consistent snapshot: SQLite backup API from a READ-ONLY source
     connection (WAL content included) into a temp file next to the target.
  3. Guards: PRAGMA integrity_check AND foreign_key_check on the snapshot —
     a bad snapshot aborts the deploy BEFORE anything is replaced.
  4. Atomic install: stale stage -wal/-shm removed first (the stack is
     stopped — no live handles), then rename over the target; chown 1001.
  5. Media mirror: rsync -a --delete prod → stage (uid-preserving, so the
     copy stays readable/writable by uid 1001); stage test uploads do not
     survive a deploy — that is the point of the refresh.

Exit codes: 0 ok · 1 preflight · 2 dump/integrity failure · 3 rsync failure.
"""

import argparse
import os
import shutil
import sqlite3
import sys
import time
from pathlib import Path

DEPLOY_UID, DEPLOY_GID = 1000, 1000
BACKEND_UID, BACKEND_GID = 1001, 1001


def die(code, message):
    print(f"refresh_stage_data: {message}", file=sys.stderr)
    sys.exit(code)


def provision_tree(stage_root):
    """Idempotent first-deploy provisioning: the tree deploy-stage.sh,
    render-env.sh, the scp'ed files and the compose mounts all expect."""
    deploy_dirs = [stage_root, stage_root / "deploy", stage_root / "env", stage_root / "statics"]
    backend_dirs = [stage_root / "data", stage_root / "media", stage_root / "media" / "public"]
    for path in deploy_dirs + backend_dirs:
        path.mkdir(parents=True, exist_ok=True)
    for path in deploy_dirs:
        os.chown(path, DEPLOY_UID, DEPLOY_GID)
        os.chmod(path, 0o700 if path.name == "env" else 0o755)
    for path in backend_dirs:
        os.chown(path, BACKEND_UID, BACKEND_GID)


def refresh_db(prod_db, stage_db):
    stage_db.parent.mkdir(parents=True, exist_ok=True)
    snapshot = stage_db.parent / f".stage-snapshot-{os.getpid()}.tmp"
    try:
        src = sqlite3.connect(f"file:{prod_db}?mode=ro", uri=True)
        src.execute("PRAGMA busy_timeout=5000")
        dst = sqlite3.connect(snapshot)
        src.backup(dst)
        src.close()
        # Match the backend's Unicode lower() on expression indexes.
        dst.create_function(
            "lower", 1, lambda value: value.lower() if value is not None else None,
            deterministic=True,
        )
        check = dst.execute("PRAGMA integrity_check").fetchall()
        # Older cashbox index entries can reflect SQLite's ASCII-only lower.
        # Repair only this derived index on the temporary stage copy.
        if any(row[0].endswith(" index ux_cashboxes_active_lower_name") for row in check):
            dst.execute("REINDEX ux_cashboxes_active_lower_name")
            dst.commit()
            check = dst.execute("PRAGMA integrity_check").fetchall()
        if any(r[0] != "ok" for r in check):
            die(2, f"integrity_check снимка: {check[:3]}")
        fk = dst.execute("PRAGMA foreign_key_check").fetchall()
        if fk:
            die(2, f"foreign_key_check снимка: {len(fk)} нарушений")
        tables = dst.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchone()[0]
        rows = dst.execute("SELECT COUNT(*) FROM records").fetchone()[0]
        dst.close()
        # The stack is stopped — no live handles; a stale WAL from the
        # previous stage run must not recover itself over the new file.
        for suffix in ("-wal", "-shm"):
            Path(str(stage_db) + suffix).unlink(missing_ok=True)
        os.chmod(snapshot, 0o644)
        os.chown(snapshot, BACKEND_UID, BACKEND_GID)
        os.rename(snapshot, stage_db)
        return tables, rows
    except sqlite3.Error as exc:
        die(2, f"дамп или проверка базы не прошли: {exc}")
    finally:
        snapshot.unlink(missing_ok=True)


def refresh_media(prod_media, stage_media):
    """Mirror prod → stage with stdlib only (the deploy equivalent of
    `rsync -a --delete`): copy new/changed files, remove stage-only entries.
    The VPS does not ship rsync (minimal server image) — a dependency the
    deploy must not have. Media is small (photos + avatars), so a plain
    walk is fast. Ownership is re-asserted to the backend image user at the
    end (copy2 runs as root here)."""
    prod_media, stage_media = Path(prod_media), Path(stage_media)
    for src in prod_media.rglob("*"):
        dst = stage_media / src.relative_to(prod_media)
        if src.is_dir():
            dst.mkdir(parents=True, exist_ok=True)
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
    for dst in sorted(stage_media.rglob("*"), reverse=True):
        if not (prod_media / dst.relative_to(stage_media)).exists():
            (dst.unlink() if dst.is_file() else dst.rmdir())
    os.chown(stage_media, BACKEND_UID, BACKEND_GID)
    for path in stage_media.rglob("*"):
        os.chown(path, BACKEND_UID, BACKEND_GID)


def main():
    t0 = time.time()
    parser = argparse.ArgumentParser(description="Refresh stage data from prod (GH #769).")
    parser.add_argument("--prod-db", required=True, type=Path)
    parser.add_argument("--stage-db", required=True, type=Path)
    parser.add_argument("--prod-media", required=True, type=Path)
    parser.add_argument("--stage-media", required=True, type=Path)
    args = parser.parse_args()

    if os.geteuid() != 0:
        die(1, "запуск только под root: sudo -n python3 refresh_stage_data.py (prod-данные принадлежат uid 1001)")
    if not args.prod_db.is_file():
        die(1, f"прод-база не найдена: {args.prod_db}")
    if not args.prod_media.is_dir():
        die(1, f"прод-media не найдено: {args.prod_media}")

    provision_tree(args.stage_db.parent.parent)

    tables, rows = refresh_db(args.prod_db, args.stage_db)
    refresh_media(args.prod_media, args.stage_media)
    print(
        "ОК: снимок=%dБ таблиц=%d записей=%d media=%s время=%.1fс"
        % (
            args.stage_db.stat().st_size, tables, rows, args.stage_media,
            time.time() - t0,
        )
    )


if __name__ == "__main__":
    main()
