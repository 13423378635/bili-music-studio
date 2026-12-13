#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把本项目部署到 GitHub（只走 api.github.com，不依赖 github.com 网页或 git 协议）。

用法：
    set GITHUB_TOKEN=ghp_xxx
    python scripts/deploy_github.py
或：
    python scripts/deploy_github.py --token ghp_xxx --repo my-name --private

令牌来源优先级：命令行 --token > 环境变量 GITHUB_TOKEN / GH_TOKEN > 用户目录下
.bili-music-github-token 文件。PAT 需要 repo 权限（新建仓库还需能创建公开/私有仓库）。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://api.github.com"
UA = "BiliMusicStudio-Deploy/1.0"

# 需要上传的源码文件（相对项目根目录）。产物、音乐、配置一律不上传。
FILES = [
    ".gitignore",
    "README.md",
    "STATUS.md",
    "requirements.txt",
    "core.py",
    "app.py",
    "exe_main.py",
    "启动.bat", "电脑版.bat", "网页版.bat", "打包EXE.bat",
    "安装保活.bat", "推送到GitHub.bat",
    "web/index.html", "web/style.css", "web/app.js",
    "web/mobile.html", "web/mobile.css", "web/mobile.js",
    # 固定域名（GitHub Pages /docs）：设备自动分流 + 云端曲库
    "docs/index.html", "docs/app.html", "docs/app.css", "docs/app.js",
    "docs/manifest.webmanifest", "docs/sw.js", "docs/icon.svg",
    # docs/cloud/library.json 由 Actions / sync_cloud_library.py 维护，这里不覆盖
    ".github/workflows/build-exe.yml",
    ".github/workflows/keep-alive.yml",
    ".github/workflows/cloud.yml",
    ".github/workflows/cloud-search.yml",
    "scripts/keepalive.ps1", "scripts/install-keepalive.ps1", "scripts/deploy_github.py",
    "scripts/cloud_download.py", "scripts/cloud_search.py", "scripts/sync_cloud_library.py",
    "scripts/upload_cloud_media.py",
]

TOKEN = ""
OWNER = ""
REPO = ""


def request(method: str, path: str, payload=None, raw=False):
    url = path if path.startswith("http") else API + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": "Bearer " + TOKEN,
        "Accept": "application/vnd.github+json",
        "User-Agent": UA,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
    })
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            body = r.read()
            return r.status, (body if raw else (json.loads(body) if body else {}))
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:
            return e.code, body.decode("utf-8", "replace")
    except Exception as e:
        return 0, str(e)


def find_token(cli_token: str) -> str:
    if cli_token:
        return cli_token.strip()
    for key in ("GITHUB_TOKEN", "GH_TOKEN"):
        if os.environ.get(key, "").strip():
            return os.environ[key].strip()
    f = os.path.join(os.path.expanduser("~"), ".bili-music-github-token")
    if os.path.isfile(f):
        return open(f, encoding="utf-8").read().strip()
    # 最后尝试剪贴板：在 GitHub 生成令牌后点「复制」，直接双击 推送到GitHub.bat 即可
    if sys.platform == "win32":
        try:
            import subprocess
            r = subprocess.run(
                ["powershell", "-NoProfile", "-Command", "Get-Clipboard"],
                capture_output=True, text=True, timeout=8)
            v = (r.stdout or "").strip()
            if v.startswith(("ghp_", "github_pat_", "gho_", "ghu_", "ghs_", "ghr_")):
                open(f, "w", encoding="utf-8").write(v)
                return v
        except Exception:
            pass
    return ""


def main() -> int:
    global TOKEN, OWNER, REPO
    ap = argparse.ArgumentParser(description="部署 BiliMusic Studio 到 GitHub")
    ap.add_argument("--token", default="", help="GitHub Personal Access Token")
    ap.add_argument("--repo", default="bili-music-studio", help="仓库名")
    ap.add_argument("--private", action="store_true", help="建为私有仓库")
    ap.add_argument("--force", action="store_true", help="远端文件不同时也覆盖")
    args = ap.parse_args()

    TOKEN = find_token(args.token)
    if not TOKEN:
        print("缺少 GitHub 令牌。请设置 GITHUB_TOKEN 环境变量，或用 --token 传入。")
        print("创建地址：https://github.com/settings/tokens （勾选 repo）")
        return 2

    code, me = request("GET", "/user")
    if code != 200 or not isinstance(me, dict) or not me.get("login"):
        print("令牌无效或权限不足：", code, me)
        return 3
    OWNER = me["login"]
    REPO = args.repo
    print("已登录：", OWNER)

    code, info = request("GET", "/repos/%s/%s" % (OWNER, REPO))
    if code == 404:
        code, info = request("POST", "/user/repos", {
            "name": REPO,
            "description": "B站音乐下载 / 播放 / 歌词：MP3、MP4、可视化画面、电脑版与手机版",
            "private": args.private,
            "has_issues": True,
            "has_wiki": False,
        })
        if code not in (201, 422):
            print("创建仓库失败：", code, info)
            return 4
        print("已创建仓库：", REPO)
    elif code != 200:
        print("查询仓库失败：", code, info)
        return 4
    else:
        print("仓库已存在：", REPO)

    ok, skip, fail = 0, 0, 0
    for rel in FILES:
        fp = os.path.join(ROOT, rel.replace("/", os.sep))
        if not os.path.isfile(fp):
            print("  - 跳过（不存在）", rel)
            continue
        content = open(fp, "rb").read()
        if len(content) > 900000:
            print("  - 跳过（过大）", rel)
            continue
        path = "/repos/%s/%s/contents/%s" % (
            OWNER, REPO, urllib.parse.quote(rel, safe="/"))
        code, cur = request("GET", path)
        payload = {
            "message": "chore: sync " + rel,
            "content": base64.b64encode(content).decode("ascii"),
        }
        if code == 200 and isinstance(cur, dict):
            if not args.force and cur.get("content", "").replace("\n", "") == payload["content"]:
                skip += 1
                continue
            payload["sha"] = cur["sha"]
        code, res = request("PUT", path, payload)
        if code in (200, 201):
            ok += 1
            print("  ✓", rel)
        else:
            fail += 1
            msg = res.get("message") if isinstance(res, dict) else res
            print("  ✗", rel, code, msg)

    print("\n完成：上传 %d，未变化 %d，失败 %d" % (ok, skip, fail))
    print("仓库地址：https://github.com/%s/%s" % (OWNER, REPO))
    print("Actions：https://github.com/%s/%s/actions" % (OWNER, REPO))
    return 0 if fail == 0 else 5


if __name__ == "__main__":
    sys.exit(main())
