"""Refresh the local word lists used by the iOS WordFeed, one complete archive at a time."""
import csv
import hashlib
import io
import json
import sqlite3
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "src/database/wordlists.sqlite"
ATLAS = "https://dialects.yzup.top/api/vocabulary/search/"
CACHE = OUTPUT.parent / ".word-pages"
MAPPING = str.maketrans(json.loads((ROOT / "node_modules/tongwen-dict/dist/t2s-char.json").read_text()))
ALIASES = dict(pair.split(":") for pair in
               "禹州話:禹州 固原話:固原 天祝話:天祝 子洲磚廟話:子洲磚廟 合江話:合江 松桃漢話:松桃 達州話:達州 廣昌話:廣昌 廣州白話:廣州 中山庫充上方話:中山庫充 連城羅坊崗頭話:連城崗頭 臨武鎭南土話:臨武鎮南 臨武鎮南土話:臨武鎮南".split())


def get(url):
    for attempt in range(4):
        try:
            with urlopen(url, timeout=60) as response:
                return response.read()
        except (HTTPError, URLError, TimeoutError) as error:
            code = getattr(error, "code", 0)
            if attempt == 3 or (code and code < 500 and code != 429):
                raise
            delay = int(error.headers.get("Retry-After", 30)) if code == 429 else 2 ** attempt
            print(f"读取暂缓 (HTTP {code})，{delay} 秒后重试", flush=True)
            time.sleep(delay)


def atlas_rows(name, count):
    cache = CACHE / hashlib.sha256(name.encode()).hexdigest()
    cache.mkdir(parents=True, exist_ok=True)
    ids = set()
    page = 1
    more = True
    while more:
        file = cache / f"{count}-{page}.json"
        if page == 1 or not file.exists():
            params = urlencode(dict(locations=name, page=page, page_size=200, defer_total="true"))
            time.sleep(1.2)
            data = get(ATLAS + "entries?" + params)
            if page == 1 and file.exists() and data != file.read_bytes():
                for stale in cache.glob("*.json"):
                    stale.unlink()
        else:
            data = file.read_bytes()
        result = json.loads(data)
        items = result["items"]
        if result["page"] != page:
            raise ValueError(f"目录与词条数不符: {name} {page}")
        for item in items:
            if item["location_name"] != name:
                continue  # The API also returns locations whose names contain this name.
            if item["id"] in ids:
                raise ValueError(f"词条重复或语言点不符: {name} {page}")
            ids.add(item["id"])
            notes = dict.fromkeys(filter(None, [item["standard_word"], item["notes"]]))
            yield item["local_expression"], item["ipa"], " · ".join(notes), ""
        temp = file.with_suffix(".tmp")
        temp.write_bytes(data)
        temp.replace(file)
        more = result.get("has_more") if result.get("has_more") is not None else len(items) == 200
        page += 1
    if len(ids) != count:
        raise ValueError(f"{name}: 目录 {count}, 下载 {len(ids)}")


def install(db, source, name, point, fields, rows):
    key = source + "/" + name
    with db:
        db.execute("DELETE FROM words WHERE archive=?", (key,))
        db.executemany("INSERT INTO words VALUES (?,?,?,?,?,?)", (
            (key, *row, "\n".join(row).translate(MAPPING).lower()) for row in rows
        ))
        count = db.execute("SELECT count(*) FROM words WHERE archive=?", (key,)).fetchone()[0]
        if not count:
            raise ValueError(f"空词表: {key}")
        db.execute("INSERT OR REPLACE INTO archives VALUES (?,?,?,?,?)",
                   (key, source, point, json.dumps(fields, ensure_ascii=False), count))
    print(key, count, flush=True)


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(OUTPUT)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS archives(id TEXT PRIMARY KEY, source TEXT, point TEXT, metadata TEXT, count INTEGER);
        CREATE TABLE IF NOT EXISTS words(archive TEXT, head TEXT, ipa TEXT, note TEXT, spelling TEXT, searchable TEXT);
        CREATE INDEX IF NOT EXISTS word_archive ON words(archive);
    """)
    rev = json.loads(get("https://api.github.com/repos/osfans/MCPDict/commits/master"))["sha"]
    base = f"https://raw.githubusercontent.com/osfans/MCPDict/{rev}/wordtools/tables/"
    catalog = json.loads(get(base + quote("_詞表檔案.json")))
    names = {}
    for name, fields in catalog.items():
        names[name.translate(MAPPING)] = names[fields["語言"].translate(MAPPING)] = name
        saved = db.execute("SELECT metadata FROM archives WHERE id=?", ("MCPDict/" + name,)).fetchone()
        fields["sourceRevision"] = rev
        if saved and json.loads(saved[0]).get("sourceRevision") == rev:
            continue
        data = get(base + "data/" + quote(fields["文件名"]))
        reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), delimiter="\t")
        if next(reader) != ["詞語", "音標", "解釋", "拼音"]:
            raise ValueError(name)
        rows = dict.fromkeys(tuple(row) for row in reader if row and row[0])
        install(db, "MCPDict", name, name, fields, rows)
    points = json.loads(get(ATLAS + "map-points"))["points"]
    for fields in sorted(points, key=lambda p: p["entry_count"]):
        name = fields["location_name"]
        point = names.get(name.translate(MAPPING), ALIASES.get(name, name))
        # Finish network reads before opening the database write transaction.
        saved = db.execute("SELECT count FROM archives WHERE id=?", ("方音圖鑑/" + name,)).fetchone()
        if saved and saved[0] == fields["entry_count"]:
            continue
        rows = list(atlas_rows(name, fields["entry_count"]))
        install(db, "方音圖鑑", name, point, fields, rows)


if __name__ == "__main__":
    main()
