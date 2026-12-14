"""Prepare both databases before replacing the live files. Requires Python 3.9+."""
import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
import zipfile
from contextlib import closing
from pathlib import Path
from urllib.request import urlopen

from sync_words import ROOT, get, revision_data, sync_words


def release_database(target):
    release = json.loads(get("https://api.github.com/repos/osfans/MCPDict/releases/latest"))
    asset = next(a for a in release["assets"] if a["name"].lower().endswith(".apk"))
    print("下载", asset["name"], flush=True)
    digest = hashlib.sha256()
    with tempfile.TemporaryFile() as apk:
        with urlopen(asset["browser_download_url"], timeout=180) as stream:
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
                apk.write(chunk)
        if apk.tell() != asset["size"] or (asset.get("digest") and
                "sha256:" + digest.hexdigest() != asset["digest"]):
            raise ValueError("APK 大小或 SHA256 校验失败")
        with zipfile.ZipFile(apk) as archive, archive.open("assets/databases/mcpdict.db") as src:
            with target.open("wb") as dest:
                shutil.copyfileobj(src, dest)


def build_database(target):
    image = "mcpdict-builder"
    subprocess.run(["docker", "build", "--build-arg", f"TIMESTAMP={int(time.time())}",
                    "-f", "scripts/mcpdict_builder.dockerfile", "-t", image, "."], cwd=ROOT, check=True)
    container = subprocess.check_output(["docker", "create", image], text=True).strip()
    try:
        subprocess.run(["docker", "cp", container + ":/export/database/mcpdict.db", target], check=True)
    finally:
        subprocess.run(["docker", "rm", container], check=True)


def apply_coordinates(db, rev, details):
    # The APK and upstream tables are released independently. A renamed short
    # name can only fall back to a unique full language name.
    by_language = {}
    for item in details.values():
        language = item["語言"]
        by_language[language] = None if language in by_language else item
    changes = []
    for rowid, name, language, previous in db.execute("SELECT rowid,簡稱,語言,經緯度 FROM info"):
        item = details.get(name) or (language and by_language.get(language))
        if not item:
            if previous:
                raise ValueError(f"字表坐标无法核对: {name}")
            continue
        value = item["經緯度"]
        if previous != value:
            changes.append((value, rowid))
    if not db.execute("SELECT 1 FROM mcpdict LIMIT 1").fetchone():
        raise ValueError("字表为空")
    with db:
        db.executemany("UPDATE info SET 經緯度=? WHERE rowid=?", changes)
        db.execute("CREATE TABLE IF NOT EXISTS site_coordinates(system TEXT, revision TEXT)")
        db.execute("DELETE FROM site_coordinates")
        db.execute("INSERT INTO site_coordinates VALUES ('WGS84',?)", (rev,))
    print(f"字表坐标 WGS-84，更新 {len(changes)} 项", flush=True)


def refresh(directory, prepare):
    directory.mkdir(parents=True, exist_ok=True)
    chars = (directory / "mcpdict.db").resolve()
    words = (directory / "wordlists.sqlite").resolve()
    with tempfile.TemporaryDirectory(dir=chars.parent) as c, tempfile.TemporaryDirectory(dir=words.parent) as w:
        new_chars, new_words = Path(c) / chars.name, Path(w) / words.name
        prepare(new_chars)
        rev, details = revision_data()
        with closing(sqlite3.connect(new_chars)) as db:
            apply_coordinates(db, rev, details)
        if words.exists():
            with closing(sqlite3.connect(words)) as src, closing(sqlite3.connect(new_words)) as dest:
                src.backup(dest)
        sync_words(new_words, rev, details)
        for path in (new_chars, new_words):
            with closing(sqlite3.connect(path)) as db:
                if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise ValueError(f"数据库校验失败: {path.name}")
        # Keep the old file available for rollback if the second rename fails.
        backup = Path(w) / "previous.sqlite"
        if words.exists():
            os.link(words, backup)
        new_words.replace(words)
        try:
            new_chars.replace(chars)
        except OSError:
            if backup.exists():
                backup.replace(words)
            else:
                words.unlink()
            raise
        print(f"字表与词表同步完成，坐标及词表版本 {rev}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, default=ROOT / "src/database")
    parser.add_argument("--build", action="store_true", help="使用 Docker 从源码构建字表")
    args = parser.parse_args()
    refresh(args.output_dir, build_database if args.build else release_database)
