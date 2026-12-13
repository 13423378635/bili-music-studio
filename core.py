#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BiliMusic Studio 核心层：解析、下载、歌词、可视化、媒体库、任务队列。

只依赖 Python 标准库 + yt-dlp + ffmpeg（本机已内置，缺失时自动补装）。
供 app.py（本地 HTTP 服务 / 网页版 / 电脑版）调用。
"""
from __future__ import annotations

import glob
import html
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urlencode, urlparse, parse_qs
from urllib.request import Request, urlopen

APP_NAME = "BiliMusic Studio"
APP_VER = "1.0.0"
FROZEN = bool(getattr(sys, "frozen", False))
# 打包成 EXE 后：资源（web/、ffmpeg）在解压出来的 _MEIPASS，配置与音乐写在 EXE 旁边
RES_ROOT = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__))) if FROZEN \
    else os.path.dirname(os.path.abspath(__file__))
APP_ROOT = os.path.dirname(os.path.abspath(sys.executable)) if FROZEN else RES_ROOT
ROOT = RES_ROOT
DEFAULT_DATA = os.path.join(APP_ROOT, "music")
CONFIG_PATH = os.path.join(APP_ROOT, "config.json")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
BILI_HEADERS = {"User-Agent": UA, "Referer": "https://www.bilibili.com/",
                "Accept": "application/json, text/plain, */*"}

BV_RE = re.compile(r"BV[0-9A-Za-z]{10}")
ILLEGAL = re.compile(r'[\\/:*?"<>|\r\n\t]')
TAG_RE = re.compile(r"<[^>]+>")

DEFAULT_CONFIG = {
    "data_dir": DEFAULT_DATA,
    "quality": "1080",          # 视频清晰度 1080 / 720 / 480 / best
    "audio_bitrate": "192",     # MP3 码率
    "concurrent": 2,            # 同时下载数
    "auto_lyrics": True,        # 自动找歌词
    "auto_visual": False,       # 下 MP3 时顺带生成带画面的可视化 MP4
    "cloud_auto_pull": True,    # 云端曲库出现新歌时自动取回到本机 music/
}

_state_lock = threading.RLock()
_config = None
_visitor_cookie = ""
_ydl_module = None
_ffmpeg = None

# ---------------------------------------------------------------- 配置


def config() -> dict:
    global _config
    with _state_lock:
        if _config is None:
            cfg = dict(DEFAULT_CONFIG)
            try:
                with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                    cfg.update(json.load(f))
            except Exception:
                pass
            _config = cfg
        return dict(_config)


def save_config(patch: dict) -> dict:
    global _config
    with _state_lock:
        cfg = config()
        for k, v in patch.items():
            if k in DEFAULT_CONFIG:
                cfg[k] = v
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        _config = cfg
        for name in ("mp3", "mp4", "covers", "lyrics", "tmp"):
            os.makedirs(os.path.join(cfg["data_dir"], name), exist_ok=True)
        return dict(cfg)


def data_dir() -> str:
    return os.path.abspath(config()["data_dir"])


def sub_dir(name: str) -> str:
    p = os.path.join(data_dir(), name)
    os.makedirs(p, exist_ok=True)
    return p


# ---------------------------------------------------------------- 环境


def ydl_module():
    """优先 import yt_dlp；缺失时自动 pip 安装一次。"""
    global _ydl_module
    if _ydl_module is not None:
        return _ydl_module
    try:
        import yt_dlp  # noqa
        _ydl_module = yt_dlp
    except ImportError:
        if FROZEN:          # EXE 内没有 pip，依赖必须已打包
            return None
        try:
            subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-U", "yt-dlp"],
                           check=True, timeout=180, capture_output=True)
            import yt_dlp  # noqa
            _ydl_module = yt_dlp
        except Exception:
            _ydl_module = None
    return _ydl_module


def ffmpeg_exe() -> str:
    """找 ffmpeg：PATH → imageio-ffmpeg 内置 → 常见落盘位置。"""
    global _ffmpeg
    if _ffmpeg:
        return _ffmpeg
    if FROZEN:
        # PyInstaller 打包时二进制保留原文件名（ffmpeg-win-x86_64-vX.exe），
        # 所以用通配符找；同时兼容直接命名为 ffmpeg.exe 的情况。
        for d in (os.path.join(RES_ROOT, "bin"), os.path.join(APP_ROOT, "bin")):
            for c in sorted(glob.glob(os.path.join(d, "ffmpeg*.exe"))):
                if os.path.isfile(c):
                    _ffmpeg = c
                    return c
        _ffmpeg = ""
        return ""
    p = shutil.which("ffmpeg")
    if not p:
        try:
            import imageio_ffmpeg
            p = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            try:
                subprocess.run([sys.executable, "-m", "pip", "install", "-q", "imageio-ffmpeg"],
                               check=True, timeout=180, capture_output=True)
                import imageio_ffmpeg
                p = imageio_ffmpeg.get_ffmpeg_exe()
            except Exception:
                p = ""
    if not p:
        for c in glob.glob(os.path.expanduser("~/.cache/**/ffmpeg*.exe", recursive=True)) + \
                 glob.glob("C:/Program Files/ffmpeg/bin/ffmpeg.exe"):
            p = c
            break
    _ffmpeg = p or ""
    return _ffmpeg


def ffmpeg_has(encoder: str) -> bool:
    ff = ffmpeg_exe()
    if not ff:
        return False
    try:
        r = subprocess.run([ff, "-hide_banner", "-encoders"], capture_output=True,
                           text=True, errors="ignore", timeout=20)
        return encoder in (r.stdout or "")
    except Exception:
        return False


def doctor() -> dict:
    ydl = ydl_module()
    ff = ffmpeg_exe()
    return {
        "python": sys.version.split()[0],
        "yt_dlp": getattr(getattr(ydl, "version", None), "__version__", "") if ydl else "",
        "ffmpeg": ff,
        "mp3_encoder": ffmpeg_has("libmp3lame"),
        "h264_encoder": ffmpeg_has("libx264"),
        "data_dir": data_dir(),
        "ok": bool(ydl and ff),
    }


def http_get(url: str, headers: dict | None = None, timeout: int = 20) -> str:
    h = dict(BILI_HEADERS)
    if _visitor_cookie:
        h["Cookie"] = _visitor_cookie
    if headers:
        h.update(headers)
    req = Request(url, headers=h)
    with urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", errors="replace")


def api_json(url: str, timeout: int = 20) -> dict:
    return json.loads(http_get(url, timeout=timeout))


def ensure_visitor_cookie():
    """B 站对裸请求返回 412，先领一个 buvid3/buvid4 访客指纹。"""
    global _visitor_cookie
    if _visitor_cookie:
        return _visitor_cookie
    try:
        d = api_json("https://api.bilibili.com/x/frontend/finger/spi").get("data", {})
        _visitor_cookie = "buvid3=%s; buvid4=%s" % (d.get("b_3", ""), d.get("b_4", ""))
    except Exception:
        _visitor_cookie = ""
    return _visitor_cookie


def clean_text(s: str) -> str:
    s = html.unescape(s or "")
    return TAG_RE.sub("", s).strip()


def safe_name(s: str, limit: int = 70) -> str:
    s = ILLEGAL.sub("_", clean_text(s)).strip(" ._")
    s = re.sub(r"\s+", " ", s)
    return (s[:limit] or "untitled").strip()


def fmt_duration(sec) -> str:
    try:
        sec = int(sec or 0)
    except Exception:
        return ""
    return "%02d:%02d" % (sec // 60, sec % 60) if sec < 3600 else \
           "%02d:%02d:%02d" % (sec // 3600, sec % 3600 // 60, sec % 60)


def _track(bvid="", title="", author="", duration=0, cover="", url="", cid=0,
           page=0, extra=None) -> dict:
    t = {"id": bvid or url, "bvid": bvid, "title": clean_text(title), "author": clean_text(author),
         "duration": int(duration or 0), "duration_text": fmt_duration(duration),
         "cover": cover, "url": url, "cid": cid, "page": page}
    if extra:
        t.update(extra)
    return t


# ---------------------------------------------------------------- 搜索 / 解析


def search(keyword: str, limit: int = 20) -> list:
    """关键词搜 B 站音乐视频；接口失败时用 yt-dlp 的 bilisearch 兜底。"""
    keyword = (keyword or "").strip()
    if not keyword:
        return []
    ensure_visitor_cookie()
    try:
        q = urlencode({"search_type": "video", "keyword": keyword, "page": 1,
                       "order": "totalrank"})
        d = api_json("https://api.bilibili.com/x/web-interface/search/type?" + q)
        if d.get("code") == 0:
            out = []
            for v in (d.get("data", {}).get("result") or [])[:limit]:
                bvid = v.get("bvid") or ""
                if not bvid:
                    continue
                dur = v.get("duration") or "0:0"
                try:
                    parts = [int(x) for x in str(dur).split(":")]
                    secs = parts[0] * 60 + parts[1] if len(parts) == 2 else parts[0]
                except Exception:
                    secs = 0
                pic = v.get("pic") or ""
                if pic.startswith("//"):
                    pic = "https:" + pic
                out.append(_track(bvid, v.get("title"), v.get("author"), secs, pic,
                                  "https://www.bilibili.com/video/" + bvid,
                                  extra={"description": clean_text(v.get("description", ""))[:120],
                                         "play": v.get("play", 0)}))
            if out:
                return out
    except Exception as e:
        print("[search] api failed:", e, file=sys.stderr)
    # 兜底
    try:
        ydl = ydl_module()
        if ydl:
            with ydl.YoutubeDL({"quiet": True, "extract_flat": True,
                                "playlistend": max(1, limit)}) as y:
                info = y.extract_info("bilisearch%d:%s" % (max(1, limit), keyword),
                                     download=False)
            return [_track((e.get("id") or ""), e.get("title"), e.get("uploader"),
                           e.get("duration"), e.get("thumbnail"), e.get("url") or
                           ("https://www.bilibili.com/video/" + str(e.get("id", ""))))
                    for e in (info.get("entries") or []) if e]
    except Exception as e:
        print("[search] fallback failed:", e, file=sys.stderr)
    return []


def resolve(target: str) -> list:
    """链接 / BV 号 / 关键词 / 分享文本 → 条目列表。合集、多P、UP主自动展开。"""
    target = (target or "").strip()
    if not target:
        return []
    m = BV_RE.search(target)
    if m:
        bv = m.group(0)
        q = parse_qs(urlparse(target).query)
        p = int(q.get("p", ["1"])[0]) if q.get("p", ["1"])[0].isdigit() else 1
        return _resolve_video(bv, p)
    if re.fullmatch(r"av\d+", target, re.I):
        return _resolve_by_ydl("https://www.bilibili.com/video/" + target)
    if "b23.tv" in target or ("bilibili.com" in target):
        url = "https://" + target.split("https://")[-1] if not target.startswith("http") else target
        u = re.search(r"https?://[^\s，,】]+", target)
        url = u.group(0) if u else url
        if "b23.tv" in url:
            try:
                r = Request(url, headers={"User-Agent": UA})
                with urlopen(r, timeout=15) as resp:
                    url = resp.geturl()
            except Exception:
                pass
        m2 = BV_RE.search(url)
        if m2:
            q = parse_qs(urlparse(url).query)
            p = int(q.get("p", ["1"])[0]) if q.get("p", ["1"])[0].isdigit() else 1
            return _resolve_video(m2.group(0), p)
        return _resolve_by_ydl(url)
    return search(target)


def _resolve_by_ydl(url: str, limit: int = 60) -> list:
    ydl = ydl_module()
    if not ydl:
        return []
    try:
        with ydl.YoutubeDL({"quiet": True, "extract_flat": True, "playlistend": limit,
                            "ignoreerrors": True}) as y:
            info = y.extract_info(url, download=False)
        if not info:
            return []
        entries = info.get("entries") or [info]
        out = []
        for e in entries:
            if not e:
                continue
            eid = str(e.get("id") or "")
            m = BV_RE.search(eid) or BV_RE.search(str(e.get("url") or ""))
            out.append(_track(m.group(0) if m else "", e.get("title"), e.get("uploader"),
                              e.get("duration"), e.get("thumbnail"),
                              e.get("url") or e.get("webpage_url") or url))
        return out
    except Exception as e:
        print("[resolve] ydl failed:", e, file=sys.stderr)
        return []


def video_meta(bvid: str) -> dict:
    ensure_visitor_cookie()
    return api_json("https://api.bilibili.com/x/web-interface/view?bvid=" + bvid)


def _resolve_video(bvid: str, page: int = 1) -> list:
    """单视频/多P：官方 API 拿标题、封面、UP主、分P列表，最完整。"""
    try:
        d = video_meta(bvid)
        if d.get("code") != 0 or not d.get("data"):
            raise RuntimeError(str(d.get("message")))
        v = d["data"]
        pages = v.get("pages") or []
        cover = v.get("pic") or ""
        author = v.get("owner", {}).get("name", "")
        if len(pages) > 1:
            out = []
            for i, pg in enumerate(pages[:100], 1):
                out.append(_track(bvid, pg.get("part") or v.get("title"), author,
                                  pg.get("duration"), cover,
                                  "https://www.bilibili.com/video/%s?p=%d" % (bvid, i),
                                  cid=pg.get("cid", 0), page=i,
                                  extra={"album": clean_text(v.get("title"))}))
            return out
        return [_track(bvid, v.get("title"), author, v.get("duration"), cover,
                      "https://www.bilibili.com/video/" + bvid,
                      cid=v.get("cid", 0), page=1,
                      extra={"description": clean_text(v.get("desc", ""))[:200]})]
    except Exception as e:
        print("[view] failed:", e, file=sys.stderr)
        return _resolve_by_ydl("https://www.bilibili.com/video/" + bvid)


# ---------------------------------------------------------------- 歌词


def parse_song(title: str, author: str = "") -> tuple:
    """从 B 站标题里猜歌名和歌手。"""
    t = clean_text(title)
    t = re.sub(r"[【\[（(].*?(无损|音质|Hi-Res|4K|歌词|纯享|MV|官方|完整版|动态|字幕).*?[】\]）)]",
               " ", t, flags=re.I)
    m = re.search(r"《([^》]+)》", t)
    name = m.group(1) if m else ""
    singer = ""
    if not name:
        parts = re.split(r"\s+[-—–~|]\s+|\s+-\s+", t)
        if len(parts) >= 2:
            name, singer = parts[0].strip(), parts[-1].strip()
            # 「歌手 - 歌名」也很常见：前半段命中 UP 主/歌手时交换
            if author and (author in name or name in author) and \
               not (author in singer or singer in author):
                name, singer = singer, name
    if not singer:
        m2 = re.search(r"[-—–]\s*(?:演唱|cover|Cover|翻唱)?\s*[:：]?\s*([\w\u4e00-\u9fa5·\s]{2,20})", t)
        if m2:
            singer = m2.group(1).strip()
    name = re.sub(r"^(?:【|\[)?(?:纯音乐|音乐|歌曲)(?:】|\])?\s*", "", name or t).strip()
    name = re.sub(r"\s*(?:官方)?(?:MV|mv|版|歌词版|完整版|纯享版|无损|Hi-Res).*$", "", name).strip()
    name = re.sub(r"\s*[（(【\[][^）)】\]]*[）)】\]]\s*$", "", name).strip()
    return (name[:60] or t[:60]), (singer or author or "")[:40]


def fetch_bili_subtitle(bvid: str, cid: int) -> str:
    """B 站 CC 字幕 → LRC。"""
    if not bvid:
        return ""
    try:
        if not cid:
            cid = video_meta(bvid).get("data", {}).get("cid", 0)
        d = api_json("https://api.bilibili.com/x/player/v2?bvid=%s&cid=%s" % (bvid, cid))
        subs = (d.get("data") or {}).get("subtitle", {}).get("subtitles") or []
        if not subs:
            return ""
        u = subs[0].get("subtitle_url") or ""
        if u.startswith("//"):
            u = "https:" + u
        if not u.startswith("http"):
            u = "https://www.bilibili.com/" + u.lstrip("/")
        js = json.loads(http_get(u))
        lines = []
        for b in js.get("body", []):
            lines.append("[%02d:%05.2f]%s" % (int(b["from"]) // 60,
                                              float(b["from"]) % 60,
                                              clean_text(b.get("content", ""))))
        return "\n".join(lines)
    except Exception:
        return ""


def fetch_lrclib(name: str, artist: str = "") -> str:
    """免费公开歌词库 lrclib.net，返回同步歌词 LRC；失败返回纯文本歌词。"""
    if not name:
        return ""
    try:
        q = urlencode({"track_name": name, "artist_name": artist})
        d = api_json("https://lrclib.net/api/search?" + q, timeout=15)
        if isinstance(d, list):
            for item in d[:8]:
                if item.get("syncedLyrics"):
                    return item["syncedLyrics"]
            for item in d[:8]:
                if item.get("plainLyrics"):
                    return item["plainLyrics"]
    except Exception:
        pass
    try:
        d = api_json("https://lrclib.net/api/search?" + urlencode({"q": name}), timeout=15)
        if isinstance(d, list):
            for item in d[:8]:
                if item.get("syncedLyrics"):
                    return item["syncedLyrics"]
    except Exception:
        pass
    return ""


def local_lrc(base: str) -> str:
    for p in (base + ".lrc", os.path.join(sub_dir("lyrics"), os.path.basename(base) + ".lrc")):
        if os.path.isfile(p):
            try:
                return open(p, "r", encoding="utf-8-sig", errors="ignore").read()
            except Exception:
                pass
    return ""


def parse_lrc(text: str) -> list:
    out = []
    for raw in (text or "").splitlines():
        for mm in re.finditer(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]", raw):
            mn, sec, frac = mm.group(1), mm.group(2), mm.group(3)
            t = int(mn) * 60 + int(sec) + (float("0." + frac) if frac else 0)
            line = raw[mm.end():].split("[")[0].strip()
            if line:
                out.append({"time": round(t, 2), "text": line})
    out.sort(key=lambda x: x["time"])
    if not out and text.strip():
        return [{"time": 0.0, "text": s.strip()} for s in text.splitlines() if s.strip()]
    return out


def lyrics_for(track: dict | None = None, title: str = "", author: str = "",
               base: str = "") -> dict:
    """三级：本地 lrc → B 站字幕 → 免费歌词库。"""
    title = title or (track or {}).get("title", "")
    author = author or (track or {}).get("author", "")
    lrc = local_lrc(base) if base else ""
    source = "本地 LRC"
    if not lrc and track:
        lrc = fetch_bili_subtitle(track.get("bvid", ""), track.get("cid", 0))
        source = "B 站字幕"
    if not lrc and config().get("auto_lyrics", True):
        name, singer = parse_song(title, author)
        lrc = fetch_lrclib(name, singer)
        source = "在线歌词库"
    return {"source": source if lrc else "", "lrc": lrc, "lines": parse_lrc(lrc)}


def save_lrc(base: str, text: str):
    if not text:
        return
    try:
        with open(base + ".lrc", "w", encoding="utf-8") as f:
            f.write(text)
    except Exception:
        pass


# ---------------------------------------------------------------- 元数据索引


def index_path() -> str:
    return os.path.join(data_dir(), "meta.json")


def load_index() -> dict:
    try:
        with open(index_path(), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def update_index(key: str, patch: dict):
    with _state_lock:
        idx = load_index()
        idx.setdefault(key, {}).update(patch)
        with open(index_path(), "w", encoding="utf-8") as f:
            json.dump(idx, f, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------- 任务队列

TASKS = OrderedDict()
_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bms")


def _task(tid: str, **kw):
    with _state_lock:
        t = TASKS.get(tid)
        if t:
            t.update(kw)
            t["updated"] = time.time()


def task_list() -> list:
    with _state_lock:
        return [dict(t) for t in TASKS.values()][-80:]


def clear_finished() -> int:
    with _state_lock:
        ids = [k for k, v in TASKS.items() if v["status"] in ("done", "error")]
        for k in ids:
            del TASKS[k]
        return len(ids)


def submit_job(kinds: list, items: list, label: str = "") -> list:
    ids = []
    for it in items:
        tid = uuid.uuid4().hex[:10]
        with _state_lock:
            TASKS[tid] = {"id": tid, "title": it.get("title", ""), "bvid": it.get("bvid", ""),
                          "cover": it.get("cover", ""), "kinds": kinds, "status": "queued",
                          "progress": 0, "message": "排队中", "files": [], "label": label,
                          "created": time.time(), "updated": time.time()}
            if len(TASKS) > 200:
                TASKS.popitem(last=False)
        _POOL.submit(_run_job, tid, kinds, it)
        ids.append(tid)
    return ids


def _run_job(tid: str, kinds: list, item: dict):
    _task(tid, status="running", message="开始处理", progress=2)
    files = []
    try:
        for n, kind in enumerate(kinds):
            base_pct = int(100 * n / max(1, len(kinds)))
            def hook(d):
                if d.get("status") == "downloading":
                    pct = d.get("_percent_str", "").strip().replace("%", "")
                    try:
                        p = float(pct)
                        _task(tid, progress=base_pct + int(p / max(1, len(kinds))),
                              message="下载中 %s%%" % pct)
                    except Exception:
                        pass
                elif d.get("status") == "finished":
                    _task(tid, message="转码 / 整理中")
            out, msg = _do_kind(kind, item, hook)
            if out:
                files.append({"kind": kind, "path": out})
                _task(tid, message=msg or "完成")
        _task(tid, status="done", progress=100, message="完成", files=files)
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        _task(tid, status="error", message=str(e)[:300], files=files)


def _do_kind(kind: str, item: dict, hook) -> tuple:
    if kind == "mp3":
        return download_mp3(item, hook), "MP3 已就绪"
    if kind == "mp4":
        return download_mp4(item, hook), "MP4 已就绪"
    if kind == "visual":
        return make_visual_mp4(item, hook), "可视化视频已就绪"
    if kind == "lyrics":
        base = existing_base(item)
        d = lyrics_for(track=item, base=base)
        if d["lrc"]:
            save_lrc(base or os.path.join(sub_dir("lyrics"), safe_name(item.get("title", "song"))),
                     d["lrc"])
            return base + ".lrc" if base else "", "歌词已保存（%s）" % d["source"]
        return "", "未找到歌词"
    raise RuntimeError("未知任务类型: " + str(kind))


def existing_base(item: dict) -> str:
    name = safe_name(item.get("title", ""))
    for d, ext in (("mp3", ".mp3"), ("mp4", ".mp4")):
        p = os.path.join(sub_dir(d), name + ext)
        if os.path.isfile(p):
            return p[:-4]
    return os.path.join(sub_dir("mp3"), name)


def _ydl_base_opts(hook) -> dict:
    return {"quiet": True, "no_warnings": True, "noprogress": True,
            "ffmpeg_location": ffmpeg_exe() or None,
            "retries": 8, "fragment_retries": 8, "concurrent_fragments": 4,
            "socket_timeout": 30, "progress_hooks": [hook],
            "http_headers": {"User-Agent": UA, "Referer": "https://www.bilibili.com/"},
            "ignoreerrors": False}


def _cookies_arg() -> dict:
    # 只读取本机浏览器登录态（可选），用于 1080P+ / 字幕，不落盘不外传
    return {}


def download_mp3(item: dict, hook) -> str:
    """下载最佳音轨 → MP3（带 ID3 标签），顺带保存封面与歌词。"""
    ydl = ydl_module()
    if not ydl:
        raise RuntimeError("yt-dlp 未安装，执行 pip install yt-dlp 后重试")
    ff = ffmpeg_exe()
    if not ff:
        raise RuntimeError("未找到 ffmpeg")
    title = clean_text(item.get("title", "song"))
    author = clean_text(item.get("author", ""))
    name = safe_name(title)
    dst = os.path.join(sub_dir("mp3"), name + ".mp3")
    if os.path.isfile(dst) and os.path.getsize(dst) > 10240:
        _finalize_sidecars(item, dst)
        return dst
    tmp = sub_dir("tmp")
    work = os.path.join(tmp, uuid.uuid4().hex[:8])
    os.makedirs(work, exist_ok=True)
    try:
        opts = _ydl_base_opts(hook)
        opts.update({"format": "ba/bestaudio/best", "outtmpl": work + "/audio.%(ext)s",
                     "writethumbnail": True, "postprocessors": []})
        with ydl.YoutubeDL(opts) as y:
            y.download([item["url"]])
        src = ""
        for p in sorted(glob.glob(work + "/audio.*")):
            if not p.endswith((".jpg", ".png", ".webp")) and os.path.getsize(p) > 10240:
                src = p
        if not src:
            raise RuntimeError("没拿到音频流（可能是会员/下架内容）")
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vn",
               "-id3v2_version", "3"]
        if ffmpeg_has("libmp3lame"):
            cmd += ["-c:a", "libmp3lame", "-b:a", config()["audio_bitrate"] + "k"]
        else:
            cmd += ["-c:a", "libshine"] if ffmpeg_has("libshine") else ["-c:a", "copy"]
        cmd += ["-metadata", "title=" + title, "-metadata", "artist=" + author,
                "-metadata", "album=BiliMusic", dst]
        r = subprocess.run(cmd, capture_output=True, text=True, errors="ignore", timeout=900)
        if r.returncode != 0 or not os.path.isfile(dst):
            raise RuntimeError("MP3 转码失败: " + (r.stderr or "")[-200:])
        cover = _save_cover(item, work, dst[:-4])
        if cover and ffmpeg_has("mjpeg"):
            tagged = dst + ".tmp.mp3"
            rr = subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error", "-i", dst,
                                 "-i", cover, "-map", "0:a", "-map", "1:v", "-c", "copy",
                                 "-id3v2_version", "3", "-disposition:v", "attached_pic",
                                 tagged], capture_output=True, timeout=120)
            if rr.returncode == 0 and os.path.isfile(tagged):
                os.replace(tagged, dst)
        _finalize_sidecars(item, dst)
        return dst
    finally:
        shutil.rmtree(work, ignore_errors=True)


def download_mp4(item: dict, hook) -> str:
    """下载 H.264 MP4（音视频合并），默认 1080P。"""
    ydl = ydl_module()
    if not ydl:
        raise RuntimeError("yt-dlp 未安装")
    q = config().get("quality", "1080")
    res = {"1080": "[width<=1920][height<=1920]", "720": "[width<=1280][height<=1280]",
           "480": "[width<=854][height<=854]", "best": ""}.get(q, "")
    name = safe_name(item.get("title", "video"))
    dst = os.path.join(sub_dir("mp4"), name + ".mp4")
    if os.path.isfile(dst) and os.path.getsize(dst) > 102400:
        return dst
    fmt = "bv*[vcodec^=avc1]%s+ba/bv*%s+ba/best[ext=mp4]/best" % (res, res)
    tmpl = os.path.join(sub_dir("tmp"), uuid.uuid4().hex[:8] + ".%(ext)s")
    opts = _ydl_base_opts(hook)
    opts.update({"format": fmt, "merge_output_format": "mp4", "outtmpl": tmpl})
    with ydl.YoutubeDL(dict(opts)) as y:   # yt-dlp 会改写传入的 dict，传副本
        y.download([item["url"]])
    produced = glob.glob(tmpl.replace("%(ext)s", "*"))
    src = next((p for p in produced if p.lower().endswith((".mp4", ".mkv", ".webm"))), "")
    if not src:
        raise RuntimeError("没拿到视频文件（可能未登录只能下低清晰度，试试设置里改 720）")
    if src.lower().endswith(".mp4"):
        shutil.move(src, dst)
    else:
        ff = ffmpeg_exe()
        subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error", "-i", src,
                        "-c", "copy", dst], capture_output=True, timeout=900)
    for p in produced:
        try:
            os.remove(p)
        except Exception:
            pass
    if not os.path.isfile(dst):
        raise RuntimeError("MP4 合并失败")
    _finalize_sidecars(item, dst)
    return dst


def _save_cover(item: dict, work: str = "", base: str = "") -> str:
    """封面：已有本地 → yt-dlp 抓的缩略图 → info 里的 URL。"""
    dst = os.path.join(sub_dir("covers"), safe_name(item.get("title", "cover")) + ".jpg")
    if os.path.isfile(dst) and os.path.getsize(dst) > 1000:
        return dst
    for p in (glob.glob(work + "/*.jpg") + glob.glob(work + "/*.png") +
              glob.glob(work + "/*.webp")) if work else []:
        dst = os.path.join(sub_dir("covers"), safe_name(item.get("title", "cover")) + ".jpg")
        try:
            if p.lower().endswith(".jpg"):
                shutil.copy(p, dst)
            else:
                ff = ffmpeg_exe()
                if ff and subprocess.run([ff, "-y", "-hide_banner", "-loglevel", "error",
                                         "-i", p, dst], capture_output=True).returncode == 0:
                    pass
                else:
                    shutil.copy(p, dst)
            return dst
        except Exception:
            pass
    url = item.get("cover") or ""
    if url.startswith("http"):
        try:
            req = Request(url, headers={"User-Agent": UA, "Referer": "https://www.bilibili.com/"})
            with urlopen(req, timeout=20) as r:
                data = r.read()
            dst = os.path.join(sub_dir("covers"), safe_name(item.get("title", "cover")) + ".jpg")
            with open(dst, "wb") as f:
                f.write(data)
            return dst
        except Exception:
            pass
    return ""


def _finalize_sidecars(item: dict, media: str):
    """下载完成后补封面与歌词，并写入索引。"""
    base = os.path.splitext(media)[0]
    cover = _save_cover(item)
    name, singer = parse_song(item.get("title", ""), item.get("author", ""))
    d = lyrics_for(track=item, base=base)
    save_lrc(base, d["lrc"])
    update_index(safe_name(item.get("title", "")), {
        "title": item.get("title", ""), "author": item.get("author", ""),
        "bvid": item.get("bvid", ""), "cid": item.get("cid", 0), "url": item.get("url", ""),
        "song": name, "singer": singer,
        "cover": os.path.basename(cover) if cover else "",
        "lyrics_source": d["source"], "duration": item.get("duration", 0),
        "mp3": os.path.isfile(base + ".mp3"), "mp4": os.path.isfile(base + ".mp4"),
    })


def make_visual_mp4(item: dict, hook=None) -> str:
    """音频 → 带画面的视频：封面背景 + 实时频谱/波形 + 歌词字幕（可选）。"""
    ff = ffmpeg_exe()
    if not ff:
        raise RuntimeError("未找到 ffmpeg")
    name = safe_name(item.get("title", "song"))
    audio = os.path.join(sub_dir("mp3"), name + ".mp3")
    if not os.path.isfile(audio):
        download_mp3(item, hook or (lambda d: None))
    dst = os.path.join(sub_dir("mp4"), name + " - 可视化.mp4")
    if os.path.isfile(dst) and os.path.getsize(dst) > 102400:
        _sync_visual_meta(name, dst)
        return dst
    cover = os.path.join(sub_dir("covers"), name + ".jpg")
    if not os.path.isfile(cover):
        _save_cover(item)
    vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"] \
        if ffmpeg_has("libx264") else ["-c:v", "mpeg4", "-q:v", "4"]
    if os.path.isfile(cover):
        fc = ("[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,"
              "boxblur=12:2,eq=brightness=-0.18[bg];"
              "[1:a]showwaves=s=1200x200:mode=cline:colors=0x7ee8fa|0x4a90e2,"
              "format=rgba[wv];[bg][wv]overlay=40:470[v]")
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-loop", "1",
               "-framerate", "24", "-i", cover, "-i", audio,
               "-filter_complex", fc, "-map", "[v]", "-map", "1:a"]
    else:
        fc = ("color=c=0x101828:s=1280x720:r=24[bg];"
              "[0:a]showwaves=s=1200x360:mode=cline:colors=0x7ee8fa,"
              "format=rgba[wv];[bg][wv]overlay=40:180[v]")
        cmd = [ff, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
               "-i", "color=c=0x101828:s=1280x720:r=24", "-i", audio,
               "-filter_complex", fc, "-map", "[v]", "-map", "1:a"]
    cmd += vcodec + ["-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                     "-shortest", "-movflags", "+faststart", dst]
    r = subprocess.run(cmd, capture_output=True, text=True, errors="ignore", timeout=1800)
    if r.returncode != 0 or not os.path.isfile(dst):
        raise RuntimeError("可视化视频生成失败: " + (r.stderr or "")[-220:])
    _sync_visual_meta(name, dst)
    return dst


def _sync_visual_meta(name: str, dst: str):
    """让可视化 MP4 在曲库里也继承原曲的封面 / 歌词 / 元数据。"""
    try:
        meta = load_index().get(name, {})
        if meta:
            update_index(name + " - 可视化", dict(meta))
        lrc = os.path.join(sub_dir("mp3"), name + ".lrc")
        if os.path.isfile(lrc):
            shutil.copy(lrc, os.path.splitext(dst)[0] + ".lrc")
    except Exception:
        pass


# ---------------------------------------------------------------- 媒体库


def library() -> list:
    idx = load_index()
    out = []
    for folder, kind, ext in (("mp3", "mp3", ".mp3"), ("mp4", "mp4", ".mp4")):
        d = sub_dir(folder)
        for p in sorted(glob.glob(os.path.join(d, "*" + ext)), key=os.path.getmtime, reverse=True):
            base = os.path.splitext(p)[0]
            key = os.path.basename(base)
            meta = idx.get(key, {})
            cover = os.path.join(sub_dir("covers"), (meta.get("cover") or key + ".jpg"))
            out.append({
                "id": kind + ":" + os.path.basename(p),
                "kind": kind, "name": key, "file": os.path.basename(p),
                "title": meta.get("title") or key, "author": meta.get("author", ""),
                "song": meta.get("song", key), "singer": meta.get("singer", ""),
                "bvid": meta.get("bvid", ""), "duration": meta.get("duration", 0),
                "size": os.path.getsize(p), "mtime": int(os.path.getmtime(p)),
                "cover": "/media/covers/" + quote(os.path.basename(cover))
                         if os.path.isfile(cover) else "",
                "has_lyrics": os.path.isfile(base + ".lrc") or bool(meta.get("lyrics_source")),
                "url": "/media/%s/%s" % (kind, quote(os.path.basename(p))),
            })
    out.sort(key=lambda x: x["mtime"], reverse=True)
    return out


def read_lyrics(kind: str, filename: str) -> dict:
    base = os.path.join(sub_dir(kind), os.path.splitext(os.path.basename(filename))[0])
    idx = load_index().get(os.path.basename(base), {})
    text = local_lrc(base)
    if not text:
        d = lyrics_for(track={"bvid": idx.get("bvid", ""), "cid": idx.get("cid", 0),
                              "title": idx.get("title", ""), "author": idx.get("author", "")},
                       base=base)
        text = d["lrc"]
        save_lrc(base, text)
        if text:
            update_index(os.path.basename(base), {"lyrics_source": d["source"]})
    return {"source": (idx.get("lyrics_source") or "本地") if text else "",
            "lines": parse_lrc(text), "lrc": text}


def open_in_explorer(path: str = ""):
    p = os.path.abspath(path or data_dir())
    try:
        if sys.platform == "win32":
            os.startfile(p)  # noqa
        elif sys.platform == "darwin":
            subprocess.Popen(["open", p])
        else:
            subprocess.Popen(["xdg-open", p])
    except Exception:
        pass
