#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把本机 music/ 曲库同步成 GitHub Pages 的静态云端曲库 docs/cloud/。

文件名统一改成 ASCII 安全的 t0001.mp3 之类，避免中文/俄文/emoji 在 URL 上出问题；
真实歌名、歌手、时长、封面、歌词都写进 library.json。
云端（GitHub Actions）新增的条目会被保留，不会被本机同步覆盖。
"""
from __future__ import annotations

import datetime
import glob
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import core  # noqa: E402

MUSIC = os.path.join(ROOT, "music")
DOCS = os.path.join(ROOT, "docs")
CLOUD = os.path.join(DOCS, "cloud")
MEDIA = os.path.join(CLOUD, "media")
LIB = os.path.join(CLOUD, "library.json")
for d in (MEDIA, os.path.join(CLOUD, "covers"), os.path.join(CLOUD, "lyrics")):
    os.makedirs(d, exist_ok=True)


def meta() -> dict:
    try:
        return json.load(open(os.path.join(MUSIC, "meta.json"), encoding="utf-8"))
    except Exception:
        return {}


def existing_cloud_items() -> list:
    """保留云端（Actions）产生的条目；本地条目的旧文件先清掉再重建。"""
    try:
        d = json.load(open(LIB, encoding="utf-8"))
        old = d.get("items", [])
    except Exception:
        old = []
    keep = [x for x in old if x.get("origin") == "cloud"]
    keep_names = {x.get("name") for x in keep}
    for x in old:
        if x.get("origin") == "cloud" or x.get("name") in keep_names:
            continue
        for rel in (x.get("url"), x.get("cover"), x.get("lyrics")):
            if rel and rel.startswith("cloud/"):
                p = os.path.join(DOCS, rel)
                if os.path.isfile(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass
    return keep


def next_number(used: set) -> int:
    for p in glob.glob(os.path.join(MEDIA, "t*.*")):
        m = re.search(r"t(\d+)", os.path.basename(p))
        if m:
            used.add(int(m.group(1)))
    n = max(used or {0}) + 1
    used.add(n)
    return n


def main() -> int:
    idx = meta()
    items = existing_cloud_items()
    used = {int(m.group(1)) for x in items for m in [re.search(r"t(\d+)", x.get("name", ""))] if m}
    now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    count = 0
    for kind, ext in (("mp3", ".mp3"), ("mp4", ".mp4")):
        for src in sorted(glob.glob(os.path.join(MUSIC, kind, "*" + ext))):
            if os.path.getsize(src) < 10240:
                continue
            key = os.path.splitext(os.path.basename(src))[0]
            m = idx.get(key, {}) or {}
            title = m.get("title") or key
            song, singer = m.get("song"), m.get("singer")
            if not song:
                song, singer = core.parse_song(title, m.get("author", ""))
            stem = "t%04d" % next_number(used)
            rel = "cloud/media/%s%s" % (stem, ext)
            shutil.copyfile(src, os.path.join(DOCS, rel))
            cover, lyrics = "", ""
            cand = [os.path.join(MUSIC, "covers", m.get("cover") or ""),
                    os.path.join(MUSIC, "covers", core.safe_name(title) + ".jpg")]
            for c in cand:
                if c and os.path.isfile(c):
                    cover = "cloud/covers/%s.jpg" % stem
                    shutil.copyfile(c, os.path.join(DOCS, cover))
                    break
            cand_lrc = [os.path.join(MUSIC, "mp3", key + ".lrc"),
                        os.path.join(MUSIC, kind, key + ".lrc")]
            for l in cand_lrc:
                if os.path.isfile(l) and os.path.getsize(l) > 8:
                    lyrics = "cloud/lyrics/%s.lrc" % stem
                    shutil.copyfile(l, os.path.join(DOCS, lyrics))
                    break
            items.append({
                "id": kind + ":" + stem, "kind": kind, "name": stem, "file": stem + ext,
                "title": title, "author": m.get("author", ""), "song": song or title,
                "singer": singer or "", "bvid": m.get("bvid", ""),
                "duration": m.get("duration", 0), "size": os.path.getsize(src),
                "cover": cover, "lyrics": lyrics, "url": rel,
                "added": now, "origin": "local",
            })
            count += 1
            print("  +", rel, title[:48], "%.1f MB" % (os.path.getsize(src) / 1048576))
    items.sort(key=lambda x: x.get("added", ""), reverse=True)
    with open(LIB, "w", encoding="utf-8") as f:
        json.dump({"updated": now, "items": items}, f, ensure_ascii=False, indent=1)
    print("云端曲库：本机同步 %d 条，总计 %d 条 → %s" % (count, len(items), LIB))
    return 0


if __name__ == "__main__":
    sys.exit(main())
