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
import subprocess
import traceback
import urllib.request
from urllib.request import Request, urlopen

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


# ---------------------------------------------------------------- B 站官方流直连
# 云端 runner 在境外，yt-dlp 抓视频网页会被 B 站 412 风控；但 api.bilibili.com
# 的 view / playurl 接口可用，所以走官方 playurl 拿 DASH 流再交给 ffmpeg 转码。
def stream_urls(item: dict) -> dict:
    bvid = item.get("bvid", "")
    cid = item.get("cid") or 0
    if not cid and bvid:
        try:
            cid = (core.video_meta(bvid).get("data") or {}).get("cid", 0)
        except Exception as e:
            log("  view 接口失败:", e)
    if not bvid or not cid:
        return {}
    url = ("https://api.bilibili.com/x/player/playurl?bvid=%s&cid=%s"
           "&qn=16&fnval=16&fnver=0&fourk=0" % (bvid, cid))
    try:
        d = core.api_json(url, timeout=30)
    except Exception as e:
        log("  playurl 失败:", e)
        return {}
    if d.get("code") != 0:
        log("  playurl 返回:", d.get("code"), d.get("message"))
        return {}
    dash = (d.get("data") or {}).get("dash") or {}
    audios = dash.get("audio") or []
    videos = [v for v in (dash.get("video") or [])
              if str(v.get("codecs", "")).startswith("avc") and v.get("width", 9999) <= 854]
    a = max(audios, key=lambda x: x.get("bandwidth", 0)) if audios else None
    v = max(videos, key=lambda x: (x.get("width", 0), x.get("bandwidth", 0))) if videos else None
    def urls(x):
        return [u for u in ([x.get("baseUrl") or x.get("base_url")] +
                            (x.get("backupUrl") or x.get("backup_url") or [])) if u] if x else []
    return {"audio": urls(a), "video": urls(v), "cid": cid}


def fetch_stream(urls: list, dst: str) -> str:
    h = dict(core.BILI_HEADERS)
    ck = core.ensure_visitor_cookie()
    if ck:
        h["Cookie"] = ck
    h["Range"] = "bytes=0-"          # B 站 CDN 对不带 Range 的请求常直接拒绝
    # 同一条流在不同镜像上的签名通用，境外某些镜像被风控时换一个可能就通
    mirrors = ("upos-sz-mirrorcos", "upos-sz-mirrorzos", "upos-sz-mirrorbd",
               "upos-sz-mirrorhw", "upos-sz-mirrorali", "upos-sz-mirrorcoso1")
    cand = []
    for u in urls:
        cand.append(u)
        for m in mirrors:
            for old in mirrors:
                if old in u and old != m:
                    cand.append(u.replace(old, m, 1))
                    break
    seen = set()
    for u in cand:
        if u in seen:
            continue
        seen.add(u)
        try:
            with urlopen(Request(u, headers=h), timeout=90) as r, open(dst, "wb") as f:
                while True:
                    chunk = r.read(262144)
                    if not chunk:
                        break
                    f.write(chunk)
            if os.path.isfile(dst) and os.path.getsize(dst) > 10240:
                return dst
        except Exception as e:
            log("  流线路不可用:", str(e)[:80])
    raise RuntimeError("所有 CDN 线路均不可用（境外 IP 被 B 站风控）")


def short_visual(item: dict, mp3: str, cover: str) -> str:
    """云端专用：生成 120 秒 / 480P 的轻量带画面视频。

    core.make_visual_mp4 会按整首音频长度生成 720P 视频，遇到 1 小时的
    学习 BGM 会跑满半小时并产出上百 MB（GitHub 单文件上限 100MB），
    所以云端统一做短版：封面 + 动态波形，约 8–12MB。
    """
    ff = core.ffmpeg_exe()
    dst = os.path.join(core.sub_dir("tmp"), "vis_%s.mp4" % next_stem())
    if cover and os.path.isfile(cover):
        fc = ("[0:v]scale=854:480:force_original_aspect_ratio=increase,crop=854:480,"
              "boxblur=10:2,eq=brightness=-0.15[bg];"
              "[1:a]showwaves=s=800x160:mode=cline:colors=0x7ee8fa|0x4a90e2,"
              "format=rgba[wv];[bg][wv]overlay=27:300[v]")
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-loop", "1",
               "-framerate", "20", "-i", cover, "-i", mp3,
               "-filter_complex", fc, "-map", "[v]", "-map", "1:a"]
    else:
        fc = ("[1:a]showwaves=s=800x200:mode=cline:colors=0x7ee8fa|0x4a90e2,"
              "format=rgba[wv];[0:v][wv]overlay=27:140[v]")
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
               "-i", "color=c=0x101828:s=854:480:r=20", "-i", mp3,
               "-filter_complex", fc, "-map", "[v]", "-map", "1:a"]
    cmd += ["-t", "120", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
            "-shortest", "-movflags", "+faststart", dst]
    r = subprocess.run(cmd, capture_output=True, text=True, errors="ignore", timeout=600)
    if r.returncode != 0 or not os.path.isfile(dst):
        raise RuntimeError("短版可视化生成失败: " + (r.stderr or "")[-200:])
    return dst


def direct_download(item: dict, kind: str, streams: dict) -> str:
    ff = core.ffmpeg_exe()
    name = core.safe_name(item.get("title", "song"))
    ext = ".mp3" if kind == "mp3" else ".mp4"
    dst = os.path.join(core.sub_dir(kind), name + ext)
    if os.path.isfile(dst) and os.path.getsize(dst) > 10240:
        return dst
    work = core.sub_dir("tmp")
    a = os.path.join(work, "c_%s_a.m4s" % name[:12])
    v = os.path.join(work, "c_%s_v.m4s" % name[:12])
    if kind == "mp3":
        fetch_stream(streams["audio"], a)
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-i", a, "-vn",
               "-id3v2_version", "3", "-c:a", "libmp3lame", "-b:a", "192k",
               "-metadata", "title=" + item.get("title", ""),
               "-metadata", "artist=" + item.get("author", ""),
               "-metadata", "album=BiliMusic", dst]
    else:
        if not streams.get("video"):
            raise RuntimeError("没有可用的视频流")
        fetch_stream(streams["video"], v)
        fetch_stream(streams["audio"], a)
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-i", v, "-i", a,
               "-map", "0:v", "-map", "1:a", "-c", "copy", "-movflags", "+faststart", dst]
    r = subprocess.run(cmd, capture_output=True, text=True, errors="ignore", timeout=900)
    if r.returncode != 0 or not os.path.isfile(dst):
        raise RuntimeError("ffmpeg 失败: " + (r.stderr or "")[-200:])
    for p in (a, v):
        try:
            os.remove(p)
        except OSError:
            pass
    core._finalize_sidecars(item, dst)
    return dst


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
        streams = stream_urls(it)
        if streams.get("audio"):
            log("  官方流就绪：音频 %d 条线路 / 视频 %d 条线路" %
                (len(streams.get("audio", [])), len(streams.get("video", []))))
        def grab(kind):
            if streams.get("audio"):
                try:
                    return direct_download(it, kind, streams)
                except Exception as e:
                    log("  官方流直连失败，回退 yt-dlp:", str(e)[:160])
            return core.download_mp3(it, hook) if kind == "mp3" else core.download_mp4(it, hook)
        mp3 = mp4 = ""
        try:
            if "mp3" in kinds:
                mp3 = grab("mp3")
        except Exception as e:
            log("  MP3 失败:", e)
        try:
            if "mp4" in kinds:
                mp4 = grab("mp4")
        except Exception as e:
            log("  MP4 失败:", e)
        # 歌词/封面（即使没选也顺手从 core 的 sidecar 里拿）
        base_media = mp3 or mp4
        cover, lrc = sidecars(it, base_media) if base_media else ("", "")
        visual = ""
        if "visual" in kinds and mp3 and not (mp4 and "mp4" in kinds):
            try:
                visual = short_visual(it, mp3, cover)
                log("  短版带画面视频已生成")
            except Exception as e:
                log("  可视化失败:", e)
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
