#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""云端下载任务：在 GitHub Actions 的 runner 上跑，不依赖用户的电脑。

复用 core.py 的解析 / 下载 / 转码 / 歌词能力，把产物以 ASCII 安全文件名
写入 docs/cloud/（GitHub Pages 会直接把它们发布出去），并生成 library.json。

任务来源（环境变量）：
  CLOUD_TARGET / CLOUD_KINDS / CLOUD_LIMIT      —— workflow_dispatch
  ISSUE_BODY 中的 <!--BILIMUSIC {...}-->        —— issues: opened
"""
from __future__ import annotations

import datetime
import glob
import json
import os
import re
import shutil
import sys
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import core  # noqa: E402

CLOUD = os.path.join(ROOT, "docs", "cloud")
MEDIA = os.path.join(CLOUD, "media")
COVERS = os.path.join(CLOUD, "covers")
LYRICS = os.path.join(CLOUD, "lyrics")
LIB = os.path.join(CLOUD, "library.json")
for d in (MEDIA, COVERS, LYRICS):
    os.makedirs(d, exist_ok=True)


def log(*a):
    print("[cloud]", *a, flush=True)


def task_from_env() -> dict:
    body = os.environ.get("ISSUE_BODY", "") or ""
    m = re.search(r"<!--BILIMUSIC\s+(\{.*?\})\s*-->", body, re.S)
    if m:
        try:
            return json.loads(m.group(1))
        except Exception as e:
            log("issue payload 解析失败:", e)
    return {
        "target": os.environ.get("CLOUD_TARGET", "").strip(),
        "kinds": [k for k in os.environ.get("CLOUD_KINDS", "mp3,visual,lyrics").split(",") if k],
        "limit": int(os.environ.get("CLOUD_LIMIT", "3") or 3),
    }


def load_lib() -> dict:
    try:
        with open(LIB, encoding="utf-8") as f:
            d = json.load(f)
        if isinstance(d.get("items"), list):
            return d
    except Exception:
        pass
    return {"updated": "", "items": []}


def save_lib(d: dict):
    d["updated"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    with open(LIB, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)


def next_stem() -> str:
    used = [int(m.group(1)) for p in glob.glob(os.path.join(MEDIA, "t*.*"))
            for m in [re.search(r"t(\d+)", os.path.basename(p))] if m]
    n = max(used or [0]) + 1
    return "t%04d" % n


def add_file(lib: dict, src: str, kind: str, item: dict, stem: str,
             cover_src: str = "", lrc_src: str = "") -> dict | None:
    if not src or not os.path.isfile(src) or os.path.getsize(src) < 1024:
        return None
    ext = os.path.splitext(src)[1].lower()
    rel_media = "cloud/media/%s%s" % (stem, ext)
    shutil.copyfile(src, os.path.join(ROOT, "docs", rel_media))
    cover, lyrics = "", ""
    if cover_src and os.path.isfile(cover_src):
        cover = "cloud/covers/%s.jpg" % stem
        shutil.copyfile(cover_src, os.path.join(ROOT, "docs", cover))
    if lrc_src and os.path.isfile(lrc_src) and os.path.getsize(lrc_src) > 8:
        lyrics = "cloud/lyrics/%s.lrc" % stem
        shutil.copyfile(lrc_src, os.path.join(ROOT, "docs", lyrics))
    name, singer = core.parse_song(item.get("title", ""), item.get("author", ""))
    rec = {
        "id": kind + ":" + stem,
        "kind": kind, "name": stem, "file": stem + ext,
        "title": item.get("title", stem), "author": item.get("author", ""),
        "song": name, "singer": singer, "bvid": item.get("bvid", ""),
        "duration": item.get("duration", 0), "size": os.path.getsize(src),
        "cover": cover, "lyrics": lyrics, "url": rel_media, "origin": "cloud",
        "added": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    }
    lib["items"] = [x for x in lib["items"] if not (x.get("id") == rec["id"])]
    lib["items"].insert(0, rec)
    log("  +", rec["title"][:40], kind, "%.1f MB" % (rec["size"] / 1048576))
    return rec


def sidecars(item: dict, media: str):
    base = os.path.splitext(media)[0]
    cover = os.path.join(core.sub_dir("covers"), core.safe_name(item.get("title", "")) + ".jpg")
    lrc = base + ".lrc"
    if not os.path.isfile(lrc):
        try:
            d = core.lyrics_for(track=item)
            if d.get("lrc"):
                core.save_lrc(base, d["lrc"])
        except Exception as e:
            log("  歌词获取失败:", e)
    return (cover if os.path.isfile(cover) else ""), (lrc if os.path.isfile(lrc) else "")


def hook(d):
    if d.get("status") == "finished":
        log("  下载完成", os.path.basename(str(d.get("filename", ""))))
    elif d.get("status") == "downloading" and d.get("_percent_str"):
        s = d["_percent_str"].strip()
        if s.endswith((".0%", "5%")):
            log("  ", s)


def run(task: dict) -> int:
    target = (task.get("target") or "").strip()
    kinds = [k for k in (task.get("kinds") or ["mp3"]) if k in ("mp3", "mp4", "visual", "lyrics")]
    limit = max(1, min(int(task.get("limit") or 3), 8))
    if not target:
        log("空任务，跳过")
        return 0
    if not kinds:
        kinds = ["mp3"]
    core.save_config({"quality": "480", "audio_bitrate": "192", "auto_visual": False})
    log("任务:", target[:80], "| 格式:", ",".join(kinds), "| 上限:", limit)
    log("ffmpeg:", core.ffmpeg_exe() or "缺失", "| yt-dlp:", bool(core.ydl_module()))

    items = core.resolve(target)
    if not items:
        log("没有解析到内容（B 站接口可能在云端受限），尝试 yt-dlp 直连")
        items = core._resolve_by_ydl(target if "bilibili.com" in target or "b23.tv" in target
                                     else "bilisearch%d:%s" % (limit, target), limit)
    items = items[:limit]
    log("解析到", len(items), "条")
    if not items:
        return 1

    lib = load_lib()
    added = 0
    for it in items:
        stem = next_stem()
        log("处理:", (it.get("title") or "")[:60])
        mp3 = mp4 = ""
        try:
            if "mp3" in kinds:
                mp3 = core.download_mp3(it, hook)
        except Exception as e:
            log("  MP3 失败:", e)
        try:
            if "mp4" in kinds:
                mp4 = core.download_mp4(it, hook)
        except Exception as e:
            log("  MP4 失败:", e)
        visual = ""
        if "visual" in kinds and mp3:
            try:
                visual = core.make_visual_mp4(it, hook)
                if visual and "mp4" in kinds and mp4 and os.path.isfile(mp4):
                    visual = ""   # 已有真视频就不重复塞可视化
            except Exception as e:
                log("  可视化失败:", e)
        # 歌词（即使没选也顺手从 core 的 sidecar 里拿）
        base_media = mp3 or mp4
        cover, lrc = sidecars(it, base_media) if base_media else ("", "")
        if "lyrics" not in kinds:
            lrc = ""
        for src, kind in ((mp3, "mp3"), (mp4, "mp4"), (visual, "mp4")):
            if src:
                s = stem if src in (mp3,) else next_stem()
                if add_file(lib, src, kind, it, s, cover, lrc if kind == "mp3" else ""):
                    added += 1
    save_lib(lib)
    log("完成：新增 %d 个文件，曲库共 %d 条" % (added, len(lib["items"])))
    return 0 if added else 1


if __name__ == "__main__":
    try:
        sys.exit(run(task_from_env()))
    except Exception:
        traceback.print_exc()
        sys.exit(2)
