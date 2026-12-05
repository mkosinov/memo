#!/usr/bin/env python3
"""Build the nightly production backup archive on the VPS (GH #618, spec rev.4 §Дизайн п.1).

Invoked by backup_pull.sh over ssh: `sudo -n python3 /opt/memo/deploy/backup_make.py`.
Runs as root because the TLS private key in /opt/memo/certs is root-only; the finished
archive is chowned back to the deploy user (1000:1000) for the scp download.

Members (fixed whitelist, spec §Дизайн п.1):
  memo.db               consistent sqlite dump via the backup API (WAL content included)
  media/**              full media volume (avatars + public)
  certs/fullchain.pem   serving TLS pair — live copies, NOT the certbot lineage
  certs/privkey.pem     (in /etc/letsencrypt, unreadable to deploy; renewal on a new
                        server = the provisioning certbot step, spec «Свойства»)
  env/production.env    prod env contract (secrets — the archive is 0600, dir 0700)
  MANIFEST.json         created_utc, release tag, row counts, per-member sha256

Guards: the dump passes PRAGMA integrity_check AND PRAGMA foreign_key_check before
packing; any missing/unreadable member aborts the whole run (no partial archive).
The zip is written to a temp name and renamed — the date dir contains either a
complete archive or nothing. Rotation: keep the newest 3 date dirs.

Exit codes: 0 ok · 1 preflight · 2 dump/integrity failure · 3 member missing/unreadable ·
4 archive/rotation I/O failure.
"""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path("/opt/memo")
DB = ROOT / "data" / "memo.db"
MEDIA = ROOT / "media"
CERTS = ["certs/fullchain.pem", "certs/privkey.pem"]
ENV_FILE = "env/production.env"
BACKUPS = ROOT / "backups"
KEEP_SERVER = 3
COUNT_TABLES = ["services", "clients", "records"]
DEPLOY_UID, DEPLOY_GID = 1000, 1000
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def die(code, message):
    print(f"backup_make: {message}", file=sys.stderr)
    sys.exit(code)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def main():
    t0 = time.time()
    if os.geteuid() != 0:
        die(1, "запуск только под root: sudo -n python3 backup_make.py (нужен доступ к приватному ключу TLS)")
    umask = os.umask(0o077)
    date = datetime.now().strftime("%Y-%m-%d")

    dump_tmp = BACKUPS / f".dump-{os.getpid()}.tmp"
    zip_tmp = BACKUPS / f".zip-{os.getpid()}.tmp"
    sums_tmp = BACKUPS / f".sums-{os.getpid()}.tmp"
    try:
        # 1. Consistent dump: read-only source, WAL content included by the backup API.
        BACKUPS.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            src = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
            src.execute("PRAGMA busy_timeout=5000")
            dst = sqlite3.connect(dump_tmp)
            src.backup(dst)
            src.close()
            rows = {}
            for table in COUNT_TABLES:
                rows[table] = dst.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            check = dst.execute("PRAGMA integrity_check").fetchall()
            if any(r[0] != "ok" for r in check):
                die(2, f"integrity_check дампа: {check[:3]}")
            fk = dst.execute("PRAGMA foreign_key_check").fetchall()
            if fk:
                die(2, f"foreign_key_check дампа: {len(fk)} нарушений")
            dst.close()
        except sqlite3.Error as exc:
            die(2, f"дамп или проверка базы не прошли: {exc}")

        # 2. Fixed member set; one unreadable member aborts the run.
        members = [("memo.db", dump_tmp.read_bytes())]
        for path in sorted(MEDIA.rglob("*")):
            if path.is_file():
                members.append((f"media/{path.relative_to(MEDIA)}", path.read_bytes()))
        for rel in CERTS + [ENV_FILE]:
            members.append((rel, (ROOT / rel).read_bytes()))

        # 3. Manifest: release tag from deploy/.env (written by deploy.sh, no secrets).
        tag = "unknown"
        env_dot = ROOT / "deploy" / ".env"
        if env_dot.is_file():
            for line in env_dot.read_text().splitlines():
                if line.startswith("MEMO_IMAGE_TAG="):
                    tag = line.split("=", 1)[1].strip()
        manifest = {
            "created_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "date": date,
            "release_tag": tag,
            "rows": rows,
            "members": {name: sha256_bytes(data) for name, data in members},
        }
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=1).encode()

        # 4. Zip from a fixed member list (no self-inclusion by construction).
        media_bytes = sum(len(d) for n, d in members if n.startswith("media/"))
        dump_bytes = len(members[0][1])
        try:
            with ZipFile(zip_tmp, "w", compression=ZIP_DEFLATED) as zf:
                for name, data in members:
                    info = ZipInfo(name, datetime.now().timetuple()[:6])
                    info.external_attr = (0o600 if not name.startswith("media/") else 0o644) << 16
                    info.compress_type = ZIP_DEFLATED
                    zf.writestr(info, data)
                info = ZipInfo("MANIFEST.json", datetime.now().timetuple()[:6])
                info.external_attr = 0o600 << 16
                zf.writestr(info, manifest_bytes)
        except OSError as exc:
            die(4, f"сборка архива не удалась: {exc}")

        zip_sha = sha256_bytes(zip_tmp.read_bytes())
        sums_tmp.write_text(f"{zip_sha}  backup.zip\n")

        # 5. Atomic appearance: rename into the date dir only when everything exists.
        day_dir = BACKUPS / date
        day_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.rename(zip_tmp, day_dir / "backup.zip")
        os.rename(sums_tmp, day_dir / "SHA256SUMS")
        for path in day_dir.rglob("*"):
            os.chmod(path, 0o600)
        os.chmod(day_dir, 0o700)

        # 6. Hand to the deploy user for scp; rotation keeps the newest 3.
        for path in [BACKUPS, day_dir, *day_dir.rglob("*")]:
            os.chown(path, DEPLOY_UID, DEPLOY_GID)
        days = sorted(d.name for d in BACKUPS.iterdir() if d.is_dir() and DATE_RE.match(d.name))
        for stale in days[:-KEEP_SERVER] if len(days) > KEEP_SERVER else []:
            shutil.rmtree(BACKUPS / stale)

        zip_bytes = (day_dir / "backup.zip").stat().st_size
        print(
            "ОК: дата=%s тег=%s zip=%dБ база=%dБ media=%dБ services=%d clients=%d records=%d "
            "время=%.1fс" % (
                date, tag, zip_bytes, dump_bytes, media_bytes,
                rows["services"], rows["clients"], rows["records"], time.time() - t0,
            )
        )
    finally:
        os.umask(umask)
        for tmp in (dump_tmp, zip_tmp, sums_tmp):
            tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
