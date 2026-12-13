#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BiliMusic Studio —— 一个后端，两种用法：
  电脑版：python app.py --desktop   （独立窗口，像桌面软件）
  网页版：python app.py --lan       （本机 / 手机 / 局域网浏览器打开）

零 Web 框架依赖，只用 Python 标准库。"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import core  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = core.RES_ROOT                       # 只读资源（web/、内置 ffmpeg）
APP_ROOT = core.APP_ROOT                    # 可写目录（EXE 旁边）
WEB = os.path.join(ROOT, "web")
DEFAULT_PORT = 8777
PORT_FILE = os.path.join(APP_ROOT, ".port")

COVER_CACHE = OrderedDict()
QR_CACHE = {}


def make_qr_svg(text: str) -> str:
    """把手机访问地址画成 SVG 二维码；qrcode 缺失时自动补装，失败则返回空串。"""
    if text in QR_CACHE:
        return QR_CACHE[text]
    try:
        import qrcode  # noqa
    except ImportError:
        if core.FROZEN:     # EXE 内不跑 pip，二维码依赖必须已打包
            return ""
        try:
            subprocess.run([sys.executable, "-m", "pip", "install", "-q", "qrcode"],
                           capture_output=True, timeout=90)
            import qrcode  # noqa
        except Exception:
            return ""
    try:
        qr = qrcode.QRCode(border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
        qr.add_data(text)
        qr.make(fit=True)
        m = qr.get_matrix()
        n = len(m)
        rects = "".join('<rect x="%d" y="%d" width="1" height="1"/>' % (x, y)
                        for y, row in enumerate(m) for x, v in enumerate(row) if v)
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" '
               'shape-rendering="crispEdges"><rect width="%d" height="%d" fill="white"/>'
               '<g fill="#111827">%s</g></svg>' % (n, n, n, n, rects))
        QR_CACHE[text] = svg
        return svg
    except Exception:
        return ""

MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp3": "audio/mpeg",
        ".mp4": "video/mp4", ".m4a": "audio/mp4", ".lrc": "text/plain; charset=utf-8",
        ".ico": "image/x-icon"}


def cloud_submit(b: dict) -> dict:
    """把本地界面里的下载任务也提交一份到 GitHub Actions 云端曲库。"""
    target = (b.get("target") or "").strip()
    kinds = [k for k in (b.get("kinds") or ["mp3"])
             if k in ("mp3", "mp4", "visual", "lyrics")]
    if not target:
        return {"error": "缺少云端任务内容"}
    if not kinds:
        kinds = ["mp3"]
    tok = (b.get("token") or "").strip()
    if not tok:
        try:
            with open(os.path.expanduser("~/.bili-music-github-token"), encoding="utf-8") as f:
                tok = f.read().strip()
        except OSError:
            pass
    if not tok:
        return {"error": "未找到 GitHub 令牌（~/.bili-music-github-token）"}
    payload = {"ref": "main", "inputs": {"target": target[:200],
               "kinds": ",".join(kinds), "limit": "3"}}
    req = urllib.request.Request(
        "https://api.github.com/repos/13423378635/bili-music-studio/actions/workflows/cloud.yml/dispatches",
        data=json.dumps(payload).encode("utf-8"), method="POST",
        headers={"Authorization": "Bearer " + tok, "Accept": "application/vnd.github+json",
                 "Content-Type": "application/json", "User-Agent": "BiliMusicStudio",
                 "X-GitHub-Api-Version": "2022-11-28"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            if r.status in (200, 201, 204):
                return {"ok": True, "target": target, "kinds": kinds}
            return {"error": "云端返回 HTTP %d" % r.status}
    except Exception as e:
        msg = ""
        try:
            msg = e.read().decode("utf-8", "replace")[:220]
        except Exception:
            pass
        return {"error": "云端提交失败：%s %s" % (e, msg)}


# ------------------------------------------------------------ 云端曲库取回
# 云端版（固定域名）把文件放在 Pages 上；本机软件直接把它们下载进 music/，
# 写进 meta.json，界面立刻出现，全程不跳转浏览器、不需要用户另存文件。
CLOUD_SITE = "https://13423378635.github.io/bili-music-studio/"
PULLED_FILE = os.path.join(APP_ROOT, ".cloud-pulled.json")
CLOUD_STATE = {"running": False, "last": "", "result": None}
_cloud_lock = threading.Lock()


def _get(url: str, dst: str) -> int:
    req = urllib.request.Request(url, headers={"User-Agent": core.UA})
    tmp = dst + ".part"
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
        while True:
            chunk = r.read(262144)
            if not chunk:
                break
            f.write(chunk)
    if os.path.getsize(tmp) < 512:
        os.remove(tmp)
        raise RuntimeError("文件过小，下载失败")
    os.replace(tmp, dst)
    return os.path.getsize(dst)


def cloud_manifest() -> dict:
    req = urllib.request.Request(CLOUD_SITE + "cloud/library.json?t=%d" % int(time.time()),
                                 headers={"User-Agent": core.UA, "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def load_pulled() -> set:
    try:
        with open(PULLED_FILE, encoding="utf-8") as f:
            return set(json.load(f).get("ids", []))
    except Exception:
        return set()


def save_pulled(ids: set):
    try:
        with open(PULLED_FILE, "w", encoding="utf-8") as f:
            json.dump({"ids": sorted(ids), "updated": time.strftime("%Y-%m-%d %H:%M:%S")},
                      f, ensure_ascii=False, indent=1)
    except OSError:
        pass


def cloud_status() -> dict:
    base = {"ok": True, "site": CLOUD_SITE, "total": 0, "pending": 0,
            "auto": bool(core.config().get("cloud_auto_pull", True)),
            "running": CLOUD_STATE["running"], "result": CLOUD_STATE["result"],
            "last": CLOUD_STATE["last"]}
    try:
        lib = cloud_manifest()
        items = lib.get("items") or []
        pulled = load_pulled()
        base.update({"total": len(items), "updated": lib.get("updated", ""),
                     "pending": len([x for x in items if x.get("id") not in pulled])})
    except Exception as e:
        base.update({"ok": False, "error": str(e)})
    return base


def cloud_pull(ids=None, limit: int = 8) -> dict:
    """把云端曲库的文件直接存进本机软件曲库（music/ + meta.json）。"""
    with _cloud_lock:
        lib = cloud_manifest()
        items = lib.get("items") or []
        pulled = load_pulled()
        want = set(ids or [])
        targets = [x for x in items
                   if x.get("id") not in pulled and (not want or x.get("id") in want)][:max(1, min(limit, 20))]
        got, failed = [], []
        for it in targets:
            kind = it.get("kind")
            if kind not in ("mp3", "mp4"):
                continue
            name = core.safe_name(it.get("title") or it.get("song") or it.get("name") or "song")
            ext = ".mp3" if kind == "mp3" else ".mp4"
            dst = os.path.join(core.sub_dir(kind), name + ext)
            try:
                local_size = os.path.getsize(dst) if os.path.isfile(dst) else 0
                if not local_size or abs(local_size - it.get("size", 0)) > 2048:
                    _get(CLOUD_SITE + it["url"], dst)
                meta = {"title": it.get("title", name), "author": it.get("author", ""),
                        "song": it.get("song", name), "singer": it.get("singer", ""),
                        "bvid": it.get("bvid", ""), "duration": it.get("duration", 0),
                        "mp3": kind == "mp3", "mp4": kind == "mp4", "cloud_id": it["id"]}
                if it.get("cover"):
                    cpath = os.path.join(core.sub_dir("covers"), name + ".jpg")
                    try:
                        _get(CLOUD_SITE + it["cover"], cpath)
                        meta["cover"] = name + ".jpg"
                    except Exception:
                        pass
                if it.get("lyrics"):
                    lpath = os.path.join(core.sub_dir(kind), name + ".lrc")
                    try:
                        _get(CLOUD_SITE + it["lyrics"], lpath)
                        meta["lyrics_source"] = "云端曲库"
                    except Exception:
                        pass
                core.update_index(name, meta)
                pulled.add(it["id"])
                save_pulled(pulled)
                got.append({"id": it["id"], "title": meta["title"], "kind": kind})
                print("  [cloud-pull] +", meta["title"][:46], kind, flush=True)
            except Exception as e:
                failed.append({"id": it.get("id"), "error": str(e)[:120]})
                print("  [cloud-pull] 失败:", str(e)[:120], flush=True)
        CLOUD_STATE.update({"running": False, "last": time.strftime("%Y-%m-%d %H:%M:%S"),
                            "result": {"pulled": got, "failed": failed}})
        return {"ok": True, "pulled": got, "failed": failed, "pending": cloud_status().get("pending", 0)}


def start_cloud_pull(ids=None, limit: int = 8) -> dict:
    if CLOUD_STATE["running"]:
        return {"ok": True, "running": True, "message": "正在取回中"}
    CLOUD_STATE["running"] = True
    def work():
        try:
            cloud_pull(ids, limit)
        except Exception as e:
            CLOUD_STATE.update({"running": False, "last": time.strftime("%Y-%m-%d %H:%M:%S"),
                                "result": {"error": str(e)}})
    threading.Thread(target=work, daemon=True, name="cloud-pull").start()
    return {"ok": True, "running": True, "message": "已在后台取回，稍候曲库自动出现"}


def auto_pull_loop():
    """自动取回：软件启动 20 秒后首次检查，之后每 5 分钟检查一次云端新增。"""
    time.sleep(20)
    while True:
        try:
            if core.config().get("cloud_auto_pull", True) and not CLOUD_STATE["running"]:
                st = cloud_status()
                if st.get("pending"):
                    print("  [cloud-pull] 云端有 %d 首新歌，自动取回中…" % st["pending"], flush=True)
                    start_cloud_pull(limit=4)
        except Exception:
            pass
        time.sleep(300)


def pending_loop():
    """补下网页排队任务：本机之前没开、网页又没令牌时排的队，上线后自动执行。"""
    pending_file = os.path.join(APP_ROOT, ".cloud-pending.json")
    time.sleep(25)
    while True:
        try:
            if os.path.isfile(pending_file):
                with open(pending_file, encoding="utf-8") as f:
                    jobs = json.load(f).get("items", [])
                todo = [j for j in jobs if not j.get("done")]
                if todo:
                    print("  [cloud-pending] 补下 %d 个排队任务…" % len(todo), flush=True)
                for j in todo[:8]:
                    target = (j.get("target") or "").strip()
                    if not target:
                        j["done"] = True
                        continue
                    try:
                        items = core.resolve(target)
                        if items:
                            core.submit_job(j.get("kinds") or ["mp3", "visual", "lyrics"],
                                            items[:3], label="排队补下")
                            j["done"] = True
                    except Exception as e:
                        print("  [cloud-pending] 失败:", str(e)[:90], flush=True)
                with open(pending_file, "w", encoding="utf-8") as f:
                    json.dump({"items": jobs[-50:]}, f, ensure_ascii=False, indent=1)
        except Exception:
            pass
        time.sleep(60)


class Handler(BaseHTTPRequestHandler):
    server_version = "BiliMusic/1.0"

    def log_message(self, fmt, *args):
        if "--verbose" in sys.argv:
            super().log_message(fmt, *args)

    # ------------------------------------------------------------ helpers
    def _send(self, code, body: bytes, ctype="application/json; charset=utf-8",
              extra=None, head_only=False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if not head_only and self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length", 0))
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return {}

    def _file(self, path: str, head_only=False):
        if not os.path.isfile(path):
            return self._json({"error": "文件不存在"}, 404)
        ext = os.path.splitext(path)[1].lower()
        ctype = MIME.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"
        size = os.path.getsize(path)
        rng = self.headers.get("Range", "")
        start, end = 0, size - 1
        partial = False
        if rng.startswith("bytes="):
            try:
                spec = rng[6:].split(",")[0].strip()
                a, b = spec.split("-", 1)
                if a:
                    start = int(a)
                if b:
                    end = min(int(b), size - 1)
                if start > end or start >= size:
                    return self._send(416, b"", "application/json",
                                      {"Content-Range": "bytes */%d" % size})
                partial = True
            except Exception:
                pass
        length = end - start + 1
        extra = {"Accept-Ranges": "bytes"}
        if partial:
            extra["Content-Range"] = "bytes %d-%d/%d" % (start, end, size)
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        if head_only or self.command == "HEAD":
            return
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(262144, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    # ------------------------------------------------------------ GET
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = urllib.parse.unquote(u.path)
        q = urllib.parse.parse_qs(u.query)
        try:
            if p in ("/", "/index.html", "/m", "/mobile", "/d"):
                mobile = p in ("/m", "/mobile")
                if p in ("/", "/index.html") and "view=desktop" not in u.query:
                    ua = (self.headers.get("User-Agent") or "").lower()
                    mobile = any(k in ua for k in ("iphone", "android", "ipod", "windows phone",
                                                   "mobile", "miui", "harmonyos", "huaweibrowser"))
                return self._file(os.path.join(WEB, "mobile.html" if mobile else "index.html"))
            if p.startswith("/static/"):
                name = os.path.basename(p)
                return self._file(os.path.join(WEB, name))
            if p == "/favicon.ico":
                return self._send(200, b"", "image/x-icon")
            if p.startswith("/media/"):
                parts = p.split("/")
                if len(parts) < 4:
                    return self._json({"error": "bad path"}, 400)
                kind, name = parts[2], os.path.basename(p)
                if kind not in ("mp3", "mp4", "covers", "lyrics"):
                    return self._json({"error": "bad kind"}, 400)
                return self._file(os.path.join(core.sub_dir(kind), name))
            if p == "/api/doctor":
                return self._json(core.doctor())
            if p == "/api/config":
                return self._json(core.config())
            if p == "/api/tasks":
                return self._json({"tasks": core.task_list()})
            if p == "/api/library":
                return self._json({"items": core.library()})
            if p == "/api/search":
                return self._json({"items": core.search(q.get("q", [""])[0],
                                                       int(q.get("limit", ["20"])[0]))})
            if p == "/api/proxycover":
                u = q.get("u", [""])[0]
                if not u.startswith("https://"):
                    return self._send(400, b"", "image/jpeg")
                if u in COVER_CACHE:
                    return self._send(200, COVER_CACHE[u], "image/jpeg")
                try:
                    req = urllib.request.Request(u, headers={"User-Agent": core.UA,
                                                            "Referer": "https://www.bilibili.com/"})
                    with urllib.request.urlopen(req, timeout=15) as r:
                        data = r.read()
                    COVER_CACHE[u] = data
                    if len(COVER_CACHE) > 300:
                        COVER_CACHE.popitem(last=False)
                    return self._send(200, data, "image/jpeg")
                except Exception:
                    return self._send(404, b"", "image/jpeg")
            if p == "/api/lyrics":
                kind = q.get("kind", ["mp3"])[0]
                name = q.get("file", [""])[0]
                return self._json(core.read_lyrics(kind, name)) if name else self._json({"lines": []})
            if p == "/api/lan":
                port = self.server.server_address[1]
                ip = lan_ip()
                return self._json({"ip": ip, "port": port,
                                   "url": "http://%s:%d/m" % (ip, port),
                                   "lan_enabled": self.server.server_address[0] == "0.0.0.0"})
            if p == "/api/qrcode.svg":
                url = "http://%s:%d/m" % (lan_ip(), self.server.server_address[1])
                svg = make_qr_svg(url)
                if not svg:
                    return self._send(404, b"", "image/svg+xml")
                return self._send(200, svg.encode("utf-8"), "image/svg+xml")
            if p == "/api/ping":
                return self._json({"ok": True, "version": core.APP_VER})
            if p == "/api/cloud-status":
                return self._json(cloud_status())
            return self._json({"error": "not found"}, 404)
        except BrokenPipeError:
            pass
        except Exception as e:
            import traceback
            traceback.print_exc(file=sys.stderr)
            return self._json({"error": str(e)}, 500)

    # ------------------------------------------------------------ POST
    def do_OPTIONS(self):
        self._send(204, b"")

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        p = u.path
        b = self._body()
        try:
            if p == "/api/resolve":
                items = core.resolve(b.get("target", ""))
                return self._json({"items": items})
            if p == "/api/download":
                kinds = [k for k in b.get("kinds", ["mp3"]) if k in ("mp3", "mp4", "visual", "lyrics")]
                items = b.get("items", [])
                if not kinds or not items:
                    return self._json({"error": "请先选择内容和格式"}, 400)
                if "mp3" in kinds and core.config().get("auto_visual") and "visual" not in kinds:
                    kinds.append("visual")
                ids = core.submit_job(kinds, items, label=",".join(kinds))
                return self._json({"ok": True, "ids": ids})
            if p == "/api/config":
                return self._json(core.save_config(b))
            if p == "/api/tasks/clear":
                return self._json({"ok": True, "cleared": core.clear_finished()})
            if p == "/api/cloud-submit":
                return self._json(cloud_submit(b))
            if p == "/api/cloud-pull":
                return self._json(start_cloud_pull(b.get("ids"), int(b.get("limit") or 8)))
            if p == "/api/cloud-queue":
                # 网页离线时排的队，等本机上线后由 pending_loop 自动补下
                path = os.path.join(APP_ROOT, ".cloud-pending.json")
                try:
                    old = []
                    if os.path.isfile(path):
                        with open(path, encoding="utf-8") as f:
                            old = json.load(f).get("items", [])
                    seen = {j.get("target") for j in old}
                    for j in b.get("items", []):
                        if j.get("target") and j["target"] not in seen:
                            old.append({"target": j["target"], "kinds": j.get("kinds") or ["mp3"],
                                        "done": False, "ts": j.get("ts", 0)})
                            seen.add(j["target"])
                    with open(path, "w", encoding="utf-8") as f:
                        json.dump({"items": old[-50:]}, f, ensure_ascii=False, indent=1)
                    return self._json({"ok": True, "queued": len(old)})
                except Exception as e:
                    return self._json({"error": str(e)}, 500)
            if p == "/api/open":
                core.open_in_explorer(b.get("path", ""))
                return self._json({"ok": True})
            if p == "/api/shutdown":
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return self._json({"ok": True})
            return self._json({"error": "not found"}, 404)
        except Exception as e:
            import traceback
            traceback.print_exc(file=sys.stderr)
            return self._json({"error": str(e)}, 500)


def free_port(preferred: int) -> int:
    for p in [preferred] + list(range(preferred + 1, preferred + 20)):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", p))
                return p
            except OSError:
                continue
    return 0


def lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def open_desktop(url: str):
    """用 Edge/Chrome 的 --app 模式开一个无地址栏的独立窗口 = 电脑版。"""
    candidates = [
        os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
    ]
    for exe in candidates:
        if os.path.isfile(exe):
            try:
                subprocess.Popen([exe, "--app=" + url, "--window-size=1320,900",
                                  "--window-position=80,40",
                                  "--disable-features=msEdgeSidebarV2",
                                  "--user-data-dir=" + os.path.join(APP_ROOT, ".desktop-profile")],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return exe
            except Exception:
                pass
    webbrowser.open(url)
    return "默认浏览器"


def main():
    ap = argparse.ArgumentParser(description="BiliMusic Studio")
    ap.add_argument("--desktop", action="store_true", help="电脑版：打开独立窗口")
    ap.add_argument("--lan", action="store_true", help="网页版：允许局域网访问")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--no-open", action="store_true")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()

    port = free_port(args.port)
    host = "0.0.0.0" if args.lan else "127.0.0.1"
    url = "http://127.0.0.1:%d/" % port
    with open(PORT_FILE, "w") as f:
        f.write(str(port))

    srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    cfg = core.config()
    for n in ("mp3", "mp4", "covers", "lyrics", "tmp"):
        core.sub_dir(n)
    d = core.doctor()
    print("=" * 56)
    print("  %s  v%s" % (core.APP_NAME, core.APP_VER))
    print("=" * 56)
    print("  本机地址   : " + url)
    if args.lan:
        print("  手机入口   : http://%s:%d/m   （同一 WiFi，手机浏览器直接打开或扫码）"
              % (lan_ip(), port))
        print("  电脑入口   : http://%s:%d/   （其他电脑可访问）" % (lan_ip(), port))
    print("  文件目录   : " + core.data_dir())
    print("  下载引擎   : yt-dlp %s" % (d["yt_dlp"] or "缺失（会自动安装）"))
    print("  转码引擎   : %s" % ("已就绪" if d["ffmpeg"] else "缺失（会自动安装）"))
    print("  退出       : 按 Ctrl+C，或在网页「设置」里点退出")
    print("=" * 56)
    if not args.no_open:
        if args.desktop:
            who = open_desktop(url)
            print("  已打开电脑版窗口（%s）" % os.path.basename(str(who)))
        else:
            threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    threading.Thread(target=auto_pull_loop, daemon=True, name="cloud-auto-pull").start()
    threading.Thread(target=pending_loop, daemon=True, name="cloud-pending").start()
    try:
        while th.is_alive():
            time.sleep(0.5)
    except KeyboardInterrupt:
        print("\n正在退出…")
    finally:
        srv.shutdown()
        try:
            os.remove(PORT_FILE)
        except Exception:
            pass


if __name__ == "__main__":
    main()
